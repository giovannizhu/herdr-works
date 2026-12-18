package hook_test

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/giovannizhu/herdr-works/agy-auto-resume/cli/internal/hc"
	"github.com/giovannizhu/herdr-works/agy-auto-resume/cli/internal/hook"
	"github.com/giovannizhu/herdr-works/agy-auto-resume/cli/internal/logscan"
	"github.com/giovannizhu/herdr-works/agy-auto-resume/cli/internal/state"
)

type stubProbe struct {
	byPID map[int]logscan.OpenFiles
}

func (p *stubProbe) InspectPID(_ context.Context, pid int) (logscan.OpenFiles, error) {
	if p == nil || p.byPID == nil {
		return logscan.OpenFiles{}, nil
	}
	return p.byPID[pid], nil
}

type stubHC struct {
	term *hc.Terminal
	err  error
	got  []string
}

var _ hc.TerminalGetter = (*stubHC)(nil)

func (s *stubHC) Get(_ context.Context, addr string) (*hc.Terminal, error) {
	s.got = append(s.got, addr)
	return s.term, s.err
}

func TestHandleStopEnqueuesTimed429(t *testing.T) {
	store := state.NewStore(filepath.Join(t.TempDir(), "state.json"))
	now := time.Date(2026, 12, 10, 10, 0, 0, 0, time.UTC)
	fakeHC := &stubHC{
		term: &hc.Terminal{
			Address: "t80",
			State:   "live",
			Turn:    9,
			Title:   "my-app",
			CWD:     "/Users/alice/projects/my-app",
			Labels:  map[string]string{"where": "my-app / Antigravity"},
			Foreground: &hc.Foreground{
				Name: "agy",
				PID:  101,
			},
			Status: &hc.TerminalStatus{App: "antigravity", State: "idle"},
		},
	}

	stdin := `{
		"conversationId": "",
		"modelName": "gemini-4-neon-high",
		"cwd": "/Users/alice/projects/my-app",
		"terminationReason": "ERROR",
		"error": "HTTP 429 RESOURCE_EXHAUSTED: Resets in 2h20m2s",
		"fullyIdle": true,
		"continuationActive": false
	}`
	env := func(k string) string {
		switch k {
		case "HC_TERMINAL_ID":
			return "t80"
		case "ANTIGRAVITY_CONVERSATION_ID":
			return "conv-from-env"
		default:
			return ""
		}
	}

	res := hook.HandleStop(context.Background(), strings.NewReader(stdin), env, store, fakeHC, func() time.Time { return now })
	if !res.Enqueued {
		t.Fatalf("expected Enqueued=true, got %+v", res)
	}

	st, err := store.Load()
	if err != nil {
		t.Fatal(err)
	}
	if len(st.Queue) != 1 {
		t.Fatalf("len(Queue) = %d, want 1", len(st.Queue))
	}
	e := st.Queue[0]
	wantResumeAt := now.Add(2*time.Hour + 20*time.Minute + 2*time.Second + 20*time.Second)
	if e.TerminalID != "t80" || e.ConversationID != "conv-from-env" || e.Turn != 9 || e.Model != "gemini-4-neon-high" || !e.ResumeAt.Equal(wantResumeAt) {
		t.Fatalf("unexpected enqueued entry: %+v", e)
	}
}

