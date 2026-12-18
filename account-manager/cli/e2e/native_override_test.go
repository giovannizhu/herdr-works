package e2e

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// Native settings override: the Default Account runs on the native
// config, so routing keys in the native settings.json (written by a gateway
// manager such as Magpie, or by hand) replace its subscription. Status names
// those keys, never their values, and says whether Magpie's restore command
// can take them out. `native restore` runs that command on this Machine.

const overridingNativeSettings = `{
  "env": {
    "ANTHROPIC_BASE_URL": "http://127.0.0.1:9/gateway",
    "ANTHROPIC_AUTH_TOKEN": "gateway-token-must-never-leak",
    "CLAUDE_CODE_EFFORT_LEVEL": "high",
    "DISABLE_TELEMETRY": "1"
  },
  "model": "acme/model-x",
  "theme": "dark"
}`

func defaultAccountRow(t *testing.T, env *Env) map[string]any {
	t.Helper()
	return defaultAccountRowOf(t, env.MustRun("status", "--json"))
}

// defaultAccountRowOf reads the Default Account row from a `status --json`
// result, failing if a native settings value leaked into it.
func defaultAccountRowOf(t *testing.T, r Result) map[string]any {
	t.Helper()
	if r.Code != 0 {
		t.Fatalf("status failed:\n%s", r)
	}
	if strings.Contains(r.Stdout, "gateway-token-must-never-leak") || strings.Contains(r.Stdout, "127.0.0.1:9") {
		t.Fatalf("a native settings value leaked into status:\n%s", r.Stdout)
	}
	h := r.JSON(t)["harnesses"].(map[string]any)["claude"].(map[string]any)
	for _, a := range h["accounts"].([]any) {
		row := a.(map[string]any)
		if row["id"] == "default" {
			return row
		}
	}
	t.Fatalf("no default account in status:\n%s", r.Stdout)
	return nil
}

// installStandInMagpieRestore places a stand-in `magpie` whose `claude
// default` logs the call and rewrites the native settings without routing,
// the way Magpie restores what it had before.
func (e *Env) installStandInMagpieRestore(exitCode string) string {
	e.t.Helper()
	return e.installStandInMagpieRestoreIn(e.BinDir, exitCode)
}

func (e *Env) installStandInMagpieRestoreIn(dir, exitCode string) string {
	e.t.Helper()
	logPath := filepath.Join(e.Root, "magpie-calls.log")
	restored := filepath.Join(e.Root, "restored-settings.json")
	e.WriteFile(restored, `{"theme": "dark"}`)
	script := "#!/bin/sh\necho \"$*\" >> '" + logPath + "'\n" +
		"if [ \"$1 $2\" = \"claude default\" ]; then\n" +
		"  echo 'restore output with gateway-token-must-never-leak'\n" +
		"  [ " + exitCode + " -eq 0 ] && cp '" + restored + "' '" + filepath.Join(e.DefaultHome, "settings.json") + "'\n" +
		"  exit " + exitCode + "\n" +
		"fi\nexit 0\n"
	if err := os.MkdirAll(dir, 0o755); err != nil {
		e.t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "magpie"), []byte(script), 0o755); err != nil {
		e.t.Fatal(err)
	}
	return logPath
}

func TestStatusNamesNativeRoutingKeysWithoutValues(t *testing.T) {
	env := NewEnv(t)
	env.InstallStandInClaude("exit 0")
	env.WriteFile(filepath.Join(env.DefaultHome, "settings.json"), overridingNativeSettings)

	row := defaultAccountRow(t, env)
	ov, ok := row["nativeOverride"].(map[string]any)
	if !ok {
		t.Fatalf("expected nativeOverride on the Default Account, got %v", row)
	}
	if ov["settingsFile"] != filepath.Join(env.DefaultHome, "settings.json") {
		t.Fatalf("settingsFile = %v", ov["settingsFile"])
	}
	var keys []string
	for _, k := range ov["keys"].([]any) {
		keys = append(keys, k.(string))
	}
	want := "env.ANTHROPIC_AUTH_TOKEN,env.ANTHROPIC_BASE_URL,env.CLAUDE_CODE_EFFORT_LEVEL,model"
	if strings.Join(keys, ",") != want {
		t.Fatalf("keys = %v, want %s", keys, want)
	}
	if ov["restore"] != "" {
		t.Fatalf("restore must be empty without Magpie's command, got %v", ov["restore"])
	}

	env.installStandInMagpieRestore("0")
	row = defaultAccountRow(t, env)
	if got := row["nativeOverride"].(map[string]any)["restore"]; got != "magpie" {
		t.Fatalf("restore = %v, want magpie when Magpie's command is on PATH", got)
	}
}

func TestStatusIgnoresNativeSettingsThatKeepTheSubscription(t *testing.T) {
	env := NewEnv(t)
	env.InstallStandInClaude("exit 0")
	// A /model pick or an effort preference runs on the subscription.
	env.WriteFile(filepath.Join(env.DefaultHome, "settings.json"),
		`{"model": "opus", "effortLevel": "high", "env": {"CLAUDE_CODE_EFFORT_LEVEL": "high"}}`)
	if ov, present := defaultAccountRow(t, env)["nativeOverride"]; present && ov != nil {
		t.Fatalf("no override expected, got %v", ov)
	}

	// Managed Profiles never carry one (Tier 3 strips routing).
	env.WriteFile(filepath.Join(env.DefaultHome, "settings.json"), overridingNativeSettings)
	env.MustRun("create", "work", "--json")
	r := env.MustRun("status", "--json")
	for _, a := range r.JSON(t)["harnesses"].(map[string]any)["claude"].(map[string]any)["accounts"].([]any) {
		row := a.(map[string]any)
		if row["id"] != "default" && row["nativeOverride"] != nil {
			t.Fatalf("%v must not report a native override", row["id"])
		}
	}
}

