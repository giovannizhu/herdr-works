package state_test

import (
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"github.com/giovannizhu/herdr-works/agy-auto-resume/cli/internal/classifier"
	"github.com/giovannizhu/herdr-works/agy-auto-resume/cli/internal/state"
)

func timedClassification(dur time.Duration, fp string) classifier.Classification {
	return classifier.Classification{
		Kind:          classifier.KindTimedQuota,
		ResetDuration: dur,
		Fingerprint:   fp,
		Summary:       "HTTP 429 RESOURCE_EXHAUSTED",
	}
}

func transientClassification(fp string) classifier.Classification {
	return classifier.Classification{
		Kind:        classifier.KindTransientBackoff,
		Fingerprint: fp,
		Summary:     "HTTP 503 UNAVAILABLE",
	}
}

func TestResolvePathPrecedence(t *testing.T) {
	home := filepath.Join(t.TempDir(), "home")
	stateDir := filepath.Join(t.TempDir(), "statedir")
	stateFile := filepath.Join(t.TempDir(), "custom.json")

	env := func(m map[string]string) func(string) string {
		return func(k string) string { return m[k] }
	}

	if got := state.ResolvePath("", env(map[string]string{"HOME": home})); got != filepath.Join(home, ".config", "herdr-core", "herdr-works-agy-auto-resume.json") {
		t.Fatalf("default path = %q", got)
	}
	if got := state.ResolvePath("", env(map[string]string{"HOME": home, "HERDR_AGY_RESUME_STATE_DIR": stateDir})); got != filepath.Join(stateDir, "herdr-works-agy-auto-resume.json") {
		t.Fatalf("state dir override = %q", got)
	}
	if got := state.ResolvePath("", env(map[string]string{"HOME": home, "HERDR_AGY_RESUME_STATE_DIR": stateDir, "HERDR_AGY_RESUME_STATE_FILE": stateFile})); got != stateFile {
		t.Fatalf("state file override = %q", got)
	}
	if got := state.ResolvePath("/tmp/explicit.json", env(map[string]string{"HERDR_AGY_RESUME_STATE_FILE": stateFile})); got != "/tmp/explicit.json" {
		t.Fatalf("explicit flag override = %q", got)
	}
}

func TestStoreDefaultsAndAtomic0600Persistence(t *testing.T) {
	path := filepath.Join(t.TempDir(), "nested", "herdr-works-agy-auto-resume.json")
	store := state.NewStore(path)

	// Missing file defaults to Host Toggle enabled and default config.
	st, err := store.Load()
	if err != nil {
		t.Fatalf("Load missing file: %v", err)
	}
	if !st.Enabled {
		t.Fatalf("default Enabled = false, want true")
	}
	if st.Config.Prompt != "continue" {
		t.Fatalf("default Prompt = %q, want %q", st.Config.Prompt, "continue")
	}
	if st.Config.BufferSeconds != 20 {
		t.Fatalf("default BufferSeconds = %d, want 20", st.Config.BufferSeconds)
	}

	now := time.Date(2026, 12, 10, 10, 0, 0, 0, time.UTC)
	out, err := store.RecordIncident(state.Incident{
		TerminalID:     "t80",
		ConversationID: "conv-1",
		Title:          "", // derived from CWD basename
		CWD:            "/Users/alice/my-app",
		Where:          "my-app / Antigravity",
		Model:          "gemini-4-neon-high",
		Turn:           4,
		DetectedAt:     now,
		Classification: timedClassification(2*time.Hour, "fp-1"),
	})
	if err != nil || !out.Enqueued {
		t.Fatalf("RecordIncident = (%+v, %v), want Enqueued=true", out, err)
	}

	info, err := os.Stat(path)
	if err != nil {
		t.Fatalf("stat state file: %v", err)
	}
	if perm := info.Mode().Perm(); perm != 0o600 {
		t.Fatalf("state file perm = %04o, want 0600", perm)
	}

	// Reload from fresh store instance to verify persistence across restarts.
	reloaded, err := state.NewStore(path).Load()
	if err != nil {
		t.Fatalf("reload: %v", err)
	}
	wantResumeAt := now.Add(2*time.Hour + 20*time.Second)
	if len(reloaded.Queue) != 1 {
		t.Fatalf("unexpected reloaded queue: %+v", reloaded.Queue)
	}
	e := reloaded.Queue[0]
	if e.TerminalID != "t80" || e.Turn != 4 || e.Title != "my-app" || e.Model != "gemini-4-neon-high" || !e.ResumeAt.Equal(wantResumeAt) {
		t.Fatalf("unexpected reloaded entry: %+v", e)
	}
}

