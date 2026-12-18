package cli_test

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/giovannizhu/herdr-works/agy-auto-resume/cli/internal/classifier"
	"github.com/giovannizhu/herdr-works/agy-auto-resume/cli/internal/cli"
	"github.com/giovannizhu/herdr-works/agy-auto-resume/cli/internal/hc"
	"github.com/giovannizhu/herdr-works/agy-auto-resume/cli/internal/hook"
	"github.com/giovannizhu/herdr-works/agy-auto-resume/cli/internal/runtimeinfo"
	"github.com/giovannizhu/herdr-works/agy-auto-resume/cli/internal/service"
	"github.com/giovannizhu/herdr-works/agy-auto-resume/cli/internal/state"
)

type fakeServiceController struct {
	opts         cli.ServiceOptions
	installRes   service.ActionResult
	installErr   error
	startRes     service.ActionResult
	startErr     error
	restartRes   service.ActionResult
	restartErr   error
	stopRes      service.ActionResult
	stopErr      error
	uninstallRes service.ActionResult
	uninstallErr error
	statusRes    service.ActionResult
	calls        []string
}

func (f *fakeServiceController) Install(_ context.Context) (service.ActionResult, error) {
	f.calls = append(f.calls, "install")
	return f.installRes, f.installErr
}

func (f *fakeServiceController) Start(_ context.Context) (service.ActionResult, error) {
	f.calls = append(f.calls, "start")
	return f.startRes, f.startErr
}

func (f *fakeServiceController) Restart(_ context.Context) (service.ActionResult, error) {
	f.calls = append(f.calls, "restart")
	return f.restartRes, f.restartErr
}

func (f *fakeServiceController) Stop(_ context.Context) (service.ActionResult, error) {
	f.calls = append(f.calls, "stop")
	return f.stopRes, f.stopErr
}

func (f *fakeServiceController) Uninstall(_ context.Context) (service.ActionResult, error) {
	f.calls = append(f.calls, "uninstall")
	return f.uninstallRes, f.uninstallErr
}

func (f *fakeServiceController) Status(_ context.Context) service.ActionResult {
	f.calls = append(f.calls, "status")
	return f.statusRes
}

type fakeHCClient struct {
	mu      sync.Mutex
	term    *hc.Terminal
	err     error
	sendErr error
	got     []string
	sent    int
	onSend  func()
}

var _ hc.Client = (*fakeHCClient)(nil)

func (f *fakeHCClient) Get(_ context.Context, addr string) (*hc.Terminal, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.got = append(f.got, addr)
	return f.term, f.err
}

func (f *fakeHCClient) List(_ context.Context) ([]hc.Terminal, error) {
	return nil, nil
}

func (f *fakeHCClient) Send(_ context.Context, _, _ string) error {
	f.mu.Lock()
	f.sent++
	err := f.sendErr
	cb := f.onSend
	f.mu.Unlock()
	if cb != nil {
		cb()
	}
	return err
}

func (f *fakeHCClient) SubscribeEvents(ctx context.Context, _ func(hc.Event)) error {
	<-ctx.Done()
	return ctx.Err()
}

func mapGetenv(env map[string]string) func(string) string {
	return func(k string) string { return env[k] }
}

func seedTestState(t *testing.T, statePath string, now time.Time, enabled bool) {
	t.Helper()
	rawCfg := `{"schemaVersion":1,"enabled":true,"config":{"prompt":"keep going","bufferSeconds":30,"retryCap":4}}`
	if err := os.WriteFile(statePath, []byte(rawCfg), 0o600); err != nil {
		t.Fatalf("seed state config: %v", err)
	}
	store := state.NewStore(statePath)
	store.Getenv = mapGetenv(nil)
	// Seed a legitimate persisted notice on t72 by exhausting retryCap via public Store operations.
	for i := 0; i < 4; i++ {
		if _, err := store.RecordSendFailure(state.SendFailure{
			Entry: state.ResumeEntry{
				TerminalID:  "t72",
				Turn:        3,
				Fingerprint: "fp-72",
			},
			OccurredAt: now.Add(time.Duration(i) * time.Second),
			Error:      "hc send failed",
		}); err != nil {
			t.Fatalf("seed notice send failure %d: %v", i, err)
		}
	}
	cls := classifier.Classify(classifier.StopInput{
		TerminationReason: "ERROR",
		Error:             "HTTP 429 RESOURCE_EXHAUSTED: Resets in 20m",
	}, now)
	if _, err := store.RecordIncident(state.Incident{
		TerminalID:     "t80",
		ConversationID: "conv-80",
		Title:          "my-app",
		CWD:            "/Users/alice/projects/my-app",
		Model:          "gemini-4-neon-high",
		Turn:           7,
		DetectedAt:     now,
		OccurredAt:     now,
		Classification: cls,
	}); err != nil {
		t.Fatalf("seed incident: %v", err)
	}
	if !enabled {
		if _, err := store.DisableAt(now); err != nil {
			t.Fatalf("seed disabled toggle: %v", err)
		}
	}
}

