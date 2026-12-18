package e2e

import (
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

const hookStart = "# >>> herdr-accounts shell hook >>>"
const hookEnd = "# <<< herdr-accounts shell hook <<<"

func hookJSON(t *testing.T, env *Env, shellEnv string, args ...string) (Result, map[string]any) {
	t.Helper()
	r := env.RunWithEnv(map[string]string{"SHELL": shellEnv}, append([]string{"routing", "hook"}, append(args, "--json")...)...)
	if r.Code != 0 {
		t.Fatalf("expected exit 0\n%s", r)
	}
	return r, r.JSON(t)
}

func countOf(s, sub string) int { return strings.Count(s, sub) }

func TestShellHookZshInstallIsIdempotentAndUninstallRestoresBytes(t *testing.T) {
	env := NewEnv(t)
	zshrc := filepath.Join(env.Home, ".zshrc")
	original := "export FOO=1\nalias ll='ls -l'\n"
	env.WriteFile(zshrc, original)
	if err := os.Chmod(zshrc, 0o640); err != nil {
		t.Fatal(err)
	}

	_, st := hookJSON(t, env, "/bin/zsh", "status")
	if st["state"] != "absent" || st["shell"] != "zsh" || st["file"] != zshrc {
		t.Fatalf("status before install: %v", st)
	}
	block, _ := st["block"].(string)
	if !strings.HasPrefix(block, hookStart+"\n") || !strings.HasSuffix(block, hookEnd+"\n") || !strings.Contains(block, "routing shell-init --shell zsh") || strings.Contains(block, "--harness") {
		t.Fatalf("status must show the exact block before the click: %q", block)
	}
	if strings.Contains(block, "claude() {") {
		t.Fatalf("block must not carry the function body: %q", block)
	}

	_, in := hookJSON(t, env, "/bin/zsh", "install")
	if in["state"] != "installed" || in["changed"] != true {
		t.Fatalf("install result: %v", in)
	}
	got := env.ReadFile(zshrc)
	if !strings.HasPrefix(got, original) || !strings.Contains(got, block) {
		t.Fatalf("zshrc after install:\n%s", got)
	}
	if fi, _ := os.Stat(zshrc); fi.Mode().Perm() != 0o640 {
		t.Fatalf("mode not preserved: %v", fi.Mode())
	}
	bak := zshrc + ".herdr-accounts.bak"
	if env.ReadFile(bak) != original {
		t.Fatalf("backup must hold the original bytes")
	}

	// Second install: no duplicate block, no rewrite, backup untouched.
	_, again := hookJSON(t, env, "/bin/zsh", "install")
	if again["changed"] != false || countOf(env.ReadFile(zshrc), hookStart) != 1 {
		t.Fatalf("install must be idempotent: %v\n%s", again, env.ReadFile(zshrc))
	}

	// routing status sees the managed block as a Shell Hook.
	rs := env.RunWithEnv(map[string]string{"SHELL": "/bin/zsh"}, "routing", "status", "--json").JSON(t)
	if rs["shellHookDetected"] != true {
		t.Fatalf("routing status must detect the managed block: %v", rs)
	}

	_, un := hookJSON(t, env, "/bin/zsh", "uninstall")
	if un["state"] != "absent" || un["changed"] != true {
		t.Fatalf("uninstall result: %v", un)
	}
	if after := env.ReadFile(zshrc); after != original {
		t.Fatalf("uninstall must restore the original bytes\nwant %q\ngot  %q", original, after)
	}
	if fi, _ := os.Stat(zshrc); fi.Mode().Perm() != 0o640 {
		t.Fatalf("mode not preserved on uninstall: %v", fi.Mode())
	}
	_, un2 := hookJSON(t, env, "/bin/zsh", "uninstall")
	if un2["changed"] != false {
		t.Fatalf("second uninstall must change nothing: %v", un2)
	}
}

func TestShellHookRoundTripKeepsFilesWithoutTrailingNewlineOrBlankTail(t *testing.T) {
	for _, original := range []string{"", "export A=1", "export A=1\n\n", "x\n"} {
		env := NewEnv(t)
		zshrc := filepath.Join(env.Home, ".zshrc")
		env.WriteFile(zshrc, original)
		hookJSON(t, env, "/bin/zsh", "install")
		hookJSON(t, env, "/bin/zsh", "uninstall")
		if got := env.ReadFile(zshrc); got != original {
			t.Fatalf("round trip of %q gave %q", original, got)
		}
	}
}

func TestShellHookUninstallKeepsLinesAddedAroundTheBlock(t *testing.T) {
	env := NewEnv(t)
	zshrc := filepath.Join(env.Home, ".zshrc")
	env.WriteFile(zshrc, "a\n")
	hookJSON(t, env, "/bin/zsh", "install")
	if err := os.WriteFile(zshrc, []byte(env.ReadFile(zshrc)+"b\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	hookJSON(t, env, "/bin/zsh", "uninstall")
	if got := env.ReadFile(zshrc); got != "a\nb\n" {
		t.Fatalf("uninstall must remove only the block, got %q", got)
	}
}

func TestShellHookReplacesAStaleBlockInPlace(t *testing.T) {
	env := NewEnv(t)
	zshrc := filepath.Join(env.Home, ".zshrc")
	env.WriteFile(zshrc, "a\n"+hookStart+"\nold line\n"+hookEnd+"\nb\n")
	_, in := hookJSON(t, env, "/bin/zsh", "install")
	got := env.ReadFile(zshrc)
	if in["changed"] != true || strings.Contains(got, "old line") || countOf(got, hookStart) != 1 {
		t.Fatalf("stale block must be replaced in place: %v\n%s", in, got)
	}
	if !strings.HasPrefix(got, "a\n"+hookStart) || !strings.HasSuffix(got, hookEnd+"\nb\n") {
		t.Fatalf("block must stay where it was:\n%s", got)
	}
}

func TestShellHookRefusesAnUnterminatedBlock(t *testing.T) {
	env := NewEnv(t)
	zshrc := filepath.Join(env.Home, ".zshrc")
	content := "a\n" + hookStart + "\nstuff\n"
	env.WriteFile(zshrc, content)
	r := env.RunWithEnv(map[string]string{"SHELL": "/bin/zsh"}, "routing", "hook", "install", "--json")
	if r.Code == 0 || !strings.Contains(r.Stdout, "hook_block_malformed") {
		t.Fatalf("unterminated block must be refused\n%s", r)
	}
	if env.ReadFile(zshrc) != content {
		t.Fatalf("refusal must not write")
	}
}

func TestShellHookReportsManualHookAndWritesNothing(t *testing.T) {
	env := NewEnv(t)
	zshrc := filepath.Join(env.Home, ".zshrc")
	content := "eval \"$(herdr-accounts routing shell-init --shell zsh)\"\n"
	env.WriteFile(zshrc, content)
	_, in := hookJSON(t, env, "/bin/zsh", "install")
	if in["state"] != "manual" || in["changed"] != false || in["manualFile"] != zshrc {
		t.Fatalf("manual hook must be reported: %v", in)
	}
	if env.ReadFile(zshrc) != content {
		t.Fatalf("manual hook: nothing may be written")
	}
	if _, err := os.Stat(zshrc + ".herdr-accounts.bak"); !os.IsNotExist(err) {
		t.Fatalf("manual hook: no backup expected")
	}
	_, un := hookJSON(t, env, "/bin/zsh", "uninstall")
	if un["state"] != "manual" || un["changed"] != false || env.ReadFile(zshrc) != content {
		t.Fatalf("uninstall must leave a hand-added hook alone: %v", un)
	}
}

func TestShellHookZdotdirAndSymlinkedRcWriteThroughTheLink(t *testing.T) {
	env := NewEnv(t)
	zdot := filepath.Join(env.Root, "zdot")
	dotfiles := filepath.Join(env.Root, "dotfiles")
	target := filepath.Join(dotfiles, "zshrc")
	env.WriteFile(target, "x\n")
	if err := os.MkdirAll(zdot, 0o755); err != nil {
		t.Fatal(err)
	}
	link := filepath.Join(zdot, ".zshrc")
	if err := os.Symlink(target, link); err != nil {
		t.Fatal(err)
	}
	r := env.RunWithEnv(map[string]string{"SHELL": "/bin/zsh", "ZDOTDIR": zdot}, "routing", "hook", "install", "--json")
	if r.Code != 0 || r.JSON(t)["file"] != link {
		t.Fatalf("install under ZDOTDIR\n%s", r)
	}
	if fi, err := os.Lstat(link); err != nil || fi.Mode()&os.ModeSymlink == 0 {
		t.Fatalf("the rc symlink must be kept: %v %v", fi, err)
	}
	if !strings.Contains(env.ReadFile(target), hookStart) {
		t.Fatalf("the block must be written through to the link target")
	}
	if env.ReadFile(target+".herdr-accounts.bak") != "x\n" {
		t.Fatalf("backup belongs next to the real file")
	}
	env.RunWithEnv(map[string]string{"SHELL": "/bin/zsh", "ZDOTDIR": zdot}, "routing", "hook", "uninstall", "--json")
	if env.ReadFile(target) != "x\n" {
		t.Fatalf("uninstall through the link must restore the target")
	}
}

func TestShellHookBashUsesOnlyBashrcAndHintsAboutLoginShells(t *testing.T) {
	env := NewEnv(t)
	profile := filepath.Join(env.Home, ".bash_profile")
	env.WriteFile(profile, "export P=1\n")
	_, in := hookJSON(t, env, "/bin/bash", "install")
	bashrc := filepath.Join(env.Home, ".bashrc")
	if in["file"] != bashrc || !strings.Contains(env.ReadFile(bashrc), hookStart) {
		t.Fatalf("bash hook belongs in ~/.bashrc: %v", in)
	}
	if env.ReadFile(profile) != "export P=1\n" {
		t.Fatalf("~/.bash_profile must not be touched")
	}
	hint, _ := in["hint"].(string)
	if !strings.Contains(hint, ".bash_profile") || !strings.Contains(hint, ".bashrc") {
		t.Fatalf("expected a login-shell hint, got %q", hint)
	}

	env.WriteFile(profile, "[ -r ~/.bashrc ] && . ~/.bashrc\n")
	_, st := hookJSON(t, env, "/bin/bash", "status")
	if h, _ := st["hint"].(string); h != "" {
		t.Fatalf("no hint expected when the profile sources .bashrc: %q", h)
	}
	hookJSON(t, env, "/bin/bash", "uninstall")
	if got := env.ReadFile(bashrc); got != "" {
		t.Fatalf("bashrc created by install must be empty after uninstall, got %q", got)
	}
}

func TestShellHookFishOwnsItsConfDFile(t *testing.T) {
	env := NewEnv(t)
	cfg := filepath.Join(env.Home, ".config", "fish", "config.fish")
	env.WriteFile(cfg, "set -x A 1\n")
	_, in := hookJSON(t, env, "/usr/bin/fish", "install", "--shell", "fish")
	file := filepath.Join(env.Home, ".config", "fish", "conf.d", "herdr-accounts.fish")
	if in["file"] != file || in["shell"] != "fish" {
		t.Fatalf("fish hook file: %v", in)
	}
	body := env.ReadFile(file)
	if !strings.HasPrefix(body, hookStart+"\n") || !strings.Contains(body, "routing shell-init --shell fish | source") ||
		strings.Contains(body, "--harness") || !strings.Contains(body, "if test -x") || !strings.HasSuffix(body, hookEnd+"\n") {
		t.Fatalf("fish block format:\n%s", body)
	}
	if env.ReadFile(cfg) != "set -x A 1\n" {
		t.Fatalf("config.fish must not be touched")
	}
	rs := env.RunWithEnv(map[string]string{"SHELL": "/usr/bin/fish"}, "routing", "status", "--json").JSON(t)
	if rs["shellHookDetected"] != true {
		t.Fatalf("routing status must detect the conf.d hook: %v", rs)
	}
	_, un := hookJSON(t, env, "/usr/bin/fish", "uninstall")
	if un["changed"] != true {
		t.Fatalf("fish uninstall: %v", un)
	}
	if _, err := os.Stat(file); !os.IsNotExist(err) {
		t.Fatalf("fish uninstall must delete its file")
	}
}

func TestShellHookBlockUsesHomeRelativePathForLocalBin(t *testing.T) {
	env := NewEnv(t)
	localBin := filepath.Join(env.Home, ".local", "bin")
	if err := os.MkdirAll(localBin, 0o755); err != nil {
		t.Fatal(err)
	}
	exe := filepath.Join(localBin, "herdr-accounts")
	data, err := os.ReadFile(Binary(t))
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(exe, data, 0o755); err != nil {
		t.Fatal(err)
	}
	cmd := exec.Command(exe, "routing", "hook", "status", "--shell", "zsh", "--json")
	cmd.Env = []string{"HOME=" + env.Home, "PATH=/usr/bin:/bin", "SHELL=/bin/zsh"}
	out, err := cmd.Output()
	if err != nil {
		t.Fatalf("hook status: %v\n%s", err, out)
	}
	want := `[ -x "$HOME/.local/bin/herdr-accounts" ] && eval "$("$HOME/.local/bin/herdr-accounts" routing shell-init --shell zsh)"`
	var parsed map[string]any
	if err := json.Unmarshal(out, &parsed); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(parsed["block"].(string), want) {
		t.Fatalf("block for ~/.local/bin must use $HOME:\n%s", out)
	}

	// Elsewhere, the block names the executable that wrote it.
	_, st := hookJSON(t, env, "/bin/zsh", "status")
	if !strings.Contains(st["block"].(string), Binary(t)) {
		t.Fatalf("block must name the running executable: %v", st["block"])
	}
}

func TestShellHookInstalledBlockRoutesClaudeInARealShell(t *testing.T) {
	zsh, err := exec.LookPath("zsh")
	if err != nil {
		zsh = ""
	}
	bash, _ := exec.LookPath("bash")
	for _, sh := range []struct{ name, bin, rc string }{{"bash", bash, ".bashrc"}, {"zsh", zsh, ".zshrc"}} {
		if sh.bin == "" {
			t.Logf("%s not installed; skipping live shell check", sh.name)
			continue
		}
		env := NewEnv(t)
		env.InstallStandInClaude("echo real")
		hookJSON(t, env, sh.bin, "install", "--shell", sh.name)
		rc := filepath.Join(env.Home, sh.rc)
		script := ". " + rc + "; type claude"
		out, _, code := runShellCmd(t, sh.bin, map[string]string{"HOME": env.Home, "PATH": env.BinDir + ":/usr/bin:/bin"}, env.Home, script)
		if code != 0 || !strings.Contains(out, "function") {
			t.Fatalf("%s: claude must be the Shell Hook function after sourcing %s, got %q", sh.name, rc, out)
		}
	}
}

func TestRoutingStatusReportsWhetherANewShellLoadsTheHook(t *testing.T) {
	env := NewEnv(t)
	env.InstallStandInClaude("echo real")
	bash, err := exec.LookPath("bash")
	if err != nil {
		t.Skip("bash not installed")
	}
	env.WriteFile(filepath.Join(env.Home, ".bash_profile"), "[ -r ~/.bashrc ] && . ~/.bashrc\n")
	before := env.RunWithEnv(map[string]string{"SHELL": bash}, "routing", "status", "--json").JSON(t)
	if before["shellHookActive"] != false {
		t.Fatalf("no hook yet: %v", before)
	}
	hookJSON(t, env, bash, "install")
	after := env.RunWithEnv(map[string]string{"SHELL": bash}, "routing", "status", "--json").JSON(t)
	if after["shellHookActive"] != true || after["shellProbed"] != true || after["claudeCommandType"] != "function" {
		t.Fatalf("a new bash must load the hook function: %v", after)
	}

	// An alias defined after the block wins in a new shell: detected in the file, not active.
	bashrc := filepath.Join(env.Home, ".bashrc")
	if err := os.WriteFile(bashrc, []byte(env.ReadFile(bashrc)+"alias claude='echo shadow'\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	shadowed := env.RunWithEnv(map[string]string{"SHELL": bash}, "routing", "status", "--json").JSON(t)
	if shadowed["shellHookDetected"] != true || shadowed["shellHookActive"] != false {
		t.Fatalf("an alias after the hook must show as not active: %v", shadowed)
	}
}

// Herdr starts agents in an interactive login shell (`$SHELL -lic`), so the
// probe reads exactly what that shell reads: no extra ~/.bashrc sourcing.
func TestRoutingStatusReportsAHookInBashrcThatNoLoginProfileLoads(t *testing.T) {
	bash, err := exec.LookPath("bash")
	if err != nil {
		t.Skip("bash not installed")
	}
	env := NewEnv(t)
	env.InstallStandInClaude("echo real")
	env.WriteFile(filepath.Join(env.Home, ".profile"), "export LANG=C\n")
	hookJSON(t, env, bash, "install")
	st := env.RunWithEnv(map[string]string{"SHELL": bash}, "routing", "status", "--json").JSON(t)
	if st["shellHookDetected"] != true || st["shellProbed"] != true || st["shellHookActive"] != false {
		t.Fatalf("a hook in ~/.bashrc that no login profile loads must not be active: %v", st)
	}
}

// .bashrc files that return early for non-interactive shells must not hide a
// working Shell Hook that the login profile loads.
func TestRoutingStatusSeesTheHookBehindAnInteractiveOnlyBashrcGuard(t *testing.T) {
	bash, err := exec.LookPath("bash")
	if err != nil {
		t.Skip("bash not installed")
	}
	for name, guard := range map[string]string{
		"PS1":  "[ -z \"$PS1\" ] && return\n",
		"case": "case $- in\n    *i*) ;;\n      *) return;;\nesac\n",
	} {
		t.Run(name, func(t *testing.T) {
			env := NewEnv(t)
			env.InstallStandInClaude("echo real")
			env.WriteFile(filepath.Join(env.Home, ".bash_profile"), "[ -r ~/.bashrc ] && . ~/.bashrc\n")
			env.WriteFile(filepath.Join(env.Home, ".bashrc"), guard)
			hookJSON(t, env, bash, "install")
			st := env.RunWithEnv(map[string]string{"SHELL": bash}, "routing", "status", "--json").JSON(t)
			if st["shellHookActive"] != true || st["shellProbed"] != true {
				t.Fatalf("hook behind a %s guard must be active: %v", name, st)
			}
		})
	}
}

func TestRoutingStatusProbesThroughNoisyRcFilesAndFancyPrompts(t *testing.T) {
	bash, err := exec.LookPath("bash")
	if err != nil {
		t.Skip("bash not installed")
	}
	env := NewEnv(t)
	env.InstallStandInClaude("echo real")
	env.WriteFile(filepath.Join(env.Home, ".bash_profile"), "echo 'Welcome! __HERDR_TYPE__=file'\nprintf 'no newline at end'\necho warning >&2\n[ -r ~/.bashrc ] && . ~/.bashrc\n")
	env.WriteFile(filepath.Join(env.Home, ".bashrc"), "[ -z \"$PS1\" ] && return\nPS1='\\[\\e[32m\\]$(date +%s) \\w\\$ \\[\\e[0m\\]'\nPROMPT_COMMAND='echo prompt-cmd'\necho banner from bashrc\n")
	hookJSON(t, env, bash, "install")
	st := env.RunWithEnv(map[string]string{"SHELL": bash}, "routing", "status", "--json").JSON(t)
	if st["shellHookActive"] != true || st["shellProbed"] != true || st["claudeCommandType"] != "function" {
		t.Fatalf("rc file output and prompts must not break probing: %v", st)
	}
}

func TestRoutingStatusFallsBackWhenTheLoginShellHangs(t *testing.T) {
	bash, err := exec.LookPath("bash")
	if err != nil {
		t.Skip("bash not installed")
	}
	env := NewEnv(t)
	env.InstallStandInClaude("echo real")
	// A hanging rc file that also leaves a background child holding stdout.
	env.WriteFile(filepath.Join(env.Home, ".bash_profile"), "sleep 30 &\nread -r _line\nsleep 30\n")
	start := time.Now()
	st := env.RunWithEnv(map[string]string{"SHELL": bash}, "routing", "status", "--json").JSON(t)
	if elapsed := time.Since(start); elapsed > 8*time.Second {
		t.Fatalf("probe must time out, took %v", elapsed)
	}
	if st["shellProbed"] != false || st["shellHookActive"] != false {
		t.Fatalf("a hung probe must fall back to the process PATH: %v", st)
	}
}
