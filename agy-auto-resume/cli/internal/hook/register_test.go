package hook_test

import (
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"github.com/giovannizhu/herdr-works/agy-auto-resume/cli/internal/hook"
)

func TestIsInstalledReadsHooksJSON(t *testing.T) {
	t.Parallel()

	dir := t.TempDir()
	path := filepath.Join(dir, "hooks.json")

	if hook.IsInstalled(path) {
		t.Fatalf("missing hooks.json reported installed")
	}

	otherOnly := `{"lint-checker":{"Stop":[{"type":"command","command":"./lint.sh"}]}}`
	if err := os.WriteFile(path, []byte(otherOnly), 0o600); err != nil {
		t.Fatal(err)
	}
	if hook.IsInstalled(path) {
		t.Fatalf("unrelated hook reported installed")
	}

	disabled := `{"herdr-agy-resume":{"enabled":false,"Stop":[{"type":"command","command":"herdr-agy-resume hook stop"}]}}`
	if err := os.WriteFile(path, []byte(disabled), 0o600); err != nil {
		t.Fatal(err)
	}
	if hook.IsInstalled(path) {
		t.Fatalf("disabled hook reported installed")
	}

	installed := `{"herdr-agy-resume":{"Stop":[{"type":"command","command":"herdr-agy-resume hook stop","timeout":10}]}}`
	if err := os.WriteFile(path, []byte(installed), 0o600); err != nil {
		t.Fatal(err)
	}
	if !hook.IsInstalled(path) {
		t.Fatalf("installed hook reported not installed")
	}

	// Non-object top-level keys (such as "$schema" or numeric metadata) must not break IsInstalled.
	withSchema := `{
		"$schema": "https://example.invalid/hooks.schema.json",
		"version": 1,
		"lint-checker": {"Stop": [{"type": "command", "command": "./lint.sh"}]},
		"herdr-agy-resume": {"Stop": [{"type": "command", "command": "herdr-agy-resume hook stop", "timeout": 10}]}
	}`
	if err := os.WriteFile(path, []byte(withSchema), 0o600); err != nil {
		t.Fatal(err)
	}
	if !hook.IsInstalled(path) {
		t.Fatalf("installed hook with $schema reported not installed")
	}
}

func TestInstallCreatesMissingHooksJSONAndRegistersGuardedCommand(t *testing.T) {
	t.Parallel()

	dir := t.TempDir()
	hooksPath := filepath.Join(dir, ".gemini", "config", "hooks.json")
	binPath := filepath.Join(dir, "my bin", "herdr-agy-resume")

	res, err := hook.Install(hooksPath, binPath)
	if err != nil {
		t.Fatalf("Install failed: %v", err)
	}
	if !res.Installed || !res.Changed || res.Path != hooksPath || res.Key != hook.HookKey {
		t.Fatalf("unexpected install result: %+v", res)
	}
	if !hook.IsInstalled(hooksPath) {
		t.Fatalf("hook.IsInstalled(%q) = false, want true", hooksPath)
	}

	if runtime.GOOS != "windows" {
		// Guarded shell command must succeed (exit 0) even when the binary does not exist.
		cmd := exec.Command("/bin/sh", "-c", res.Command)
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("guarded command %q failed with missing binary: %v (%s)", res.Command, err, out)
		}
	}

	// Second install with identical binary path is idempotent (Changed == false).
	res2, err := hook.Install(hooksPath, binPath)
	if err != nil {
		t.Fatalf("second Install failed: %v", err)
	}
	if !res2.Installed || res2.Changed {
		t.Fatalf("expected idempotent install (Installed=true, Changed=false), got %+v", res2)
	}
}

