package state

import (
	"fmt"
	"path/filepath"
	"strings"
	"time"

	"github.com/giovannizhu/herdr-works/agy-auto-resume/cli/internal/classifier"
)

// defaultBackoffSchedule is the capped exponential backoff schedule for
// Category B transient 429 / 503 errors: 1m -> 3m -> 5m -> 15m.
var defaultBackoffSchedule = []time.Duration{
	1 * time.Minute,
	3 * time.Minute,
	5 * time.Minute,
	15 * time.Minute,
}

func backoffDelay(attempt int, schedule []time.Duration) time.Duration {
	if len(schedule) == 0 {
		schedule = defaultBackoffSchedule
	}
	if attempt < 0 {
		attempt = 0
	}
	if attempt >= len(schedule) {
		return schedule[len(schedule)-1]
	}
	return schedule[attempt]
}

// Incident captures the raw facts of a detected rate-limit or capacity stop
// before the Resume Queue evaluates cutoffs, retry state, and timing.
type Incident struct {
	TerminalID     string
	ConversationID string
	Title          string
	CWD            string
	Where          string
	Model          string
	Turn           int
	DetectedAt     time.Time
	// OccurredAt is when the rate-limit/capacity error occurred (e.g. log
	// ErrorTime for fallback scans). When zero, it defaults to DetectedAt.
	// Both explicit reset durations and transient backoff delays anchor here.
	OccurredAt time.Time
	// EnforceCutoffs instructs RecordIncident to reject stale Incidents whose
	// OccurredAt is at or before EnabledAt, DisabledAt, or LastDispatchedAt.
	EnforceCutoffs bool
	Classification classifier.Classification
}

func (in Incident) detectedAtUTC() time.Time {
	if !in.DetectedAt.IsZero() {
		return in.DetectedAt.UTC()
	}
	if !in.OccurredAt.IsZero() {
		return in.OccurredAt.UTC()
	}
	return time.Now().UTC()
}

func (in Incident) occurredAtUTC() time.Time {
	if !in.OccurredAt.IsZero() {
		return in.OccurredAt.UTC()
	}
	return in.detectedAtUTC()
}

// SendFailure captures the raw facts of a failed `hc send` dispatch attempt.
type SendFailure struct {
	Entry      ResumeEntry
	OccurredAt time.Time
	Error      string
}

// RecordOutcome describes the result of evaluating an Incident or send failure.
type RecordOutcome struct {
	Enqueued  bool
	Paused    bool
	Duplicate bool
	Attempt   int
	Reason    string
}

// EnableAt turns the Host Toggle on and records an EnabledAt cutoff so
// pre-toggle log errors are never resurrected after flipping OFF -> ON.
func (s *Store) EnableAt(now time.Time) error {
	nowUTC := now.UTC()
	_, err := s.update(func(st *HostState) error {
		st.Enabled = true
		st.EnabledAt = nowUTC
		return nil
	})
	return err
}

// DisableAt turns the Host Toggle off, records DisabledAt, dismisses every
// currently queued Incident so flipping OFF -> ON never resurrects them, and
// immediately clears all queued entries. Returns the number of entries cleared.
func (s *Store) DisableAt(now time.Time) (int, error) {
	var cleared int
	nowUTC := now.UTC()
	_, err := s.update(func(st *HostState) error {
		st.Enabled = false
		st.DisabledAt = nowUTC
		cleared = len(st.Queue)
		for _, entry := range st.Queue {
			st.DismissedIncidents[entry.TerminalID] = DismissedIncident{
				Turn:           entry.Turn,
				Fingerprint:    entry.Fingerprint,
				ConversationID: entry.ConversationID,
				DismissedAt:    nowUTC,
			}
		}
		st.Queue = []ResumeEntry{}
		return nil
	})
	return cleared, err
}

