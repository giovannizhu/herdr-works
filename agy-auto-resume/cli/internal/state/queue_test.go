package state_test

import (
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/giovannizhu/herdr-works/agy-auto-resume/cli/internal/classifier"
	"github.com/giovannizhu/herdr-works/agy-auto-resume/cli/internal/state"
)

func TestRecordIncidentRetryCapAndProgressReset(t *testing.T) {
	path := filepath.Join(t.TempDir(), "state.json")
	store := state.NewStore(path)
	t0 := time.Date(2026, 12, 10, 10, 0, 0, 0, time.UTC)

	// Attempt 0: initial stop queues with attempt 0 (+1m).
	out, err := store.RecordIncident(state.Incident{
		TerminalID:     "t80",
		Turn:           5,
		DetectedAt:     t0,
		Classification: transientClassification("fp-1"),
	})
	if err != nil || !out.Enqueued || out.Attempt != 0 {
		t.Fatalf("stop 1 = (%+v, %v), want Enqueued=true Attempt=0", out, err)
	}
	st, _ := store.Load()
	if !st.Queue[0].ResumeAt.Equal(t0.Add(1 * time.Minute)) {
		t.Fatalf("attempt 0 ResumeAt = %v, want +1m", st.Queue[0].ResumeAt)
	}

	// Duplicate delivery on same turn/fingerprint must NOT increment failure count.
	dup, err := store.RecordIncident(state.Incident{
		TerminalID:     "t80",
		Turn:           5,
		DetectedAt:     t0.Add(2 * time.Second),
		Classification: transientClassification("fp-1"),
	})
	if err != nil || !dup.Duplicate || dup.Enqueued {
		t.Fatalf("duplicate stop = (%+v, %v), want Duplicate=true Enqueued=false", dup, err)
	}

	// Automated dispatch 1 at t0+1m, followed by rapid no-progress stop at t0+1m10s (10s < 120s).
	if err := store.RecordDispatch("t80", 5, "fp-1", t0.Add(1*time.Minute)); err != nil {
		t.Fatal(err)
	}
	t1 := t0.Add(70 * time.Second)
	out, err = store.RecordIncident(state.Incident{
		TerminalID:     "t80",
		Turn:           6,
		DetectedAt:     t1,
		Classification: transientClassification("fp-2"),
	})
	if err != nil || !out.Enqueued || out.Attempt != 1 {
		t.Fatalf("stop 2 = (%+v, %v), want Enqueued=true Attempt=1", out, err)
	}
	st, _ = store.Load()
	if !st.Queue[0].ResumeAt.Equal(t1.Add(3 * time.Minute)) {
		t.Fatalf("attempt 1 ResumeAt = %v, want +3m", st.Queue[0].ResumeAt)
	}

	// Automated dispatch 2, followed by rapid no-progress stop (10s < 120s).
	if err := store.RecordDispatch("t80", 6, "fp-2", t0.Add(4*time.Minute)); err != nil {
		t.Fatal(err)
	}
	t2 := t0.Add(4*time.Minute + 10*time.Second)
	out, err = store.RecordIncident(state.Incident{
		TerminalID:     "t80",
		Turn:           7,
		DetectedAt:     t2,
		Classification: transientClassification("fp-3"),
	})
	if err != nil || !out.Enqueued || out.Attempt != 2 {
		t.Fatalf("stop 3 = (%+v, %v), want Enqueued=true Attempt=2", out, err)
	}
	st, _ = store.Load()
	if !st.Queue[0].ResumeAt.Equal(t2.Add(5 * time.Minute)) {
		t.Fatalf("attempt 2 ResumeAt = %v, want +5m", st.Queue[0].ResumeAt)
	}

	// Automated dispatch 3, followed by rapid no-progress stop -> hits retry cap of 3 -> PAUSED!
	if err := store.RecordDispatch("t80", 7, "fp-3", t0.Add(9*time.Minute)); err != nil {
		t.Fatal(err)
	}
	out, err = store.RecordIncident(state.Incident{
		TerminalID:     "t80",
		Turn:           8,
		DetectedAt:     t0.Add(9*time.Minute + 10*time.Second),
		Classification: transientClassification("fp-4"),
	})
	if err != nil || out.Enqueued || !out.Paused || out.Attempt != 3 {
		t.Fatalf("stop 4 = (%+v, %v), want Enqueued=false Paused=true Attempt=3", out, err)
	}

	st, err = store.Load()
	if err != nil {
		t.Fatal(err)
	}
	if len(st.Queue) != 0 {
		t.Fatalf("expected empty queue when paused at retry cap, got %+v", st.Queue)
	}
	if st.Notices["t80"] == "" {
		t.Fatalf("expected visible failure notice in state.Notices[t80]")
	}

	// Re-delivery of same paused turn stays paused.
	out, err = store.RecordIncident(state.Incident{
		TerminalID:     "t80",
		Turn:           8,
		DetectedAt:     t0.Add(15 * time.Minute),
		Classification: transientClassification("fp-4"),
	})
	if err != nil || out.Enqueued || !out.Paused {
		t.Fatalf("paused re-delivery = (%+v, %v), want Paused=true", out, err)
	}

	// User resumes manually -> Progress Reset clears pause, streak, and notice!
	reset, err := store.ResetProgress("t80")
	if err != nil || !reset {
		t.Fatalf("ResetProgress = (%v, %v), want (true, nil)", reset, err)
	}
	st, err = store.Load()
	if err != nil {
		t.Fatal(err)
	}
	if st.Notices["t80"] != "" {
		t.Fatalf("expected notice cleared after Progress Reset, got %q", st.Notices["t80"])
	}

	// New stop after Progress Reset starts fresh at Attempt 0.
	out, err = store.RecordIncident(state.Incident{
		TerminalID:     "t80",
		Turn:           9,
		DetectedAt:     t0.Add(20 * time.Minute),
		Classification: transientClassification("fp-5"),
	})
	if err != nil || !out.Enqueued || out.Attempt != 0 {
		t.Fatalf("after reset = (%+v, %v), want Enqueued=true Attempt=0", out, err)
	}

	// Dispatch, then run for 10m (>= 120s progress window) -> automatic Progress Reset on next stop!
	if err := store.RecordDispatch("t80", 9, "fp-5", t0.Add(21*time.Minute)); err != nil {
		t.Fatal(err)
	}
	// First immediate fail bumps streak to 1.
	out, err = store.RecordIncident(state.Incident{
		TerminalID:     "t80",
		Turn:           10,
		DetectedAt:     t0.Add(21*time.Minute + 15*time.Second),
		Classification: transientClassification("fp-6"),
	})
	if err != nil || !out.Enqueued || out.Attempt != 1 {
		t.Fatalf("immediate fail = (%+v, %v), want Attempt=1", out, err)
	}
	// Dispatch again, then session works for 10 minutes before hitting another quota window.
	if err := store.RecordDispatch("t80", 10, "fp-6", t0.Add(25*time.Minute)); err != nil {
		t.Fatal(err)
	}
	out, err = store.RecordIncident(state.Incident{
		TerminalID:     "t80",
		Turn:           11,
		DetectedAt:     t0.Add(35 * time.Minute),
		Classification: transientClassification("fp-7"),
	})
	if err != nil || !out.Enqueued || out.Attempt != 0 {
		t.Fatalf("post-window stop = (%+v, %v), want Progress Reset to Attempt=0", out, err)
	}
}