func TestInstallPreservesUnrelatedHooksAndFields(t *testing.T) {
	t.Parallel()

	dir := t.TempDir()
	hooksPath := filepath.Join(dir, "hooks.json")
	existing := `{
  "$schema": "https://example.invalid/hooks.schema.json",
  "custom-linter": {
    "PreToolUse": [
      {
        "type": "command",
        "command": "/usr/local/bin/lint --strict",
        "matcher": "Bash"
      }
    ],
    "Stop": [
      {
        "type": "command",
        "command": "./notify.sh"
      }
    ]
  },
  "my-notifier": {
    "enabled": true,
    "Stop": [
      {
        "type": "command",
        "command": "echo done"
      }
    ]
  }
}`
	if err := os.WriteFile(hooksPath, []byte(existing), 0o644); err != nil {
		t.Fatal(err)
	}

	binPath := filepath.Join(dir, "herdr-agy-resume")
	res, err := hook.Install(hooksPath, binPath)
	if err != nil {
		t.Fatalf("Install failed: %v", err)
	}
	if !res.Installed || !res.Changed {
		t.Fatalf("unexpected install result: %+v", res)
	}

	if runtime.GOOS != "windows" {
		info, err := os.Stat(hooksPath)
		if err != nil {
			t.Fatal(err)
		}
		if perm := info.Mode().Perm(); perm != 0o644 {
			t.Fatalf("hooks.json perm = %04o, want preserved 0644", perm)
		}
	}

	raw, err := os.ReadFile(hooksPath)
	if err != nil {
		t.Fatal(err)
	}
	var parsed map[string]any
	if err := json.Unmarshal(raw, &parsed); err != nil {
		t.Fatalf("unmarshal merged hooks.json: %v", err)
	}
	for _, key := range []string{"$schema", "custom-linter", "my-notifier", hook.HookKey} {
		if _, ok := parsed[key]; !ok {
			t.Fatalf("expected key %q preserved/present in hooks.json: %s", key, raw)
		}
	}
	if !strings.Contains(string(raw), `"matcher": "Bash"`) {
		t.Fatalf("nested field matcher was not preserved: %s", raw)
	}
}

func TestInstallReplacesDisabledOrOutdatedEntry(t *testing.T) {
	t.Parallel()

	dir := t.TempDir()
	hooksPath := filepath.Join(dir, "hooks.json")
	disabled := `{"herdr-agy-resume":{"enabled":false,"Stop":[{"type":"command","command":"/old/path hook stop"}]}}`
	if err := os.WriteFile(hooksPath, []byte(disabled), 0o600); err != nil {
		t.Fatal(err)
	}

	if hook.IsInstalled(hooksPath) {
		t.Fatalf("expected disabled hook to report not installed")
	}

	newBin := filepath.Join(dir, "new", "herdr-agy-resume")
	res, err := hook.Install(hooksPath, newBin)
	if err != nil {
		t.Fatalf("Install failed: %v", err)
	}
	if !res.Installed || !res.Changed {
		t.Fatalf("expected update (Installed=true, Changed=true), got %+v", res)
	}
	if !hook.IsInstalled(hooksPath) {
		t.Fatalf("expected hook.IsInstalled=true after reinstall")
	}
	if !strings.Contains(res.Command, newBin) {
		t.Fatalf("command %q does not reference %q", res.Command, newBin)
	}
}

func TestInstallRejectsMalformedJSONWithoutOverwriting(t *testing.T) {
	t.Parallel()

	dir := t.TempDir()
	hooksPath := filepath.Join(dir, "hooks.json")
	orig := `{not valid json`
	if err := os.WriteFile(hooksPath, []byte(orig), 0o600); err != nil {
		t.Fatal(err)
	}

	if _, err := hook.Install(hooksPath, "/usr/local/bin/herdr-agy-resume"); err == nil {
		t.Fatalf("expected error on malformed hooks.json")
	}
	got, err := os.ReadFile(hooksPath)
	if err != nil {
		t.Fatal(err)
	}
	if string(got) != orig {
		t.Fatalf("malformed file was modified: got %q, want %q", got, orig)
	}
}

