package e2e_test

import (
	"bytes"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"syscall"
	"testing"
	"time"
)

var (
	buildOnce sync.Once
	binDir    string
	binV1     string
	binV2     string
	buildErr  error
)

// The test binaries are built once per package run; remove them when it ends.
func TestMain(m *testing.M) {
	code := m.Run()
	if binDir != "" {
		_ = os.RemoveAll(binDir)
	}
	os.Exit(code)
}

func binaries(t testing.TB) (string, string) {
	t.Helper()
	buildOnce.Do(func() {
		_, file, _, _ := runtime.Caller(0)
		moduleRoot := filepath.Join(filepath.Dir(file), "..")
		dir, err := os.MkdirTemp("", "herdr-agy-resume-e2e-")
		if err != nil {
			buildErr = err
			return
		}
		binDir = dir
		binV1 = filepath.Join(dir, "herdr-agy-resume-v1")
		binV2 = filepath.Join(dir, "herdr-agy-resume-v2")

		for _, item := range []struct {
			out string
			ver string
		}{
			{binV1, "0.1.0"},
			{binV2, "0.2.0"},
		} {
			cmd := exec.Command("go", "build", "-ldflags", "-X main.version="+item.ver, "-o", item.out, "./cmd/herdr-agy-resume")
			cmd.Dir = moduleRoot
			cmd.Env = append(os.Environ(), "CGO_ENABLED=0")
			if out, err := cmd.CombinedOutput(); err != nil {
				buildErr = fmt.Errorf("go build (%s): %v\n%s", item.ver, err, out)
				return
			}
		}
	})
	if buildErr != nil {
		t.Fatalf("build test binaries: %v", buildErr)
	}
	return binV1, binV2
}

type envHarness struct {
	t          *testing.T
	root       string
	home       string
	statePath  string
	clockFile  string
	hcTermsDir string
	hcLogPath  string
	hcBin      string
}

