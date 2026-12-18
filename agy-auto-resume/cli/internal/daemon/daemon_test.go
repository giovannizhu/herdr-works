package daemon_test

import (
	"context"
	"os"
	"path/filepath"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/giovannizhu/herdr-works/agy-auto-resume/cli/internal/classifier"
	"github.com/giovannizhu/herdr-works/agy-auto-resume/cli/internal/daemon"
	"github.com/giovannizhu/herdr-works/agy-auto-resume/cli/internal/hc"
	"github.com/giovannizhu/herdr-works/agy-auto-resume/cli/internal/logscan"
	"github.com/giovannizhu/herdr-works/agy-auto-resume/cli/internal/runtimeinfo"
	"github.com/giovannizhu/herdr-works/agy-auto-resume/cli/internal/state"
)

type sentCall struct {
	addr   string
	prompt string
}

type fakeHC struct {
	mu          sync.Mutex
	terms       map[string]*hc.Terminal
	allowNilGet bool
	getCalls    int
	sent        []sentCall
	sendErr     error
	onSend      func(addr, prompt string)
	subAttempts atomic.Int32
	streams     []chan hc.Event
}

var _ hc.Client = (*fakeHC)(nil)

func (f *fakeHC) Get(_ context.Context, addr string) (*hc.Terminal, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.getCalls++
	t := f.terms[addr]
	if t == nil {
		if f.allowNilGet {
			return nil, nil
		}
		return nil, os.ErrNotExist
	}
	cp := *t
	return &cp, nil
}

func (f *fakeHC) GetCalls() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.getCalls
}

func (f *fakeHC) List(_ context.Context) ([]hc.Terminal, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	var out []hc.Terminal
	for _, t := range f.terms {
		if t != nil {
			out = append(out, *t)
		}
	}
	return out, nil
}

func (f *fakeHC) Send(_ context.Context, addr, prompt string) error {
	f.mu.Lock()
	f.sent = append(f.sent, sentCall{addr: addr, prompt: prompt})
	err := f.sendErr
	cb := f.onSend
	f.mu.Unlock()
	if cb != nil {
		cb(addr, prompt)
	}
	return err
}

func (f *fakeHC) Sent() []sentCall {
	f.mu.Lock()
	defer f.mu.Unlock()
	out := make([]sentCall, len(f.sent))
	copy(out, f.sent)
	return out
}

func (f *fakeHC) SubscribeEvents(ctx context.Context, onEvent func(hc.Event)) error {
	idx := int(f.subAttempts.Add(1)) - 1
	f.mu.Lock()
	var ch chan hc.Event
	if idx < len(f.streams) {
		ch = f.streams[idx]
	}
	f.mu.Unlock()
	if ch == nil {
		<-ctx.Done()
		return ctx.Err()
	}
	for {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case ev, ok := <-ch:
			if !ok {
				return nil // simulate stream drop -> daemon should reconnect
			}
			onEvent(ev)
		}
	}
}

func durPtr(d time.Duration) *time.Duration {
	return &d
}

func seedIncident(t *testing.T, store *state.Store, terminalID string, detectedAt, resumeAt time.Time, turn int, fp string) {
	t.Helper()
	const buf = time.Duration(state.DefaultBufferSeconds) * time.Second
	resetDur := resumeAt.Sub(detectedAt) - buf
	occurredAt := detectedAt
	if resetDur <= 0 {
		resetDur = time.Minute
		occurredAt = resumeAt.Add(-(resetDur + buf))
	}
	out, err := store.RecordIncident(state.Incident{
		TerminalID: terminalID,
		Turn:       turn,
		DetectedAt: detectedAt,
		OccurredAt: occurredAt,
		Classification: classifier.Classification{
			Kind:          classifier.KindTimedQuota,
			ResetDuration: resetDur,
			Fingerprint:   fp,
			Summary:       "HTTP 429 RESOURCE_EXHAUSTED",
		},
	})
	if err != nil || !out.Enqueued {
		t.Fatalf("seedIncident(%s) = (%+v, %v)", terminalID, out, err)
	}
}