func TestNativeRestoreRunsMagpiesRestoreAndReportsTheCleanState(t *testing.T) {
	env := NewEnv(t)
	env.InstallStandInClaude("exit 0")
	env.WriteFile(filepath.Join(env.DefaultHome, "settings.json"), overridingNativeSettings)
	logPath := env.installStandInMagpieRestore("0")

	r := env.MustRun("native", "restore", "--json")
	if strings.Contains(r.Stdout+r.Stderr, "gateway-token-must-never-leak") {
		t.Fatalf("Magpie output leaked:\n%s", r)
	}
	doc := r.JSON(t)
	if doc["restoredBy"] != "magpie" || doc["nativeOverride"] != nil {
		t.Fatalf("unexpected restore result: %v", doc)
	}
	if got := strings.TrimSpace(env.ReadFile(logPath)); got != "claude default" {
		t.Fatalf("magpie calls = %q, want exactly `claude default`", got)
	}
	if ov := defaultAccountRow(t, env)["nativeOverride"]; ov != nil {
		t.Fatalf("override must clear after restore, got %v", ov)
	}
}

func TestNativeRestoreRefusesWithoutMagpieOrWhenItFails(t *testing.T) {
	env := NewEnv(t)
	env.InstallStandInClaude("exit 0")
	env.WriteFile(filepath.Join(env.DefaultHome, "settings.json"), overridingNativeSettings)

	r := env.Run("native", "restore", "--json")
	if r.Code == 0 {
		t.Fatalf("expected a refusal without Magpie:\n%s", r)
	}
	if code := r.JSON(t)["error"].(map[string]any)["code"]; code != "native_restore_unavailable" {
		t.Fatalf("code = %v", code)
	}

	env.installStandInMagpieRestore("3")
	r = env.Run("native", "restore", "--json")
	if r.Code == 0 || strings.Contains(r.Stdout+r.Stderr, "gateway-token-must-never-leak") {
		t.Fatalf("expected a clean failure:\n%s", r)
	}
	if code := r.JSON(t)["error"].(map[string]any)["code"]; code != "native_restore_failed" {
		t.Fatalf("code = %v", code)
	}
}

// Herdr runs the engine with a non-interactive PATH that often lacks the
// folder Magpie was installed to. Restore still finds Magpie in the usual
// install folders, but only trusts a command found there when Magpie's stash
// (what it saved before writing the native settings) is on this Machine.
func TestNativeRestoreFindsMagpieOutsideThePathWhenItsStashIsPresent(t *testing.T) {
	env := NewEnv(t)
	env.InstallStandInClaude("exit 0")
	env.WriteFile(filepath.Join(env.DefaultHome, "settings.json"), overridingNativeSettings)
	logPath := env.installStandInMagpieRestoreIn(filepath.Join(env.Home, ".local", "bin"), "0")

	if got := defaultAccountRow(t, env)["nativeOverride"].(map[string]any)["restore"]; got != "" {
		t.Fatalf("restore = %v, want none without Magpie's stash", got)
	}

	env.WriteFile(filepath.Join(env.Home, ".config", "magpie", "stash.json"), "{}")
	if got := defaultAccountRow(t, env)["nativeOverride"].(map[string]any)["restore"]; got != "magpie" {
		t.Fatalf("restore = %v, want magpie from ~/.local/bin with a stash", got)
	}
	doc := env.MustRun("native", "restore", "--json").JSON(t)
	if doc["restoredBy"] != "magpie" || doc["nativeOverride"] != nil {
		t.Fatalf("unexpected restore result: %v", doc)
	}
	if got := strings.TrimSpace(env.ReadFile(logPath)); got != "claude default" {
		t.Fatalf("magpie calls = %q, want exactly `claude default`", got)
	}
}

func TestNativeRestoreLooksInSystemInstallFolders(t *testing.T) {
	env := NewEnv(t)
	env.InstallStandInClaude("exit 0")
	env.WriteFile(filepath.Join(env.DefaultHome, "settings.json"), overridingNativeSettings)
	env.WriteFile(filepath.Join(env.Home, ".config", "magpie", "stash.json"), "{}")
	sysDir := filepath.Join(env.Root, "opt-homebrew-bin")
	env.installStandInMagpieRestoreIn(sysDir, "0")
	env.ExtraEnv["HERDR_ACCOUNTS_TEST_MAGPIE_SYSTEM_DIRS"] = sysDir

	// Only the seam build honors the system-folder override; the production
	// binary would look in this host's real /opt/homebrew/bin and /usr/local/bin.
	row := defaultAccountRowOf(t, runBinary(t, SeamBinary(t), env, nil, "status", "--json"))
	if got := row["nativeOverride"].(map[string]any)["restore"]; got != "magpie" {
		t.Fatalf("restore = %v, want magpie from a system install folder", got)
	}
}