func newHarness(t *testing.T, initialNow time.Time) *envHarness {
	t.Helper()
	root := t.TempDir()
	h := &envHarness{
		t:          t,
		root:       root,
		home:       filepath.Join(root, "home"),
		statePath:  filepath.Join(root, "home", ".config", "herdr-core", "herdr-works-agy-auto-resume.json"),
		clockFile:  filepath.Join(root, "clock.txt"),
		hcTermsDir: filepath.Join(root, "hc-terms"),
		hcLogPath:  filepath.Join(root, "hc-calls.log"),
		hcBin:      filepath.Join(root, "bin", "hc"),
	}
	for _, d := range []string{h.home, filepath.Dir(h.statePath), h.hcTermsDir, filepath.Dir(h.hcBin)} {
		if err := os.MkdirAll(d, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	h.SetClock(initialNow)
	h.installFakeHC()
	return h
}

func (h *envHarness) SetClock(ts time.Time) {
	h.t.Helper()
	if err := os.WriteFile(h.clockFile, []byte(ts.UTC().Format(time.RFC3339Nano)+"\n"), 0o600); err != nil {
		h.t.Fatal(err)
	}
}

func (h *envHarness) SetTerminal(addr string, payload map[string]any) {
	h.t.Helper()
	data, err := json.Marshal(payload)
	if err != nil {
		h.t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(h.hcTermsDir, addr+".json"), data, 0o600); err != nil {
		h.t.Fatal(err)
	}
}

func (h *envHarness) installFakeHC() {
	h.t.Helper()
	script := fmt.Sprintf(`#!/bin/sh
set -eu
printf '%%s\n' "$*" >> %q
cmd="${1:-}"
addr="${2:-}"
case "$cmd" in
  get)
    f=%q/"$addr.json"
    if [ ! -f "$f" ]; then
      echo "terminal not found: $addr" >&2
      exit 1
    fi
    cat "$f"
    exit 0
    ;;
  send)
    exit 0
    ;;
  *)
    echo "unsupported fake hc command: $*" >&2
    exit 1
    ;;
esac
`, h.hcLogPath, h.hcTermsDir)
	if err := os.WriteFile(h.hcBin, []byte(script), 0o755); err != nil {
		h.t.Fatal(err)
	}
}

func (h *envHarness) baseEnv(extra map[string]string) []string {
	env := []string{
		"HOME=" + h.home,
		"PATH=" + filepath.Dir(h.hcBin) + ":/usr/bin:/bin",
		"HERDR_HC_BIN=" + h.hcBin,
		"HERDR_AGY_RESUME_CLOCK_FILE=" + h.clockFile,
		"HERDR_AGY_RESUME_WAKE_SETTLE=50ms",
	}
	for k, v := range extra {
		env = append(env, k+"="+v)
	}
	return env
}

func (h *envHarness) run(bin string, stdin string, extraEnv map[string]string, args ...string) (int, string, string) {
	h.t.Helper()
	cmd := exec.Command(bin, args...)
	cmd.Env = h.baseEnv(extraEnv)
	if stdin != "" {
		cmd.Stdin = strings.NewReader(stdin)
	}
	var stdout, stderr bytes.Buffer
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr
	err := cmd.Run()
	code := 0
	if err != nil {
		if ee, ok := err.(*exec.ExitError); ok {
			code = ee.ExitCode()
		} else {
			h.t.Fatalf("exec %v: %v", args, err)
		}
	}
	return code, stdout.String(), stderr.String()
}

func (h *envHarness) startDaemon(bin string) (stop func()) {
	h.t.Helper()
	cmd := exec.Command(bin, "daemon", "run", "--tick", "20ms")
	cmd.Env = h.baseEnv(map[string]string{"HERDR_AGY_RESUME_SERVICE": "detached"})
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	if err := cmd.Start(); err != nil {
		h.t.Fatalf("start daemon: %v", err)
	}

	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		st := h.statusJSON(bin)
		if st.Daemon.Running && st.Daemon.PID == cmd.Process.Pid {
			break
		}
		time.Sleep(20 * time.Millisecond)
	}
	if st := h.statusJSON(bin); !st.Daemon.Running {
		_ = cmd.Process.Kill()
		_ = cmd.Wait()
		h.t.Fatalf("daemon never became ready; stderr=%q", stderr.String())
	}

	return stopWithTest(h.t, cmd)
}

// stopWithTest returns an idempotent stop for a started daemon and registers it with t.Cleanup,
// so every daemon is gone before t.TempDir() removes its home, even after a restart reassigns
// the variable a `defer stop()` captured.
func stopWithTest(t *testing.T, cmd *exec.Cmd) func() {
	var once sync.Once
	stop := func() {
		once.Do(func() {
			_ = cmd.Process.Signal(syscall.SIGTERM)
			done := make(chan error, 1)
			go func() { done <- cmd.Wait() }()
			select {
			case <-done:
			case <-time.After(3 * time.Second):
				_ = cmd.Process.Kill()
				<-done
			}
		})
	}
	t.Cleanup(stop)
	return stop
}

// A daemon that outlives its test keeps writing under the test's home while t.TempDir()
// removes it, which fails the test at cleanup ("directory not empty").
func TestStartedDaemonsStopWhenTheirTestEnds(t *testing.T) {
	v1, _ := binaries(t)
	var pids []int
	t.Run("restart", func(t *testing.T) {
		h := newHarness(t, time.Date(2026, 12, 10, 10, 0, 0, 0, time.UTC))
		stopDaemon := h.startDaemon(v1)
		pids = append(pids, h.statusJSON(v1).Daemon.PID)
		stopDaemon()
		h.startDaemon(v1)
		pids = append(pids, h.statusJSON(v1).Daemon.PID)
	})
	for _, pid := range pids {
		if syscall.Kill(pid, 0) == nil {
			t.Errorf("daemon %d still running after its test ended", pid)
			_ = syscall.Kill(pid, syscall.SIGKILL)
		}
	}
}

func (h *envHarness) hcCalls() []string {
	raw, err := os.ReadFile(h.hcLogPath)
	if err != nil {
		return nil
	}
	trimmed := strings.TrimSpace(string(raw))
	if trimmed == "" {
		return nil
	}
	return strings.Split(trimmed, "\n")
}

func (h *envHarness) sendCalls() []string {
	var out []string
	for _, line := range h.hcCalls() {
		if strings.HasPrefix(line, "send ") {
			out = append(out, line)
		}
	}
	return out
}

type statusPayload struct {
	OK              bool   `json:"ok"`
	Version         string `json:"version"`
	ProtocolVersion int    `json:"protocolVersion"`
	Enabled         bool   `json:"enabled"`
	Daemon          struct {
		Running         bool   `json:"running"`
		PID             int    `json:"pid"`
		Version         string `json:"version"`
		ProtocolVersion int    `json:"protocolVersion"`
		RestartRequired bool   `json:"restartRequired"`
		Service         string `json:"service"`
	} `json:"daemon"`
	Hook struct {
		Installed bool `json:"installed"`
	} `json:"hook"`
	Queue []struct {
		TerminalID     string    `json:"terminalId"`
		ConversationID string    `json:"conversationId"`
		Title          string    `json:"title"`
		CWD            string    `json:"cwd"`
		Model          string    `json:"model"`
		TimingSource   string    `json:"timingSource"`
		ResumeAt       time.Time `json:"resumeAt"`
		Turn           int       `json:"turn"`
	} `json:"queue"`
}

func (h *envHarness) statusJSON(bin string) statusPayload {
	h.t.Helper()
	code, stdout, stderr := h.run(bin, "", nil, "status", "--json")
	if code != 0 {
		h.t.Fatalf("status --json failed (%d): stdout=%q stderr=%q", code, stdout, stderr)
	}
	var st statusPayload
	if err := json.Unmarshal([]byte(stdout), &st); err != nil {
		h.t.Fatalf("parse status json: %v (%q)", err, stdout)
	}
	return st
}

func liveTerminal(addr string, turn int, fgName, statusState, termState string) map[string]any {
	return map[string]any{
		"address": addr,
		"cwd":     "/Users/alice/projects/my-app",
		"title":   "my-app",
		"state":   termState,
		"turn":    turn,
		"labels":  map[string]any{"where": "my-app / Antigravity"},
		"foreground": map[string]any{
			"name": fgName,
			"argv": []string{fgName},
			"cwd":  "/Users/alice/projects/my-app",
			"pid":  5150,
		},
		"status": map[string]any{
			"app":   "antigravity",
			"state": statusState,
		},
	}
}

func TestE2EHookToDispatchLoopAndVersionSkew(t *testing.T) {
	v1, v2 := binaries(t)
	t0 := time.Date(2026, 12, 10, 10, 0, 0, 0, time.UTC)
	h := newHarness(t, t0)
	h.SetTerminal("t80", liveTerminal("t80", 12, "agy", "done", "live"))

	// Install a hooks.json entry so status reports hook.installed == true.
	hooksPath := filepath.Join(h.home, ".gemini", "config", "hooks.json")
	if err := os.MkdirAll(filepath.Dir(hooksPath), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(hooksPath, []byte(`{"herdr-agy-resume":{"Stop":[{"type":"command","command":"herdr-agy-resume hook stop"}]}}`), 0o600); err != nil {
		t.Fatal(err)
	}

	stopDaemon := h.startDaemon(v1)
	defer stopDaemon()

	// Deliver timed 429 Stop Hook payload.
	hookStdin := `{
		"conversationId": "",
		"modelName": "gemini-4-neon-high",
		"cwd": "/Users/alice/projects/my-app",
		"terminationReason": "ERROR",
		"error": "HTTP 429 RESOURCE_EXHAUSTED: You have exhausted your capacity. Resets in 2h20m2s."
	}`
	code, stdout, stderr := h.run(v1, hookStdin, map[string]string{
		"HC_TERMINAL_ID":              "t80",
		"ANTIGRAVITY_CONVERSATION_ID": "conv-e2e-1",
	}, "hook", "stop")
	if code != 0 || strings.TrimSpace(stdout) != "{}" {
		t.Fatalf("hook stop = (%d, %q, %q), want (0, {})", code, stdout, stderr)
	}

	// Verify state file permissions (0600).
	info, err := os.Stat(h.statePath)
	if err != nil {
		t.Fatalf("stat state file: %v", err)
	}
	if perm := info.Mode().Perm(); perm != 0o600 {
		t.Fatalf("state file perm = %04o, want 0600", perm)
	}

	// Verify status --json with same binary (v1): restartRequired == false.
	st1 := h.statusJSON(v1)
	if !st1.OK || !st1.Enabled || st1.Version != "0.1.0" || st1.ProtocolVersion != 1 || !st1.Hook.Installed {
		t.Fatalf("unexpected v1 status: %+v", st1)
	}
	if !st1.Daemon.Running || st1.Daemon.Version != "0.1.0" || st1.Daemon.ProtocolVersion != 1 || st1.Daemon.RestartRequired {
		t.Fatalf("unexpected v1 daemon status: %+v", st1.Daemon)
	}
	wantResumeAt := t0.Add(2*time.Hour + 20*time.Minute + 2*time.Second + 20*time.Second)
	if len(st1.Queue) != 1 || st1.Queue[0].TerminalID != "t80" || st1.Queue[0].ConversationID != "conv-e2e-1" || !st1.Queue[0].ResumeAt.Equal(wantResumeAt) {
		t.Fatalf("unexpected queue: %+v", st1.Queue)
	}

	// Query status --json with upgraded binary (v2): restartRequired == true!
	st2 := h.statusJSON(v2)
	if st2.Version != "0.2.0" || !st2.Daemon.Running || st2.Daemon.Version != "0.1.0" || !st2.Daemon.RestartRequired {
		t.Fatalf("expected restartRequired=true on v2 CLI vs v1 daemon, got %+v", st2)
	}

	// Verify persistence across daemon restart.
	stopDaemon()
	stopDaemon = h.startDaemon(v1)

	// 1 second before resumeAt -> must NOT send yet.
	h.SetClock(wantResumeAt.Add(-1 * time.Second))
	time.Sleep(80 * time.Millisecond)
	if sends := h.sendCalls(); len(sends) != 0 {
		t.Fatalf("dispatched before resumeAt: %v", sends)
	}

	// Advance clock to resumeAt -> daemon runs Pre-Send Gate and calls `hc send t80 continue`.
	h.SetClock(wantResumeAt)
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		if len(h.sendCalls()) == 1 && len(h.statusJSON(v1).Queue) == 0 {
			break
		}
		time.Sleep(25 * time.Millisecond)
	}

	sends := h.sendCalls()
	if len(sends) != 1 || sends[0] != "send t80 continue" {
		t.Fatalf("send calls = %v, want [send t80 continue] (without --if or --force)", sends)
	}
	if q := h.statusJSON(v1).Queue; len(q) != 0 {
		t.Fatalf("queue not empty after dispatch: %+v", q)
	}
}

func TestE2EPreSendGateRejections(t *testing.T) {
	v1, _ := binaries(t)
	t0 := time.Date(2026, 12, 10, 10, 0, 0, 0, time.UTC)

	cases := []struct {
		name       string
		atDispatch map[string]any
	}{
		{"working", liveTerminal("t80", 5, "agy", "working", "live")},
		{"blocked", liveTerminal("t80", 5, "agy", "blocked", "live")},
		{"shell_foreground", liveTerminal("t80", 5, "zsh", "idle", "live")},
		{"finished_terminal", liveTerminal("t80", 5, "agy", "idle", "finished")},
		{"turn_advanced", liveTerminal("t80", 6, "agy", "idle", "live")},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			h := newHarness(t, t0)
			h.SetTerminal("t80", liveTerminal("t80", 5, "agy", "idle", "live"))

			hookStdin := `{"terminationReason":"ERROR","error":"HTTP 429 RESOURCE_EXHAUSTED: Your quota will reset after 30s"}`
			code, out, _ := h.run(v1, hookStdin, map[string]string{"HC_TERMINAL_ID": "t80"}, "hook", "stop")
			if code != 0 || strings.TrimSpace(out) != "{}" {
				t.Fatalf("hook stop failed: %d %q", code, out)
			}
			if len(h.statusJSON(v1).Queue) != 1 {
				t.Fatalf("expected 1 queued entry")
			}

			// Mutate live terminal state before resumeAt arrives.
			h.SetTerminal("t80", tc.atDispatch)
			h.SetClock(t0.Add(60 * time.Second))

			stopDaemon := h.startDaemon(v1)
			defer stopDaemon()

			deadline := time.Now().Add(2 * time.Second)
			for time.Now().Before(deadline) {
				if len(h.statusJSON(v1).Queue) == 0 {
					break
				}
				time.Sleep(25 * time.Millisecond)
			}

			if len(h.statusJSON(v1).Queue) != 0 {
				t.Fatalf("expected rejected entry removed from queue")
			}
			if sends := h.sendCalls(); len(sends) != 0 {
				t.Fatalf("Pre-Send Gate leaked hc send for %s: %v", tc.name, sends)
			}
		})
	}
}

