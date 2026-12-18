package service

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/giovannizhu/herdr-works/agy-auto-resume/cli/internal/runtimeinfo"
)

func TestStopProcessRequestStopSuccessSkipsOSSignals(t *testing.T) {
	proc := newFakeProcessControl()
	proc.setRunning(4200, "0.2.0", 1, ModeDetached)
	proc.stopOnRequest = false

	// Simulate delayed clean exit after RequestStop.
	proc.onRequestStop = func(string) bool {
		go func() {
			time.Sleep(3 * time.Millisecond)
			proc.mu.Lock()
			delete(proc.alive, 4200)
			proc.runningStatus = daemonStatus{}
			proc.mu.Unlock()
		}()
		return true
	}

	err := stopProcess(proc, "/tmp/state.json", 4200, 100*time.Millisecond, time.Millisecond, "0.2.0", 1)
	if err != nil {
		t.Fatalf("stopProcess failed: %v", err)
	}
	if proc.requestStopCalls != 1 {
		t.Fatalf("expected 1 RequestStop call, got %d", proc.requestStopCalls)
	}
	if len(proc.terminateCalls) != 0 {
		t.Fatalf("expected Terminate not called when RequestStop succeeds, got %v", proc.terminateCalls)
	}
	if len(proc.killCalls) != 0 {
		t.Fatalf("expected Kill not called when RequestStop succeeds, got %v", proc.killCalls)
	}
}

func TestStopProcessRequestStopTimeoutEscalatesToTerminateThenStops(t *testing.T) {
	proc := newFakeProcessControl()
	proc.setRunning(4201, "0.2.0", 1, ModeDetached)
	proc.requestStopOK = true
	proc.stopOnRequest = false  // Ignores RequestStop -> times out
	proc.terminateSup = true    // Unix SIGTERM supported
	proc.stopOnTerminate = true // Exits on SIGTERM

	err := stopProcess(proc, "/tmp/state.json", 4201, 10*time.Millisecond, time.Millisecond, "0.2.0", 1)
	if err != nil {
		t.Fatalf("stopProcess failed: %v", err)
	}
	if proc.requestStopCalls != 1 {
		t.Fatalf("expected 1 RequestStop call, got %d", proc.requestStopCalls)
	}
	if len(proc.terminateCalls) != 1 || proc.terminateCalls[0] != 4201 {
		t.Fatalf("expected Terminate escalation for PID 4201, got %v", proc.terminateCalls)
	}
	if len(proc.killCalls) != 0 {
		t.Fatalf("expected Kill not called when Terminate succeeds, got %v", proc.killCalls)
	}
}

func TestStopProcessEscalatesAllTheWayToKillWhenGracefulStopsHang(t *testing.T) {
	proc := newFakeProcessControl()
	proc.setRunning(4202, "0.2.0", 1, ModeDetached)
	proc.requestStopOK = true
	proc.stopOnRequest = false   // Ignores RequestStop
	proc.terminateSup = true     // Unix SIGTERM supported
	proc.stopOnTerminate = false // Ignores SIGTERM
	proc.stopOnKill = true       // Dies on SIGKILL

	err := stopProcess(proc, "/tmp/state.json", 4202, 10*time.Millisecond, time.Millisecond, "0.2.0", 1)
	if err != nil {
		t.Fatalf("stopProcess failed: %v", err)
	}
	if proc.requestStopCalls != 1 {
		t.Fatalf("expected 1 RequestStop call, got %d", proc.requestStopCalls)
	}
	if len(proc.terminateCalls) != 1 || proc.terminateCalls[0] != 4202 {
		t.Fatalf("expected Terminate call for PID 4202, got %v", proc.terminateCalls)
	}
	if len(proc.killCalls) != 1 || proc.killCalls[0] != 4202 {
		t.Fatalf("expected Kill escalation for PID 4202, got %v", proc.killCalls)
	}
	if proc.PIDAlive(4202) {
		t.Fatalf("expected PID 4202 dead after Kill")
	}
}

func TestStopProcessWindowsStyleEscalatesDirectlyFromRequestStopToKill(t *testing.T) {
	proc := newFakeProcessControl()
	proc.setRunning(4203, "0.2.0", 1, ModeWindows)
	proc.requestStopOK = true
	proc.stopOnRequest = false // Graceful stop hangs
	proc.terminateSup = false  // Windows has no SIGTERM step
	proc.stopOnKill = true

	err := stopProcess(proc, "/tmp/state.json", 4203, 10*time.Millisecond, time.Millisecond, "0.2.0", 1)
	if err != nil {
		t.Fatalf("stopProcess failed: %v", err)
	}
	if proc.requestStopCalls != 1 {
		t.Fatalf("expected 1 RequestStop call, got %d", proc.requestStopCalls)
	}
	if len(proc.killCalls) != 1 || proc.killCalls[0] != 4203 {
		t.Fatalf("expected Kill escalation for PID 4203, got %v", proc.killCalls)
	}
}

