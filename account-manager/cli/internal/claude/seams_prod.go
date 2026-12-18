//go:build !herdraccounts_test

package claude

import "time"

const (
	defaultUsageEndpointURL   = "https://api.anthropic.com/api/oauth/usage"
	defaultSecurityBinaryPath = "/usr/bin/security"
	defaultQuotaTimeout       = 6 * time.Second
	// defaultMagpieQuotaTimeout bounds `magpie quota --json`, which asks every
	// vendor afresh (seconds). It stays under the mod's 30 s exec budget.
	defaultMagpieQuotaTimeout = 20 * time.Second
)

// usageEndpointURL returns the hardcoded Anthropic OAuth usage endpoint.
// Production builds never honor environment overrides so OAuth Bearer tokens
// can never be redirected.
func usageEndpointURL() string {
	return defaultUsageEndpointURL
}

// securityBinaryPath returns the hardcoded macOS Keychain CLI path.
func securityBinaryPath() string {
	return defaultSecurityBinaryPath
}

// quotaRequestTimeout returns the fixed 6-second per-Account HTTP timeout.
func quotaRequestTimeout() time.Duration {
	return defaultQuotaTimeout
}

// magpieQuotaTimeout returns the fixed bound on Magpie's quota command.
func magpieQuotaTimeout() time.Duration {
	return defaultMagpieQuotaTimeout
}

// magpieInstallDirs lists the system folders Magpie is commonly installed to
// outside a non-interactive PATH (Homebrew on Apple silicon, /usr/local).
func magpieInstallDirs() []string {
	return []string{"/opt/homebrew/bin", "/usr/local/bin"}
}
