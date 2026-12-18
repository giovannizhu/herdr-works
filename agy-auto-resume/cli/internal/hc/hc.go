// Package hc wraps herdr-core's `hc` CLI for inspecting live terminals,
// streaming terminal events, and dispatching resume prompts.
package hc

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"

	"github.com/giovannizhu/herdr-works/agy-auto-resume/cli/internal/fsutil"
)

// Foreground describes the foreground process reported by `hc get --json`.
type Foreground struct {
	Name string   `json:"name"`
	Argv []string `json:"argv,omitempty"`
	CWD  string   `json:"cwd,omitempty"`
	PID  int      `json:"pid,omitempty"`
}

// TerminalStatus describes the agent status reported by `hc get --json`
// (object) or `hc ls --json` (string).
type TerminalStatus struct {
	App   string `json:"app,omitempty"`
	State string `json:"state,omitempty"`
}

// UnmarshalJSON accepts either a JSON string (from `hc ls --json`) or a JSON
// object (from `hc get --json` / `hc events --json`).
func (s *TerminalStatus) UnmarshalJSON(data []byte) error {
	trimmed := bytes.TrimSpace(data)
	if len(trimmed) == 0 || bytes.Equal(trimmed, []byte("null")) {
		return nil
	}
	if trimmed[0] == '"' {
		var stateStr string
		if err := json.Unmarshal(trimmed, &stateStr); err != nil {
			return err
		}
		s.State = stateStr
		return nil
	}
	type alias TerminalStatus
	var obj alias
	if err := json.Unmarshal(trimmed, &obj); err != nil {
		return err
	}
	*s = TerminalStatus(obj)
	return nil
}

// IsWorking reports whether the terminal status state is "working" (case- and whitespace-normalized).
func (s *TerminalStatus) IsWorking() bool {
	return s != nil && strings.EqualFold(strings.TrimSpace(s.State), "working")
}

// IsBlocked reports whether the terminal status state is "blocked" (case- and whitespace-normalized).
func (s *TerminalStatus) IsBlocked() bool {
	return s != nil && strings.EqualFold(strings.TrimSpace(s.State), "blocked")
}

// IsAntigravity reports whether the terminal status app is "antigravity" (case- and whitespace-normalized).
func (s *TerminalStatus) IsAntigravity() bool {
	return s != nil && strings.EqualFold(strings.TrimSpace(s.App), "antigravity")
}

// Terminal models the relevant fields returned by `hc get`, `hc ls`, and `hc events`.
type Terminal struct {
	Address    string            `json:"address"`
	Agent      string            `json:"agent,omitempty"`
	State      string            `json:"state"`
	Turn       int               `json:"turn"`
	Title      string            `json:"title,omitempty"`
	CWD        string            `json:"cwd,omitempty"`
	Where      string            `json:"where,omitempty"`
	Labels     map[string]string `json:"labels,omitempty"`
	Foreground *Foreground       `json:"foreground,omitempty"`
	Status     *TerminalStatus   `json:"status,omitempty"`
}

// IsLiveState reports whether a terminal state string is "live" (case- and whitespace-normalized).
func IsLiveState(state string) bool {
	return strings.EqualFold(strings.TrimSpace(state), "live")
}

// IsLive reports whether the terminal state is "live" (case- and whitespace-normalized).
func (t *Terminal) IsLive() bool {
	return t != nil && IsLiveState(t.State)
}

// IsWorking reports whether the terminal's status state is "working".
func (t *Terminal) IsWorking() bool {
	return t != nil && t.Status.IsWorking()
}

// IsBlocked reports whether the terminal's status state is "blocked".
func (t *Terminal) IsBlocked() bool {
	return t != nil && t.Status.IsBlocked()
}

