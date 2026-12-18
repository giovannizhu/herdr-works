package e2e

import (
	"bytes"
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func runShellCmd(t *testing.T, shellBin string, envMap map[string]string, workDir, script string) (string, string, int) {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()

	var args []string
	switch filepath.Base(shellBin) {
	case "bash":
		args = []string{"--noprofile", "--norc", "-c", script}
	case "zsh":
		args = []string{"--no-globalrcs", "--no-rcs", "-c", script}
	default:
		args = []string{"-c", script}
	}

	cmd := exec.CommandContext(ctx, shellBin, args...)
	cmd.Dir = workDir
	envSlice := make([]string, 0, len(envMap))
	for k, v := range envMap {
		envSlice = append(envSlice, k+"="+v)
	}
	cmd.Env = envSlice
	var stdout, stderr bytes.Buffer
	cmd.Stdout, cmd.Stderr = &stdout, &stderr
	err := cmd.Run()
	if ctx.Err() != nil {
		t.Fatalf("%s timed out\nstdout:\n%s\nstderr:\n%s", shellBin, stdout.String(), stderr.String())
	}
	code := 0
	if exitErr, ok := err.(*exec.ExitError); ok {
		code = exitErr.ExitCode()
	} else if err != nil {
		t.Fatalf("exec %s: %v", shellBin, err)
	}
	return stdout.String(), stderr.String(), code
}

func TestRoutingShellInitSnippetsAndShellExecution(t *testing.T) {
	env := NewEnv(t)
	env.InstallStandInClaude(`
printf 'BIN=real\n'
printf 'ARGC=%d\n' "$#"
i=1
for a in "$@"; do
  printf 'ARG%d=%s\n' "$i" "$a"
  i=$((i + 1))
done
printf 'CLAUDE_CONFIG_DIR=%s\n' "${CLAUDE_CONFIG_DIR-<unset>}"
printf 'HERDR_ACCOUNTS_INJECTED_CONFIG_DIR=%s\n' "${HERDR_ACCOUNTS_INJECTED_CONFIG_DIR-<unset>}"
printf 'ANTHROPIC_API_KEY=%s\n' "${ANTHROPIC_API_KEY-<unset>}"
`)
	env.MustRun("create", "acc2", "--json")

	// Symlink built herdr-accounts binary into env.BinDir so shells can resolve it on PATH.
	haLink := filepath.Join(env.BinDir, "herdr-accounts")
	if err := os.Symlink(Binary(t), haLink); err != nil {
		t.Fatal(err)
	}

	// 1. Auto-detect $SHELL, explicit --shell flag, positional shell arg, and invalid shell rejection.
	for _, tc := range []struct {
		name     string
		shellEnv string
		args     []string
		wantSub  []string
	}{
		{
			name:     "autodetect bash",
			shellEnv: "/bin/bash",
			args:     []string{"routing", "shell-init"},
			wantSub:  []string{"claude()", "command claude", "herdr-accounts run --harness claude --active --"},
		},
		{
			name:     "explicit zsh flag",
			shellEnv: "/bin/bash",
			args:     []string{"routing", "shell-init", "--shell", "zsh"},
			wantSub:  []string{"claude()", "command claude", "herdr-accounts run --harness claude --active --"},
		},
		{
			name:     "positional fish arg",
			shellEnv: "/bin/bash",
			args:     []string{"routing", "shell-init", "fish"},
			wantSub:  []string{"function claude", "command claude $argv", "herdr-accounts run --harness claude --active -- $argv"},
		},
	} {
		r := env.RunWithEnv(map[string]string{"SHELL": tc.shellEnv}, tc.args...)
		if r.Code != 0 {
			t.Fatalf("%s: expected exit 0, got:\n%s", tc.name, r)
		}
		for _, sub := range tc.wantSub {
			if !strings.Contains(r.Stdout, sub) {
				t.Fatalf("%s: snippet missing %q:\n%s", tc.name, sub, r.Stdout)
			}
		}
		// ADR 0003 thin-delegator invariant: never hardcode CLAUDE_CONFIG_DIR assignment or auth stripping in rc snippet.
		if strings.Contains(r.Stdout, "CLAUDE_CONFIG_DIR=") || strings.Contains(r.Stdout, "ANTHROPIC_API_KEY") {
			t.Fatalf("%s: shell-init must not hardcode CLAUDE_CONFIG_DIR assignment or auth stripping:\n%s", tc.name, r.Stdout)
		}
	}

	rBad := env.Run("routing", "shell-init", "--shell", "csh", "--json")
	if rBad.Code != 2 {
		t.Fatalf("expected exit 2 for unsupported shell, got:\n%s", rBad)
	}
	errObj := rBad.JSON(t)["error"].(map[string]any)
	if errObj["code"] != "unsupported_shell" {
		t.Fatalf("expected unsupported_shell, got %v", errObj)
	}

	// Syntax-check fish snippet if fish is installed in this environment.
	if fishBin, err := exec.LookPath("fish"); err == nil {
		rf := env.MustRun("routing", "shell-init", "--shell", "fish")
		cmd := exec.Command(fishBin, "--no-execute")
		cmd.Stdin = strings.NewReader(rf.Stdout)
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("fish --no-execute failed: %v\n%s\nsnippet:\n%s", err, out, rf.Stdout)
		}
	}

	// 2. Execute real bash (and zsh when installed) end-to-end.
	shells := []struct {
		name string
		bin  string
	}{
		{name: "bash", bin: "/bin/bash"},
	}
	if zshBin, err := exec.LookPath("zsh"); err == nil {
		shells = append(shells, struct {
			name string
			bin  string
		}{name: "zsh", bin: zshBin})
	}

	expectedHome := filepath.Join(env.ProfilesRoot, "acc2", "home")
	for _, sh := range shells {
		t.Run(sh.name, func(t *testing.T) {
			// A) Fast path when Active Pointer is absent: herdr-accounts must NOT be invoked at all.
			canaryDir := filepath.Join(env.Root, "canary-"+sh.name)
			canaryLog := filepath.Join(canaryDir, "called.log")
			env.WriteFile(filepath.Join(canaryDir, "herdr-accounts"),
				"#!/bin/sh\necho CALLED >> "+canaryLog+"\nexec "+Binary(t)+" \"$@\"\n")
			if err := os.Chmod(filepath.Join(canaryDir, "herdr-accounts"), 0o755); err != nil {
				t.Fatal(err)
			}

			env.MustRun("use", "default", "--json")
			baseEnv := map[string]string{
				"HOME":  env.Home,
				"PATH":  canaryDir + ":" + env.BinDir + ":/usr/bin:/bin",
				"SHELL": sh.bin,
				"LANG":  "C",
			}

			// Eval snippet using real binary, then run claude with canary ahead on PATH.
			fastScript := `
eval "$("` + Binary(t) + `" routing shell-init --shell ` + sh.name + `)"
claude --hello "two words"
`
			out, stderr, code := runShellCmd(t, sh.bin, baseEnv, env.Home, fastScript)
			if code != 0 {
				t.Fatalf("fast path exited %d\nstdout:\n%s\nstderr:\n%s", code, out, stderr)
			}
			got := parseDump(out)
			if got["BIN"] != "real" || got["ARGC"] != "2" || got["ARG1"] != "--hello" || got["ARG2"] != "two words" {
				t.Fatalf("fast path args/bin mismatch: %v", got)
			}
			if got["CLAUDE_CONFIG_DIR"] != "<unset>" {
				t.Fatalf("fast path should not set CLAUDE_CONFIG_DIR, got %v", got)
			}
			if _, err := os.Stat(canaryLog); !os.IsNotExist(err) {
				t.Fatalf("fast path should NOT invoke herdr-accounts when Active Pointer is absent")
			}

			// B) Active Pointer set to acc2: delegates to herdr-accounts run --active, strips auth env, preserves args.
			env.MustRun("use", "acc2", "--json")
			activeEnv := map[string]string{
				"HOME":              env.Home,
				"PATH":              env.BinDir + ":/usr/bin:/bin",
				"SHELL":             sh.bin,
				"LANG":              "C",
				"ANTHROPIC_API_KEY": "sk-must-strip",
			}
			activeScript := `
eval "$(herdr-accounts routing shell-init --shell ` + sh.name + `)"
claude -p "hello world" --flag
`
			out, stderr, code = runShellCmd(t, sh.bin, activeEnv, env.Home, activeScript)
			if code != 0 {
				t.Fatalf("active routing exited %d\nstdout:\n%s\nstderr:\n%s", code, out, stderr)
			}
			got = parseDump(out)
			if got["CLAUDE_CONFIG_DIR"] != expectedHome || got["HERDR_ACCOUNTS_INJECTED_CONFIG_DIR"] != expectedHome {
				t.Fatalf("expected acc2 config dir %q, got %v", expectedHome, got)
			}
			if got["ANTHROPIC_API_KEY"] != "<unset>" {
				t.Fatalf("expected ANTHROPIC_API_KEY stripped, got %v", got)
			}
			if got["ARGC"] != "3" || got["ARG1"] != "-p" || got["ARG2"] != "hello world" || got["ARG3"] != "--flag" {
				t.Fatalf("expected verbatim args, got %v", got)
			}

			// C) Manual CLAUDE_CONFIG_DIR override bypasses routing directly to command claude.
			manualScript := `
eval "$(herdr-accounts routing shell-init --shell ` + sh.name + `)"
CLAUDE_CONFIG_DIR=/tmp/manual-dir claude --check
`
			out, stderr, code = runShellCmd(t, sh.bin, activeEnv, env.Home, manualScript)
			if code != 0 {
				t.Fatalf("manual override exited %d\nstdout:\n%s\nstderr:\n%s", code, out, stderr)
			}
			got = parseDump(out)
			if got["CLAUDE_CONFIG_DIR"] != "/tmp/manual-dir" {
				t.Fatalf("manual CLAUDE_CONFIG_DIR override was not honored: %v", got)
			}
			if got["ANTHROPIC_API_KEY"] != "sk-must-strip" {
				t.Fatalf("manual override should invoke command claude directly without stripping env: %v", got)
			}

			// D) Inherited CLAUDE_CONFIG_DIR == HERDR_ACCOUNTS_INJECTED_CONFIG_DIR follows Active Pointer back to default.
			env.MustRun("use", "default", "--json")
			inheritedEnv := map[string]string{
				"HOME":                               env.Home,
				"PATH":                               env.BinDir + ":/usr/bin:/bin",
				"SHELL":                              sh.bin,
				"LANG":                               "C",
				"CLAUDE_CONFIG_DIR":                  expectedHome,
				"HERDR_ACCOUNTS_INJECTED_CONFIG_DIR": expectedHome,
			}
			out, stderr, code = runShellCmd(t, sh.bin, inheritedEnv, env.Home, activeScript)
			if code != 0 {
				t.Fatalf("inherited default switch exited %d\nstdout:\n%s\nstderr:\n%s", code, out, stderr)
			}
			got = parseDump(out)
			if got["CLAUDE_CONFIG_DIR"] != "<unset>" || got["HERDR_ACCOUNTS_INJECTED_CONFIG_DIR"] != "<unset>" {
				t.Fatalf("expected inherited injected vars unset on default, got %v", got)
			}

			// E) Immune to late mise-style PATH prepend: shell function still routes active profile.
			miseDir := filepath.Join(env.Root, "mise-"+sh.name)
			env.WriteFile(filepath.Join(miseDir, "claude"), `#!/bin/sh
printf 'BIN=mise\n'
printf 'CLAUDE_CONFIG_DIR=%s\n' "${CLAUDE_CONFIG_DIR-<unset>}"
`)
			if err := os.Chmod(filepath.Join(miseDir, "claude"), 0o755); err != nil {
				t.Fatal(err)
			}
			env.MustRun("use", "acc2", "--json")
			miseScript := `
eval "$(herdr-accounts routing shell-init --shell ` + sh.name + `)"
export PATH="` + miseDir + `:$PATH"
claude --from-mise-path
`
			out, stderr, code = runShellCmd(t, sh.bin, activeEnv, env.Home, miseScript)
			if code != 0 {
				t.Fatalf("mise PATH prepend exited %d\nstdout:\n%s\nstderr:\n%s", code, out, stderr)
			}
			got = parseDump(out)
			if got["BIN"] != "mise" || got["CLAUDE_CONFIG_DIR"] != expectedHome {
				t.Fatalf("shell hook must still route to acc2 even after mise prepends PATH, got %v", got)
			}

			// F) Unresolvable non-empty Active Pointer: the unchanged phase 1 snippet
			//    surfaces the refusal (exit 6) and never starts any claude.
			env.WriteFile(filepath.Join(env.ProfilesRoot, "selected"), "ghost\n")
			out, stderr, code = runShellCmd(t, sh.bin, activeEnv, env.Home, activeScript)
			if code != exitPointerUnresolved || strings.Contains(out, "BIN=") || !strings.Contains(stderr, "pointer_unresolved") {
				t.Fatalf("broken pointer should refuse with exit %d, got %d\nstdout:\n%s\nstderr:\n%s", exitPointerUnresolved, code, out, stderr)
			}
			env.MustRun("use", "default", "--json")
		})
	}
}

