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
	"testing"
	"time"
)

type resilienceHarness struct {
	t            *testing.T
	root         string
	home         string
	statePath    string
	clockFile    string
	hcTermsDir   string
	hcLogPath    string
	hcEventsDir  string
	hcEventsCnt  string
	hcBin        string
	defaultExtra map[string]string
}

func newResilienceHarness(t *testing.T, initialNow time.Time, defaultExtra map[string]string) *resilienceHarness {
	t.Helper()
	root := t.TempDir()
	h := &resilienceHarness{
		t:            t,
		root:         root,
		home:         filepath.Join(root, "home"),
		statePath:    filepath.Join(root, "home", ".config", "herdr-core", "herdr-works-agy-auto-resume.json"),
		clockFile:    filepath.Join(root, "clock.txt"),
		hcTermsDir:   filepath.Join(root, "hc-terms"),
		hcLogPath:    filepath.Join(root, "hc-calls.log"),
		hcEventsDir:  filepath.Join(root, "hc-events"),
		hcEventsCnt:  filepath.Join(root, "hc-events-count.txt"),
		hcBin:        filepath.Join(root, "bin", "hc"),
		defaultExtra: defaultExtra,
	}
	for _, d := range []string{h.home, filepath.Dir(h.statePath), h.hcTermsDir, h.hcEventsDir, filepath.Dir(h.hcBin)} {
		if err := os.MkdirAll(d, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	h.SetClock(initialNow)
	h.installFakeHC()
	return h
}

func (h *resilienceHarness) SetClock(ts time.Time) {
	h.t.Helper()
	if err := os.WriteFile(h.clockFile, []byte(ts.UTC().Format(time.RFC3339Nano)+"\n"), 0o600); err != nil {
		h.t.Fatal(err)
	}
}

func (h *resilienceHarness) SetTerminal(addr string, payload map[string]any) {
	h.t.Helper()
	data, err := json.Marshal(payload)
	if err != nil {
		h.t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(h.hcTermsDir, addr+".json"), data, 0o600); err != nil {
		h.t.Fatal(err)
	}
}

func (h *resilienceHarness) RemoveTerminal(addr string) {
	h.t.Helper()
	_ = os.Remove(filepath.Join(h.hcTermsDir, addr+".json"))
}

func (h *resilienceHarness) SetEventStream(attempt int, lines []string) {
	h.t.Helper()
	p := filepath.Join(h.hcEventsDir, fmt.Sprintf("stream-%d.ndjson", attempt))
	content := strings.Join(lines, "\n") + "\n"
	if err := os.WriteFile(p, []byte(content), 0o600); err != nil {
		h.t.Fatal(err)
	}
}

func (h *resilienceHarness) installFakeHC() {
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
  ls)
    printf '{"hidden_finished":0,"machines":[],"terminals":['
    first=1
    for f in %q/*.json; do
      [ -f "$f" ] || continue
      if [ "$first" -eq 0 ]; then
        printf ','
      fi
      first=0
      cat "$f"
    done
    printf ']}\n'
    exit 0
    ;;
  events)
    cnt=0
    if [ -f %q ]; then
      cnt=$(cat %q)
    fi
    cnt=$((cnt + 1))
    printf '%%s' "$cnt" > %q
    sf=%q/"stream-$cnt.ndjson"
    if [ -f "$sf" ]; then
      cat "$sf"
      # If a next stream exists, exit cleanly to simulate drop & force reconnect.
      next=%q/"stream-$((cnt + 1)).ndjson"
      if [ -f "$next" ]; then
        exit 0
      fi
    fi
    sleep 30
    exit 0
    ;;
  send)
    if [ "${FAKE_HC_SEND_FAIL:-0}" = "1" ]; then
      echo "hc send failed: draft wait timeout" >&2
      exit 1
    fi
    exit 0
    ;;
  *)
    echo "unsupported fake hc command: $*" >&2
    exit 1
    ;;
esac
`, h.hcLogPath, h.hcTermsDir, h.hcTermsDir, h.hcEventsCnt, h.hcEventsCnt, h.hcEventsCnt, h.hcEventsDir, h.hcEventsDir)
	if err := os.WriteFile(h.hcBin, []byte(script), 0o755); err != nil {
		h.t.Fatal(err)
	}
}

func (h *resilienceHarness) baseEnv(extra map[string]string) []string {
	env := []string{
		"HOME=" + h.home,
		"PATH=" + filepath.Dir(h.hcBin) + ":/usr/bin:/bin",
		"HERDR_HC_BIN=" + h.hcBin,
		"HERDR_AGY_RESUME_CLOCK_FILE=" + h.clockFile,
	}
	for k, v := range h.defaultExtra {
		env = append(env, k+"="+v)
	}
	for k, v := range extra {
		env = append(env, k+"="+v)
	}
	return env
}

func (h *resilienceHarness) run(bin string, stdin string, extraEnv map[string]string, args ...string) (int, string, string) {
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

type resilienceStatus struct {
	OK      bool              `json:"ok"`
	Enabled bool              `json:"enabled"`
	Notices map[string]string `json:"notices"`
	Daemon  struct {
		Running bool `json:"running"`
		PID     int  `json:"pid"`
	} `json:"daemon"`
	Queue []struct {
		TerminalID     string    `json:"terminalId"`
		ConversationID string    `json:"conversationId"`
		TimingSource   string    `json:"timingSource"`
		ResumeAt       time.Time `json:"resumeAt"`
		Turn           int       `json:"turn"`
		Attempt        int       `json:"attempt"`
	} `json:"queue"`
}

func (h *resilienceHarness) statusJSON(bin string) resilienceStatus {
	h.t.Helper()
	code, stdout, stderr := h.run(bin, "", nil, "status", "--json")
	if code != 0 {
		h.t.Fatalf("status --json failed (%d): stdout=%q stderr=%q", code, stdout, stderr)
	}
	var st resilienceStatus
	if err := json.Unmarshal([]byte(stdout), &st); err != nil {
		h.t.Fatalf("parse status json: %v (%q)", err, stdout)
	}
	return st
}

func (h *resilienceHarness) startDaemon(bin string) func() {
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

func (h *resilienceHarness) sendCalls() []string {
	raw, err := os.ReadFile(h.hcLogPath)
	if err != nil {
		return nil
	}
	var out []string
	for _, line := range strings.Split(strings.TrimSpace(string(raw)), "\n") {
		if strings.HasPrefix(line, "send ") {
			out = append(out, line)
		}
	}
	return out
}

func (h *resilienceHarness) waitForSends(want int, timeout time.Duration) {
	h.t.Helper()
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		if len(h.sendCalls()) >= want {
			return
		}
		time.Sleep(20 * time.Millisecond)
	}
	h.t.Fatalf("timed out waiting for %d sends; got %v", want, h.sendCalls())
}

// waitForDispatch waits until the daemon has logged send number want and recorded it. The daemon
// logs `hc send` before it stamps LastDispatchedAt with its clock, so a test that moves the fake
// clock on as soon as the send shows up can get the later time stamped as the dispatch time.
// RecordDispatch drops the queue entry in the same write, so an empty queue marks it recorded.
func (h *resilienceHarness) waitForDispatch(bin string, want int, timeout time.Duration) {
	h.t.Helper()
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		if len(h.sendCalls()) >= want && len(h.statusJSON(bin).Queue) == 0 {
			return
		}
		time.Sleep(20 * time.Millisecond)
	}
	h.t.Fatalf("timed out waiting for dispatch %d to be recorded; sends=%v queue=%+v", want, h.sendCalls(), h.statusJSON(bin).Queue)
}

func liveTerminalWithPID(addr string, turn int, fgName, statusState string, pid int) map[string]any {
	return map[string]any{
		"address": addr,
		"agent":   "antigravity",
		"cwd":     "/Users/alice/projects/my-app",
		"title":   "my-app",
		"state":   "live",
		"turn":    turn,
		"labels":  map[string]any{"where": "my-app / Antigravity"},
		"foreground": map[string]any{
			"name": fgName,
			"argv": []string{fgName},
			"cwd":  "/Users/alice/projects/my-app",
			"pid":  pid,
		},
		"status": map[string]any{
			"app":   "antigravity",
			"state": statusState,
		},
	}
}

func TestE2ETransientBackoffRetryCapAndProgressReset(t *testing.T) {
	bin, _ := binaries(t)
	t0 := time.Date(2026, 12, 10, 10, 0, 0, 0, time.UTC)
	h := newResilienceHarness(t, t0, map[string]string{
		"HERDR_AGY_RESUME_WAKE_SETTLE":      "0s",
		"HERDR_AGY_RESUME_LOGSCAN_INTERVAL": "1h",
	})
	h.SetTerminal("t80", liveTerminalWithPID("t80", 5, "agy", "idle", 5150))

	stopDaemon := h.startDaemon(bin)
	defer stopDaemon()

	// Stop 1: bare HTTP 429 without reset duration -> 1m transient backoff (attempt 0).
	bare429 := `{"conversationId":"conv-1","modelName":"gemini-4-neon-high","terminationReason":"ERROR","error":"HTTP 429 RESOURCE_EXHAUSTED: Too many requests"}`
	code, out, _ := h.run(bin, bare429, map[string]string{"HC_TERMINAL_ID": "t80"}, "hook", "stop")
	if code != 0 || strings.TrimSpace(out) != "{}" {
		t.Fatalf("hook stop 1 = (%d, %q)", code, out)
	}
	st := h.statusJSON(bin)
	if len(st.Queue) != 1 || st.Queue[0].TimingSource != "transient_backoff" || st.Queue[0].Attempt != 0 || !st.Queue[0].ResumeAt.Equal(t0.Add(1*time.Minute)) {
		t.Fatalf("stop 1 queue = %+v, want transient_backoff attempt=0 +1m", st.Queue)
	}

	// Dispatch 1 at t0 + 1m.
	t1 := t0.Add(1 * time.Minute)
	h.SetClock(t1)
	h.waitForDispatch(bin, 1, 3*time.Second)

	// Stop 2: 10s later (< 120s progress window) with HTTP 503 UNAVAILABLE capacity error -> 3m backoff (attempt 1).
	t2 := t1.Add(10 * time.Second)
	h.SetClock(t2)
	h.SetTerminal("t80", liveTerminalWithPID("t80", 6, "agy", "idle", 5150))
	err503 := `{"conversationId":"conv-1","modelName":"gemini-4-neon-high","terminationReason":"ERROR","error":"HTTP 503 UNAVAILABLE: No capacity available for model gemini-4-neon-high"}`
	h.run(bin, err503, map[string]string{"HC_TERMINAL_ID": "t80"}, "hook", "stop")
	st = h.statusJSON(bin)
	if len(st.Queue) != 1 || st.Queue[0].TimingSource != "transient_backoff" || st.Queue[0].Attempt != 1 || !st.Queue[0].ResumeAt.Equal(t2.Add(3*time.Minute)) {
		t.Fatalf("stop 2 queue = %+v, want transient_backoff attempt=1 +3m", st.Queue)
	}

	// Dispatch 2 at t2 + 3m.
	t3 := t2.Add(3 * time.Minute)
	h.SetClock(t3)
	h.waitForDispatch(bin, 2, 3*time.Second)

	// Stop 3: 10s later (< 120s) carrying an explicit reset duration -> switches back to exact timed wait (attempt 2)!
	t4 := t3.Add(10 * time.Second)
	h.SetClock(t4)
	h.SetTerminal("t80", liveTerminalWithPID("t80", 7, "agy", "idle", 5150))
	timed429 := `{"conversationId":"conv-1","modelName":"gemini-4-neon-high","terminationReason":"ERROR","error":"HTTP 429 RESOURCE_EXHAUSTED: Resets in 2h0m0s"}`
	h.run(bin, timed429, map[string]string{"HC_TERMINAL_ID": "t80"}, "hook", "stop")
	st = h.statusJSON(bin)
	wantTimed := t4.Add(2*time.Hour + 20*time.Second)
	if len(st.Queue) != 1 || st.Queue[0].TimingSource != "explicit_reset" || st.Queue[0].Attempt != 2 || !st.Queue[0].ResumeAt.Equal(wantTimed) {
		t.Fatalf("stop 3 queue = %+v, want explicit_reset attempt=2 +2h20s", st.Queue)
	}

	// Dispatch 3 at wantTimed.
	h.SetClock(wantTimed)
	h.waitForDispatch(bin, 3, 3*time.Second)

	// Stop 4: 10s later (< 120s) -> hits 3-strike retry cap -> PAUSED with visible failure notice in status --json!
	t5 := wantTimed.Add(10 * time.Second)
	h.SetClock(t5)
	h.SetTerminal("t80", liveTerminalWithPID("t80", 8, "agy", "idle", 5150))
	h.run(bin, bare429, map[string]string{"HC_TERMINAL_ID": "t80"}, "hook", "stop")
	st = h.statusJSON(bin)
	if len(st.Queue) != 0 {
		t.Fatalf("expected queue empty after hitting 3-strike retry cap, got %+v", st.Queue)
	}
	if !strings.Contains(st.Notices["t80"], "paused after 3 consecutive no-progress") {
		t.Fatalf("expected visible retry-cap notice in status --json, got notices=%+v", st.Notices)
	}

	// Clean turn completion (NO_TOOL_CALL) triggers Progress Reset -> clears notice and streak!
	h.SetClock(t5.Add(5 * time.Minute))
	h.run(bin, `{"conversationId":"conv-1","terminationReason":"NO_TOOL_CALL","error":""}`, map[string]string{"HC_TERMINAL_ID": "t80"}, "hook", "stop")
	st = h.statusJSON(bin)
	if st.Notices["t80"] != "" {
		t.Fatalf("expected notice cleared after Progress Reset, got %q", st.Notices["t80"])
	}

	// Overnight multi-window run: stop -> dispatch -> works 10m (>= 120s) -> next quota window starts fresh at attempt 0!
	t6 := t5.Add(6 * time.Minute)
	h.SetClock(t6)
	h.SetTerminal("t80", liveTerminalWithPID("t80", 9, "agy", "idle", 5150))
	h.run(bin, bare429, map[string]string{"HC_TERMINAL_ID": "t80"}, "hook", "stop")
	h.SetClock(t6.Add(1 * time.Minute))
	h.waitForDispatch(bin, 4, 3*time.Second)

	// Session runs smoothly for 15 minutes past the 120s progress window, then hits a new quota window.
	t7 := t6.Add(16 * time.Minute)
	h.SetClock(t7)
	h.SetTerminal("t80", liveTerminalWithPID("t80", 10, "agy", "idle", 5150))
	h.run(bin, bare429, map[string]string{"HC_TERMINAL_ID": "t80"}, "hook", "stop")
	st = h.statusJSON(bin)
	if len(st.Queue) != 1 || st.Queue[0].Attempt != 0 || !st.Queue[0].ResumeAt.Equal(t7.Add(1*time.Minute)) {
		t.Fatalf("expected Progress Reset to Attempt=0 (+1m) across overnight window, got %+v", st.Queue)
	}
}

func TestE2EHCEventsAutoCancelAndReconnect(t *testing.T) {
	bin, _ := binaries(t)
	t0 := time.Date(2026, 12, 10, 10, 0, 0, 0, time.UTC)
	h := newResilienceHarness(t, t0, map[string]string{
		"HERDR_AGY_RESUME_EVENT_RECONNECT":  "20ms",
		"HERDR_AGY_RESUME_LOGSCAN_INTERVAL": "1h",
	})

	for _, id := range []string{"t-work", "t-turn", "t-fin", "t-shell"} {
		h.SetTerminal(id, liveTerminalWithPID(id, 5, "agy", "idle", 5150))
		payload := `{"conversationId":"conv-` + id + `","terminationReason":"ERROR","error":"HTTP 429 RESOURCE_EXHAUSTED: Resets in 1h"}`
		h.run(bin, payload, map[string]string{"HC_TERMINAL_ID": id}, "hook", "stop")
	}
	if got := len(h.statusJSON(bin).Queue); got != 4 {
		t.Fatalf("expected 4 queued entries before events, got %d", got)
	}

	// Mutate t-shell's hc get response to zsh before emitting status=null.
	h.SetTerminal("t-shell", liveTerminalWithPID("t-shell", 5, "zsh", "idle", 5150))

	// Stream 1 emits working for t-work and drops; Stream 2 (after reconnect) cancels the remaining 3!
	h.SetEventStream(1, []string{
		`{"jsonrpc":"2.0","method":"event","params":{"seq":1,"terminal":"t-work","type":"status","data":{"status":{"app":"antigravity","state":"working"}}}}`,
	})
	h.SetEventStream(2, []string{
		`{"jsonrpc":"2.0","method":"event","params":{"seq":2,"terminal":"t-turn","type":"turn","data":{"turn":6}}}`,
		`{"jsonrpc":"2.0","method":"event","params":{"seq":3,"terminal":"t-fin","type":"finished","data":{}}}`,
		`{"jsonrpc":"2.0","method":"event","params":{"seq":4,"terminal":"t-shell","type":"status","data":{"status":null}}}`,
	})

	stopDaemon := h.startDaemon(bin)
	defer stopDaemon()

	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		if len(h.statusJSON(bin).Queue) == 0 {
			break
		}
		time.Sleep(25 * time.Millisecond)
	}
	if q := h.statusJSON(bin).Queue; len(q) != 0 {
		t.Fatalf("expected all 4 entries auto-cancelled across reconnect, remaining=%+v", q)
	}
	if sends := h.sendCalls(); len(sends) != 0 {
		t.Fatalf("expected 0 send calls after auto-cancel, got %v", sends)
	}
}

func TestE2ESwarmSubagentDeduplication(t *testing.T) {
	if runtime.GOOS != "linux" {
		t.Skip("real /proc/<pid>/fd presence lock E2E runs on Linux")
	}
	bin, _ := binaries(t)
	t0 := time.Date(2026, 12, 10, 10, 0, 0, 0, time.UTC)
	h := newResilienceHarness(t, t0, nil)

	// Spawn a real process holding presence/conv-root-swarm.lock in a custom dir.
	presDir := filepath.Join(h.root, "custom-agy", "presence")
	if err := os.MkdirAll(presDir, 0o755); err != nil {
		t.Fatal(err)
	}
	presLock := filepath.Join(presDir, "conv-root-swarm.lock")
	ready := filepath.Join(h.root, "swarm-ready")
	if err := os.WriteFile(presLock, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	holder := exec.Command("sh", "-c", `exec 3<"$1"; touch "$2"; sleep 30`, "sh", presLock, ready)
	if err := holder.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_ = holder.Process.Kill()
		_ = holder.Wait()
	})
	for deadline := time.Now().Add(3 * time.Second); time.Now().Before(deadline); {
		if _, err := os.Stat(ready); err == nil {
			break
		}
		time.Sleep(15 * time.Millisecond)
	}

	// While root terminal is working, subagent stop is ignored.
	h.SetTerminal("t80", liveTerminalWithPID("t80", 12, "agy", "working", holder.Process.Pid))
	subPayload := `{"conversationId":"conv-worker-1","terminationReason":"ERROR","error":"HTTP 429 RESOURCE_EXHAUSTED: Resets in 15m"}`
	h.run(bin, subPayload, map[string]string{"HC_TERMINAL_ID": "t80"}, "hook", "stop")
	if len(h.statusJSON(bin).Queue) != 0 {
		t.Fatalf("expected subagent stop ignored while terminal working")
	}

	// Even when terminal is idle, non-root subagent conversationId mismatching presence lock is ignored.
	h.SetTerminal("t80", liveTerminalWithPID("t80", 12, "agy", "idle", holder.Process.Pid))
	h.run(bin, subPayload, map[string]string{"HC_TERMINAL_ID": "t80"}, "hook", "stop")
	if len(h.statusJSON(bin).Queue) != 0 {
		t.Fatalf("expected non-root subagent stop ignored against root presence lock")
	}

	// Root conversation stop queues strictly 1 entry (even on duplicate delivery).
	rootPayload := `{"conversationId":"conv-root-swarm","terminationReason":"ERROR","error":"HTTP 429 RESOURCE_EXHAUSTED: Resets in 15m"}`
	h.run(bin, rootPayload, map[string]string{"HC_TERMINAL_ID": "t80"}, "hook", "stop")
	h.run(bin, rootPayload, map[string]string{"HC_TERMINAL_ID": "t80"}, "hook", "stop")
	st := h.statusJSON(bin)
	if len(st.Queue) != 1 || st.Queue[0].ConversationID != "conv-root-swarm" {
		t.Fatalf("expected single root entry queued, got %+v", st.Queue)
	}
}

func TestE2EPerPIDLogFallbackDeletedFDAndCustomAppDataDir(t *testing.T) {
	if runtime.GOOS != "linux" {
		t.Skip("real /proc/<pid>/fd unlinked log E2E runs on Linux")
	}
	bin, _ := binaries(t)
	t0 := time.Date(2026, 12, 10, 10, 5, 0, 0, time.UTC)
	h := newResilienceHarness(t, t0, map[string]string{
		"HERDR_AGY_RESUME_LOGSCAN_INTERVAL": "40ms",
		"HERDR_AGY_RESUME_WAKE_SETTLE":      "0s",
		"TZ":                                "UTC",
	})

	customData := filepath.Join(h.root, "custom-antigravity-dir")
	logDir := filepath.Join(customData, "log")
	presDir := filepath.Join(customData, "presence")
	if err := os.MkdirAll(logDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(presDir, 0o755); err != nil {
		t.Fatal(err)
	}

	// Terminal 1: pre-existing session with unlinked (deleted) cli-*.log ending in qualifying 429 executor error.
	log1 := filepath.Join(logDir, "cli-20261210_100000.log")
	pres1 := filepath.Join(presDir, "conv-preexisting-deleted.lock")
	ready1 := filepath.Join(customData, "ready1")
	content1 := strings.Join([]string{
		`I1210 10:00:01.000000 10 input_loop.go:104] HandleUserInput called with text: "finish refactor"`,
		`I1210 10:00:05.000000 10 http_helpers.go:816] URL: https://example.invalid/v1internal:streamGenerateContent?alt=sse Trace: 0x1 ResponseID: resp-1`,
		`E1210 10:01:00.000000 10 errorreport.go:282] agent executor error: generating and executing: transport error (ResourceExhausted, HTTP 429): Individual quota reached. Resets in 30m.`,
		`I1210 10:01:02.000000 10 quota_manager.go:69] doRefreshQuota: starting reload (force=false)`,
	}, "\n") + "\n"
	if err := os.WriteFile(log1, []byte(content1), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(pres1, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	// Open FD 3 to log1 and FD 4 to pres1, then UNLINK log1 so only the open FD remains!
	p1 := exec.Command("sh", "-c", `exec 3<"$1" 4<"$2"; rm -f "$1"; touch "$3"; sleep 30`, "sh", log1, pres1, ready1)
	if err := p1.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_ = p1.Process.Kill()
		_ = p1.Wait()
	})

	// Terminal 2: old 429 followed by newer user input -> must NOT be queued!
	log2 := filepath.Join(logDir, "cli-20261210_100001.log")
	pres2 := filepath.Join(presDir, "conv-recovered.lock")
	ready2 := filepath.Join(customData, "ready2")
	content2 := strings.Join([]string{
		`E1210 10:01:00.000000 10 errorreport.go:282] agent executor error: HTTP 429 RESOURCE_EXHAUSTED: Resets in 30m.`,
		`I1210 10:02:00.000000 10 input_loop.go:104] HandleUserInput called with text: "switched model"`,
	}, "\n") + "\n"
	if err := os.WriteFile(log2, []byte(content2), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(pres2, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	p2 := exec.Command("sh", "-c", `exec 3<"$1" 4<"$2"; touch "$3"; sleep 30`, "sh", log2, pres2, ready2)
	if err := p2.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_ = p2.Process.Kill()
		_ = p2.Wait()
	})

	for deadline := time.Now().Add(3 * time.Second); time.Now().Before(deadline); {
		_, e1 := os.Stat(ready1)
		_, e2 := os.Stat(ready2)
		if e1 == nil && e2 == nil {
			break
		}
		time.Sleep(15 * time.Millisecond)
	}

	h.SetTerminal("t-pre", liveTerminalWithPID("t-pre", 4, "agy", "idle", p1.Process.Pid))
	h.SetTerminal("t-ok", liveTerminalWithPID("t-ok", 8, "agy", "idle", p2.Process.Pid))

	stopDaemon := h.startDaemon(bin)
	defer stopDaemon()

	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		if len(h.statusJSON(bin).Queue) == 1 {
			break
		}
		time.Sleep(25 * time.Millisecond)
	}
	st := h.statusJSON(bin)
	wantResumeAt := time.Date(2026, 12, 10, 10, 31, 20, 0, time.UTC)
	if len(st.Queue) != 1 || st.Queue[0].TerminalID != "t-pre" || st.Queue[0].ConversationID != "conv-preexisting-deleted" || !st.Queue[0].ResumeAt.Equal(wantResumeAt) {
		t.Fatalf("unexpected fallback queue: %+v", st.Queue)
	}

	// Advance clock to wantResumeAt -> dispatches t-pre and does not re-queue stale log line!
	h.SetClock(wantResumeAt)
	h.waitForSends(1, 3*time.Second)
	time.Sleep(100 * time.Millisecond)
	if q := h.statusJSON(bin).Queue; len(q) != 0 {
		t.Fatalf("expected queue to stay empty after dispatch (no stale re-queue), got %+v", q)
	}
}

func TestE2EMultiDay7dPersistenceAndRestartWakeCatchUpSettle(t *testing.T) {
	bin, _ := binaries(t)
	t0 := time.Date(2026, 12, 10, 10, 0, 0, 0, time.UTC)
	h := newResilienceHarness(t, t0, map[string]string{
		"HERDR_AGY_RESUME_WAKE_SETTLE":      "300ms",
		"HERDR_AGY_RESUME_LOGSCAN_INTERVAL": "1h",
	})

	// 1. Multi-day (7d+) persistence without 24h truncation.
	h.SetTerminal("t-7d", liveTerminalWithPID("t-7d", 3, "agy", "idle", 5150))
	h.run(bin, `{"conversationId":"conv-7d","terminationReason":"ERROR","error":"HTTP 429 RESOURCE_EXHAUSTED: Resets in 7d3h15m"}`, map[string]string{"HC_TERMINAL_ID": "t-7d"}, "hook", "stop")

	want7d := t0.Add(7*24*time.Hour + 3*time.Hour + 15*time.Minute + 20*time.Second)
	st := h.statusJSON(bin)
	if len(st.Queue) != 1 || !st.Queue[0].ResumeAt.Equal(want7d) {
		t.Fatalf("7d+ ResumeAt = %+v, want %v", st.Queue, want7d)
	}

	// 2. Enqueue 3 terminals with 10m reset, then simulate reboot/sleep jumping +2h past resumeAt.
	for _, id := range []string{"t-live", "t-shell", "t-gone"} {
		h.SetTerminal(id, liveTerminalWithPID(id, 4, "agy", "idle", 5150))
		h.run(bin, `{"conversationId":"conv-`+id+`","terminationReason":"ERROR","error":"HTTP 429 RESOURCE_EXHAUSTED: Resets in 10m"}`, map[string]string{"HC_TERMINAL_ID": id}, "hook", "stop")
	}

	// Mutate post-wake terminal states: t-shell restarted into zsh, t-gone vanished, t-live still live idle agy on turn 4.
	h.SetTerminal("t-shell", liveTerminalWithPID("t-shell", 4, "zsh", "idle", 5150))
	h.RemoveTerminal("t-gone")
	h.SetClock(t0.Add(2 * time.Hour)) // past t-live/t-shell/t-gone (10m20s), still far before t-7d (7d+)!

	startedAt := time.Now()
	stopDaemon := h.startDaemon(bin)
	defer stopDaemon()

	// Immediately inside the 300ms settle window: must NOT have sent yet!
	if time.Since(startedAt) < 150*time.Millisecond {
		if sends := h.sendCalls(); len(sends) != 0 {
			t.Fatalf("dispatched before settle window elapsed (%v): %v", time.Since(startedAt), sends)
		}
	}

	// After settle window elapses: t-live dispatches, t-shell & t-gone pruned safely, t-7d stays queued!
	h.waitForSends(1, 3*time.Second)
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		if len(h.statusJSON(bin).Queue) == 1 {
			break
		}
		time.Sleep(25 * time.Millisecond)
	}
	sends := h.sendCalls()
	if len(sends) != 1 || sends[0] != "send t-live continue" {
		t.Fatalf("catch-up sends = %v, want [send t-live continue]", sends)
	}
	st = h.statusJSON(bin)
	if len(st.Queue) != 1 || st.Queue[0].TerminalID != "t-7d" || !st.Queue[0].ResumeAt.Equal(want7d) {
		t.Fatalf("expected only t-7d remaining after catch-up, got %+v", st.Queue)
	}
}

func TestE2EHostToggleOffOnNeverResurrectsPreToggleLogError(t *testing.T) {
	if runtime.GOOS != "linux" {
		t.Skip("real /proc/<pid>/fd fallback log E2E runs on Linux")
	}
	bin, _ := binaries(t)
	t0 := time.Date(2026, 12, 10, 10, 5, 0, 0, time.UTC)
	h := newResilienceHarness(t, t0, map[string]string{
		"HERDR_AGY_RESUME_LOGSCAN_INTERVAL": "40ms",
		"HERDR_AGY_RESUME_WAKE_SETTLE":      "0s",
		"TZ":                                "UTC",
	})

	logDir := filepath.Join(h.root, "agy-data", "log")
	if err := os.MkdirAll(logDir, 0o755); err != nil {
		t.Fatal(err)
	}
	logPath := filepath.Join(logDir, "cli-20261210_100000.log")
	ready := filepath.Join(h.root, "toggle-ready")
	if err := os.WriteFile(logPath, []byte("E1210 10:01:00.000000 10 errorreport.go:282] agent executor error: HTTP 429 RESOURCE_EXHAUSTED: Resets in 5m.\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	holder := exec.Command("sh", "-c", `exec 3<"$1"; touch "$2"; sleep 30`, "sh", logPath, ready)
	if err := holder.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_ = holder.Process.Kill()
		_ = holder.Wait()
	})
	for deadline := time.Now().Add(3 * time.Second); time.Now().Before(deadline); {
		if _, err := os.Stat(ready); err == nil {
			break
		}
		time.Sleep(15 * time.Millisecond)
	}

	h.SetTerminal("t-tog", liveTerminalWithPID("t-tog", 4, "agy", "idle", holder.Process.Pid))

	stopDaemon := h.startDaemon(bin)
	defer stopDaemon()

	// Wait for fallback scan to queue t-tog initially.
	for deadline := time.Now().Add(3 * time.Second); time.Now().Before(deadline); {
		if len(h.statusJSON(bin).Queue) == 1 {
			break
		}
		time.Sleep(25 * time.Millisecond)
	}
	if len(h.statusJSON(bin).Queue) != 1 {
		t.Fatalf("expected t-tog initially queued via fallback")
	}

	// Flip Host Toggle OFF at 10:06 -> immediately clears queue.
	h.SetClock(time.Date(2026, 12, 10, 10, 6, 0, 0, time.UTC))
	if code, _, stderr := h.run(bin, "", nil, "disable", "--json"); code != 0 {
		t.Fatalf("disable failed: %d %s", code, stderr)
	}
	if len(h.statusJSON(bin).Queue) != 0 {
		t.Fatalf("expected queue cleared after disable")
	}

	// Flip Host Toggle back ON at 10:07 (already past original 10:06:20 resumeAt!).
	h.SetClock(time.Date(2026, 12, 10, 10, 7, 0, 0, time.UTC))
	if code, _, stderr := h.run(bin, "", nil, "enable", "--json"); code != 0 {
		t.Fatalf("enable failed: %d %s", code, stderr)
	}

	// Let several 40ms fallback scan ticks elapse: stale pre-toggle error MUST NEVER resurrect or fire!
	time.Sleep(220 * time.Millisecond)
	if q := h.statusJSON(bin).Queue; len(q) != 0 {
		t.Fatalf("pre-toggle error resurrected after OFF -> ON: %+v", q)
	}
	if sends := h.sendCalls(); len(sends) != 0 {
		t.Fatalf("stale pre-toggle resume fired after OFF -> ON: %v", sends)
	}
}

func TestE2ERootStopWhileWorkingAndGoalContinuationRecovery(t *testing.T) {
	if runtime.GOOS != "linux" {
		t.Skip("real /proc/<pid>/fd presence lock E2E runs on Linux")
	}
	bin, _ := binaries(t)
	t0 := time.Date(2026, 12, 10, 10, 0, 0, 0, time.UTC)
	h := newResilienceHarness(t, t0, nil)

	presDir := filepath.Join(h.root, "custom-agy", "presence")
	if err := os.MkdirAll(presDir, 0o755); err != nil {
		t.Fatal(err)
	}
	presLock := filepath.Join(presDir, "conv-root-sync.lock")
	ready := filepath.Join(h.root, "root-sync-ready")
	if err := os.WriteFile(presLock, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	holder := exec.Command("sh", "-c", `exec 3<"$1"; touch "$2"; sleep 30`, "sh", presLock, ready)
	if err := holder.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_ = holder.Process.Kill()
		_ = holder.Wait()
	})
	for deadline := time.Now().Add(3 * time.Second); time.Now().Before(deadline); {
		if _, err := os.Stat(ready); err == nil {
			break
		}
		time.Sleep(15 * time.Millisecond)
	}

	// Synchronous Stop Hook while hc get still reports status=="working":
	// root presence lock matches conv-root-sync -> MUST enqueue!
	h.SetTerminal("t80", liveTerminalWithPID("t80", 12, "agy", "working", holder.Process.Pid))
	rootWorkingPayload := `{"conversationId":"conv-root-sync","terminationReason":"ERROR","error":"HTTP 429 RESOURCE_EXHAUSTED: Resets in 10m"}`
	h.run(bin, rootWorkingPayload, map[string]string{"HC_TERMINAL_ID": "t80"}, "hook", "stop")
	st := h.statusJSON(bin)
	if len(st.Queue) != 1 || st.Queue[0].ConversationID != "conv-root-sync" {
		t.Fatalf("expected confirmed root stop accepted while working, got %+v", st.Queue)
	}

	// /goal continuationActive: true with non-error NO_TOOL_CALL -> ignored.
	h.SetTerminal("t81", liveTerminalWithPID("t81", 4, "agy", "idle", holder.Process.Pid))
	h.run(bin, `{"conversationId":"conv-root-sync","continuationActive":true,"terminationReason":"NO_TOOL_CALL","error":""}`, map[string]string{"HC_TERMINAL_ID": "t81"}, "hook", "stop")
	if len(h.statusJSON(bin).Queue) != 1 {
		t.Fatalf("expected non-error continuationActive ignored")
	}

	// /goal continuationActive: true with retryable ERROR 429 -> MUST enqueue!
	h.run(bin, `{"conversationId":"conv-root-sync","continuationActive":true,"terminationReason":"ERROR","error":"HTTP 503 UNAVAILABLE: No capacity available for model gemini-4-neon-high"}`, map[string]string{"HC_TERMINAL_ID": "t81"}, "hook", "stop")
	st = h.statusJSON(bin)
	if len(st.Queue) != 2 {
		t.Fatalf("expected /goal continuationActive ERROR enqueued, got %+v", st.Queue)
	}
}

func TestE2EFailedHCSendRespectsRetryCapWithoutFallbackSpin(t *testing.T) {
	if runtime.GOOS != "linux" {
		t.Skip("real /proc/<pid>/fd fallback log E2E runs on Linux")
	}
	bin, _ := binaries(t)
	// Start clock at 10:15:00Z, after a 10:01:00Z 10m error (already due at 10:11:20Z).
	t0 := time.Date(2026, 12, 10, 10, 15, 0, 0, time.UTC)
	h := newResilienceHarness(t, t0, map[string]string{
		"HERDR_AGY_RESUME_LOGSCAN_INTERVAL": "35ms",
		"HERDR_AGY_RESUME_WAKE_SETTLE":      "0s",
		"HERDR_AGY_RESUME_BACKOFF":          "10m,10m",
		"FAKE_HC_SEND_FAIL":                 "1",
		"TZ":                                "UTC",
	})

	logDir := filepath.Join(h.root, "agy-send-fail", "log")
	if err := os.MkdirAll(logDir, 0o755); err != nil {
		t.Fatal(err)
	}
	logPath := filepath.Join(logDir, "cli-20261210_100000.log")
	ready := filepath.Join(h.root, "send-fail-ready")
	if err := os.WriteFile(logPath, []byte("E1210 10:01:00.000000 10 errorreport.go:282] agent executor error: HTTP 429 RESOURCE_EXHAUSTED: Resets in 10m.\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	holder := exec.Command("sh", "-c", `exec 3<"$1"; touch "$2"; sleep 30`, "sh", logPath, ready)
	if err := holder.Start(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_ = holder.Process.Kill()
		_ = holder.Wait()
	})
	for deadline := time.Now().Add(3 * time.Second); time.Now().Before(deadline); {
		if _, err := os.Stat(ready); err == nil {
			break
		}
		time.Sleep(15 * time.Millisecond)
	}

	h.SetTerminal("t-fail", liveTerminalWithPID("t-fail", 5, "agy", "idle", holder.Process.Pid))

	stopDaemon := h.startDaemon(bin)
	defer stopDaemon()

	// Attempt 1 fires once; during the 10m backoff window, repeated 35ms fallback ticks MUST NOT spin-retry!
	h.waitForSends(1, 3*time.Second)
	time.Sleep(200 * time.Millisecond)
	if got := len(h.sendCalls()); got != 1 {
		t.Fatalf("failing hc send spun during backoff window: got %d sends, want 1", got)
	}

	// Advance +10m -> Attempt 2 fails and backs off another 10m.
	t1 := t0.Add(10 * time.Minute)
	h.SetClock(t1)
	h.waitForSends(2, 3*time.Second)
	time.Sleep(150 * time.Millisecond)
	if got := len(h.sendCalls()); got != 2 {
		t.Fatalf("failing hc send spun after attempt 2: got %d sends, want 2", got)
	}

	// Advance +10m -> Attempt 3 fails -> hits 3-strike cap -> paused + queue empty!
	t2 := t1.Add(10 * time.Minute)
	h.SetClock(t2)
	h.waitForSends(3, 3*time.Second)

	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		st := h.statusJSON(bin)
		if len(st.Queue) == 0 && strings.Contains(st.Notices["t-fail"], "paused after 3 consecutive send failures") {
			break
		}
		time.Sleep(25 * time.Millisecond)
	}
	st := h.statusJSON(bin)
	if len(st.Queue) != 0 || !strings.Contains(st.Notices["t-fail"], "paused after 3 consecutive send failures") {
		t.Fatalf("expected paused after 3 send failures, got queue=%+v notices=%+v", st.Queue, st.Notices)
	}

	// Advance +1h and let fallback tick repeatedly: MUST stay capped at 3 sends!
	h.SetClock(t2.Add(1 * time.Hour))
	time.Sleep(200 * time.Millisecond)
	if got := len(h.sendCalls()); got != 3 {
		t.Fatalf("expected total sends capped at 3 after retry cap, got %d", got)
	}
}