// IsAntigravity reports whether the terminal identifies as Antigravity via its
// agent field, status app, or live `agy` foreground process.
func (t *Terminal) IsAntigravity() bool {
	if t == nil {
		return false
	}
	return strings.EqualFold(strings.TrimSpace(t.Agent), "antigravity") ||
		t.Status.IsAntigravity() ||
		IsAgyForeground(t.Foreground)
}

// WhereLabel returns the human-friendly `labels.where` or `where` value if present.
func (t *Terminal) WhereLabel() string {
	if t == nil {
		return ""
	}
	if t.Labels != nil {
		if w := strings.TrimSpace(t.Labels["where"]); w != "" {
			return w
		}
	}
	return strings.TrimSpace(t.Where)
}

// ModelLabel returns the optional `labels.model` value if present.
func (t *Terminal) ModelLabel() string {
	if t == nil || t.Labels == nil {
		return ""
	}
	return strings.TrimSpace(t.Labels["model"])
}

// EffectiveCWD returns the foreground process working directory if present,
// otherwise the terminal's working directory, falling back to fallback.
func (t *Terminal) EffectiveCWD(fallback string) string {
	if t != nil {
		if t.Foreground != nil {
			if cwd := strings.TrimSpace(t.Foreground.CWD); cwd != "" {
				return cwd
			}
		}
		if cwd := strings.TrimSpace(t.CWD); cwd != "" {
			return cwd
		}
	}
	return strings.TrimSpace(fallback)
}

// IsLocalAddress reports whether addr refers to a terminal on the local host
// (remote terminals are prefixed with `<machine>/`).
func IsLocalAddress(addr string) bool {
	addr = strings.TrimSpace(addr)
	return addr != "" && !strings.Contains(addr, "/")
}

// TerminalGetter inspects live Herdr terminal metadata via `hc get --json`.
type TerminalGetter interface {
	Get(ctx context.Context, addr string) (*Terminal, error)
}

// Client is the interface used by the Host Daemon and CLI app to inspect live
// terminals, list sessions, stream terminal events, and deliver resume prompts.
type Client interface {
	TerminalGetter
	Send(ctx context.Context, addr string, prompt string) error
	List(ctx context.Context) ([]Terminal, error)
	SubscribeEvents(ctx context.Context, onEvent func(Event)) error
}

var _ Client = (*ExecClient)(nil)

// IsAgyForeground reports whether the terminal's foreground process is Antigravity (`agy`).
func IsAgyForeground(fg *Foreground) bool {
	if fg == nil {
		return false
	}
	if name := strings.TrimSpace(fg.Name); name != "" {
		return isAgyProcessName(name)
	}
	if len(fg.Argv) > 0 && strings.TrimSpace(fg.Argv[0]) != "" {
		return isAgyProcessName(fg.Argv[0])
	}
	return false
}