func TestTickWaitsUntilResumeAtThenDispatchesViaPreSendGate(t *testing.T) {
	store := state.NewStore(filepath.Join(t.TempDir(), "state.json"))
	now := time.Date(2026, 12, 10, 10, 0, 0, 0, time.UTC)
	resumeAt := now.Add(5 * time.Minute)

	seedIncident(t, store, "t80", now, resumeAt, 4, "fp-1")

	client := &fakeHC{
		terms: map[string]*hc.Terminal{
			"t80": {
				Address:    "t80",
				State:      "live",
				Turn:       4,
				Foreground: &hc.Foreground{Name: "agy", PID: 123},
				Status:     &hc.TerminalStatus{App: "antigravity", State: "done"},
			},
		},
	}

	cur := now
	d := &daemon.Daemon{
		Store:           store,
		HC:              client,
		Now:             func() time.Time { return cur },
		Version:         "0.1.0",
		ProtocolVersion: 1,
	}

	// 1 second before resumeAt -> must not dispatch.
	cur = resumeAt.Add(-1 * time.Second)
	rep := d.Tick(context.Background())
	if rep.Dispatched != 0 || len(client.Sent()) != 0 {
		t.Fatalf("dispatched early: rep=%+v sent=%+v", rep, client.Sent())
	}

	// At resumeAt -> passes Pre-Send Gate and dispatches "continue".
	cur = resumeAt
	rep = d.Tick(context.Background())
	if rep.Dispatched != 1 {
		t.Fatalf("Dispatched = %d, want 1", rep.Dispatched)
	}
	sent := client.Sent()
	if len(sent) != 1 || sent[0].addr != "t80" || sent[0].prompt != "continue" {
		t.Fatalf("unexpected sent calls: %+v", sent)
	}

	st, err := store.Load()
	if err != nil {
		t.Fatal(err)
	}
	if len(st.Queue) != 0 {
		t.Fatalf("expected queue cleared after dispatch, got %+v", st.Queue)
	}
}

