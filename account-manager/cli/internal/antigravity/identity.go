package antigravity

import (
	"context"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"time"

	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/fsutil"
	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/harness"
	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/launch"
)

const (
	loginStatusProbeTimeout  = 5 * time.Second
	defaultKeyringCacheTTL   = 5 * time.Minute
	identityCacheSchemaVer   = 1
)

var (
	// Matches: applyAuthResult: email=alice@example.com, authMethod=consumer, quotaProject=
	logAuthResultRe = regexp.MustCompile(`applyAuthResult:\s*email=([^,\s]+)(?:,\s*authMethod=([^,\s]+))?`)
	// Matches: Signed in as alice@example.com (Google OAuth).
	loginStatusRe = regexp.MustCompile(`(?i)signed in as\s+([^\s(]+)(?:\s*\(([^)]+)\))?`)
)

// IdentityInfo holds credential-free sign-in state and identity metadata.
type IdentityInfo struct {
	LoggedIn         bool
	CredentialSource string
	Email            string
	AuthMethod       string
	Plan             string
}

type identityCache struct {
	Version    int    `json:"version"`
	LoggedIn   bool   `json:"loggedIn"`
	Email      string `json:"email"`
	AuthMethod string `json:"authMethod,omitempty"`
	Plan       string `json:"plan,omitempty"`
	TokenMtime int64  `json:"tokenMtime"`
	LogMtime   int64  `json:"logMtime"`
	UpdatedAt  int64  `json:"updatedAt"`
}

// InspectDefaultIdentity determines the Default Account's sign-in status and
// non-secret identity without ever reading OAuth token bytes or mutating
// ~/.gemini/antigravity-cli.
func (m *Manager) InspectDefaultIdentity(binPath string, installed bool) IdentityInfo {
	return m.InspectDefaultIdentityWithOptions(binPath, installed, false)
}

// InspectDefaultIdentityWithOptions determines the Default Account's sign-in
// status and non-secret identity. When refreshIdentity is true, it bypasses
// cached negative/positive TTL entries and probes `agy login --status` directly
// so Sign-in Terminal polling detects macOS Keychain logins immediately.
func (m *Manager) InspectDefaultIdentityWithOptions(binPath string, installed, refreshIdentity bool) IdentityInfo {
	hasToken, tokenMtime := hasNonEmptyTokenFile(m.Paths.DefaultHome)
	logEmail, logAuthMethod, logMtime := parseNewestLogIdentity(m.Paths.DefaultHome)
	cached, hasCache := readIdentityCache(m.Paths.DefaultIdentityPath)
	now := time.Now()

	if !refreshIdentity {
		// Fast path 1: token file exists and newest log carries applyAuthResult.
		if hasToken && logEmail != "" {
			info := IdentityInfo{
				LoggedIn:         true,
				CredentialSource: "file",
				Email:            logEmail,
				AuthMethod:       logAuthMethod,
				Plan:             cached.Plan,
			}
			if dirExists(m.Paths.ProfilesRoot) && (!hasCache || cached.Email != info.Email || cached.TokenMtime != tokenMtime || cached.LogMtime != logMtime) {
				writeIdentityCache(m.Paths.DefaultIdentityPath, identityCache{
					Version:    identityCacheSchemaVer,
					LoggedIn:   true,
					Email:      info.Email,
					AuthMethod: info.AuthMethod,
					Plan:       info.Plan,
					TokenMtime: tokenMtime,
					LogMtime:   logMtime,
					UpdatedAt:  now.UnixMilli(),
				})
			}
			return info
		}

		// Fast path 2: valid cache hit matching tokenMtime and logMtime (and within TTL when no token file exists).
		if hasCache && cached.TokenMtime == tokenMtime && cached.LogMtime == logMtime {
			if hasToken {
				return IdentityInfo{
					LoggedIn:         true,
					CredentialSource: "file",
					Email:            cached.Email,
					AuthMethod:       cached.AuthMethod,
					Plan:             cached.Plan,
				}
			}
			if now.Sub(time.UnixMilli(cached.UpdatedAt)) < defaultKeyringCacheTTL {
				src := ""
				if cached.LoggedIn {
					src = "keychain"
				}
				return IdentityInfo{
					LoggedIn:         cached.LoggedIn,
					CredentialSource: src,
					Email:            cached.Email,
					AuthMethod:       cached.AuthMethod,
					Plan:             cached.Plan,
				}
			}
		}
	}

	// Cache miss: probe `agy login --status` natively if agy binary is installed.
	if installed && binPath != "" {
		probed, ok := probeLoginStatus(launch.LaunchSpec{
			Binary:   binPath,
			Args:     []string{"login", "--status"},
			SetEnv:   map[string]string{},
			UnsetEnv: []string{ForceFileTokenStorageEnv, InjectedAppDataDirEnv},
		})
		if ok {
			loggedIn := probed.LoggedIn || hasToken
			email := probed.Email
			if email == "" {
				email = logEmail
			}
			authMethod := probed.AuthMethod
			if authMethod == "" {
				authMethod = logAuthMethod
			}
			src := ""
			if hasToken {
				src = "file"
			} else if loggedIn {
				src = "keychain"
			}
			if dirExists(m.Paths.ProfilesRoot) {
				writeIdentityCache(m.Paths.DefaultIdentityPath, identityCache{
					Version:    identityCacheSchemaVer,
					LoggedIn:   loggedIn,
					Email:      email,
					AuthMethod: authMethod,
					Plan:       cached.Plan,
					TokenMtime: tokenMtime,
					LogMtime:   logMtime,
					UpdatedAt:  now.UnixMilli(),
				})
			}
			return IdentityInfo{
				LoggedIn:         loggedIn,
				CredentialSource: src,
				Email:            email,
				AuthMethod:       authMethod,
				Plan:             cached.Plan,
			}
		}
	}

	if hasToken {
		return IdentityInfo{
			LoggedIn:         true,
			CredentialSource: "file",
			Email:            logEmail,
			AuthMethod:       logAuthMethod,
			Plan:             cached.Plan,
		}
	}
	return IdentityInfo{}
}