func TestUninstallRemovesOnlyOurKeyAndPreservesOthers(t *testing.T) {
	t.Parallel()

	dir := t.TempDir()
	hooksPath := filepath.Join(dir, "hooks.json")
	initial := `{
  "other-hook": {
    "Stop": [{"type": "command", "command": "./other.sh"}]
  }
}`
	if err := os.WriteFile(hooksPath, []byte(initial), 0o600); err != nil {
		t.Fatal(err)
	}

	if _, err := hook.Install(hooksPath, "/Users/alice/.local/bin/herdr-agy-resume"); err != nil {
		t.Fatal(err)
	}
	if !hook.IsInstalled(hooksPath) {
		t.Fatalf("expected installed before uninstall")
	}

	res, err := hook.Uninstall(hooksPath)
	if err != nil {
		t.Fatalf("Uninstall failed: %v", err)
	}
	if res.Installed || !res.Changed {
		t.Fatalf("unexpected uninstall result: %+v", res)
	}
	if hook.IsInstalled(hooksPath) {
		t.Fatalf("expected hook.IsInstalled=false after uninstall")
	}

	raw, err := os.ReadFile(hooksPath)
	if err != nil {
		t.Fatalf("hooks.json should still exist: %v", err)
	}
	var parsed map[string]any
	if err := json.Unmarshal(raw, &parsed); err != nil {
		t.Fatalf("parse hooks.json after uninstall: %v", err)
	}
	if _, ok := parsed["other-hook"]; !ok {
		t.Fatalf("other-hook was removed: %s", raw)
	}
	if _, ok := parsed[hook.HookKey]; ok {
		t.Fatalf("%s still present after uninstall: %s", hook.HookKey, raw)
	}

	// Second uninstall is idempotent.
	res2, err := hook.Uninstall(hooksPath)
	if err != nil {
		t.Fatalf("second Uninstall failed: %v", err)
	}
	if res2.Installed || res2.Changed {
		t.Fatalf("expected idempotent uninstall, got %+v", res2)
	}
}

func TestUninstallMissingFileIsIdempotentNoOp(t *testing.T) {
	t.Parallel()

	hooksPath := filepath.Join(t.TempDir(), ".gemini", "config", "hooks.json")
	res, err := hook.Uninstall(hooksPath)
	if err != nil {
		t.Fatalf("Uninstall missing file failed: %v", err)
	}
	if res.Installed || res.Changed {
		t.Fatalf("expected no-op uninstall on missing file, got %+v", res)
	}
	if _, err := os.Stat(hooksPath); !os.IsNotExist(err) {
		t.Fatalf("Uninstall should not create missing hooks.json")
	}
}

func TestGuardedCommandForOS(t *testing.T) {
	t.Parallel()

	posixBin := "/Users/alice/my bin/herdr-agy-resume"
	gotPOSIX := hook.GuardedCommandForOS(posixBin, "linux")
	wantPOSIX := "[ ! -x '/Users/alice/my bin/herdr-agy-resume' ] || '/Users/alice/my bin/herdr-agy-resume' hook stop"
	if gotPOSIX != wantPOSIX {
		t.Fatalf("POSIX GuardedCommandForOS = %q, want %q", gotPOSIX, wantPOSIX)
	}

	winSpaces := `C:\Users\Alice Smith\.local\bin\herdr-agy-resume.exe`
	gotWin := hook.GuardedCommandForOS(winSpaces, "windows")
	wantWin := `if exist "C:\Users\Alice Smith\.local\bin\herdr-agy-resume.exe" "C:\Users\Alice Smith\.local\bin\herdr-agy-resume.exe" hook stop`
	if gotWin != wantWin {
		t.Fatalf("Windows GuardedCommandForOS = %q, want %q", gotWin, wantWin)
	}

	winSpecial := `C:/Users/100%/bin/../bin/herdr-agy-resume.exe`
	gotSpecial := hook.GuardedCommandForOS(winSpecial, "windows")
	wantSpecial := `if exist "C:\Users\100%%\bin\herdr-agy-resume.exe" "C:\Users\100%%\bin\herdr-agy-resume.exe" hook stop`
	if gotSpecial != wantSpecial {
		t.Fatalf("Windows GuardedCommandForOS (special) = %q, want %q", gotSpecial, wantSpecial)
	}
}