// Cancel cancels only the current Incident for terminalID, recording its turn
// and fingerprint so the same unchanged stop is not re-queued.
func (s *Store) Cancel(terminalID string, now time.Time) (bool, error) {
	terminalID = strings.TrimSpace(terminalID)
	if terminalID == "" {
		return false, nil
	}
	var cancelled bool
	_, _, err := s.mutate(func(st *HostState) (bool, error) {
		for i, entry := range st.Queue {
			if entry.TerminalID == terminalID {
				st.Queue = append(st.Queue[:i], st.Queue[i+1:]...)
				st.DismissedIncidents[terminalID] = DismissedIncident{
					Turn:           entry.Turn,
					Fingerprint:    entry.Fingerprint,
					ConversationID: entry.ConversationID,
					DismissedAt:    now.UTC(),
				}
				cancelled = true
				return true, nil
			}
		}
		return false, nil
	})
	return cancelled, err
}

// Remove deletes the pending entry for terminalID without marking it dismissed.
func (s *Store) Remove(terminalID string) (bool, error) {
	terminalID = strings.TrimSpace(terminalID)
	if terminalID == "" {
		return false, nil
	}
	var removed bool
	_, _, err := s.mutate(func(st *HostState) (bool, error) {
		for i, entry := range st.Queue {
			if entry.TerminalID == terminalID {
				st.Queue = append(st.Queue[:i], st.Queue[i+1:]...)
				removed = true
				return true, nil
			}
		}
		return false, nil
	})
	return removed, err
}

// RecordIncident atomically evaluates Host Toggle state, optional fallback
// cutoffs, dismissed Incidents, deduplication, consecutive no-progress retry
// cap, Progress Reset, backoff/reset timing, and Resume Entry assembly under
// the state file lock.
func (s *Store) RecordIncident(incident Incident) (RecordOutcome, error) {
	terminalID := strings.TrimSpace(incident.TerminalID)
	if terminalID == "" {
		return RecordOutcome{Reason: "missing_terminal_id"}, nil
	}
	if !incident.Classification.Actionable() {
		return RecordOutcome{Reason: "ignored"}, nil
	}
	incident.TerminalID = terminalID
	fingerprint := incident.Classification.Fingerprint
	detectedUTC := incident.detectedAtUTC()
	occurredUTC := incident.occurredAtUTC()

	var out RecordOutcome
	_, _, err := s.mutate(func(st *HostState) (bool, error) {
		if !st.Enabled {
			out = RecordOutcome{Reason: "host_disabled"}
			return false, nil
		}
		if incident.EnforceCutoffs {
			if !st.EnabledAt.IsZero() && !occurredUTC.After(st.EnabledAt) {
				out = RecordOutcome{Reason: "stale_before_enable"}
				return false, nil
			}
			if !st.DisabledAt.IsZero() && !occurredUTC.After(st.DisabledAt) {
				out = RecordOutcome{Reason: "stale_before_disable"}
				return false, nil
			}
			if rs, hasRS := st.RetryStates[terminalID]; hasRS && !rs.LastDispatchedAt.IsZero() && !occurredUTC.After(rs.LastDispatchedAt) {
				out = RecordOutcome{Reason: "stale_before_dispatch"}
				return false, nil
			}
		}
		if dismissed, ok := st.DismissedIncidents[terminalID]; ok {
			if dismissed.Turn == incident.Turn && dismissed.Fingerprint == fingerprint {
				out = RecordOutcome{Reason: "dismissed"}
				return false, nil
			}
		}
		for _, existing := range st.Queue {
			if existing.TerminalID == terminalID && existing.Turn == incident.Turn && existing.Fingerprint == fingerprint {
				out = RecordOutcome{Duplicate: true, Attempt: existing.Attempt, Reason: "duplicate"}
				return false, nil
			}
		}

		pw := resolveProgressWindow(s.getenv(), st.Config)
		retryCap := st.Config.effectiveRetryCap()
		rs := st.RetryStates[terminalID]

		if !rs.PausedAt.IsZero() {
			if incident.Turn <= rs.PausedTurn {
				out = RecordOutcome{Paused: true, Attempt: rs.ConsecutiveFailures, Reason: "retry_cap_paused"}
				return false, nil
			}
			// User manually advanced the terminal past the paused Incident.
			rs.ConsecutiveFailures = 0
			rs.AwaitingOutcome = false
			rs.PausedAt = time.Time{}
			rs.PausedTurn = 0
			rs.PausedFingerprint = ""
			rs.PausedReason = ""
			delete(st.Notices, terminalID)
		}

		// A newer Incident supersedes any previously dismissed Incident for this terminal.
		delete(st.DismissedIncidents, terminalID)

		if rs.AwaitingOutcome {
			elapsed := occurredUTC.Sub(rs.LastDispatchedAt)
			if elapsed >= pw || incident.Turn >= rs.LastDispatchedTurn+2 {
				// Progress Reset: sustained work or multi-turn progress after resume.
				rs.ConsecutiveFailures = 0
				rs.AwaitingOutcome = false
				delete(st.Notices, terminalID)
			} else {
				rs.ConsecutiveFailures++
				rs.AwaitingOutcome = false
				if rs.ConsecutiveFailures >= retryCap {
					notice := fmt.Sprintf("paused after %d consecutive no-progress resume attempts", rs.ConsecutiveFailures)
					if summary := strings.TrimSpace(incident.Classification.Summary); summary != "" {
						notice += ": " + summary
					}
					rs.PausedAt = detectedUTC
					rs.PausedTurn = incident.Turn
					rs.PausedFingerprint = fingerprint
					rs.PausedReason = notice
					st.RetryStates[terminalID] = rs
					st.Notices[terminalID] = notice
					removeEntryByID(&st.Queue, terminalID)
					out = RecordOutcome{
						Paused:  true,
						Attempt: rs.ConsecutiveFailures,
						Reason:  "retry_cap_paused",
					}
					return true, nil
				}
			}
		}

		schedule := resolveBackoffSchedule(s.getenv(), st.Config)
		entry := buildResumeEntry(incident, st.Config, rs.ConsecutiveFailures, schedule)
		upsertEntry(&st.Queue, entry)
		st.RetryStates[terminalID] = rs
		out = RecordOutcome{
			Enqueued: true,
			Attempt:  rs.ConsecutiveFailures,
			Reason:   "enqueued",
		}
		return true, nil
	})
	return out, err
}

