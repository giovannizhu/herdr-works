package antigravity

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/apperr"
	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/harness"
	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/routing"
)

func newRoutingTestManager(t *testing.T) (*Manager, string) {
	t.Helper()
	home := t.TempDir()
	if resolved, err := filepath.EvalSymlinks(home); err == nil {
		home = resolved
	}
	t.Setenv("HOME", home)
	t.Setenv("HERDR_ACCOUNTS_ANTIGRAVITY_ROOT", "")
	t.Setenv("AGY_PROFILES_ROOT", "")
	t.Setenv("ZDOTDIR", "")
	t.Setenv("XDG_CONFIG_HOME", "")
	t.Setenv("SHELL", "/bin/bash")
	m, err := NewManager()
	if err != nil {
		t.Fatalf("NewManager: %v", err)
	}
	return m, home
}

func TestAntigravityShellInitSnippets(t *testing.T) {
	m, _ := newRoutingTestManager(t)

	for _, tc := range []struct {
		shell   string
		wantSub []string
	}{
		{
			shell: "bash",
			wantSub: []string{
				"agy()",
				"--app_data_dir",
				"-app_data_dir",
				"command agy",
				"HERDR_ACCOUNTS_ANTIGRAVITY_ROOT",
				"AGY_PROFILES_ROOT",
				"herdr-accounts run --harness antigravity --active --",
				"command agy",
			},
		},
		{
			shell: "zsh",
			wantSub: []string{
				"agy()",
				"--app_data_dir",
				"-app_data_dir",
				"command agy",
				"herdr-accounts run --harness antigravity --active --",
			},
		},
		{
			shell: "fish",
			wantSub: []string{
				"function agy --wraps=agy",
				"--app_data_dir",
				"-app_data_dir",
				"command agy $argv",
				"herdr-accounts run --harness antigravity --active -- $argv",
			},
		},
	} {
		resolved, snippet, err := m.ShellInit(tc.shell)
		if err != nil {
			t.Fatalf("ShellInit(%s): %v", tc.shell, err)
		}
		if resolved != tc.shell {
			t.Fatalf("resolved shell = %q, want %q", resolved, tc.shell)
		}
		for _, sub := range tc.wantSub {
			if !strings.Contains(snippet, sub) {
				t.Fatalf("ShellInit(%s) missing %q:\n%s", tc.shell, sub, snippet)
			}
		}
		// Thin-delegator invariant: never hardcode token storage override or --app_data_dir=<path> assignment in shell snippet.
		if strings.Contains(snippet, "AGY_CLI_FORCE_FILE_TOKEN_STORAGE") {
			t.Fatalf("ShellInit(%s) must not hardcode AGY_CLI_FORCE_FILE_TOKEN_STORAGE:\n%s", tc.shell, snippet)
		}
	}

	if _, _, err := m.ShellInit("tcsh"); err == nil {
		t.Fatalf("expected error for unsupported shell")
	} else if ae := apperr.From(err); ae.Code != "unsupported_shell" || ae.Exit != apperr.ExitInvalid {
		t.Fatalf("unexpected error for unsupported shell: %v", err)
	}
}

