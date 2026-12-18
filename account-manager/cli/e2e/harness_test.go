package e2e

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"testing"
	"time"
)

var (
	buildOnce sync.Once
	builtBin  string
	buildErr  error
)

// Binary compiles herdr-accounts once per test process (CGO_ENABLED=0) and returns its path.
func Binary(t testing.TB) string {
	t.Helper()
	buildOnce.Do(func() {
		_, file, _, _ := runtime.Caller(0)
		moduleRoot := filepath.Join(filepath.Dir(file), "..")
		dir, err := os.MkdirTemp("", "herdr-accounts-bin-")
		if err != nil {
			buildErr = err
			return
		}
		builtBin = filepath.Join(dir, "herdr-accounts")
		cmd := exec.Command("go", "build", "-o", builtBin, "./cmd/herdr-accounts")
		cmd.Dir = moduleRoot
		cmd.Env = append(os.Environ(), "CGO_ENABLED=0")
		if out, err := cmd.CombinedOutput(); err != nil {
			buildErr = fmt.Errorf("go build: %v\n%s", err, out)
			return
		}
	})
	if buildErr != nil {
		t.Fatalf("build herdr-accounts: %v", buildErr)
	}
	return builtBin
}

// Env represents an isolated fake Machine with its own HOME, ~/.claude,
// ~/.claude-profiles, and stand-in PATH binaries.
type Env struct {
	t               testing.TB
	Root            string
	Home            string
	DefaultHome     string
	DefaultState    string
	ProfilesRoot    string
	AgyDefaultHome  string
	AgyProfilesRoot string
	BinDir          string
	ExtraEnv        map[string]string
	// GatewayURL is the stand-in Magpie gateway's address (see StartGateway).
	GatewayURL string
	gateway    net.Listener
}

