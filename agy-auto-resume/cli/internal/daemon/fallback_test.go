package daemon_test

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/giovannizhu/herdr-works/agy-auto-resume/cli/internal/daemon"
	"github.com/giovannizhu/herdr-works/agy-auto-resume/cli/internal/hc"
	"github.com/giovannizhu/herdr-works/agy-auto-resume/cli/internal/logscan"
	"github.com/giovannizhu/herdr-works/agy-auto-resume/cli/internal/state"
)

func TestFallbackLogScanQueuesPreExistingSessionAndDeduplicates(t *testing.T) {
	dir := t.TempDir()
	store := state.NewStore(filepath.Join(dir, "state.json"))
	now := time.Date(2026, 12, 10, 10, 5, 0, 0, time.UTC)

	logPath := filepath.Join(dir, "cli-20261210_100000.log")
	logContent := "E1210 10:01:00.000000 10 errorreport.go:282] agent executor error: HTTP 429 RESOURCE_EXHAUSTED: Resets in 20m\n"
	if err := os.WriteFile(logPath, []byte(logContent), 0o600); err != nil {
		t.Fatal(err)
	}

	client := &fakeHC{
		terms: map[string]*hc.Terminal{
			"t80": {
				Address:    "t80",
				Agent:      "antigravity",
				State:      "live",
				Turn:       7,
				Title:      "my-app",
				CWD:        "/Users/alice/my-app",
				Foreground: &hc.Foreground{Name: "agy", PID: 777},
				Status:     &hc.TerminalStatus{App: "antigravity", State: "idle"},
			},
			"remote1/t99": {
				Address:    "remote1/t99",
				Agent:      "antigravity",
				State:      "live",
				Turn:       3,
				Foreground: &hc.Foreground{Name: "agy", PID: 777},
				Status:     &hc.TerminalStatus{App: "antigravity", State: "idle"},
			},
		},
	}
	probe := &fakeProbe{
		byPID: map[int]logscan.OpenFiles{
			777: {
				LogReadPaths:    []string{logPath},
				PresenceConvIDs: []string{"conv-preexisting-1"},
			},
		},
	}

	d := &daemon.Daemon{
		Store:       store,
		HC:          client,
		Probe:       probe,
		Now:         func() time.Time { return now },
		LogLocation: time.UTC,
	}

	added := d.ScanFallback(context.Background())
	if added != 1 {
		t.Fatalf("ScanFallback added = %d, want 1", added)
	}
	st, _ := store.Load()
	if len(st.Queue) != 1 || st.Queue[0].TerminalID != "t80" || st.Queue[0].ConversationID != "conv-preexisting-1" {
		t.Fatalf("unexpected fallback queue: %+v", st.Queue)
	}

	// Second scan must deduplicate (0 added) and ignore remote1/t99.
	if added2 := d.ScanFallback(context.Background()); added2 != 0 {
		t.Fatalf("second ScanFallback added = %d, want 0", added2)
	}

	// After dispatch at 10:25:00, stale log line from 10:01:00 must NOT re-queue!
	if err := store.RecordDispatch("t80", 7, st.Queue[0].Fingerprint, now.Add(20*time.Minute)); err != nil {
		t.Fatal(err)
	}
	d.Now = func() time.Time { return now.Add(20*time.Minute + 2*time.Second) }
	if added3 := d.ScanFallback(context.Background()); added3 != 0 {
		t.Fatalf("stale post-dispatch log re-queued: added=%d", added3)
	}
}