func TestTickPreSendGateAllowsAndRejectsAllInvariants(t *testing.T) {
	now := time.Date(2026, 12, 10, 10, 0, 0, 0, time.UTC)

	t.Run("allows live idle, done, and empty-status mixed-case state on unchanged turn", func(t *testing.T) {
		allowCases := []struct {
			name   string
			state  string
			status *hc.TerminalStatus
		}{
			{name: "live idle", state: "live", status: &hc.TerminalStatus{App: "antigravity", State: "idle"}},
			{name: "live done", state: "live", status: &hc.TerminalStatus{App: "antigravity", State: "done"}},
			{name: "mixed-case whitespace live with nil status", state: "  LIVE  ", status: nil},
			{name: "live with empty status state", state: "live", status: &hc.TerminalStatus{App: "antigravity", State: ""}},
		}

		for _, tc := range allowCases {
			t.Run(tc.name, func(t *testing.T) {
				store := state.NewStore(filepath.Join(t.TempDir(), "state.json"))
				seedIncident(t, store, "t80", now, now, 12, "fp-allow")

				client := &fakeHC{
					terms: map[string]*hc.Terminal{
						"t80": {
							Address:    "t80",
							State:      tc.state,
							Turn:       12,
							Foreground: &hc.Foreground{Name: "agy", PID: 123},
							Status:     tc.status,
						},
					},
				}

				d := &daemon.Daemon{
					Store: store,
					HC:    client,
					Now:   func() time.Time { return now },
				}

				rep := d.Tick(context.Background())
				if rep.Dispatched != 1 || rep.Rejected != 0 || len(client.Sent()) != 1 {
					t.Fatalf("rep=%+v sent=%+v, want Dispatched=1 Rejected=0 sent=1", rep, client.Sent())
				}
				st, err := store.Load()
				if err != nil {
					t.Fatal(err)
				}
				if len(st.Queue) != 0 {
					t.Fatalf("expected queue cleared after dispatch, got %+v", st.Queue)
				}
			})
		}
	})

	t.Run("exits early without reloading or polling when host toggle is already disabled", func(t *testing.T) {
		statePath := filepath.Join(t.TempDir(), "state.json")
		raw := `{"schemaVersion":1,"enabled":false,"queue":[{"terminalId":"t80","turn":12,"fingerprint":"fp-d1","resumeAt":"2026-12-10T10:00:00Z"},{"terminalId":"t81","turn":12,"fingerprint":"fp-d2","resumeAt":"2026-12-10T10:00:00Z"}]}`
		if err := os.WriteFile(statePath, []byte(raw), 0o600); err != nil {
			t.Fatal(err)
		}
		store := state.NewStore(statePath)

		client := &fakeHC{
			terms: map[string]*hc.Terminal{
				"t80": {
					Address:    "t80",
					State:      "live",
					Turn:       12,
					Foreground: &hc.Foreground{Name: "agy", PID: 123},
					Status:     &hc.TerminalStatus{App: "antigravity", State: "idle"},
				},
				"t81": {
					Address:    "t81",
					State:      "live",
					Turn:       12,
					Foreground: &hc.Foreground{Name: "agy", PID: 124},
					Status:     &hc.TerminalStatus{App: "antigravity", State: "idle"},
				},
			},
		}

		d := &daemon.Daemon{
			Store: store,
			HC:    client,
			Now:   func() time.Time { return now },
		}

		rep := d.Tick(context.Background())
		if rep.Checked != 0 || rep.Dispatched != 0 || rep.Rejected != 0 || len(client.Sent()) != 0 {
			t.Fatalf("pre-disabled host: rep=%+v sent=%+v, want zero work", rep, client.Sent())
		}
		if client.GetCalls() != 0 {
			t.Fatalf("pre-disabled host must not call hc.Get, got %d calls", client.GetCalls())
		}
	})

	t.Run("rejects via Pre-Send Gate and stops tick when host toggle is disabled concurrently mid-tick", func(t *testing.T) {
		store := state.NewStore(filepath.Join(t.TempDir(), "state.json"))
		seedIncident(t, store, "t80", now, now, 12, "fp-first")
		seedIncident(t, store, "t81", now, now, 12, "fp-second")
		seedIncident(t, store, "t82", now, now, 12, "fp-third")

		client := &fakeHC{
			terms: map[string]*hc.Terminal{
				"t80": {
					Address:    "t80",
					State:      "live",
					Turn:       12,
					Foreground: &hc.Foreground{Name: "agy", PID: 123},
					Status:     &hc.TerminalStatus{App: "antigravity", State: "idle"},
				},
				"t81": {
					Address:    "t81",
					State:      "live",
					Turn:       12,
					Foreground: &hc.Foreground{Name: "agy", PID: 124},
					Status:     &hc.TerminalStatus{App: "antigravity", State: "idle"},
				},
				"t82": {
					Address:    "t82",
					State:      "live",
					Turn:       12,
					Foreground: &hc.Foreground{Name: "agy", PID: 125},
					Status:     &hc.TerminalStatus{App: "antigravity", State: "idle"},
				},
			},
			onSend: func(addr, _ string) {
				if addr == "t80" {
					if _, err := store.DisableAt(now); err != nil {
						t.Errorf("concurrent DisableAt failed: %v", err)
					}
				}
			},
		}

		d := &daemon.Daemon{
			Store: store,
			HC:    client,
			Now:   func() time.Time { return now },
		}

		rep := d.Tick(context.Background())
		if rep.Checked != 2 || rep.Dispatched != 1 || rep.Rejected != 1 {
			t.Fatalf("concurrent disable: rep=%+v, want Checked=2 Dispatched=1 Rejected=1", rep)
		}
		if client.GetCalls() != 1 {
			t.Fatalf("concurrent disable must not call hc.Get for disabled entries, got %d calls", client.GetCalls())
		}
		sent := client.Sent()
		if len(sent) != 1 || sent[0].addr != "t80" {
			t.Fatalf("sent=%+v, want only t80 dispatched before disable", sent)
		}
	})

	rejectCases := []struct {
		name        string
		term        *hc.Terminal
		allowNilGet bool
	}{
		{
			name: "terminal missing (hc get error)",
			term: nil,
		},
		{
			name:        "terminal missing (nil terminal)",
			term:        nil,
			allowNilGet: true,
		},
		{
			name: "terminal not live",
			term: &hc.Terminal{
				Address:    "t80",
				State:      "finished",
				Turn:       12,
				Foreground: &hc.Foreground{Name: "agy", PID: 123},
				Status:     &hc.TerminalStatus{App: "antigravity", State: "idle"},
			},
		},
		{
			name: "foreground not agy (shell)",
			term: &hc.Terminal{
				Address:    "t80",
				State:      "live",
				Turn:       12,
				Foreground: &hc.Foreground{Name: "zsh", PID: 123},
				Status:     &hc.TerminalStatus{App: "antigravity", State: "idle"},
			},
		},
		{
			name: "foreground missing",
			term: &hc.Terminal{
				Address:    "t80",
				State:      "live",
				Turn:       12,
				Foreground: nil,
				Status:     &hc.TerminalStatus{App: "antigravity", State: "idle"},
			},
		},
		{
			name: "status working",
			term: &hc.Terminal{
				Address:    "t80",
				State:      "live",
				Turn:       12,
				Foreground: &hc.Foreground{Name: "agy", PID: 123},
				Status:     &hc.TerminalStatus{App: "antigravity", State: "  WORKING  "},
			},
		},
		{
			name: "status blocked",
			term: &hc.Terminal{
				Address:    "t80",
				State:      "live",
				Turn:       12,
				Foreground: &hc.Foreground{Name: "agy", PID: 123},
				Status:     &hc.TerminalStatus{App: "antigravity", State: " Blocked "},
			},
		},
		{
			name: "turn changed",
			term: &hc.Terminal{
				Address:    "t80",
				State:      "live",
				Turn:       13,
				Foreground: &hc.Foreground{Name: "agy", PID: 123},
				Status:     &hc.TerminalStatus{App: "antigravity", State: "idle"},
			},
		},
	}

	for _, tc := range rejectCases {
		t.Run("rejects "+tc.name, func(t *testing.T) {
			store := state.NewStore(filepath.Join(t.TempDir(), "state.json"))
			seedIncident(t, store, "t80", now, now, 12, "fp-reject")

			terms := map[string]*hc.Terminal{}
			if tc.term != nil {
				terms["t80"] = tc.term
			}
			client := &fakeHC{
				terms:       terms,
				allowNilGet: tc.allowNilGet,
			}

			d := &daemon.Daemon{
				Store: store,
				HC:    client,
				Now:   func() time.Time { return now },
			}

			rep := d.Tick(context.Background())
			if rep.Dispatched != 0 || rep.Rejected != 1 || len(client.Sent()) != 0 {
				t.Fatalf("unexpected report: %+v sent=%+v", rep, client.Sent())
			}

			st, err := store.Load()
			if err != nil {
				t.Fatal(err)
			}
			if len(st.Queue) != 0 {
				t.Fatalf("expected rejected entry removed from queue, got %+v", st.Queue)
			}
		})
	}
}

