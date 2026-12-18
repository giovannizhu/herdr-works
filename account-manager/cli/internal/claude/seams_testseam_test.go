//go:build herdraccounts_test

package claude

import (
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestEnabledSeamsHonorTestEnvVars(t *testing.T) {
	fakeDir := t.TempDir()
	fakeSec := filepath.Join(fakeDir, "security")
	if err := os.WriteFile(fakeSec, []byte("#!/bin/sh\nexit 0\n"), 0o755); err != nil {
		t.Fatal(err)
	}

	t.Setenv("HERDR_ACCOUNTS_TEST_USAGE_URL", "http://127.0.0.1:18080/usage")
	if got := usageEndpointURL(); got != "http://127.0.0.1:18080/usage" {
		t.Fatalf("usageEndpointURL() = %q", got)
	}

	t.Setenv("HERDR_ACCOUNTS_TEST_SECURITY_BIN", fakeSec)
	if got := securityBinaryPath(); got != fakeSec {
		t.Fatalf("securityBinaryPath() = %q, want %q", got, fakeSec)
	}

	t.Setenv("HERDR_ACCOUNTS_TEST_SECURITY_BIN", "")
	t.Setenv("PATH", fakeDir)
	if got := securityBinaryPath(); got != fakeSec {
		t.Fatalf("securityBinaryPath() via PATH = %q, want %q", got, fakeSec)
	}

	t.Setenv("HERDR_ACCOUNTS_TEST_QUOTA_TIMEOUT_MS", "250")
	if got := quotaRequestTimeout(); got != 250*time.Millisecond {
		t.Fatalf("quotaRequestTimeout() = %v, want 250ms", got)
	}
}
