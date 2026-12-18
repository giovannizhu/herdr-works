package hc_test

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/giovannizhu/herdr-works/agy-auto-resume/cli/internal/hc"
)

func TestTerminalMetadataHelpers(t *testing.T) {
	term := &hc.Terminal{
		CWD:        "/Users/alice/term-cwd",
		Foreground: &hc.Foreground{Name: "agy", CWD: "/Users/alice/fg-cwd"},
		Labels:     map[string]string{"where": "my-app / 1", "model": "gemini-4-neon-high"},
	}
	if got := term.EffectiveCWD("/Users/alice/fallback"); got != "/Users/alice/fg-cwd" {
		t.Fatalf("EffectiveCWD(fg) = %q, want fg-cwd", got)
	}
	term.Foreground.CWD = ""
	if got := term.EffectiveCWD("/Users/alice/fallback"); got != "/Users/alice/term-cwd" {
		t.Fatalf("EffectiveCWD(term) = %q, want term-cwd", got)
	}
	term.CWD = ""
	if got := term.EffectiveCWD("/Users/alice/fallback"); got != "/Users/alice/fallback" {
		t.Fatalf("EffectiveCWD(fallback) = %q, want fallback", got)
	}
	if got := term.ModelLabel(); got != "gemini-4-neon-high" {
		t.Fatalf("ModelLabel() = %q, want gemini-4-neon-high", got)
	}
	var nilTerm *hc.Terminal
	if nilTerm.ModelLabel() != "" || nilTerm.EffectiveCWD("/fallback") != "/fallback" {
		t.Fatalf("nil Terminal helpers failed")
	}
}

func TestExecClientGetAndSendArgs(t *testing.T) {
	dir := t.TempDir()
	logPath := filepath.Join(dir, "hc.log")
	fakeHC := filepath.Join(dir, "hc")

	script := `#!/bin/sh
printf '%s\n' "$*" >> "` + logPath + `"
if [ "$1" = "get" ]; then
  printf '{"address":"t80","cwd":"/Users/alice/my-app","foreground":{"argv":["agy"],"cwd":"/Users/alice/my-app","name":"agy","pid":9001},"labels":{"where":"my-app / Antigravity"},"state":"live","status":{"app":"antigravity","state":"done"},"title":"my-app","turn":7}\n'
  exit 0
fi
if [ "$1" = "send" ]; then
  exit 0
fi
exit 1
`
	if err := os.WriteFile(fakeHC, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}

	client := &hc.ExecClient{Bin: fakeHC}
	term, err := client.Get(context.Background(), "t80")
	if err != nil {
		t.Fatalf("Get: %v", err)
	}
	if term.Address != "t80" || term.Turn != 7 || term.State != "live" || term.Foreground == nil || term.Foreground.Name != "agy" || term.Status == nil || term.Status.State != "done" {
		t.Fatalf("unexpected term: %+v", term)
	}

	if err := client.Send(context.Background(), "t80", "continue"); err != nil {
		t.Fatalf("Send: %v", err)
	}

	raw, err := os.ReadFile(logPath)
	if err != nil {
		t.Fatal(err)
	}
	lines := strings.Split(strings.TrimSpace(string(raw)), "\n")
	if len(lines) != 2 {
		t.Fatalf("expected 2 hc calls, got %d: %q", len(lines), string(raw))
	}
	if lines[0] != "get t80 --json" {
		t.Fatalf("get call = %q, want %q", lines[0], "get t80 --json")
	}
	if lines[1] != "send t80 continue" {
		t.Fatalf("send call = %q, want %q (must NOT pass --if or --force)", lines[1], "send t80 continue")
	}
}

func TestExecClientListParsesStringStatusAndLocalAddresses(t *testing.T) {
	dir := t.TempDir()
	fakeHC := filepath.Join(dir, "hc")
	script := `#!/bin/sh
if [ "$1" = "ls" ]; then
  printf '{"hidden_finished":2,"machines":[{"name":"vps1","state":"connected"}],"terminals":[{"address":"t80","agent":"antigravity","cwd":"/Users/alice/app","state":"live","status":"idle","turn":4,"where":"app / 1"},{"address":"vps1/t7","agent":"antigravity","cwd":"/srv/app","state":"live","status":"done","turn":9,"where":"vps1 / app"}]}\n'
  exit 0
fi
exit 1
`
	if err := os.WriteFile(fakeHC, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}

	client := &hc.ExecClient{Bin: fakeHC}
	terms, err := client.List(context.Background())
	if err != nil {
		t.Fatalf("List: %v", err)
	}
	if len(terms) != 2 {
		t.Fatalf("len(terms) = %d, want 2", len(terms))
	}
	if terms[0].Address != "t80" || terms[0].Agent != "antigravity" || terms[0].Status == nil || terms[0].Status.State != "idle" || terms[0].WhereLabel() != "app / 1" {
		t.Fatalf("unexpected local terminal: %+v", terms[0])
	}
	if !hc.IsLocalAddress("t80") || hc.IsLocalAddress("vps1/t7") || hc.IsLocalAddress("") {
		t.Fatalf("IsLocalAddress failed")
	}
}

