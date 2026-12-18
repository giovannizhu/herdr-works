package e2e

import (
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"
)

const dumpAgyScript = `
printf 'ARGS=%s\n' "$*"
printf 'HOME=%s\n' "${HOME-<unset>}"
printf 'AGY_CLI_FORCE_FILE_TOKEN_STORAGE=%s\n' "${AGY_CLI_FORCE_FILE_TOKEN_STORAGE-<unset>}"
printf 'HERDR_ACCOUNTS_ACCOUNT=%s\n' "${HERDR_ACCOUNTS_ACCOUNT-<unset>}"
printf 'HERDR_ACCOUNTS_INJECTED_APP_DATA_DIR=%s\n' "${HERDR_ACCOUNTS_INJECTED_APP_DATA_DIR-<unset>}"
printf 'KEEP_ME=%s\n' "${KEEP_ME-<unset>}"
exit "${TEST_AGY_EXIT:-0}"
`

func TestAntigravityLaunchSpecNativeVsManagedAndHotPathSync(t *testing.T) {
	env := NewEnv(t)
	env.InstallStandInAgy(dumpAgyScript)

	env.WriteFile(filepath.Join(env.AgyDefaultHome, "skills", "s1.md"), "skill")
	env.WriteFile(filepath.Join(env.AgyDefaultHome, "settings.json"), `{"agentMode":"planning"}`+"\n")
	env.MustRun("create", "--harness", "antigravity", "acc2", "--json")

	// 1. Managed Profile launch prepends relative --app_data_dir=agy-profiles/acc2 (zero ".."),
	//    sets AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1 + HERDR_ACCOUNTS_ACCOUNT + injected marker,
	//    and preserves real HOME and caller env vars.
	r := env.RunWithEnv(map[string]string{
		"KEEP_ME": "yes",
	}, "run", "--harness", "antigravity", "acc2", "--", "chat", "--prompt", "hi")
	if r.Code != 0 {
		t.Fatalf("managed profile run failed:\n%s", r)
	}
	got := parseDump(r.Stdout)
	if got["ARGS"] != "--app_data_dir=agy-profiles/acc2 chat --prompt hi" {
		t.Fatalf("ARGS = %q, want %q", got["ARGS"], "--app_data_dir=agy-profiles/acc2 chat --prompt hi")
	}
	if strings.Contains(got["ARGS"], "..") {
		t.Fatalf("default root --app_data_dir must not contain '..': %q", got["ARGS"])
	}
	if got["HOME"] != env.Home {
		t.Fatalf("HOME = %q, want real HOME %q", got["HOME"], env.Home)
	}
	if got["AGY_CLI_FORCE_FILE_TOKEN_STORAGE"] != "1" {
		t.Fatalf("AGY_CLI_FORCE_FILE_TOKEN_STORAGE = %q, want 1", got["AGY_CLI_FORCE_FILE_TOKEN_STORAGE"])
	}
	if got["HERDR_ACCOUNTS_ACCOUNT"] != "acc2" || got["HERDR_ACCOUNTS_INJECTED_APP_DATA_DIR"] != "agy-profiles/acc2" {
		t.Fatalf("unexpected account/injected env: %v", got)
	}
	if got["KEEP_ME"] != "yes" {
		t.Fatalf("KEEP_ME not preserved: %v", got)
	}

	// lastLaunchedAt recorded for acc2.
	stAfterLaunch := env.MustRun("status", "-H", "agy", "--json").JSON(t)
	if lla, _ := findHarnessAccount(t, stAfterLaunch, "antigravity", "acc2")["lastLaunchedAt"].(string); lla == "" {
		t.Fatalf("expected non-empty lastLaunchedAt for acc2 after run")
	}

	// 2. Exit code propagation from exec'd agy binary.
	rExit := env.RunWithEnv(map[string]string{"TEST_AGY_EXIT": "9"}, "run", "-H", "agy", "acc2")
	if rExit.Code != 9 {
		t.Fatalf("expected propagated exit 9, got %d", rExit.Code)
	}

	// 3. --active resolves Active Pointer, and default launches natively WITHOUT --app_data_dir
	//    or AGY_CLI_FORCE_FILE_TOKEN_STORAGE even when inherited.
	env.MustRun("use", "-H", "agy", "acc2", "--json")
	rAct := env.MustRun("run", "-H", "agy", "--active", "--", "chat")
	if gotAct := parseDump(rAct.Stdout); gotAct["HERDR_ACCOUNTS_ACCOUNT"] != "acc2" || !strings.HasPrefix(gotAct["ARGS"], "--app_data_dir=agy-profiles/acc2") {
		t.Fatalf("run --active did not target acc2: %v", gotAct)
	}

	env.MustRun("use", "-H", "agy", "default", "--json")
	rDef := env.RunWithEnv(map[string]string{
		"AGY_CLI_FORCE_FILE_TOKEN_STORAGE":     "1",
		"HERDR_ACCOUNTS_INJECTED_APP_DATA_DIR": "agy-profiles/acc2",
	}, "run", "-H", "agy", "--active", "--", "chat")
	if rDef.Code != 0 {
		t.Fatalf("default run failed:\n%s", rDef)
	}
	gotDef := parseDump(rDef.Stdout)
	if gotDef["ARGS"] != "chat" {
		t.Fatalf("default run must NOT pass --app_data_dir, got ARGS=%q", gotDef["ARGS"])
	}
	if gotDef["AGY_CLI_FORCE_FILE_TOKEN_STORAGE"] != "<unset>" || gotDef["HERDR_ACCOUNTS_INJECTED_APP_DATA_DIR"] != "<unset>" {
		t.Fatalf("default run must unset forced file token storage & injected marker: %v", gotDef)
	}
	if gotDef["HERDR_ACCOUNTS_ACCOUNT"] != "default" {
		t.Fatalf("default run HERDR_ACCOUNTS_ACCOUNT = %q, want default", gotDef["HERDR_ACCOUNTS_ACCOUNT"])
	}

	// 4. Hot-path sync semantics: unchanged digest recreates missing symlink without touching settings.json mtime.
	acc2Dir := filepath.Join(env.AgyProfilesRoot, "acc2")
	skillsLink := filepath.Join(acc2Dir, "skills")
	settingsPath := filepath.Join(acc2Dir, "settings.json")
	if err := os.Remove(skillsLink); err != nil {
		t.Fatal(err)
	}
	infoBefore, err := os.Stat(settingsPath)
	if err != nil {
		t.Fatal(err)
	}
	time.Sleep(15 * time.Millisecond)

	// --check must NOT recreate missing symlinks or touch disk.
	rCheck := env.MustRun("run", "-H", "agy", "acc2", "--check", "--json")
	if rCheck.JSON(t)["launchable"] != true {
		t.Fatalf("expected launchable=true on --check, got %s", rCheck.Stdout)
	}
	if _, err := os.Lstat(skillsLink); !os.IsNotExist(err) {
		t.Fatalf("--check must not mutate disk by recreating symlinks")
	}

	// --no-sync skips recreating missing symlinks.
	env.MustRun("run", "-H", "agy", "acc2", "--no-sync")
	if _, err := os.Lstat(skillsLink); !os.IsNotExist(err) {
		t.Fatalf("--no-sync must not recreate missing symlinks")
	}

	// Normal hot-path run recreates missing symlink without rewriting settings.json.
	env.MustRun("run", "-H", "agy", "acc2")
	if _, err := os.Readlink(skillsLink); err != nil {
		t.Fatalf("hot-path run should recreate missing Tier 1 symlink: %v", err)
	}
	infoAfter, err := os.Stat(settingsPath)
	if err != nil {
		t.Fatal(err)
	}
	if !infoAfter.ModTime().Equal(infoBefore.ModTime()) {
		t.Fatalf("hot-path run touched settings.json mtime when Default digest was unchanged")
	}
}