func TestVersionCommandsInjectedVersion(t *testing.T) {
	t.Parallel()

	var out, errBuf bytes.Buffer
	app := &cli.App{
		Version: "1.2.3",
		Stdout:  &out,
		Stderr:  &errBuf,
	}

	if code := app.Run(context.Background(), []string{"--version"}); code != cli.ExitOK {
		t.Fatalf("--version exit = %d, stderr=%q", code, errBuf.String())
	}
	if !strings.Contains(out.String(), "1.2.3") {
		t.Fatalf("--version output = %q", out.String())
	}

	out.Reset()
	errBuf.Reset()
	if code := app.Run(context.Background(), []string{"version", "--json"}); code != cli.ExitOK {
		t.Fatalf("version --json exit = %d, stderr=%q", code, errBuf.String())
	}
	var resp struct {
		OK              bool   `json:"ok"`
		Command         string `json:"command"`
		Version         string `json:"version"`
		ProtocolVersion int    `json:"protocolVersion"`
	}
	if err := json.Unmarshal(out.Bytes(), &resp); err != nil {
		t.Fatalf("parse json: %v (%q)", err, out.String())
	}
	if !resp.OK || resp.Command != "version" || resp.Version != "1.2.3" || resp.ProtocolVersion != cli.ProtocolVersion {
		t.Fatalf("unexpected version json: %+v", resp)
	}

	// Thin cli.Run entry point defaults cleanly without global state mutation.
	out.Reset()
	errBuf.Reset()
	if code := cli.Run(context.Background(), []string{"--version"}, strings.NewReader(""), &out, &errBuf); code != cli.ExitOK {
		t.Fatalf("cli.Run --version exit = %d, stderr=%q", code, errBuf.String())
	}
	if !strings.Contains(out.String(), "herdr-agy-resume dev") {
		t.Fatalf("cli.Run --version output = %q", out.String())
	}
}