// InspectProfileIdentity determines a Managed Profile's sign-in status and
// non-secret identity using stat-only token file presence, profile logs, and
// .identity-cache.json — invoking `agy login --status` only on cache miss when
// signed in and binary-compatible.
func (m *Manager) InspectProfileIdentity(d AccountDir, binPath string, binaryCompatible bool) IdentityInfo {
	hasToken, tokenMtime := hasNonEmptyTokenFile(d.Dir)
	if !hasToken {
		return IdentityInfo{}
	}

	logEmail, logAuthMethod, logMtime := parseNewestLogIdentity(d.Dir)
	cached, hasCache := readIdentityCache(d.IdentityCachePath)
	now := time.Now()

	// Cache hit: token mtime unchanged and cache has email (prefer newer log if updated).
	if hasCache && cached.TokenMtime == tokenMtime && cached.Email != "" {
		if logEmail != "" && logMtime > cached.LogMtime {
			cached.Email = logEmail
			if logAuthMethod != "" {
				cached.AuthMethod = logAuthMethod
			}
			cached.LogMtime = logMtime
			cached.UpdatedAt = now.UnixMilli()
			writeIdentityCache(d.IdentityCachePath, cached)
		}
		return IdentityInfo{
			LoggedIn:         true,
			CredentialSource: "file",
			Email:            cached.Email,
			AuthMethod:       cached.AuthMethod,
			Plan:             cached.Plan,
		}
	}

	// Fast local resolution from newest profile log (zero subprocesses).
	if logEmail != "" {
		entry := identityCache{
			Version:    identityCacheSchemaVer,
			LoggedIn:   true,
			Email:      logEmail,
			AuthMethod: logAuthMethod,
			Plan:       cached.Plan,
			TokenMtime: tokenMtime,
			LogMtime:   logMtime,
			UpdatedAt:  now.UnixMilli(),
		}
		writeIdentityCache(d.IdentityCachePath, entry)
		return IdentityInfo{
			LoggedIn:         true,
			CredentialSource: "file",
			Email:            entry.Email,
			AuthMethod:       entry.AuthMethod,
			Plan:             entry.Plan,
		}
	}

	// Cache miss: invoke `agy --app_data_dir=<rel> login --status` only if compatible.
	if binaryCompatible && binPath != "" {
		probed, ok := probeLoginStatus(launch.LaunchSpec{
			Binary: binPath,
			Args:   []string{"--app_data_dir=" + d.AppDataDirRel, "login", "--status"},
			SetEnv: map[string]string{
				ForceFileTokenStorageEnv: "1",
				harness.AccountEnv:       d.Name,
				InjectedAppDataDirEnv:    d.AppDataDirRel,
			},
		})
		if ok && probed.Email != "" {
			entry := identityCache{
				Version:    identityCacheSchemaVer,
				LoggedIn:   true,
				Email:      probed.Email,
				AuthMethod: probed.AuthMethod,
				Plan:       cached.Plan,
				TokenMtime: tokenMtime,
				LogMtime:   logMtime,
				UpdatedAt:  now.UnixMilli(),
			}
			writeIdentityCache(d.IdentityCachePath, entry)
			return IdentityInfo{
				LoggedIn:         true,
				CredentialSource: "file",
				Email:            entry.Email,
				AuthMethod:       entry.AuthMethod,
				Plan:             entry.Plan,
			}
		}
	}

	return IdentityInfo{
		LoggedIn:         true,
		CredentialSource: "file",
		Email:            cached.Email,
		AuthMethod:       cached.AuthMethod,
		Plan:             cached.Plan,
	}
}