func TestRunPublishesLiveRuntimeAndDispatchesOnTick(t *testing.T) {
	statePath := filepath.Join(t.TempDir(), "state.json")
	store := state.NewStore(statePath)
	now := time.Date(2026, 12, 10, 10, 0, 0, 0, time.UTC)

	seedIncident(t, store, "t80", now, now, 1, "fp-run")

	client := &fakeHC{
		terms: map[string]*hc.Terminal{
			"t80": {
				Address:    "t80",
				State:      "live",
				Turn:       1,
				Foreground: &hc.Foreground{Name: "agy", PID: 123},
				Status:     &hc.TerminalStatus{App: "antigravity", State: "idle"},
			},
		},
	}

	d := &daemon.Daemon{
		Store:           store,
		HC:              client,
		Probe:           &fakeProbe{},
		Now:             func() time.Time { return now },
		Version:         "0.1.0",
		ProtocolVersion: 1,
		Service:         "foreground",
		TickInterval:    15 * time.Millisecond,
	}

	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() {
		done <- d.Run(ctx)
	}()

	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		st := runtimeinfo.Probe(statePath, "0.2.0", 1)
		if st.Running && st.Version == "0.1.0" && st.RestartRequired && len(client.Sent()) == 1 {
			break
		}
		time.Sleep(15 * time.Millisecond)
	}

	st := runtimeinfo.Probe(statePath, "0.2.0", 1)
	if !st.Running || !st.RestartRequired {
		cancel()
		t.Fatalf("expected live daemon with restartRequired=true, got %+v", st)
	}
	if len(client.Sent()) != 1 {
		cancel()
		t.Fatalf("expected 1 dispatched send, got %+v", client.Sent())
	}

	cancel()
	if err := <-done; err != nil {
		t.Fatalf("Run returned error: %v", err)
	}
	if after := runtimeinfo.Probe(statePath, "0.1.0", 1); after.Running {
		t.Fatalf("expected daemon runtime cleaned up after shutdown")
	}
}

type fakeProbe struct {
	byPID map[int]logscan.OpenFiles
}

func (p *fakeProbe) InspectPID(_ context.Context, pid int) (logscan.OpenFiles, error) {
	return p.byPID[pid], nil
}