func TestHookStopInjectedDependenciesAndFailOpen(t *testing.T) {
	t.Parallel()

	dir := t.TempDir()
	stateFile := filepath.Join(dir, "state.json")
	fixedNow := time.Date(2026, 12, 13, 12, 0, 0, 0, time.UTC)

	// 1. Malformed stdin fails open with exit 0 and `{}`.
	var out, errBuf bytes.Buffer
	appBad := &cli.App{
		Stdin:  strings.NewReader("{bad json"),
		Stdout: &out,
		Stderr: &errBuf,
		Getenv: mapGetenv(map[string]string{
			"HERDR_AGY_RESUME_STATE_FILE": stateFile,
			"HC_TERMINAL_ID":              "t80",
		}),
		Now: func() time.Time { return fixedNow },
	}
	if code := appBad.Run(context.Background(), []string{"hook", "stop"}); code != cli.ExitOK {
		t.Fatalf("hook stop exit = %d, want 0", code)
	}
	if strings.TrimSpace(out.String()) != "{}" {
		t.Fatalf("hook stop stdout = %q, want {}", out.String())
	}

	// 2. Valid timed 429 payload uses injected NewHC, Getenv, and Now.
	fakeHC := &fakeHCClient{
		term: &hc.Terminal{
			Address:    "t80",
			State:      "live",
			Turn:       9,
			Title:      "my-app",
			CWD:        "/Users/alice/projects/my-app",
			Foreground: &hc.Foreground{Name: "agy", PID: 500},
			Status:     &hc.TerminalStatus{App: "antigravity", State: "idle"},
		},
	}
	var gotSocket string
	out.Reset()
	errBuf.Reset()
	appOK := &cli.App{
		Stdin:  strings.NewReader(`{"modelName":"gemini-4-neon-high","terminationReason":"ERROR","error":"HTTP 429 RESOURCE_EXHAUSTED: Resets in 10m"}`),
		Stdout: &out,
		Stderr: &errBuf,
		Getenv: mapGetenv(map[string]string{
			"HERDR_AGY_RESUME_STATE_FILE": stateFile,
			"HC_TERMINAL_ID":              "t80",
			"HC_TERMINAL_SOCKET":          "/tmp/fake-hc.sock",
			"ANTIGRAVITY_CONVERSATION_ID": "conv-hook-1",
		}),
		Now: func() time.Time { return fixedNow },
		NewHC: func(socket string) hc.Client {
			gotSocket = socket
			return fakeHC
		},
	}
	if code := appOK.Run(context.Background(), []string{"hook", "stop"}); code != cli.ExitOK {
		t.Fatalf("hook stop valid exit = %d, want 0", code)
	}
	if strings.TrimSpace(out.String()) != "{}" {
		t.Fatalf("hook stop valid stdout = %q, want {}", out.String())
	}
	if gotSocket != "/tmp/fake-hc.sock" {
		t.Fatalf("NewHC socket = %q, want /tmp/fake-hc.sock", gotSocket)
	}
	st, err := state.NewStore(stateFile).Load()
	if err != nil {
		t.Fatal(err)
	}
	wantResumeAt := fixedNow.Add(10*time.Minute + 20*time.Second)
	if len(st.Queue) != 1 || st.Queue[0].TerminalID != "t80" || st.Queue[0].ConversationID != "conv-hook-1" || !st.Queue[0].ResumeAt.Equal(wantResumeAt) {
		t.Fatalf("unexpected enqueued state: %+v", st.Queue)
	}
}

func TestHookInstallAndUninstallCLI(t *testing.T) {
	t.Parallel()

	dir := t.TempDir()
	hooksFile := filepath.Join(dir, "hooks.json")
	if err := os.WriteFile(hooksFile, []byte(`{"existing":{"Stop":[{"type":"command","command":"echo hi"}]}}`), 0o600); err != nil {
		t.Fatal(err)
	}
	resolvedDefaultBin := filepath.Join(dir, "resolved", "herdr-agy-resume")

	var out, errBuf bytes.Buffer
	app := &cli.App{
		Version: "0.4.0",
		Stdout:  &out,
		Stderr:  &errBuf,
		Getenv: mapGetenv(map[string]string{
			"HERDR_AGY_RESUME_HOOKS_PATH": hooksFile,
		}),
		ResolveBinary: func(explicit string, _ func(string) string) string {
			if explicit != "" {
				return explicit
			}
			return resolvedDefaultBin
		},
	}

	if code := app.Run(context.Background(), []string{"hook", "install", "--json"}); code != cli.ExitOK {
		t.Fatalf("hook install exit = %d, stdout=%q stderr=%q", code, out.String(), errBuf.String())
	}
	var inst struct {
		OK      bool        `json:"ok"`
		Command string      `json:"command"`
		Version string      `json:"version"`
		Hook    hook.Result `json:"hook"`
	}
	if err := json.Unmarshal(out.Bytes(), &inst); err != nil {
		t.Fatalf("parse hook install json: %v (%q)", err, out.String())
	}
	if !inst.OK || inst.Command != "hook install" || inst.Version != "0.4.0" || !inst.Hook.Installed || !inst.Hook.Changed || inst.Hook.Path != hooksFile || inst.Hook.Key != hook.HookKey {
		t.Fatalf("unexpected hook install response: %+v", inst)
	}
	if !strings.Contains(inst.Hook.Command, resolvedDefaultBin) {
		t.Fatalf("expected hook command to use injected resolved binary %q, got %q", resolvedDefaultBin, inst.Hook.Command)
	}
	if !hook.IsInstalled(hooksFile) {
		t.Fatalf("expected hook.IsInstalled=true")
	}

	out.Reset()
	errBuf.Reset()
	if code := app.Run(context.Background(), []string{"hook", "uninstall", "--json"}); code != cli.ExitOK {
		t.Fatalf("hook uninstall exit = %d, stdout=%q stderr=%q", code, out.String(), errBuf.String())
	}
	var uninst struct {
		OK      bool        `json:"ok"`
		Command string      `json:"command"`
		Hook    hook.Result `json:"hook"`
	}
	if err := json.Unmarshal(out.Bytes(), &uninst); err != nil {
		t.Fatalf("parse hook uninstall json: %v (%q)", err, out.String())
	}
	if !uninst.OK || uninst.Command != "hook uninstall" || uninst.Hook.Installed || !uninst.Hook.Changed {
		t.Fatalf("unexpected hook uninstall response: %+v", uninst)
	}
	if hook.IsInstalled(hooksFile) {
		t.Fatalf("expected hook.IsInstalled=false after uninstall")
	}
	raw, err := os.ReadFile(hooksFile)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(raw), `"existing"`) {
		t.Fatalf("unrelated hook lost after CLI uninstall: %s", raw)
	}
}

