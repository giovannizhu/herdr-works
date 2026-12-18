package daemon

import (
	"context"
	"strings"
	"time"

	"github.com/giovannizhu/herdr-works/agy-auto-resume/cli/internal/hc"
	"github.com/giovannizhu/herdr-works/agy-auto-resume/cli/internal/state"
)

func (d *Daemon) runEventSubscriber(ctx context.Context) {
	client := d.hcClient()
	baseDelay := d.eventReconnectBase()
	delay := baseDelay

	for {
		if ctx.Err() != nil {
			return
		}
		receivedAny := false
		_ = client.SubscribeEvents(ctx, func(ev hc.Event) {
			receivedAny = true
			d.HandleEvent(ctx, ev)
		})
		if ctx.Err() != nil {
			return
		}
		if receivedAny {
			delay = baseDelay
		}
		timer := time.NewTimer(delay)
		select {
		case <-ctx.Done():
			timer.Stop()
			return
		case <-timer.C:
		}
		delay *= 2
		if delay > maxEventReconnectDelay {
			delay = maxEventReconnectDelay
		}
	}
}

// HandleEvent processes a single parsed `hc events --json` event and
// immediately auto-cancels pending Resume Entries when the user takes over
// (working, turn advance, foreground exit) or the terminal finishes/exits.
func (d *Daemon) HandleEvent(ctx context.Context, ev hc.Event) {
	switch ev.Kind {
	case "heartbeat":
		return
	case "snapshot", "missed":
		if len(ev.Terminals) > 0 {
			d.reconcileSnapshot(ev.Terminals)
		}
		return
	}

	termID := strings.TrimSpace(ev.TerminalID)
	if !hc.IsLocalAddress(termID) {
		return
	}

	// Track Progress Reset on turn advances atomically even when no entry is queued.
	if ev.Turn != nil {
		_, _ = d.Store.RecordTurnProgress(termID, *ev.Turn)
	}

	st, err := d.Store.Load()
	if err != nil {
		return
	}

	entry, queued := findEntry(st.Queue, termID)
	if !queued {
		return
	}

	switch ev.Kind {
	case "finished", "removed", "lost":
		_, _ = d.Store.Remove(termID)
	case "restarted":
		if ev.Foreground != nil && !hc.IsAgyForeground(ev.Foreground) {
			_, _ = d.Store.Remove(termID)
			return
		}
		d.verifyOrCancelTerminal(ctx, termID, entry)
	case "foreground":
		if ev.Foreground != nil && !hc.IsAgyForeground(ev.Foreground) {
			_, _ = d.Store.Remove(termID)
		}
	case "turn":
		if ev.Turn != nil && *ev.Turn != entry.Turn {
			_, _ = d.Store.Remove(termID)
		}
	case "status":
		if ev.Status.IsWorking() {
			_, _ = d.Store.Remove(termID)
			return
		}
		if ev.Foreground != nil && !hc.IsAgyForeground(ev.Foreground) {
			_, _ = d.Store.Remove(termID)
			return
		}
		if ev.StatusCleared || (ev.Status != nil && strings.TrimSpace(ev.Status.App) != "" && !ev.Status.IsAntigravity()) {
			d.verifyOrCancelTerminal(ctx, termID, entry)
		}
	default:
		if strings.TrimSpace(ev.State) != "" && !ev.IsLive() {
			_, _ = d.Store.Remove(termID)
			return
		}
		if ev.Foreground != nil && !hc.IsAgyForeground(ev.Foreground) {
			_, _ = d.Store.Remove(termID)
			return
		}
		if ev.Turn != nil && *ev.Turn != entry.Turn {
			_, _ = d.Store.Remove(termID)
		}
	}
}

func (d *Daemon) reconcileSnapshot(terminals []hc.Terminal) {
	st, err := d.Store.Load()
	if err != nil || len(st.Queue) == 0 {
		return
	}
	byAddr := make(map[string]hc.Terminal, len(terminals))
	for _, t := range terminals {
		if hc.IsLocalAddress(t.Address) {
			byAddr[t.Address] = t
		}
	}
	settling := d.isSettling()
	for _, entry := range st.Queue {
		term, exists := byAddr[entry.TerminalID]
		if !exists {
			// During startup/wake settle, defer pruning missing terminals until
			// herdr-core finishes restoring kept terminals.
			if !settling {
				_, _ = d.Store.Remove(entry.TerminalID)
			}
			continue
		}
		if shouldAutoCancelFromTerminal(entry, &term) {
			_, _ = d.Store.Remove(entry.TerminalID)
		}
	}
}

func (d *Daemon) verifyOrCancelTerminal(ctx context.Context, termID string, entry state.ResumeEntry) {
	getCtx, cancel := context.WithTimeout(ctx, hcCallTimeout)
	defer cancel()
	term, err := d.hcClient().Get(getCtx, termID)
	if err != nil || term == nil || shouldAutoCancelFromTerminal(entry, term) {
		_, _ = d.Store.Remove(termID)
	}
}

func findEntry(queue []state.ResumeEntry, terminalID string) (state.ResumeEntry, bool) {
	for _, e := range queue {
		if e.TerminalID == terminalID {
			return e, true
		}
	}
	return state.ResumeEntry{}, false
}