func TestEventsAutoCancelAndReconnectOnDrop(t *testing.T) {
	store := state.NewStore(filepath.Join(t.TempDir(), "state.json"))
	now := time.Date(2026, 12, 10, 10, 0, 0, 0, time.UTC)

	for _, id := range []string{"t1", "t2", "t3", "t4", "t5"} {
		seedIncident(t, store, id, now, now.Add(1*time.Hour), 5, "fp-"+id)
	}

	stream1 := make(chan hc.Event, 4)
	stream2 := make(chan hc.Event, 8)
	client := &fakeHC{
		terms: map[string]*hc.Terminal{
			"t5": {Address: "t5", State: "live", Turn: 5, Foreground: &hc.Foreground{Name: "zsh", PID: 55}},
		},
		streams: []chan hc.Event{stream1, stream2},
	}

	d := &daemon.Daemon{
		Store:              store,
		HC:                 client,
		Probe:              &fakeProbe{},
		Now:                func() time.Time { return now },
		Version:            "0.1.0",
		ProtocolVersion:    1,
		TickInterval:       50 * time.Millisecond,
		EventReconnectBase: 10 * time.Millisecond,
	}

	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() { done <- d.Run(ctx) }()

	// Stream 1: cancel t1 via status=working, then drop stream1 to verify reconnect!
	stream1 <- hc.Event{Kind: "status", TerminalID: "t1", Status: &hc.TerminalStatus{App: "antigravity", State: "working"}}
	close(stream1)

	// Stream 2 (after reconnect): cancel t2 via turn advance, t3 via finished, t4 via foreground exit, t5 via status null + hc get zsh.
	turn6 := 6
	stream2 <- hc.Event{Kind: "turn", TerminalID: "t2", Turn: &turn6}
	stream2 <- hc.Event{Kind: "finished", TerminalID: "t3"}
	stream2 <- hc.Event{Kind: "foreground", TerminalID: "t4", Foreground: &hc.Foreground{Name: "bash", PID: 44}}
	stream2 <- hc.Event{Kind: "status", TerminalID: "t5", StatusCleared: true}

	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		st, _ := store.Load()
		if len(st.Queue) == 0 && client.subAttempts.Load() >= 2 {
			break
		}
		time.Sleep(15 * time.Millisecond)
	}

	cancel()
	if err := <-done; err != nil {
		t.Fatalf("Run error: %v", err)
	}

	if attempts := client.subAttempts.Load(); attempts < 2 {
		t.Fatalf("expected reconnect after drop (>=2 attempts), got %d", attempts)
	}
	st, err := store.Load()
	if err != nil {
		t.Fatal(err)
	}
	if len(st.Queue) != 0 {
		t.Fatalf("expected all 5 entries auto-cancelled by hc events, remaining: %+v", st.Queue)
	}
}

func TestWakeAndStartupSettleWindowBeforeCatchUpPreSendGate(t *testing.T) {
	t0 := time.Date(2026, 12, 10, 10, 0, 0, 0, time.UTC)

	t.Run("daemon startup with past-due entries waits settle window then dispatches live and prunes vanished/shell", func(t *testing.T) {
		store := state.NewStore(filepath.Join(t.TempDir(), "state.json"))
		for _, id := range []string{"t-live", "t-shell", "t-gone"} {
			seedIncident(t, store, id, t0, t0.Add(10*time.Minute), 4, "fp-"+id)
		}

		client := &fakeHC{
			terms: map[string]*hc.Terminal{
				"t-live":  {Address: "t-live", State: "live", Turn: 4, Foreground: &hc.Foreground{Name: "agy", PID: 10}, Status: &hc.TerminalStatus{App: "antigravity", State: "idle"}},
				"t-shell": {Address: "t-shell", State: "live", Turn: 4, Foreground: &hc.Foreground{Name: "zsh", PID: 11}, Status: &hc.TerminalStatus{State: "idle"}},
				// t-gone is absent (vanished during reboot)
			},
		}

		wall := t0.Add(2 * time.Hour) // already past resumeAt on startup
		mono := time.Date(2026, 12, 10, 12, 0, 0, 0, time.UTC)

		d := &daemon.Daemon{
			Store:        store,
			HC:           client,
			Now:          func() time.Time { return wall },
			MonotonicNow: func() time.Time { return mono },
			WakeSettle:   durPtr(5 * time.Second),
		}

		// Tick at t+0s and t+4s: still inside 5s settle window -> must NOT dispatch or prune yet!
		rep := d.Tick(context.Background())
		if !rep.Settling || rep.Dispatched != 0 || len(client.Sent()) != 0 {
			t.Fatalf("at 0s: rep=%+v sent=%+v, want Settling=true Dispatched=0", rep, client.Sent())
		}
		mono = mono.Add(4 * time.Second)
		rep = d.Tick(context.Background())
		if !rep.Settling || rep.Dispatched != 0 || len(client.Sent()) != 0 {
			t.Fatalf("at 4s: rep=%+v sent=%+v, want Settling=true Dispatched=0", rep, client.Sent())
		}

		// Tick at t+5s: settle complete -> dispatches t-live, prunes t-shell and t-gone!
		mono = mono.Add(1 * time.Second)
		rep = d.Tick(context.Background())
		if rep.Settling || rep.Dispatched != 1 || rep.Rejected != 2 {
			t.Fatalf("at 5s: rep=%+v, want Settling=false Dispatched=1 Rejected=2", rep)
		}
		sent := client.Sent()
		if len(sent) != 1 || sent[0].addr != "t-live" {
			t.Fatalf("sent = %+v, want only t-live", sent)
		}
		st, _ := store.Load()
		if len(st.Queue) != 0 {
			t.Fatalf("expected queue cleared after catch-up, got %+v", st.Queue)
		}
	})

	t.Run("sleep wake wall-clock jump past resumeAt waits settle window before catch-up", func(t *testing.T) {
		store := state.NewStore(filepath.Join(t.TempDir(), "state.json"))
		seedIncident(t, store, "t-sleep", t0, t0.Add(1*time.Hour), 9, "fp-sleep")
		client := &fakeHC{
			terms: map[string]*hc.Terminal{
				"t-sleep": {Address: "t-sleep", State: "live", Turn: 9, Foreground: &hc.Foreground{Name: "agy", PID: 20}, Status: &hc.TerminalStatus{App: "antigravity", State: "done"}},
			},
		}

		wall := t0
		mono := t0
		d := &daemon.Daemon{
			Store:        store,
			HC:           client,
			Now:          func() time.Time { return wall },
			MonotonicNow: func() time.Time { return mono },
			WakeSettle:   durPtr(5 * time.Second),
		}

		// Initial tick at t0 (not due yet).
		if rep := d.Tick(context.Background()); rep.Settling || rep.Dispatched != 0 {
			t.Fatalf("initial tick = %+v", rep)
		}

		// Simulate host sleep: wall clock jumps +3h while monotonic clock only advances 1s!
		wall = t0.Add(3 * time.Hour)
		mono = mono.Add(1 * time.Second)
		if rep := d.Tick(context.Background()); !rep.Settling || len(client.Sent()) != 0 {
			t.Fatalf("immediately after wake jump = %+v, want Settling=true", rep)
		}

		// After 5s settle passes -> Pre-Send Gate passes and dispatches catch-up!
		mono = mono.Add(5 * time.Second)
		if rep := d.Tick(context.Background()); rep.Settling || rep.Dispatched != 1 {
			t.Fatalf("after 5s wake settle = %+v, want Dispatched=1", rep)
		}
	})
}