// UpdateIdentityCache updates cached non-secret identity metadata for an Account
// (used after `agy usage --json` or explicit sign-in refresh).
func (m *Manager) UpdateIdentityCache(accountID, email, authMethod, plan string) {
	var dir, cachePath string
	if accountID == "default" {
		if !dirExists(m.Paths.ProfilesRoot) {
			return
		}
		dir = m.Paths.DefaultHome
		cachePath = m.Paths.DefaultIdentityPath
	} else {
		d, err := m.Paths.AccountDir(accountID)
		if err != nil || !dirExists(d.Dir) {
			return
		}
		dir = d.Dir
		cachePath = d.IdentityCachePath
	}

	hasToken, tokenMtime := hasNonEmptyTokenFile(dir)
	_, _, logMtime := parseNewestLogIdentity(dir)
	cached, _ := readIdentityCache(cachePath)
	if email != "" {
		cached.Email = strings.TrimSpace(email)
	}
	if authMethod != "" {
		cached.AuthMethod = strings.TrimSpace(authMethod)
	}
	if plan != "" {
		cached.Plan = strings.TrimSpace(plan)
	}
	cached.Version = identityCacheSchemaVer
	cached.LoggedIn = hasToken || cached.LoggedIn || cached.Email != ""
	cached.TokenMtime = tokenMtime
	cached.LogMtime = logMtime
	cached.UpdatedAt = time.Now().UnixMilli()
	writeIdentityCache(cachePath, cached)
}

// hasNonEmptyTokenFile checks for any regular non-empty antigravity-oauth-token*
// file in dir using stat metadata only (never opening or reading secret bytes).
func hasNonEmptyTokenFile(dir string) (present bool, maxMtime int64) {
	matches, err := filepath.Glob(filepath.Join(dir, "antigravity-oauth-token*"))
	if err != nil {
		return false, 0
	}
	for _, p := range matches {
		info, statErr := os.Lstat(p)
		if statErr != nil || !info.Mode().IsRegular() || info.Size() == 0 {
			continue
		}
		present = true
		if mt := info.ModTime().UnixNano(); mt > maxMtime {
			maxMtime = mt
		}
	}
	return present, maxMtime
}

// newestProfileLog locates the newest log file in dir (preferring cli.log if
// it resolves to a regular file, else the newest log/cli-*.log).
func newestProfileLog(dir string) (path string, mtime int64, ok bool) {
	cliLog := filepath.Join(dir, "cli.log")
	if info, err := os.Stat(cliLog); err == nil && info.Mode().IsRegular() {
		return cliLog, info.ModTime().UnixNano(), true
	}
	matches, err := filepath.Glob(filepath.Join(dir, "log", "cli-*.log"))
	if err != nil || len(matches) == 0 {
		return "", 0, false
	}
	var bestPath string
	var bestMtime int64
	for _, p := range matches {
		info, statErr := os.Stat(p)
		if statErr != nil || !info.Mode().IsRegular() {
			continue
		}
		mt := info.ModTime().UnixNano()
		if bestPath == "" || mt > bestMtime {
			bestPath = p
			bestMtime = mt
		}
	}
	if bestPath == "" {
		return "", 0, false
	}
	return bestPath, bestMtime, true
}