func TestRecordIncidentDeduplicatesAndReplacesByTerminal(t *testing.T) {
	path := filepath.Join(t.TempDir(), "state.json")
	store := state.NewStore(path)
	now := time.Date(2026, 12, 10, 10, 0, 0, 0, time.UTC)

	first, err := store.RecordIncident(state.Incident{
		TerminalID:     "t80",
		Turn:           2,
		DetectedAt:     now,
		Classification: timedClassification(1*time.Minute, "fp-same"),
	})
	if err != nil || !first.Enqueued {
		t.Fatalf("first RecordIncident = (%+v, %v)", first, err)
	}

	// Identical turn & fingerprint is deduplicated.
	dup, err := store.RecordIncident(state.Incident{
		TerminalID:     "t80",
		Turn:           2,
		DetectedAt:     now.Add(5 * time.Second),
		Classification: timedClassification(2*time.Minute, "fp-same"),
	})
	if err != nil || dup.Enqueued || !dup.Duplicate {
		t.Fatalf("duplicate RecordIncident = (%+v, %v), want Duplicate=true", dup, err)
	}

	// A newer turn replaces the single entry for t80.
	replaced, err := store.RecordIncident(state.Incident{
		TerminalID:     "t80",
		Turn:           3,
		DetectedAt:     now.Add(10 * time.Second),
		Classification: timedClassification(5*time.Minute, "fp-new"),
	})
	if err != nil || !replaced.Enqueued {
		t.Fatalf("replacement RecordIncident = (%+v, %v)", replaced, err)
	}

	st, err := store.Load()
	if err != nil {
		t.Fatalf("Load: %v", err)
	}
	if len(st.Queue) != 1 || st.Queue[0].Turn != 3 || st.Queue[0].Fingerprint != "fp-new" {
		t.Fatalf("Queue = %+v, want single replaced entry at turn 3", st.Queue)
	}
}

func TestDisableClearsQueueAndRejectsNewIncidentsUntilEnabled(t *testing.T) {
	path := filepath.Join(t.TempDir(), "state.json")
	store := state.NewStore(path)
	now := time.Date(2026, 12, 10, 10, 0, 0, 0, time.UTC)

	if out, err := store.RecordIncident(state.Incident{
		TerminalID:     "t1",
		Turn:           1,
		DetectedAt:     now,
		Classification: timedClassification(time.Minute, "fp-a"),
	}); err != nil || !out.Enqueued {
		t.Fatalf("seed t1: (%+v, %v)", out, err)
	}
	if out, err := store.RecordIncident(state.Incident{
		TerminalID:     "t2",
		Turn:           3,
		DetectedAt:     now,
		Classification: timedClassification(2*time.Minute, "fp-b"),
	}); err != nil || !out.Enqueued {
		t.Fatalf("seed t2: (%+v, %v)", out, err)
	}

	cleared, err := store.DisableAt(now.Add(time.Minute))
	if err != nil {
		t.Fatalf("DisableAt: %v", err)
	}
	if cleared != 2 {
		t.Fatalf("cleared = %d, want 2", cleared)
	}

	st, err := store.Load()
	if err != nil {
		t.Fatal(err)
	}
	if st.Enabled {
		t.Fatalf("Enabled = true after DisableAt")
	}
	if len(st.Queue) != 0 {
		t.Fatalf("Queue not empty after DisableAt: %+v", st.Queue)
	}

	out, err := store.RecordIncident(state.Incident{
		TerminalID:     "t3",
		Turn:           1,
		DetectedAt:     now,
		Classification: timedClassification(time.Minute, "fp-c"),
	})
	if err != nil || out.Enqueued || out.Reason != "host_disabled" {
		t.Fatalf("RecordIncident while disabled = (%+v, %v), want host_disabled", out, err)
	}

	if err := store.EnableAt(now.Add(2 * time.Minute)); err != nil {
		t.Fatal(err)
	}
	// Cleared Incidents from before DisableAt MUST stay dismissed (never resurrected).
	out, err = store.RecordIncident(state.Incident{
		TerminalID:     "t1",
		Turn:           1,
		DetectedAt:     now,
		Classification: timedClassification(time.Minute, "fp-a"),
	})
	if err != nil || out.Enqueued || out.Reason != "dismissed" {
		t.Fatalf("stale cleared t1 resurrected after EnableAt: (%+v, %v)", out, err)
	}
	// A genuinely new Incident on another terminal (or a newer turn) enqueues cleanly.
	out, err = store.RecordIncident(state.Incident{
		TerminalID:     "t3",
		Turn:           1,
		DetectedAt:     now,
		Classification: timedClassification(time.Minute, "fp-c"),
	})
	if err != nil || !out.Enqueued {
		t.Fatalf("RecordIncident after EnableAt = (%+v, %v), want Enqueued=true", out, err)
	}
}

