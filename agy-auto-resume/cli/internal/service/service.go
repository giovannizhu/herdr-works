// Package service manages the Host Daemon's OS user service lifecycle across
// Linux (systemd --user), macOS (launchd LaunchAgent), Windows (HKCU Run
// registry startup + detached background process), and a PID-tracked
// detached-process fallback.
package service

import (
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"time"

	"github.com/giovannizhu/herdr-works/agy-auto-resume/cli/internal/fsutil"
	"github.com/giovannizhu/herdr-works/agy-auto-resume/cli/internal/runtimeinfo"
	"github.com/giovannizhu/herdr-works/agy-auto-resume/cli/internal/state"
)

const (
	// SystemdUnitName is the user systemd unit filename managed on Linux.
	SystemdUnitName = "herdr-agy-resume.service"

	// LaunchdLabel is the user LaunchAgent label managed on macOS.
	LaunchdLabel = "io.herdr-works.agy-auto-resume"

	// WindowsRunKey is the per-user Windows Registry Run key managed on Windows.
	WindowsRunKey = `HKCU\Software\Microsoft\Windows\CurrentVersion\Run`

	// WindowsRunValueName is the registry value name managed under WindowsRunKey.
	WindowsRunValueName = "HerdrAgyResume"

	ModeAuto     = "auto"
	ModeSystemd  = "systemd"
	ModeLaunchd  = "launchd"
	ModeWindows  = "windows"
	ModeDetached = "detached"

	defaultWaitTimeout = 4 * time.Second
	probePollInterval  = 25 * time.Millisecond
	probeCmdTimeout    = 2 * time.Second
)

// CommandRunner abstracts external service-manager execution for deterministic testing.
type CommandRunner interface {
	LookPath(file string) (string, error)
	Run(ctx context.Context, name string, args ...string) ([]byte, error)
}

type execRunner struct{}

func (execRunner) LookPath(file string) (string, error) {
	return exec.LookPath(file)
}

func (execRunner) Run(ctx context.Context, name string, args ...string) ([]byte, error) {
	cmd := exec.CommandContext(ctx, name, args...)
	configureServiceCmd(cmd)
	return cmd.CombinedOutput()
}

// Info describes the resolved service backend and unit installation state.
type Info struct {
	Backend   string `json:"backend"`
	Installed bool   `json:"installed"`
	UnitPath  string `json:"unitPath,omitempty"`
	Restarted bool   `json:"restarted,omitempty"`
}

// ActionResult combines live daemon status and service metadata.
type ActionResult struct {
	Daemon  runtimeinfo.Status `json:"daemon"`
	Service Info               `json:"service"`
}

// Manager coordinates Host Daemon installation, startup, restart, stop, and removal.
type Manager struct {
	OS          string
	UID         int
	HomeDir     string
	Getenv      func(string) string
	BinaryPath  string
	StatePath   string
	CLIVersion  string
	CLIProtocol int
	Mode        string
	Runner      CommandRunner
	WaitTimeout time.Duration

	proc         processControl
	pollInterval time.Duration
}

func (m *Manager) goos() string {
	if strings.TrimSpace(m.OS) != "" {
		return strings.ToLower(strings.TrimSpace(m.OS))
	}
	return runtime.GOOS
}

func (m *Manager) uid() int {
	if m.UID > 0 {
		return m.UID
	}
	return os.Getuid()
}

func (m *Manager) getenv(key string) string {
	if m.Getenv != nil {
		return m.Getenv(key)
	}
	return os.Getenv(key)
}

func (m *Manager) homeDir() string {
	if h := strings.TrimSpace(m.HomeDir); h != "" {
		return h
	}
	return fsutil.UserHomeDir(m.getenv)
}

func (m *Manager) runner() CommandRunner {
	if m.Runner != nil {
		return m.Runner
	}
	return execRunner{}
}

func (m *Manager) process() processControl {
	if m.proc != nil {
		return m.proc
	}
	return osProcessControl{}
}

func (m *Manager) waitTimeout() time.Duration {
	if m.WaitTimeout > 0 {
		return m.WaitTimeout
	}
	return defaultWaitTimeout
}

func (m *Manager) pollIntervalOrDefault() time.Duration {
	if m.pollInterval > 0 {
		return m.pollInterval
	}
	return probePollInterval
}