// RecordDispatch records a successful automated `hc send` dispatch so
// subsequent stops within the progress window increment the failure streak.
func (s *Store) RecordDispatch(terminalID string, turn int, fingerprint string, now time.Time) error {
	terminalID = strings.TrimSpace(terminalID)
	if terminalID == "" {
		return nil
	}
	nowUTC := now.UTC()
	_, err := s.update(func(st *HostState) error {
		removeEntryByID(&st.Queue, terminalID)
		delete(st.Notices, terminalID)
		rs := st.RetryStates[terminalID]
		rs.AwaitingOutcome = true
		rs.LastDispatchedAt = nowUTC
		rs.LastDispatchedTurn = turn
		rs.LastDispatchedFingerprint = fingerprint
		rs.PausedAt = time.Time{}
		rs.PausedTurn = 0
		rs.PausedFingerprint = ""
		rs.PausedReason = ""
		st.RetryStates[terminalID] = rs
		return nil
	})
	return err
}

// RecordSendFailure atomically records a failed `hc send` dispatch attempt,
// advancing LastDispatchedAt and ConsecutiveFailures so fallback log scanning
// never spin-retries every tick. Below the retry cap, the Resume Entry is
// rescheduled using the same 0-indexed backoff convention as RecordIncident;
// once the cap is reached, the entry is removed, paused with a visible notice,
// and dismissed.
func (s *Store) RecordSendFailure(failure SendFailure) (RecordOutcome, error) {
	terminalID := strings.TrimSpace(failure.Entry.TerminalID)
	if terminalID == "" {
		return RecordOutcome{Reason: "missing_terminal_id"}, nil
	}
	nowUTC := failure.OccurredAt.UTC()
	if nowUTC.IsZero() {
		nowUTC = time.Now().UTC()
	}
	cleanErr := strings.TrimSpace(failure.Error)

	var out RecordOutcome
	_, _, err := s.mutate(func(st *HostState) (bool, error) {
		retryCap := st.Config.effectiveRetryCap()
		rs := st.RetryStates[terminalID]
		backoffAttempt := rs.ConsecutiveFailures // 0-indexed, matching RecordIncident
		rs.AwaitingOutcome = false
		rs.LastDispatchedAt = nowUTC
		rs.LastDispatchedTurn = failure.Entry.Turn
		rs.LastDispatchedFingerprint = failure.Entry.Fingerprint
		rs.ConsecutiveFailures++

		if rs.ConsecutiveFailures >= retryCap {
			notice := fmt.Sprintf("paused after %d consecutive send failures", rs.ConsecutiveFailures)
			if cleanErr != "" {
				notice += ": " + cleanErr
			}
			rs.PausedAt = nowUTC
			rs.PausedTurn = failure.Entry.Turn
			rs.PausedFingerprint = failure.Entry.Fingerprint
			rs.PausedReason = notice
			st.RetryStates[terminalID] = rs
			st.Notices[terminalID] = notice
			st.DismissedIncidents[terminalID] = DismissedIncident{
				Turn:           failure.Entry.Turn,
				Fingerprint:    failure.Entry.Fingerprint,
				ConversationID: failure.Entry.ConversationID,
				DismissedAt:    nowUTC,
			}
			removeEntryByID(&st.Queue, terminalID)
			out = RecordOutcome{
				Paused:  true,
				Attempt: rs.ConsecutiveFailures,
				Reason:  "retry_cap_paused",
			}
			return true, nil
		}

		if !st.Enabled {
			st.RetryStates[terminalID] = rs
			removeEntryByID(&st.Queue, terminalID)
			out = RecordOutcome{
				Attempt: rs.ConsecutiveFailures,
				Reason:  "host_disabled",
			}
			return true, nil
		}

		schedule := resolveBackoffSchedule(s.getenv(), st.Config)
		delay := backoffDelay(backoffAttempt, schedule)
		updated := failure.Entry
		updated.TerminalID = terminalID
		updated.Attempt = rs.ConsecutiveFailures
		updated.TimingSource = TimingTransientBackoff
		updated.ResumeAt = nowUTC.Add(delay)
		updated.LastFailure = cleanErr

		upsertEntry(&st.Queue, updated)
		if cleanErr != "" {
			st.Notices[terminalID] = cleanErr
		}
		st.RetryStates[terminalID] = rs
		out = RecordOutcome{
			Enqueued: true,
			Attempt:  rs.ConsecutiveFailures,
			Reason:   "send_failed_backoff",
		}
		return true, nil
	})
	return out, err
}