func TestFallbackHostToggleOffOnNeverResurrectsPreToggleErrors(t *testing.T) {
	dir := t.TempDir()
	store := state.NewStore(filepath.Join(dir, "state.json"))
	now := time.Date(2026, 12, 10, 10, 5, 0, 0, time.UTC)

	log1 := filepath.Join(dir, "cli-20261210_100000.log")
	if err := os.WriteFile(log1, []byte("E1210 10:01:00.000000 10 errorreport.go:282] agent executor error: HTTP 429 RESOURCE_EXHAUSTED: Resets in 20m\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	log2 := filepath.Join(dir, "cli-20261210_100600.log")
	if err := os.WriteFile(log2, []byte("E1210 10:06:30.000000 11 errorreport.go:282] agent executor error: HTTP 429 RESOURCE_EXHAUSTED: Resets in 5m\n"), 0o600); err != nil {
		t.Fatal(err)
	}

	client := &fakeHC{
		terms: map[string]*hc.Terminal{
			"t80": {Address: "t80", Agent: "antigravity", State: "live", Turn: 7, Foreground: &hc.Foreground{Name: "agy", PID: 700}, Status: &hc.TerminalStatus{App: "antigravity", State: "idle"}},
			"t81": {Address: "t81", Agent: "antigravity", State: "live", Turn: 3, Foreground: &hc.Foreground{Name: "agy", PID: 701}, Status: &hc.TerminalStatus{App: "antigravity", State: "idle"}},
		},
	}
	probe := &fakeProbe{
		byPID: map[int]logscan.OpenFiles{
			700: {LogReadPaths: []string{log1}, PresenceConvIDs: []string{"conv-1"}},
			701: {LogReadPaths: []string{log2}, PresenceConvIDs: []string{"conv-2"}},
		},
	}

	cur := now
	d := &daemon.Daemon{
		Store:       store,
		HC:          client,
		Probe:       probe,
		Now:         func() time.Time { return cur },
		LogLocation: time.UTC,
	}

	// Initially enabled: t80 is queued (log2 is from 10:06:30, pretend t81 starts later).
	delete(client.terms, "t81")
	if added := d.ScanFallback(context.Background()); added != 1 {
		t.Fatalf("initial ScanFallback = %d, want 1", added)
	}

	// Flip Host Toggle OFF at 10:06:00 -> clears and dismisses t80.
	if cleared, err := store.DisableAt(time.Date(2026, 12, 10, 10, 6, 0, 0, time.UTC)); err != nil || cleared != 1 {
		t.Fatalf("DisableAt = (%d, %v), want (1, nil)", cleared, err)
	}

	// While disabled, t81 hits a rate limit at 10:06:30.
	client.terms["t81"] = &hc.Terminal{Address: "t81", Agent: "antigravity", State: "live", Turn: 3, Foreground: &hc.Foreground{Name: "agy", PID: 701}, Status: &hc.TerminalStatus{App: "antigravity", State: "idle"}}

	// Flip Host Toggle back ON at 10:07:00.
	if err := store.EnableAt(time.Date(2026, 12, 10, 10, 7, 0, 0, time.UTC)); err != nil {
		t.Fatalf("EnableAt: %v", err)
	}

	// Fallback scan at 10:07:05 MUST NOT resurrect either t80 (10:01:00) or t81 (10:06:30)!
	cur = time.Date(2026, 12, 10, 10, 7, 5, 0, time.UTC)
	if added := d.ScanFallback(context.Background()); added != 0 {
		t.Fatalf("ScanFallback resurrected pre-toggle error: added=%d", added)
	}
	st, _ := store.Load()
	if len(st.Queue) != 0 {
		t.Fatalf("expected empty queue after OFF -> ON, got %+v", st.Queue)
	}

	// A genuinely NEW error written AFTER 10:07:00 (at 10:08:00) MUST enqueue cleanly.
	if err := os.WriteFile(log2, []byte("E1210 10:08:00.000000 11 errorreport.go:282] agent executor error: HTTP 429 RESOURCE_EXHAUSTED: Resets in 5m\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	cur = time.Date(2026, 12, 10, 10, 8, 5, 0, time.UTC)
	if added := d.ScanFallback(context.Background()); added != 1 {
		t.Fatalf("expected post-toggle error enqueued, added=%d", added)
	}
}

func TestFallbackNonUTCTimezoneResumeAtAndLastDispatchedGuard(t *testing.T) {
	errUTC := time.Date(2026, 12, 10, 10, 1, 0, 0, time.UTC)
	nowUTC := time.Date(2026, 12, 10, 10, 5, 0, 0, time.UTC)
	wantResumeAt := errUTC.Add(20*time.Minute + 20*time.Second)

	for _, loc := range []*time.Location{
		time.FixedZone("UTC+8", 8*3600),
		time.FixedZone("PST", -8*3600),
	} {
		t.Run(loc.String(), func(t *testing.T) {
			dir := t.TempDir()
			store := state.NewStore(filepath.Join(dir, "state.json"))
			logPath := filepath.Join(dir, "cli-20261210.log")
			localHeader := errUTC.In(loc).Format("0102 15:04:05.000000")
			if err := os.WriteFile(logPath, []byte("E"+localHeader+" 10 errorreport.go:282] agent executor error: HTTP 429 RESOURCE_EXHAUSTED: Resets in 20m\n"), 0o600); err != nil {
				t.Fatal(err)
			}

			client := &fakeHC{
				terms: map[string]*hc.Terminal{
					"t80": {Address: "t80", Agent: "antigravity", State: "live", Turn: 7, Foreground: &hc.Foreground{Name: "agy", PID: 777}, Status: &hc.TerminalStatus{App: "antigravity", State: "idle"}},
				},
			}
			probe := &fakeProbe{byPID: map[int]logscan.OpenFiles{777: {LogReadPaths: []string{logPath}}}}

			cur := nowUTC
			d := &daemon.Daemon{
				Store:       store,
				HC:          client,
				Probe:       probe,
				Now:         func() time.Time { return cur },
				LogLocation: loc,
			}

			if added := d.ScanFallback(context.Background()); added != 1 {
				t.Fatalf("%s ScanFallback = %d, want 1", loc, added)
			}
			st, _ := store.Load()
			if !st.Queue[0].ResumeAt.Equal(wantResumeAt) {
				t.Fatalf("%s ResumeAt = %v, want %v", loc, st.Queue[0].ResumeAt, wantResumeAt)
			}

			// After dispatch at wantResumeAt, LastDispatchedAt guard rejects the stale local-time log line.
			if err := store.RecordDispatch("t80", 7, st.Queue[0].Fingerprint, wantResumeAt); err != nil {
				t.Fatal(err)
			}
			cur = wantResumeAt.Add(5 * time.Second)
			if added := d.ScanFallback(context.Background()); added != 0 {
				t.Fatalf("%s stale post-dispatch log re-queued: added=%d", loc, added)
			}
		})
	}
}

func TestFailedHCSendDoesNotSpinViaFallbackAndRespectsRetryCap(t *testing.T) {
	dir := t.TempDir()
	store := state.NewStore(filepath.Join(dir, "state.json"))
	logPath := filepath.Join(dir, "cli-20261210.log")
	if err := os.WriteFile(logPath, []byte("E1210 10:01:00.000000 10 errorreport.go:282] agent executor error: HTTP 429 RESOURCE_EXHAUSTED: Resets in 10m\n"), 0o600); err != nil {
		t.Fatal(err)
	}

	client := &fakeHC{
		terms: map[string]*hc.Terminal{
			"t80": {Address: "t80", Agent: "antigravity", State: "live", Turn: 7, Foreground: &hc.Foreground{Name: "agy", PID: 777}, Status: &hc.TerminalStatus{App: "antigravity", State: "idle"}},
		},
		sendErr: errors.New("hc send failed: draft wait timeout"),
	}
	probe := &fakeProbe{byPID: map[int]logscan.OpenFiles{777: {LogReadPaths: []string{logPath}}}}

	cur := time.Date(2026, 12, 10, 10, 5, 0, 0, time.UTC)
	mono := cur
	d := &daemon.Daemon{
		Store:        store,
		HC:           client,
		Probe:        probe,
		Now:          func() time.Time { return cur },
		MonotonicNow: func() time.Time { return mono },
		WakeSettle:   durPtr(0),
		LogLocation:  time.UTC,
	}

	if added := d.ScanFallback(context.Background()); added != 1 {
		t.Fatalf("initial ScanFallback = %d, want 1", added)
	}

	// Failure 1 at due time (10:11:20Z).
	t1 := time.Date(2026, 12, 10, 10, 11, 20, 0, time.UTC)
	cur, mono = t1, t1
	rep := d.Tick(context.Background())
	if rep.Failed != 1 || len(client.Sent()) != 1 {
		t.Fatalf("attempt 1: rep=%+v sent=%d, want Failed=1 sent=1", rep, len(client.Sent()))
	}

	// Fallback ticks every 5s during backoff MUST NOT spin-retry or re-enqueue.
	for i := 1; i <= 5; i++ {
		cur = t1.Add(time.Duration(i*5) * time.Second)
		mono = cur
		if added := d.ScanFallback(context.Background()); added != 0 {
			t.Fatalf("fallback tick %d re-queued during backoff: added=%d", i, added)
		}
		if rep := d.Tick(context.Background()); rep.Failed != 0 || rep.Dispatched != 0 {
			t.Fatalf("tick %d spun during backoff: rep=%+v", i, rep)
		}
	}
	if len(client.Sent()) != 1 {
		t.Fatalf("expected 1 send during backoff window, got %d", len(client.Sent()))
	}

	// Failure 2 after 1m backoff -> schedules 3m backoff.
	t2 := t1.Add(1 * time.Minute)
	cur, mono = t2, t2
	rep = d.Tick(context.Background())
	if rep.Failed != 1 || len(client.Sent()) != 2 {
		t.Fatalf("attempt 2: rep=%+v sent=%d, want Failed=1 sent=2", rep, len(client.Sent()))
	}

	// Failure 3 after 3m backoff -> hits 3-strike cap, removes entry, pauses, and records notice!
	t3 := t2.Add(3 * time.Minute)
	cur, mono = t3, t3
	rep = d.Tick(context.Background())
	if rep.Failed != 1 || len(client.Sent()) != 3 {
		t.Fatalf("attempt 3: rep=%+v sent=%d, want Failed=1 sent=3", rep, len(client.Sent()))
	}

	st, _ := store.Load()
	if len(st.Queue) != 0 {
		t.Fatalf("expected empty queue after 3 send failures, got %+v", st.Queue)
	}
	if !strings.Contains(st.Notices["t80"], "paused after 3 consecutive send failures") {
		t.Fatalf("expected retry-cap notice, got %+v", st.Notices)
	}

	// Subsequent fallback scans and ticks (even 1h later) produce 0 additions and 0 sends!
	cur = t3.Add(1 * time.Hour)
	mono = cur
	if added := d.ScanFallback(context.Background()); added != 0 {
		t.Fatalf("post-cap ScanFallback resurrected entry: added=%d", added)
	}
	d.Tick(context.Background())
	if len(client.Sent()) != 3 {
		t.Fatalf("expected total sends capped at 3, got %d", len(client.Sent()))
	}
}

func TestFallbackTransientBackoffAnchoringAndModelPropagation(t *testing.T) {
	dir := t.TempDir()
	store := state.NewStore(filepath.Join(dir, "state.json"))
	errUTC := time.Date(2026, 12, 10, 10, 1, 0, 0, time.UTC)
	nowUTC := time.Date(2026, 12, 10, 10, 5, 0, 0, time.UTC)

	logPath := filepath.Join(dir, "cli-20261210_100000.log")
	logContent := "E1210 10:01:00.000000 10 errorreport.go:282] agent executor error: HTTP 503 UNAVAILABLE: No capacity available for model gemini-4-neon-high\n"
	if err := os.WriteFile(logPath, []byte(logContent), 0o600); err != nil {
		t.Fatal(err)
	}

	client := &fakeHC{
		terms: map[string]*hc.Terminal{
			"t80": {
				Address:    "t80",
				Agent:      "antigravity",
				State:      "live",
				Turn:       7,
				CWD:        "/Users/alice/projects/my-app",
				Labels:     map[string]string{"where": "my-app / Antigravity", "model": "gemini-4-neon-high"},
				Foreground: &hc.Foreground{Name: "agy", PID: 777},
				Status:     &hc.TerminalStatus{App: "antigravity", State: "idle"},
			},
		},
	}
	probe := &fakeProbe{
		byPID: map[int]logscan.OpenFiles{
			777: {
				LogReadPaths:    []string{logPath},
				PresenceConvIDs: []string{"conv-tr-1"},
			},
		},
	}

	d := &daemon.Daemon{
		Store:       store,
		HC:          client,
		Probe:       probe,
		Now:         func() time.Time { return nowUTC },
		LogLocation: time.UTC,
	}

	if added := d.ScanFallback(context.Background()); added != 1 {
		t.Fatalf("ScanFallback = %d, want 1", added)
	}
	st, err := store.Load()
	if err != nil {
		t.Fatal(err)
	}
	wantResumeAt := errUTC.Add(1 * time.Minute)
	if len(st.Queue) != 1 {
		t.Fatalf("Queue = %+v, want 1 entry", st.Queue)
	}
	e := st.Queue[0]
	if e.TimingSource != "transient_backoff" || !e.ResumeAt.Equal(wantResumeAt) || e.Model != "gemini-4-neon-high" || e.Title != "my-app" {
		t.Fatalf("unexpected fallback transient entry: %+v", e)
	}
}
