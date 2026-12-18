//go:build herdraccounts_test

package claude

import (
	"context"
	"encoding/hex"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestHostCredentialStoreMacOSKeychainReadFallbackAndDelete(t *testing.T) {
	root := t.TempDir()
	defaultHome := filepath.Join(root, ".claude")
	profileHome := filepath.Join(root, ".claude-profiles", "acc2", "home")
	if err := os.MkdirAll(defaultHome, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(profileHome, 0o700); err != nil {
		t.Fatal(err)
	}

	// File-backed stand-in for macOS /usr/bin/security.
	kcDir := filepath.Join(root, "keychain")
	if err := os.MkdirAll(kcDir, 0o700); err != nil {
		t.Fatal(err)
	}
	logFile := filepath.Join(root, "security.log")
	fakeSec := filepath.Join(root, "security")
	script := fmt.Sprintf(`#!/bin/sh
echo "$@" >> %q
cmd="$1"
shift
svc=""
while [ "$#" -gt 0 ]; do
  case "$1" in
    -s) svc="$2"; shift 2 ;;
    -w) shift ;;
    *) shift ;;
  esac
done
file="%s/$(printf '%%s' "$svc" | tr ' /' '__')"
if [ "$cmd" = "find-generic-password" ]; then
  if [ -f "$file" ]; then
    cat "$file"
    exit 0
  fi
  echo "security: SecKeychainSearchCopyNext: The specified item could not be found in the keychain." >&2
  exit 44
elif [ "$cmd" = "delete-generic-password" ]; then
  if [ -f "$file" ]; then
    rm -f "$file"
    exit 0
  fi
  echo "security: SecKeychainSearchCopyNext: The specified item could not be found in the keychain." >&2
  exit 44
fi
exit 1
`, logFile, kcDir)
	if err := os.WriteFile(fakeSec, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}

	t.Setenv("HERDR_ACCOUNTS_TEST_PLATFORM", "macos")
	t.Setenv("HERDR_ACCOUNTS_TEST_SECURITY_BIN", fakeSec)

	store := NewCredentialStore(defaultHome)

	// 1. Default Account reads raw UTF-8 JSON from "Claude Code-credentials".
	defSvc := KeychainServiceName(defaultHome, true)
	defKeyFile := filepath.Join(kcDir, strings.NewReplacer(" ", "_", "/", "_").Replace(defSvc))
	defPayload := `{"claudeAiOauth":{"accessToken":"sk-ant-default-kc","expiresAt":1000,"subscriptionType":"max"}}`
	if err := os.WriteFile(defKeyFile, []byte(defPayload), 0o600); err != nil {
		t.Fatal(err)
	}
	meta := store.ReadMeta(defaultHome, true)
	if !meta.LoggedIn || meta.CredentialSource != "keychain" || meta.Plan != "Max" {
		t.Fatalf("default ReadMeta (even with expired expiresAt) = %+v, want loggedIn=true keychain Max", meta)
	}

	// 2. Managed Profile reads hex-encoded UTF-8 JSON from "Claude Code-credentials-<sha256[:8]>".
	profSvc := KeychainServiceName(profileHome, false)
	profKeyFile := filepath.Join(kcDir, strings.NewReplacer(" ", "_", "/", "_").Replace(profSvc))
	profJSON := `{"claudeAiOauth":{"accessToken":"sk-ant-profile-hex","expiresAt":1999999999000,"subscriptionType":"pro"}}`
	if err := os.WriteFile(profKeyFile, []byte(hex.EncodeToString([]byte(profJSON))), 0o600); err != nil {
		t.Fatal(err)
	}
	profMeta := store.ReadMeta(profileHome, false)
	if !profMeta.LoggedIn || profMeta.CredentialSource != "keychain" || profMeta.Plan != "Pro" {
		t.Fatalf("profile ReadMeta = %+v, want loggedIn=true keychain Pro", profMeta)
	}
	qCred, ok := store.readQuotaCredential(context.Background(), profileHome, false)
	if !ok || qCred.AccessToken != "sk-ant-profile-hex" || qCred.Source != "keychain" {
		t.Fatalf("profile readQuotaCredential = (%+v, %v)", qCred, ok)
	}

	// 3. DeleteProfileCredentials removes Managed Profile's Keychain item and leaves Default untouched.
	deleted, err := store.DeleteProfileCredentials(profileHome)
	if err != nil || !deleted {
		t.Fatalf("DeleteProfileCredentials = (%v, %v), want (true, nil)", deleted, err)
	}
	if _, err := os.Stat(profKeyFile); !os.IsNotExist(err) {
		t.Fatalf("profile keychain file should be deleted, err=%v", err)
	}
	if _, err := os.Stat(defKeyFile); err != nil {
		t.Fatalf("default keychain item must NEVER be touched: %v", err)
	}

	// 4. Deleting an already-missing Keychain item succeeds cleanly with deleted=false.
	deleted2, err := store.DeleteProfileCredentials(profileHome)
	if err != nil || deleted2 {
		t.Fatalf("second DeleteProfileCredentials = (%v, %v), want (false, nil)", deleted2, err)
	}

	// 5. Refuses to delete Default Account's Keychain item even if called directly.
	if deletedDef, err := store.DeleteProfileCredentials(defaultHome); err == nil || deletedDef {
		t.Fatalf("expected error refusing default keychain delete, got (%v, %v)", deletedDef, err)
	}
	if _, err := os.Stat(defKeyFile); err != nil {
		t.Fatalf("default keychain item was deleted despite guard!")
	}

	// 6. When Keychain item is absent, macOS falls back to <configDir>/.credentials.json.
	if err := os.WriteFile(filepath.Join(profileHome, ".credentials.json"), []byte(`{"claudeAiOauth":{"accessToken":"sk-ant-file-fallback","subscriptionType":"team"}}`), 0o600); err != nil {
		t.Fatal(err)
	}
	fbMeta := store.ReadMeta(profileHome, false)
	if !fbMeta.LoggedIn || fbMeta.CredentialSource != "file" || fbMeta.Plan != "Team" {
		t.Fatalf("fallback ReadMeta = %+v, want loggedIn=true file Team", fbMeta)
	}
}
