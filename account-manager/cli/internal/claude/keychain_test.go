package claude

import (
	"crypto/sha256"
	"encoding/hex"
	"testing"
)

func TestKeychainServiceName(t *testing.T) {
	if got := KeychainServiceName("/Users/alice/.claude", true); got != "Claude Code-credentials" {
		t.Fatalf("default service name = %q, want %q", got, "Claude Code-credentials")
	}

	home := "/Users/alice/.claude-profiles/acc2/home"
	sum := sha256.Sum256([]byte(home))
	want := "Claude Code-credentials-" + hex.EncodeToString(sum[:])[:8]

	if got := KeychainServiceName(home, false); got != want {
		t.Fatalf("managed profile service name = %q, want %q", got, want)
	}
	// Trailing slash must normalize identically to the no-trailing-slash hash.
	if got := KeychainServiceName(home+"/", false); got != want {
		t.Fatalf("managed profile service name with trailing slash = %q, want %q", got, want)
	}
}

func TestParseCredentialPayloadRawAndHexAndNeverRefreshToken(t *testing.T) {
	rawJSON := `{"claudeAiOauth":{"accessToken":"sk-ant-raw-token","refreshToken":"rt-must-be-ignored","expiresAt":1893456000000,"subscriptionType":"max","rateLimitTier":"default_claude_max_20x"}}`

	cred, ok := parseCredentialPayload([]byte(rawJSON), "keychain")
	if !ok {
		t.Fatal("expected raw UTF-8 JSON credential payload to parse")
	}
	if cred.AccessToken != "sk-ant-raw-token" {
		t.Fatalf("AccessToken = %q, want %q", cred.AccessToken, "sk-ant-raw-token")
	}
	if !cred.HasExpiresAt || cred.ExpiresAtMs != 1893456000000 {
		t.Fatalf("ExpiresAt = (%v, %d), want (true, 1893456000000)", cred.HasExpiresAt, cred.ExpiresAtMs)
	}
	if cred.Plan != "Max 20x" {
		t.Fatalf("Plan = %q, want %q", cred.Plan, "Max 20x")
	}
	if cred.Source != "keychain" {
		t.Fatalf("Source = %q, want keychain", cred.Source)
	}

	// Hex-encoded UTF-8 payload (as macOS security -w outputs for non-ASCII/long blobs).
	hexPayload := hex.EncodeToString([]byte(rawJSON)) + "\n"
	credHex, ok := parseCredentialPayload([]byte(hexPayload), "keychain")
	if !ok {
		t.Fatal("expected hex-encoded UTF-8 credential payload to parse")
	}
	if credHex.AccessToken != "sk-ant-raw-token" || credHex.Plan != "Max 20x" || credHex.ExpiresAtMs != 1893456000000 {
		t.Fatalf("hex credential mismatch: %+v", credHex)
	}

	// 0x-prefixed hex payload with embedded newlines.
	prefixedHex := "0x" + hexPayload[:16] + "\n" + hexPayload[16:]
	credPrefixed, ok := parseCredentialPayload([]byte(prefixedHex), "keychain")
	if !ok || credPrefixed.AccessToken != "sk-ant-raw-token" {
		t.Fatalf("0x-prefixed hex credential failed: ok=%v cred=%+v", ok, credPrefixed)
	}

	// ISO-8601 expiresAt string and numeric seconds expiresAt.
	isoJSON := `{"claudeAiOauth":{"accessToken":"sk-ant-iso","expiresAt":"2030-01-01T00:00:00Z","subscriptionType":"pro"}}`
	credISO, ok := parseCredentialPayload([]byte(isoJSON), "file")
	if !ok || !credISO.HasExpiresAt || credISO.ExpiresAtMs != 1893456000000 || credISO.Plan != "Pro" {
		t.Fatalf("ISO expiresAt parse failed: ok=%v cred=%+v", ok, credISO)
	}

	secJSON := `{"claudeAiOauth":{"accessToken":"sk-ant-sec","expiresAt":1893456000,"subscriptionType":"team"}}`
	credSec, ok := parseCredentialPayload([]byte(secJSON), "file")
	if !ok || !credSec.HasExpiresAt || credSec.ExpiresAtMs != 1893456000000 || credSec.Plan != "Team" {
		t.Fatalf("seconds expiresAt parse failed: ok=%v cred=%+v", ok, credSec)
	}

	// Empty accessToken must be rejected.
	if _, ok := parseCredentialPayload([]byte(`{"claudeAiOauth":{"accessToken":"  ","refreshToken":"rt-only"}}`), "file"); ok {
		t.Fatal("expected empty accessToken to be rejected")
	}
}
