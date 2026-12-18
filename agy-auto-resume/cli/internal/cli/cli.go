// Package cli parses herdr-agy-resume commands and renders deterministic JSON
// or human-readable prose output.
package cli

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"strings"
	"time"

	"github.com/giovannizhu/herdr-works/agy-auto-resume/cli/internal/hc"
	"github.com/giovannizhu/herdr-works/agy-auto-resume/cli/internal/hook"
	"github.com/giovannizhu/herdr-works/agy-auto-resume/cli/internal/runtimeinfo"
	"github.com/giovannizhu/herdr-works/agy-auto-resume/cli/internal/service"
	"github.com/giovannizhu/herdr-works/agy-auto-resume/cli/internal/state"
)

const (
	// ProtocolVersion is the CLI/daemon/mod JSON protocol version.
	ProtocolVersion = 1

	defaultVersion = "dev"

	ExitOK    = 0
	ExitError = 1
	ExitUsage = 2
)

// ServiceController defines the Host Daemon OS service lifecycle operations
// invoked by install, uninstall, and daemon control commands.
type ServiceController interface {
	Install(ctx context.Context) (service.ActionResult, error)
	Start(ctx context.Context) (service.ActionResult, error)
	Restart(ctx context.Context) (service.ActionResult, error)
	Stop(ctx context.Context) (service.ActionResult, error)
	Uninstall(ctx context.Context) (service.ActionResult, error)
	Status(ctx context.Context) service.ActionResult
}

// ServiceOptions carries resolved configuration for constructing a ServiceController.
type ServiceOptions struct {
	StatePath   string
	BinaryPath  string
	ServiceMode string
}

// App executes herdr-agy-resume CLI commands with explicit, injectable
// dependencies so lifecycle behavior can be tested deterministically in parallel
// without mutating process environment or package globals.
type App struct {
	Version       string
	Stdin         io.Reader
	Stdout        io.Writer
	Stderr        io.Writer
	Getenv        func(string) string
	Now           func() time.Time
	NewHC         func(socket string) hc.Client
	NewService    func(opts ServiceOptions) ServiceController
	ResolveBinary func(explicit string, getenv func(string) string) string
	NotifyWake    func(statePath string)
	ProbeDaemon   func(statePath, cliVersion string, cliProtocol int) runtimeinfo.Status
}

// NewApp creates an App with the given version and I/O streams using default
// OS/runtime dependencies for any unset hooks.
func NewApp(version string, stdin io.Reader, stdout, stderr io.Writer) *App {
	return &App{
		Version: version,
		Stdin:   stdin,
		Stdout:  stdout,
		Stderr:  stderr,
	}
}

// Run executes the CLI with default process dependencies and explicit I/O streams.
func Run(ctx context.Context, args []string, stdin io.Reader, stdout, stderr io.Writer) int {
	return NewApp(defaultVersion, stdin, stdout, stderr).Run(ctx, args)
}

type hookStatus struct {
	Installed bool `json:"installed"`
}

type apiError struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

type errorEnvelope struct {
	OK              bool     `json:"ok"`
	Command         string   `json:"command,omitempty"`
	Version         string   `json:"version"`
	ProtocolVersion int      `json:"protocolVersion"`
	Error           apiError `json:"error"`
}

type versionResponse struct {
	OK              bool   `json:"ok"`
	Command         string `json:"command"`
	Version         string `json:"version"`
	ProtocolVersion int    `json:"protocolVersion"`
}

type hookManageResponse struct {
	OK              bool        `json:"ok"`
	Command         string      `json:"command"`
	Version         string      `json:"version"`
	ProtocolVersion int         `json:"protocolVersion"`
	Hook            hook.Result `json:"hook"`
}

type daemonControlResponse struct {
	OK              bool               `json:"ok"`
	Command         string             `json:"command"`
	Version         string             `json:"version"`
	ProtocolVersion int                `json:"protocolVersion"`
	Daemon          runtimeinfo.Status `json:"daemon"`
	Service         service.Info       `json:"service"`
}

type statusFields struct {
	OK              bool                `json:"ok"`
	Command         string              `json:"command"`
	Version         string              `json:"version"`
	ProtocolVersion int                 `json:"protocolVersion"`
	Enabled         bool                `json:"enabled"`
	Daemon          runtimeinfo.Status  `json:"daemon"`
	Config          state.HostConfig    `json:"config"`
	Queue           []state.ResumeEntry `json:"queue"`
	Notices         map[string]string   `json:"notices,omitempty"`
}

type statusResponse struct {
	statusFields
	Hook       hookStatus `json:"hook"`
	Cleared    *int       `json:"cleared,omitempty"`
	TerminalID string     `json:"terminalId,omitempty"`
	Cancelled  *bool      `json:"cancelled,omitempty"`
}

