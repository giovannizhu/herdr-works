package e2e

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

const dumpClaudeScript = `
printf 'ARGS=%s\n' "$*"
printf 'CLAUDE_CONFIG_DIR=%s\n' "${CLAUDE_CONFIG_DIR-<unset>}"
printf 'HERDR_ACCOUNTS_INJECTED_CONFIG_DIR=%s\n' "${HERDR_ACCOUNTS_INJECTED_CONFIG_DIR-<unset>}"
printf 'ANTHROPIC_API_KEY=%s\n' "${ANTHROPIC_API_KEY-<unset>}"
printf 'ANTHROPIC_AUTH_TOKEN=%s\n' "${ANTHROPIC_AUTH_TOKEN-<unset>}"
printf 'CLAUDE_CODE_OAUTH_TOKEN=%s\n' "${CLAUDE_CODE_OAUTH_TOKEN-<unset>}"
printf 'AWS_BEARER_TOKEN_BEDROCK=%s\n' "${AWS_BEARER_TOKEN_BEDROCK-<unset>}"
printf 'ANTHROPIC_CUSTOM_HEADERS=%s\n' "${ANTHROPIC_CUSTOM_HEADERS-<unset>}"
printf 'KEEP_ME=%s\n' "${KEEP_ME-<unset>}"
exit "${TEST_CLAUDE_EXIT:-0}"
`

func parseDump(stdout string) map[string]string {
	m := map[string]string{}
	for _, line := range strings.Split(strings.TrimSpace(stdout), "\n") {
		if k, v, ok := strings.Cut(line, "="); ok {
			m[k] = v
		}
	}
	return m
}