func TestRecordTurnProgressAndCheckProgressResets(t *testing.T) {
	path := filepath.Join(t.TempDir(), "state.json")
	store := state.NewStore(path)
	t0 := time.Date(2026, 12, 10, 10, 0, 0, 0, time.UTC)

	// Build a 1-failure streak awaiting outcome on turn 5.
	_, _ = store.RecordIncident(state.Incident{
		TerminalID:     "t80",
		Turn:           4,
		DetectedAt:     t0,
		Classification: transientClassification("fp-1"),
	})
	_ = store.RecordDispatch("t80", 4, "fp-1", t0.Add(time.Minute))
	_, _ = store.RecordIncident(state.Incident{
		TerminalID:     "t80",
		Turn:           5,
		DetectedAt:     t0.Add(time.Minute + 10*time.Second),
		Classification: transientClassification("fp-2"),
	})
	_ = store.RecordDispatch("t80", 5, "fp-2", t0.Add(4*time.Minute))

	// Turn +1 (6 < 5+2) must NOT reset progress.
	if reset, err := store.RecordTurnProgress("t80", 6); err != nil || reset {
		t.Fatalf("RecordTurnProgress(+1) = (%v, %v), want (false, nil)", reset, err)
	}
	// Turn +2 (7 >= 5+2) MUST atomically reset progress.
	if reset, err := store.RecordTurnProgress("t80", 7); err != nil || !reset {
		t.Fatalf("RecordTurnProgress(+2) = (%v, %v), want (true, nil)", reset, err)
	}
	st, _ := store.Load()
	if st.RetryStates["t80"].ConsecutiveFailures != 0 || st.RetryStates["t80"].AwaitingOutcome {
		t.Fatalf("expected streak and awaitingOutcome cleared: %+v", st.RetryStates["t80"])
	}

	// Verify CheckProgressResets clears streaks once progress window elapses.
	_, _ = store.RecordIncident(state.Incident{
		TerminalID:     "t81",
		Turn:           1,
		DetectedAt:     t0,
		Classification: transientClassification("fp-a"),
	})
	_ = store.RecordDispatch("t81", 1, "fp-a", t0.Add(time.Minute))
	_, _ = store.RecordIncident(state.Incident{
		TerminalID:     "t81",
		Turn:           2,
		DetectedAt:     t0.Add(time.Minute + 5*time.Second),
		Classification: transientClassification("fp-b"),
	})
	_ = store.RecordDispatch("t81", 2, "fp-b", t0.Add(4*time.Minute))

	if n, err := store.CheckProgressResets(t0.Add(5 * time.Minute)); err != nil || n != 0 {
		t.Fatalf("CheckProgressResets before window = (%d, %v), want (0, nil)", n, err)
	}
	if n, err := store.CheckProgressResets(t0.Add(6 * time.Minute)); err != nil || n != 1 {
		t.Fatalf("CheckProgressResets past window = (%d, %v), want (1, nil)", n, err)
	}
	st, _ = store.Load()
	if st.RetryStates["t81"].ConsecutiveFailures != 0 || st.RetryStates["t81"].AwaitingOutcome {
		t.Fatalf("expected t81 progress reset: %+v", st.RetryStates["t81"])
	}
}