func TestWakeSettleExplicitZeroAndInjectedGetenv(t *testing.T) {
	// Pollute process env so any direct os.LookupEnv/os.Getenv leak fails loudly.
	t.Setenv("HERDR_AGY_RESUME_WAKE_SETTLE", "1h")

	if want := time.Duration(state.DefaultWakeSettleSeconds) * time.Second; daemon.DefaultWakeSettle != want {
		t.Fatalf("DefaultWakeSettle = %v, want %v (from state.DefaultWakeSettleSeconds)", daemon.DefaultWakeSettle, want)
	}

	t0 := time.Date(2026, 12, 10, 10, 0, 0, 0, time.UTC)

	newOverdueFixture := func(t *testing.T, stateJSON string) (*state.Store, *fakeHC) {
		t.Helper()
		path := filepath.Join(t.TempDir(), "state.json")
		if stateJSON != "" {
			if err := os.WriteFile(path, []byte(stateJSON), 0o600); err != nil {
				t.Fatal(err)
			}
		}
		store := state.NewStore(path)
		seedIncident(t, store, "t80", t0, t0.Add(10*time.Minute), 4, "fp-zero")
		client := &fakeHC{
			terms: map[string]*hc.Terminal{
				"t80": {Address: "t80", State: "live", Turn: 4, Foreground: &hc.Foreground{Name: "agy", PID: 10}, Status: &hc.TerminalStatus{App: "antigravity", State: "idle"}},
			},
		}
		return store, client
	}

	t.Run("explicit WakeSettle 0 disables startup and sleep-wake settle even with env and config overrides", func(t *testing.T) {
		store, client := newOverdueFixture(t, `{"schemaVersion":1,"enabled":true,"config":{"wakeSettleSeconds":20}}`)
		wall := t0.Add(2 * time.Hour)
		mono := t0.Add(2 * time.Hour)
		d := &daemon.Daemon{
			Store: store,
			HC:    client,
			Getenv: func(k string) string {
				if k == "HERDR_AGY_RESUME_WAKE_SETTLE" {
					return "30s"
				}
				return ""
			},
			Now:          func() time.Time { return wall },
			MonotonicNow: func() time.Time { return mono },
			WakeSettle:   durPtr(0),
		}

		rep := d.Tick(context.Background())
		if rep.Settling || rep.Dispatched != 1 {
			t.Fatalf("startup with WakeSettle=0: rep=%+v, want Settling=false Dispatched=1", rep)
		}

		// Queue another entry, then simulate a +3h sleep/wake wall-clock jump: still must not settle.
		seedIncident(t, store, "t81", wall, wall.Add(10*time.Minute), 1, "fp-wake-0")
		client.terms["t81"] = &hc.Terminal{Address: "t81", State: "live", Turn: 1, Foreground: &hc.Foreground{Name: "agy", PID: 11}, Status: &hc.TerminalStatus{App: "antigravity", State: "idle"}}
		wall = wall.Add(3 * time.Hour)
		mono = mono.Add(1 * time.Second)
		rep = d.Tick(context.Background())
		if rep.Settling || rep.Dispatched != 1 {
			t.Fatalf("sleep-wake jump with WakeSettle=0: rep=%+v, want Settling=false Dispatched=1", rep)
		}
	})

	t.Run("unset WakeSettle honors injected Getenv 0s over config and process env", func(t *testing.T) {
		store, client := newOverdueFixture(t, `{"schemaVersion":1,"enabled":true,"config":{"wakeSettleSeconds":20}}`)
		wall := t0.Add(2 * time.Hour)
		mono := wall
		d := &daemon.Daemon{
			Store: store,
			HC:    client,
			Getenv: func(k string) string {
				if k == "HERDR_AGY_RESUME_WAKE_SETTLE" {
					return "0s"
				}
				return ""
			},
			Now:          func() time.Time { return wall },
			MonotonicNow: func() time.Time { return mono },
		}
		rep := d.Tick(context.Background())
		if rep.Settling || rep.Dispatched != 1 {
			t.Fatalf("injected Getenv 0s: rep=%+v, want Settling=false Dispatched=1", rep)
		}
	})

	t.Run("unset WakeSettle honors injected Getenv positive duration without process env leak", func(t *testing.T) {
		store, client := newOverdueFixture(t, "")
		wall := t0.Add(2 * time.Hour)
		mono := wall
		d := &daemon.Daemon{
			Store: store,
			HC:    client,
			Getenv: func(k string) string {
				if k == "HERDR_AGY_RESUME_WAKE_SETTLE" {
					return "8s"
				}
				return ""
			},
			Now:          func() time.Time { return wall },
			MonotonicNow: func() time.Time { return mono },
		}
		if rep := d.Tick(context.Background()); !rep.Settling {
			t.Fatalf("at 0s: rep=%+v, want Settling=true", rep)
		}
		mono = mono.Add(7 * time.Second)
		if rep := d.Tick(context.Background()); !rep.Settling {
			t.Fatalf("at 7s: rep=%+v, want Settling=true", rep)
		}
		mono = mono.Add(1 * time.Second)
		if rep := d.Tick(context.Background()); rep.Settling || rep.Dispatched != 1 {
			t.Fatalf("at 8s: rep=%+v, want Settling=false Dispatched=1", rep)
		}
	})

	t.Run("unset WakeSettle and empty Getenv fall back to HostConfig then DefaultWakeSettle", func(t *testing.T) {
		store, client := newOverdueFixture(t, `{"schemaVersion":1,"enabled":true,"config":{"wakeSettleSeconds":3}}`)
		wall := t0.Add(2 * time.Hour)
		mono := wall
		d := &daemon.Daemon{
			Store:        store,
			HC:           client,
			Getenv:       func(string) string { return "" },
			Now:          func() time.Time { return wall },
			MonotonicNow: func() time.Time { return mono },
		}
		if rep := d.Tick(context.Background()); !rep.Settling {
			t.Fatalf("config 3s at 0s: rep=%+v, want Settling=true", rep)
		}
		mono = mono.Add(2 * time.Second)
		if rep := d.Tick(context.Background()); !rep.Settling {
			t.Fatalf("config 3s at 2s: rep=%+v, want Settling=true", rep)
		}
		mono = mono.Add(1 * time.Second)
		if rep := d.Tick(context.Background()); rep.Settling || rep.Dispatched != 1 {
			t.Fatalf("config 3s at 3s: rep=%+v, want Dispatched=1", rep)
		}

		// DefaultWakeSettle fallback when config wakeSettleSeconds is unset.
		storeDef, clientDef := newOverdueFixture(t, "")
		monoDef := wall
		dDef := &daemon.Daemon{
			Store:        storeDef,
			HC:           clientDef,
			Getenv:       func(string) string { return "" },
			Now:          func() time.Time { return wall },
			MonotonicNow: func() time.Time { return monoDef },
		}
		if rep := dDef.Tick(context.Background()); !rep.Settling {
			t.Fatalf("default settle at 0s: rep=%+v, want Settling=true", rep)
		}
		monoDef = monoDef.Add(daemon.DefaultWakeSettle - time.Second)
		if rep := dDef.Tick(context.Background()); !rep.Settling {
			t.Fatalf("default settle before end: rep=%+v, want Settling=true", rep)
		}
		monoDef = monoDef.Add(time.Second)
		if rep := dDef.Tick(context.Background()); rep.Settling || rep.Dispatched != 1 {
			t.Fatalf("default settle at end: rep=%+v, want Dispatched=1", rep)
		}
	})
}