func TestHandleStopFailsOpenOnMalformedAndIgnoredInputs(t *testing.T) {
	now := time.Date(2026, 12, 10, 10, 0, 0, 0, time.UTC)

	tests := []struct {
		name  string
		stdin string
		env   map[string]string
		hcErr error
	}{
		{
			name:  "malformed json",
			stdin: "{not valid json",
			env:   map[string]string{"HC_TERMINAL_ID": "t80"},
		},
		{
			name:  "empty stdin",
			stdin: "",
			env:   map[string]string{"HC_TERMINAL_ID": "t80"},
		},
		{
			name:  "missing HC_TERMINAL_ID",
			stdin: `{"terminationReason":"ERROR","error":"HTTP 429 RESOURCE_EXHAUSTED: Resets in 5m"}`,
			env:   map[string]string{},
		},
		{
			name:  "HTTP 403 account verification ignored",
			stdin: `{"terminationReason":"ERROR","error":"HTTP 403 PERMISSION_DENIED: Verify your account to continue"}`,
			env:   map[string]string{"HC_TERMINAL_ID": "t80"},
		},
		{
			name:  "NO_TOOL_CALL ignored",
			stdin: `{"terminationReason":"NO_TOOL_CALL","error":""}`,
			env:   map[string]string{"HC_TERMINAL_ID": "t80"},
		},
		{
			name:  "hc get error fails open without queueing stale turn",
			stdin: `{"terminationReason":"ERROR","error":"HTTP 429 RESOURCE_EXHAUSTED: Resets in 5m"}`,
			env:   map[string]string{"HC_TERMINAL_ID": "t80"},
			hcErr: errors.New("hc unavailable"),
		},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			store := state.NewStore(filepath.Join(t.TempDir(), "state.json"))
			fakeHC := &stubHC{err: tc.hcErr}
			res := hook.HandleStop(context.Background(), strings.NewReader(tc.stdin), func(k string) string { return tc.env[k] }, store, fakeHC, func() time.Time { return now })
			if res.Enqueued {
				t.Fatalf("expected Enqueued=false, got %+v", res)
			}
			st, err := store.Load()
			if err != nil {
				t.Fatal(err)
			}
			if len(st.Queue) != 0 {
				t.Fatalf("expected empty queue, got %+v", st.Queue)
			}
		})
	}
}

func TestHandleStopTransientBackoffRetryCapAndSwitchToTimed(t *testing.T) {
	store := state.NewStore(filepath.Join(t.TempDir(), "state.json"))
	t0 := time.Date(2026, 12, 10, 10, 0, 0, 0, time.UTC)
	fakeHC := &stubHC{
		term: &hc.Terminal{
			Address:    "t80",
			State:      "live",
			Turn:       5,
			Foreground: &hc.Foreground{Name: "agy", PID: 101},
			Status:     &hc.TerminalStatus{App: "antigravity", State: "idle"},
		},
	}
	env := func(k string) string {
		if k == "HC_TERMINAL_ID" {
			return "t80"
		}
		return ""
	}
	bare503 := `{"conversationId":"conv-root","modelName":"gemini-4-neon-high","terminationReason":"ERROR","error":"HTTP 503 UNAVAILABLE: No capacity available for model gemini-4-neon-high"}`

	// Attempt 0 -> 1m backoff.
	res := hook.HandleStopWithProbe(context.Background(), strings.NewReader(bare503), env, store, fakeHC, &stubProbe{}, func() time.Time { return t0 })
	if !res.Enqueued {
		t.Fatalf("attempt 0 not enqueued: %+v", res)
	}
	st, _ := store.Load()
	if len(st.Queue) != 1 || st.Queue[0].TimingSource != "transient_backoff" || !st.Queue[0].ResumeAt.Equal(t0.Add(1*time.Minute)) {
		t.Fatalf("attempt 0 entry = %+v, want 1m transient_backoff", st.Queue)
	}

	// Dispatch 1 -> rapid failure within 120s -> Attempt 1 -> 3m backoff.
	if err := store.RecordDispatch("t80", 5, st.Queue[0].Fingerprint, t0.Add(1*time.Minute)); err != nil {
		t.Fatal(err)
	}
	fakeHC.term.Turn = 6
	t1 := t0.Add(1*time.Minute + 15*time.Second)
	res = hook.HandleStopWithProbe(context.Background(), strings.NewReader(bare503), env, store, fakeHC, &stubProbe{}, func() time.Time { return t1 })
	if !res.Enqueued {
		t.Fatalf("attempt 1 not enqueued: %+v", res)
	}
	st, _ = store.Load()
	if st.Queue[0].Attempt != 1 || !st.Queue[0].ResumeAt.Equal(t1.Add(3*time.Minute)) {
		t.Fatalf("attempt 1 entry = %+v, want Attempt=1 +3m", st.Queue[0])
	}

	// Dispatch 2 -> rapid failure carrying explicit reset duration -> switches back to exact timed wait!
	if err := store.RecordDispatch("t80", 6, st.Queue[0].Fingerprint, t1.Add(3*time.Minute)); err != nil {
		t.Fatal(err)
	}
	fakeHC.term.Turn = 7
	t2 := t1.Add(3*time.Minute + 10*time.Second)
	timed429 := `{"conversationId":"conv-root","modelName":"gemini-4-neon-high","terminationReason":"ERROR","error":"HTTP 429 RESOURCE_EXHAUSTED: Resets in 2h0m0s"}`
	res = hook.HandleStopWithProbe(context.Background(), strings.NewReader(timed429), env, store, fakeHC, &stubProbe{}, func() time.Time { return t2 })
	if !res.Enqueued {
		t.Fatalf("attempt 2 (timed) not enqueued: %+v", res)
	}
	st, _ = store.Load()
	if st.Queue[0].TimingSource != "explicit_reset" || st.Queue[0].Attempt != 2 || !st.Queue[0].ResumeAt.Equal(t2.Add(2*time.Hour+20*time.Second)) {
		t.Fatalf("attempt 2 entry = %+v, want explicit_reset +2h20s Attempt=2", st.Queue[0])
	}

	// Dispatch 3 -> rapid failure -> hits 3-strike retry cap -> pauses with notice!
	if err := store.RecordDispatch("t80", 7, st.Queue[0].Fingerprint, t2.Add(2*time.Hour+20*time.Second)); err != nil {
		t.Fatal(err)
	}
	fakeHC.term.Turn = 8
	t3 := t2.Add(2*time.Hour + 30*time.Second)
	res = hook.HandleStopWithProbe(context.Background(), strings.NewReader(bare503), env, store, fakeHC, &stubProbe{}, func() time.Time { return t3 })
	if res.Enqueued || res.Reason != "retry_cap_paused" {
		t.Fatalf("expected retry_cap_paused after 3 no-progress failures, got %+v", res)
	}
	st, _ = store.Load()
	if len(st.Queue) != 0 || st.Notices["t80"] == "" {
		t.Fatalf("expected empty queue and visible notice, got queue=%+v notices=%+v", st.Queue, st.Notices)
	}

	// Clean NO_TOOL_CALL stop triggers Progress Reset, clearing pause and notice!
	cleanStop := `{"conversationId":"conv-root","terminationReason":"NO_TOOL_CALL","error":""}`
	res = hook.HandleStopWithProbe(context.Background(), strings.NewReader(cleanStop), env, store, fakeHC, &stubProbe{}, func() time.Time { return t3.Add(5 * time.Minute) })
	if res.Enqueued {
		t.Fatalf("NO_TOOL_CALL must not enqueue")
	}
	st, _ = store.Load()
	if st.Notices["t80"] != "" {
		t.Fatalf("expected notice cleared after clean turn Progress Reset, got %q", st.Notices["t80"])
	}
}