func TestDisableAtEnableAtAndFallbackCutoffs(t *testing.T) {
	path := filepath.Join(t.TempDir(), "state.json")
	store := state.NewStore(path)
	t0 := time.Date(2026, 12, 10, 10, 0, 0, 0, time.UTC)
	t1 := t0.Add(2 * time.Minute)
	t2 := t0.Add(5 * time.Minute)

	if out, err := store.RecordIncident(state.Incident{
		TerminalID:     "t80",
		ConversationID: "conv-1",
		Turn:           4,
		DetectedAt:     t0,
		Classification: timedClassification(10*time.Minute, "fp-old"),
	}); err != nil || !out.Enqueued {
		t.Fatalf("seed t80: (%+v, %v)", out, err)
	}

	cleared, err := store.DisableAt(t1)
	if err != nil || cleared != 1 {
		t.Fatalf("DisableAt = (%d, %v), want (1, nil)", cleared, err)
	}
	if err := store.EnableAt(t2); err != nil {
		t.Fatalf("EnableAt: %v", err)
	}

	st, err := store.Load()
	if err != nil {
		t.Fatal(err)
	}
	if !st.Enabled || !st.DisabledAt.Equal(t1) || !st.EnabledAt.Equal(t2) {
		t.Fatalf("cutoffs = (enabled=%v, disabledAt=%v, enabledAt=%v)", st.Enabled, st.DisabledAt, st.EnabledAt)
	}
	if _, ok := st.DismissedIncidents["t80"]; !ok {
		t.Fatalf("expected cleared t80 recorded in DismissedIncidents")
	}

	// Fallback scan with EnforceCutoffs rejects pre-enable error without clobbering DismissedIncidents.
	out, err := store.RecordIncident(state.Incident{
		TerminalID:     "t80",
		Turn:           5,
		DetectedAt:     t2.Add(5 * time.Second),
		OccurredAt:     t2, // equal to EnabledAt -> stale
		EnforceCutoffs: true,
		Classification: timedClassification(5*time.Minute, "fp-stale-enable"),
	})
	if err != nil || out.Enqueued || out.Reason != "stale_before_enable" {
		t.Fatalf("expected stale_before_enable, got (%+v, %v)", out, err)
	}

	// Same turn + fingerprint cannot be re-recorded after OFF -> ON even without EnforceCutoffs.
	out, err = store.RecordIncident(state.Incident{
		TerminalID:     "t80",
		Turn:           4,
		DetectedAt:     t2.Add(time.Second),
		Classification: timedClassification(time.Minute, "fp-old"),
	})
	if err != nil || out.Enqueued || out.Reason != "dismissed" {
		t.Fatalf("expected dismissed on cleared incident, got (%+v, %v)", out, err)
	}

	// New turn strictly after EnableAt enqueues normally.
	out, err = store.RecordIncident(state.Incident{
		TerminalID:     "t80",
		Turn:           5,
		DetectedAt:     t2.Add(time.Minute),
		OccurredAt:     t2.Add(time.Minute),
		EnforceCutoffs: true,
		Classification: timedClassification(2*time.Minute, "fp-new"),
	})
	if err != nil || !out.Enqueued {
		t.Fatalf("expected new turn after EnableAt to enqueue, got (%+v, %v)", out, err)
	}

	// After dispatch at t2+4m, EnforceCutoffs rejects errors at or before LastDispatchedAt.
	dispatchAt := t2.Add(4 * time.Minute)
	if err := store.RecordDispatch("t80", 5, "fp-new", dispatchAt); err != nil {
		t.Fatal(err)
	}
	out, err = store.RecordIncident(state.Incident{
		TerminalID:     "t80",
		Turn:           5,
		DetectedAt:     dispatchAt.Add(10 * time.Second),
		OccurredAt:     dispatchAt,
		EnforceCutoffs: true,
		Classification: timedClassification(2*time.Minute, "fp-stale-dispatch"),
	})
	if err != nil || out.Enqueued || out.Reason != "stale_before_dispatch" {
		t.Fatalf("expected stale_before_dispatch, got (%+v, %v)", out, err)
	}
}