func TestRecordIncidentUnifiedOccurredAtAnchoring(t *testing.T) {
	path := filepath.Join(t.TempDir(), "state.json")
	store := state.NewStore(path)
	occurredAt := time.Date(2026, 12, 10, 10, 1, 0, 0, time.UTC)
	detectedAt := time.Date(2026, 12, 10, 10, 5, 0, 0, time.UTC)

	// Explicit reset anchors to OccurredAt + ResetDuration + BufferDuration.
	if out, err := store.RecordIncident(state.Incident{
		TerminalID:     "t-explicit",
		Model:          "gemini-4-neon-high",
		Turn:           1,
		DetectedAt:     detectedAt,
		OccurredAt:     occurredAt,
		Classification: timedClassification(20*time.Minute, "fp-exp"),
	}); err != nil || !out.Enqueued {
		t.Fatalf("explicit RecordIncident = (%+v, %v)", out, err)
	}

	// Transient backoff also anchors consistently to OccurredAt + BackoffDelay(attempt).
	if out, err := store.RecordIncident(state.Incident{
		TerminalID:     "t-transient",
		Model:          "gemini-4-neon-high",
		Turn:           1,
		DetectedAt:     detectedAt,
		OccurredAt:     occurredAt,
		Classification: transientClassification("fp-tr"),
	}); err != nil || !out.Enqueued {
		t.Fatalf("transient RecordIncident = (%+v, %v)", out, err)
	}

	st, err := store.Load()
	if err != nil {
		t.Fatal(err)
	}
	byID := map[string]state.ResumeEntry{}
	for _, e := range st.Queue {
		byID[e.TerminalID] = e
	}
	wantExp := occurredAt.Add(20*time.Minute + 20*time.Second)
	if !byID["t-explicit"].ResumeAt.Equal(wantExp) || byID["t-explicit"].Model != "gemini-4-neon-high" {
		t.Fatalf("explicit entry = %+v, want ResumeAt=%v Model=gemini-4-neon-high", byID["t-explicit"], wantExp)
	}
	wantTr := occurredAt.Add(1 * time.Minute)
	if !byID["t-transient"].ResumeAt.Equal(wantTr) || byID["t-transient"].Model != "gemini-4-neon-high" {
		t.Fatalf("transient entry = %+v, want ResumeAt=%v Model=gemini-4-neon-high", byID["t-transient"], wantTr)
	}
}

