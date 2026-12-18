package classifier_test

import (
	"testing"
	"time"

	"github.com/giovannizhu/herdr-works/agy-auto-resume/cli/internal/classifier"
)

func TestClassifyTimedQuotaErrors(t *testing.T) {
	now := time.Date(2026, 12, 10, 10, 0, 0, 0, time.UTC)

	tests := []struct {
		name         string
		reason       string
		errText      string
		wantDuration time.Duration
	}{
		{
			name:         "resets in hours minutes seconds",
			reason:       "ERROR",
			errText:      `HTTP 429 RESOURCE_EXHAUSTED: You have exhausted your capacity on this model. Resets in 2h20m2s.`,
			wantDuration: 2*time.Hour + 20*time.Minute + 2*time.Second,
		},
		{
			name:         "quota will reset after duration",
			reason:       "ERROR",
			errText:      `rpc error: code = ResourceExhausted desc = Your quota will reset after 4h52m54s`,
			wantDuration: 4*time.Hour + 52*time.Minute + 54*time.Second,
		},
		{
			name:         "multi-day quota reset without 24h truncation",
			reason:       "ERROR",
			errText:      `429 RESOURCE_EXHAUSTED: quota exceeded. Resets in 6d23h59m59s`,
			wantDuration: 6*24*time.Hour + 23*time.Hour + 59*time.Minute + 59*time.Second,
		},
		{
			name:         "7d+ quota reset without 24h truncation",
			reason:       "ERROR",
			errText:      `HTTP 429 RESOURCE_EXHAUSTED: Resets in 7d2h30m.`,
			wantDuration: 7*24*time.Hour + 2*time.Hour + 30*time.Minute,
		},
		{
			name:         "short seconds reset with spaces",
			reason:       "ERROR",
			errText:      `HTTP 429: rate limit exceeded. Resets in 1m 30s`,
			wantDuration: 90 * time.Second,
		},
		{
			name:         "full enum prefix accepted",
			reason:       "EXECUTOR_TERMINATION_REASON_ERROR",
			errText:      `HTTP 429 RESOURCE_EXHAUSTED: Your quota will reset after 45s.`,
			wantDuration: 45 * time.Second,
		},
		{
			name:         "absolute RFC3339 reset timestamp uses now",
			reason:       "ERROR",
			errText:      `HTTP 429 RESOURCE_EXHAUSTED: Quota will reset at 2026-12-10T12:30:00Z.`,
			wantDuration: 2*time.Hour + 30*time.Minute,
		},
		{
			name:         "absolute RFC3339 reset timestamp with offset uses now",
			reason:       "ERROR",
			errText:      `HTTP 429 RESOURCE_EXHAUSTED: Resets at 2026-12-10T19:15:00+08:00.`,
			wantDuration: 1*time.Hour + 15*time.Minute,
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			got := classifier.Classify(classifier.StopInput{
				TerminationReason: tc.reason,
				Error:             tc.errText,
			}, now)

			if got.Kind != classifier.KindTimedQuota {
				t.Fatalf("Kind = %q, want %q (summary=%q)", got.Kind, classifier.KindTimedQuota, got.Summary)
			}
			if got.ResetDuration != tc.wantDuration {
				t.Fatalf("ResetDuration = %v, want %v", got.ResetDuration, tc.wantDuration)
			}
			if got.Fingerprint == "" {
				t.Fatalf("expected non-empty Incident fingerprint")
			}
			if got.Summary == "" {
				t.Fatalf("expected non-empty error summary")
			}
		})
	}
}