func (m *Manager) statePath() string {
	if p := strings.TrimSpace(m.StatePath); p != "" {
		return p
	}
	return state.ResolvePath("", m.getenv)
}

// LogPath returns the Host Daemon background log file path derived from statePath.
func LogPath(statePath string) string {
	if strings.TrimSpace(statePath) == "" {
		return ""
	}
	return statePath + ".daemon.log"
}

// ResolveBinaryPath resolves the herdr-agy-resume executable path from an
// explicit flag, the current executable, or ~/.local/bin/herdr-agy-resume(.exe).
func ResolveBinaryPath(explicit string, getenv func(string) string) string {
	return resolveBinaryPath(explicit, runtime.GOOS, "", getenv)
}

func resolveBinaryPath(explicit, goos, homeDir string, getenv func(string) string) string {
	if p := strings.TrimSpace(explicit); p != "" {
		if strings.EqualFold(goos, runtime.GOOS) && !filepath.IsAbs(p) {
			if abs, err := filepath.Abs(p); err == nil {
				return filepath.Clean(abs)
			}
		}
		return filepath.Clean(p)
	}
	if exe, err := os.Executable(); err == nil && strings.TrimSpace(exe) != "" {
		return filepath.Clean(exe)
	}
	home := strings.TrimSpace(homeDir)
	if home == "" {
		home = fsutil.UserHomeDir(getenv)
	}
	binName := "herdr-agy-resume"
	if strings.EqualFold(goos, "windows") {
		binName = "herdr-agy-resume.exe"
	}
	return filepath.Join(home, ".local", "bin", binName)
}

func (m *Manager) binaryPath() string {
	return resolveBinaryPath(m.BinaryPath, m.goos(), m.homeDir(), m.getenv)
}

func (m *Manager) resolveBackend(ctx context.Context) serviceBackend {
	if flag := strings.ToLower(strings.TrimSpace(m.getenv("HERDR_AGY_RESUME_NO_SERVICE_MANAGER"))); flag == "1" || flag == "true" || flag == "yes" {
		return detachedBackend{}
	}
	mode := strings.ToLower(strings.TrimSpace(m.Mode))
	if mode == "" {
		mode = strings.ToLower(strings.TrimSpace(m.getenv("HERDR_AGY_RESUME_SERVICE_MODE")))
	}
	if b, ok := backendByMode(mode); ok {
		return b
	}
	if native := nativeBackendForOS(m.goos()); native != nil && native.Available(ctx, m) {
		return native
	}
	return detachedBackend{}
}

// ResolveBackend returns the active service backend: systemd, launchd, windows, or detached.
func (m *Manager) ResolveBackend(ctx context.Context) string {
	return m.resolveBackend(ctx).Name()
}

// UnitPath returns the OS service definition path or Windows Registry entry for
// backend, or empty for detached.
func (m *Manager) UnitPath(backend string) string {
	if b, ok := backendByMode(backend); ok {
		return b.UnitPath(m)
	}
	return ""
}

func (m *Manager) serviceInfo(ctx context.Context, b serviceBackend, restarted bool) Info {
	return Info{
		Backend:   b.Name(),
		Installed: b.IsInstalled(ctx, m),
		UnitPath:  b.UnitPath(m),
		Restarted: restarted,
	}
}

// Status reports live Host Daemon status alongside resolved service metadata.
func (m *Manager) Status(ctx context.Context) ActionResult {
	b := m.resolveBackend(ctx)
	return ActionResult{
		Daemon:  m.probe(),
		Service: m.serviceInfo(ctx, b, false),
	}
}

// Install ensures the OS user service (when available) is written and enabled,
// starts the Host Daemon if stopped, or restarts it when already running (such
// as during an in-place upgrade). Existing state.json is never modified.
func (m *Manager) Install(ctx context.Context) (ActionResult, error) {
	if m.probe().Running {
		res, err := m.Restart(ctx)
		if err != nil {
			return ActionResult{}, err
		}
		res.Service.Restarted = true
		return res, nil
	}
	return m.Start(ctx)
}

// Start installs the unit/plist/Run key if applicable and starts the Host Daemon.
func (m *Manager) Start(ctx context.Context) (ActionResult, error) {
	b := m.resolveBackend(ctx)
	daemonSt, err := b.Start(ctx, m)
	if err != nil {
		return ActionResult{}, err
	}
	return ActionResult{
		Daemon:  daemonSt,
		Service: m.serviceInfo(ctx, b, false),
	}, nil
}