func TestRunLaunchSpecAuthSanitizationAndActivePointer(t *testing.T) {
	env := NewEnv(t)
	env.InstallStandInClaude(dumpClaudeScript)
	env.MustRun("create", "acc2", "--json")

	expectedHome := filepath.Join(env.ProfilesRoot, "acc2", "home")
	if strings.HasSuffix(expectedHome, "/") {
		t.Fatalf("expectedHome should have no trailing slash")
	}

	// 1. Default run strips all conflicting auth env vars + auth-bearing ANTHROPIC_CUSTOM_HEADERS,
	//    injects normalized CLAUDE_CONFIG_DIR and HERDR_ACCOUNTS_INJECTED_CONFIG_DIR, preserves KEEP_ME,
	//    and forwards args verbatim.
	r := env.RunWithEnv(map[string]string{
		"ANTHROPIC_API_KEY":        "sk-bad",
		"ANTHROPIC_AUTH_TOKEN":     "tok-bad",
		"CLAUDE_CODE_OAUTH_TOKEN":  "oauth-bad",
		"AWS_BEARER_TOKEN_BEDROCK": "aws-bad",
		"ANTHROPIC_CUSTOM_HEADERS": "Authorization: Bearer secret",
		"KEEP_ME":                  "yes",
	}, "run", "--harness", "claude", "acc2", "--", "auth", "login", "--verbose")
	if r.Code != 0 {
		t.Fatalf("expected exit 0, got:\n%s", r)
	}
	got := parseDump(r.Stdout)
	if got["ARGS"] != "auth login --verbose" {
		t.Fatalf("ARGS = %q, want %q", got["ARGS"], "auth login --verbose")
	}
	if got["CLAUDE_CONFIG_DIR"] != expectedHome || got["HERDR_ACCOUNTS_INJECTED_CONFIG_DIR"] != expectedHome {
		t.Fatalf("unexpected injected config dir: %v", got)
	}
	for _, stripped := range []string{
		"ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN",
		"AWS_BEARER_TOKEN_BEDROCK", "ANTHROPIC_CUSTOM_HEADERS",
	} {
		if got[stripped] != "<unset>" {
			t.Fatalf("expected %s to be unset, got %q", stripped, got[stripped])
		}
	}
	if got["KEEP_ME"] != "yes" {
		t.Fatalf("expected KEEP_ME preserved, got %q", got["KEEP_ME"])
	}

	// 2. Non-auth ANTHROPIC_CUSTOM_HEADERS is preserved even without --keep-auth-env.
	rNonAuth := env.RunWithEnv(map[string]string{
		"ANTHROPIC_CUSTOM_HEADERS": "X-Trace-Id: trace-123",
	}, "run", "acc2", "--", "--version")
	if rNonAuth.Code != 0 {
		t.Fatalf("expected exit 0, got:\n%s", rNonAuth)
	}
	if parseDump(rNonAuth.Stdout)["ANTHROPIC_CUSTOM_HEADERS"] != "X-Trace-Id: trace-123" {
		t.Fatalf("non-auth custom header should be preserved:\n%s", rNonAuth.Stdout)
	}

	// 3. --keep-auth-env preserves auth env vars.
	rKeep := env.RunWithEnv(map[string]string{
		"ANTHROPIC_API_KEY":        "sk-keep",
		"ANTHROPIC_CUSTOM_HEADERS": "x-api-key: keep-hdr",
	}, "run", "acc2", "--keep-auth-env", "--", "hello")
	if rKeep.Code != 0 {
		t.Fatalf("expected exit 0, got:\n%s", rKeep)
	}
	gotKeep := parseDump(rKeep.Stdout)
	if gotKeep["ANTHROPIC_API_KEY"] != "sk-keep" || gotKeep["ANTHROPIC_CUSTOM_HEADERS"] != "x-api-key: keep-hdr" {
		t.Fatalf("--keep-auth-env did not preserve auth env vars: %v", gotKeep)
	}

	// 4. Exit code propagation from exec'd claude binary.
	rExit := env.RunWithEnv(map[string]string{"TEST_CLAUDE_EXIT": "7"}, "run", "acc2")
	if rExit.Code != 7 {
		t.Fatalf("expected propagated exit 7, got %d", rExit.Code)
	}

	// 5. --active resolves Active Pointer, and `use default` unsets CLAUDE_CONFIG_DIR even if inherited.
	env.MustRun("use", "acc2", "--json")
	rAct := env.Run("run", "--active", "--", "hi")
	if rAct.Code != 0 || parseDump(rAct.Stdout)["CLAUDE_CONFIG_DIR"] != expectedHome {
		t.Fatalf("run --active failed to target acc2:\n%s", rAct)
	}

	env.MustRun("use", "default", "--json")
	rDef := env.RunWithEnv(map[string]string{
		"CLAUDE_CONFIG_DIR":                  expectedHome,
		"HERDR_ACCOUNTS_INJECTED_CONFIG_DIR": expectedHome,
	}, "run", "--active", "--", "hi")
	if rDef.Code != 0 {
		t.Fatalf("run --active (default) failed:\n%s", rDef)
	}
	gotDef := parseDump(rDef.Stdout)
	if gotDef["CLAUDE_CONFIG_DIR"] != "<unset>" || gotDef["HERDR_ACCOUNTS_INJECTED_CONFIG_DIR"] != "<unset>" {
		t.Fatalf("default run must unset CLAUDE_CONFIG_DIR and marker, got %v", gotDef)
	}
}

