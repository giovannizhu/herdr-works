//go:build herdraccounts_test

package claude

import (
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

const (
	defaultUsageEndpointURL   = "https://api.anthropic.com/api/oauth/usage"
	defaultSecurityBinaryPath = "/usr/bin/security"
	defaultQuotaTimeout       = 6 * time.Second
	// defaultMagpieQuotaTimeout bounds `magpie quota --json`, which asks every
	// vendor afresh (seconds). It stays under the mod's 30 s exec budget.
	defaultMagpieQuotaTimeout = 20 * time.Second
)

// usageEndpointURL honors HERDR_ACCOUNTS_TEST_USAGE_URL strictly in builds
// compiled with -tags herdraccounts_test.
func usageEndpointURL() string {
	if override := strings.TrimSpace(os.Getenv("HERDR_ACCOUNTS_TEST_USAGE_URL")); override != "" {
		return override
	}
	return defaultUsageEndpointURL
}

// securityBinaryPath honors HERDR_ACCOUNTS_TEST_SECURITY_BIN (or a stand-in
// "security" on PATH) strictly in builds compiled with -tags herdraccounts_test.
func securityBinaryPath() string {
	if override := strings.TrimSpace(os.Getenv("HERDR_ACCOUNTS_TEST_SECURITY_BIN")); override != "" {
		return override
	}
	if p, err := exec.LookPath("security"); err == nil && p != "" {
		return p
	}
	return defaultSecurityBinaryPath
}

// quotaRequestTimeout honors HERDR_ACCOUNTS_TEST_QUOTA_TIMEOUT_MS strictly in
// builds compiled with -tags herdraccounts_test so timeout E2E tests finish quickly.
func quotaRequestTimeout() time.Duration {
	if raw := strings.TrimSpace(os.Getenv("HERDR_ACCOUNTS_TEST_QUOTA_TIMEOUT_MS")); raw != "" {
		if ms, err := strconv.Atoi(raw); err == nil && ms > 0 {
			return time.Duration(ms) * time.Millisecond
		}
	}
	return defaultQuotaTimeout
}

// magpieQuotaTimeout honors HERDR_ACCOUNTS_TEST_MAGPIE_QUOTA_TIMEOUT_MS strictly
// in builds compiled with -tags herdraccounts_test.
func magpieQuotaTimeout() time.Duration {
	if raw := strings.TrimSpace(os.Getenv("HERDR_ACCOUNTS_TEST_MAGPIE_QUOTA_TIMEOUT_MS")); raw != "" {
		if ms, err := strconv.Atoi(raw); err == nil && ms > 0 {
			return time.Duration(ms) * time.Millisecond
		}
	}
	return defaultMagpieQuotaTimeout
}

// magpieInstallDirs honors HERDR_ACCOUNTS_TEST_MAGPIE_SYSTEM_DIRS (a
// PATH-style list) strictly in builds compiled with -tags herdraccounts_test,
// and is empty otherwise so tests never find this host's own Magpie.
func magpieInstallDirs() []string {
	raw := strings.TrimSpace(os.Getenv("HERDR_ACCOUNTS_TEST_MAGPIE_SYSTEM_DIRS"))
	if raw == "" {
		return nil
	}
	return filepath.SplitList(raw)
}
