//go:build !herdraccounts_test

package antigravity

import "time"

const defaultQuotaProbeTimeout = 15 * time.Second

// quotaProbeTimeout returns the fixed 15-second per-Account timeout for `agy usage --json`.
func quotaProbeTimeout() time.Duration {
	return defaultQuotaProbeTimeout
}