func TestAntigravityShimLifecycleAndSafety(t *testing.T) {
	m, home := newRoutingTestManager(t)
	binDir := filepath.Join(home, "real-bin")
	if err := os.MkdirAll(binDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(binDir, "agy"), []byte("#!/bin/sh\nexit 0\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", binDir+":/usr/bin:/bin")

	// Before install
	pre, err := m.ShimStatus("")
	if err != nil {
		t.Fatalf("ShimStatus pre: %v", err)
	}
	if pre.Harness != harness.IDAntigravity || pre.Installed || pre.Managed {
		t.Fatalf("unexpected pre-install shim status: %+v", pre)
	}
	if pre.ShimPath != m.Paths.DefaultShim {
		t.Fatalf("shimPath = %q, want %q", pre.ShimPath, m.Paths.DefaultShim)
	}

	// Install
	inst, err := m.InstallShim("")
	if err != nil {
		t.Fatalf("InstallShim: %v", err)
	}
	if !inst.Installed || !inst.Managed || inst.Harness != harness.IDAntigravity {
		t.Fatalf("unexpected install result: %+v", inst)
	}
	data, err := os.ReadFile(m.Paths.DefaultShim)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(data), "# herdr-accounts-shim: harness=antigravity version=1") {
		t.Fatalf("missing antigravity shim marker:\n%s", data)
	}

	// Overlap with DefaultHome refused
	if _, err := m.InstallShim(m.Paths.DefaultHome); err == nil {
		t.Fatalf("expected path_overlap error when shim dir overlaps DefaultHome")
	} else if ae := apperr.From(err); ae.Code != "path_overlap" {
		t.Fatalf("expected path_overlap, got %v", err)
	}

	// Foreign file refused
	foreignDir := filepath.Join(home, "foreign-bin")
	if err := os.MkdirAll(foreignDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(foreignDir, "agy"), []byte("#!/bin/sh\necho foreign\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	if _, err := m.InstallShim(foreignDir); err == nil {
		t.Fatalf("expected foreign_binary error on install")
	} else if ae := apperr.From(err); ae.Code != "foreign_binary" {
		t.Fatalf("expected foreign_binary, got %v", err)
	}
	if _, err := m.UninstallShim(foreignDir); err == nil {
		t.Fatalf("expected foreign_binary error on uninstall")
	} else if ae := apperr.From(err); ae.Code != "foreign_binary" {
		t.Fatalf("expected foreign_binary, got %v", err)
	}

	// Uninstall managed shim
	un, err := m.UninstallShim("")
	if err != nil {
		t.Fatalf("UninstallShim: %v", err)
	}
	if !un.Removed || un.Installed {
		t.Fatalf("unexpected uninstall result: %+v", un)
	}
}

func TestAntigravityRoutingStatusAndLegacyHookUpgrade(t *testing.T) {
	m, home := newRoutingTestManager(t)
	binDir := filepath.Join(home, "real-bin")
	if err := os.MkdirAll(binDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(binDir, "agy"), []byte("#!/bin/sh\nexit 0\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("PATH", binDir+":/usr/bin:/bin")
	t.Setenv("SHELL", "/bin/zsh")

	// Write a legacy Claude-only managed block into ~/.zshrc.
	zshrc := filepath.Join(home, ".zshrc")
	original := "export FOO=bar\n"
	legacy := harness.ShellHookStartMarker + "\n" +
		`[ -x "$HOME/.local/bin/herdr-accounts" ] && eval "$("$HOME/.local/bin/herdr-accounts" routing shell-init --harness claude --shell zsh)"` + "\n" +
		harness.ShellHookEndMarker + "\n"
	if err := os.WriteFile(zshrc, []byte(original+"\n"+legacy), 0o644); err != nil {
		t.Fatal(err)
	}

	// routing status --harness antigravity flags upgrade needed.
	rep, err := m.RoutingStatusReport("")
	if err != nil {
		t.Fatalf("RoutingStatusReport: %v", err)
	}
	if rep.Harness != harness.IDAntigravity || rep.Mode != "explicit-only" || rep.ShellHookDetected || !rep.ShellHookNeedsUpgrade {
		t.Fatalf("expected explicit-only + shellHookNeedsUpgrade, got %+v", rep)
	}
	if rep.WarningCode == nil || *rep.WarningCode != routing.WarningShellHookUpgradeNeeded {
		t.Fatalf("expected warningCode=%q, got %+v", routing.WarningShellHookUpgradeNeeded, rep)
	}

	// routing hook install --harness antigravity upgrades in place.
	up, err := m.InstallShellHook("zsh")
	if err != nil {
		t.Fatalf("InstallShellHook: %v", err)
	}
	if !up.Changed || up.State != harness.ShellHookInstalled || up.NeedsUpgrade {
		t.Fatalf("unexpected upgrade result: %+v", up)
	}

	repAfter, err := m.RoutingStatusReport("")
	if err != nil {
		t.Fatalf("RoutingStatusReport after upgrade: %v", err)
	}
	if repAfter.Mode != "shell-init" || !repAfter.ShellHookDetected || repAfter.ShellHookNeedsUpgrade || repAfter.WarningCode != nil {
		t.Fatalf("expected healthy shell-init after upgrade, got %+v", repAfter)
	}
}