func TestParseEventLineAndSubscribeEvents(t *testing.T) {
	dir := t.TempDir()
	fakeHC := filepath.Join(dir, "hc")
	script := `#!/bin/sh
if [ "$1" = "events" ]; then
  printf '{"channel":null,"seq":10,"terminals":[{"address":"t80","state":"live","turn":5,"foreground":{"name":"agy","pid":123},"status":{"app":"antigravity","state":"done"}}]}\n'
  printf '{"jsonrpc":"2.0","method":"event","params":{"seq":11,"terminal":"t80","type":"status","data":{"status":{"app":"antigravity","state":"working"}}}}\n'
  printf '{"jsonrpc":"2.0","method":"event","params":{"seq":12,"terminal":"t80","type":"turn","data":{"turn":6}}}\n'
  printf '{"jsonrpc":"2.0","method":"event","params":{"seq":13,"terminal":"t80","type":"finished","data":{}}}\n'
  printf '{"jsonrpc":"2.0","method":"heartbeat","params":{"seq":13}}\n'
  exit 0
fi
exit 1
`
	if err := os.WriteFile(fakeHC, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}

	client := &hc.ExecClient{Bin: fakeHC}
	var got []hc.Event
	err := client.SubscribeEvents(context.Background(), func(ev hc.Event) {
		got = append(got, ev)
	})
	if err != nil {
		t.Fatalf("SubscribeEvents: %v", err)
	}
	if len(got) != 5 {
		t.Fatalf("got %d events, want 5: %+v", len(got), got)
	}
	if got[0].Kind != "snapshot" || len(got[0].Terminals) != 1 || got[0].Terminals[0].Address != "t80" {
		t.Fatalf("event[0] = %+v, want snapshot with t80", got[0])
	}
	if got[1].Kind != "status" || got[1].TerminalID != "t80" || got[1].Status == nil || got[1].Status.State != "working" {
		t.Fatalf("event[1] = %+v, want status working", got[1])
	}
	if got[2].Kind != "turn" || got[2].TerminalID != "t80" || got[2].Turn == nil || *got[2].Turn != 6 {
		t.Fatalf("event[2] = %+v, want turn 6", got[2])
	}
	if got[3].Kind != "finished" || got[3].TerminalID != "t80" {
		t.Fatalf("event[3] = %+v, want finished", got[3])
	}
	if got[4].Kind != "heartbeat" {
		t.Fatalf("event[4] = %+v, want heartbeat", got[4])
	}

	// Verify status null (agent exited) and flat foreground change parsing.
	evNull, ok := hc.ParseEventLine([]byte(`{"jsonrpc":"2.0","method":"event","params":{"seq":14,"terminal":"t80","type":"status","data":{"status":null}}}`))
	if !ok || evNull.Kind != "status" || !evNull.StatusCleared {
		t.Fatalf("status null event = (%+v, %v), want StatusCleared=true", evNull, ok)
	}
	evFg, ok := hc.ParseEventLine([]byte(`{"type":"foreground","terminal":"t80","foreground":{"name":"zsh","pid":999}}`))
	if !ok || evFg.Kind != "foreground" || evFg.Foreground == nil || evFg.Foreground.Name != "zsh" {
		t.Fatalf("foreground event = (%+v, %v), want zsh foreground", evFg, ok)
	}
}

func TestIsAgyForegroundCrossPlatformNames(t *testing.T) {
	tests := []struct {
		name string
		fg   *hc.Foreground
		want bool
	}{
		{name: "posix bare", fg: &hc.Foreground{Name: "agy"}, want: true},
		{name: "posix path", fg: &hc.Foreground{Name: "/usr/local/bin/agy"}, want: true},
		{name: "windows exe", fg: &hc.Foreground{Name: "agy.exe"}, want: true},
		{name: "windows uppercase exe", fg: &hc.Foreground{Name: "AGY.EXE"}, want: true},
		{name: "windows full path exe", fg: &hc.Foreground{Name: `C:\Users\alice\bin\agy.exe`}, want: true},
		{name: "windows cmd", fg: &hc.Foreground{Name: "agy.cmd"}, want: true},
		{name: "windows bat via argv", fg: &hc.Foreground{Argv: []string{`C:\Tools\agy.bat`}}, want: true},
		{name: "windows powershell", fg: &hc.Foreground{Name: `C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe`}, want: false},
		{name: "windows cmd.exe", fg: &hc.Foreground{Name: "cmd.exe"}, want: false},
		{name: "prefixed non-agy", fg: &hc.Foreground{Name: "my-agy.exe"}, want: false},
		{name: "double extension", fg: &hc.Foreground{Name: "agy.exe.bak"}, want: false},
		{name: "nil foreground", fg: nil, want: false},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			if got := hc.IsAgyForeground(tc.fg); got != tc.want {
				t.Fatalf("IsAgyForeground(%+v) = %v, want %v", tc.fg, got, tc.want)
			}
		})
	}
}