// ResetProgress clears a terminal's consecutive no-progress failure streak,
// pause state, and failure notice (Progress Reset).
func (s *Store) ResetProgress(terminalID string) (bool, error) {
	terminalID = strings.TrimSpace(terminalID)
	if terminalID == "" {
		return false, nil
	}
	var changed bool
	_, _, err := s.mutate(func(st *HostState) (bool, error) {
		changed = clearRetryProgress(st, terminalID)
		return changed, nil
	})
	return changed, err
}

// RecordTurnProgress atomically evaluates Progress Reset for terminalID on a
// terminal turn advance. It resets consecutive failure and pause state only
// when the terminal has advanced at least 2 turns past LastDispatchedTurn while
// awaiting outcome, or moved strictly past PausedTurn while paused.
func (s *Store) RecordTurnProgress(terminalID string, turn int) (bool, error) {
	terminalID = strings.TrimSpace(terminalID)
	if terminalID == "" {
		return false, nil
	}
	var reset bool
	_, _, err := s.mutate(func(st *HostState) (bool, error) {
		rs, ok := st.RetryStates[terminalID]
		if !ok {
			return false, nil
		}
		if (rs.AwaitingOutcome && turn >= rs.LastDispatchedTurn+2) ||
			(!rs.PausedAt.IsZero() && turn > rs.PausedTurn) {
			reset = clearRetryProgress(st, terminalID)
			return reset, nil
		}
		return false, nil
	})
	return reset, err
}

