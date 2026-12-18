package routing_test

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/harness"
	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/routing"
)

func TestShellHookLineCoversHarness(t *testing.T) {
	cases := []struct {
		name      string
		line      string
		wantCl    bool
		wantAgy   bool
	}{
		{
			name:    "unified eval without harness",
			line:    `eval "$(herdr-accounts routing shell-init --shell zsh)"`,
			wantCl:  true,
			wantAgy: true,
		},
		{
			name:    "unified guarded managed block line",
			line:    `[ -x "$HOME/.local/bin/herdr-accounts" ] && eval "$("$HOME/.local/bin/herdr-accounts" routing shell-init --shell bash)"`,
			wantCl:  true,
			wantAgy: true,
		},
		{
			name:    "unified fish line",
			line:    `herdr-accounts routing shell-init --shell fish | source`,
			wantCl:  true,
			wantAgy: true,
		},
		{
			name:    "legacy claude-only managed block line",
			line:    `[ -x "$HOME/.local/bin/herdr-accounts" ] && eval "$("$HOME/.local/bin/herdr-accounts" routing shell-init --harness claude --shell zsh)"`,
			wantCl:  true,
			wantAgy: false,
		},
		{
			name:    "legacy claude-only fish line",
			line:    `    "$HOME/.local/bin/herdr-accounts" routing shell-init --harness claude --shell fish | source`,
			wantCl:  true,
			wantAgy: false,
		},
		{
			name:    "antigravity-only alias line",
			line:    `eval "$(herdr-accounts routing shell-init -H agy --shell bash)"`,
			wantCl:  false,
			wantAgy: true,
		},
		{
			name:    "antigravity-only equals form",
			line:    `eval "$(herdr-accounts routing shell-init --harness=antigravity --shell zsh)"`,
			wantCl:  false,
			wantAgy: true,
		},
		{
			name:    "active run without harness defaults to claude",
			line:    `herdr-accounts run --active -- "$@"`,
			wantCl:  true,
			wantAgy: false,
		},
		{
			name:    "active run with antigravity harness",
			line:    `herdr-accounts run --harness antigravity --active -- "$@"`,
			wantCl:  false,
			wantAgy: true,
		},
		{
			name:    "commented out line ignored",
			line:    `# eval "$(herdr-accounts routing shell-init)"`,
			wantCl:  false,
			wantAgy: false,
		},
		{
			name:    "inline comment ignored",
			line:    `echo hi # herdr-accounts routing shell-init`,
			wantCl:  false,
			wantAgy: false,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := routing.ShellHookLineCoversHarness(tc.line, harness.IDClaude); got != tc.wantCl {
				t.Fatalf("claude coverage for %q = %v, want %v", tc.line, got, tc.wantCl)
			}
			if got := routing.ShellHookLineCoversHarness(tc.line, harness.IDAntigravity); got != tc.wantAgy {
				t.Fatalf("antigravity coverage for %q = %v, want %v", tc.line, got, tc.wantAgy)
			}
		})
	}
}