func TestAntigravityFailClosedCompatibilityGuardBinaryAndLogs(t *testing.T) {
	env := NewEnv(t)
	execMarker := filepath.Join(env.Root, "should-not-run")

	// Start with compatible agy to create profiles.
	env.InstallStandInAgy(dumpAgyScript)
	env.MustRun("create", "--harness", "antigravity", "acc2", "--json")
	env.MustRun("create", "--harness", "antigravity", "acc3", "--json")

	// 1. Replace agy with an INCOMPATIBLE binary omitting BOTH isolation markers.
	env.InstallIncompatibleStandInAgy(`
if [ "$1" = "login" ] && [ "$2" = "--status" ]; then
  echo "Error: not signed in" >&2
  exit 1
fi
touch '` + execMarker + `'
printf 'ARGS=%s\n' "$*"
exit 0
`)

	stIncompat := env.MustRun("status", "--harness", "antigravity", "--json").JSON(t)
	agyH := stIncompat["harnesses"].(map[string]any)["antigravity"].(map[string]any)
	compat := agyH["compatibility"].(map[string]any)
	if compat["compatible"] != false || compat["code"] != "agy_incompatible" {
		t.Fatalf("expected compatibility.code=agy_incompatible, got %v", compat)
	}
	defAcc := findHarnessAccount(t, stIncompat, "antigravity", "default")
	if defAcc["capabilities"].(map[string]any)["canLaunchTab"] != true {
		t.Fatalf("default must remain launchable when agy binary is incompatible: %v", defAcc)
	}
	acc2 := findHarnessAccount(t, stIncompat, "antigravity", "acc2")
	if acc2["capabilities"].(map[string]any)["canLaunchTab"] != false || acc2["warningCode"] != "agy_incompatible" {
		t.Fatalf("managed profile must have canLaunchTab=false and warningCode=agy_incompatible: %v", acc2)
	}

	// Managed Profile run & --check MUST refuse fail-closed and NEVER execute the binary.
	for _, args := range [][]string{
		{"run", "--harness", "antigravity", "acc2", "--json"},
		{"run", "--harness", "antigravity", "acc2", "--check", "--json"},
	} {
		rRef := env.Run(args...)
		if rRef.Code == 0 {
			t.Fatalf("expected fail-closed refusal for %v, got exit 0:\n%s", args, rRef)
		}
		if errObj := rRef.JSON(t)["error"].(map[string]any); errObj["code"] != "agy_incompatible" {
			t.Fatalf("expected agy_incompatible for %v, got %v", args, errObj)
		}
	}
	if _, err := os.Stat(execMarker); !os.IsNotExist(err) {
		t.Fatalf("incompatible agy binary was executed despite Fail-Closed guard!")
	}

	// Default Account launch STILL SUCCEEDS even with incompatible agy binary!
	rDef := env.MustRun("run", "--harness", "antigravity", "default", "--", "chat")
	if parseDump(rDef.Stdout)["ARGS"] != "chat" {
		t.Fatalf("default run failed on incompatible binary:\n%s", rDef)
	}

	// 2. Compatible binary + profile log showing keyring fallback -> fail closed ONLY for that profile.
	env.InstallStandInAgy(dumpAgyScript)
	env.WriteFile(filepath.Join(env.AgyProfilesRoot, "acc2", "cli.log"),
		"I1216 12:27:21.536449 382 composite_token_storage.go:149] Using OS keyring token storage\n")
	env.WriteFile(filepath.Join(env.AgyProfilesRoot, "acc3", "cli.log"),
		"I1216 12:27:21.536449 382 composite_token_storage.go:149] Using file-based token storage because AGY_CLI_FORCE_FILE_TOKEN_STORAGE is set\n")

	stLog := env.MustRun("status", "--harness", "antigravity", "--json").JSON(t)
	if a2 := findHarnessAccount(t, stLog, "antigravity", "acc2"); a2["capabilities"].(map[string]any)["canLaunchTab"] != false || a2["warningCode"] != "agy_incompatible" {
		t.Fatalf("acc2 with keyring fallback log must be blocked fail-closed: %v", a2)
	}
	if a3 := findHarnessAccount(t, stLog, "antigravity", "acc3"); a3["capabilities"].(map[string]any)["canLaunchTab"] != true || a3["warningCode"] != nil {
		t.Fatalf("acc3 with confirmed file-based token storage log must stay launchable without warnings: %v", a3)
	}
	if r2 := env.Run("run", "--harness", "antigravity", "acc2", "--json"); r2.Code == 0 || r2.JSON(t)["error"].(map[string]any)["code"] != "agy_incompatible" {
		t.Fatalf("expected fail-closed agy_incompatible for acc2 keyring log, got:\n%s", r2)
	}
	env.MustRun("run", "--harness", "antigravity", "acc3", "--", "chat")

	// 3. Missing agy binary -> binary_not_found refusal for both Managed Profile and default.
	if err := os.Remove(filepath.Join(env.BinDir, "agy")); err != nil {
		t.Fatal(err)
	}
	stMissing := env.MustRun("status", "--harness", "antigravity", "--json").JSON(t)
	hMissing := stMissing["harnesses"].(map[string]any)["antigravity"].(map[string]any)
	if hMissing["installed"] != false || hMissing["compatibility"].(map[string]any)["code"] != "binary_not_found" {
		t.Fatalf("expected installed=false and binary_not_found, got %v", hMissing)
	}
	for _, target := range []string{"acc3", "default"} {
		rm := env.Run("run", "--harness", "antigravity", target, "--json")
		if rm.Code == 0 || rm.JSON(t)["error"].(map[string]any)["code"] != "binary_not_found" {
			t.Fatalf("expected binary_not_found for target %q, got:\n%s", target, rm)
		}
	}
}

