package e2e

import (
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

// Review A3: the Shell Hook and the PATH Shim never fall back to plain
// claude for a non-empty Active Pointer. With herdr-accounts missing they
// refuse and say how to fix it; an Active Pointer file that exists but cannot
// be read is unresolved (the engine refuses with exit 6), not empty.

const routedStandIn = `printf 'BIN=real\n'`

func TestShellHookRefusesWhenItCannotRouteTheActivePointer(t *testing.T) {
	env := NewEnv(t)
	claudePath := env.InstallStandInClaude(routedStandIn)
	env.MustRun("create", "acc2", "--json")
	snippetFor := func(sh string) string {
		return env.MustRun("routing", "shell-init", "--shell", sh).Stdout
	}

	// A PATH holding claude but no herdr-accounts (and nothing in ~/.local/bin).
	claudeOnly := filepath.Join(env.Root, "claude-only")
	if err := os.MkdirAll(claudeOnly, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(claudePath, filepath.Join(claudeOnly, "claude")); err != nil {
		t.Fatal(err)
	}
	withEngine := filepath.Join(env.Root, "with-engine")
	if err := os.MkdirAll(withEngine, 0o755); err != nil {
		t.Fatal(err)
	}
	for name, target := range map[string]string{"claude": claudePath, "herdr-accounts": Binary(t)} {
		if err := os.Symlink(target, filepath.Join(withEngine, name)); err != nil {
			t.Fatal(err)
		}
	}

	type shell struct{ name, bin string }
	shells := []shell{{"bash", "/bin/bash"}}
	if zshBin, err := exec.LookPath("zsh"); err == nil {
		shells = append(shells, shell{"zsh", zshBin})
	}
	if fishBin, err := exec.LookPath("fish"); err == nil {
		shells = append(shells, shell{"fish", fishBin})
	}
	pointer := filepath.Join(env.ProfilesRoot, "selected")
	for _, sh := range shells {
		t.Run(sh.name, func(t *testing.T) {
			snippetPath := filepath.Join(env.Root, "hook-"+sh.name)
			env.WriteFile(snippetPath, snippetFor(sh.name))
			script := "source " + snippetPath + "\nclaude --hi\n"
			base := map[string]string{"HOME": env.Home, "SHELL": sh.bin, "LANG": "C"}

			// Missing executable with a non-empty pointer: refuse, never plain claude.
			env.MustRun("use", "acc2", "--json")
			base["PATH"] = claudeOnly + ":/usr/bin:/bin"
			out, stderr, code := runShellCmd(t, sh.bin, base, env.Home, script)
			if code == 0 || strings.Contains(out, "BIN=") {
				t.Fatalf("missing herdr-accounts must refuse, got exit %d\nstdout:\n%s\nstderr:\n%s", code, out, stderr)
			}
			if !strings.Contains(stderr, "herdr-accounts") || !strings.Contains(stderr, "command claude") {
				t.Fatalf("refusal must say how to fix it, got:\n%s", stderr)
			}

			// The empty-pointer fast path still needs no executable.
			env.MustRun("use", "default", "--json")
			out, stderr, code = runShellCmd(t, sh.bin, base, env.Home, script)
			if code != 0 || !strings.Contains(out, "BIN=real") {
				t.Fatalf("fast path broke: exit %d\nstdout:\n%s\nstderr:\n%s", code, out, stderr)
			}

			// An unreadable pointer (here: a directory) is unresolved, not empty.
			if err := os.MkdirAll(pointer, 0o700); err != nil {
				t.Fatal(err)
			}
			defer os.RemoveAll(pointer)
			base["PATH"] = withEngine + ":/usr/bin:/bin"
			out, stderr, code = runShellCmd(t, sh.bin, base, env.Home, script)
			if code != exitPointerUnresolved || strings.Contains(out, "BIN=") {
				t.Fatalf("unreadable pointer should refuse with exit %d, got %d\nstdout:\n%s\nstderr:\n%s", exitPointerUnresolved, code, out, stderr)
			}
		})
	}
}

func TestPathShimTreatsAnUnreadablePointerAsUnresolved(t *testing.T) {
	env := NewEnv(t)
	env.InstallStandInClaude(routedStandIn)
	if err := os.Symlink(Binary(t), filepath.Join(env.BinDir, "herdr-accounts")); err != nil {
		t.Fatal(err)
	}
	env.MustRun("routing", "shim", "install", "--json")
	shimDir := filepath.Join(env.ProfilesRoot, "bin")
	if err := os.MkdirAll(filepath.Join(env.ProfilesRoot, "selected"), 0o700); err != nil {
		t.Fatal(err)
	}
	out, stderr, code := runExecDirect(t, filepath.Join(shimDir, "claude"), map[string]string{
		"HOME": env.Home, "PATH": shimDir + ":" + env.BinDir + ":/usr/bin:/bin", "LANG": "C",
	}, "--hi")
	if code != exitPointerUnresolved || strings.Contains(out, "BIN=") {
		t.Fatalf("unreadable pointer should refuse with exit %d, got %d\nstdout:\n%s\nstderr:\n%s", exitPointerUnresolved, code, out, stderr)
	}
}