func TestRecordSendFailureRespectsRetryCapAndConsistentBackoffIndexing(t *testing.T) {
	path := filepath.Join(t.TempDir(), "state.json")
	store := state.NewStore(path)
	store.Getenv = func(k string) string {
		if k == "HERDR_AGY_RESUME_BACKOFF" {
			return "1m,3m"
		}
		return ""
	}
	t0 := time.Date(2026, 12, 10, 10, 0, 0, 0, time.UTC)

	if out, err := store.RecordIncident(state.Incident{
		TerminalID:     "t80",
		ConversationID: "conv-1",
		Turn:           7,
		DetectedAt:     t0,
		Classification: timedClassification(40*time.Second, "fp-send"),
	}); err != nil || !out.Enqueued {
		t.Fatalf("seed RecordIncident: (%+v, %v)", out, err)
	}
	st, err := store.Load()
	if err != nil {
		t.Fatal(err)
	}
	entry := st.Queue[0]

	// Failure 1: uses 0-indexed schedule[0] (+1m) and updates LastDispatchedAt.
	t1 := t0.Add(1 * time.Minute)
	out, err := store.RecordSendFailure(state.SendFailure{
		Entry:      entry,
		OccurredAt: t1,
		Error:      "hc send timeout",
	})
	if err != nil || !out.Enqueued || out.Attempt != 1 {
		t.Fatalf("failure 1 = (%+v, %v), want Enqueued=true Attempt=1", out, err)
	}
	st, _ = store.Load()
	if len(st.Queue) != 1 || !st.Queue[0].ResumeAt.Equal(t1.Add(1*time.Minute)) || st.Queue[0].LastFailure != "hc send timeout" {
		t.Fatalf("queue after failure 1 = %+v", st.Queue)
	}
	if !st.RetryStates["t80"].LastDispatchedAt.Equal(t1) || st.RetryStates["t80"].ConsecutiveFailures != 1 {
		t.Fatalf("retry state after failure 1 = %+v", st.RetryStates["t80"])
	}

	// Failure 2: uses 0-indexed schedule[1] (+3m).
	t2 := t1.Add(1 * time.Minute)
	out, err = store.RecordSendFailure(state.SendFailure{
		Entry:      st.Queue[0],
		OccurredAt: t2,
		Error:      "hc send timeout",
	})
	if err != nil || !out.Enqueued || out.Attempt != 2 {
		t.Fatalf("failure 2 = (%+v, %v), want Enqueued=true Attempt=2", out, err)
	}
	st, _ = store.Load()
	if len(st.Queue) != 1 || !st.Queue[0].ResumeAt.Equal(t2.Add(3*time.Minute)) {
		t.Fatalf("queue after failure 2 = %+v", st.Queue)
	}

	// Failure 3: hits 3-strike cap -> removed, paused, dismissed, and notice recorded.
	t3 := t2.Add(3 * time.Minute)
	out, err = store.RecordSendFailure(state.SendFailure{
		Entry:      st.Queue[0],
		OccurredAt: t3,
		Error:      "hc send timeout",
	})
	if err != nil || out.Enqueued || !out.Paused || out.Attempt != 3 {
		t.Fatalf("failure 3 = (%+v, %v), want Paused=true Attempt=3", out, err)
	}
	st, _ = store.Load()
	if len(st.Queue) != 0 {
		t.Fatalf("expected empty queue at retry cap, got %+v", st.Queue)
	}
	if st.Notices["t80"] == "" {
		t.Fatalf("expected pause notice after 3 send failures")
	}
	if _, dismissed := st.DismissedIncidents["t80"]; !dismissed {
		t.Fatalf("expected exhausted incident dismissed")
	}
}