func TestRunHotPathSyncSemantics(t *testing.T) {
	env := NewEnv(t)
	env.InstallStandInClaude("exit 0")

	env.WriteFile(filepath.Join(env.DefaultHome, "skills", "s1.md"), "skill")
	env.WriteFile(filepath.Join(env.DefaultHome, "settings.json"), `{"outputStyle":"concise"}`+"\n")
	env.WriteFile(env.DefaultState, `{"theme":"dark"}`+"\n")

	env.MustRun("create", "acc2", "--json")
	profileHome := filepath.Join(env.ProfilesRoot, "acc2", "home")
	profileState := filepath.Join(profileHome, ".claude.json")
	profileSettings := filepath.Join(profileHome, "settings.json")
	skillsLink := filepath.Join(profileHome, "skills")

	// 1. Default digests UNCHANGED: delete skills symlink, mutate profile .claude.json with a sentinel.
	//    `run acc2` must recreate the missing symlink, and must NOT rewrite .claude.json!
	if err := os.Remove(skillsLink); err != nil {
		t.Fatal(err)
	}
	sentinel := "{\"theme\":\"dark\",\"untouchedSentinel\":1}\n"
	env.WriteFile(profileState, sentinel)
	infoBefore, err := os.Stat(profileState)
	if err != nil {
		t.Fatal(err)
	}

	env.MustRun("run", "acc2")
	if _, err := os.Readlink(skillsLink); err != nil {
		t.Fatalf("hot-path run should recreate missing allowlisted symlink: %v", err)
	}
	if env.ReadFile(profileState) != sentinel {
		t.Fatalf("hot-path run rewrote .claude.json even though Default digests were unchanged!")
	}
	infoAfter, err := os.Stat(profileState)
	if err != nil {
		t.Fatal(err)
	}
	if !infoAfter.ModTime().Equal(infoBefore.ModTime()) {
		t.Fatalf("hot-path run touched .claude.json mtime when Default digests were unchanged!")
	}

	// 2. --no-sync skips even recreating missing symlinks.
	if err := os.Remove(skillsLink); err != nil {
		t.Fatal(err)
	}
	env.MustRun("run", "acc2", "--no-sync")
	if _, err := os.Lstat(skillsLink); !os.IsNotExist(err) {
		t.Fatalf("--no-sync must not recreate missing symlinks")
	}

	// 3. Default digests CHANGED while Live Session exists -> run does NOT rewrite .claude.json
	//    and does NOT run full sync.
	env.WriteFile(filepath.Join(env.DefaultHome, "settings.json"), `{"outputStyle":"explanatory"}`+"\n")
	env.WriteFile(env.DefaultState, `{"theme":"solarized"}`+"\n")
	livePID := env.StartLiveProcess()
	liveFile := filepath.Join(profileHome, "sessions", fmt.Sprintf("%d.json", livePID))
	env.WriteFile(liveFile, fmt.Sprintf(`{"pid":%d,"sessionId":"s-hot","cwd":"/tmp"}`, livePID))

	env.MustRun("run", "acc2")
	if env.ReadFile(profileState) != sentinel {
		t.Fatalf("run must NOT rewrite .claude.json while a Live Session exists!")
	}
	var stSettings map[string]any
	_ = json.Unmarshal([]byte(env.ReadFile(profileSettings)), &stSettings)
	if stSettings["outputStyle"] != "concise" {
		t.Fatalf("run without --sync must not full-sync while Live Session exists, got %v", stSettings)
	}

	// 4. --sync forces full sync even with Live Session (syncs settings.json, still defers .claude.json!).
	env.MustRun("run", "acc2", "--sync")
	_ = json.Unmarshal([]byte(env.ReadFile(profileSettings)), &stSettings)
	if stSettings["outputStyle"] != "explanatory" {
		t.Fatalf("--sync should force full sync of settings.json, got %v", stSettings)
	}
	if env.ReadFile(profileState) != sentinel {
		t.Fatalf("--sync must still defer .claude.json while Live Session exists!")
	}

	// 5. Once Live Session ends and Default digest differs, plain `run acc2` runs full sync and updates .claude.json.
	if err := os.Remove(liveFile); err != nil {
		t.Fatal(err)
	}
	env.MustRun("run", "acc2")
	var mergedState map[string]any
	if err := json.Unmarshal([]byte(env.ReadFile(profileState)), &mergedState); err != nil {
		t.Fatal(err)
	}
	if mergedState["theme"] != "solarized" {
		t.Fatalf("expected plain run to full-sync after Live Session ended and Default digest differed, got %v", mergedState)
	}

	// 6. Invalid flag combinations exit 2.
	for _, bad := range [][]string{
		{"run", "acc2", "--sync", "--no-sync", "--json"},
		{"run", "--active", "acc2", "--json"},
		{"run", "--json"},
	} {
		rb := env.Run(bad...)
		if rb.Code != 2 {
			t.Fatalf("expected exit 2 for %v, got:\n%s", bad, rb)
		}
	}
}
