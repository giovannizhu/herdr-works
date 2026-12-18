package e2e

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"strconv"
	"strings"
	"testing"
	"time"
)

// Captured from real `agy 1.5.32` (`agy usage --json` on Linux).
const e2eRealAgyUsageJSON = `{"conversation_id":"","status":"SUCCESS","response":"Gemini Models\tWeekly Limit Remaining\t76%\t2026-12-20T01:29:03Z\nGemini Models\tFive Hour Limit Remaining\t89%\t2026-12-16T17:40:33Z\nClaude and GPT models\tWeekly Limit Remaining\t100%\t\nClaude and GPT models\tFive Hour Limit Remaining\t100%\t\n","duration_seconds":0,"num_turns":0,"command":{"name":"usage","data":{"description":"Within each group, models share a weekly limit and a 5-hour limit.","groups":[{"name":"Gemini Models","buckets":[{"id":"gemini-weekly","name":"Weekly Limit Remaining","window":"weekly","remaining_fraction":0.7564598917961121,"reset_time":"2026-12-20T01:29:03Z"},{"id":"gemini-5h","name":"Five Hour Limit Remaining","window":"5h","remaining_fraction":0.894329845905304,"reset_time":"2026-12-16T17:40:33Z"}]},{"name":"Claude and GPT models","buckets":[{"id":"3p-weekly","name":"Weekly Limit Remaining","window":"weekly","remaining_fraction":1},{"id":"3p-5h","name":"Five Hour Limit Remaining","window":"5h","remaining_fraction":1}]}]}}}`

func agyQuotaMap(t *testing.T, r Result) (map[string]map[string]any, map[string]any) {
	t.Helper()
	doc := r.JSON(t)
	harnesses, _ := doc["harnesses"].(map[string]any)
	agy, ok := harnesses["antigravity"].(map[string]any)
	if !ok {
		t.Fatalf("missing harnesses.antigravity in quota output:\n%s", r)
	}
	rawAccts, _ := agy["accounts"].([]any)
	byID := make(map[string]map[string]any, len(rawAccts))
	for _, item := range rawAccts {
		m := item.(map[string]any)
		byID[m["id"].(string)] = m
	}
	return byID, agy
}

func agySuggestionOf(t *testing.T, r Result) map[string]any {
	t.Helper()
	harnesses, _ := r.JSON(t)["harnesses"].(map[string]any)
	agy, ok := harnesses["antigravity"].(map[string]any)
	if !ok {
		t.Fatalf("missing harnesses.antigravity:\n%s", r)
	}
	raw, present := agy["suggestion"]
	if !present {
		t.Fatalf("harnesses.antigravity.suggestion missing:\n%s", r)
	}
	if raw == nil {
		return nil
	}
	return raw.(map[string]any)
}

func seedSignedInAgyProfile(t *testing.T, env *Env, name, tokenSentinel string) string {
	t.Helper()
	env.MustRun("create", "--harness", "antigravity", name, "--json")
	dir := filepath.Join(env.AgyProfilesRoot, name)
	env.WriteFile(filepath.Join(dir, "antigravity-oauth-token-unified"), tokenSentinel)
	return dir
}