func TestHandleStopSwarmSubagentDeduplication(t *testing.T) {
	now := time.Date(2026, 12, 10, 10, 0, 0, 0, time.UTC)
	env := func(k string) string {
		if k == "HC_TERMINAL_ID" {
			return "t80"
		}
		return ""
	}
	probe := &stubProbe{
		byPID: map[int]logscan.OpenFiles{
			400: {PresenceConvIDs: []string{"conv-root"}},
		},
	}

	t.Run("ignores subagent stop while root terminal is still working", func(t *testing.T) {
		store := state.NewStore(filepath.Join(t.TempDir(), "state.json"))
		fakeHC := &stubHC{
			term: &hc.Terminal{
				Address:    "t80",
				State:      "live",
				Turn:       10,
				Foreground: &hc.Foreground{Name: "agy", PID: 400},
				Status:     &hc.TerminalStatus{App: "antigravity", State: "working"},
			},
		}
		subPayload := `{"conversationId":"conv-worker-1","terminationReason":"ERROR","error":"HTTP 429 RESOURCE_EXHAUSTED: Resets in 10m"}`
		res := hook.HandleStopWithProbe(context.Background(), strings.NewReader(subPayload), env, store, fakeHC, probe, func() time.Time { return now })
		if res.Enqueued {
			t.Fatalf("expected working terminal subagent stop ignored, got %+v", res)
		}
	})

	t.Run("ignores non-root subagent stop whose conversationId mismatches presence lock", func(t *testing.T) {
		store := state.NewStore(filepath.Join(t.TempDir(), "state.json"))
		fakeHC := &stubHC{
			term: &hc.Terminal{
				Address:    "t80",
				State:      "live",
				Turn:       10,
				Foreground: &hc.Foreground{Name: "agy", PID: 400},
				Status:     &hc.TerminalStatus{App: "antigravity", State: "idle"},
			},
		}
		subPayload := `{"conversationId":"conv-worker-2","terminationReason":"ERROR","error":"HTTP 429 RESOURCE_EXHAUSTED: Resets in 10m"}`
		res := hook.HandleStopWithProbe(context.Background(), strings.NewReader(subPayload), env, store, fakeHC, probe, func() time.Time { return now })
		if res.Enqueued || res.Reason != "non_root_conversation" {
			t.Fatalf("expected non_root_conversation ignored, got %+v", res)
		}

		// Matching root conversation enqueues cleanly and keeps strictly 1 entry per terminal.
		rootPayload := `{"conversationId":"conv-root","terminationReason":"ERROR","error":"HTTP 429 RESOURCE_EXHAUSTED: Resets in 10m"}`
		res = hook.HandleStopWithProbe(context.Background(), strings.NewReader(rootPayload), env, store, fakeHC, probe, func() time.Time { return now })
		if !res.Enqueued {
			t.Fatalf("expected root conversation enqueued, got %+v", res)
		}
		st, _ := store.Load()
		if len(st.Queue) != 1 || st.Queue[0].ConversationID != "conv-root" {
			t.Fatalf("unexpected queue: %+v", st.Queue)
		}
	})

	t.Run("accepts root stop when presence lock confirms convID even if status is still working", func(t *testing.T) {
		store := state.NewStore(filepath.Join(t.TempDir(), "state.json"))
		fakeHC := &stubHC{
			term: &hc.Terminal{
				Address:    "t80",
				State:      "live",
				Turn:       10,
				Foreground: &hc.Foreground{Name: "agy", PID: 400},
				Status:     &hc.TerminalStatus{App: "antigravity", State: "working"},
			},
		}
		rootPayload := `{"conversationId":"conv-root","terminationReason":"ERROR","error":"HTTP 429 RESOURCE_EXHAUSTED: Resets in 10m"}`
		res := hook.HandleStopWithProbe(context.Background(), strings.NewReader(rootPayload), env, store, fakeHC, probe, func() time.Time { return now })
		if !res.Enqueued {
			t.Fatalf("expected confirmed root stop accepted while status==working, got %+v", res)
		}
	})

	t.Run("rejects working terminal stop when root identity cannot be confirmed", func(t *testing.T) {
		store := state.NewStore(filepath.Join(t.TempDir(), "state.json"))
		fakeHC := &stubHC{
			term: &hc.Terminal{
				Address:    "t80",
				State:      "live",
				Turn:       10,
				Foreground: &hc.Foreground{Name: "agy", PID: 999}, // no presence lock
				Status:     &hc.TerminalStatus{App: "antigravity", State: "working"},
			},
		}
		payload := `{"conversationId":"conv-unknown","terminationReason":"ERROR","error":"HTTP 429 RESOURCE_EXHAUSTED: Resets in 10m"}`
		res := hook.HandleStopWithProbe(context.Background(), strings.NewReader(payload), env, store, fakeHC, probe, func() time.Time { return now })
		if res.Enqueued || res.Reason != "terminal_working" {
			t.Fatalf("expected terminal_working rejection without confirmed presence lock, got %+v", res)
		}
	})

	t.Run("ignores explicit subagent fields before checking presence lock", func(t *testing.T) {
		store := state.NewStore(filepath.Join(t.TempDir(), "state.json"))
		fakeHC := &stubHC{
			term: &hc.Terminal{
				Address:    "t80",
				State:      "live",
				Turn:       10,
				Foreground: &hc.Foreground{Name: "agy", PID: 400},
				Status:     &hc.TerminalStatus{App: "antigravity", State: "idle"},
			},
		}
		for _, payload := range []string{
			`{"conversationId":"conv-root","isSubagent":true,"terminationReason":"ERROR","error":"HTTP 429 RESOURCE_EXHAUSTED: Resets in 10m"}`,
			`{"conversationId":"conv-root","parentConversationId":"conv-parent","terminationReason":"ERROR","error":"HTTP 429 RESOURCE_EXHAUSTED: Resets in 10m"}`,
		} {
			res := hook.HandleStopWithProbe(context.Background(), strings.NewReader(payload), env, store, fakeHC, probe, func() time.Time { return now })
			if res.Enqueued || res.Reason != "subagent_ignored" {
				t.Fatalf("expected subagent_ignored for %s, got %+v", payload, res)
			}
		}
	})

	t.Run("allows retryable ERROR stop when continuationActive is true (/goal recovery) while dropping non-error continuation stops", func(t *testing.T) {
		store := state.NewStore(filepath.Join(t.TempDir(), "state.json"))
		fakeHC := &stubHC{
			term: &hc.Terminal{
				Address:    "t80",
				State:      "live",
				Turn:       10,
				Foreground: &hc.Foreground{Name: "agy", PID: 400},
				Status:     &hc.TerminalStatus{App: "antigravity", State: "idle"},
			},
		}
		// Non-error continuationActive stop -> dropped.
		nonErr := `{"conversationId":"conv-root","continuationActive":true,"terminationReason":"NO_TOOL_CALL","error":""}`
		res := hook.HandleStopWithProbe(context.Background(), strings.NewReader(nonErr), env, store, fakeHC, probe, func() time.Time { return now })
		if res.Enqueued || res.Reason != "continuation_active" {
			t.Fatalf("expected non-error continuationActive dropped, got %+v", res)
		}

		// Non-retryable Category C error with continuationActive -> dropped.
		nonRetry := `{"conversationId":"conv-root","continuationActive":true,"terminationReason":"ERROR","error":"HTTP 403 PERMISSION_DENIED"}`
		res = hook.HandleStopWithProbe(context.Background(), strings.NewReader(nonRetry), env, store, fakeHC, probe, func() time.Time { return now })
		if res.Enqueued {
			t.Fatalf("expected non-retryable continuationActive error dropped, got %+v", res)
		}

		// Retryable quota/capacity ERROR with continuationActive: true -> enqueued!
		retryErr := `{"conversationId":"conv-root","continuationActive":true,"terminationReason":"ERROR","error":"HTTP 429 RESOURCE_EXHAUSTED: Resets in 10m"}`
		res = hook.HandleStopWithProbe(context.Background(), strings.NewReader(retryErr), env, store, fakeHC, probe, func() time.Time { return now })
		if !res.Enqueued {
			t.Fatalf("expected retryable ERROR with continuationActive enqueued, got %+v", res)
		}
	})
}