func TestStopProcessRequestStopUnavailableFallsBackAndPropagatesTerminateError(t *testing.T) {
	proc := newFakeProcessControl()
	proc.setRunning(4204, "0.2.0", 1, ModeDetached)
	proc.requestStopOK = false
	wantErr := errors.New("operation not permitted")
	proc.terminateErr = wantErr

	err := stopProcess(proc, "/tmp/state.json", 4204, 10*time.Millisecond, time.Millisecond, "0.2.0", 1)
	if !errors.Is(err, wantErr) {
		t.Fatalf("expected error %v, got %v", wantErr, err)
	}
	if proc.requestStopCalls != 1 {
		t.Fatalf("expected RequestStop attempted first, got %d", proc.requestStopCalls)
	}
	if len(proc.killCalls) != 0 {
		t.Fatalf("expected Kill not called after Terminate error, got %v", proc.killCalls)
	}
}

func TestStopProcessIgnoresInvalidOrSelfPID(t *testing.T) {
	proc := newFakeProcessControl()
	proc.selfPID = 7777
	proc.setRunning(7777, "0.2.0", 1, ModeDetached)

	for _, pid := range []int{0, -5, 7777} {
		if err := stopProcess(proc, "/tmp/state.json", pid, 10*time.Millisecond, time.Millisecond, "0.2.0", 1); err != nil {
			t.Fatalf("stopProcess(%d) returned error: %v", pid, err)
		}
	}
	if proc.requestStopCalls != 0 || len(proc.terminateCalls) != 0 || len(proc.killCalls) != 0 {
		t.Fatalf("expected no stop calls for invalid/self PIDs, got req=%d term=%v kill=%v",
			proc.requestStopCalls, proc.terminateCalls, proc.killCalls)
	}
}

func TestStopDetachedDelegatesStaleCleanupToRuntimeinfo(t *testing.T) {
	statePath := filepath.Join(t.TempDir(), "s.json")
	staleJSON := `{"pid":99999999,"version":"0.1.0","protocolVersion":1}`
	if err := os.WriteFile(runtimeinfo.FilePath(statePath), []byte(staleJSON), 0o600); err != nil {
		t.Fatal(err)
	}
	if sock := runtimeinfo.SocketPathFor(statePath); sock != "" {
		if err := os.WriteFile(sock, []byte("stale"), 0o600); err != nil {
			t.Fatal(err)
		}
	}

	mgr := &Manager{
		Mode:        ModeDetached,
		StatePath:   statePath,
		CLIVersion:  "0.2.0",
		CLIProtocol: 1,
		WaitTimeout: 20 * time.Millisecond,
	}
	res, err := mgr.Stop(context.Background())
	if err != nil {
		t.Fatalf("Stop failed: %v", err)
	}
	if res.Daemon.Running {
		t.Fatalf("expected Daemon.Running=false, got %+v", res.Daemon)
	}
	for _, p := range runtimeinfo.ArtifactPaths(statePath) {
		if _, err := os.Stat(p); !os.IsNotExist(err) {
			t.Fatalf("expected stale runtimeinfo artifact %q removed by Stop, stat err=%v", p, err)
		}
	}
}

func TestPollUntilSemantics(t *testing.T) {
	// Zero timeout still evaluates check once.
	calls := 0
	if !pollUntil(0, time.Millisecond, func() pollResult {
		calls++
		return pollDone
	}) {
		t.Fatalf("expected pollUntil to return true on immediate pollDone")
	}
	if calls != 1 {
		t.Fatalf("expected 1 check call, got %d", calls)
	}

	// pollAbort exits immediately without waiting for timeout.
	calls = 0
	start := time.Now()
	if pollUntil(5*time.Second, time.Millisecond, func() pollResult {
		calls++
		return pollAbort
	}) {
		t.Fatalf("expected pollUntil to return false on pollAbort")
	}
	if calls != 1 || time.Since(start) > 200*time.Millisecond {
		t.Fatalf("expected immediate abort (calls=%d, elapsed=%s)", calls, time.Since(start))
	}

	// Timeout returns false after polling.
	calls = 0
	if pollUntil(8*time.Millisecond, 2*time.Millisecond, func() pollResult {
		calls++
		return pollContinue
	}) {
		t.Fatalf("expected pollUntil to return false on timeout")
	}
	if calls < 2 {
		t.Fatalf("expected multiple polls before timeout, got %d", calls)
	}
}