func TestAntigravityQuotaDualPoolAndLaunchSpecs(t *testing.T) {
	env := NewEnv(t)
	invLog := filepath.Join(env.Root, "agy-invocations.log")
	sentinel := "ya29.super-secret-oauth-token-must-never-leak"

	env.InstallStandInAgy(fmt.Sprintf(`
printf 'ARGS=%%s|HOME=%%s|FORCE=%%s|ACCT=%%s|INJ=%%s\n' "$*" "${HOME-<unset>}" "${AGY_CLI_FORCE_FILE_TOKEN_STORAGE-<unset>}" "${HERDR_ACCOUNTS_ACCOUNT-<unset>}" "${HERDR_ACCOUNTS_INJECTED_APP_DATA_DIR-<unset>}" >> %q
case "$*" in
  *"--app_data_dir=agy-profiles/work"*)
    # Include a dynamic 3rd group plus out-of-range fractions to verify clamping and dynamic parsing.
    cat <<'JSON'
{"status":"SUCCESS","command":{"name":"usage","data":{"groups":[{"name":"Gemini Models","buckets":[{"id":"gemini-weekly","window":"weekly","remaining_fraction":0.25,"reset_time":"2030-01-08T00:00:00Z"},{"id":"gemini-5h","window":"5h","remaining_fraction":0.0,"reset_time":"2030-01-01T05:00:00Z"}]},{"name":"Claude and GPT models","buckets":[{"id":"3p-5h","window":"5h","remaining_fraction":1.2},{"id":"3p-weekly","window":"weekly","remaining_fraction":-0.1}]},{"name":"Experimental Pool","buckets":[{"id":"exp-daily","window":"daily","remaining_fraction":0.333}]}]}}}
JSON
    ;;
  *)
    cat <<'JSON'
%s
JSON
    ;;
esac
`, invLog, e2eRealAgyUsageJSON))

	env.WriteFile(filepath.Join(env.AgyDefaultHome, "antigravity-oauth-token-unified"), sentinel)
	env.WriteFile(filepath.Join(env.AgyDefaultHome, "settings.json"), `{"agentMode":"planning"}`+"\n")
	workDir := seedSignedInAgyProfile(t, env, "work", sentinel)

	defBefore := SnapshotDir(t, env.AgyDefaultHome)
	workTokenBefore := env.ReadFile(filepath.Join(workDir, "antigravity-oauth-token-unified"))
	workSettingsBefore := env.ReadFile(filepath.Join(workDir, "settings.json"))

	// Run with inherited AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1 to prove default strips it.
	r := env.RunWithEnv(map[string]string{
		"AGY_CLI_FORCE_FILE_TOKEN_STORAGE":     "1",
		"HERDR_ACCOUNTS_INJECTED_APP_DATA_DIR": "agy-profiles/stale",
	}, "quota", "--harness", "antigravity", "--json")
	if r.Code != 0 {
		t.Fatalf("quota --harness antigravity failed:\n%s", r)
	}
	if strings.Contains(r.Stdout, sentinel) {
		t.Fatalf("OAuth token sentinel leaked in quota output!")
	}

	doc := r.JSON(t)
	if doc["schemaVersion"] != float64(1) {
		t.Fatalf("schemaVersion = %v, want 1", doc["schemaVersion"])
	}
	byID, _ := agyQuotaMap(t, r)

	// Verify default 4 windows parsed from real agy 1.5.32 payload.
	def := byID["default"]
	if def["source"] != "antigravity-cli" || def["status"] != "ok" {
		t.Fatalf("unexpected default quota header: %v", def)
	}
	defWins := def["windows"].([]any)
	if len(defWins) != 4 {
		t.Fatalf("expected 4 dual-pool windows for default, got %v", defWins)
	}
	want5hReset := float64(time.Date(2026, 12, 16, 17, 40, 33, 0, time.UTC).UnixMilli())
	wantWeeklyReset := float64(time.Date(2026, 12, 20, 1, 29, 3, 0, time.UTC).UnixMilli())
	if w0 := defWins[0].(map[string]any); w0["id"] != "gemini-5h" || w0["label"] != "5h" || w0["group"] != "Gemini Models" || w0["usedPct"] != float64(11) || w0["resetsAt"] != want5hReset {
		t.Fatalf("default windows[0] = %v", w0)
	}
	if w1 := defWins[1].(map[string]any); w1["id"] != "gemini-weekly" || w1["label"] != "weekly" || w1["group"] != "Gemini Models" || w1["usedPct"] != float64(24) || w1["resetsAt"] != wantWeeklyReset {
		t.Fatalf("default windows[1] = %v", w1)
	}
	if w2 := defWins[2].(map[string]any); w2["id"] != "3p-5h" || w2["group"] != "Claude and GPT models" || w2["usedPct"] != float64(0) || w2["resetsAt"] != nil {
		t.Fatalf("default windows[2] = %v", w2)
	}
	if w3 := defWins[3].(map[string]any); w3["id"] != "3p-weekly" || w3["group"] != "Claude and GPT models" || w3["usedPct"] != float64(0) || w3["resetsAt"] != nil {
		t.Fatalf("default windows[3] = %v", w3)
	}

	// Verify work 5 windows including clamping and dynamic 3rd group.
	work := byID["work"]
	workWins := work["windows"].([]any)
	if work["status"] != "ok" || len(workWins) != 5 {
		t.Fatalf("unexpected work quota: %v", work)
	}
	if w0 := workWins[0].(map[string]any); w0["id"] != "gemini-5h" || w0["usedPct"] != float64(100) {
		t.Fatalf("work gemini-5h = %v, want 100%%", w0)
	}
	if w2 := workWins[2].(map[string]any); w2["id"] != "3p-5h" || w2["usedPct"] != float64(0) {
		t.Fatalf("work 3p-5h (remaining 1.2) must clamp to 0%%, got %v", w2)
	}
	if w3 := workWins[3].(map[string]any); w3["id"] != "3p-weekly" || w3["usedPct"] != float64(100) {
		t.Fatalf("work 3p-weekly (remaining -0.1) must clamp to 100%%, got %v", w3)
	}
	if w4 := workWins[4].(map[string]any); w4["id"] != "exp-daily" || w4["group"] != "Experimental Pool" || w4["usedPct"] != float64(67) {
		t.Fatalf("work dynamic 3rd group window = %v, want Experimental Pool / 67%%", w4)
	}

	// Verify exact LaunchSpecs invoked for default vs work.
	invLines := strings.Split(strings.TrimSpace(env.ReadFile(invLog)), "\n")
	wantDefInv := fmt.Sprintf("ARGS=usage --json|HOME=%s|FORCE=<unset>|ACCT=default|INJ=<unset>", env.Home)
	wantWorkInv := fmt.Sprintf("ARGS=--app_data_dir=agy-profiles/work usage --json|HOME=%s|FORCE=1|ACCT=work|INJ=agy-profiles/work", env.Home)
	sawDef, sawWork := false, false
	for _, line := range invLines {
		if line == wantDefInv {
			sawDef = true
		}
		if line == wantWorkInv {
			sawWork = true
		}
	}
	if !sawDef || !sawWork {
		t.Fatalf("unexpected agy invocations:\ngot:\n%s\nwant default: %s\nwant work:    %s", strings.Join(invLines, "\n"), wantDefInv, wantWorkInv)
	}

	// Verify Default Account & profile auth/settings were never mutated.
	if after := SnapshotDir(t, env.AgyDefaultHome); !reflect.DeepEqual(defBefore, after) {
		t.Fatalf("Default Account was mutated during quota!\nbefore=%v\nafter=%v", defBefore, after)
	}
	if env.ReadFile(filepath.Join(workDir, "antigravity-oauth-token-unified")) != workTokenBefore {
		t.Fatalf("work token file was mutated during quota")
	}
	if env.ReadFile(filepath.Join(workDir, "settings.json")) != workSettingsBefore {
		t.Fatalf("work settings.json was mutated during quota")
	}

	// Verify -H agy alias and prose output include group labels.
	rProse := env.MustRun("quota", "-H", "agy")
	if !strings.Contains(rProse.Stdout, "[Gemini Models]") || !strings.Contains(rProse.Stdout, "[Claude and GPT models]") {
		t.Fatalf("prose quota output missing group labels:\n%s", rProse.Stdout)
	}
}