func runExecDirect(t *testing.T, binPath string, envMap map[string]string, args ...string) (string, string, int) {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, binPath, args...)
	envSlice := make([]string, 0, len(envMap))
	for k, v := range envMap {
		envSlice = append(envSlice, k+"="+v)
	}
	cmd.Env = envSlice
	var stdout, stderr bytes.Buffer
	cmd.Stdout, cmd.Stderr = &stdout, &stderr
	err := cmd.Run()
	if ctx.Err() != nil {
		t.Fatalf("%s timed out (possible infinite recursion!)\nstdout:\n%s\nstderr:\n%s", binPath, stdout.String(), stderr.String())
	}
	code := 0
	if exitErr, ok := err.(*exec.ExitError); ok {
		code = exitErr.ExitCode()
	} else if err != nil {
		t.Fatalf("exec %s: %v", binPath, err)
	}
	return stdout.String(), stderr.String(), code
}

func TestRoutingShimInstallUninstallExecutionAndSafety(t *testing.T) {
	env := NewEnv(t)
	env.InstallStandInClaude(`
printf 'BIN=real\n'
printf 'ARGC=%d\n' "$#"
i=1
for a in "$@"; do
  printf 'ARG%d=%s\n' "$i" "$a"
  i=$((i + 1))
done
printf 'CLAUDE_CONFIG_DIR=%s\n' "${CLAUDE_CONFIG_DIR-<unset>}"
printf 'HERDR_ACCOUNTS_INJECTED_CONFIG_DIR=%s\n' "${HERDR_ACCOUNTS_INJECTED_CONFIG_DIR-<unset>}"
printf 'ANTHROPIC_API_KEY=%s\n' "${ANTHROPIC_API_KEY-<unset>}"
`)
	if err := os.Symlink(Binary(t), filepath.Join(env.BinDir, "herdr-accounts")); err != nil {
		t.Fatal(err)
	}
	env.MustRun("create", "acc2", "--json")

	shimDir := filepath.Join(env.ProfilesRoot, "bin")
	shimPath := filepath.Join(shimDir, "claude")
	expectedHome := filepath.Join(env.ProfilesRoot, "acc2", "home")

	// 1. Before install: shim status reports not installed.
	rPre := env.MustRun("routing", "shim", "status", "--json")
	pre := rPre.JSON(t)
	if pre["installed"] != false || pre["managed"] != false || pre["precedesInPath"] != false {
		t.Fatalf("unexpected pre-install shim status: %v", pre)
	}

	// 2. Install shim (idempotent when run twice).
	rInst := env.MustRun("routing", "shim", "install", "--json")
	inst := rInst.JSON(t)
	if inst["installed"] != true || inst["managed"] != true || inst["shimPath"] != shimPath {
		t.Fatalf("unexpected install result: %v", inst)
	}
	if inst["precedesInPath"] != false {
		t.Fatalf("expected precedesInPath=false when shimDir not on PATH, got %v", inst)
	}
	info, err := os.Stat(shimPath)
	if err != nil || info.Mode()&0o111 == 0 {
		t.Fatalf("shim should be executable, err=%v mode=%v", err, info)
	}
	// Re-installing over our own managed shim must succeed cleanly.
	env.MustRun("routing", "shim", "install", "--json")

	// 3. Symlinked PATH dir parity (/var -> /private/var simulation): shim precedes real claude.
	symParent := filepath.Join(env.Root, "var-link")
	if err := os.Symlink(env.ProfilesRoot, symParent); err != nil {
		t.Fatal(err)
	}
	symShimDir := filepath.Join(symParent, "bin")
	rOnPath := env.RunWithEnv(map[string]string{
		"PATH": symShimDir + ":" + env.BinDir + ":/usr/bin:/bin",
	}, "routing", "shim", "status", "--json")
	if rOnPath.Code != 0 {
		t.Fatalf("expected exit 0, got:\n%s", rOnPath)
	}
	onPath := rOnPath.JSON(t)
	if onPath["installed"] != true || onPath["precedesInPath"] != true {
		t.Fatalf("expected precedesInPath=true through symlinked PATH dir, got %v", onPath)
	}

	// 4. Execute shim directly through symlinked PATH dir:
	//    A) Active profile acc2 -> routes via herdr-accounts run --active, strips auth env, preserves args.
	env.MustRun("use", "acc2", "--json")
	out, stderr, code := runExecDirect(t, filepath.Join(symShimDir, "claude"), map[string]string{
		"HOME":              env.Home,
		"PATH":              symShimDir + ":" + env.BinDir + ":/usr/bin:/bin",
		"ANTHROPIC_API_KEY": "sk-shim-strip",
	}, "--msg", "hello shim")
	if code != 0 {
		t.Fatalf("shim active run failed (%d)\nstdout:\n%s\nstderr:\n%s", code, out, stderr)
	}
	got := parseDump(out)
	if got["BIN"] != "real" || got["CLAUDE_CONFIG_DIR"] != expectedHome || got["HERDR_ACCOUNTS_INJECTED_CONFIG_DIR"] != expectedHome {
		t.Fatalf("shim did not route to acc2: %v", got)
	}
	if got["ANTHROPIC_API_KEY"] != "<unset>" {
		t.Fatalf("shim should strip ANTHROPIC_API_KEY via run --active, got %v", got)
	}
	if got["ARGC"] != "2" || got["ARG1"] != "--msg" || got["ARG2"] != "hello shim" {
		t.Fatalf("shim did not preserve args verbatim: %v", got)
	}

	//    B) Manual CLAUDE_CONFIG_DIR override bypasses directly to real claude.
	out, stderr, code = runExecDirect(t, filepath.Join(symShimDir, "claude"), map[string]string{
		"HOME":              env.Home,
		"PATH":              symShimDir + ":" + env.BinDir + ":/usr/bin:/bin",
		"CLAUDE_CONFIG_DIR": "/tmp/shim-manual",
		"ANTHROPIC_API_KEY": "sk-keep-manual",
	}, "--manual")
	if code != 0 {
		t.Fatalf("shim manual override failed (%d)\nstdout:\n%s\nstderr:\n%s", code, out, stderr)
	}
	got = parseDump(out)
	if got["CLAUDE_CONFIG_DIR"] != "/tmp/shim-manual" || got["ANTHROPIC_API_KEY"] != "sk-keep-manual" {
		t.Fatalf("shim manual override mismatch: %v", got)
	}

	//    C) Default Account fast path (no pointer): runs real claude directly without invoking herdr-accounts.
	env.MustRun("use", "default", "--json")
	canaryDir := filepath.Join(env.Root, "shim-canary")
	canaryLog := filepath.Join(canaryDir, "called.log")
	env.WriteFile(filepath.Join(canaryDir, "herdr-accounts"),
		"#!/bin/sh\necho CALLED >> "+canaryLog+"\nexec "+Binary(t)+" \"$@\"\n")
	if err := os.Chmod(filepath.Join(canaryDir, "herdr-accounts"), 0o755); err != nil {
		t.Fatal(err)
	}
	out, stderr, code = runExecDirect(t, filepath.Join(symShimDir, "claude"), map[string]string{
		"HOME": env.Home,
		"PATH": symShimDir + ":" + canaryDir + ":" + env.BinDir + ":/usr/bin:/bin",
	})
	if code != 0 {
		t.Fatalf("shim zero-arg default fast path failed (%d)\nstdout:\n%s\nstderr:\n%s", code, out, stderr)
	}
	if got := parseDump(out); got["BIN"] != "real" || got["ARGC"] != "0" || got["CLAUDE_CONFIG_DIR"] != "<unset>" {
		t.Fatalf("shim default fast path mismatch: %v", got)
	}
	if _, err := os.Stat(canaryLog); !os.IsNotExist(err) {
		t.Fatalf("shim default fast path should not invoke herdr-accounts")
	}

	//    D) Inherited injected config dir + default pointer -> unsets CLAUDE_CONFIG_DIR.
	out, stderr, code = runExecDirect(t, filepath.Join(symShimDir, "claude"), map[string]string{
		"HOME":                               env.Home,
		"PATH":                               symShimDir + ":" + env.BinDir + ":/usr/bin:/bin",
		"CLAUDE_CONFIG_DIR":                  expectedHome,
		"HERDR_ACCOUNTS_INJECTED_CONFIG_DIR": expectedHome,
	}, "--after-default")
	if code != 0 {
		t.Fatalf("shim inherited default failed (%d)\nstdout:\n%s\nstderr:\n%s", code, out, stderr)
	}
	if got := parseDump(out); got["CLAUDE_CONFIG_DIR"] != "<unset>" || got["HERDR_ACCOUNTS_INJECTED_CONFIG_DIR"] != "<unset>" {
		t.Fatalf("shim should unset inherited injected config dir on default: %v", got)
	}

	//    E) Non-recursion guarantee when NO real claude exists anywhere on PATH (both default & active).
	_, _, code = runExecDirect(t, filepath.Join(symShimDir, "claude"), map[string]string{
		"HOME": env.Home,
		"PATH": symShimDir + ":/usr/bin:/bin",
	}, "--no-real")
	if code == 0 {
		t.Fatalf("expected non-zero exit when real claude is absent (must not recurse or succeed)")
	}
	env.MustRun("use", "acc2", "--json")
	haOnlyDir := filepath.Join(env.Root, "ha-only")
	if err := os.MkdirAll(haOnlyDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(Binary(t), filepath.Join(haOnlyDir, "herdr-accounts")); err != nil {
		t.Fatal(err)
	}
	_, _, code = runExecDirect(t, filepath.Join(symShimDir, "claude"), map[string]string{
		"HOME": env.Home,
		"PATH": symShimDir + ":" + haOnlyDir + ":/usr/bin:/bin",
	}, "--no-real-active")
	if code == 0 {
		t.Fatalf("expected non-zero exit when real claude is absent in active mode (must not recurse)")
	}

	// 5. Foreign binary & symlink safety: install and uninstall must refuse with exit 2 (foreign_binary).
	foreignDir := filepath.Join(env.Root, "foreign-bin")
	foreignClaude := filepath.Join(foreignDir, "claude")
	foreignBody := "#!/bin/sh\necho foreign-binary\n"
	env.WriteFile(foreignClaude, foreignBody)
	if err := os.Chmod(foreignClaude, 0o755); err != nil {
		t.Fatal(err)
	}
	rForInst := env.Run("routing", "shim", "install", "--dir", foreignDir, "--json")
	if rForInst.Code != 2 || rForInst.JSON(t)["error"].(map[string]any)["code"] != "foreign_binary" {
		t.Fatalf("expected exit 2 foreign_binary on install over foreign file, got:\n%s", rForInst)
	}
	if env.ReadFile(foreignClaude) != foreignBody {
		t.Fatalf("foreign binary was modified!")
	}
	rForUninst := env.Run("routing", "shim", "uninstall", "--dir", foreignDir, "--json")
	if rForUninst.Code != 2 || rForUninst.JSON(t)["error"].(map[string]any)["code"] != "foreign_binary" {
		t.Fatalf("expected exit 2 foreign_binary on uninstall of foreign file, got:\n%s", rForUninst)
	}
	if env.ReadFile(foreignClaude) != foreignBody {
		t.Fatalf("foreign binary was deleted or modified!")
	}

	symForeignDir := filepath.Join(env.Root, "sym-foreign-bin")
	if err := os.MkdirAll(symForeignDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(foreignClaude, filepath.Join(symForeignDir, "claude")); err != nil {
		t.Fatal(err)
	}
	rSymInst := env.Run("routing", "shim", "install", "--dir", symForeignDir, "--json")
	if rSymInst.Code != 2 || rSymInst.JSON(t)["error"].(map[string]any)["code"] != "foreign_binary" {
		t.Fatalf("expected exit 2 foreign_binary on install over symlink, got:\n%s", rSymInst)
	}

	// 6. Clean uninstall leaves no stale files and is idempotent.
	rUn := env.MustRun("routing", "shim", "uninstall", "--json")
	un := rUn.JSON(t)
	if un["removed"] != true || un["installed"] != false {
		t.Fatalf("unexpected uninstall result: %v", un)
	}
	if _, err := os.Lstat(shimPath); !os.IsNotExist(err) {
		t.Fatalf("expected shim file removed, stat err=%v", err)
	}
	entries, err := os.ReadDir(shimDir)
	if err == nil && len(entries) != 0 {
		t.Fatalf("expected no stale files in shim dir after uninstall, found %d", len(entries))
	}
	rUn2 := env.MustRun("routing", "shim", "uninstall", "--json")
	if rUn2.JSON(t)["removed"] != false || rUn2.JSON(t)["installed"] != false {
		t.Fatalf("expected idempotent second uninstall, got: %v", rUn2.JSON(t))
	}
}

func TestRoutingStatusHealthAndShadowDetection(t *testing.T) {
	env := NewEnv(t)
	claudeBin := env.InstallStandInClaude("exit 0")
	shimDir := filepath.Join(env.ProfilesRoot, "bin")
	shimPath := filepath.Join(shimDir, "claude")

	// 1. explicit-only (clean HOME, no rc hook, no shim)
	rExp := env.MustRun("routing", "status", "--json")
	exp := rExp.JSON(t)
	if exp["schemaVersion"] != float64(1) || exp["harness"] != "claude" {
		t.Fatalf("unexpected routing status header: %v", exp)
	}
	if exp["mode"] != "explicit-only" || exp["healthy"] != true || exp["shellHookDetected"] != false || exp["shimInstalled"] != false {
		t.Fatalf("expected explicit-only healthy, got: %v", exp)
	}
	if exp["resolvedCommand"] != claudeBin || exp["warningCode"] != nil {
		t.Fatalf("unexpected resolvedCommand/warningCode: %v", exp)
	}
	// status --json embeds matching routing block.
	stExp := env.MustRun("status", "--json").JSON(t)["harnesses"].(map[string]any)["claude"].(map[string]any)["routing"].(map[string]any)
	if stExp["mode"] != "explicit-only" || stExp["healthy"] != true || stExp["resolvedCommand"] != claudeBin {
		t.Fatalf("status --json routing mismatch: %v", stExp)
	}

	// 2. Shell hook detection: commented-out line ignored; active line detected per shell.
	bashrc := filepath.Join(env.Home, ".bashrc")
	env.WriteFile(bashrc, "# eval \"$(herdr-accounts routing shell-init)\"\n")
	rComment := env.RunWithEnv(map[string]string{"SHELL": "/bin/bash"}, "routing", "status", "--json")
	if rComment.Code != 0 || rComment.JSON(t)["mode"] != "explicit-only" || rComment.JSON(t)["shellHookDetected"] != false {
		t.Fatalf("commented-out hook must not be detected, got:\n%s", rComment)
	}

	env.WriteFile(bashrc, "eval \"$(herdr-accounts routing shell-init)\"\n")
	rBash := env.RunWithEnv(map[string]string{"SHELL": "/bin/bash"}, "routing", "status", "--json")
	if rBash.Code != 0 {
		t.Fatalf("expected exit 0 for bash shell-init, got:\n%s", rBash)
	}
	bm := rBash.JSON(t)
	if bm["mode"] != "shell-init" || bm["healthy"] != true || bm["shell"] != "bash" || bm["shellHookDetected"] != true || bm["warningCode"] != nil {
		t.Fatalf("expected healthy bash shell-init, got: %v", bm)
	}

	// Hook in .bashrc must NOT trigger detection when $SHELL is zsh without .zshrc hook.
	rZshNoHook := env.RunWithEnv(map[string]string{"SHELL": "/bin/zsh"}, "routing", "status", "--json")
	if rZshNoHook.Code != 0 || rZshNoHook.JSON(t)["mode"] != "explicit-only" || rZshNoHook.JSON(t)["shellHookDetected"] != false {
		t.Fatalf("expected explicit-only for zsh without .zshrc hook, got:\n%s", rZshNoHook)
	}

	// Hook in .zshrc detected for zsh.
	zshrc := filepath.Join(env.Home, ".zshrc")
	env.WriteFile(zshrc, "eval \"$(herdr-accounts routing shell-init --shell zsh)\"\n")
	rZsh := env.RunWithEnv(map[string]string{"SHELL": "/bin/zsh"}, "routing", "status", "--json")
	if rZsh.Code != 0 || rZsh.JSON(t)["mode"] != "shell-init" || rZsh.JSON(t)["healthy"] != true || rZsh.JSON(t)["shellHookDetected"] != true {
		t.Fatalf("expected healthy zsh shell-init, got:\n%s", rZsh)
	}

	// Hook in ~/.config/fish/config.fish detected for fish.
	fishCfg := filepath.Join(env.Home, ".config", "fish", "config.fish")
	env.WriteFile(fishCfg, "herdr-accounts routing shell-init --shell fish | source\n")
	rFish := env.RunWithEnv(map[string]string{"SHELL": "/usr/bin/fish"}, "routing", "status", "--json")
	if rFish.Code != 0 || rFish.JSON(t)["mode"] != "shell-init" || rFish.JSON(t)["healthy"] != true || rFish.JSON(t)["shellHookDetected"] != true {
		t.Fatalf("expected healthy fish shell-init, got:\n%s", rFish)
	}

	// Clean rc files before testing shim mode.
	for _, f := range []string{bashrc, zshrc, fishCfg} {
		if err := os.Remove(f); err != nil {
			t.Fatal(err)
		}
	}

	// 3. Shim installed and first on PATH (direct and via symlinked PATH dir) -> healthy exit 0.
	env.MustRun("routing", "shim", "install", "--json")
	rShimOK := env.RunWithEnv(map[string]string{
		"PATH":  shimDir + ":" + env.BinDir + ":/usr/bin:/bin",
		"SHELL": "/bin/bash",
	}, "routing", "status", "--json")
	if rShimOK.Code != 0 {
		t.Fatalf("expected exit 0 for healthy shim, got:\n%s", rShimOK)
	}
	sm := rShimOK.JSON(t)
	if sm["mode"] != "shim" || sm["healthy"] != true || sm["shimInstalled"] != true || sm["shimPath"] != shimPath || sm["warningCode"] != nil {
		t.Fatalf("unexpected healthy shim status: %v", sm)
	}

	// Symlinked PATH dir (/var -> /private/var parity) still classifies shim as healthy.
	symProfiles := filepath.Join(env.Root, "var-profiles")
	if err := os.Symlink(env.ProfilesRoot, symProfiles); err != nil {
		t.Fatal(err)
	}
	rShimSym := env.RunWithEnv(map[string]string{
		"PATH":  filepath.Join(symProfiles, "bin") + ":" + env.BinDir + ":/usr/bin:/bin",
		"SHELL": "/bin/bash",
	}, "routing", "status", "--json")
	if rShimSym.Code != 0 || rShimSym.JSON(t)["mode"] != "shim" || rShimSym.JSON(t)["healthy"] != true {
		t.Fatalf("expected healthy shim through symlinked PATH dir, got:\n%s", rShimSym)
	}

	// 4. mise-style PATH shadowing via env PATH -> shim_shadowed, exit 5 (and embedded in status --json exit 0).
	miseDir := filepath.Join(env.Root, "mise", "shims")
	miseClaude := filepath.Join(miseDir, "claude")
	env.WriteFile(miseClaude, "#!/bin/sh\nexit 0\n")
	if err := os.Chmod(miseClaude, 0o755); err != nil {
		t.Fatal(err)
	}
	shadowEnv := map[string]string{
		"PATH":  miseDir + ":" + shimDir + ":" + env.BinDir + ":/usr/bin:/bin",
		"SHELL": "/bin/bash",
	}
	rShadow := env.RunWithEnv(shadowEnv, "routing", "status", "--json")
	if rShadow.Code != 5 {
		t.Fatalf("expected exit 5 for shim_shadowed, got:\n%s", rShadow)
	}
	sh := rShadow.JSON(t)
	if sh["mode"] != "shim" || sh["healthy"] != false || sh["warningCode"] != "shim_shadowed" {
		t.Fatalf("expected shim_shadowed payload, got: %v", sh)
	}
	if sh["shimPath"] != shimPath || sh["resolvedCommand"] != miseClaude {
		t.Fatalf("expected shimPath=%q and resolvedCommand=%q, got %v", shimPath, miseClaude, sh)
	}
	if detail, _ := sh["warningDetail"].(string); detail == "" {
		t.Fatalf("expected non-empty warningDetail for shim_shadowed, got %v", sh)
	}

	// status --json embeds the same shadowed routing block while exiting 0.
	rStatusShadow := env.RunWithEnv(shadowEnv, "status", "--json")
	if rStatusShadow.Code != 0 {
		t.Fatalf("status --json should exit 0 even when shim is shadowed, got:\n%s", rStatusShadow)
	}
	stSh := rStatusShadow.JSON(t)["harnesses"].(map[string]any)["claude"].(map[string]any)["routing"].(map[string]any)
	if stSh["mode"] != "shim" || stSh["healthy"] != false || stSh["warningCode"] != "shim_shadowed" || stSh["resolvedCommand"] != miseClaude || stSh["shimPath"] != shimPath {
		t.Fatalf("status --json routing mismatch on shadow: %v", stSh)
	}

	// 5. mise-style shadowing introduced by shell rc (~/.bashrc prepending mise ahead of shim) -> exit 5.
	// A login bash reads ~/.bashrc only through its profile, as on most distributions.
	env.WriteFile(filepath.Join(env.Home, ".bash_profile"), "[ -r ~/.bashrc ] && . ~/.bashrc\n")
	env.WriteFile(bashrc, "export PATH=\""+miseDir+":$PATH\"\n")
	rRcShadow := env.RunWithEnv(map[string]string{
		"PATH":  shimDir + ":" + env.BinDir + ":/usr/bin:/bin",
		"SHELL": "/bin/bash",
	}, "routing", "status", "--json")
	if rRcShadow.Code != 5 {
		t.Fatalf("expected exit 5 when ~/.bashrc prepends mise ahead of shim, got:\n%s", rRcShadow)
	}
	rcSh := rRcShadow.JSON(t)
	if rcSh["healthy"] != false || rcSh["warningCode"] != "shim_shadowed" || rcSh["resolvedCommand"] != miseClaude {
		t.Fatalf("expected rc-induced shim_shadowed with miseClaude, got: %v", rcSh)
	}
	if err := os.Remove(bashrc); err != nil {
		t.Fatal(err)
	}

	// 6. Shim installed but shim dir is not on PATH at all -> shim_shadowed, exit 5.
	rNotOnPath := env.RunWithEnv(map[string]string{
		"PATH":  env.BinDir + ":/usr/bin:/bin",
		"SHELL": "/bin/bash",
	}, "routing", "status", "--json")
	if rNotOnPath.Code != 5 {
		t.Fatalf("expected exit 5 when shim dir is missing from PATH, got:\n%s", rNotOnPath)
	}
	if np := rNotOnPath.JSON(t); np["healthy"] != false || np["warningCode"] != "shim_shadowed" || np["resolvedCommand"] != claudeBin {
		t.Fatalf("expected shim_shadowed against claudeBin, got: %v", np)
	}

	// 7. Custom non-herdr shell function claude() in ~/.bashrc shadows installed PATH shim -> exit 5.
	env.WriteFile(bashrc, "claude() { command claude \"$@\"; }\n")
	rFnShadow := env.RunWithEnv(map[string]string{
		"PATH":  shimDir + ":" + env.BinDir + ":/usr/bin:/bin",
		"SHELL": "/bin/bash",
	}, "routing", "status", "--json")
	if rFnShadow.Code != 5 {
		t.Fatalf("expected exit 5 when custom shell function shadows shim, got:\n%s", rFnShadow)
	}
	if fnSh := rFnShadow.JSON(t); fnSh["healthy"] != false || fnSh["warningCode"] != "shim_shadowed" || fnSh["resolvedCommand"] != "function: claude" {
		t.Fatalf("expected function: claude shadow report, got: %v", fnSh)
	}

	// 8. Indirectly sourced herdr-accounts Shell Hook (not directly in ~/.bashrc) detected via login-shell probe.
	if err := os.Symlink(Binary(t), filepath.Join(env.BinDir, "herdr-accounts")); err != nil {
		t.Fatal(err)
	}
	indirectHook := filepath.Join(env.Home, ".herdr-hook.sh")
	env.WriteFile(indirectHook, "eval \"$(herdr-accounts routing shell-init --shell bash)\"\n")
	env.WriteFile(bashrc, ". \"$HOME/.herdr-hook.sh\"\n")
	rIndirect := env.RunWithEnv(map[string]string{
		"PATH":  shimDir + ":" + env.BinDir + ":/usr/bin:/bin",
		"SHELL": "/bin/bash",
	}, "routing", "status", "--json")
	if rIndirect.Code != 0 {
		t.Fatalf("expected exit 0 for indirectly sourced shell hook, got:\n%s", rIndirect)
	}
	if ind := rIndirect.JSON(t); ind["mode"] != "shell-init" || ind["healthy"] != true || ind["shellHookDetected"] != true {
		t.Fatalf("expected indirectly sourced shell hook detected via login shell, got: %v", ind)
	}
	if err := os.Remove(bashrc); err != nil {
		t.Fatal(err)
	}

	// 9. Login profile ~/.bash_profile PATH prepend detected via bash -lc.
	bashProfile := filepath.Join(env.Home, ".bash_profile")
	env.WriteFile(bashProfile, "export PATH=\""+miseDir+":$PATH\"\n")
	rLoginShadow := env.RunWithEnv(map[string]string{
		"PATH":  shimDir + ":" + env.BinDir + ":/usr/bin:/bin",
		"SHELL": "/bin/bash",
	}, "routing", "status", "--json")
	if rLoginShadow.Code != 5 {
		t.Fatalf("expected exit 5 when ~/.bash_profile prepends mise ahead of shim, got:\n%s", rLoginShadow)
	}
	if lpSh := rLoginShadow.JSON(t); lpSh["warningCode"] != "shim_shadowed" || lpSh["resolvedCommand"] != miseClaude {
		t.Fatalf("expected login-profile shim_shadowed with miseClaude, got: %v", lpSh)
	}
	if err := os.Remove(bashProfile); err != nil {
		t.Fatal(err)
	}

	// 10. pointer_unresolved propagates cleanly in routing status when no shadow error exists.
	env.MustRun("routing", "shim", "uninstall", "--json")
	env.WriteFile(filepath.Join(env.ProfilesRoot, "selected"), "/nonexistent/legacy/home\n")
	rPtrWarn := env.MustRun("routing", "status", "--json")
	pw := rPtrWarn.JSON(t)
	if pw["mode"] != "explicit-only" || pw["healthy"] != true || pw["activeAccount"] != "" || pw["warningCode"] != "pointer_unresolved" {
		t.Fatalf("expected pointer_unresolved warning in routing status, got: %v", pw)
	}
}