func TestStoreInjectedGetenvOverridesBackoffAndProgressWindowWithoutProcessEnvLeak(t *testing.T) {
	// Pollute process env so any direct os.Getenv leak fails loudly.
	t.Setenv("HERDR_AGY_RESUME_BACKOFF", "99m")
	t.Setenv("HERDR_AGY_RESUME_PROGRESS_WINDOW", "99m")

	path := filepath.Join(t.TempDir(), "state.json")
	raw := `{"schemaVersion":1,"enabled":true,"config":{"progressWindowSeconds":120,"backoffSeconds":[30,90]}}`
	if err := os.WriteFile(path, []byte(raw), 0o600); err != nil {
		t.Fatal(err)
	}

	env := map[string]string{
		"HERDR_AGY_RESUME_BACKOFF":         "2s,5s",
		"HERDR_AGY_RESUME_PROGRESS_WINDOW": "45s",
	}
	store := state.NewStore(path)
	store.Getenv = func(k string) string { return env[k] }
	t0 := time.Date(2026, 12, 10, 10, 0, 0, 0, time.UTC)

	// RecordIncident uses injected HERDR_AGY_RESUME_BACKOFF (2s), not config (30s) or process env (99m).
	if out, err := store.RecordIncident(state.Incident{
		TerminalID:     "t80",
		Turn:           1,
		DetectedAt:     t0,
		OccurredAt:     t0,
		Classification: transientClassification("fp-1"),
	}); err != nil || !out.Enqueued {
		t.Fatalf("RecordIncident = (%+v, %v)", out, err)
	}
	st, _ := store.Load()
	if !st.Queue[0].ResumeAt.Equal(t0.Add(2 * time.Second)) {
		t.Fatalf("ResumeAt = %v, want +2s from injected Getenv", st.Queue[0].ResumeAt)
	}

	// RecordSendFailure uses injected HERDR_AGY_RESUME_BACKOFF (2s -> 5s).
	if out, err := store.RecordSendFailure(state.SendFailure{
		Entry:      st.Queue[0],
		OccurredAt: t0.Add(2 * time.Second),
		Error:      "send failed",
	}); err != nil || !out.Enqueued {
		t.Fatalf("RecordSendFailure = (%+v, %v)", out, err)
	}
	st, _ = store.Load()
	if !st.Queue[0].ResumeAt.Equal(t0.Add(4 * time.Second)) {
		t.Fatalf("send failure ResumeAt = %v, want +2s from injected Getenv", st.Queue[0].ResumeAt)
	}

	// CheckProgressResets honors injected HERDR_AGY_RESUME_PROGRESS_WINDOW (45s), not config (120s) or process env (99m).
	if err := store.RecordDispatch("t80", 1, "fp-1", t0.Add(10*time.Second)); err != nil {
		t.Fatal(err)
	}
	if n, err := store.CheckProgressResets(t0.Add(54 * time.Second)); err != nil || n != 0 {
		t.Fatalf("CheckProgressResets at 44s = (%d, %v), want (0, nil)", n, err)
	}
	if n, err := store.CheckProgressResets(t0.Add(55 * time.Second)); err != nil || n != 1 {
		t.Fatalf("CheckProgressResets at 45s = (%d, %v), want (1, nil)", n, err)
	}

	// Empty injected Getenv falls back to persisted HostConfig (30s backoff, 120s progress window) without leaking process env.
	emptyStore := state.NewStore(path)
	emptyStore.Getenv = func(string) string { return "" }
	t1 := t0.Add(5 * time.Minute)
	if out, err := emptyStore.RecordIncident(state.Incident{
		TerminalID:     "t81",
		Turn:           1,
		DetectedAt:     t1,
		OccurredAt:     t1,
		Classification: transientClassification("fp-cfg"),
	}); err != nil || !out.Enqueued {
		t.Fatalf("emptyStore RecordIncident = (%+v, %v)", out, err)
	}
	st, _ = emptyStore.Load()
	if len(st.Queue) != 1 || !st.Queue[0].ResumeAt.Equal(t1.Add(30*time.Second)) {
		t.Fatalf("config fallback ResumeAt = %+v, want +30s", st.Queue)
	}
}