// Restart updates the unit/plist/Run key (when applicable) and restarts the Host Daemon.
func (m *Manager) Restart(ctx context.Context) (ActionResult, error) {
	b := m.resolveBackend(ctx)
	prev := m.probe()
	daemonSt, err := b.Restart(ctx, m, prev)
	if err != nil {
		return ActionResult{}, err
	}
	return ActionResult{
		Daemon:  daemonSt,
		Service: m.serviceInfo(ctx, b, true),
	}, nil
}

// Stop stops the running Host Daemon cleanly via the active service manager,
// control transport, or OS termination signal.
func (m *Manager) Stop(ctx context.Context) (ActionResult, error) {
	b := m.resolveBackend(ctx)
	if err := b.Stop(ctx, m); err != nil {
		return ActionResult{}, err
	}
	return ActionResult{
		Daemon:  m.probe(),
		Service: m.serviceInfo(ctx, b, false),
	}, nil
}

// Uninstall stops the Host Daemon and removes only our service unit/plist/Run entry.
// Persisted state.json is untouched.
func (m *Manager) Uninstall(ctx context.Context) (ActionResult, error) {
	b := m.resolveBackend(ctx)
	if err := b.Uninstall(ctx, m); err != nil {
		return ActionResult{}, err
	}
	if native := nativeBackendForOS(m.goos()); native != nil && native.Name() != b.Name() && native.IsInstalled(ctx, m) {
		if err := native.Uninstall(ctx, m); err != nil {
			return ActionResult{}, err
		}
	}
	if err := m.stopDetached(); err != nil {
		return ActionResult{}, err
	}
	return ActionResult{
		Daemon:  m.probe(),
		Service: m.serviceInfo(ctx, b, false),
	}, nil
}

// ServicePathEnv builds the OS-appropriate PATH value for background Host Daemon processes.
func (m *Manager) ServicePathEnv() string {
	isWin := m.goos() == "windows"
	sep := ":"
	if isWin {
		sep = ";"
	}
	candidates := []string{
		filepath.Dir(m.binaryPath()),
		filepath.Join(m.homeDir(), ".local", "bin"),
	}
	if !isWin {
		candidates = append(candidates,
			"/opt/homebrew/bin",
			"/usr/local/bin",
			"/usr/bin",
			"/bin",
		)
	}
	if cur := strings.TrimSpace(m.getenv("PATH")); cur != "" {
		candidates = append(candidates, strings.Split(cur, sep)...)
	}
	seen := make(map[string]bool, len(candidates))
	var out []string
	for _, entry := range candidates {
		entry = strings.TrimSpace(entry)
		if entry == "" {
			continue
		}
		key := entry
		if isWin {
			key = strings.ToLower(entry)
		}
		if seen[key] {
			continue
		}
		seen[key] = true
		out = append(out, entry)
	}
	return strings.Join(out, sep)
}

func (m *Manager) needsExplicitStateFlag() bool {
	return filepath.Clean(m.statePath()) != filepath.Clean(state.ResolvePath("", m.getenv))
}

func fileExists(path string) bool {
	if path == "" {
		return false
	}
	_, err := os.Stat(path)
	return err == nil
}

func removeIfExists(path string) error {
	if path == "" {
		return nil
	}
	if err := os.Remove(path); err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	return nil
}

func mergeEnv(base []string, overrides map[string]string, caseInsensitive bool) []string {
	out := make([]string, 0, len(base)+len(overrides))
	seen := make(map[string]bool, len(overrides))
	lookup := make(map[string]struct {
		key string
		val string
	}, len(overrides))
	for k, v := range overrides {
		nk := k
		if caseInsensitive {
			nk = strings.ToUpper(k)
		}
		lookup[nk] = struct {
			key string
			val string
		}{key: k, val: v}
	}
	for _, kv := range base {
		k, _, ok := strings.Cut(kv, "=")
		if ok {
			nk := k
			if caseInsensitive {
				nk = strings.ToUpper(k)
			}
			if ov, replace := lookup[nk]; replace {
				out = append(out, ov.key+"="+ov.val)
				seen[nk] = true
				continue
			}
		}
		out = append(out, kv)
	}
	for nk, ov := range lookup {
		if !seen[nk] {
			out = append(out, ov.key+"="+ov.val)
		}
	}
	return out
}
