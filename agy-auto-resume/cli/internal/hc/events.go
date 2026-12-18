package hc

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"strings"
)

const maxEventLineBytes = 4 * 1024 * 1024 // 4 MiB for large terminal snapshots

// Event models one parsed JSON line from `hc events --json`.
type Event struct {
	Kind          string
	Seq           uint64
	TerminalID    string
	State         string
	Status        *TerminalStatus
	StatusCleared bool
	Turn          *int
	Foreground    *Foreground
	Terminals     []Terminal
}

// IsLive reports whether the event's State field is "live" (case- and whitespace-normalized).
func (e Event) IsLive() bool {
	return IsLiveState(e.State)
}

// SubscribeEvents streams `hc events --json` lines until EOF, command exit, or
// ctx cancellation, invoking onEvent for each parsed event.
func (c *ExecClient) SubscribeEvents(ctx context.Context, onEvent func(Event)) error {
	cmd := c.command(ctx, "events", "--json")
	configureStreamCmd(cmd)
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return fmt.Errorf("hc events stdout pipe: %w", err)
	}
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	if err := cmd.Start(); err != nil {
		return fmt.Errorf("hc events start: %w", err)
	}

	scanner := bufio.NewScanner(stdout)
	scanner.Buffer(make([]byte, 0, 64*1024), maxEventLineBytes)
	for scanner.Scan() {
		if ctx.Err() != nil {
			break
		}
		if ev, ok := ParseEventLine(scanner.Bytes()); ok && onEvent != nil {
			onEvent(ev)
		}
	}
	scanErr := scanner.Err()
	waitErr := cmd.Wait()
	if ctx.Err() != nil {
		return ctx.Err()
	}
	if scanErr != nil {
		return fmt.Errorf("hc events scan: %w", scanErr)
	}
	if waitErr != nil {
		msg := strings.TrimSpace(stderr.String())
		if msg != "" {
			return fmt.Errorf("hc events: %w: %s", waitErr, msg)
		}
		return fmt.Errorf("hc events: %w", waitErr)
	}
	return nil
}

// ParseEventLine parses one NDJSON line emitted by `hc events --json`.
// Supports initial SubscribeResult snapshots, JSON-RPC 2.0 `event` / `heartbeat`
// / `missed` notifications, and flat event JSON objects.
func ParseEventLine(raw []byte) (Event, bool) {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 || trimmed[0] != '{' {
		return Event{}, false
	}

	var envelope struct {
		Method    string          `json:"method"`
		Params    json.RawMessage `json:"params"`
		Seq       uint64          `json:"seq"`
		Terminals []Terminal      `json:"terminals"`
		// Flat fallback fields
		Type       string          `json:"type"`
		Terminal   string          `json:"terminal"`
		Address    string          `json:"address"`
		State      string          `json:"state"`
		Status     json.RawMessage `json:"status"`
		Turn       *int            `json:"turn"`
		Foreground *Foreground     `json:"foreground"`
	}
	if err := json.Unmarshal(trimmed, &envelope); err != nil {
		return Event{}, false
	}

	// JSON-RPC notification format (live `hc events --json`).
	switch strings.ToLower(strings.TrimSpace(envelope.Method)) {
	case "heartbeat":
		var p struct {
			Seq uint64 `json:"seq"`
		}
		_ = json.Unmarshal(envelope.Params, &p)
		return Event{Kind: "heartbeat", Seq: p.Seq}, true
	case "missed":
		var p struct {
			Seq       uint64     `json:"seq"`
			Terminals []Terminal `json:"terminals"`
		}
		_ = json.Unmarshal(envelope.Params, &p)
		return Event{Kind: "missed", Seq: p.Seq, Terminals: p.Terminals}, true
	case "event":
		var p struct {
			Seq      uint64          `json:"seq"`
			Terminal string          `json:"terminal"`
			Type     string          `json:"type"`
			Data     json.RawMessage `json:"data"`
		}
		if err := json.Unmarshal(envelope.Params, &p); err != nil {
			return Event{}, false
		}
		ev := Event{
			Kind:       strings.ToLower(strings.TrimSpace(p.Type)),
			Seq:        p.Seq,
			TerminalID: strings.TrimSpace(p.Terminal),
		}
		applyEventData(&ev, p.Data)
		if ev.Kind == "" {
			return Event{}, false
		}
		return ev, true
	}

	// Initial SubscribeResult snapshot line: {"channel":null,"seq":...,"terminals":[...]}
	if envelope.Terminals != nil && envelope.Type == "" {
		return Event{
			Kind:      "snapshot",
			Seq:       envelope.Seq,
			Terminals: envelope.Terminals,
		}, true
	}

	// Flat event object format (for synthetic streams or direct event pipes).
	if kind := strings.ToLower(strings.TrimSpace(envelope.Type)); kind != "" {
		termID := strings.TrimSpace(envelope.Terminal)
		if termID == "" {
			termID = strings.TrimSpace(envelope.Address)
		}
		ev := Event{
			Kind:       kind,
			Seq:        envelope.Seq,
			TerminalID: termID,
			State:      strings.TrimSpace(envelope.State),
			Turn:       envelope.Turn,
			Foreground: envelope.Foreground,
			Terminals:  envelope.Terminals,
		}
		applyRawStatus(&ev, envelope.Status)
		return ev, true
	}

	return Event{}, false
}

func applyEventData(ev *Event, data json.RawMessage) {
	trimmed := bytes.TrimSpace(data)
	if len(trimmed) == 0 || trimmed[0] != '{' {
		return
	}
	var d struct {
		State      string          `json:"state"`
		Status     json.RawMessage `json:"status"`
		Turn       *int            `json:"turn"`
		Foreground *Foreground     `json:"foreground"`
	}
	if err := json.Unmarshal(trimmed, &d); err != nil {
		return
	}
	if d.State != "" {
		ev.State = strings.TrimSpace(d.State)
	}
	if d.Turn != nil {
		ev.Turn = d.Turn
	}
	if d.Foreground != nil {
		ev.Foreground = d.Foreground
	}
	applyRawStatus(ev, d.Status)
}

func applyRawStatus(ev *Event, raw json.RawMessage) {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 {
		return
	}
	if bytes.Equal(trimmed, []byte("null")) {
		ev.StatusCleared = true
		return
	}
	var st TerminalStatus
	if err := json.Unmarshal(trimmed, &st); err == nil {
		ev.Status = &st
	}
}
