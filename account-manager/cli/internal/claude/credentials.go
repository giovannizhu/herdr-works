package claude

import (
	"bytes"
	"context"
	"encoding/hex"
	"encoding/json"
	"math"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

// CredentialMeta holds strictly non-secret login metadata returned by status.
// Raw OAuth tokens never leave credential reading functions.
type CredentialMeta struct {
	LoggedIn         bool
	CredentialSource string // "keychain", "file", or ""
	Plan             string
}

// quotaCredential is strictly package-private and only exists inside Go memory
// during read-only quota probing. refreshToken is intentionally absent and is
// never unmarshaled, held, or transmitted (ADR 0004).
type quotaCredential struct {
	AccessToken  string
	HasExpiresAt bool
	ExpiresAtMs  int64
	Source       string // "keychain" or "file"
	Plan         string
}

// CredentialStore abstracts credential reads and Managed Profile cleanup across
// macOS Login Keychain and Linux .credentials.json.
type CredentialStore interface {
	ReadMeta(configDir string, isDefault bool) CredentialMeta
	DeleteProfileCredentials(normalizedHome string) (deleted bool, err error)
	readQuotaCredential(ctx context.Context, configDir string, isDefault bool) (quotaCredential, bool)
}

// FileCredentialStore reads <configDir>/.credentials.json directly without
// querying macOS Keychain.
type FileCredentialStore struct{}

type rawCredentialsFile struct {
	ClaudeAIOAuth *struct {
		AccessToken      string          `json:"accessToken"`
		ExpiresAt        json.RawMessage `json:"expiresAt"`
		SubscriptionType string          `json:"subscriptionType"`
		PlanTier         string          `json:"planTier"`
		RateLimitTier    string          `json:"rateLimitTier"`
		// NOTE: refreshToken is intentionally omitted so it is never read or used.
	} `json:"claudeAiOauth"`
}

func (FileCredentialStore) ReadMeta(configDir string, _ bool) CredentialMeta {
	cred, ok := readFileCredential(configDir)
	if !ok {
		return CredentialMeta{}
	}
	return CredentialMeta{
		LoggedIn:         true,
		CredentialSource: cred.Source,
		Plan:             cred.Plan,
	}
}

func (FileCredentialStore) readQuotaCredential(_ context.Context, configDir string, _ bool) (quotaCredential, bool) {
	return readFileCredential(configDir)
}

func (FileCredentialStore) DeleteProfileCredentials(_ string) (bool, error) {
	return false, nil
}

func readFileCredential(configDir string) (quotaCredential, bool) {
	b, err := os.ReadFile(filepath.Join(configDir, ".credentials.json"))
	if err != nil {
		return quotaCredential{}, false
	}
	return parseCredentialPayload(b, "file")
}

// parseCredentialPayload parses raw UTF-8 JSON first and falls back to
// hex-encoded UTF-8 JSON (as macOS `security find-generic-password -w` can
// emit for non-ASCII or long payloads).
func parseCredentialPayload(raw []byte, source string) (quotaCredential, bool) {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 {
		return quotaCredential{}, false
	}
	if cred, ok := unmarshalCredentialJSON(trimmed, source); ok {
		return cred, true
	}

	// Fallback: hex-encoded UTF-8 bytes (optionally prefixed with 0x and/or wrapped in whitespace).
	cleaned := stripWhitespaceAndHexPrefix(string(trimmed))
	if cleaned == "" || len(cleaned)%2 != 0 {
		return quotaCredential{}, false
	}
	decoded, err := hex.DecodeString(cleaned)
	if err != nil {
		return quotaCredential{}, false
	}
	decoded = bytes.Trim(decoded, "\x00 \t\r\n")
	if len(decoded) == 0 {
		return quotaCredential{}, false
	}
	return unmarshalCredentialJSON(decoded, source)
}

func stripWhitespaceAndHexPrefix(s string) string {
	s = strings.TrimSpace(s)
	if strings.HasPrefix(s, "0x") || strings.HasPrefix(s, "0X") {
		s = s[2:]
	}
	var b strings.Builder
	b.Grow(len(s))
	for i := 0; i < len(s); i++ {
		switch s[i] {
		case ' ', '\t', '\r', '\n':
			continue
		default:
			b.WriteByte(s[i])
		}
	}
	return b.String()
}

func unmarshalCredentialJSON(data []byte, source string) (quotaCredential, bool) {
	var raw rawCredentialsFile
	if err := json.Unmarshal(data, &raw); err != nil || raw.ClaudeAIOAuth == nil {
		return quotaCredential{}, false
	}
	token := strings.TrimSpace(raw.ClaudeAIOAuth.AccessToken)
	if token == "" {
		return quotaCredential{}, false
	}
	expMs, hasExp := parseExpiresAtMs(raw.ClaudeAIOAuth.ExpiresAt)
	plan := formatPlanLabel(
		raw.ClaudeAIOAuth.SubscriptionType,
		raw.ClaudeAIOAuth.PlanTier,
		raw.ClaudeAIOAuth.RateLimitTier,
	)
	return quotaCredential{
		AccessToken:  token,
		HasExpiresAt: hasExp,
		ExpiresAtMs:  expMs,
		Source:       source,
		Plan:         plan,
	}, true
}

// parseExpiresAtMs parses claudeAiOauth.expiresAt as Unix milliseconds,
// accepting numeric ms, numeric seconds (< 1e12), numeric strings, or RFC3339
// timestamps. Absent/null/empty returns (0, false).
func parseExpiresAtMs(raw json.RawMessage) (int64, bool) {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 || bytes.Equal(trimmed, []byte("null")) {
		return 0, false
	}
	if trimmed[0] == '"' {
		var s string
		if err := json.Unmarshal(trimmed, &s); err != nil {
			return 0, false
		}
		s = strings.TrimSpace(s)
		if s == "" {
			return 0, false
		}
		if f, err := strconv.ParseFloat(s, 64); err == nil {
			return normalizeEpochFloat(f)
		}
		for _, layout := range []string{time.RFC3339Nano, time.RFC3339} {
			if ts, err := time.Parse(layout, s); err == nil {
				return ts.UnixMilli(), true
			}
		}
		return 0, false
	}
	f, err := strconv.ParseFloat(string(trimmed), 64)
	if err != nil {
		return 0, false
	}
	return normalizeEpochFloat(f)
}

func normalizeEpochFloat(f float64) (int64, bool) {
	if math.IsNaN(f) || math.IsInf(f, 0) {
		return 0, false
	}
	if f <= 0 {
		// Treat non-positive explicit timestamps as already expired (0 ms).
		return 0, true
	}
	if f < 1e12 {
		return int64(math.Round(f * 1000)), true
	}
	return int64(math.Round(f)), true
}

func formatPlanLabel(subscriptionType, planTier, rateLimitTier string) string {
	for _, candidate := range []string{planTier, rateLimitTier, subscriptionType} {
		c := strings.TrimSpace(candidate)
		if c == "" {
			continue
		}
		lower := strings.ToLower(c)
		switch {
		case strings.Contains(lower, "max_20x") || strings.Contains(lower, "max-20x") || strings.Contains(lower, "20x"):
			return "Max 20x"
		case strings.Contains(lower, "max_5x") || strings.Contains(lower, "max-5x") || strings.Contains(lower, "5x"):
			return "Max 5x"
		case lower == "max" || lower == "claude_max":
			return "Max"
		case lower == "pro" || lower == "claude_pro":
			return "Pro"
		case lower == "team":
			return "Team"
		case lower == "enterprise":
			return "Enterprise"
		case lower == "free":
			return "Free"
		default:
			return c
		}
	}
	return ""
}

type rawStateOAuthMeta struct {
	OAuthAccount *struct {
		EmailAddress     string `json:"emailAddress"`
		OrganizationName string `json:"organizationName"`
	} `json:"oauthAccount"`
}

// ReadStateIdentity reads non-secret oauthAccount email and organization from a .claude.json file.
func ReadStateIdentity(statePath string) (email, org, subtitle string) {
	b, err := os.ReadFile(statePath)
	if err != nil {
		return "", "", ""
	}
	var raw rawStateOAuthMeta
	if err := json.Unmarshal(b, &raw); err != nil || raw.OAuthAccount == nil {
		return "", "", ""
	}
	email = strings.TrimSpace(raw.OAuthAccount.EmailAddress)
	org = strings.TrimSpace(raw.OAuthAccount.OrganizationName)
	switch {
	case email != "" && org != "":
		subtitle = email + " · " + org
	case email != "":
		subtitle = email
	case org != "":
		subtitle = org
	}
	return email, org, subtitle
}