func TestAntigravityLiveSessionsSyncDeferralAndRemoveGuard(t *testing.T) {
	env := NewEnv(t)
	// Stand-in agy sleeps when invoked with "sleep-session", otherwise exits 0.
	env.InstallStandInAgy(`
for arg in "$@"; do
  if [ "$arg" = "sleep-session" ]; then
    sleep 60
    exit 0
  fi
done
exit 0
`)

	env.WriteFile(filepath.Join(env.AgyDefaultHome, "settings.json"), `{"agentMode":"planning"}`+"\n")
	env.MustRun("create", "--harness", "antigravity", "acc2", "--json")
	env.MustRun("create", "--harness", "antigravity", "acc3", "--json")

	// Spawn live stand-in agy sessions:
	//  - default (no --app_data_dir)
	//  - acc2 (--app_data_dir=agy-profiles/acc2)
	//  - acc3 (--app_data_dir agy-profiles/acc3, space-separated)
	//  - excluded probe (agy usage --json sleep-session)
	defPID := env.StartLiveAgyProcess("sleep-session")
	acc2PID := env.StartLiveAgyProcess("--app_data_dir=agy-profiles/acc2", "sleep-session")
	acc3Cmd := exec.Command(filepath.Join(env.BinDir, "agy"), "--app_data_dir", "agy-profiles/acc3", "sleep-session")
	acc3Cmd.Dir = env.Home
	acc3Cmd.Env = []string{"HOME=" + env.Home, "PATH=" + env.BinDir + ":/usr/bin:/bin"}
	if err := acc3Cmd.Start(); err != nil {
		t.Fatalf("start acc3 live session: %v", err)
	}
	acc3PID := acc3Cmd.Process.Pid
	t.Cleanup(func() {
		if acc3Cmd.Process != nil {
			_ = acc3Cmd.Process.Kill()
			_ = acc3Cmd.Wait()
		}
	})
	probePID := env.StartLiveAgyProcess("--app_data_dir=agy-profiles/acc2", "usage", "--json", "sleep-session")

	// Give the spawned shell scripts a brief moment to appear in ps.
	time.Sleep(50 * time.Millisecond)

	st := env.MustRun("status", "--harness", "antigravity", "--json").JSON(t)
	defLive := extractLivePIDs(findHarnessAccount(t, st, "antigravity", "default"))
	acc2Live := extractLivePIDs(findHarnessAccount(t, st, "antigravity", "acc2"))
	acc3Live := extractLivePIDs(findHarnessAccount(t, st, "antigravity", "acc3"))

	if !slices.Contains(defLive, defPID) {
		t.Fatalf("expected default liveSessions to contain PID %d, got %v", defPID, defLive)
	}
	if !slices.Contains(acc2Live, acc2PID) || slices.Contains(acc2Live, probePID) {
		t.Fatalf("expected acc2 liveSessions to contain %d and exclude usage probe %d, got %v", acc2PID, probePID, acc2Live)
	}
	if !slices.Contains(acc3Live, acc3PID) {
		t.Fatalf("expected acc3 liveSessions to contain PID %d, got %v", acc3PID, acc3Live)
	}

	// Mutate Default settings.json -> sync on live acc2 MUST defer with live_session!
	env.WriteFile(filepath.Join(env.AgyDefaultHome, "settings.json"), `{"agentMode":"agentic"}`+"\n")
	rSyncDef := env.MustRun("sync", "--harness", "antigravity", "acc2", "--json").JSON(t)
	if rSyncDef["deferred"] != "live_session" {
		t.Fatalf("expected deferred=live_session while acc2 has Live Session, got %v", rSyncDef)
	}
	var acc2Settings map[string]any
	_ = json.Unmarshal([]byte(env.ReadFile(filepath.Join(env.AgyProfilesRoot, "acc2", "settings.json"))), &acc2Settings)
	if acc2Settings["agentMode"] != "planning" {
		t.Fatalf("deferred sync must not overwrite acc2 settings.json, got %v", acc2Settings)
	}

	// remove without --force MUST refuse with exit 2 profile_in_use!
	rRemBlocked := env.Run("remove", "--harness", "antigravity", "acc2", "--yes", "--json")
	if rRemBlocked.Code != 2 {
		t.Fatalf("expected exit 2 profile_in_use, got:\n%s", rRemBlocked)
	}
	if errObj := rRemBlocked.JSON(t)["error"].(map[string]any); errObj["code"] != "profile_in_use" {
		t.Fatalf("expected profile_in_use error, got %v", errObj)
	}

	// remove --yes --force overrides Live Session guard cleanly.
	env.MustRun("remove", "--harness", "antigravity", "acc2", "--yes", "--force", "--json")

	// Kill acc3 live session -> sync on acc3 now reconciles settings.json without deferral!
	_ = acc3Cmd.Process.Kill()
	_ = acc3Cmd.Wait()
	rSyncAcc3 := env.MustRun("sync", "--harness", "antigravity", "acc3", "--json").JSON(t)
	if rSyncAcc3["deferred"] != "" {
		t.Fatalf("expected empty deferred after acc3 Live Session exited, got %v", rSyncAcc3)
	}
	var acc3Settings map[string]any
	_ = json.Unmarshal([]byte(env.ReadFile(filepath.Join(env.AgyProfilesRoot, "acc3", "settings.json"))), &acc3Settings)
	if acc3Settings["agentMode"] != "agentic" {
		t.Fatalf("expected acc3 settings.json updated to agentic after Live Session ended, got %v", acc3Settings)
	}
}