func parseNewestLogIdentity(dir string) (email, authMethod string, logMtime int64) {
	logPath, mtime, ok := newestProfileLog(dir)
	if !ok {
		return "", "", 0
	}
	data, err := readBoundedFile(logPath, 512<<10)
	if err != nil {
		return "", "", mtime
	}
	email, authMethod = ParseLogAuthResult(string(data))
	return email, authMethod, mtime
}

// ParseLogAuthResult extracts the latest email and authMethod from agy log
// lines matching `applyAuthResult: email=<email>, authMethod=<method>`.
func ParseLogAuthResult(logText string) (email, authMethod string) {
	matches := logAuthResultRe.FindAllStringSubmatch(logText, -1)
	if len(matches) == 0 {
		return "", ""
	}
	last := matches[len(matches)-1]
	email = strings.TrimSpace(last[1])
	if len(last) > 2 {
		authMethod = strings.TrimSpace(last[2])
	}
	return email, authMethod
}

// ParseLoginStatus parses the stdout/stderr of `agy login --status`.
// Example (agy v1.5.32): `Signed in as alice@example.com (Google OAuth).`
func ParseLoginStatus(output string) (loggedIn bool, email, authMethod string) {
	m := loginStatusRe.FindStringSubmatch(output)
	if len(m) < 2 {
		return false, "", ""
	}
	email = strings.TrimRight(strings.TrimSpace(m[1]), ".,;:")
	if len(m) > 2 {
		authMethod = strings.TrimSpace(m[2])
	}
	return email != "", email, authMethod
}

func probeLoginStatus(spec launch.LaunchSpec) (IdentityInfo, bool) {
	ctx, cancel := context.WithTimeout(context.Background(), loginStatusProbeTimeout)
	defer cancel()

	cmd := exec.CommandContext(ctx, spec.Binary, spec.Args...)
	cmd.Env = launch.BuildEnv(os.Environ(), spec)
	out, err := cmd.CombinedOutput()
	if ctx.Err() != nil {
		return IdentityInfo{}, false
	}
	if err != nil {
		// Non-zero exit with "not signed in" confirms signed-out state cleanly.
		if strings.Contains(strings.ToLower(string(out)), "not signed in") {
			return IdentityInfo{LoggedIn: false}, true
		}
		return IdentityInfo{}, false
	}
	loggedIn, email, authMethod := ParseLoginStatus(string(out))
	return IdentityInfo{
		LoggedIn:   loggedIn,
		Email:      email,
		AuthMethod: authMethod,
	}, true
}

func readIdentityCache(path string) (identityCache, bool) {
	b, err := os.ReadFile(path)
	if err != nil {
		return identityCache{}, false
	}
	var c identityCache
	if err := json.Unmarshal(b, &c); err != nil || c.Version != identityCacheSchemaVer {
		return identityCache{}, false
	}
	return c, true
}

func writeIdentityCache(path string, c identityCache) {
	c.Version = identityCacheSchemaVer
	b, err := json.MarshalIndent(c, "", "  ")
	if err != nil {
		return
	}
	_ = fsutil.WriteFileAtomic(path, append(b, '\n'), 0o600)
}

// applyDuplicateEmailWarnings attaches non-blocking DuplicateOf lists to all
// signed-in Accounts that resolve to the same normalized email.
func applyDuplicateEmailWarnings(accounts []harness.AccountStatus) {
	byEmail := map[string][]int{}
	for i, a := range accounts {
		if !a.LoggedIn {
			continue
		}
		norm := strings.ToLower(strings.TrimSpace(a.Email))
		if norm == "" {
			continue
		}
		byEmail[norm] = append(byEmail[norm], i)
	}
	for _, idxs := range byEmail {
		if len(idxs) < 2 {
			continue
		}
		for _, idx := range idxs {
			others := make([]string, 0, len(idxs)-1)
			for _, otherIdx := range idxs {
				if otherIdx == idx {
					continue
				}
				others = append(others, accounts[otherIdx].ID)
			}
			sort.Strings(others)
			accounts[idx].DuplicateOf = others
		}
	}
}