func TestCancelCancelsOnlyCurrentIncidentNotFutureIncidents(t *testing.T) {
	path := filepath.Join(t.TempDir(), "state.json")
	store := state.NewStore(path)
	now := time.Date(2026, 12, 10, 10, 0, 0, 0, time.UTC)

	incident1 := state.Incident{
		TerminalID:     "t80",
		Turn:           5,
		DetectedAt:     now,
		Classification: timedClassification(10*time.Minute, "fp-incident-1"),
	}
	if out, err := store.RecordIncident(incident1); err != nil || !out.Enqueued {
		t.Fatalf("record incident1: (%+v, %v)", out, err)
	}

	cancelled, err := store.Cancel("t80", now.Add(time.Minute))
	if err != nil || !cancelled {
		t.Fatalf("Cancel = (%v, %v), want (true, nil)", cancelled, err)
	}

	// Same unchanged Incident (same turn & fingerprint) must NOT be re-queued.
	if out, err := store.RecordIncident(incident1); err != nil || out.Enqueued || out.Reason != "dismissed" {
		t.Fatalf("re-recording dismissed incident = (%+v, %v), want dismissed", out, err)
	}

	// New Incident after user resumes (turn advances) MUST enqueue normally.
	incident2 := state.Incident{
		TerminalID:     "t80",
		Turn:           6,
		DetectedAt:     now.Add(5 * time.Minute),
		Classification: timedClassification(20*time.Minute, "fp-incident-1"),
	}
	if out, err := store.RecordIncident(incident2); err != nil || !out.Enqueued {
		t.Fatalf("record new incident after turn advance = (%+v, %v), want Enqueued=true", out, err)
	}
}

func TestStorePreservesCustomConfigOverridesAndHonorsBufferInRecordIncident(t *testing.T) {
	path := filepath.Join(t.TempDir(), "state.json")
	raw := `{"schemaVersion":1,"enabled":true,"config":{"prompt":"please continue","bufferSeconds":35}}`
	if err := os.WriteFile(path, []byte(raw), 0o600); err != nil {
		t.Fatal(err)
	}

	store := state.NewStore(path)
	now := time.Date(2026, 12, 10, 10, 0, 0, 0, time.UTC)
	if err := store.EnableAt(now); err != nil {
		t.Fatal(err)
	}
	out, err := store.RecordIncident(state.Incident{
		TerminalID:     "t80",
		Turn:           1,
		DetectedAt:     now,
		Classification: timedClassification(10*time.Minute, "fp-buf"),
	})
	if err != nil || !out.Enqueued {
		t.Fatalf("RecordIncident = (%+v, %v)", out, err)
	}

	st, err := store.Load()
	if err != nil {
		t.Fatal(err)
	}
	if st.Config.Prompt != "please continue" || st.Config.BufferSeconds != 35 {
		t.Fatalf("custom config lost: %+v", st.Config)
	}
	wantResumeAt := now.Add(10*time.Minute + 35*time.Second)
	if len(st.Queue) != 1 || !st.Queue[0].ResumeAt.Equal(wantResumeAt) {
		t.Fatalf("ResumeAt = %v, want %v (honoring 35s buffer)", st.Queue[0].ResumeAt, wantResumeAt)
	}
}

func TestStoreConcurrentUpdatesAreSafe(t *testing.T) {
	path := filepath.Join(t.TempDir(), "state.json")
	store := state.NewStore(path)
	now := time.Date(2026, 12, 10, 10, 0, 0, 0, time.UTC)

	var wg sync.WaitGroup
	for i := 0; i < 8; i++ {
		wg.Add(1)
		go func(id int) {
			defer wg.Done()
			_, err := store.RecordIncident(state.Incident{
				TerminalID:     "t" + string(rune('a'+id)),
				Turn:           id,
				DetectedAt:     now,
				Classification: timedClassification(time.Minute, "fp"),
			})
			if err != nil {
				t.Errorf("concurrent RecordIncident %d: %v", id, err)
			}
		}(i)
	}
	wg.Wait()

	st, err := store.Load()
	if err != nil {
		t.Fatal(err)
	}
	if len(st.Queue) != 8 {
		t.Fatalf("len(Queue) = %d, want 8", len(st.Queue))
	}
}