func TestMultiDay7dPlusPersistenceWithout24hTruncation(t *testing.T) {
	path := filepath.Join(t.TempDir(), "state.json")
	store := state.NewStore(path)
	t0 := time.Date(2026, 12, 10, 10, 0, 0, 0, time.UTC)
	cls := classifier.Classify(classifier.StopInput{
		TerminationReason: "ERROR",
		Error:             "HTTP 429 RESOURCE_EXHAUSTED: Resets in 7d3h15m",
	}, t0)
	wantResumeAt := t0.Add(7*24*time.Hour + 3*time.Hour + 15*time.Minute + 20*time.Second)

	out, err := store.RecordIncident(state.Incident{
		TerminalID:     "t80",
		Turn:           12,
		DetectedAt:     t0,
		Classification: cls,
	})
	if err != nil || !out.Enqueued {
		t.Fatalf("RecordIncident 7d+ = (%+v, %v)", out, err)
	}

	reloaded, err := state.NewStore(path).Load()
	if err != nil {
		t.Fatal(err)
	}
	if len(reloaded.Queue) != 1 || !reloaded.Queue[0].ResumeAt.Equal(wantResumeAt) {
		t.Fatalf("7d+ ResumeAt = %v, want %v", reloaded.Queue[0].ResumeAt, wantResumeAt)
	}
}