// CheckProgressResets atomically clears consecutive failure streaks for any
// terminal whose last automated dispatch has run past the progress window
// without re-queueing.
func (s *Store) CheckProgressResets(now time.Time) (int, error) {
	nowUTC := now.UTC()
	var count int
	_, _, err := s.mutate(func(hs *HostState) (bool, error) {
		pw := resolveProgressWindow(s.getenv(), hs.Config)
		queued := make(map[string]bool, len(hs.Queue))
		for _, e := range hs.Queue {
			queued[e.TerminalID] = true
		}
		for id, rs := range hs.RetryStates {
			if rs.AwaitingOutcome && !queued[id] && !rs.LastDispatchedAt.IsZero() && nowUTC.Sub(rs.LastDispatchedAt) >= pw {
				rs.ConsecutiveFailures = 0
				rs.AwaitingOutcome = false
				hs.RetryStates[id] = rs
				delete(hs.Notices, id)
				count++
			}
		}
		return count > 0, nil
	})
	return count, err
}

// buildResumeEntry is the single Resume Entry assembler shared by Stop Hook
// and fallback log scanning. Both explicit reset durations and transient
// backoff delays anchor to incident.occurredAtUTC() (ErrorTime when known,
// otherwise DetectedAt).
func buildResumeEntry(
	inc Incident,
	cfg HostConfig,
	attempt int,
	backoffSchedule []time.Duration,
) ResumeEntry {
	detectedAt := inc.detectedAtUTC()
	occurredAt := inc.occurredAtUTC()
	cwd := strings.TrimSpace(inc.CWD)
	title := strings.TrimSpace(inc.Title)
	if title == "" && cwd != "" {
		title = filepath.Base(cwd)
	}

	cls := inc.Classification
	var (
		timingSource string
		resumeAt     time.Time
	)
	if cls.Kind == classifier.KindTimedQuota {
		timingSource = TimingExplicitReset
		resumeAt = occurredAt.Add(cls.ResetDuration + cfg.bufferDuration())
	} else {
		timingSource = TimingTransientBackoff
		delay := backoffDelay(attempt, backoffSchedule)
		resumeAt = occurredAt.Add(delay)
	}

	return ResumeEntry{
		TerminalID:     strings.TrimSpace(inc.TerminalID),
		ConversationID: strings.TrimSpace(inc.ConversationID),
		Title:          title,
		CWD:            cwd,
		Where:          strings.TrimSpace(inc.Where),
		Model:          strings.TrimSpace(inc.Model),
		TimingSource:   timingSource,
		DetectedAt:     detectedAt,
		ResumeAt:       resumeAt,
		Turn:           inc.Turn,
		Attempt:        attempt,
		Fingerprint:    cls.Fingerprint,
		ErrorSummary:   cls.Summary,
	}
}

func clearRetryProgress(st *HostState, terminalID string) bool {
	rs, hasRS := st.RetryStates[terminalID]
	_, hasNotice := st.Notices[terminalID]
	if !hasRS && !hasNotice {
		return false
	}
	if rs.ConsecutiveFailures == 0 && !rs.AwaitingOutcome && rs.PausedAt.IsZero() && !hasNotice {
		return false
	}
	rs.ConsecutiveFailures = 0
	rs.AwaitingOutcome = false
	rs.PausedAt = time.Time{}
	rs.PausedTurn = 0
	rs.PausedFingerprint = ""
	rs.PausedReason = ""
	st.RetryStates[terminalID] = rs
	delete(st.Notices, terminalID)
	return true
}

func upsertEntry(queue *[]ResumeEntry, entry ResumeEntry) {
	q := *queue
	for i := range q {
		if q[i].TerminalID == entry.TerminalID {
			q[i] = entry
			return
		}
	}
	*queue = append(q, entry)
}

func removeEntryByID(queue *[]ResumeEntry, terminalID string) {
	q := *queue
	for i, e := range q {
		if e.TerminalID == terminalID {
			*queue = append(q[:i], q[i+1:]...)
			return
		}
	}
}