// NewEnv creates a fresh isolated Machine environment in t.TempDir().
func NewEnv(t testing.TB) *Env {
	t.Helper()
	Binary(t)
	root := t.TempDir()
	// Resolve symlinks on TempDir (e.g. /var -> /private/var on macOS) for deterministic assertions.
	if resolved, err := filepath.EvalSymlinks(root); err == nil {
		root = resolved
	}
	home := filepath.Join(root, "home")
	binDir := filepath.Join(root, "bin")
	for _, d := range []string{home, binDir} {
		if err := os.MkdirAll(d, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	return &Env{
		t:               t,
		Root:            root,
		Home:            home,
		DefaultHome:     filepath.Join(home, ".claude"),
		DefaultState:    filepath.Join(home, ".claude.json"),
		ProfilesRoot:    filepath.Join(home, ".claude-profiles"),
		AgyDefaultHome:  filepath.Join(home, ".gemini", "antigravity-cli"),
		AgyProfilesRoot: filepath.Join(home, ".gemini", "agy-profiles"),
		BinDir:          binDir,
		ExtraEnv:        map[string]string{},
	}
}

// InstallStandInClaude places an executable stand-in "claude" script in e.BinDir.
func (e *Env) InstallStandInClaude(script string) string {
	e.t.Helper()
	p := filepath.Join(e.BinDir, "claude")
	body := "#!/bin/sh\n" + script + "\n"
	if err := os.WriteFile(p, []byte(body), 0o755); err != nil {
		e.t.Fatal(err)
	}
	return p
}

// InstallStandInAgy places an executable stand-in "agy" script in e.BinDir
// carrying the Fail-Closed compatibility markers (AGY_CLI_FORCE_FILE_TOKEN_STORAGE
// and app_data_dir).
func (e *Env) InstallStandInAgy(script string) string {
	e.t.Helper()
	p := filepath.Join(e.BinDir, "agy")
	body := "#!/bin/sh\n# compat markers: AGY_CLI_FORCE_FILE_TOKEN_STORAGE app_data_dir\n" + script + "\n"
	if err := os.WriteFile(p, []byte(body), 0o755); err != nil {
		e.t.Fatal(err)
	}
	return p
}

// InstallIncompatibleStandInAgy places an executable stand-in "agy" script in
// e.BinDir that omits the Fail-Closed compatibility markers.
func (e *Env) InstallIncompatibleStandInAgy(script string) string {
	e.t.Helper()
	p := filepath.Join(e.BinDir, "agy")
	body := "#!/bin/sh\n" + script + "\n"
	if err := os.WriteFile(p, []byte(body), 0o755); err != nil {
		e.t.Fatal(err)
	}
	return p
}

// StartLiveAgyProcess launches the stand-in "agy" binary in e.BinDir with args
// and isolated HOME=e.Home, returning its PID and cleaning it up when the test ends.
func (e *Env) StartLiveAgyProcess(args ...string) int {
	e.t.Helper()
	agyBin := filepath.Join(e.BinDir, "agy")
	cmd := exec.Command(agyBin, args...)
	cmd.Dir = e.Home
	cmd.Env = []string{
		"HOME=" + e.Home,
		"PATH=" + e.BinDir + ":/usr/bin:/bin",
		"SHELL=/bin/bash",
		"LANG=C",
	}
	if err := cmd.Start(); err != nil {
		e.t.Fatalf("start live agy %v: %v", args, err)
	}
	e.t.Cleanup(func() {
		if cmd.Process != nil {
			_ = cmd.Process.Kill()
			_ = cmd.Wait()
		}
	})
	return cmd.Process.Pid
}

// WriteFile writes content to path, creating parent directories.
func (e *Env) WriteFile(path, content string) {
	e.t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		e.t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(content), 0o600); err != nil {
		e.t.Fatal(err)
	}
}

// ReadFile reads path and fails the test if unreadable.
func (e *Env) ReadFile(path string) string {
	e.t.Helper()
	b, err := os.ReadFile(path)
	if err != nil {
		e.t.Fatalf("read %s: %v", path, err)
	}
	return string(b)
}

// Result holds stdout, stderr, and exit code from one herdr-accounts invocation.
type Result struct {
	Args   []string
	Stdout string
	Stderr string
	Code   int
}

func (r Result) String() string {
	return fmt.Sprintf("herdr-accounts %s\nexit %d\nstdout:\n%s\nstderr:\n%s",
		strings.Join(r.Args, " "), r.Code, r.Stdout, r.Stderr)
}

// JSON decodes stdout as one JSON object.
func (r Result) JSON(t testing.TB) map[string]any {
	t.Helper()
	var m map[string]any
	if err := json.Unmarshal([]byte(r.Stdout), &m); err != nil {
		t.Fatalf("stdout is not valid JSON: %v\n%s", err, r)
	}
	return m
}

// Run executes herdr-accounts with an isolated environment.
func (e *Env) Run(args ...string) Result {
	e.t.Helper()
	return e.RunWithEnv(nil, args...)
}

// RunWithEnv executes herdr-accounts with additional per-call environment overrides.
func (e *Env) RunWithEnv(extra map[string]string, args ...string) Result {
	e.t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()

	envMap := map[string]string{
		"HOME":                              e.Home,
		"PATH":                              e.BinDir + ":/usr/bin:/bin",
		"SHELL":                             "/bin/bash",
		"LANG":                              "C",
		"HERDR_ACCOUNTS_NO_SYSTEM_FALLBACK": "1",
	}
	for k, v := range e.ExtraEnv {
		envMap[k] = v
	}
	for k, v := range extra {
		envMap[k] = v
	}
	envSlice := make([]string, 0, len(envMap))
	for k, v := range envMap {
		envSlice = append(envSlice, k+"="+v)
	}

	cmd := exec.CommandContext(ctx, builtBin, args...)
	cmd.Dir = e.Home
	cmd.Env = envSlice
	var stdout, stderr bytes.Buffer
	cmd.Stdout, cmd.Stderr = &stdout, &stderr
	err := cmd.Run()
	if ctx.Err() != nil {
		e.t.Fatalf("herdr-accounts %v timed out\nstdout:\n%s\nstderr:\n%s", args, stdout.String(), stderr.String())
	}
	code := 0
	if exitErr, ok := err.(*exec.ExitError); ok {
		code = exitErr.ExitCode()
	} else if err != nil {
		e.t.Fatalf("exec herdr-accounts: %v", err)
	}
	return Result{Args: args, Stdout: stdout.String(), Stderr: stderr.String(), Code: code}
}

// MustRun executes herdr-accounts and fails the test if exit code != 0.
func (e *Env) MustRun(args ...string) Result {
	e.t.Helper()
	r := e.Run(args...)
	if r.Code != 0 {
		e.t.Fatalf("expected exit 0\n%s", r)
	}
	return r
}

// StartLiveProcess spawns a real background sleep child process that stays alive
// until t.Cleanup kills and reaps it, returning its real OS PID.
func (e *Env) StartLiveProcess() int {
	e.t.Helper()
	cmd := exec.Command("sleep", "60")
	if err := cmd.Start(); err != nil {
		e.t.Fatalf("start sleep: %v", err)
	}
	e.t.Cleanup(func() {
		if cmd.Process != nil {
			_ = cmd.Process.Kill()
			_ = cmd.Wait()
		}
	})
	return cmd.Process.Pid
}

// SnapshotDir captures relative file paths -> contents (and symlink targets) for asserting
// that the Default Account is never mutated byte-for-byte.
func SnapshotDir(t testing.TB, dir string) map[string]string {
	t.Helper()
	snap := map[string]string{}
	if _, err := os.Stat(dir); os.IsNotExist(err) {
		return snap
	}
	err := filepath.Walk(dir, func(path string, info os.FileInfo, err error) error {
		if err != nil {
			return err
		}
		rel, err := filepath.Rel(dir, path)
		if err != nil {
			return err
		}
		linfo, err := os.Lstat(path)
		if err != nil {
			return err
		}
		if linfo.Mode()&os.ModeSymlink != 0 {
			target, err := os.Readlink(path)
			if err != nil {
				return err
			}
			snap[rel] = "symlink:" + target
			return nil
		}
		if linfo.IsDir() {
			snap[rel] = "dir"
			return nil
		}
		b, err := os.ReadFile(path)
		if err != nil {
			return err
		}
		snap[rel] = "file:" + string(b)
		return nil
	})
	if err != nil {
		t.Fatalf("snapshot %s: %v", dir, err)
	}
	return snap
}
