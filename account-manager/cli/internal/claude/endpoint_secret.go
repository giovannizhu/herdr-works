package claude

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"strings"

	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/fsutil"
	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/platform"
)

// Secret store for API Endpoint keys. On macOS the key lives in the login
// Keychain; elsewhere it lives in an owner-only file next to (never inside)
// the Account's isolated home. Errors never carry store output, so a key can
// never surface through an error message.

const (
	secretStoreKeychain = "keychain"
	secretStoreFile     = "file"

	endpointKeyFile         = "endpoint.key"
	endpointKeychainAccount = "herdr-accounts"
	endpointKeychainPrefix  = "herdr-accounts.api-endpoint."
)

// EndpointSecretStore stores, reads, and deletes API Endpoint keys.
type EndpointSecretStore interface {
	// Put stores key for d, replacing any previous key, and returns the store used.
	Put(d AccountDir, key string) (store string, err error)
	Get(d AccountDir, store string) (string, error)
	Exists(d AccountDir, store string) bool
	Delete(d AccountDir, store string) (deleted bool, err error)
}

func (m *Manager) endpointSecrets() EndpointSecretStore { return hostSecretStore{} }

type hostSecretStore struct{}

// EndpointKeychainService is the Keychain service name of an API Endpoint
// Account's key, derived from its directory like Managed Profile items.
func EndpointKeychainService(d AccountDir) string {
	sum := sha256.Sum256([]byte(normalizeNoTrailingSlash(d.Dir)))
	return endpointKeychainPrefix + hex.EncodeToString(sum[:])[:8]
}

// hostKeyStore is the store Put uses on this Machine.
func hostKeyStore() string {
	if platform.IsMacOS() {
		return secretStoreKeychain
	}
	return secretStoreFile
}

func (hostSecretStore) Put(d AccountDir, key string) (string, error) {
	if platform.IsMacOS() {
		// The command goes through security's interactive mode on stdin so the
		// key never appears in a process listing. validateKey limits the key
		// to characters no command-line parser treats specially, so it is one
		// token; it is checked again here so no caller can skip it.
		if validateKey(key) != nil {
			return "", errors.New("key rejected")
		}
		cmdline := "add-generic-password -U -a " + endpointKeychainAccount +
			" -s " + EndpointKeychainService(d) + " -w " + key + "\n"
		if _, err := runSecurity(cmdline, "-i"); err != nil {
			return "", errors.New("keychain write failed")
		}
		// A key left in a file by an earlier non-Keychain store goes away.
		_ = os.Remove(filepath.Join(d.Dir, endpointKeyFile))
		return secretStoreKeychain, nil
	}
	if err := fsutil.WriteFileAtomic(filepath.Join(d.Dir, endpointKeyFile), []byte(key), 0o600); err != nil {
		return "", errors.New("key file write failed")
	}
	return secretStoreFile, nil
}

func (hostSecretStore) Get(d AccountDir, store string) (string, error) {
	if store == secretStoreKeychain {
		out, err := runSecurity("", "find-generic-password", "-a", endpointKeychainAccount, "-s", EndpointKeychainService(d), "-w")
		if err != nil {
			return "", errors.New("keychain lookup failed")
		}
		return strings.TrimRight(string(out), "\r\n"), nil
	}
	b, err := os.ReadFile(filepath.Join(d.Dir, endpointKeyFile))
	if err != nil {
		return "", errors.New("key file read failed")
	}
	return strings.TrimRight(string(b), "\r\n"), nil
}

func (hostSecretStore) Exists(d AccountDir, store string) bool {
	if store == secretStoreKeychain {
		// Without -w security prints only the item's attributes.
		_, err := runSecurity("", "find-generic-password", "-a", endpointKeychainAccount, "-s", EndpointKeychainService(d))
		return err == nil
	}
	info, err := os.Stat(filepath.Join(d.Dir, endpointKeyFile))
	return err == nil && info.Mode().IsRegular() && info.Size() > 0
}

func (hostSecretStore) Delete(d AccountDir, store string) (bool, error) {
	if store == secretStoreKeychain {
		return deleteKeychainItemArgs(context.Background(),
			"delete-generic-password", "-a", endpointKeychainAccount, "-s", EndpointKeychainService(d))
	}
	err := os.Remove(filepath.Join(d.Dir, endpointKeyFile))
	if err == nil {
		return true, nil
	}
	if errors.Is(err, os.ErrNotExist) {
		return false, nil
	}
	return false, errors.New("key file delete failed")
}

func runSecurity(stdin string, args ...string) ([]byte, error) {
	ctx, cancel := context.WithTimeout(context.Background(), keychainCommandTimeout)
	defer cancel()
	cmd := exec.CommandContext(ctx, securityBinaryPath(), args...)
	if stdin != "" {
		cmd.Stdin = strings.NewReader(stdin)
	}
	var stdout, stderr bytes.Buffer
	cmd.Stdout, cmd.Stderr = &stdout, &stderr
	if err := cmd.Run(); err != nil {
		return nil, errors.New("security command failed")
	}
	// Interactive mode reports a failed command on stderr but may still exit 0.
	if len(args) > 0 && args[0] == "-i" && strings.TrimSpace(stderr.String()) != "" {
		return nil, errors.New("security command failed")
	}
	return stdout.Bytes(), nil
}
