//go:build herdraccounts_test

package antigravity

import (
	"testing"
	"time"
)

func TestTestSeamQuotaTimeoutHonorsTestEnvVar(t *testing.T) {
	t.Setenv("HERDR_ACCOUNTS_TEST_QUOTA_TIMEOUT_MS", "250")
	if got := quotaProbeTimeout(); got != 250*time.Millisecond {
		t.Fatalf("test-seam quotaProbeTimeout() = %v, want 250ms", got)
	}
	t.Setenv("HERDR_ACCOUNTS_TEST_QUOTA_TIMEOUT_MS", "")
	if got := quotaProbeTimeout(); got != 15*time.Second {
		t.Fatalf("default test-seam quotaProbeTimeout() = %v, want 15s", got)
	}
}