func isAgyProcessName(raw string) bool {
	name := strings.TrimSpace(raw)
	if name == "" {
		return false
	}
	if idx := strings.LastIndexAny(name, `/\`); idx >= 0 {
		name = name[idx+1:]
	}
	name = strings.ToLower(name)
	for _, ext := range []string{".exe", ".cmd", ".bat"} {
		if strings.HasSuffix(name, ext) {
			name = strings.TrimSuffix(name, ext)
			break
		}
	}
	return name == "agy"
}

// ExecClient invokes the real `hc` executable as a subprocess.
type ExecClient struct {
	Bin    string
	Socket string
}

// ResolveBin locates the `hc` binary using env overrides, PATH, or ~/.local/bin/hc(.exe).
func ResolveBin(getenv func(string) string) string {
	if getenv == nil {
		getenv = os.Getenv
	}
	for _, key := range []string{"HERDR_HC_BIN", "HC_BIN"} {
		if p := strings.TrimSpace(getenv(key)); p != "" {
			return p
		}
	}
	if p, err := exec.LookPath("hc"); err == nil && p != "" {
		return p
	}
	if home := fsutil.UserHomeDir(getenv); home != "" {
		candidates := []string{filepath.Join(home, ".local", "bin", "hc")}
		if runtime.GOOS == "windows" {
			candidates = []string{
				filepath.Join(home, ".local", "bin", "hc.exe"),
				filepath.Join(home, ".local", "bin", "hc"),
			}
		}
		for _, candidate := range candidates {
			if info, err := os.Stat(candidate); err == nil && !info.IsDir() {
				return candidate
			}
		}
	}
	return "hc"
}

func (c *ExecClient) bin() string {
	if strings.TrimSpace(c.Bin) != "" {
		return c.Bin
	}
	return ResolveBin(os.Getenv)
}

func (c *ExecClient) command(ctx context.Context, args ...string) *exec.Cmd {
	cmd := exec.CommandContext(ctx, c.bin(), args...)
	configureSubprocessCmd(cmd)
	if strings.TrimSpace(c.Socket) != "" {
		cmd.Env = append(os.Environ(), "HC_TERMINAL_SOCKET="+c.Socket)
	}
	return cmd
}

// Get fetches live terminal metadata using `hc get <addr> --json`.
func (c *ExecClient) Get(ctx context.Context, addr string) (*Terminal, error) {
	addr = strings.TrimSpace(addr)
	if addr == "" {
		return nil, errors.New("hc get: empty terminal address")
	}
	var stdout, stderr bytes.Buffer
	cmd := c.command(ctx, "get", addr, "--json")
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr
	if err := cmd.Run(); err != nil {
		msg := strings.TrimSpace(stderr.String())
		if msg != "" {
			return nil, fmt.Errorf("hc get %s: %w: %s", addr, err, msg)
		}
		return nil, fmt.Errorf("hc get %s: %w", addr, err)
	}
	var term Terminal
	if err := json.Unmarshal(stdout.Bytes(), &term); err != nil {
		return nil, fmt.Errorf("hc get %s: parse json: %w", addr, err)
	}
	return &term, nil
}

// List fetches live terminals using `hc ls --json`.
func (c *ExecClient) List(ctx context.Context) ([]Terminal, error) {
	var stdout, stderr bytes.Buffer
	cmd := c.command(ctx, "ls", "--json")
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr
	if err := cmd.Run(); err != nil {
		msg := strings.TrimSpace(stderr.String())
		if msg != "" {
			return nil, fmt.Errorf("hc ls: %w: %s", err, msg)
		}
		return nil, fmt.Errorf("hc ls: %w", err)
	}
	raw := bytes.TrimSpace(stdout.Bytes())
	if len(raw) == 0 {
		return nil, nil
	}
	if raw[0] == '[' {
		var list []Terminal
		if err := json.Unmarshal(raw, &list); err != nil {
			return nil, fmt.Errorf("hc ls: parse array json: %w", err)
		}
		return list, nil
	}
	var resp struct {
		Terminals []Terminal `json:"terminals"`
	}
	if err := json.Unmarshal(raw, &resp); err != nil {
		return nil, fmt.Errorf("hc ls: parse json: %w", err)
	}
	return resp.Terminals, nil
}

// Send dispatches prompt to addr using `hc send <addr> <prompt>`.
// It deliberately never passes `--if` or `--force` so herdr-core's native
// draft-wait and blocked-program safeguards remain active.
func (c *ExecClient) Send(ctx context.Context, addr string, prompt string) error {
	addr = strings.TrimSpace(addr)
	if addr == "" {
		return errors.New("hc send: empty terminal address")
	}
	var stderr bytes.Buffer
	cmd := c.command(ctx, "send", addr, prompt)
	cmd.Stderr = &stderr
	if err := cmd.Run(); err != nil {
		msg := strings.TrimSpace(stderr.String())
		if msg != "" {
			return fmt.Errorf("hc send %s: %w: %s", addr, err, msg)
		}
		return fmt.Errorf("hc send %s: %w", addr, err)
	}
	return nil
}
