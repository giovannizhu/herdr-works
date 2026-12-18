// Package hook implements Antigravity's native Stop Hook event handler and
// non-destructive registration/removal inside ~/.gemini/config/hooks.json.
package hook

import (
	"context"
	"encoding/json"
	"io"
	"os"
	"strings"
	"time"

	"github.com/giovannizhu/herdr-works/agy-auto-resume/cli/internal/classifier"
	"github.com/giovannizhu/herdr-works/agy-auto-resume/cli/internal/hc"
	"github.com/giovannizhu/herdr-works/agy-auto-resume/cli/internal/logscan"
	"github.com/giovannizhu/herdr-works/agy-auto-resume/cli/internal/runtimeinfo"
	"github.com/giovannizhu/herdr-works/agy-auto-resume/cli/internal/state"
)

const (
	maxStdinBytes = 1 << 20 // 1 MiB safety cap on hook stdin
	hcGetTimeout  = 2 * time.Second
)

// StopPayload models Antigravity's protojson camelCase Stop Hook stdin JSON.
type StopPayload struct {
	ConversationID       string   `json:"conversationId"`
	ParentConversationID string   `json:"parentConversationId,omitempty"`
	IsSubagent           bool     `json:"isSubagent,omitempty"`
	WorkspacePaths       []string `json:"workspacePaths,omitempty"`
	ModelName            string   `json:"modelName"`
	CWD                  string   `json:"cwd"`
	HookEventName        string   `json:"hookEventName"`
	ExecutionNum         int      `json:"executionNum"`
	TerminationReason    string   `json:"terminationReason"`
	Error                string   `json:"error"`
	FullyIdle            bool     `json:"fullyIdle"`
	ContinuationActive   bool     `json:"continuationActive"`
}

// StopResult describes the internal outcome of processing one Stop Hook event.
// The CLI layer always emits `{}` and exits 0 regardless of outcome.
type StopResult struct {
	Enqueued bool
	Reason   string
}

// HandleStop parses a Stop Hook payload from stdin, classifies timed quota and
// transient rate-limit/capacity errors, filters out non-root subagent stops,
// snapshots live terminal metadata via hcClient, and atomically records or
// enqueues a Resume Entry when enabled. It fails open on all errors.
func HandleStop(
	ctx context.Context,
	stdin io.Reader,
	getenv func(string) string,
	store *state.Store,
	hcClient hc.TerminalGetter,
	nowFn func() time.Time,
) StopResult {
	return HandleStopWithProbe(ctx, stdin, getenv, store, hcClient, logscan.DefaultProbe(), nowFn)
}