func TestAntigravityQuotaBoundedParallelExecution(t *testing.T) {
	env := NewEnv(t)
	activeDir := filepath.Join(env.Root, "active-probes")
	peakLog := filepath.Join(env.Root, "peak-concurrency.log")
	if err := os.MkdirAll(activeDir, 0o755); err != nil {
		t.Fatal(err)
	}

	env.InstallStandInAgy(fmt.Sprintf(`
f=%q/$$
: > "$f"
cnt=$(ls %q | wc -l | tr -d ' ')
echo "$cnt" >> %q
sleep 0.15
rm -f "$f"
cat <<'JSON'
%s
JSON
`, activeDir, activeDir, peakLog, e2eRealAgyUsageJSON))

	for i := 1; i <= 5; i++ {
		seedSignedInAgyProfile(t, env, fmt.Sprintf("acc%d", i), "tok")
	}

	r := env.MustRun("quota", "--harness", "antigravity", "--json")
	byID, agy := agyQuotaMap(t, r)
	if len(byID) != 6 {
		t.Fatalf("expected 6 accounts, got %d", len(byID))
	}
	// Verify deterministic account ordering: default first, then sorted acc1..acc5.
	rawAccts := agy["accounts"].([]any)
	wantOrder := []string{"default", "acc1", "acc2", "acc3", "acc4", "acc5"}
	for i, wantID := range wantOrder {
		if gotID := rawAccts[i].(map[string]any)["id"]; gotID != wantID {
			t.Fatalf("accounts[%d].id = %v, want %q", i, gotID, wantID)
		}
	}

	maxConc := 0
	for _, line := range strings.Split(strings.TrimSpace(env.ReadFile(peakLog)), "\n") {
		if n, err := strconv.Atoi(strings.TrimSpace(line)); err == nil && n > maxConc {
			maxConc = n
		}
	}
	if maxConc > 4 {
		t.Fatalf("peak concurrent agy probes = %d, must be <= 4", maxConc)
	}
	if maxConc < 2 {
		t.Fatalf("peak concurrent agy probes = %d, expected parallel execution (>= 2)", maxConc)
	}
}

