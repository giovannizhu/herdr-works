//go:build !herdraccounts_test

package antigravity

import (
	"testing"
	"time"
)

func TestProductionQuotaTimeoutIgnoresTestEnvVar(t *testing.T) {
	t.Setenv("HERDR_ACCOUNTS_TEST_QUOTA_TIMEOUT_MS", "50")
	if got := quotaProbeTimeout(); got != 15*time.Second {
		t.Fatalf("production quotaProbeTimeout() = %v, want 15s", got)
	}
}