func TestLegacyManagedBlockDetectionUpgradeAndByteIdenticalUninstall(t *testing.T) {
	home := t.TempDir()
	if resolved, err := filepath.EvalSymlinks(home); err == nil {
		home = resolved
	}
	t.Setenv("HOME", home)
	t.Setenv("ZDOTDIR", "")
	t.Setenv("SHELL", "/bin/zsh")

	zshrc := filepath.Join(home, ".zshrc")
	original := "export EDITOR=vim\n"
	bakPath := zshrc + ".herdr-accounts.bak"
	if err := os.WriteFile(bakPath, []byte(original), 0o600); err != nil {
		t.Fatal(err)
	}
	legacyBlock := harness.ShellHookStartMarker + "\n" +
		`[ -x "$HOME/.local/bin/herdr-accounts" ] && eval "$("$HOME/.local/bin/herdr-accounts" routing shell-init --harness claude --shell zsh)"` + "\n" +
		harness.ShellHookEndMarker + "\n"
	if err := os.WriteFile(zshrc, []byte(original+"\n"+legacyBlock), 0o640); err != nil {
		t.Fatal(err)
	}

	agyCfg := routing.Config{
		HarnessID:        harness.IDAntigravity,
		BinaryName:       "agy",
		UserHome:         home,
		DefaultShimPath:  filepath.Join(home, ".gemini", "agy-profiles", "bin", "agy"),
		PointerPath:      filepath.Join(home, ".gemini", "agy-profiles", "selected"),
		OverlapPaths:     []string{filepath.Join(home, ".gemini", "antigravity-cli")},
		ShimMarkerPrefix: "# herdr-accounts-shim: harness=antigravity",
		ShimScript:       "#!/bin/sh\n# herdr-accounts-shim: harness=antigravity version=1\nexit 0\n",
	}
	clCfg := routing.Config{
		HarnessID:        harness.IDClaude,
		BinaryName:       "claude",
		UserHome:         home,
		DefaultShimPath:  filepath.Join(home, ".claude-profiles", "bin", "claude"),
		PointerPath:      filepath.Join(home, ".claude-profiles", "selected"),
		OverlapPaths:     []string{filepath.Join(home, ".claude")},
		ShimMarkerPrefix: "# herdr-accounts-shim: harness=claude",
		ShimScript:       "#!/bin/sh\n# herdr-accounts-shim: harness=claude version=1\nexit 0\n",
	}

	// Unified block must omit --harness.
	for _, sh := range []string{"bash", "zsh", "fish"} {
		blk := routing.ShellHookBlock(home, sh)
		if strings.Contains(blk, "--harness") {
			t.Fatalf("unified ShellHookBlock(%s) must omit --harness:\n%s", sh, blk)
		}
		if !strings.Contains(blk, "routing shell-init --shell "+sh) {
			t.Fatalf("unified ShellHookBlock(%s) missing shell flag:\n%s", sh, blk)
		}
	}

	// Antigravity sees legacy block as needing upgrade; Claude sees it as covering claude.
	stAgy, err := routing.ShellHookStatus(agyCfg, "zsh")
	if err != nil {
		t.Fatalf("ShellHookStatus(agy): %v", err)
	}
	if stAgy.State != harness.ShellHookInstalled || !stAgy.NeedsUpgrade {
		t.Fatalf("expected agy hook status installed+needsUpgrade, got %+v", stAgy)
	}

	stCl, err := routing.ShellHookStatus(clCfg, "zsh")
	if err != nil {
		t.Fatalf("ShellHookStatus(claude): %v", err)
	}
	if stCl.State != harness.ShellHookInstalled || stCl.NeedsUpgrade {
		t.Fatalf("expected claude hook status installed+!needsUpgrade, got %+v", stCl)
	}

	// InspectRouting for antigravity flags upgrade needed; claude sees shell-init healthy.
	rAgy := routing.InspectRouting(agyCfg, "", routing.PointerHint{})
	if rAgy.Mode != "explicit-only" || rAgy.ShellHookDetected || !rAgy.ShellHookNeedsUpgrade {
		t.Fatalf("expected agy explicit-only + shellHookNeedsUpgrade, got %+v", rAgy)
	}
	if rAgy.WarningCode == nil || *rAgy.WarningCode != routing.WarningShellHookUpgradeNeeded {
		t.Fatalf("expected warningCode=%q, got %+v", routing.WarningShellHookUpgradeNeeded, rAgy)
	}

	rCl := routing.InspectRouting(clCfg, "", routing.PointerHint{})
	if rCl.Mode != "shell-init" || !rCl.ShellHookDetected || rCl.ShellHookNeedsUpgrade || rCl.WarningCode != nil {
		t.Fatalf("expected claude shell-init healthy without upgrade warning, got %+v", rCl)
	}

	// Installing via antigravity upgrades in place, preserves .bak and permissions, and clears NeedsUpgrade.
	up, err := routing.InstallShellHook(agyCfg, "zsh")
	if err != nil {
		t.Fatalf("InstallShellHook(agy): %v", err)
	}
	if !up.Changed || up.State != harness.ShellHookInstalled || up.NeedsUpgrade {
		t.Fatalf("unexpected upgrade result: %+v", up)
	}
	gotRC, err := os.ReadFile(zshrc)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Count(string(gotRC), harness.ShellHookStartMarker) != 1 || strings.Contains(string(gotRC), "--harness claude") {
		t.Fatalf("rc file should have single upgraded unified block:\n%s", gotRC)
	}
	if bakBytes, err := os.ReadFile(bakPath); err != nil || string(bakBytes) != original {
		t.Fatalf("original .bak must be preserved untouched, err=%v got=%q", err, bakBytes)
	}
	if fi, err := os.Stat(zshrc); err != nil || fi.Mode().Perm() != 0o640 {
		t.Fatalf("mode must be preserved, err=%v mode=%v", err, fi.Mode())
	}

	// After upgrade, antigravity routing status detects the unified hook cleanly.
	rAgyAfter := routing.InspectRouting(agyCfg, "", routing.PointerHint{})
	if rAgyAfter.Mode != "shell-init" || !rAgyAfter.ShellHookDetected || rAgyAfter.ShellHookNeedsUpgrade || rAgyAfter.WarningCode != nil {
		t.Fatalf("expected agy shell-init healthy after upgrade, got %+v", rAgyAfter)
	}

	// Uninstall restores original file byte-identically.
	un, err := routing.UninstallShellHook(agyCfg, "zsh")
	if err != nil {
		t.Fatalf("UninstallShellHook: %v", err)
	}
	if !un.Changed || un.State != harness.ShellHookAbsent {
		t.Fatalf("unexpected uninstall result: %+v", un)
	}
	afterUninstall, err := os.ReadFile(zshrc)
	if err != nil {
		t.Fatal(err)
	}
	if string(afterUninstall) != original {
		t.Fatalf("uninstall must restore original bytes: want %q got %q", original, afterUninstall)
	}
}