func TestClassifyIgnoresNonQuotaAndExcludedStops(t *testing.T) {
	now := time.Date(2026, 12, 10, 10, 0, 0, 0, time.UTC)

	tests := []struct {
		name    string
		reason  string
		errText string
	}{
		{
			name:    "normal stop NO_TOOL_CALL",
			reason:  "NO_TOOL_CALL",
			errText: "",
		},
		{
			name:    "NO_TOOL_CALL even if error field contains text",
			reason:  "NO_TOOL_CALL",
			errText: "HTTP 429 RESOURCE_EXHAUSTED: Resets in 10m",
		},
		{
			name:    "USER_CANCELED",
			reason:  "USER_CANCELED",
			errText: "user canceled",
		},
		{
			name:    "MAX_INVOCATIONS",
			reason:  "MAX_INVOCATIONS",
			errText: "hit max invocations",
		},
		{
			name:    "MAX_TOKEN_BUDGET_EXCEEDED",
			reason:  "MAX_TOKEN_BUDGET_EXCEEDED",
			errText: "token budget exceeded",
		},
		{
			name:    "HTTP 403 PERMISSION_DENIED account verification",
			reason:  "ERROR",
			errText: "HTTP 403 PERMISSION_DENIED: Verify your account to continue.",
		},
		{
			name:    "HTTP 403 even if text mentions resets in",
			reason:  "ERROR",
			errText: "HTTP 403 PERMISSION_DENIED: Verify your account to continue. Resets in 10m",
		},
		{
			name:    "HTTP 404 not found",
			reason:  "ERROR",
			errText: "HTTP 404 NOT_FOUND: model not found",
		},
		{
			name:    "ordinary tool error",
			reason:  "ERROR",
			errText: "tool run_command failed with exit status 1",
		},
		{
			name:    "empty error message",
			reason:  "ERROR",
			errText: "",
		},
		{
			name:    "local socket unavailable is not API 503 capacity error",
			reason:  "ERROR",
			errText: "tool run_command failed: local unix socket unavailable",
		},
		{
			name:    "HTTP 403 mentioning unavailable is still excluded",
			reason:  "ERROR",
			errText: "HTTP 403 PERMISSION_DENIED: service unavailable until you verify your account",
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			got := classifier.Classify(classifier.StopInput{
				TerminationReason: tc.reason,
				Error:             tc.errText,
			}, now)

			if got.Kind != classifier.KindIgnore {
				t.Fatalf("Kind = %q, want %q", got.Kind, classifier.KindIgnore)
			}
			if got.ResetDuration != 0 {
				t.Fatalf("ResetDuration = %v, want 0", got.ResetDuration)
			}
		})
	}
}

func TestClassifyTransientBackoffErrors(t *testing.T) {
	now := time.Date(2026, 12, 10, 10, 0, 0, 0, time.UTC)

	tests := []struct {
		name    string
		errText string
	}{
		{
			name:    "bare HTTP 429 without reset duration",
			errText: "HTTP 429 RESOURCE_EXHAUSTED: Too many requests",
		},
		{
			name:    "ResourceExhausted without reset duration",
			errText: "rpc error: code = ResourceExhausted desc = quota temporarily exceeded",
		},
		{
			name:    "HTTP 503 UNAVAILABLE no capacity available for model",
			errText: "transport error (Unavailable, HTTP 503): No capacity available for model gemini-4-neon-high on the server",
		},
		{
			name:    "bare UNAVAILABLE capacity message",
			errText: "HTTP 503 UNAVAILABLE: service overloaded, please retry",
		},
		{
			name:    "rpc Unavailable no capacity message without numeric 503",
			errText: "rpc error: code = Unavailable desc = No capacity available for model gemini-4-neon-high",
		},
		{
			name:    "past RFC3339 reset timestamp falls back to transient backoff",
			errText: "HTTP 429 RESOURCE_EXHAUSTED: Resets at 2026-12-10T09:55:00Z",
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			got := classifier.Classify(classifier.StopInput{
				TerminationReason: "ERROR",
				Error:             tc.errText,
			}, now)

			if got.Kind != classifier.KindTransientBackoff {
				t.Fatalf("Kind = %q, want %q", got.Kind, classifier.KindTransientBackoff)
			}
			if got.ResetDuration != 0 {
				t.Fatalf("ResetDuration = %v, want 0 for transient backoff", got.ResetDuration)
			}
			if got.Fingerprint == "" {
				t.Fatalf("expected non-empty fingerprint")
			}
			if got.Summary == "" {
				t.Fatalf("expected non-empty summary")
			}
		})
	}
}

func TestIsErrorTermination(t *testing.T) {
	tests := []struct {
		reason string
		want   bool
	}{
		{"ERROR", true},
		{"  error  ", true},
		{"EXECUTOR_TERMINATION_REASON_ERROR", true},
		{"executor_termination_reason_error", true},
		{"NO_TOOL_CALL", false},
		{"USER_CANCELED", false},
		{"", false},
	}
	for _, tc := range tests {
		if got := classifier.IsErrorTermination(tc.reason); got != tc.want {
			t.Fatalf("IsErrorTermination(%q) = %v, want %v", tc.reason, got, tc.want)
		}
	}
}
