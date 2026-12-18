package antigravity

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/harness"
)

// Captured from real `agy 1.5.32` (`agy usage --json` on Linux).
const realAgyUsagePayload = `{
  "conversation_id": "",
  "status": "SUCCESS",
  "response": "Gemini Models\tWeekly Limit Remaining\t76%\t2026-12-20T01:29:03Z\nGemini Models\tFive Hour Limit Remaining\t89%\t2026-12-16T17:40:33Z\nClaude and GPT models\tWeekly Limit Remaining\t100%\t\nClaude and GPT models\tFive Hour Limit Remaining\t100%\t\n",
  "duration_seconds": 0,
  "num_turns": 0,
  "command": {
    "name": "usage",
    "data": {
      "description": "Within each group, models share a weekly limit and a 5-hour limit.",
      "groups": [
        {
          "name": "Gemini Models",
          "description": "Models within this group: Gemini 4 Neon, Gemini 4 Carbon",
          "buckets": [
            {
              "id": "gemini-weekly",
              "name": "Weekly Limit Remaining",
              "window": "weekly",
              "remaining_fraction": 0.7564598917961121,
              "reset_time": "2026-12-20T01:29:03Z"
            },
            {
              "id": "gemini-5h",
              "name": "Five Hour Limit Remaining",
              "window": "5h",
              "remaining_fraction": 0.894329845905304,
              "reset_time": "2026-12-16T17:40:33Z"
            }
          ]
        },
        {
          "name": "Claude and GPT models",
          "description": "Models within this group: Claude Opus 5.5, Claude Sonnet 5.5",
          "buckets": [
            {
              "id": "3p-weekly",
              "name": "Weekly Limit Remaining",
              "window": "weekly",
              "remaining_fraction": 1
            },
            {
              "id": "3p-5h",
              "name": "Five Hour Limit Remaining",
              "window": "5h",
              "remaining_fraction": 1
            }
          ]
        }
      ]
    }
  }
}`

func TestParseUsagePayloadDualPoolRoundingAndResetTimes(t *testing.T) {
	parsed := ParseUsagePayload([]byte(realAgyUsagePayload))
	if parsed.Status != harness.QuotaStatusOK || parsed.ErrorCode != "" {
		t.Fatalf("ParseUsagePayload got status=%q err=%q, want ok/''", parsed.Status, parsed.ErrorCode)
	}
	if len(parsed.Windows) != 4 {
		t.Fatalf("expected 4 windows, got %d: %+v", len(parsed.Windows), parsed.Windows)
	}

	// Within each group, 5h orders before weekly; group order is preserved.
	want5hReset := time.Date(2026, 12, 16, 17, 40, 33, 0, time.UTC).UnixMilli()
	wantWeeklyReset := time.Date(2026, 12, 20, 1, 29, 3, 0, time.UTC).UnixMilli()

	w0 := parsed.Windows[0]
	if w0.ID != "gemini-5h" || w0.Label != "5h" || w0.Group != "Gemini Models" || w0.UsedPct != 11 {
		t.Fatalf("windows[0] = %+v, want gemini-5h/5h/Gemini Models/11%%", w0)
	}
	if w0.ResetsAt == nil || *w0.ResetsAt != want5hReset {
		t.Fatalf("windows[0].ResetsAt = %v, want %d", w0.ResetsAt, want5hReset)
	}

	w1 := parsed.Windows[1]
	if w1.ID != "gemini-weekly" || w1.Label != "weekly" || w1.Group != "Gemini Models" || w1.UsedPct != 24 {
		t.Fatalf("windows[1] = %+v, want gemini-weekly/weekly/Gemini Models/24%%", w1)
	}
	if w1.ResetsAt == nil || *w1.ResetsAt != wantWeeklyReset {
		t.Fatalf("windows[1].ResetsAt = %v, want %d", w1.ResetsAt, wantWeeklyReset)
	}

	w2 := parsed.Windows[2]
	if w2.ID != "3p-5h" || w2.Label != "5h" || w2.Group != "Claude and GPT models" || w2.UsedPct != 0 || w2.ResetsAt != nil {
		t.Fatalf("windows[2] = %+v, want 3p-5h/5h/Claude and GPT models/0%%/nil", w2)
	}

	w3 := parsed.Windows[3]
	if w3.ID != "3p-weekly" || w3.Label != "weekly" || w3.Group != "Claude and GPT models" || w3.UsedPct != 0 || w3.ResetsAt != nil {
		t.Fatalf("windows[3] = %+v, want 3p-weekly/weekly/Claude and GPT models/0%%/nil", w3)
	}
}

