// Package daemon runs the Host Daemon scheduler loop, follows live `hc events`,
// scans per-PID Antigravity logs as a fallback, publishes live runtime info,
// and dispatches due Resume Entries through the Pre-Send Gate.
package daemon

import (
	"context"
	"os"
	"strings"
	"sync"
	"time"

	"github.com/giovannizhu/herdr-works/agy-auto-resume/cli/internal/hc"
	"github.com/giovannizhu/herdr-works/agy-auto-resume/cli/internal/logscan"
	"github.com/giovannizhu/herdr-works/agy-auto-resume/cli/internal/runtimeinfo"
	"github.com/giovannizhu/herdr-works/agy-auto-resume/cli/internal/state"
)

const (
	// DefaultTickInterval is how frequently the daemon checks for due entries.
	DefaultTickInterval = 1 * time.Second

	// DefaultLogScanInterval is how frequently the daemon runs the per-PID cli-*.log fallback scan.
	DefaultLogScanInterval = 5 * time.Second

	// DefaultWakeSettle is the settle window waited after startup or wake jumps past resumeAt.
	DefaultWakeSettle = time.Duration(state.DefaultWakeSettleSeconds) * time.Second

	// DefaultJumpThreshold is the wall-clock vs monotonic delta that indicates host sleep/wake.
	DefaultJumpThreshold = 15 * time.Second

	// DefaultEventReconnectBase is the initial backoff delay when reconnecting `hc events --json`.
	DefaultEventReconnectBase = 200 * time.Millisecond
	maxEventReconnectDelay    = 5 * time.Second

	hcCallTimeout = 10 * time.Second
)

// TickReport summarizes one scheduler pass.
type TickReport struct {
	Checked    int
	Dispatched int
	Rejected   int
	Failed     int
	Settling   bool
}

// Daemon executes the Host Daemon scheduler, event subscriber, and fallback log scanner.
type Daemon struct {
	Store              *state.Store
	HC                 hc.Client
	Probe              logscan.ProcessProbe
	Getenv             func(string) string
	Now                func() time.Time
	MonotonicNow       func() time.Time
	LogLocation        *time.Location
	Version            string
	ProtocolVersion    int
	Service            string
	TickInterval       time.Duration
	LogScanInterval    time.Duration
	WakeSettle         *time.Duration
	JumpThreshold      time.Duration
	EventReconnectBase time.Duration

	clockMu      sync.Mutex
	hasLastClock bool
	lastWallNow  time.Time
	lastMonoNow  time.Time
	settleUntil  time.Time
}

func (d *Daemon) getenv() func(string) string {
	if d.Getenv != nil {
		return d.Getenv
	}
	return os.Getenv
}

func (d *Daemon) now() time.Time {
	if d.Now != nil {
		return d.Now().UTC()
	}
	return time.Now().UTC()
}

func (d *Daemon) monotonicNow() time.Time {
	if d.MonotonicNow != nil {
		return d.MonotonicNow()
	}
	return time.Now()
}

func (d *Daemon) tickInterval() time.Duration {
	if d.TickInterval > 0 {
		return d.TickInterval
	}
	return DefaultTickInterval
}

func (d *Daemon) logScanInterval() time.Duration {
	if d.LogScanInterval > 0 {
		return d.LogScanInterval
	}
	if raw := strings.TrimSpace(d.getenv()("HERDR_AGY_RESUME_LOGSCAN_INTERVAL")); raw != "" {
		if dur, err := time.ParseDuration(raw); err == nil && dur > 0 {
			return dur
		}
	}
	return DefaultLogScanInterval
}

func (d *Daemon) wakeSettle(cfg state.HostConfig) time.Duration {
	if d.WakeSettle != nil && *d.WakeSettle >= 0 {
		return *d.WakeSettle
	}
	if raw := strings.TrimSpace(d.getenv()("HERDR_AGY_RESUME_WAKE_SETTLE")); raw != "" {
		if dur, err := time.ParseDuration(raw); err == nil && dur >= 0 {
			return dur
		}
	}
	if cfg.WakeSettleSeconds > 0 {
		return time.Duration(cfg.WakeSettleSeconds) * time.Second
	}
	return DefaultWakeSettle
}