func TestStatusEnableDisableAndCancelWakeAndSnapshot(t *testing.T) {
	t.Parallel()

	dir := t.TempDir()
	stateFile := filepath.Join(dir, "state.json")
	hooksFile := filepath.Join(dir, "hooks.json")
	t0 := time.Date(2026, 12, 13, 10, 0, 0, 0, time.UTC)
	now := t0

	seedTestState(t, stateFile, t0, true)
	if _, err := hook.Install(hooksFile, filepath.Join(dir, "herdr-agy-resume")); err != nil {
		t.Fatal(err)
	}

	var wakeCalls []string
	var out, errBuf bytes.Buffer
	app := &cli.App{
		Version: "0.4.0",
		Stdout:  &out,
		Stderr:  &errBuf,
		Getenv: mapGetenv(map[string]string{
			"HERDR_AGY_RESUME_STATE_FILE": stateFile,
			"HERDR_AGY_RESUME_HOOKS_PATH": hooksFile,
		}),
		Now:        func() time.Time { return now },
		NotifyWake: func(sp string) { wakeCalls = append(wakeCalls, sp) },
		ProbeDaemon: func(sp, cliVer string, cliProto int) runtimeinfo.Status {
			return runtimeinfo.Status{
				Running:         true,
				PID:             4242,
				Version:         cliVer,
				ProtocolVersion: cliProto,
				Service:         "systemd",
			}
		},
	}

	runJSON := func(args ...string) (int, map[string]any) {
		t.Helper()
		out.Reset()
		errBuf.Reset()
		code := app.Run(context.Background(), args)
		var m map[string]any
		if err := json.Unmarshal(out.Bytes(), &m); err != nil {
			t.Fatalf("args=%v invalid json: %v (stdout=%q stderr=%q)", args, err, out.String(), errBuf.String())
		}
		return code, m
	}

	// Read-only status does not trigger NotifyWake.
	code, m := runJSON("status", "--json")
	if code != cli.ExitOK || m["ok"] != true || m["enabled"] != true || m["version"] != "0.4.0" || m["protocolVersion"] != float64(1) {
		t.Fatalf("unexpected status json: code=%d body=%+v", code, m)
	}
	if len(wakeCalls) != 0 {
		t.Fatalf("status must not call NotifyWake, got %v", wakeCalls)
	}
	q, ok := m["queue"].([]any)
	if !ok || len(q) != 1 {
		t.Fatalf("expected 1 queued item in status json, got %+v", m["queue"])
	}
	if _, hasEntries := m["entries"]; hasEntries {
		t.Fatalf("expected canonical queue key only without duplicate entries key, got %+v", m["entries"])
	}
	hookObj, _ := m["hook"].(map[string]any)
	if hookObj["installed"] != true {
		t.Fatalf("expected hook.installed=true, got %+v", m["hook"])
	}

	// Cancel accepts positional before --json and triggers NotifyWake.
	now = t0.Add(2 * time.Minute)
	code, m = runJSON("cancel", "t80", "--json")
	if code != cli.ExitOK || m["ok"] != true || m["terminalId"] != "t80" || m["cancelled"] != true {
		t.Fatalf("unexpected cancel json: code=%d body=%+v", code, m)
	}
	if q, _ := m["queue"].([]any); len(q) != 0 {
		t.Fatalf("expected empty queue after cancel, got %+v", q)
	}
	if len(wakeCalls) != 1 || wakeCalls[0] != stateFile {
		t.Fatalf("expected 1 NotifyWake on cancel, got %v", wakeCalls)
	}

	// Disable triggers NotifyWake and records injected clock timestamp.
	now = t0.Add(5 * time.Minute)
	code, m = runJSON("disable", "--json")
	if code != cli.ExitOK || m["ok"] != true || m["enabled"] != false {
		t.Fatalf("unexpected disable json: code=%d body=%+v", code, m)
	}
	if len(wakeCalls) != 2 {
		t.Fatalf("expected NotifyWake on disable, got %v", wakeCalls)
	}
	stAfterDisable, err := state.NewStore(stateFile).Load()
	if err != nil {
		t.Fatal(err)
	}
	if !stAfterDisable.DisabledAt.Equal(now) {
		t.Fatalf("DisabledAt = %v, want injected %v", stAfterDisable.DisabledAt, now)
	}

	// Enable triggers NotifyWake and records injected clock timestamp.
	now = t0.Add(8 * time.Minute)
	code, m = runJSON("enable", "--json")
	if code != cli.ExitOK || m["ok"] != true || m["enabled"] != true {
		t.Fatalf("unexpected enable json: code=%d body=%+v", code, m)
	}
	if len(wakeCalls) != 3 {
		t.Fatalf("expected NotifyWake on enable, got %v", wakeCalls)
	}
	stAfterEnable, err := state.NewStore(stateFile).Load()
	if err != nil {
		t.Fatal(err)
	}
	if !stAfterEnable.EnabledAt.Equal(now) {
		t.Fatalf("EnabledAt = %v, want injected %v", stAfterEnable.EnabledAt, now)
	}

	// Missing terminalId returns ExitUsage and structured JSON error without waking.
	code, m = runJSON("cancel", "--json")
	if code != cli.ExitUsage || m["ok"] != false {
		t.Fatalf("expected usage error on cancel without terminalId: code=%d body=%+v", code, m)
	}
	if len(wakeCalls) != 3 {
		t.Fatalf("usage error must not wake daemon, got %v", wakeCalls)
	}
}