func TestParseUsagePayloadClampingDynamicGroupsAndSentinels(t *testing.T) {
	body := `{
  "status": "SUCCESS",
  "command": {
    "name": "usage",
    "data": {
      "description": "Within each group, models share a weekly limit and a 5-hour limit.",
      "groups": [
        {
          "name": "Future Multimodal Pool",
          "buckets": [
            {"id": "mm-daily", "window": "daily", "remaining_fraction": -0.25, "reset_time": "1970-01-01T00:00:00Z"},
            {"id": "mm-5h", "window": "5h", "remaining_fraction": 1.4, "reset_time": "2030-05-01T12:30:00.500Z"},
            {"id": "mm-boundary", "window": "monthly", "remaining_fraction": 0.1, "reset_time": "not-a-timestamp"}
          ]
        }
      ]
    }
  }
}`
	parsed := ParseUsagePayload([]byte(body))
	if parsed.Status != harness.QuotaStatusOK || parsed.ErrorCode != "" {
		t.Fatalf("got status=%q err=%q, want ok/''", parsed.Status, parsed.ErrorCode)
	}
	if len(parsed.Windows) != 3 {
		t.Fatalf("expected 3 windows, got %+v", parsed.Windows)
	}

	// Sorted: 5h -> daily -> monthly
	if parsed.Windows[0].ID != "mm-5h" || parsed.Windows[0].UsedPct != 0 || parsed.Windows[0].Group != "Future Multimodal Pool" {
		t.Fatalf("windows[0] = %+v, want mm-5h clamped to 0%%", parsed.Windows[0])
	}
	wantNanoMs := time.Date(2030, 5, 1, 12, 30, 0, 500_000_000, time.UTC).UnixMilli()
	if parsed.Windows[0].ResetsAt == nil || *parsed.Windows[0].ResetsAt != wantNanoMs {
		t.Fatalf("windows[0].ResetsAt = %v, want %d", parsed.Windows[0].ResetsAt, wantNanoMs)
	}
	if parsed.Windows[1].ID != "mm-daily" || parsed.Windows[1].UsedPct != 100 || parsed.Windows[1].ResetsAt != nil {
		t.Fatalf("windows[1] = %+v, want mm-daily clamped to 100%% with nil sentinel reset", parsed.Windows[1])
	}
	if parsed.Windows[2].ID != "mm-boundary" || parsed.Windows[2].UsedPct != 90 || parsed.Windows[2].ResetsAt != nil {
		t.Fatalf("windows[2] = %+v, want mm-boundary at 90%% with nil invalid reset", parsed.Windows[2])
	}
}