func TestAntigravityQuotaErrorTimeoutUnauthAndRateLimit(t *testing.T) {
	env := NewEnv(t)
	unsignedRan := filepath.Join(env.Root, "unsigned-ran")
	secretLeak := "ya29.NEVER-LEAK-IN-QUOTA-JSON"

	env.InstallStandInAgy(fmt.Sprintf(`
case "$*" in
  *"agy-profiles/unsigned"*)
    : > %q
    exit 0
    ;;
  *"agy-profiles/revoked"*)
    echo "Error: Please sign in to view account usage. Launch the CLI without arguments to sign in. (%s)" >&2
    exit 1
    ;;
  *"agy-profiles/limited"*)
    echo "Error: HTTP 429 Too Many Requests; retry after 30s (%s)" >&2
    exit 1
    ;;
  *"agy-profiles/slow"*)
    sleep 5
    exit 0
    ;;
  *"agy-profiles/badjson"*)
    echo "NOT JSON %s"
    exit 0
    ;;
  *"agy-profiles/broken"*)
    echo "fatal crash %s" >&2
    exit 2
    ;;
  *)
    # Unauthenticated default (real agy 1.5.32 error text).
    echo "Error: Please sign in to view account usage. Launch the CLI without arguments to sign in." >&2
    exit 1
    ;;
esac
`, unsignedRan, secretLeak, secretLeak, secretLeak, secretLeak))

	env.MustRun("create", "--harness", "antigravity", "unsigned", "--json")
	for _, name := range []string{"revoked", "limited", "slow", "badjson", "broken"} {
		seedSignedInAgyProfile(t, env, name, secretLeak)
	}

	env.ExtraEnv["HERDR_ACCOUNTS_TEST_QUOTA_TIMEOUT_MS"] = "200"

	start := time.Now()
	r := runBinary(t, SeamBinary(t), env, nil, "quota", "--harness", "antigravity", "--json")
	elapsed := time.Since(start)
	if r.Code != 0 {
		t.Fatalf("aggregate quota exited %d:\n%s", r.Code, r)
	}
	if elapsed > 4*time.Second {
		t.Fatalf("quota with 200ms test timeout took too long: %v", elapsed)
	}
	if strings.Contains(r.Stdout, secretLeak) || strings.Contains(r.Stderr, secretLeak) {
		t.Fatalf("secret leaked in quota output!\nstdout:\n%s\nstderr:\n%s", r.Stdout, r.Stderr)
	}
	if _, err := os.Stat(unsignedRan); !os.IsNotExist(err) {
		t.Fatalf("unsigned Managed Profile should not spawn agy subprocess")
	}

	byID, _ := agyQuotaMap(t, r)
	assertErr := func(id, wantStatus, wantCode string) {
		t.Helper()
		a := byID[id]
		if a == nil {
			t.Fatalf("missing account %q in %v", id, byID)
		}
		if a["source"] != "antigravity-cli" || a["status"] != wantStatus || a["errorCode"] != wantCode {
			t.Fatalf("%s = %v, want source=antigravity-cli status=%s errorCode=%s", id, a, wantStatus, wantCode)
		}
	}

	assertErr("default", "unavailable", "not_signed_in")
	assertErr("unsigned", "unavailable", "not_signed_in")
	assertErr("revoked", "unavailable", "not_signed_in")
	assertErr("limited", "rate_limited", "rate_limited")
	assertErr("slow", "error", "timeout")
	assertErr("badjson", "error", "invalid_response")
	assertErr("broken", "error", "command_failed")

	if retryMs, ok := byID["limited"]["retryAfterMs"].(float64); !ok || retryMs != 600_000 {
		t.Fatalf("limited retryAfterMs = %v, want clamped 600000", byID["limited"]["retryAfterMs"])
	}

	// Single-account exit codes: not_signed_in -> exit 3, rate_limited -> exit 4.
	rUnauth := runBinary(t, SeamBinary(t), env, nil, "quota", "-H", "agy", "revoked", "--json")
	if rUnauth.Code != 3 {
		t.Fatalf("single-account not_signed_in exit = %d, want 3:\n%s", rUnauth.Code, rUnauth)
	}
	rRate := runBinary(t, SeamBinary(t), env, nil, "quota", "-H", "agy", "limited", "--json")
	if rRate.Code != 4 {
		t.Fatalf("single-account rate_limited exit = %d, want 4:\n%s", rRate.Code, rRate)
	}
}