type installResponse struct {
	statusFields
	Hook    hook.Result  `json:"hook"`
	Service service.Info `json:"service"`
}

type daemonRestartResponse struct {
	statusFields
	Hook    hookStatus   `json:"hook"`
	Service service.Info `json:"service"`
}

type uninstallResponse struct {
	OK              bool               `json:"ok"`
	Command         string             `json:"command"`
	Version         string             `json:"version"`
	ProtocolVersion int                `json:"protocolVersion"`
	Purged          bool               `json:"purged"`
	Daemon          runtimeinfo.Status `json:"daemon"`
	Hook            hook.Result        `json:"hook"`
	Service         service.Info       `json:"service"`
}

func (a *App) version() string {
	if v := strings.TrimSpace(a.Version); v != "" {
		return v
	}
	return defaultVersion
}

func (a *App) stdin() io.Reader {
	if a.Stdin != nil {
		return a.Stdin
	}
	return strings.NewReader("")
}

func (a *App) stdout() io.Writer {
	if a.Stdout != nil {
		return a.Stdout
	}
	return io.Discard
}

func (a *App) stderr() io.Writer {
	if a.Stderr != nil {
		return a.Stderr
	}
	return io.Discard
}

func (a *App) getenv() func(string) string {
	if a.Getenv != nil {
		return a.Getenv
	}
	return os.Getenv
}

func (a *App) now() time.Time {
	if a.Now != nil {
		return a.Now().UTC()
	}
	return clockNow(a.getenv())
}

func (a *App) newHC(socket string) hc.Client {
	if a.NewHC != nil {
		return a.NewHC(socket)
	}
	return &hc.ExecClient{Socket: socket}
}

func (a *App) resolveBinary(explicit string) string {
	if a.ResolveBinary != nil {
		return a.ResolveBinary(explicit, a.getenv())
	}
	return service.ResolveBinaryPath(explicit, a.getenv())
}

func (a *App) resolvePaths(stateOverride, hooksOverride string) HostPaths {
	return ResolveHostPaths(stateOverride, hooksOverride, a.getenv())
}

func (a *App) newStore(statePath string) *state.Store {
	store := state.NewStore(statePath)
	store.Getenv = a.getenv()
	return store
}

func (a *App) newService(opts ServiceOptions) ServiceController {
	if a.NewService != nil {
		return a.NewService(opts)
	}
	return &service.Manager{
		Getenv:      a.getenv(),
		BinaryPath:  opts.BinaryPath,
		StatePath:   opts.StatePath,
		CLIVersion:  a.version(),
		CLIProtocol: ProtocolVersion,
		Mode:        opts.ServiceMode,
	}
}

func (a *App) notifyWake(statePath string) {
	if a.NotifyWake != nil {
		a.NotifyWake(statePath)
		return
	}
	runtimeinfo.NotifyWake(statePath)
}

func (a *App) probeDaemon(statePath string) runtimeinfo.Status {
	if a.ProbeDaemon != nil {
		return a.ProbeDaemon(statePath, a.version(), ProtocolVersion)
	}
	return runtimeinfo.Probe(statePath, a.version(), ProtocolVersion)
}

// Run parses args, executes the selected command, and returns a process exit code.
func (a *App) Run(ctx context.Context, args []string) int {
	if len(args) == 0 || args[0] == "-h" || args[0] == "--help" || args[0] == "help" {
		fmt.Fprint(a.stdout(), usageText())
		return ExitOK
	}

	switch args[0] {
	case "--version", "-V", "version":
		return a.runVersion(args[1:])
	case "hook":
		return a.runHook(ctx, args[1:])
	case "daemon":
		return a.runDaemon(ctx, args[1:])
	case "status":
		return a.runStatus(args[1:])
	case "enable":
		return a.runEnable(args[1:])
	case "disable":
		return a.runDisable(args[1:])
	case "cancel":
		return a.runCancel(args[1:])
	case "install":
		return a.runInstall(ctx, args[1:])
	case "uninstall":
		return a.runUninstall(ctx, args[1:])
	default:
		asJSON := hasJSONFlag(args[1:])
		return a.writeFail(asJSON, args[0], "usage", fmt.Sprintf("unknown command %q (herdr-agy-resume --help lists commands)", args[0]), ExitUsage)
	}
}

func writeDaemonProse(w io.Writer, res service.ActionResult) {
	daemonStr := "stopped"
	if res.Daemon.Running {
		daemonStr = fmt.Sprintf("running (pid %d, v%s)", res.Daemon.PID, res.Daemon.Version)
		if res.Daemon.RestartRequired {
			daemonStr += " [restart required]"
		}
	}
	fmt.Fprintf(w, "daemon: %s (service=%s)\n", daemonStr, res.Service.Backend)
}

