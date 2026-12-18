//go:build herdraccounts_test

package antigravity

import (
	"os"
	"strconv"
	"strings"
	"time"
)

const defaultQuotaProbeTimeout = 15 * time.Second

// quotaProbeTimeout honors HERDR_ACCOUNTS_TEST_QUOTA_TIMEOUT_MS strictly in
// builds compiled with -tags herdraccounts_test so E2E timeout tests finish quickly.
func quotaProbeTimeout() time.Duration {
	if raw := strings.TrimSpace(os.Getenv("HERDR_ACCOUNTS_TEST_QUOTA_TIMEOUT_MS")); raw != "" {
		if ms, err := strconv.Atoi(raw); err == nil && ms > 0 {
			return time.Duration(ms) * time.Millisecond
		}
	}
	return defaultQuotaProbeTimeout
}