func TestDaemonInjectedGetenvOverridesEventReconnectWithoutProcessEnvLeak(t *testing.T) {
	// Pollute process env so direct os.Getenv would stall reconnect for 1h.
	t.Setenv("HERDR_AGY_RESUME_EVENT_RECONNECT", "1h")
	t.Setenv("HERDR_AGY_RESUME_LOGSCAN_INTERVAL", "1h")

	store := state.NewStore(filepath.Join(t.TempDir(), "state.json"))
	stream1 := make(chan hc.Event)
	stream2 := make(chan hc.Event, 1)
	close(stream1) // drop immediately so reconnect delay is exercised
	client := &fakeHC{
		streams: []chan hc.Event{stream1, stream2},
	}

	d := &daemon.Daemon{
		Store: store,
		HC:    client,
		Probe: &fakeProbe{},
		Getenv: func(k string) string {
			switch k {
			case "HERDR_AGY_RESUME_EVENT_RECONNECT":
				return "10ms"
			case "HERDR_AGY_RESUME_LOGSCAN_INTERVAL":
				return "50ms"
			default:
				return ""
			}
		},
		TickInterval: 50 * time.Millisecond,
	}

	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() { done <- d.Run(ctx) }()

	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		if client.subAttempts.Load() >= 2 {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	cancel()
	if err := <-done; err != nil {
		t.Fatalf("Run error: %v", err)
	}
	if attempts := client.subAttempts.Load(); attempts < 2 {
		t.Fatalf("expected reconnect via injected HERDR_AGY_RESUME_EVENT_RECONNECT=10ms, got %d attempts", attempts)
	}
}

func TestDaemonRunExitsCleanlyOnRequestStop(t *testing.T) {
	dir := t.TempDir()
	statePath := filepath.Join(dir, "state.json")
	store := state.NewStore(statePath)

	d := &daemon.Daemon{
		Store:           store,
		HC:              &fakeHC{},
		Probe:           &fakeProbe{},
		Version:         "0.3.0",
		ProtocolVersion: 1,
		Service:         "windows",
		TickInterval:    50 * time.Millisecond,
		LogScanInterval: 50 * time.Millisecond,
	}

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	done := make(chan error, 1)
	go func() {
		done <- d.Run(ctx)
	}()

	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		if st := runtimeinfo.Probe(statePath, "0.3.0", 1); st.Running {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	if st := runtimeinfo.Probe(statePath, "0.3.0", 1); !st.Running {
		t.Fatalf("daemon did not become ready in time")
	}

	if !runtimeinfo.RequestStop(statePath) {
		t.Fatalf("expected RequestStop to return true")
	}

	select {
	case err := <-done:
		if err != nil {
			t.Fatalf("Daemon.Run returned error: %v", err)
		}
	case <-time.After(2 * time.Second):
		t.Fatalf("timed out waiting for Daemon.Run to exit after RequestStop")
	}

	if st := runtimeinfo.Probe(statePath, "0.3.0", 1); st.Running {
		t.Fatalf("expected daemon runtime metadata cleaned up after graceful stop, got %+v", st)
	}
}

func TestHandleEventTurnAdvanceTriggersAtomicProgressReset(t *testing.T) {
	store := state.NewStore(filepath.Join(t.TempDir(), "state.json"))
	t0 := time.Date(2026, 12, 10, 10, 0, 0, 0, time.UTC)

	// Build a 1-failure awaiting-outcome streak on turn 5.
	seedIncident(t, store, "t80", t0, t0.Add(time.Minute), 4, "fp-1")
	_ = store.RecordDispatch("t80", 4, "fp-1", t0.Add(time.Minute))
	seedIncident(t, store, "t80", t0.Add(time.Minute+10*time.Second), t0.Add(4*time.Minute), 5, "fp-2")
	_ = store.RecordDispatch("t80", 5, "fp-2", t0.Add(4*time.Minute))

	d := &daemon.Daemon{
		Store: store,
		HC:    &fakeHC{},
		Now:   func() time.Time { return t0.Add(4*time.Minute + 5*time.Second) },
	}

	// Turn +1 does not reset.
	turn6 := 6
	d.HandleEvent(context.Background(), hc.Event{Kind: "turn", TerminalID: "t80", Turn: &turn6})
	st, _ := store.Load()
	if st.RetryStates["t80"].ConsecutiveFailures != 1 {
		t.Fatalf("expected streak preserved at turn 6, got %+v", st.RetryStates["t80"])
	}

	// Turn +2 resets progress atomically.
	turn7 := 7
	d.HandleEvent(context.Background(), hc.Event{Kind: "turn", TerminalID: "t80", Turn: &turn7})
	st, _ = store.Load()
	if st.RetryStates["t80"].ConsecutiveFailures != 0 || st.RetryStates["t80"].AwaitingOutcome {
		t.Fatalf("expected Progress Reset at turn 7, got %+v", st.RetryStates["t80"])
	}
}