func TestTerminalPredicatesAndInterfaces(t *testing.T) {
	var _ hc.Client = (*hc.ExecClient)(nil)
	var _ hc.TerminalGetter = (*hc.ExecClient)(nil)

	var nilTerm *hc.Terminal
	if nilTerm.IsLive() || nilTerm.IsWorking() || nilTerm.IsBlocked() || nilTerm.IsAntigravity() {
		t.Fatalf("nil Terminal predicates must all return false")
	}
	var nilStatus *hc.TerminalStatus
	if nilStatus.IsWorking() || nilStatus.IsBlocked() || nilStatus.IsAntigravity() {
		t.Fatalf("nil TerminalStatus predicates must all return false")
	}

	liveCases := []struct {
		state string
		want  bool
	}{
		{"live", true},
		{"  LIVE  ", true},
		{"Live\t", true},
		{"finished", false},
		{"", false},
	}
	for _, tc := range liveCases {
		if got := hc.IsLiveState(tc.state); got != tc.want {
			t.Fatalf("IsLiveState(%q) = %v, want %v", tc.state, got, tc.want)
		}
		term := &hc.Terminal{State: tc.state}
		if got := term.IsLive(); got != tc.want {
			t.Fatalf("Terminal{State:%q}.IsLive() = %v, want %v", tc.state, got, tc.want)
		}
		ev := hc.Event{State: tc.state}
		if got := ev.IsLive(); got != tc.want {
			t.Fatalf("Event{State:%q}.IsLive() = %v, want %v", tc.state, got, tc.want)
		}
	}

	statusCases := []struct {
		name        string
		status      *hc.TerminalStatus
		wantWorking bool
		wantBlocked bool
		wantAgyApp  bool
	}{
		{name: "nil status", status: nil},
		{name: "working mixed case", status: &hc.TerminalStatus{App: " Antigravity ", State: " WORKING "}, wantWorking: true, wantAgyApp: true},
		{name: "blocked mixed case", status: &hc.TerminalStatus{App: "antigravity", State: "\tBlocked\n"}, wantBlocked: true, wantAgyApp: true},
		{name: "idle other app", status: &hc.TerminalStatus{App: "claude", State: "idle"}},
		{name: "done empty app", status: &hc.TerminalStatus{State: "done"}},
	}
	for _, tc := range statusCases {
		t.Run(tc.name, func(t *testing.T) {
			term := &hc.Terminal{Status: tc.status}
			if got := term.IsWorking(); got != tc.wantWorking {
				t.Fatalf("IsWorking() = %v, want %v", got, tc.wantWorking)
			}
			if got := term.IsBlocked(); got != tc.wantBlocked {
				t.Fatalf("IsBlocked() = %v, want %v", got, tc.wantBlocked)
			}
			if got := tc.status.IsWorking(); got != tc.wantWorking {
				t.Fatalf("Status.IsWorking() = %v, want %v", got, tc.wantWorking)
			}
			if got := tc.status.IsBlocked(); got != tc.wantBlocked {
				t.Fatalf("Status.IsBlocked() = %v, want %v", got, tc.wantBlocked)
			}
			if got := tc.status.IsAntigravity(); got != tc.wantAgyApp {
				t.Fatalf("Status.IsAntigravity() = %v, want %v", got, tc.wantAgyApp)
			}
		})
	}

	agyCases := []struct {
		name string
		term *hc.Terminal
		want bool
	}{
		{name: "agent antigravity", term: &hc.Terminal{Agent: "  AntiGravity "}, want: true},
		{name: "status app antigravity", term: &hc.Terminal{Status: &hc.TerminalStatus{App: "ANTIGRAVITY"}}, want: true},
		{name: "foreground agy", term: &hc.Terminal{Agent: "other", Foreground: &hc.Foreground{Name: "agy.exe"}}, want: true},
		{name: "other agent and shell fg", term: &hc.Terminal{Agent: "claude", Foreground: &hc.Foreground{Name: "zsh"}, Status: &hc.TerminalStatus{App: "claude"}}, want: false},
		{name: "empty terminal", term: &hc.Terminal{}, want: false},
	}
	for _, tc := range agyCases {
		t.Run(tc.name, func(t *testing.T) {
			if got := tc.term.IsAntigravity(); got != tc.want {
				t.Fatalf("IsAntigravity() = %v, want %v", got, tc.want)
			}
		})
	}
}