func (d *Daemon) jumpThreshold() time.Duration {
	if d.JumpThreshold > 0 {
		return d.JumpThreshold
	}
	return DefaultJumpThreshold
}

func (d *Daemon) eventReconnectBase() time.Duration {
	if d.EventReconnectBase > 0 {
		return d.EventReconnectBase
	}
	if raw := strings.TrimSpace(d.getenv()("HERDR_AGY_RESUME_EVENT_RECONNECT")); raw != "" {
		if dur, err := time.ParseDuration(raw); err == nil && dur > 0 {
			return dur
		}
	}
	return DefaultEventReconnectBase
}

func (d *Daemon) logLocation() *time.Location {
	if d.LogLocation != nil {
		return d.LogLocation
	}
	return time.Local
}

func (d *Daemon) hcClient() hc.Client {
	if d.HC != nil {
		return d.HC
	}
	return &hc.ExecClient{}
}

func (d *Daemon) probe() logscan.ProcessProbe {
	if d.Probe != nil {
		return d.Probe
	}
	return logscan.DefaultProbe()
}

func (d *Daemon) isSettling() bool {
	d.clockMu.Lock()
	defer d.clockMu.Unlock()
	return !d.settleUntil.IsZero() && d.monotonicNow().Before(d.settleUntil)
}

func (d *Daemon) evaluateSettleWindow(now, monoNow time.Time, st state.HostState) bool {
	d.clockMu.Lock()
	defer d.clockMu.Unlock()

	hasOverdue := false
	if st.Enabled {
		for _, entry := range st.Queue {
			if now.After(entry.ResumeAt) {
				hasOverdue = true
				break
			}
		}
	}

	settle := d.wakeSettle(st.Config)
	if !d.hasLastClock {
		if hasOverdue && settle > 0 {
			d.settleUntil = monoNow.Add(settle)
		}
	} else {
		wallDelta := now.Sub(d.lastWallNow)
		monoDelta := monoNow.Sub(d.lastMonoNow)
		if wallDelta-monoDelta > d.jumpThreshold() && hasOverdue && settle > 0 {
			candidate := monoNow.Add(settle)
			if candidate.After(d.settleUntil) {
				d.settleUntil = candidate
			}
		}
	}
	d.lastWallNow = now
	d.lastMonoNow = monoNow
	d.hasLastClock = true

	if !d.settleUntil.IsZero() {
		if monoNow.Before(d.settleUntil) {
			return true
		}
		d.settleUntil = time.Time{}
	}
	return false
}

// Tick checks persisted Resume Entries against the current clock, applies
// Progress Reset for sessions that ran past the progress window, enforces the
// startup/wake settle interval for past-due entries, and runs the Pre-Send Gate.
func (d *Daemon) Tick(ctx context.Context) TickReport {
	var rep TickReport
	st, err := d.Store.Load()
	if err != nil {
		return rep
	}

	now := d.now()
	monoNow := d.monotonicNow()
	_, _ = d.Store.CheckProgressResets(now)

	if d.evaluateSettleWindow(now, monoNow, st) {
		rep.Settling = true
		return rep
	}

	if !st.Enabled || len(st.Queue) == 0 {
		return rep
	}

	var due []state.ResumeEntry
	for _, entry := range st.Queue {
		if !now.Before(entry.ResumeAt) {
			due = append(due, entry)
		}
	}
	if len(due) == 0 {
		return rep
	}

	client := d.hcClient()
	for _, entry := range due {
		if ctx.Err() != nil {
			break
		}
		rep.Checked++

		// Re-load right before evaluating so concurrent disable/cancel takes effect immediately.
		fresh, err := d.Store.Load()
		if err != nil {
			rep.Failed++
			continue
		}
		if fresh.Enabled && !containsEntry(fresh.Queue, entry.TerminalID, entry.Turn, entry.Fingerprint) {
			continue
		}

		var term *hc.Terminal
		if fresh.Enabled {
			getCtx, cancelGet := context.WithTimeout(ctx, hcCallTimeout)
			got, err := client.Get(getCtx, entry.TerminalID)
			cancelGet()
			if err == nil {
				term = got
			}
		}

		if !evaluatePreSendGate(fresh.Enabled, entry, term) {
			rep.Rejected++
			if !fresh.Enabled {
				break
			}
			_, _ = d.Store.Remove(entry.TerminalID)
			continue
		}

		prompt := strings.TrimSpace(fresh.Config.Prompt)
		if prompt == "" {
			prompt = state.DefaultPrompt
		}

		sendCtx, cancelSend := context.WithTimeout(ctx, hcCallTimeout)
		err = client.Send(sendCtx, entry.TerminalID, prompt)
		cancelSend()
		if err != nil {
			rep.Failed++
			_, _ = d.Store.RecordSendFailure(state.SendFailure{
				Entry:      entry,
				OccurredAt: d.now(),
				Error:      err.Error(),
			})
			continue
		}

		rep.Dispatched++
		_ = d.Store.RecordDispatch(entry.TerminalID, entry.Turn, entry.Fingerprint, d.now())
	}

	return rep
}

