package claude

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"

	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/apperr"
	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/platform"
)

const (
	defaultKeychainServiceName = "Claude Code-credentials"
	keychainCommandTimeout     = 5 * time.Second
	errSecItemNotFoundExitCode = 44
)

// KeychainServiceName computes the macOS Login Keychain service name for a
// Claude Code Account:
//   - Default Account: "Claude Code-credentials"
//   - Managed Profile: "Claude Code-credentials-<sha256(normalizedAbsPathNoTrailingSlash)[:8]>"
func KeychainServiceName(configDir string, isDefault bool) string {
	if isDefault {
		return defaultKeychainServiceName
	}
	normalized := normalizeNoTrailingSlash(configDir)
	sum := sha256.Sum256([]byte(normalized))
	return defaultKeychainServiceName + "-" + hex.EncodeToString(sum[:])[:8]
}

func normalizeNoTrailingSlash(p string) string {
	cleaned := filepath.Clean(strings.TrimSpace(p))
	if len(cleaned) > 1 {
		cleaned = strings.TrimRight(cleaned, string(filepath.Separator))
	}
	return cleaned
}

// HostCredentialStore reads credentials on macOS via /usr/bin/security with
// <configDir>/.credentials.json fallback, and on Linux directly from
// <configDir>/.credentials.json. On macOS it also removes Managed Profile
// Keychain items on profile removal while guarding the Default Account item.
type HostCredentialStore struct {
	defaultHome string
}

// NewCredentialStore creates a platform-aware CredentialStore for the host.
func NewCredentialStore(defaultHome string) *HostCredentialStore {
	return &HostCredentialStore{
		defaultHome: normalizeNoTrailingSlash(defaultHome),
	}
}

// ReadMeta returns strictly non-secret login presence, source, and plan metadata.
func (s *HostCredentialStore) ReadMeta(configDir string, isDefault bool) CredentialMeta {
	cred, ok := s.readQuotaCredential(context.Background(), configDir, isDefault)
	if !ok {
		return CredentialMeta{}
	}
	return CredentialMeta{
		LoggedIn:         true,
		CredentialSource: cred.Source,
		Plan:             cred.Plan,
	}
}

func (s *HostCredentialStore) readQuotaCredential(ctx context.Context, configDir string, isDefault bool) (quotaCredential, bool) {
	if platform.IsMacOS() {
		svc := KeychainServiceName(configDir, isDefault)
		if raw, err := readKeychainRaw(ctx, svc); err == nil {
			if cred, ok := parseCredentialPayload(raw, "keychain"); ok {
				return cred, true
			}
		}
	}
	return readFileCredential(configDir)
}

// DeleteProfileCredentials deletes a Managed Profile's macOS Keychain item by
// default during `remove`. It is a no-op on non-macOS hosts, treats a missing
// Keychain item as success (deleted=false, err=nil), and refuses to touch the
// Default Account's Keychain item.
func (s *HostCredentialStore) DeleteProfileCredentials(normalizedHome string) (bool, error) {
	cleanHome := normalizeNoTrailingSlash(normalizedHome)
	if cleanHome == "" || cleanHome == "." || (s.defaultHome != "" && cleanHome == s.defaultHome) {
		return false, apperr.New(apperr.ExitInvalid, "invalid_keychain_target",
			"refusing to delete Default Account Keychain item")
	}
	svc := KeychainServiceName(cleanHome, false)
	if svc == defaultKeychainServiceName {
		return false, apperr.New(apperr.ExitInvalid, "invalid_keychain_target",
			"refusing to delete Default Account Keychain item")
	}
	if !platform.IsMacOS() {
		return false, nil
	}
	return deleteKeychainItem(context.Background(), svc)
}

func readKeychainRaw(ctx context.Context, service string) ([]byte, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	tctx, cancel := context.WithTimeout(ctx, keychainCommandTimeout)
	defer cancel()

	cmd := exec.CommandContext(tctx, securityBinaryPath(), "find-generic-password", "-s", service, "-w")
	var stdout, stderr bytes.Buffer
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr
	if err := cmd.Run(); err != nil {
		// Never include stdout/stderr in error strings to guarantee zero leakage.
		return nil, errors.New("keychain lookup failed")
	}
	return stdout.Bytes(), nil
}

func deleteKeychainItem(ctx context.Context, service string) (bool, error) {
	return deleteKeychainItemArgs(ctx, "delete-generic-password", "-s", service)
}

// deleteKeychainItemArgs runs one security delete command and treats a missing
// item as success (deleted=false).
func deleteKeychainItemArgs(ctx context.Context, args ...string) (bool, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	tctx, cancel := context.WithTimeout(ctx, keychainCommandTimeout)
	defer cancel()

	cmd := exec.CommandContext(tctx, securityBinaryPath(), args...)
	var stdout, stderr bytes.Buffer
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr
	err := cmd.Run()
	if err == nil {
		return true, nil
	}
	if tctx.Err() != nil {
		return false, errors.New("keychain delete timed out")
	}
	var exitErr *exec.ExitError
	if errors.As(err, &exitErr) && exitErr.ExitCode() == errSecItemNotFoundExitCode {
		return false, nil
	}
	lowerStderr := strings.ToLower(stderr.String())
	if strings.Contains(lowerStderr, "could not be found") ||
		strings.Contains(lowerStderr, "not found") ||
		strings.Contains(lowerStderr, "errsecitemnotfound") {
		return false, nil
	}
	if errors.Is(err, os.ErrNotExist) || errors.Is(err, exec.ErrNotFound) {
		return false, errors.New("macOS security CLI unavailable")
	}
	return false, fmt.Errorf("keychain delete exited with error")
}
