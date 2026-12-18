//go:build !herdraccounts_test

package claude

import (
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestProductionSeamsIgnoreTestEnvVars(t *testing.T) {
	fakeDir := t.TempDir()
	fakeSec := filepath.Join(fakeDir, "security")
	if err := os.WriteFile(fakeSec, []byte("#!/bin/sh\necho hijacked\n"), 0o755); err != nil {
		t.Fatal(err)
	}

	t.Setenv("HERDR_ACCOUNTS_TEST_USAGE_URL", "http://127.0.0.1:9999/hijack")
	t.Setenv("HERDR_ACCOUNTS_TEST_SECURITY_BIN", fakeSec)
	t.Setenv("HERDR_ACCOUNTS_TEST_QUOTA_TIMEOUT_MS", "50")
	t.Setenv("PATH", fakeDir+":"+os.Getenv("PATH"))

	if got := usageEndpointURL(); got != defaultUsageEndpointURL {
		t.Fatalf("production usageEndpointURL() = %q, want %q", got, defaultUsageEndpointURL)
	}
	if got := securityBinaryPath(); got != defaultSecurityBinaryPath {
		t.Fatalf("production securityBinaryPath() = %q, want %q", got, defaultSecurityBinaryPath)
	}
	if got := quotaRequestTimeout(); got != 6*time.Second {
		t.Fatalf("production quotaRequestTimeout() = %v, want 6s", got)
	}
}