// Run publishes live daemon runtime info, subscribes to `hc events --json` with
// automatic reconnect, runs periodic fallback log scanning, and executes the
// scheduler loop until ctx is cancelled.
func (d *Daemon) Run(ctx context.Context) error {
	runCtx, cancel := context.WithCancel(ctx)
	defer cancel()

	wakeCh := make(chan struct{}, 1)
	service := strings.TrimSpace(d.Service)
	if service == "" {
		service = "foreground"
	}
	srv, err := runtimeinfo.StartWithOptions(d.Store.Path(), runtimeinfo.Record{
		PID:             os.Getpid(),
		Version:         d.Version,
		ProtocolVersion: d.ProtocolVersion,
		Service:         service,
		StartedAt:       d.now(),
	}, runtimeinfo.StartOptions{
		WakeCh: wakeCh,
		OnStop: cancel,
	})
	if err != nil {
		return err
	}
	defer func() {
		_ = srv.Close()
	}()

	var wg sync.WaitGroup
	wg.Add(1)
	go func() {
		defer wg.Done()
		d.runEventSubscriber(runCtx)
	}()
	defer wg.Wait()

	d.Tick(runCtx)
	if !d.isSettling() {
		d.ScanFallback(runCtx)
	}

	ticker := time.NewTicker(d.tickInterval())
	defer ticker.Stop()

	scanTicker := time.NewTicker(d.logScanInterval())
	defer scanTicker.Stop()

	for {
		select {
		case <-runCtx.Done():
			return nil
		case <-wakeCh:
			d.Tick(runCtx)
		case <-ticker.C:
			d.Tick(runCtx)
		case <-scanTicker.C:
			if !d.isSettling() {
				if d.ScanFallback(runCtx) > 0 {
					d.Tick(runCtx)
				}
			}
		}
	}
}

// evaluatePreSendGate verifies all five Pre-Send Gate invariants before
// dispatching a resume prompt:
// 1. Host Toggle is enabled.
// 2. Terminal exists and is live.
// 3. Foreground process is `agy`.
// 4. Terminal status is neither "working" nor "blocked".
// 5. Terminal turn matches the turn snapshotted when the Resume Entry was queued.
func evaluatePreSendGate(enabled bool, entry state.ResumeEntry, term *hc.Terminal) bool {
	if !enabled {
		return false
	}
	if !term.IsLive() {
		return false
	}
	if !hc.IsAgyForeground(term.Foreground) {
		return false
	}
	if term.IsWorking() || term.IsBlocked() {
		return false
	}
	return term.Turn == entry.Turn
}

// shouldAutoCancelFromTerminal reports whether a live terminal snapshot shows
// the session is no longer eligible to wait for its queued Resume Entry.
func shouldAutoCancelFromTerminal(entry state.ResumeEntry, term *hc.Terminal) bool {
	if !term.IsLive() {
		return true
	}
	if term.Foreground != nil && !hc.IsAgyForeground(term.Foreground) {
		return true
	}
	if term.IsWorking() {
		return true
	}
	return term.Turn != entry.Turn
}

func containsEntry(queue []state.ResumeEntry, terminalID string, turn int, fingerprint string) bool {
	for _, e := range queue {
		if e.TerminalID == terminalID && e.Turn == turn && e.Fingerprint == fingerprint {
			return true
		}
	}
	return false
}