func TestParseUsagePayloadInvalidEmptyAndErrorEnvelopes(t *testing.T) {
	// Empty stdout -> error/invalid_response
	if p := ParseUsagePayload(nil); p.Status != harness.QuotaStatusError || p.ErrorCode != "invalid_response" {
		t.Fatalf("nil payload = %+v, want error/invalid_response", p)
	}
	// Malformed JSON -> error/invalid_response
	if p := ParseUsagePayload([]byte("not json secret-token")); p.Status != harness.QuotaStatusError || p.ErrorCode != "invalid_response" {
		t.Fatalf("malformed payload = %+v, want error/invalid_response", p)
	}
	// Valid SUCCESS with zero groups -> unavailable/empty_usage
	if p := ParseUsagePayload([]byte(`{"status":"SUCCESS","command":{"name":"usage","data":{"groups":[]}}}`)); p.Status != harness.QuotaStatusUnavailable || p.ErrorCode != "empty_usage" {
		t.Fatalf("empty groups = %+v, want unavailable/empty_usage", p)
	}
	// JSON error envelope indicating unauthenticated -> unavailable/not_signed_in
	if p := ParseUsagePayload([]byte(`{"status":"ERROR","error":"Please sign in to view account usage"}`)); p.Status != harness.QuotaStatusUnavailable || p.ErrorCode != "not_signed_in" {
		t.Fatalf("auth error envelope = %+v, want unavailable/not_signed_in", p)
	}
	// JSON error envelope indicating rate limit -> rate_limited with >= 10m backoff
	pRate := ParseUsagePayload([]byte(`{"status":"ERROR","error":"HTTP 429 Too Many Requests; retry after 30s"}`))
	if pRate.Status != harness.QuotaStatusRateLimited || pRate.ErrorCode != "rate_limited" || pRate.RetryAfterMs == nil || *pRate.RetryAfterMs != MinRateLimitBackoffMs {
		t.Fatalf("rate limit envelope = %+v, want rate_limited with clamped backoff", pRate)
	}
	// Unrelated numeric substring "14290" must NOT be misclassified as rate_limited
	pGeneric := ParseUsagePayload([]byte(`{"status":"ERROR","error":"worker pid 14290 exited unexpectedly"}`))
	if pGeneric.Status != harness.QuotaStatusError || pGeneric.ErrorCode != "command_failed" {
		t.Fatalf("generic error with 429 substring = %+v, want error/command_failed", pGeneric)
	}
}