func TestAntigravityQuotaFailClosedAndIdentityRefresh(t *testing.T) {
	env := NewEnv(t)
	managedRan := filepath.Join(env.Root, "incompat-managed-ran")

	// Start with compatible agy to create signed-in profiles.
	env.InstallStandInAgy("exit 0")
	acc2Dir := seedSignedInAgyProfile(t, env, "acc2", "tok-acc2")
	acc3Dir := seedSignedInAgyProfile(t, env, "acc3", "tok-acc3")

	// 1. Incompatible agy binary: Managed Profiles refuse fail-closed without executing agy; default probes ok.
	env.InstallIncompatibleStandInAgy(fmt.Sprintf(`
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
`, managedRan, e2eRealAgyUsageJSON))

	rIncompat := env.MustRun("quota", "--harness", "antigravity", "--json")
	if _, err := os.Stat(managedRan); !os.IsNotExist(err) {
		t.Fatalf("incompatible agy binary was invoked for a Managed Profile during quota!")
	}
	byIncompat, _ := agyQuotaMap(t, rIncompat)
	if byIncompat["default"]["status"] != "ok" {
		t.Fatalf("default must still probe ok on incompatible binary: %v", byIncompat["default"])
	}
	if byIncompat["acc2"]["status"] != "unavailable" || byIncompat["acc2"]["errorCode"] != "agy_incompatible" {
		t.Fatalf("acc2 must report unavailable/agy_incompatible: %v", byIncompat["acc2"])
	}

	// 2. Compatible binary + keyring-fallback cli.log on acc2 -> ONLY acc2 refuses fail-closed;
	//    acc3 writes fresh applyAuthResult log -> identity metadata refreshes!
	env.WriteFile(filepath.Join(acc2Dir, "cli.log"),
		"I1216 12:27:21.536449 382 composite_token_storage.go:149] Using OS keyring token storage\n")
	env.WriteFile(filepath.Join(acc3Dir, "cli.log"),
		"I1216 12:27:21.536449 382 composite_token_storage.go:149] Using file-based token storage because AGY_CLI_FORCE_FILE_TOKEN_STORAGE is set\n")

	env.InstallStandInAgy(fmt.Sprintf(`
case "$*" in
  *"agy-profiles/acc3"*)
    printf 'I1216 12:30:00.000000 1 server_oauth.go:382] applyAuthResult: email=refreshed@example.com, authMethod=consumer, quotaProject=\n' >> %q
    echo '{"status":"SUCCESS","command":{"name":"usage","data":{"groups":[{"name":"Gemini Models","buckets":[{"id":"gemini-5h","window":"5h","remaining_fraction":0.75}]}]}}}'
    ;;
  *)
    cat <<'JSON'
%s
JSON
    ;;
esac
`, filepath.Join(acc3Dir, "cli.log"), e2eRealAgyUsageJSON))

	rLogCompat := env.MustRun("quota", "--harness", "antigravity", "--json")
	byLog, _ := agyQuotaMap(t, rLogCompat)
	if byLog["acc2"]["status"] != "unavailable" || byLog["acc2"]["errorCode"] != "agy_incompatible" {
		t.Fatalf("acc2 with keyring fallback log must fail closed: %v", byLog["acc2"])
	}
	if byLog["acc3"]["status"] != "ok" {
		t.Fatalf("acc3 should probe ok: %v", byLog["acc3"])
	}

	// Verify refreshed non-secret identity metadata shows up in status.
	stDoc := env.MustRun("status", "--harness", "antigravity", "--json").JSON(t)
	stAcc3 := findHarnessAccount(t, stDoc, "antigravity", "acc3")
	if stAcc3["email"] != "refreshed@example.com" {
		t.Fatalf("expected refreshed identity metadata in status, got %v", stAcc3)
	}

	// 3. Missing agy binary -> binary_not_found for both default and Managed Profiles.
	if err := os.Remove(filepath.Join(env.BinDir, "agy")); err != nil {
		t.Fatal(err)
	}
	rMissing := env.MustRun("quota", "--harness", "antigravity", "--json")
	byMissing, _ := agyQuotaMap(t, rMissing)
	for _, id := range []string{"default", "acc2", "acc3"} {
		if byMissing[id]["status"] != "unavailable" || byMissing[id]["errorCode"] != "binary_not_found" {
			t.Fatalf("%s with missing agy = %v, want unavailable/binary_not_found", id, byMissing[id])
		}
	}
}

