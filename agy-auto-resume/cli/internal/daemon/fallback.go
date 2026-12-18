package daemon

import (
	"context"
	"strings"

	"github.com/giovannizhu/herdr-works/agy-auto-resume/cli/internal/hc"
	"github.com/giovannizhu/herdr-works/agy-auto-resume/cli/internal/logscan"
	"github.com/giovannizhu/herdr-works/agy-auto-resume/cli/internal/state"
)

// ScanFallback inspects live local `agy` terminals via `hc ls --json` and
// per-PID `cli-*.log` / `presence/<convId>.lock` descriptors to queue pre-existing
// or missed-hook sessions. Returns the number of newly queued entries.
func (d *Daemon) ScanFallback(ctx context.Context) int {
	st, err := d.Store.Load()
	if err != nil || !st.Enabled {
		return 0
	}

	client := d.hcClient()
	listCtx, cancelList := context.WithTimeout(ctx, hcCallTimeout)
	terms, err := client.List(listCtx)
	cancelList()
	if err != nil || len(terms) == 0 {
		return 0
	}

	queued := make(map[string]bool, len(st.Queue))
	for _, e := range st.Queue {
		queued[e.TerminalID] = true
	}

	now := d.now()
	probe := d.probe()
	added := 0

	for _, listed := range terms {
		if ctx.Err() != nil {
			break
		}
		if !hc.IsLocalAddress(listed.Address) {
			continue
		}
		if queued[listed.Address] {
			continue
		}
		if !listed.IsLive() {
			continue
		}
		if listed.IsWorking() || listed.IsBlocked() {
			continue
		}
		if strings.TrimSpace(listed.Agent) != "" && !listed.IsAntigravity() {
			continue
		}

		term := &listed
		if term.Foreground == nil || term.Foreground.PID <= 0 {
			getCtx, cancelGet := context.WithTimeout(ctx, hcCallTimeout)
			full, getErr := client.Get(getCtx, listed.Address)
			cancelGet()
			if getErr != nil || full == nil {
				continue
			}
			term = full
		}

		if !term.IsLive() {
			continue
		}
		if !hc.IsAgyForeground(term.Foreground) || term.Foreground.PID <= 0 {
			continue
		}
		if term.IsWorking() || term.IsBlocked() {
			continue
		}

		scanRes, scanErr := logscan.ScanPID(ctx, probe, term.Foreground.PID, now, d.logLocation())
		if scanErr != nil || !scanRes.HasFinding {
			continue
		}

		finding := scanRes.Finding
		convID := ""
		if len(scanRes.PresenceConvIDs) > 0 {
			convID = scanRes.PresenceConvIDs[0]
		}

		outcome, recErr := d.Store.RecordIncident(state.Incident{
			TerminalID:     term.Address,
			ConversationID: convID,
			Title:          term.Title,
			CWD:            term.EffectiveCWD(""),
			Where:          term.WhereLabel(),
			Model:          term.ModelLabel(),
			Turn:           term.Turn,
			DetectedAt:     now,
			OccurredAt:     finding.ErrorTime,
			EnforceCutoffs: true,
			Classification: finding.Classification,
		})
		if recErr == nil && outcome.Enqueued {
			queued[term.Address] = true
			added++
		}
	}

	return added
}