func TestRecordIncidentBackoffScheduleCappingAndExplicitResetSwitch(t *testing.T) {
	t.Run("default schedule progresses 1m -> 3m -> 5m -> 15m (capped) and switches cleanly to explicit reset", func(t *testing.T) {
		path := filepath.Join(t.TempDir(), "state.json")
		raw := `{"schemaVersion":1,"enabled":true,"config":{"retryCap":7,"bufferSeconds":20}}`
		if err := os.WriteFile(path, []byte(raw), 0o600); err != nil {
			t.Fatal(err)
		}
		store := state.NewStore(path)
		cur := time.Date(2026, 12, 10, 10, 0, 0, 0, time.UTC)

		wantDelays := []time.Duration{
			1 * time.Minute,
			3 * time.Minute,
			5 * time.Minute,
			15 * time.Minute,
			15 * time.Minute,
		}
		for attempt, wantDelay := range wantDelays {
			fp := "fp-" + string(rune('a'+attempt))
			out, err := store.RecordIncident(state.Incident{
				TerminalID:     "t80",
				Turn:           attempt + 1,
				DetectedAt:     cur,
				OccurredAt:     cur,
				Classification: transientClassification(fp),
			})
			if err != nil || !out.Enqueued || out.Attempt != attempt {
				t.Fatalf("attempt %d RecordIncident = (%+v, %v), want Enqueued=true Attempt=%d", attempt, out, err, attempt)
			}
			st, err := store.Load()
			if err != nil {
				t.Fatal(err)
			}
			if len(st.Queue) != 1 {
				t.Fatalf("attempt %d queue len = %d, want 1", attempt, len(st.Queue))
			}
			got := st.Queue[0]
			if got.TimingSource != state.TimingTransientBackoff {
				t.Fatalf("attempt %d TimingSource = %q, want %q", attempt, got.TimingSource, state.TimingTransientBackoff)
			}
			if !got.ResumeAt.Equal(cur.Add(wantDelay)) {
				t.Fatalf("attempt %d ResumeAt = %v, want %v (+%v)", attempt, got.ResumeAt, cur.Add(wantDelay), wantDelay)
			}
			// Simulate dispatch at due time and rapid failure 10s later (< progress window).
			dispatchAt := cur.Add(wantDelay)
			if err := store.RecordDispatch("t80", attempt+1, fp, dispatchAt); err != nil {
				t.Fatal(err)
			}
			cur = dispatchAt.Add(10 * time.Second)
		}

		// Subsequent retry carrying an explicit reset duration switches back to exact timed wait + buffer.
		want7d := 7*24*time.Hour + 2*time.Hour + 30*time.Minute
		out, err := store.RecordIncident(state.Incident{
			TerminalID:     "t80",
			Turn:           len(wantDelays) + 1,
			DetectedAt:     cur,
			OccurredAt:     cur,
			Classification: timedClassification(want7d, "fp-timed"),
		})
		if err != nil || !out.Enqueued || out.Attempt != len(wantDelays) {
			t.Fatalf("switch to timed RecordIncident = (%+v, %v), want Attempt=%d", out, err, len(wantDelays))
		}
		st, err := store.Load()
		if err != nil {
			t.Fatal(err)
		}
		got := st.Queue[0]
		if got.TimingSource != state.TimingExplicitReset {
			t.Fatalf("TimingSource = %q, want %q", got.TimingSource, state.TimingExplicitReset)
		}
		if wantResumeAt := cur.Add(want7d + 20*time.Second); !got.ResumeAt.Equal(wantResumeAt) {
			t.Fatalf("ResumeAt = %v, want %v", got.ResumeAt, wantResumeAt)
		}
	})

	t.Run("config and env backoff overrides cap at last schedule entry", func(t *testing.T) {
		path := filepath.Join(t.TempDir(), "state.json")
		raw := `{"schemaVersion":1,"enabled":true,"config":{"retryCap":5,"backoffSeconds":[30,90]}}`
		if err := os.WriteFile(path, []byte(raw), 0o600); err != nil {
			t.Fatal(err)
		}
		store := state.NewStore(path)
		cur := time.Date(2026, 12, 10, 10, 0, 0, 0, time.UTC)

		// Config override: 30s -> 90s -> 90s (capped).
		for i, want := range []time.Duration{30 * time.Second, 90 * time.Second, 90 * time.Second} {
			fp := "cfg-" + string(rune('a'+i))
			if out, err := store.RecordIncident(state.Incident{
				TerminalID:     "t-cfg",
				Turn:           i + 1,
				DetectedAt:     cur,
				OccurredAt:     cur,
				Classification: transientClassification(fp),
			}); err != nil || !out.Enqueued {
				t.Fatalf("config attempt %d = (%+v, %v)", i, out, err)
			}
			st, _ := store.Load()
			if !st.Queue[0].ResumeAt.Equal(cur.Add(want)) {
				t.Fatalf("config attempt %d ResumeAt = %v, want +%v", i, st.Queue[0].ResumeAt, want)
			}
			dispatchAt := cur.Add(want)
			_ = store.RecordDispatch("t-cfg", i+1, fp, dispatchAt)
			cur = dispatchAt.Add(5 * time.Second)
		}

		// Env override takes precedence over config and caps past its final element.
		envStore := state.NewStore(path)
		envStore.Getenv = func(k string) string {
			if k == "HERDR_AGY_RESUME_BACKOFF" {
				return "50ms,100ms"
			}
			return ""
		}
		for i, want := range []time.Duration{50 * time.Millisecond, 100 * time.Millisecond, 100 * time.Millisecond} {
			fp := "env-" + string(rune('a'+i))
			if out, err := envStore.RecordIncident(state.Incident{
				TerminalID:     "t-env",
				Turn:           i + 1,
				DetectedAt:     cur,
				OccurredAt:     cur,
				Classification: transientClassification(fp),
			}); err != nil || !out.Enqueued {
				t.Fatalf("env attempt %d = (%+v, %v)", i, out, err)
			}
			st, _ := envStore.Load()
			if !st.Queue[0].ResumeAt.Equal(cur.Add(want)) {
				t.Fatalf("env attempt %d ResumeAt = %v, want +%v", i, st.Queue[0].ResumeAt, want)
			}
			dispatchAt := cur.Add(want)
			_ = envStore.RecordDispatch("t-env", i+1, fp, dispatchAt)
			cur = dispatchAt.Add(10 * time.Millisecond)
		}
	})
}