func TestAntigravityQuotaGroupAwareSwitchSuggestionAndStatus(t *testing.T) {
	env := NewEnv(t)
	const resetISO = "2030-01-01T05:00:00Z"
	wantResetMs := float64(time.Date(2030, 1, 1, 5, 0, 0, 0, time.UTC).UnixMilli())

	env.InstallStandInAgy(fmt.Sprintf(`
case "$*" in
  *"agy-profiles/also-gemini-hot"*)
    # Saturated in Gemini (92%%), completely empty in 3P (0%%): must NOT be suggested for Gemini, MUST win for 3P!
    echo '{"status":"SUCCESS","command":{"name":"usage","data":{"groups":[{"name":"Gemini Models","buckets":[{"id":"gemini-5h","window":"5h","remaining_fraction":0.08,"reset_time":%q},{"id":"gemini-weekly","window":"weekly","remaining_fraction":0.7}]},{"name":"Claude and GPT models","buckets":[{"id":"3p-5h","window":"5h","remaining_fraction":1.0},{"id":"3p-weekly","window":"weekly","remaining_fraction":1.0}]}]}}}'
    ;;
  *"agy-profiles/gemini-ok-3p-hot"*)
    # Healthy in Gemini (worst 50%%), saturated in 3P (96%%).
    echo '{"status":"SUCCESS","command":{"name":"usage","data":{"groups":[{"name":"Gemini Models","buckets":[{"id":"gemini-5h","window":"5h","remaining_fraction":0.65},{"id":"gemini-weekly","window":"weekly","remaining_fraction":0.50}]},{"name":"Claude and GPT models","buckets":[{"id":"3p-5h","window":"5h","remaining_fraction":0.04,"reset_time":%q},{"id":"3p-weekly","window":"weekly","remaining_fraction":0.6}]}]}}}'
    ;;
  *"agy-profiles/gemini-best"*)
    # Best Gemini headroom (worst 25%%), busy in 3P (80%%).
    echo '{"status":"SUCCESS","command":{"name":"usage","data":{"groups":[{"name":"Gemini Models","buckets":[{"id":"gemini-5h","window":"5h","remaining_fraction":0.85},{"id":"gemini-weekly","window":"weekly","remaining_fraction":0.75}]},{"name":"Claude and GPT models","buckets":[{"id":"3p-5h","window":"5h","remaining_fraction":0.20},{"id":"3p-weekly","window":"weekly","remaining_fraction":0.5}]}]}}}'
    ;;
  *)
    # Default active account: saturated in Gemini 5h (95%%), low in 3P (5%%).
    echo '{"status":"SUCCESS","command":{"name":"usage","data":{"groups":[{"name":"Gemini Models","buckets":[{"id":"gemini-5h","window":"5h","remaining_fraction":0.05,"reset_time":%q},{"id":"gemini-weekly","window":"weekly","remaining_fraction":0.6}]},{"name":"Claude and GPT models","buckets":[{"id":"3p-5h","window":"5h","remaining_fraction":0.95},{"id":"3p-weekly","window":"weekly","remaining_fraction":0.95}]}]}}}'
    ;;
esac
`, resetISO, resetISO, resetISO))

	env.WriteFile(filepath.Join(env.AgyDefaultHome, "antigravity-oauth-token-unified"), "tok-default")
	env.WriteFile(filepath.Join(env.AgyDefaultHome, "cli.log"), "applyAuthResult: email=def@example.com, authMethod=consumer\n")
	for _, name := range []string{"also-gemini-hot", "gemini-ok-3p-hot", "gemini-best"} {
		dir := seedSignedInAgyProfile(t, env, name, "tok-"+name)
		env.WriteFile(filepath.Join(dir, "cli.log"),
			"Using file-based token storage because AGY_CLI_FORCE_FILE_TOKEN_STORAGE is set\n"+
				"applyAuthResult: email="+name+"@example.com, authMethod=consumer\n")
	}

	// 1. Default saturated in Gemini -> recommends gemini-best (25%% worst in Gemini Models).
	rQuota := env.MustRun("quota", "--harness", "antigravity", "--json")
	sugQ := agySuggestionOf(t, rQuota)
	if sugQ == nil {
		t.Fatalf("expected SwitchSuggestion from quota, got nil:\n%s", rQuota)
	}
	if sugQ["fromAccount"] != "default" || sugQ["toAccount"] != "gemini-best" || sugQ["toUsedPct"] != float64(25) {
		t.Fatalf("quota suggestion = %v, want default -> gemini-best (25%%)", sugQ)
	}
	winQ := sugQ["window"].(map[string]any)
	if winQ["id"] != "gemini-5h" || winQ["group"] != "Gemini Models" || winQ["usedPct"] != float64(95) || winQ["resetsAt"] != wantResetMs {
		t.Fatalf("quota suggestion window = %v", winQ)
	}

	// Readings file persisted with 0600 permissions and zero tokens.
	readingsPath := filepath.Join(env.AgyProfilesRoot, ".quota-readings.json")
	rInfo, err := os.Stat(readingsPath)
	if err != nil {
		t.Fatalf("expected .quota-readings.json at %s: %v", readingsPath, err)
	}
	if perm := rInfo.Mode().Perm(); perm != 0o600 {
		t.Fatalf(".quota-readings.json perm = %#o, want 0600", perm)
	}
	if strings.Contains(env.ReadFile(readingsPath), "tok-") {
		t.Fatalf("credentials leaked into .quota-readings.json!")
	}

	// status surfaces the exact same group-aware suggestion without mutating Active Pointer.
	rStatus := env.MustRun("status", "--harness", "antigravity", "--json")
	sugS := agySuggestionOf(t, rStatus)
	if sugS == nil || sugS["fromAccount"] != "default" || sugS["toAccount"] != "gemini-best" || sugS["toUsedPct"] != float64(25) {
		t.Fatalf("status suggestion = %v, want default -> gemini-best (25%%)", sugS)
	}
	if _, err := os.Stat(filepath.Join(env.AgyProfilesRoot, "selected")); !os.IsNotExist(err) {
		t.Fatalf("quota/status must never create or mutate Active Pointer")
	}

	// 2. Switch Active Pointer to gemini-ok-3p-hot (saturated in 3P at 96%%):
	//    also-gemini-hot (0%% in 3P, 92%% in Gemini) MUST win for the 3P pool!
	env.MustRun("use", "-H", "agy", "gemini-ok-3p-hot", "--json")
	sug3P := agySuggestionOf(t, env.MustRun("status", "--harness", "antigravity", "--json"))
	if sug3P == nil || sug3P["fromAccount"] != "gemini-ok-3p-hot" || sug3P["toAccount"] != "also-gemini-hot" || sug3P["toUsedPct"] != float64(0) {
		t.Fatalf("3P-saturated suggestion = %v, want gemini-ok-3p-hot -> also-gemini-hot (0%%)", sug3P)
	}
	if w := sug3P["window"].(map[string]any); w["group"] != "Claude and GPT models" || w["id"] != "3p-5h" {
		t.Fatalf("3P trigger window = %v, want 3p-5h in Claude and GPT models", w)
	}

	// 3. Switch back to default and remove gemini-best & gemini-ok-3p-hot so ONLY also-gemini-hot remains:
	//    Gemini-exhausted default MUST NOT recommend also-gemini-hot even though its 3P pool is 0%%!
	env.MustRun("use", "-H", "agy", "default", "--json")
	env.MustRun("remove", "-H", "agy", "gemini-best", "--yes", "--json")
	env.MustRun("remove", "-H", "agy", "gemini-ok-3p-hot", "--yes", "--json")

	if sugNone := agySuggestionOf(t, env.MustRun("quota", "-H", "agy", "--json")); sugNone != nil {
		t.Fatalf("Gemini-exhausted default must NOT recommend also-gemini-hot despite empty 3P pool, got %v", sugNone)
	}
	if sugNoneSt := agySuggestionOf(t, env.MustRun("status", "-H", "agy", "--json")); sugNoneSt != nil {
		t.Fatalf("status must also return null suggestion when no candidate has Gemini room, got %v", sugNoneSt)
	}
}