func TestAntigravityFastIdentityCachingAndDuplicateEmailWarning(t *testing.T) {
	env := NewEnv(t)
	probeCountFile := filepath.Join(env.Root, "login-status-probes.log")

	// Stand-in agy logs every `login --status` invocation to probeCountFile.
	env.InstallStandInAgy(`
if [ "$1" = "login" ] && [ "$2" = "--status" ]; then
  echo "default" >> '` + probeCountFile + `'
  echo "Signed in as default@example.com (Google OAuth)."
  exit 0
fi
if [ "$1" = "--app_data_dir=agy-profiles/acc2" ] && [ "$2" = "login" ] && [ "$3" = "--status" ]; then
  if [ "$AGY_CLI_FORCE_FILE_TOKEN_STORAGE" != "1" ]; then
    echo "missing forced file storage" >&2
    exit 1
  fi
  echo "acc2" >> '` + probeCountFile + `'
  echo "Signed in as alice@example.com (Google OAuth)."
  exit 0
fi
exit 0
`)

	env.MustRun("create", "--harness", "antigravity", "acc-empty", "--json")
	env.MustRun("create", "--harness", "antigravity", "acc2", "--json")
	env.MustRun("create", "--harness", "antigravity", "acc3", "--json")
	env.MustRun("create", "--harness", "antigravity", "acc4", "--json")

	// acc-empty has only a 0-byte session file -> MUST remain needs_auth (loggedIn=false).
	env.WriteFile(filepath.Join(env.AgyProfilesRoot, "acc-empty", "antigravity-oauth-token-unified-session"), "")

	// acc2 has legacy token file with a secret sentinel and NO cli.log -> cache miss triggers 1 `login --status` probe.
	sentinel := "ya29.super-secret-oauth-token-never-read-or-leak"
	env.WriteFile(filepath.Join(env.AgyProfilesRoot, "acc2", "antigravity-oauth-token"), sentinel)

	// acc3 has unified token file + cli.log applyAuthResult with same email (different case) -> 0 probes!
	env.WriteFile(filepath.Join(env.AgyProfilesRoot, "acc3", "antigravity-oauth-token-unified"), sentinel)
	env.WriteFile(filepath.Join(env.AgyProfilesRoot, "acc3", "cli.log"),
		"I1216 12:27:21.536449 382 composite_token_storage.go:149] Using file-based token storage because AGY_CLI_FORCE_FILE_TOKEN_STORAGE is set\n"+
			"I1216 12:27:21.536746 1 server_oauth.go:382] applyAuthResult: email=Alice@Example.com, authMethod=consumer, quotaProject=\n")

	// acc4 has unified token file + log/cli-*.log -> 0 probes!
	env.WriteFile(filepath.Join(env.AgyProfilesRoot, "acc4", "antigravity-oauth-token-unified"), sentinel)
	env.WriteFile(filepath.Join(env.AgyProfilesRoot, "acc4", "log", "cli-20261216_120000.log"),
		"I1216 12:00:01.000000 100 composite_token_storage.go:149] Using file-based token storage because AGY_CLI_FORCE_FILE_TOKEN_STORAGE is set\n"+
			"I1216 12:00:01.100000 1 server_oauth.go:382] applyAuthResult: email=bob@example.com, authMethod=gcp, quotaProject=my-proj\n")

	// First status call: probes default (keyring) and acc2 (cache miss), skips acc-empty/acc3/acc4.
	r1 := env.MustRun("status", "--harness", "antigravity", "--json")
	if strings.Contains(r1.Stdout, sentinel) {
		t.Fatalf("OAuth token sentinel leaked in status output!")
	}
	doc1 := r1.JSON(t)

	def1 := findHarnessAccount(t, doc1, "antigravity", "default")
	if def1["loggedIn"] != true || def1["credentialSource"] != "keychain" || def1["email"] != "default@example.com" {
		t.Fatalf("unexpected keyring default identity: %v", def1)
	}
	empty1 := findHarnessAccount(t, doc1, "antigravity", "acc-empty")
	if empty1["loggedIn"] != false || empty1["status"] != "needs_auth" {
		t.Fatalf("0-byte session file must not count as loggedIn: %v", empty1)
	}
	acc2 := findHarnessAccount(t, doc1, "antigravity", "acc2")
	acc3 := findHarnessAccount(t, doc1, "antigravity", "acc3")
	acc4 := findHarnessAccount(t, doc1, "antigravity", "acc4")
	if acc2["loggedIn"] != true || acc2["email"] != "alice@example.com" || acc2["credentialSource"] != "file" {
		t.Fatalf("unexpected acc2 identity: %v", acc2)
	}
	if acc3["loggedIn"] != true || acc3["email"] != "Alice@Example.com" {
		t.Fatalf("unexpected acc3 log identity: %v", acc3)
	}
	if acc4["loggedIn"] != true || acc4["email"] != "bob@example.com" {
		t.Fatalf("unexpected acc4 log dir identity: %v", acc4)
	}

	// Duplicate email warning (non-blocking): acc2 & acc3 flag each other; acc4 & default have none.
	if !slices.Equal(toStringSlice(acc2["duplicateOf"].([]any)), []string{"acc3"}) {
		t.Fatalf("expected acc2 duplicateOf=[acc3], got %v", acc2["duplicateOf"])
	}
	if !slices.Equal(toStringSlice(acc3["duplicateOf"].([]any)), []string{"acc2"}) {
		t.Fatalf("expected acc3 duplicateOf=[acc2], got %v", acc3["duplicateOf"])
	}
	if acc4["duplicateOf"] != nil || def1["duplicateOf"] != nil {
		t.Fatalf("unique emails must not carry duplicateOf: acc4=%v default=%v", acc4["duplicateOf"], def1["duplicateOf"])
	}
	// Duplicate email warning must NOT block use or launch!
	if acc2["capabilities"].(map[string]any)["canLaunchTab"] != true || acc3["capabilities"].(map[string]any)["canSetDefault"] != true {
		t.Fatalf("duplicate email warning must be non-blocking")
	}
	env.MustRun("use", "-H", "agy", "acc2", "--json")
	env.MustRun("run", "-H", "agy", "acc2", "--check", "--json")

	// Verify identity cache contains zero token secrets.
	cacheText := env.ReadFile(filepath.Join(env.AgyProfilesRoot, "acc2", ".identity-cache.json"))
	if strings.Contains(cacheText, sentinel) {
		t.Fatalf("OAuth token sentinel leaked into .identity-cache.json!")
	}

	probesAfterFirst := strings.Split(strings.TrimSpace(env.ReadFile(probeCountFile)), "\n")
	if len(probesAfterFirst) != 2 {
		t.Fatalf("expected exactly 2 login --status probes (default + acc2), got %v", probesAfterFirst)
	}

	// Second status call: MUST hit cache with ZERO additional `agy login --status` probes!
	env.MustRun("status", "--harness", "antigravity", "--json")
	probesAfterSecond := strings.Split(strings.TrimSpace(env.ReadFile(probeCountFile)), "\n")
	if len(probesAfterSecond) != 2 {
		t.Fatalf("steady-state status re-probed agy login --status instead of hitting cache: %v", probesAfterSecond)
	}
}

func extractLivePIDs(acc map[string]any) []int {
	raw, _ := acc["liveSessions"].([]any)
	out := make([]int, 0, len(raw))
	for _, item := range raw {
		if m, ok := item.(map[string]any); ok {
			if pid, ok := m["pid"].(float64); ok {
				out = append(out, int(pid))
			}
		}
	}
	return out
}