func TestE2EExcludedErrorsDisableAndIncidentCancel(t *testing.T) {
	v1, _ := binaries(t)
	t0 := time.Date(2026, 12, 10, 10, 0, 0, 0, time.UTC)
	h := newHarness(t, t0)
	h.SetTerminal("t80", liveTerminal("t80", 5, "agy", "idle", "live"))
	h.SetTerminal("t81", liveTerminal("t81", 2, "agy", "idle", "live"))

	// Excluded stops and malformed stdin all exit 0 with {} and enqueue nothing.
	ignored := []string{
		`{not-json`,
		`{"terminationReason":"NO_TOOL_CALL","error":""}`,
		`{"terminationReason":"USER_CANCELED","error":"canceled"}`,
		`{"terminationReason":"MAX_INVOCATIONS","error":"max"}`,
		`{"terminationReason":"MAX_TOKEN_BUDGET_EXCEEDED","error":"budget"}`,
		`{"terminationReason":"ERROR","error":"HTTP 403 PERMISSION_DENIED: Verify your account to continue"}`,
		`{"terminationReason":"ERROR","error":"HTTP 404 NOT_FOUND"}`,
	}
	for _, payload := range ignored {
		code, out, _ := h.run(v1, payload, map[string]string{"HC_TERMINAL_ID": "t80"}, "hook", "stop")
		if code != 0 || strings.TrimSpace(out) != "{}" {
			t.Fatalf("ignored payload %q -> (%d, %q)", payload, code, out)
		}
	}
	if len(h.statusJSON(v1).Queue) != 0 {
		t.Fatalf("expected empty queue after ignored payloads")
	}

	// Enqueue both terminals, then disable Host Toggle -> immediately clears queue.
	timed := `{"terminationReason":"ERROR","error":"HTTP 429 RESOURCE_EXHAUSTED: Resets in 10m"}`
	h.run(v1, timed, map[string]string{"HC_TERMINAL_ID": "t80"}, "hook", "stop")
	h.run(v1, timed, map[string]string{"HC_TERMINAL_ID": "t81"}, "hook", "stop")
	if len(h.statusJSON(v1).Queue) != 2 {
		t.Fatalf("expected 2 queued entries")
	}

	code, out, _ := h.run(v1, "", nil, "disable", "--json")
	if code != 0 {
		t.Fatalf("disable failed: %d %q", code, out)
	}
	var dis struct {
		Enabled bool  `json:"enabled"`
		Cleared int   `json:"cleared"`
		Queue   []any `json:"queue"`
	}
	if err := json.Unmarshal([]byte(out), &dis); err != nil {
		t.Fatal(err)
	}
	if dis.Enabled || dis.Cleared != 2 || len(dis.Queue) != 0 {
		t.Fatalf("unexpected disable response: %+v", dis)
	}

	// While disabled, new stops are ignored.
	h.run(v1, timed, map[string]string{"HC_TERMINAL_ID": "t80"}, "hook", "stop")
	if len(h.statusJSON(v1).Queue) != 0 {
		t.Fatalf("enqueued while Host Toggle disabled")
	}

	// Re-enable: re-delivering the previously cleared turn 5 incident MUST NOT resurrect it.
	code, _, _ = h.run(v1, "", nil, "enable", "--json")
	if code != 0 {
		t.Fatalf("enable failed")
	}
	h.run(v1, timed, map[string]string{"HC_TERMINAL_ID": "t80"}, "hook", "stop")
	if len(h.statusJSON(v1).Queue) != 0 {
		t.Fatalf("expected cleared turn 5 incident NOT resurrected after OFF -> ON")
	}

	// New stop after re-enable (turn 6) enqueues cleanly.
	h.SetTerminal("t80", liveTerminal("t80", 6, "agy", "idle", "live"))
	h.run(v1, timed, map[string]string{"HC_TERMINAL_ID": "t80"}, "hook", "stop")
	if len(h.statusJSON(v1).Queue) != 1 {
		t.Fatalf("expected t80 queued at turn 6 after enable")
	}

	// Cancel t80 Incident -> cancels current Incident, ignores duplicate of turn 6, allows turn 7.
	code, out, _ = h.run(v1, "", nil, "cancel", "t80", "--json")
	if code != 0 {
		t.Fatalf("cancel failed: %d %q", code, out)
	}
	var can struct {
		OK         bool   `json:"ok"`
		TerminalID string `json:"terminalId"`
		Cancelled  bool   `json:"cancelled"`
	}
	if err := json.Unmarshal([]byte(out), &can); err != nil {
		t.Fatal(err)
	}
	if !can.OK || can.TerminalID != "t80" || !can.Cancelled {
		t.Fatalf("unexpected cancel response: %+v", can)
	}

	// Duplicate delivery of the cancelled Incident (still turn 6) is ignored.
	h.run(v1, timed, map[string]string{"HC_TERMINAL_ID": "t80"}, "hook", "stop")
	if len(h.statusJSON(v1).Queue) != 0 {
		t.Fatalf("re-queued cancelled incident at same turn")
	}

	// New Incident after turn advances to 7 queues cleanly.
	h.SetTerminal("t80", liveTerminal("t80", 7, "agy", "idle", "live"))
	h.run(v1, timed, map[string]string{"HC_TERMINAL_ID": "t80"}, "hook", "stop")
	st := h.statusJSON(v1)
	if len(st.Queue) != 1 || st.Queue[0].Turn != 7 {
		t.Fatalf("expected new incident queued at turn 7, got %+v", st.Queue)
	}

	// Verify --version and version --json.
	code, out, _ = h.run(v1, "", nil, "--version")
	if code != 0 || !strings.Contains(out, "0.1.0") {
		t.Fatalf("--version = (%d, %q)", code, out)
	}
	code, out, _ = h.run(v1, "", nil, "version", "--json")
	if code != 0 || !strings.Contains(out, `"protocolVersion":1`) || !strings.Contains(out, `"version":"0.1.0"`) {
		t.Fatalf("version --json = (%d, %q)", code, out)
	}
}