func TestMultiHarnessQuotaClaudeAndAntigravity(t *testing.T) {
	env := NewEnv(t)
	env.InstallStandInClaude("exit 0")
	env.InstallStandInAgy(fmt.Sprintf("cat <<'JSON'\n%s\nJSON\n", e2eRealAgyUsageJSON))

	// Stand-in Anthropic usage server for Claude default account.
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"five_hour":{"utilization":42,"resets_at":"2030-01-01T05:00:00Z"},"seven_day":{"utilization":15}}`))
	}))
	t.Cleanup(srv.Close)
	env.ExtraEnv["HERDR_ACCOUNTS_TEST_USAGE_URL"] = srv.URL
	env.WriteFile(filepath.Join(env.DefaultHome, ".credentials.json"),
		`{"claudeAiOauth":{"accessToken":"tok-claude","expiresAt":4102444800000,"subscriptionType":"pro"}}`)

	// Multi-harness `quota --json` (no --harness) probes BOTH claude and antigravity cleanly.
	rBoth := runBinary(t, SeamBinary(t), env, nil, "quota", "--json")
	if rBoth.Code != 0 {
		t.Fatalf("multi-harness quota failed:\n%s", rBoth)
	}
	harnesses := rBoth.JSON(t)["harnesses"].(map[string]any)
	claudeH, okC := harnesses["claude"].(map[string]any)
	agyH, okA := harnesses["antigravity"].(map[string]any)
	if !okC || !okA {
		t.Fatalf("expected both claude and antigravity in multi-harness quota, got %v", harnesses)
	}
	claudeAcc := claudeH["accounts"].([]any)[0].(map[string]any)
	agyAcc := agyH["accounts"].([]any)[0].(map[string]any)
	if claudeAcc["source"] != "anthropic-oauth" || claudeAcc["status"] != "ok" {
		t.Fatalf("unexpected claude account in multi-harness quota: %v", claudeAcc)
	}
	if agyAcc["source"] != "antigravity-cli" || agyAcc["status"] != "ok" || len(agyAcc["windows"].([]any)) != 4 {
		t.Fatalf("unexpected antigravity account in multi-harness quota: %v", agyAcc)
	}

	// Verify Claude windows still omit "group" while Antigravity windows carry "group".
	cWin := claudeAcc["windows"].([]any)[0].(map[string]any)
	if _, hasGroup := cWin["group"]; hasGroup {
		t.Fatalf("Claude window must omit group, got %v", cWin)
	}
	aWin := agyAcc["windows"].([]any)[0].(map[string]any)
	if aWin["group"] != "Gemini Models" {
		t.Fatalf("Antigravity window missing group, got %v", aWin)
	}

	// --source antigravity-cli filters across multi-harness quota cleanly.
	rFiltered := runBinary(t, SeamBinary(t), env, nil, "quota", "--source", "antigravity-cli", "--json")
	if rFiltered.Code != 0 {
		t.Fatalf("quota --source antigravity-cli failed:\n%s", rFiltered)
	}
	fH := rFiltered.JSON(t)["harnesses"].(map[string]any)
	if len(fH["claude"].(map[string]any)["accounts"].([]any)) != 0 {
		t.Fatalf("claude accounts must be empty under --source antigravity-cli: %v", fH["claude"])
	}
	if len(fH["antigravity"].(map[string]any)["accounts"].([]any)) != 1 {
		t.Fatalf("antigravity accounts must contain default under --source antigravity-cli: %v", fH["antigravity"])
	}

	// Verify raw JSON encodes cleanly without NaN/Inf or invalid structure.
	if !json.Valid([]byte(rBoth.Stdout)) {
		t.Fatalf("multi-harness quota stdout is not valid JSON")
	}
}
