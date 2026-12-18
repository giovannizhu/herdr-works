package e2e

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

const agyRoutingStandIn = `
printf 'BIN=real-agy\n'
printf 'ARGC=%d\n' "$#"
i=1
for a in "$@"; do
  printf 'ARG%d=%s\n' "$i" "$a"
  i=$((i + 1))
done
printf 'AGY_CLI_FORCE_FILE_TOKEN_STORAGE=%s\n' "${AGY_CLI_FORCE_FILE_TOKEN_STORAGE-<unset>}"
printf 'HERDR_ACCOUNTS_ACCOUNT=%s\n' "${HERDR_ACCOUNTS_ACCOUNT-<unset>}"
printf 'HERDR_ACCOUNTS_INJECTED_APP_DATA_DIR=%s\n' "${HERDR_ACCOUNTS_INJECTED_APP_DATA_DIR-<unset>}"
`

func TestAntigravityRoutingShellInitAndShellExecution(t *testing.T) {
	env := NewEnv(t)
	claudePath := env.InstallStandInClaude(`printf 'BIN=real-claude\nCLAUDE_CONFIG_DIR=%s\n' "${CLAUDE_CONFIG_DIR-<unset>}"`)
	agyPath := env.InstallStandInAgy(agyRoutingStandIn)
	env.MustRun("create", "c2", "--json")
	env.MustRun("create", "--harness", "agy", "acc2", "--json")

	haLink := filepath.Join(env.BinDir, "herdr-accounts")
	if err := os.Symlink(Binary(t), haLink); err != nil {
		t.Fatal(err)
	}

	// 1. Unified routing shell-init (no --harness) emits both claude() and agy() across bash, zsh, fish.
	for _, tc := range []struct {
		name     string
		shellEnv string
		args     []string
		wantSub  []string
		forbid   []string
	}{
		{
			name:     "unified autodetect bash",
			shellEnv: "/bin/bash",
			args:     []string{"routing", "shell-init"},
			wantSub:  []string{"claude()", "agy()", "herdr-accounts run --harness claude --active --", "herdr-accounts run --harness antigravity --active --"},
			forbid:   []string{"AGY_CLI_FORCE_FILE_TOKEN_STORAGE", "CLAUDE_CONFIG_DIR="},
		},
		{
			name:     "unified zsh",
			shellEnv: "/bin/bash",
			args:     []string{"routing", "shell-init", "--shell", "zsh"},
			wantSub:  []string{"claude()", "agy()", "--app_data_dir", "-app_data_dir"},
			forbid:   []string{"AGY_CLI_FORCE_FILE_TOKEN_STORAGE"},
		},
		{
			name:     "unified fish",
			shellEnv: "/bin/bash",
			args:     []string{"routing", "shell-init", "fish"},
			wantSub:  []string{"function claude", "function agy", "herdr-accounts run --harness antigravity --active -- $argv"},
			forbid:   []string{"AGY_CLI_FORCE_FILE_TOKEN_STORAGE"},
		},
		{
			name:     "single harness agy alias",
			shellEnv: "/bin/bash",
			args:     []string{"routing", "shell-init", "--harness", "agy", "--shell", "bash"},
			wantSub:  []string{"agy()", "herdr-accounts run --harness antigravity --active --"},
			forbid:   []string{"claude()"},
		},
		{
			name:     "single harness claude",
			shellEnv: "/bin/bash",
			args:     []string{"routing", "shell-init", "--harness", "claude", "--shell", "bash"},
			wantSub:  []string{"claude()", "herdr-accounts run --harness claude --active --"},
			forbid:   []string{"agy()"},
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
		for _, bad := range tc.forbid {
			if strings.Contains(r.Stdout, bad) {
				t.Fatalf("%s: snippet must not contain %q:\n%s", tc.name, bad, r.Stdout)
			}
		}
	}

	// Syntax-check unified fish snippet if fish is installed.
	if fishBin, err := exec.LookPath("fish"); err == nil {
		rf := env.MustRun("routing", "shell-init", "--shell", "fish")
		cmd := exec.Command(fishBin, "--no-execute")
		cmd.Stdin = strings.NewReader(rf.Stdout)
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("fish --no-execute failed: %v\n%s\nsnippet:\n%s", err, out, rf.Stdout)
		}
	}

	// Build a PATH dir with only agy+claude (no herdr-accounts) for fail-closed missing-binary checks.
	noEngineDir := filepath.Join(env.Root, "no-engine")
	if err := os.MkdirAll(noEngineDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(agyPath, filepath.Join(noEngineDir, "agy")); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(claudePath, filepath.Join(noEngineDir, "claude")); err != nil {
		t.Fatal(err)
	}

	// 2. Execute real bash (plus zsh and fish if installed) end-to-end.
	type shellInfo struct{ name, bin string }
	shells := []shellInfo{{name: "bash", bin: "/bin/bash"}}
	if zshBin, err := exec.LookPath("zsh"); err == nil {
		shells = append(shells, shellInfo{name: "zsh", bin: zshBin})
	}
	if fishBin, err := exec.LookPath("fish"); err == nil {
		shells = append(shells, shellInfo{name: "fish", bin: fishBin})
	}

	for _, sh := range shells {
		t.Run(sh.name, func(t *testing.T) {
			snippetPath := filepath.Join(env.Root, "unified-"+sh.name)
			env.WriteFile(snippetPath, env.MustRun("routing", "shell-init", "--shell", sh.name).Stdout)
			sourceLine := "source " + snippetPath + "\n"

			// A) Default fast path (pointer absent): canary herdr-accounts must NOT be called.
			canaryDir := filepath.Join(env.Root, "agy-canary-"+sh.name)
			canaryLog := filepath.Join(canaryDir, "called.log")
			env.WriteFile(filepath.Join(canaryDir, "herdr-accounts"),
				"#!/bin/sh\necho CALLED >> "+canaryLog+"\nexec "+Binary(t)+" \"$@\"\n")
			if err := os.Chmod(filepath.Join(canaryDir, "herdr-accounts"), 0o755); err != nil {
				t.Fatal(err)
			}

			env.MustRun("use", "--harness", "agy", "default", "--json")
			fastEnv := map[string]string{
				"HOME":  env.Home,
				"PATH":  canaryDir + ":" + env.BinDir + ":/usr/bin:/bin",
				"SHELL": sh.bin,
				"LANG":  "C",
			}
			out, stderr, code := runShellCmd(t, sh.bin, fastEnv, env.Home, sourceLine+`agy --hello "two words"`+"\n")
			if code != 0 {
				t.Fatalf("fast path exited %d\nstdout:\n%s\nstderr:\n%s", code, out, stderr)
			}
			got := parseDump(out)
			if got["BIN"] != "real-agy" || got["ARGC"] != "2" || got["ARG1"] != "--hello" || got["ARG2"] != "two words" {
				t.Fatalf("fast path args/bin mismatch: %v", got)
			}
			if got["AGY_CLI_FORCE_FILE_TOKEN_STORAGE"] != "<unset>" {
				t.Fatalf("fast path must not force file token storage: %v", got)
			}
			if _, err := os.Stat(canaryLog); !os.IsNotExist(err) {
				t.Fatalf("fast path must NOT invoke herdr-accounts when Active Pointer is absent")
			}

			// B) Managed Profile dispatch: active pointer acc2 injects --app_data_dir=agy-profiles/acc2 + env.
			env.MustRun("use", "--harness", "agy", "acc2", "--json")
			activeEnv := map[string]string{
				"HOME":  env.Home,
				"PATH":  env.BinDir + ":/usr/bin:/bin",
				"SHELL": sh.bin,
				"LANG":  "C",
			}
			out, stderr, code = runShellCmd(t, sh.bin, activeEnv, env.Home, sourceLine+`agy -p "hello world" --flag`+"\n")
			if code != 0 {
				t.Fatalf("active dispatch exited %d\nstdout:\n%s\nstderr:\n%s", code, out, stderr)
			}
			got = parseDump(out)
			if got["BIN"] != "real-agy" || got["AGY_CLI_FORCE_FILE_TOKEN_STORAGE"] != "1" ||
				got["HERDR_ACCOUNTS_ACCOUNT"] != "acc2" || got["HERDR_ACCOUNTS_INJECTED_APP_DATA_DIR"] != "agy-profiles/acc2" {
				t.Fatalf("unexpected active dispatch env: %v", got)
			}
			if got["ARGC"] != "4" || got["ARG1"] != "--app_data_dir=agy-profiles/acc2" ||
				got["ARG2"] != "-p" || got["ARG3"] != "hello world" || got["ARG4"] != "--flag" {
				t.Fatalf("unexpected active dispatch args: %v", got)
			}

			// C) Manual --app_data_dir / -app_data_dir bypasses routing directly to command agy (zero herdr-accounts call).
			for _, bypassCmd := range []string{
				`agy --app_data_dir manual-dir --check`,
				`agy --app_data_dir=manual-dir --check`,
				`agy -app_data_dir manual-dir --check`,
				`agy -app_data_dir=manual-dir --check`,
			} {
				_ = os.Remove(canaryLog)
				out, stderr, code = runShellCmd(t, sh.bin, fastEnv, env.Home, sourceLine+bypassCmd+"\n")
				if code != 0 {
					t.Fatalf("bypass %q exited %d\nstdout:\n%s\nstderr:\n%s", bypassCmd, code, out, stderr)
				}
				got = parseDump(out)
				if got["BIN"] != "real-agy" || got["AGY_CLI_FORCE_FILE_TOKEN_STORAGE"] != "<unset>" || got["HERDR_ACCOUNTS_ACCOUNT"] != "<unset>" {
					t.Fatalf("bypass %q should run plain agy directly, got %v", bypassCmd, got)
				}
				if _, err := os.Stat(canaryLog); !os.IsNotExist(err) {
					t.Fatalf("bypass %q must NOT invoke herdr-accounts", bypassCmd)
				}
			}

			// C2) After end-of-options `--`, `--app_data_dir` is a positional arg, not a flag -> still routes to acc2.
			out, stderr, code = runShellCmd(t, sh.bin, activeEnv, env.Home, sourceLine+`agy -- --app_data_dir positional`+"\n")
			if code != 0 {
				t.Fatalf("end-of-options call exited %d\nstdout:\n%s\nstderr:\n%s", code, out, stderr)
			}
			got = parseDump(out)
			if got["HERDR_ACCOUNTS_ACCOUNT"] != "acc2" || got["ARG1"] != "--app_data_dir=agy-profiles/acc2" {
				t.Fatalf("expected -- to stop bypass scan and route to acc2, got %v", got)
			}

			// D) Inherited HERDR_ACCOUNTS_INJECTED_APP_DATA_DIR + switch to default unsets forced storage env.
			env.MustRun("use", "--harness", "agy", "default", "--json")
			inheritedEnv := map[string]string{
				"HOME":                                 env.Home,
				"PATH":                                 env.BinDir + ":/usr/bin:/bin",
				"SHELL":                                sh.bin,
				"LANG":                                 "C",
				"AGY_CLI_FORCE_FILE_TOKEN_STORAGE":     "1",
				"HERDR_ACCOUNTS_INJECTED_APP_DATA_DIR": "agy-profiles/acc2",
			}
			out, stderr, code = runShellCmd(t, sh.bin, inheritedEnv, env.Home, sourceLine+`agy --back-to-default`+"\n")
			if code != 0 {
				t.Fatalf("inherited default switch exited %d\nstdout:\n%s\nstderr:\n%s", code, out, stderr)
			}
			got = parseDump(out)
			if got["AGY_CLI_FORCE_FILE_TOKEN_STORAGE"] != "<unset>" || got["HERDR_ACCOUNTS_INJECTED_APP_DATA_DIR"] != "<unset>" {
				t.Fatalf("expected inherited injected vars unset on default, got %v", got)
			}

			// E) Missing herdr-accounts with non-empty pointer refuses fail-closed; default fast path still works.
			env.MustRun("use", "--harness", "agy", "acc2", "--json")
			noEngineEnv := map[string]string{
				"HOME":  env.Home,
				"PATH":  noEngineDir + ":/usr/bin:/bin",
				"SHELL": sh.bin,
				"LANG":  "C",
			}
			out, stderr, code = runShellCmd(t, sh.bin, noEngineEnv, env.Home, sourceLine+`agy --hi`+"\n")
			if code == 0 || strings.Contains(out, "BIN=") {
				t.Fatalf("missing herdr-accounts must refuse fail-closed, got exit %d\nstdout:\n%s\nstderr:\n%s", code, out, stderr)
			}
			if !strings.Contains(stderr, "herdr-accounts") || !strings.Contains(stderr, "command agy") {
				t.Fatalf("refusal must explain recovery with command agy, got:\n%s", stderr)
			}

			env.MustRun("use", "--harness", "agy", "default", "--json")
			out, stderr, code = runShellCmd(t, sh.bin, noEngineEnv, env.Home, sourceLine+`agy --fast-no-engine`+"\n")
			if code != 0 || !strings.Contains(out, "BIN=real-agy") {
				t.Fatalf("default fast path must work without herdr-accounts: exit %d\nstdout:\n%s\nstderr:\n%s", code, out, stderr)
			}

			// F) Unresolved pointer (ghost) and unreadable pointer (directory) refuse with exit 6, never plain agy.
			ptrPath := filepath.Join(env.AgyProfilesRoot, "selected")
			env.WriteFile(ptrPath, "ghost\n")
			out, stderr, code = runShellCmd(t, sh.bin, activeEnv, env.Home, sourceLine+`agy --hi`+"\n")
			if code != exitPointerUnresolved || strings.Contains(out, "BIN=") || !strings.Contains(stderr, "pointer_unresolved") {
				t.Fatalf("ghost pointer must refuse with exit %d, got %d\nstdout:\n%s\nstderr:\n%s", exitPointerUnresolved, code, out, stderr)
			}
			if err := os.Remove(ptrPath); err != nil {
				t.Fatal(err)
			}
			if err := os.MkdirAll(ptrPath, 0o700); err != nil {
				t.Fatal(err)
			}
			out, stderr, code = runShellCmd(t, sh.bin, activeEnv, env.Home, sourceLine+`agy --hi`+"\n")
			if code != exitPointerUnresolved || strings.Contains(out, "BIN=") {
				t.Fatalf("unreadable pointer dir must refuse with exit %d, got %d\nstdout:\n%s\nstderr:\n%s", exitPointerUnresolved, code, out, stderr)
			}
			if err := os.RemoveAll(ptrPath); err != nil {
				t.Fatal(err)
			}

			// F2) When herdr-accounts itself returns an error (here: incompatible agy binary),
			//     the hook fails closed and NEVER falls back to plain agy.
			incompatDir := filepath.Join(env.Root, "incompat-"+sh.name)
			if err := os.MkdirAll(incompatDir, 0o755); err != nil {
				t.Fatal(err)
			}
			env.WriteFile(filepath.Join(incompatDir, "agy"), "#!/bin/sh\nprintf 'BIN=incompat-default-leak\\n'\n")
			if err := os.Chmod(filepath.Join(incompatDir, "agy"), 0o755); err != nil {
				t.Fatal(err)
			}
			if err := os.Symlink(Binary(t), filepath.Join(incompatDir, "herdr-accounts")); err != nil {
				t.Fatal(err)
			}
			env.MustRun("use", "--harness", "agy", "acc2", "--json")
			incompatEnv := map[string]string{
				"HOME":  env.Home,
				"PATH":  incompatDir + ":/usr/bin:/bin",
				"SHELL": sh.bin,
				"LANG":  "C",
			}
			out, stderr, code = runShellCmd(t, sh.bin, incompatEnv, env.Home, sourceLine+`agy --hi`+"\n")
			if code == 0 || strings.Contains(out, "BIN=") || !strings.Contains(stderr, "agy_incompatible") {
				t.Fatalf("herdr-accounts error must fail closed without running plain agy, got exit %d\nstdout:\n%s\nstderr:\n%s", code, out, stderr)
			}

			// G) Unified snippet routes BOTH claude and agy independently in the same shell session.
			env.MustRun("use", "c2", "--json")
			env.MustRun("use", "--harness", "agy", "acc2", "--json")
			out, stderr, code = runShellCmd(t, sh.bin, activeEnv, env.Home, sourceLine+"claude\nagy\n")
			if code != 0 {
				t.Fatalf("unified claude+agy exited %d\nstdout:\n%s\nstderr:\n%s", code, out, stderr)
			}
			if !strings.Contains(out, "BIN=real-claude") || !strings.Contains(out, filepath.Join(env.ProfilesRoot, "c2", "home")) ||
				!strings.Contains(out, "BIN=real-agy") || !strings.Contains(out, "ARG1=--app_data_dir=agy-profiles/acc2") {
				t.Fatalf("unified snippet did not route both claude and agy:\n%s", out)
			}
			env.MustRun("use", "default", "--json")
			env.MustRun("use", "--harness", "agy", "default", "--json")
		})
	}
}

func TestAntigravityLegacyClaudeHookUpgradeAndRoundTrip(t *testing.T) {
	bashBin, _ := exec.LookPath("bash")
	zshBin, _ := exec.LookPath("zsh")

	cases := []struct {
		shell       string
		shellEnv    string
		rcRel       string
		legacyLine  string
		needsLogin  bool
		fishDeleted bool
	}{
		{
			shell:      "bash",
			shellEnv:   bashBin,
			rcRel:      ".bashrc",
			legacyLine: `[ -x "` + Binary(t) + `" ] && eval "$("` + Binary(t) + `" routing shell-init --harness claude --shell bash)"`,
			needsLogin: true,
		},
		{
			shell:      "zsh",
			shellEnv:   "/bin/zsh",
			rcRel:      ".zshrc",
			legacyLine: `[ -x "` + Binary(t) + `" ] && eval "$("` + Binary(t) + `" routing shell-init --harness claude --shell zsh)"`,
		},
		{
			shell:       "fish",
			shellEnv:    "/usr/bin/fish",
			rcRel:       filepath.Join(".config", "fish", "conf.d", "herdr-accounts.fish"),
			legacyLine:  "if test -x \"" + Binary(t) + "\"\n    \"" + Binary(t) + "\" routing shell-init --harness claude --shell fish | source\nend",
			fishDeleted: true,
		},
	}

	for _, tc := range cases {
		t.Run(tc.shell, func(t *testing.T) {
			if tc.shell == "bash" && bashBin == "" {
				t.Skip("bash not installed")
			}
			env := NewEnv(t)
			env.InstallStandInClaude("exit 0")
			env.InstallStandInAgy("exit 0")
			if tc.needsLogin {
				env.WriteFile(filepath.Join(env.Home, ".bash_profile"), "[ -r ~/.bashrc ] && . ~/.bashrc\n")
			}

			rcPath := filepath.Join(env.Home, tc.rcRel)
			original := "export USER_KEEP=1\n"
			if tc.fishDeleted {
				original = ""
			}
			legacyBlock := hookStart + "\n" + tc.legacyLine + "\n" + hookEnd + "\n"
			if original != "" {
				env.WriteFile(rcPath, original+"\n"+legacyBlock)
				if err := os.Chmod(rcPath, 0o640); err != nil {
					t.Fatal(err)
				}
				env.WriteFile(rcPath+".herdr-accounts.bak", original)
			} else {
				env.WriteFile(rcPath, legacyBlock)
			}

			shellEnv := map[string]string{"SHELL": tc.shellEnv}

			// Claude sees legacy block as active/detected with no upgrade warning.
			clStatus := env.RunWithEnv(shellEnv, "routing", "status", "--harness", "claude", "--json")
			if clStatus.Code != 0 {
				t.Fatalf("claude routing status failed:\n%s", clStatus)
			}
			clDoc := clStatus.JSON(t)
			if clDoc["mode"] != "shell-init" || clDoc["shellHookDetected"] != true || clDoc["warningCode"] != nil {
				t.Fatalf("unexpected claude routing status with legacy block: %v", clDoc)
			}

			// Antigravity flags upgrade needed in both routing status and routing hook status.
			agyStatus := env.RunWithEnv(shellEnv, "routing", "status", "--harness", "antigravity", "--json")
			if agyStatus.Code != 0 {
				t.Fatalf("antigravity routing status failed:\n%s", agyStatus)
			}
			agyDoc := agyStatus.JSON(t)
			if agyDoc["mode"] != "explicit-only" || agyDoc["shellHookDetected"] != false ||
				agyDoc["shellHookNeedsUpgrade"] != true || agyDoc["warningCode"] != "shell_hook_upgrade_needed" {
				t.Fatalf("expected antigravity upgrade warning, got: %v", agyDoc)
			}

			hookPre := env.RunWithEnv(shellEnv, "routing", "hook", "status", "--harness", "antigravity", "--shell", tc.shell, "--json")
			if hookPre.Code != 0 {
				t.Fatalf("hook status failed:\n%s", hookPre)
			}
			hpDoc := hookPre.JSON(t)
			if hpDoc["state"] != "installed" || hpDoc["needsUpgrade"] != true {
				t.Fatalf("expected hook status installed + needsUpgrade=true, got: %v", hpDoc)
			}
			if blk, _ := hpDoc["block"].(string); strings.Contains(blk, "--harness") {
				t.Fatalf("upgraded block preview must omit --harness: %q", blk)
			}

			// Upgrade in place via routing hook install --harness antigravity.
			up := env.RunWithEnv(shellEnv, "routing", "hook", "install", "--harness", "antigravity", "--shell", tc.shell, "--json")
			if up.Code != 0 {
				t.Fatalf("hook install upgrade failed:\n%s", up)
			}
			upDoc := up.JSON(t)
			if upDoc["state"] != "installed" || upDoc["changed"] != true || upDoc["needsUpgrade"] == true {
				t.Fatalf("unexpected upgrade install result: %v", upDoc)
			}

			body := env.ReadFile(rcPath)
			if countOf(body, hookStart) != 1 || countOf(body, hookEnd) != 1 || strings.Contains(body, "--harness claude") {
				t.Fatalf("upgraded rc file must contain exactly one unified block:\n%s", body)
			}
			if original != "" {
				if !strings.HasPrefix(body, original) {
					t.Fatalf("upgraded rc file lost original prefix:\n%s", body)
				}
				if env.ReadFile(rcPath+".herdr-accounts.bak") != original {
					t.Fatalf("original .herdr-accounts.bak must be preserved untouched")
				}
				if fi, _ := os.Stat(rcPath); fi.Mode().Perm() != 0o640 {
					t.Fatalf("rc mode must be preserved, got %v", fi.Mode())
				}
			}

			// Second install is idempotent.
			up2 := env.RunWithEnv(shellEnv, "routing", "hook", "install", "--harness", "antigravity", "--shell", tc.shell, "--json")
			if up2.Code != 0 || up2.JSON(t)["changed"] != false {
				t.Fatalf("second install after upgrade must be idempotent:\n%s", up2)
			}

			// routing status --harness antigravity is now healthy shell-init.
			agyAfter := env.RunWithEnv(shellEnv, "routing", "status", "--harness", "antigravity", "--json")
			if agyAfter.Code != 0 {
				t.Fatalf("routing status after upgrade failed:\n%s", agyAfter)
			}
			aaDoc := agyAfter.JSON(t)
			if aaDoc["mode"] != "shell-init" || aaDoc["healthy"] != true || aaDoc["shellHookDetected"] != true || aaDoc["warningCode"] != nil {
				t.Fatalf("expected healthy shell-init after upgrade, got: %v", aaDoc)
			}
			if tc.shell == "bash" {
				if aaDoc["shellHookActive"] != true || aaDoc["shellProbed"] != true || aaDoc["commandType"] != "function" {
					t.Fatalf("expected live bash probe to see active agy function: %v", aaDoc)
				}
			}
			if tc.shell == "zsh" && zshBin != "" {
				out, _, code := runShellCmd(t, zshBin, map[string]string{"HOME": env.Home, "PATH": env.BinDir + ":/usr/bin:/bin"}, env.Home, ". "+rcPath+"; type claude; type agy")
				if code != 0 || !strings.Contains(out, "claude is a shell function") || !strings.Contains(out, "agy is a shell function") {
					t.Fatalf("upgraded zshrc must define both claude and agy functions, got %q (exit %d)", out, code)
				}
			}

			// Uninstall restores exact original bytes (or deletes empty fish conf.d file).
			un := env.RunWithEnv(shellEnv, "routing", "hook", "uninstall", "--harness", "antigravity", "--shell", tc.shell, "--json")
			if un.Code != 0 || un.JSON(t)["changed"] != true {
				t.Fatalf("uninstall failed:\n%s", un)
			}
			if tc.fishDeleted {
				if _, err := os.Stat(rcPath); !os.IsNotExist(err) {
					t.Fatalf("fish conf.d hook file must be deleted on uninstall")
				}
			} else if after := env.ReadFile(rcPath); after != original {
				t.Fatalf("uninstall must restore exact original bytes\nwant %q\ngot  %q", original, after)
			}
		})
	}
}

func TestAntigravityPathShimLifecycleDispatchAndSafety(t *testing.T) {
	env := NewEnv(t)
	agyPath := env.InstallStandInAgy(agyRoutingStandIn)
	if err := os.Symlink(Binary(t), filepath.Join(env.BinDir, "herdr-accounts")); err != nil {
		t.Fatal(err)
	}
	env.MustRun("create", "--harness", "antigravity", "acc2", "--json")

	shimDir := filepath.Join(env.AgyProfilesRoot, "bin")
	shimPath := filepath.Join(shimDir, "agy")

	// 1. Pre-install status.
	pre := env.MustRun("routing", "shim", "status", "--harness", "antigravity", "--json").JSON(t)
	if pre["harness"] != "antigravity" || pre["installed"] != false || pre["shimPath"] != shimPath {
		t.Fatalf("unexpected pre-install shim status: %v", pre)
	}

	// 2. Install (using alias agy) + idempotent reinstall.
	inst := env.MustRun("routing", "shim", "install", "--harness", "agy", "--json").JSON(t)
	if inst["harness"] != "antigravity" || inst["installed"] != true || inst["managed"] != true || inst["shimPath"] != shimPath {
		t.Fatalf("unexpected install result: %v", inst)
	}
	env.MustRun("routing", "shim", "install", "--harness", "antigravity", "--json")

	// 3. Symlinked PATH dir parity (/var -> /private/var simulation).
	symRoot := filepath.Join(env.Root, "var-agy-profiles")
	if err := os.Symlink(env.AgyProfilesRoot, symRoot); err != nil {
		t.Fatal(err)
	}
	symShimDir := filepath.Join(symRoot, "bin")
	onPath := env.RunWithEnv(map[string]string{
		"PATH": symShimDir + ":" + env.BinDir + ":/usr/bin:/bin",
	}, "routing", "shim", "status", "--harness", "antigravity", "--json").JSON(t)
	if onPath["installed"] != true || onPath["precedesInPath"] != true {
		t.Fatalf("expected precedesInPath=true through symlinked dir, got %v", onPath)
	}

	// 4A. Active Managed Profile dispatch via shim.
	env.MustRun("use", "--harness", "agy", "acc2", "--json")
	out, stderr, code := runExecDirect(t, filepath.Join(symShimDir, "agy"), map[string]string{
		"HOME": env.Home,
		"PATH": symShimDir + ":" + env.BinDir + ":/usr/bin:/bin",
	}, "--msg", "hello shim")
	if code != 0 {
		t.Fatalf("shim active run failed (%d)\nstdout:\n%s\nstderr:\n%s", code, out, stderr)
	}
	got := parseDump(out)
	if got["BIN"] != "real-agy" || got["AGY_CLI_FORCE_FILE_TOKEN_STORAGE"] != "1" ||
		got["HERDR_ACCOUNTS_ACCOUNT"] != "acc2" || got["ARG1"] != "--app_data_dir=agy-profiles/acc2" ||
		got["ARG2"] != "--msg" || got["ARG3"] != "hello shim" {
		t.Fatalf("shim active dispatch mismatch: %v", got)
	}

	// 4B. Manual --app_data_dir bypasses routing directly to real agy (zero herdr-accounts call).
	canaryDir := filepath.Join(env.Root, "agy-shim-canary")
	canaryLog := filepath.Join(canaryDir, "called.log")
	env.WriteFile(filepath.Join(canaryDir, "herdr-accounts"),
		"#!/bin/sh\necho CALLED >> "+canaryLog+"\nexec "+Binary(t)+" \"$@\"\n")
	if err := os.Chmod(filepath.Join(canaryDir, "herdr-accounts"), 0o755); err != nil {
		t.Fatal(err)
	}
	for _, args := range [][]string{
		{"--app_data_dir", "manual-shim", "--ok"},
		{"--app_data_dir=manual-shim", "--ok"},
		{"-app_data_dir=manual-shim", "--ok"},
	} {
		_ = os.Remove(canaryLog)
		out, stderr, code = runExecDirect(t, filepath.Join(symShimDir, "agy"), map[string]string{
			"HOME": env.Home,
			"PATH": symShimDir + ":" + canaryDir + ":" + env.BinDir + ":/usr/bin:/bin",
		}, args...)
		if code != 0 {
			t.Fatalf("shim bypass %v failed (%d)\nstdout:\n%s\nstderr:\n%s", args, code, out, stderr)
		}
		got = parseDump(out)
		if got["BIN"] != "real-agy" || got["AGY_CLI_FORCE_FILE_TOKEN_STORAGE"] != "<unset>" {
			t.Fatalf("shim bypass %v did not bypass routing: %v", args, got)
		}
		if _, err := os.Stat(canaryLog); !os.IsNotExist(err) {
			t.Fatalf("shim bypass %v must not invoke herdr-accounts", args)
		}
	}

	// 4C. Default Account fast path (zero args, pointer absent): zero herdr-accounts calls.
	env.MustRun("use", "--harness", "agy", "default", "--json")
	out, stderr, code = runExecDirect(t, filepath.Join(symShimDir, "agy"), map[string]string{
		"HOME": env.Home,
		"PATH": symShimDir + ":" + canaryDir + ":" + env.BinDir + ":/usr/bin:/bin",
	})
	if code != 0 {
		t.Fatalf("shim default fast path failed (%d)\nstdout:\n%s\nstderr:\n%s", code, out, stderr)
	}
	if got = parseDump(out); got["BIN"] != "real-agy" || got["ARGC"] != "0" || got["AGY_CLI_FORCE_FILE_TOKEN_STORAGE"] != "<unset>" {
		t.Fatalf("shim default fast path mismatch: %v", got)
	}
	if _, err := os.Stat(canaryLog); !os.IsNotExist(err) {
		t.Fatalf("shim default fast path must not invoke herdr-accounts")
	}

	// 4D. Inherited HERDR_ACCOUNTS_INJECTED_APP_DATA_DIR + default pointer unsets forced storage env.
	out, stderr, code = runExecDirect(t, filepath.Join(symShimDir, "agy"), map[string]string{
		"HOME":                                 env.Home,
		"PATH":                                 symShimDir + ":" + env.BinDir + ":/usr/bin:/bin",
		"AGY_CLI_FORCE_FILE_TOKEN_STORAGE":     "1",
		"HERDR_ACCOUNTS_INJECTED_APP_DATA_DIR": "agy-profiles/acc2",
	}, "--after-default")
	if code != 0 {
		t.Fatalf("shim inherited default failed (%d)\nstdout:\n%s\nstderr:\n%s", code, out, stderr)
	}
	if got = parseDump(out); got["AGY_CLI_FORCE_FILE_TOKEN_STORAGE"] != "<unset>" || got["HERDR_ACCOUNTS_INJECTED_APP_DATA_DIR"] != "<unset>" {
		t.Fatalf("shim should unset inherited injected env on default: %v", got)
	}

	// 4E. Non-recursion when no real agy exists on PATH.
	_, _, code = runExecDirect(t, filepath.Join(symShimDir, "agy"), map[string]string{
		"HOME": env.Home,
		"PATH": symShimDir + ":/usr/bin:/bin",
	}, "--no-real")
	if code == 0 {
		t.Fatalf("expected non-zero exit when real agy is absent")
	}

	// 4F. Fail-closed refusal when herdr-accounts is missing and when pointer is unreadable.
	agyOnlyDir := filepath.Join(env.Root, "agy-only-bin")
	if err := os.MkdirAll(agyOnlyDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(agyPath, filepath.Join(agyOnlyDir, "agy")); err != nil {
		t.Fatal(err)
	}
	env.MustRun("use", "--harness", "agy", "acc2", "--json")
	out, stderr, code = runExecDirect(t, filepath.Join(symShimDir, "agy"), map[string]string{
		"HOME": env.Home,
		"PATH": symShimDir + ":" + agyOnlyDir + ":/usr/bin:/bin",
	}, "--missing-engine")
	if code == 0 || strings.Contains(out, "BIN=") || !strings.Contains(stderr, "herdr-accounts") {
		t.Fatalf("shim with missing herdr-accounts must refuse fail-closed, got exit %d\nstdout:\n%s\nstderr:\n%s", code, out, stderr)
	}

	ptrPath := filepath.Join(env.AgyProfilesRoot, "selected")
	if err := os.Remove(ptrPath); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(ptrPath, 0o700); err != nil {
		t.Fatal(err)
	}
	out, stderr, code = runExecDirect(t, filepath.Join(symShimDir, "agy"), map[string]string{
		"HOME": env.Home,
		"PATH": symShimDir + ":" + env.BinDir + ":/usr/bin:/bin",
	}, "--unreadable-ptr")
	if code != exitPointerUnresolved || strings.Contains(out, "BIN=") {
		t.Fatalf("shim unreadable pointer must refuse with exit %d, got %d\nstdout:\n%s\nstderr:\n%s", exitPointerUnresolved, code, out, stderr)
	}
	if err := os.RemoveAll(ptrPath); err != nil {
		t.Fatal(err)
	}

	// 5. Foreign binary refusal & clean idempotent uninstall.
	foreignDir := filepath.Join(env.Root, "foreign-agy")
	foreignAgy := filepath.Join(foreignDir, "agy")
	env.WriteFile(foreignAgy, "#!/bin/sh\necho foreign\n")
	if err := os.Chmod(foreignAgy, 0o755); err != nil {
		t.Fatal(err)
	}
	rFor := env.Run("routing", "shim", "install", "--harness", "antigravity", "--dir", foreignDir, "--json")
	if rFor.Code != 2 || rFor.JSON(t)["error"].(map[string]any)["code"] != "foreign_binary" {
		t.Fatalf("expected exit 2 foreign_binary, got:\n%s", rFor)
	}

	un := env.MustRun("routing", "shim", "uninstall", "--harness", "antigravity", "--json").JSON(t)
	if un["removed"] != true || un["installed"] != false {
		t.Fatalf("unexpected uninstall result: %v", un)
	}
	if _, err := os.Lstat(shimPath); !os.IsNotExist(err) {
		t.Fatalf("expected agy shim removed, stat err=%v", err)
	}
	un2 := env.MustRun("routing", "shim", "uninstall", "--harness", "antigravity", "--json").JSON(t)
	if un2["removed"] != false || un2["installed"] != false {
		t.Fatalf("expected idempotent second uninstall, got: %v", un2)
	}
}

func TestAntigravityRoutingStatusIndependentMultiHarnessAndShadowDetection(t *testing.T) {
	env := NewEnv(t)
	env.InstallStandInClaude("exit 0")
	agyBin := env.InstallStandInAgy("exit 0")
	if err := os.Symlink(Binary(t), filepath.Join(env.BinDir, "herdr-accounts")); err != nil {
		t.Fatal(err)
	}

	clShimDir := filepath.Join(env.ProfilesRoot, "bin")
	agyShimDir := filepath.Join(env.AgyProfilesRoot, "bin")
	agyShimPath := filepath.Join(agyShimDir, "agy")

	// 1. Independent mixed modes: Claude PATH Shim + Antigravity-only shell-init in ~/.bashrc.
	env.MustRun("routing", "shim", "install", "--harness", "claude", "--json")
	env.WriteFile(filepath.Join(env.Home, ".bash_profile"), "[ -r ~/.bashrc ] && . ~/.bashrc\n")
	bashrc := filepath.Join(env.Home, ".bashrc")
	env.WriteFile(bashrc, "eval \"$(herdr-accounts routing shell-init --harness antigravity --shell bash)\"\n")

	mixedEnv := map[string]string{
		"PATH":  clShimDir + ":" + env.BinDir + ":/usr/bin:/bin",
		"SHELL": "/bin/bash",
	}
	clMixed := env.RunWithEnv(mixedEnv, "routing", "status", "--harness", "claude", "--json")
	if clMixed.Code != 0 {
		t.Fatalf("claude mixed routing status failed:\n%s", clMixed)
	}
	if cm := clMixed.JSON(t); cm["mode"] != "shim" || cm["healthy"] != true || cm["shellHookDetected"] != false || cm["shimInstalled"] != true {
		t.Fatalf("expected claude healthy shim independent of agy hook, got: %v", cm)
	}
	agyMixed := env.RunWithEnv(mixedEnv, "routing", "status", "--harness", "antigravity", "--json")
	if agyMixed.Code != 0 {
		t.Fatalf("antigravity mixed routing status failed:\n%s", agyMixed)
	}
	if am := agyMixed.JSON(t); am["mode"] != "shell-init" || am["healthy"] != true || am["shellHookDetected"] != true || am["shellHookActive"] != true || am["shimInstalled"] != false {
		t.Fatalf("expected antigravity healthy shell-init independent of claude shim, got: %v", am)
	}

	// Clean up bashrc and claude shim before testing Antigravity shim shadow detection.
	if err := os.Remove(bashrc); err != nil {
		t.Fatal(err)
	}
	env.MustRun("routing", "shim", "uninstall", "--harness", "claude", "--json")

	// 2. Reverse mixed mode: legacy Claude-only managed block + healthy Antigravity PATH Shim.
	env.MustRun("routing", "shim", "install", "--harness", "antigravity", "--json")
	legacyBlock := hookStart + "\n" +
		`[ -x "` + Binary(t) + `" ] && eval "$("` + Binary(t) + `" routing shell-init --harness claude --shell bash)"` + "\n" +
		hookEnd + "\n"
	env.WriteFile(bashrc, legacyBlock)
	revEnv := map[string]string{
		"PATH":  agyShimDir + ":" + env.BinDir + ":/usr/bin:/bin",
		"SHELL": "/bin/bash",
	}
	clRev := env.RunWithEnv(revEnv, "routing", "status", "--harness", "claude", "--json")
	if clRev.Code != 0 {
		t.Fatalf("claude reverse mixed status failed:\n%s", clRev)
	}
	if cr := clRev.JSON(t); cr["mode"] != "shell-init" || cr["healthy"] != true || cr["shellHookDetected"] != true || cr["warningCode"] != nil {
		t.Fatalf("expected claude healthy shell-init in reverse mixed mode, got: %v", cr)
	}
	agyRev := env.RunWithEnv(revEnv, "routing", "status", "--harness", "antigravity", "--json")
	if agyRev.Code != 0 {
		t.Fatalf("antigravity reverse mixed status failed:\n%s", agyRev)
	}
	if ar := agyRev.JSON(t); ar["mode"] != "shim" || ar["healthy"] != true || ar["shimInstalled"] != true ||
		ar["shellHookDetected"] != false || ar["shellHookNeedsUpgrade"] != true || ar["warningCode"] != nil {
		t.Fatalf("expected antigravity healthy shim + shellHookNeedsUpgrade in reverse mixed mode, got: %v", ar)
	}
	if err := os.Remove(bashrc); err != nil {
		t.Fatal(err)
	}

	// 2b. Antigravity PATH Shim healthy when first on PATH (no shell hook).
	rOK := env.RunWithEnv(map[string]string{
		"PATH":  agyShimDir + ":" + env.BinDir + ":/usr/bin:/bin",
		"SHELL": "/bin/bash",
	}, "routing", "status", "--harness", "antigravity", "--json")
	if rOK.Code != 0 {
		t.Fatalf("expected exit 0 for healthy agy shim:\n%s", rOK)
	}
	if okDoc := rOK.JSON(t); okDoc["mode"] != "shim" || okDoc["healthy"] != true || okDoc["shimPath"] != agyShimPath || okDoc["warningCode"] != nil {
		t.Fatalf("unexpected healthy agy shim status: %v", okDoc)
	}

	// 3. PATH shadowing via earlier PATH dir -> exit 5, shim_shadowed; status --json exits 0 with same block.
	shadowDir := filepath.Join(env.Root, "shadow-bin")
	shadowAgy := filepath.Join(shadowDir, "agy")
	env.WriteFile(shadowAgy, "#!/bin/sh\nexit 0\n")
	if err := os.Chmod(shadowAgy, 0o755); err != nil {
		t.Fatal(err)
	}
	shadowEnv := map[string]string{
		"PATH":  shadowDir + ":" + agyShimDir + ":" + env.BinDir + ":/usr/bin:/bin",
		"SHELL": "/bin/bash",
	}
	rShadow := env.RunWithEnv(shadowEnv, "routing", "status", "--harness", "antigravity", "--json")
	if rShadow.Code != 5 {
		t.Fatalf("expected exit 5 for shadowed agy shim, got:\n%s", rShadow)
	}
	if shDoc := rShadow.JSON(t); shDoc["mode"] != "shim" || shDoc["healthy"] != false || shDoc["warningCode"] != "shim_shadowed" || shDoc["resolvedCommand"] != shadowAgy {
		t.Fatalf("unexpected shadowed agy shim report: %v", shDoc)
	}

	rFullStatus := env.RunWithEnv(shadowEnv, "status", "--json")
	if rFullStatus.Code != 0 {
		t.Fatalf("status --json must exit 0 even with shadowed agy shim:\n%s", rFullStatus)
	}
	agyRouting := rFullStatus.JSON(t)["harnesses"].(map[string]any)["antigravity"].(map[string]any)["routing"].(map[string]any)
	if agyRouting["mode"] != "shim" || agyRouting["healthy"] != false || agyRouting["warningCode"] != "shim_shadowed" || agyRouting["resolvedCommand"] != shadowAgy {
		t.Fatalf("status --json antigravity routing mismatch: %v", agyRouting)
	}

	// 4. Custom non-herdr agy() function in ~/.bashrc shadows installed shim -> exit 5.
	env.WriteFile(bashrc, "agy() { command agy \"$@\"; }\n")
	rFn := env.RunWithEnv(map[string]string{
		"PATH":  agyShimDir + ":" + env.BinDir + ":/usr/bin:/bin",
		"SHELL": "/bin/bash",
	}, "routing", "status", "--harness", "antigravity", "--json")
	if rFn.Code != 5 {
		t.Fatalf("expected exit 5 when custom agy() shadows shim:\n%s", rFn)
	}
	if fnDoc := rFn.JSON(t); fnDoc["warningCode"] != "shim_shadowed" || fnDoc["resolvedCommand"] != "function: agy" {
		t.Fatalf("expected function: agy shadow report, got: %v", fnDoc)
	}
	if err := os.Remove(bashrc); err != nil {
		t.Fatal(err)
	}

	// 5. Unresolved Active Pointer surfaces pointer_unresolved cleanly.
	env.MustRun("routing", "shim", "uninstall", "--harness", "antigravity", "--json")
	env.WriteFile(filepath.Join(env.AgyProfilesRoot, "selected"), "missing-account\n")
	rPtr := env.RunWithEnv(map[string]string{
		"PATH":  env.BinDir + ":/usr/bin:/bin",
		"SHELL": "/bin/bash",
	}, "routing", "status", "--harness", "antigravity", "--json")
	if rPtr.Code != 0 {
		t.Fatalf("expected exit 0 for explicit-only unresolved pointer:\n%s", rPtr)
	}
	if pw := rPtr.JSON(t); pw["mode"] != "explicit-only" || pw["healthy"] != true || pw["activeAccount"] != "" ||
		pw["warningCode"] != "pointer_unresolved" || pw["resolvedCommand"] != agyBin {
		t.Fatalf("unexpected pointer_unresolved routing status: %v", pw)
	}
}