func writeStatusProse(w io.Writer, r statusResponse) {
	toggle := "enabled"
	if !r.Enabled {
		toggle = "disabled"
	}
	daemonStr := "stopped"
	if r.Daemon.Running {
		daemonStr = fmt.Sprintf("running (pid %d, v%s)", r.Daemon.PID, r.Daemon.Version)
		if r.Daemon.RestartRequired {
			daemonStr += " [restart required]"
		}
	}
	fmt.Fprintf(w, "herdr-agy-resume %s (protocol %d)\n", r.Version, r.ProtocolVersion)
	fmt.Fprintf(w, "host toggle: %s\n", toggle)
	fmt.Fprintf(w, "daemon: %s\n", daemonStr)
	fmt.Fprintf(w, "hook installed: %v\n", r.Hook.Installed)
	fmt.Fprintf(w, "queued: %d\n", len(r.Queue))
	for _, e := range r.Queue {
		fmt.Fprintf(w, "  - %s (%s) resumeAt=%s turn=%d\n", e.TerminalID, e.Model, e.ResumeAt.Format(time.RFC3339), e.Turn)
	}
}

func (a *App) writeJSON(v any) int {
	enc := json.NewEncoder(a.stdout())
	enc.SetEscapeHTML(false)
	_ = enc.Encode(v)
	return ExitOK
}

func (a *App) writeFail(asJSON bool, command, code, msg string, exitCode int) int {
	if asJSON {
		enc := json.NewEncoder(a.stdout())
		enc.SetEscapeHTML(false)
		_ = enc.Encode(errorEnvelope{
			OK:              false,
			Command:         command,
			Version:         a.version(),
			ProtocolVersion: ProtocolVersion,
			Error:           apiError{Code: code, Message: msg},
		})
		return exitCode
	}
	fmt.Fprintf(a.stderr(), "herdr-agy-resume: %s\n", msg)
	return exitCode
}

func hasJSONFlag(args []string) bool {
	for _, a := range args {
		if a == "--json" || a == "-json" || strings.HasPrefix(a, "--json=") || strings.HasPrefix(a, "-json=") {
			return true
		}
	}
	return false
}

// reorderFlags moves flags before positional arguments so callers can write
// either `cancel t80 --json` or `cancel --json t80`.
func reorderFlags(args []string, valueFlags map[string]bool) []string {
	var flags, positional []string
	for i := 0; i < len(args); i++ {
		arg := args[i]
		if arg == "--" {
			positional = append(positional, args[i+1:]...)
			break
		}
		if strings.HasPrefix(arg, "-") && len(arg) > 1 {
			flags = append(flags, arg)
			name := strings.TrimLeft(arg, "-")
			if !strings.Contains(name, "=") && valueFlags[name] && i+1 < len(args) {
				i++
				flags = append(flags, args[i])
			}
			continue
		}
		positional = append(positional, arg)
	}
	return append(flags, positional...)
}

// clockNow returns current UTC time, honoring deterministic test clock overrides
// via HERDR_AGY_RESUME_CLOCK_FILE or HERDR_AGY_RESUME_NOW when set.
func clockNow(getenv func(string) string) time.Time {
	if path := strings.TrimSpace(getenv("HERDR_AGY_RESUME_CLOCK_FILE")); path != "" {
		if raw, err := os.ReadFile(path); err == nil {
			if t, ok := parseTimestamp(string(raw)); ok {
				return t
			}
		}
	}
	if raw := strings.TrimSpace(getenv("HERDR_AGY_RESUME_NOW")); raw != "" {
		if t, ok := parseTimestamp(raw); ok {
			return t
		}
	}
	return time.Now().UTC()
}

func parseTimestamp(raw string) (time.Time, bool) {
	s := strings.TrimSpace(raw)
	if s == "" {
		return time.Time{}, false
	}
	if t, err := time.Parse(time.RFC3339Nano, s); err == nil {
		return t.UTC(), true
	}
	if t, err := time.Parse(time.RFC3339, s); err == nil {
		return t.UTC(), true
	}
	return time.Time{}, false
}

func usageText() string {
	return `herdr-agy-resume - Host Daemon for Agy Auto Resume

Usage:
  herdr-agy-resume install [--json]
  herdr-agy-resume uninstall [--purge] [--json]
  herdr-agy-resume status [--json]
  herdr-agy-resume enable [--json]
  herdr-agy-resume disable [--json]
  herdr-agy-resume cancel <terminalId> [--json]
  herdr-agy-resume daemon run|start|stop|restart|status [--json]
  herdr-agy-resume hook stop|install|uninstall [--json]
  herdr-agy-resume version [--json]
  herdr-agy-resume --version
`
}