func setupQuotaTestManager(t *testing.T, agyScript string, compatible bool) (*Manager, string) {
	t.Helper()
	tmp := t.TempDir()
	home := filepath.Join(tmp, "home")
	binDir := filepath.Join(tmp, "bin")
	for _, d := range []string{home, binDir} {
		if err := os.MkdirAll(d, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	header := "#!/bin/sh\n"
	if compatible {
		header += "# compat markers: AGY_CLI_FORCE_FILE_TOKEN_STORAGE app_data_dir\n"
	}
	if agyScript != "" {
		if err := os.WriteFile(filepath.Join(binDir, "agy"), []byte(header+agyScript+"\n"), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	t.Setenv("HOME", home)
	t.Setenv("PATH", binDir+":/usr/bin:/bin")
	t.Setenv("HERDR_ACCOUNTS_NO_SYSTEM_FALLBACK", "1")
	t.Setenv("HERDR_ACCOUNTS_ANTIGRAVITY_ROOT", "")
	t.Setenv("AGY_PROFILES_ROOT", "")

	mgr, err := NewManager()
	if err != nil {
		t.Fatalf("NewManager: %v", err)
	}
	return mgr, tmp
}

func TestProbeQuotaBoundedConcurrencyAndTimeout(t *testing.T) {
	tmp := t.TempDir()
	activeDir := filepath.Join(tmp, "active")
	peakLog := filepath.Join(tmp, "peaks.log")
	if err := os.MkdirAll(activeDir, 0o755); err != nil {
		t.Fatal(err)
	}

	script := fmt.Sprintf(`
f=%q/$$
: > "$f"
cnt=$(ls %q | wc -l | tr -d ' ')
echo "$cnt" >> %q
sleep 0.12
rm -f "$f"
cat <<'JSON'
%s
JSON
`, activeDir, activeDir, peakLog, realAgyUsagePayload)

	mgr, _ := setupQuotaTestManager(t, script, true)
	for i := 1; i <= 5; i++ {
		name := fmt.Sprintf("acc%d", i)
		if _, err := mgr.Create(name); err != nil {
			t.Fatalf("Create %s: %v", name, err)
		}
		d, _ := mgr.Paths.AccountDir(name)
		if err := os.WriteFile(filepath.Join(d.Dir, "antigravity-oauth-token-unified"), []byte("tok"), 0o600); err != nil {
			t.Fatal(err)
		}
	}

	hq, err := mgr.ProbeQuota(context.Background(), "")
	if err != nil {
		t.Fatalf("ProbeQuota: %v", err)
	}
	if len(hq.Accounts) != 6 {
		t.Fatalf("expected 6 account readings, got %d", len(hq.Accounts))
	}
	for _, a := range hq.Accounts {
		if a.Source != harness.QuotaSourceAntigravityCLI || a.Status != harness.QuotaStatusOK || len(a.Windows) != 4 {
			t.Fatalf("unexpected account reading for %s: %+v", a.ID, a)
		}
	}

	rawPeaks, err := os.ReadFile(peakLog)
	if err != nil {
		t.Fatalf("read peaks log: %v", err)
	}
	maxConc := 0
	for _, line := range strings.Split(strings.TrimSpace(string(rawPeaks)), "\n") {
		if n, convErr := strconv.Atoi(strings.TrimSpace(line)); convErr == nil && n > maxConc {
			maxConc = n
		}
	}
	if maxConc > maxQuotaConcurrency {
		t.Fatalf("peak concurrency = %d, exceeded cap %d", maxConc, maxQuotaConcurrency)
	}
	if maxConc < 2 {
		t.Fatalf("peak concurrency = %d, expected parallel execution (>= 2)", maxConc)
	}

	// Timeout check: parent context deadline expires before probe completes.
	slowMgr, _ := setupQuotaTestManager(t, "sleep 5\n", true)
	ctx, cancel := context.WithTimeout(context.Background(), 120*time.Millisecond)
	defer cancel()
	hqSlow, err := slowMgr.ProbeQuota(ctx, "default")
	if err != nil {
		t.Fatalf("ProbeQuota timeout: %v", err)
	}
	if len(hqSlow.Accounts) != 1 || hqSlow.Accounts[0].Status != harness.QuotaStatusError ||
		hqSlow.Accounts[0].ErrorCode == nil || *hqSlow.Accounts[0].ErrorCode != "timeout" {
		t.Fatalf("expected error/timeout, got %+v", hqSlow.Accounts)
	}
}

func TestProbeQuotaFailClosedUnauthRateLimitSourceFilterAndIdentityRefresh(t *testing.T) {
	// 1. Incompatible binary: Managed Profiles refuse fail-closed without executing agy; default still probes.
	tmp := t.TempDir()
	managedRan := filepath.Join(tmp, "managed-ran")
	incompatScript := fmt.Sprintf(`
for arg in "$@"; do
  case "$arg" in
    --app_data_dir=*)
      : > %q
      exit 0
      ;;
  esac
done
cat <<'JSON'
%s
JSON
`, managedRan, realAgyUsagePayload)

	mgr, _ := setupQuotaTestManager(t, incompatScript, false)
	if _, err := mgr.Create("acc2"); err != nil {
		t.Fatalf("Create acc2: %v", err)
	}
	d2, _ := mgr.Paths.AccountDir("acc2")
	if err := os.WriteFile(filepath.Join(d2.Dir, "antigravity-oauth-token-unified"), []byte("tok"), 0o600); err != nil {
		t.Fatal(err)
	}

	hq, err := mgr.ProbeQuota(context.Background(), "")
	if err != nil {
		t.Fatalf("ProbeQuota incompat: %v", err)
	}
	if _, statErr := os.Stat(managedRan); !os.IsNotExist(statErr) {
		t.Fatalf("incompatible agy binary was executed for Managed Profile!")
	}
	if len(hq.Accounts) != 2 {
		t.Fatalf("expected 2 accounts, got %+v", hq.Accounts)
	}
	if hq.Accounts[0].ID != "default" || hq.Accounts[0].Status != harness.QuotaStatusOK {
		t.Fatalf("default must still probe on incompatible binary: %+v", hq.Accounts[0])
	}
	if hq.Accounts[1].ID != "acc2" || hq.Accounts[1].Status != harness.QuotaStatusUnavailable ||
		hq.Accounts[1].ErrorCode == nil || *hq.Accounts[1].ErrorCode != CodeAgyIncompatible {
		t.Fatalf("acc2 must fail closed with agy_incompatible: %+v", hq.Accounts[1])
	}

	// 2. Compatible binary with revoked, rate-limited, unsigned-in, and identity-refreshing accounts.
	sentinel := "ya29.top-secret-token-value"
	mixedScript := fmt.Sprintf(`
case "$*" in
  *"agy-profiles/revoked"*)
    echo "Error: Please sign in to view account usage. %s" >&2
    exit 1
    ;;
  *"agy-profiles/limited"*)
    echo "Error: HTTP 429 Too Many Requests; retry after 900s %s" >&2
    exit 1
    ;;
  *"agy-profiles/refreshed"*)
    printf 'I1216 12:30:00.000000 1 server_oauth.go:382] applyAuthResult: email=fresh@example.com, authMethod=consumer, quotaProject=\n' >> "$HOME/.gemini/agy-profiles/refreshed/cli.log"
    echo '{"status":"SUCCESS","command":{"name":"usage","data":{"groups":[{"name":"Gemini Models","buckets":[{"id":"gemini-5h","window":"5h","remaining_fraction":0.8}]}]}}}'
    exit 0
    ;;
  *)
    echo '{"status":"SUCCESS","command":{"name":"usage","data":{"groups":[{"name":"Gemini Models","buckets":[{"id":"gemini-5h","window":"5h","remaining_fraction":0.5}]}]}}}'
    exit 0
    ;;
esac
`, sentinel, sentinel)
	mgr2, _ := setupQuotaTestManager(t, mixedScript, true)
	for _, name := range []string{"unsigned", "revoked", "limited", "refreshed"} {
		if _, err := mgr2.Create(name); err != nil {
			t.Fatalf("Create %s: %v", name, err)
		}
		if name != "unsigned" {
			d, _ := mgr2.Paths.AccountDir(name)
			if err := os.WriteFile(filepath.Join(d.Dir, "antigravity-oauth-token-unified"), []byte(sentinel), 0o600); err != nil {
				t.Fatal(err)
			}
		}
	}

	hq2, err := mgr2.ProbeQuota(context.Background(), "", harness.QuotaSourceAntigravityCLI)
	if err != nil {
		t.Fatalf("ProbeQuota mixed: %v", err)
	}
	byID := map[string]harness.AccountQuota{}
	for _, a := range hq2.Accounts {
		byID[a.ID] = a
		if a.ErrorCode != nil && strings.Contains(*a.ErrorCode, sentinel) {
			t.Fatalf("secret leaked in errorCode for %s", a.ID)
		}
	}
	if a := byID["unsigned"]; a.Status != harness.QuotaStatusUnavailable || a.ErrorCode == nil || *a.ErrorCode != "not_signed_in" {
		t.Fatalf("unsigned = %+v, want unavailable/not_signed_in", a)
	}
	if a := byID["revoked"]; a.Status != harness.QuotaStatusUnavailable || a.ErrorCode == nil || *a.ErrorCode != "not_signed_in" {
		t.Fatalf("revoked = %+v, want unavailable/not_signed_in", a)
	}
	if a := byID["limited"]; a.Status != harness.QuotaStatusRateLimited || a.ErrorCode == nil || *a.ErrorCode != "rate_limited" ||
		a.RetryAfterMs == nil || *a.RetryAfterMs != 900_000 {
		t.Fatalf("limited = %+v, want rate_limited with 900000ms", a)
	}
	if a := byID["refreshed"]; a.Status != harness.QuotaStatusOK || a.Plan != "" {
		t.Fatalf("refreshed = %+v, want ok with empty plan", a)
	}
	// Verify identity cache refreshed from real cli.log applyAuthResult without mutating auth token.
	dRef, _ := mgr2.Paths.AccountDir("refreshed")
	ident := mgr2.InspectProfileIdentity(dRef, "", false)
	if !ident.LoggedIn || ident.Email != "fresh@example.com" || ident.AuthMethod != "consumer" {
		t.Fatalf("identity cache not refreshed after quota: %+v", ident)
	}

	// Source filter excluding antigravity-cli returns empty slice without probing.
	hqNone, err := mgr2.ProbeQuota(context.Background(), "", harness.QuotaSourceNone)
	if err != nil {
		t.Fatalf("ProbeQuota --source none: %v", err)
	}
	if len(hqNone.Accounts) != 0 {
		t.Fatalf("expected 0 accounts for --source none, got %+v", hqNone.Accounts)
	}
}

func TestProbeQuotaPersistsReadingsAndGroupAwareSwitchSuggestion(t *testing.T) {
	script := `
case "$*" in
  *"agy-profiles/gemini-hot"*)
    # Also saturated in Gemini (94%), completely empty in 3P (0%): MUST NOT be recommended.
    echo '{"status":"SUCCESS","command":{"name":"usage","data":{"groups":[{"name":"Gemini Models","buckets":[{"id":"gemini-5h","window":"5h","remaining_fraction":0.06},{"id":"gemini-weekly","window":"weekly","remaining_fraction":0.8}]},{"name":"Claude and GPT models","buckets":[{"id":"3p-5h","window":"5h","remaining_fraction":1.0},{"id":"3p-weekly","window":"weekly","remaining_fraction":1.0}]}]}}}'
    ;;
  *"agy-profiles/gemini-roomy"*)
    # Plenty of Gemini headroom (max 30%), saturated in 3P (98%): MUST be recommended for Gemini!
    echo '{"status":"SUCCESS","command":{"name":"usage","data":{"groups":[{"name":"Gemini Models","buckets":[{"id":"gemini-5h","window":"5h","remaining_fraction":0.8},{"id":"gemini-weekly","window":"weekly","remaining_fraction":0.7}]},{"name":"Claude and GPT models","buckets":[{"id":"3p-5h","window":"5h","remaining_fraction":0.02},{"id":"3p-weekly","window":"weekly","remaining_fraction":0.5}]}]}}}'
    ;;
  *)
    # Default active account: saturated in Gemini 5h (95%), empty in 3P (5%).
    echo '{"status":"SUCCESS","command":{"name":"usage","data":{"groups":[{"name":"Gemini Models","buckets":[{"id":"gemini-5h","window":"5h","remaining_fraction":0.05,"reset_time":"2030-01-01T05:00:00Z"},{"id":"gemini-weekly","window":"weekly","remaining_fraction":0.6}]},{"name":"Claude and GPT models","buckets":[{"id":"3p-5h","window":"5h","remaining_fraction":0.95},{"id":"3p-weekly","window":"weekly","remaining_fraction":0.95}]}]}}}'
    ;;
esac
`
	mgr, _ := setupQuotaTestManager(t, script, true)
	if err := os.MkdirAll(mgr.Paths.DefaultHome, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(mgr.Paths.DefaultHome, "antigravity-oauth-token-unified"), []byte("tok"), 0o600); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"gemini-hot", "gemini-roomy"} {
		if _, err := mgr.Create(name); err != nil {
			t.Fatalf("Create %s: %v", name, err)
		}
		d, _ := mgr.Paths.AccountDir(name)
		if err := os.WriteFile(filepath.Join(d.Dir, "antigravity-oauth-token-unified"), []byte("tok"), 0o600); err != nil {
			t.Fatal(err)
		}
	}

	hq, err := mgr.ProbeQuota(context.Background(), "")
	if err != nil {
		t.Fatalf("ProbeQuota: %v", err)
	}
	if hq.Suggestion == nil {
		t.Fatalf("expected group-aware SwitchSuggestion from ProbeQuota, got nil")
	}
	if hq.Suggestion.FromAccount != "default" || hq.Suggestion.ToAccount != "gemini-roomy" ||
		hq.Suggestion.ToUsedPct != 30 || hq.Suggestion.Window.Group != "Gemini Models" ||
		hq.Suggestion.Window.ID != "gemini-5h" || hq.Suggestion.Window.UsedPct != 95 {
		t.Fatalf("unexpected ProbeQuota suggestion: %+v", hq.Suggestion)
	}

	// Readings file persisted under ProfilesRoot and HarnessStatus surfaces the same suggestion.
	if _, statErr := os.Stat(harness.QuotaReadingsPath(mgr.Paths.ProfilesRoot)); statErr != nil {
		t.Fatalf("expected .quota-readings.json persisted: %v", statErr)
	}
	st, err := mgr.HarnessStatus()
	if err != nil {
		t.Fatalf("HarnessStatus: %v", err)
	}
	if st.Suggestion == nil || st.Suggestion.ToAccount != "gemini-roomy" || st.Suggestion.ToUsedPct != 30 || st.Suggestion.Window.Group != "Gemini Models" {
		t.Fatalf("unexpected HarnessStatus suggestion: %+v", st.Suggestion)
	}
}