func TestHandleStopHonorsDisabledHostAndCustomBufferUnderLock(t *testing.T) {
	path := filepath.Join(t.TempDir(), "state.json")
	if err := os.WriteFile(path, []byte(`{"schemaVersion":1,"enabled":true,"config":{"bufferSeconds":45}}`), 0o600); err != nil {
		t.Fatal(err)
	}
	store := state.NewStore(path)
	now := time.Date(2026, 12, 10, 10, 0, 0, 0, time.UTC)
	fakeHC := &stubHC{
		term: &hc.Terminal{
			Address:    "t80",
			State:      "live",
			Turn:       3,
			Foreground: &hc.Foreground{Name: "agy", PID: 101},
			Status:     &hc.TerminalStatus{App: "antigravity", State: "idle"},
		},
	}
	env := func(k string) string {
		if k == "HC_TERMINAL_ID" {
			return "t80"
		}
		return ""
	}
	stdin := `{"conversationId":"conv-1","modelName":"gemini-4-neon-high","terminationReason":"ERROR","error":"HTTP 429 RESOURCE_EXHAUSTED: Resets in 5m"}`

	res := hook.HandleStopWithProbe(context.Background(), strings.NewReader(stdin), env, store, fakeHC, &stubProbe{}, func() time.Time { return now })
	if !res.Enqueued {
		t.Fatalf("expected Enqueued=true, got %+v", res)
	}
	st, err := store.Load()
	if err != nil {
		t.Fatal(err)
	}
	want := now.Add(5*time.Minute + 45*time.Second)
	if len(st.Queue) != 1 || !st.Queue[0].ResumeAt.Equal(want) {
		t.Fatalf("ResumeAt = %+v, want %v (custom 45s buffer)", st.Queue, want)
	}

	if _, err := store.DisableAt(now.Add(time.Minute)); err != nil {
		t.Fatal(err)
	}
	fakeHC.term.Turn = 4
	res = hook.HandleStopWithProbe(context.Background(), strings.NewReader(stdin), env, store, fakeHC, &stubProbe{}, func() time.Time { return now.Add(2 * time.Minute) })
	if res.Enqueued || res.Reason != "host_disabled" {
		t.Fatalf("disabled HandleStop = %+v, want host_disabled", res)
	}
}