func TestAppGetenvFlowsToStoreAndDaemonWithoutProcessEnvLeak(t *testing.T) {
	// Pollute process env so any direct os.Getenv/os.LookupEnv leak fails loudly.
	t.Setenv("HERDR_AGY_RESUME_BACKOFF", "99m")
	t.Setenv("HERDR_AGY_RESUME_WAKE_SETTLE", "1h")

	t.Run("hook stop wires App.Getenv into state.Store", func(t *testing.T) {
		stateFile := filepath.Join(t.TempDir(), "state.json")
		fixedNow := time.Date(2026, 12, 13, 12, 0, 0, 0, time.UTC)
		fakeHC := &fakeHCClient{
			term: &hc.Terminal{
				Address:    "t80",
				State:      "live",
				Turn:       9,
				Title:      "my-app",
				CWD:        "/Users/alice/projects/my-app",
				Foreground: &hc.Foreground{Name: "agy", PID: 500},
				Status:     &hc.TerminalStatus{App: "antigravity", State: "idle"},
			},
		}

		var out, errBuf bytes.Buffer
		app := &cli.App{
			Stdin:  strings.NewReader(`{"modelName":"gemini-4-neon-high","terminationReason":"ERROR","error":"HTTP 503 UNAVAILABLE: No capacity"}`),
			Stdout: &out,
			Stderr: &errBuf,
			Getenv: mapGetenv(map[string]string{
				"HERDR_AGY_RESUME_STATE_FILE": stateFile,
				"HERDR_AGY_RESUME_BACKOFF":    "42s,99s",
				"HC_TERMINAL_ID":              "t80",
			}),
			Now:   func() time.Time { return fixedNow },
			NewHC: func(string) hc.Client { return fakeHC },
		}
		if code := app.Run(context.Background(), []string{"hook", "stop"}); code != cli.ExitOK {
			t.Fatalf("hook stop exit = %d, stderr=%q", code, errBuf.String())
		}

		st, err := state.NewStore(stateFile).Load()
		if err != nil {
			t.Fatal(err)
		}
		wantResumeAt := fixedNow.Add(42 * time.Second)
		if len(st.Queue) != 1 || !st.Queue[0].ResumeAt.Equal(wantResumeAt) {
			t.Fatalf("hook stop queue = %+v, want ResumeAt=%v from App.Getenv", st.Queue, wantResumeAt)
		}
	})

	t.Run("daemon run wires App.Getenv into both Daemon and state.Store", func(t *testing.T) {
		stateFile := filepath.Join(t.TempDir(), "state.json")
		fixedNow := time.Date(2026, 12, 13, 12, 0, 0, 0, time.UTC)

		// Seed an entry that is already overdue on daemon startup (resumeAt = fixedNow - 10m).
		seedStore := state.NewStore(stateFile)
		seedStore.Getenv = mapGetenv(nil)
		if out, err := seedStore.RecordIncident(state.Incident{
			TerminalID: "t80",
			Turn:       4,
			DetectedAt: fixedNow.Add(-12 * time.Minute),
			OccurredAt: fixedNow.Add(-12 * time.Minute),
			Classification: classifier.Classification{
				Kind:          classifier.KindTimedQuota,
				ResetDuration: 100 * time.Second, // +20s buffer => resumeAt = fixedNow - 10m
				Fingerprint:   "fp-overdue",
				Summary:       "HTTP 429 RESOURCE_EXHAUSTED",
			},
		}); err != nil || !out.Enqueued {
			t.Fatalf("seed overdue incident = (%+v, %v)", out, err)
		}

		sentCh := make(chan struct{}, 1)
		fakeHC := &fakeHCClient{
			term: &hc.Terminal{
				Address:    "t80",
				State:      "live",
				Turn:       4,
				Foreground: &hc.Foreground{Name: "agy", PID: 500},
				Status:     &hc.TerminalStatus{App: "antigravity", State: "idle"},
			},
			sendErr: errors.New("temporary send error"),
			onSend: func() {
				select {
				case sentCh <- struct{}{}:
				default:
				}
			},
		}

		var out, errBuf bytes.Buffer
		app := &cli.App{
			Version: "0.9.0",
			Stdout:  &out,
			Stderr:  &errBuf,
			Getenv: mapGetenv(map[string]string{
				"HERDR_AGY_RESUME_STATE_FILE":  stateFile,
				"HERDR_AGY_RESUME_WAKE_SETTLE": "0s",
				"HERDR_AGY_RESUME_BACKOFF":     "37s,77s",
			}),
			Now:   func() time.Time { return fixedNow },
			NewHC: func(string) hc.Client { return fakeHC },
		}

		ctx, cancel := context.WithCancel(context.Background())
		done := make(chan int, 1)
		go func() {
			done <- app.Run(ctx, []string{"daemon", "run", "--tick", "15ms"})
		}()

		select {
		case <-sentCh:
		case <-time.After(2 * time.Second):
			cancel()
			<-done
			t.Fatalf("daemon did not dispatch overdue entry immediately; App.Getenv HERDR_AGY_RESUME_WAKE_SETTLE=0s did not flow into Daemon")
		}

		// Wait for RecordSendFailure to persist the rescheduled ResumeAt using App.Getenv HERDR_AGY_RESUME_BACKOFF=37s.
		wantResumeAt := fixedNow.Add(37 * time.Second)
		deadline := time.Now().Add(2 * time.Second)
		for time.Now().Before(deadline) {
			st, err := state.NewStore(stateFile).Load()
			if err == nil && len(st.Queue) == 1 && st.Queue[0].Attempt == 1 {
				break
			}
			time.Sleep(10 * time.Millisecond)
		}

		cancel()
		if code := <-done; code != cli.ExitOK {
			t.Fatalf("daemon run exit = %d, stderr=%q", code, errBuf.String())
		}

		st, err := state.NewStore(stateFile).Load()
		if err != nil {
			t.Fatal(err)
		}
		if len(st.Queue) != 1 || st.Queue[0].Attempt != 1 || !st.Queue[0].ResumeAt.Equal(wantResumeAt) {
			t.Fatalf("post-failure queue = %+v, want Attempt=1 ResumeAt=%v from App.Getenv", st.Queue, wantResumeAt)
		}
	})
}