// HandleStopWithProbe is like HandleStop with an explicit logscan.ProcessProbe
// seam for testing root-conversation presence lock verification.
func HandleStopWithProbe(
	ctx context.Context,
	stdin io.Reader,
	getenv func(string) string,
	store *state.Store,
	hcClient hc.TerminalGetter,
	probe logscan.ProcessProbe,
	nowFn func() time.Time,
) StopResult {
	if getenv == nil {
		getenv = os.Getenv
	}
	if nowFn == nil {
		nowFn = func() time.Time { return time.Now().UTC() }
	}
	if probe == nil {
		probe = logscan.DefaultProbe()
	}

	terminalID := strings.TrimSpace(getenv("HC_TERMINAL_ID"))
	if terminalID == "" {
		return StopResult{Reason: "missing_terminal_id"}
	}
	if stdin == nil {
		return StopResult{Reason: "empty_stdin"}
	}

	raw, err := io.ReadAll(io.LimitReader(stdin, maxStdinBytes))
	if err != nil || len(strings.TrimSpace(string(raw))) == 0 {
		return StopResult{Reason: "empty_stdin"}
	}

	var payload StopPayload
	if err := json.Unmarshal(raw, &payload); err != nil {
		return StopResult{Reason: "malformed_json"}
	}

	if strings.TrimSpace(payload.ParentConversationID) != "" || payload.IsSubagent {
		return StopResult{Reason: "subagent_ignored"}
	}
	// Drop non-error continuationActive stops (e.g. normal chained hooks), while
	// still allowing retryable ERROR stops so /goal or chained Stop hooks recover
	// from quota/capacity errors.
	if payload.ContinuationActive && !classifier.IsErrorTermination(payload.TerminationReason) {
		return StopResult{Reason: "continuation_active"}
	}

	convID := strings.TrimSpace(payload.ConversationID)
	if convID == "" {
		convID = strings.TrimSpace(getenv("ANTIGRAVITY_CONVERSATION_ID"))
	}

	// Clean turn completion on the root session triggers Progress Reset.
	if isCleanTurnCompletion(payload.TerminationReason) {
		if hcClient == nil {
			hcClient = &hc.ExecClient{Socket: strings.TrimSpace(getenv("HC_TERMINAL_SOCKET"))}
		}
		getCtx, cancel := context.WithTimeout(ctx, hcGetTimeout)
		term, getErr := hcClient.Get(getCtx, terminalID)
		cancel()
		if getErr == nil && term != nil && matchRootConversation(ctx, probe, term, convID) != rootMismatch {
			_, _ = store.ResetProgress(terminalID)
		}
		return StopResult{Reason: "ignored"}
	}

	now := nowFn().UTC()
	cls := classifier.Classify(classifier.StopInput{
		TerminationReason: payload.TerminationReason,
		Error:             payload.Error,
	}, now)
	if !cls.Actionable() {
		if payload.ContinuationActive {
			return StopResult{Reason: "continuation_active"}
		}
		return StopResult{Reason: "ignored"}
	}

	if hcClient == nil {
		hcClient = &hc.ExecClient{Socket: strings.TrimSpace(getenv("HC_TERMINAL_SOCKET"))}
	}
	getCtx, cancel := context.WithTimeout(ctx, hcGetTimeout)
	defer cancel()
	term, err := hcClient.Get(getCtx, terminalID)
	if err != nil || term == nil {
		return StopResult{Reason: "hc_get_failed"}
	}
	if !term.IsLive() {
		return StopResult{Reason: "terminal_not_live"}
	}
	if term.Foreground != nil && !hc.IsAgyForeground(term.Foreground) {
		return StopResult{Reason: "foreground_not_agy"}
	}
	// Resolve the foreground `agy` PID's presence/<convId>.lock BEFORE checking
	// status == "working": Antigravity invokes Stop hooks synchronously before
	// transitioning to idle, so a confirmed root convID is accepted while any
	// mismatching subagent/swarm worker is ignored.
	rootState := matchRootConversation(getCtx, probe, term, convID)
	if rootState == rootMismatch {
		return StopResult{Reason: "non_root_conversation"}
	}
	if rootState != rootConfirmed && term.IsWorking() {
		return StopResult{Reason: "terminal_working"}
	}

	model := strings.TrimSpace(payload.ModelName)
	if model == "" {
		model = term.ModelLabel()
	}

	outcome, err := store.RecordIncident(state.Incident{
		TerminalID:     terminalID,
		ConversationID: convID,
		Title:          term.Title,
		CWD:            term.EffectiveCWD(payload.CWD),
		Where:          term.WhereLabel(),
		Model:          model,
		Turn:           term.Turn,
		DetectedAt:     now,
		OccurredAt:     now,
		Classification: cls,
	})
	if err != nil {
		return StopResult{Reason: "state_save_error"}
	}
	if !outcome.Enqueued {
		return StopResult{Reason: outcome.Reason}
	}
	runtimeinfo.NotifyWake(store.Path())
	return StopResult{Enqueued: true, Reason: "enqueued"}
}

func isCleanTurnCompletion(reason string) bool {
	switch strings.ToUpper(strings.TrimSpace(reason)) {
	case "NO_TOOL_CALL", "EXECUTOR_TERMINATION_REASON_NO_TOOL_CALL":
		return true
	default:
		return false
	}
}

type rootMatch int

const (
	rootUnknown rootMatch = iota
	rootConfirmed
	rootMismatch
)

func matchRootConversation(ctx context.Context, probe logscan.ProcessProbe, term *hc.Terminal, convID string) rootMatch {
	if convID == "" || term == nil || term.Foreground == nil || term.Foreground.PID <= 0 || probe == nil {
		return rootUnknown
	}
	openFiles, err := probe.InspectPID(ctx, term.Foreground.PID)
	if err != nil || len(openFiles.PresenceConvIDs) == 0 {
		return rootUnknown
	}
	for _, rootID := range openFiles.PresenceConvIDs {
		if rootID == convID {
			return rootConfirmed
		}
	}
	return rootMismatch
}
