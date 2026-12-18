package service

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"github.com/giovannizhu/herdr-works/agy-auto-resume/cli/internal/fsutil"
)

type systemdBackend struct{}

func (systemdBackend) Name() string { return ModeSystemd }

func (systemdBackend) Available(ctx context.Context, m *Manager) bool {
	r := m.runner()
	if _, err := r.LookPath("systemctl"); err != nil {
		return false
	}
	probeCtx, cancel := context.WithTimeout(ctx, probeCmdTimeout)
	defer cancel()
	_, err := r.Run(probeCtx, "systemctl", "--user", "show-environment")
	return err == nil
}

func (systemdBackend) UnitPath(m *Manager) string {
	configHome := strings.TrimSpace(m.getenv("XDG_CONFIG_HOME"))
	if configHome == "" {
		configHome = filepath.Join(m.homeDir(), ".config")
	}
	return filepath.Join(configHome, "systemd", "user", SystemdUnitName)
}

func (b systemdBackend) IsInstalled(_ context.Context, m *Manager) bool {
	return fileExists(b.UnitPath(m))
}

func (b systemdBackend) Start(ctx context.Context, m *Manager) (daemonStatus, error) {
	if err := b.writeUnit(m); err != nil {
		return daemonStatus{}, err
	}
	r := m.runner()
	if out, err := r.Run(ctx, "systemctl", "--user", "daemon-reload"); err != nil {
		return daemonStatus{}, fmt.Errorf("systemctl --user daemon-reload: %v (%s)", err, strings.TrimSpace(string(out)))
	}
	if out, err := r.Run(ctx, "systemctl", "--user", "enable", "--now", SystemdUnitName); err != nil {
		return daemonStatus{}, fmt.Errorf("systemctl --user enable --now %s: %v (%s)", SystemdUnitName, err, strings.TrimSpace(string(out)))
	}
	return m.waitForProbeRunning(0), nil
}

func (b systemdBackend) Restart(ctx context.Context, m *Manager, prev daemonStatus) (daemonStatus, error) {
	m.migrateFromDetached(prev)
	if err := b.writeUnit(m); err != nil {
		return daemonStatus{}, err
	}
	r := m.runner()
	if out, err := r.Run(ctx, "systemctl", "--user", "daemon-reload"); err != nil {
		return daemonStatus{}, fmt.Errorf("systemctl --user daemon-reload: %v (%s)", err, strings.TrimSpace(string(out)))
	}
	_, _ = r.Run(ctx, "systemctl", "--user", "enable", SystemdUnitName)
	if out, err := r.Run(ctx, "systemctl", "--user", "restart", SystemdUnitName); err != nil {
		return daemonStatus{}, fmt.Errorf("systemctl --user restart %s: %v (%s)", SystemdUnitName, err, strings.TrimSpace(string(out)))
	}
	return m.waitForProbeRunning(prev.PID), nil
}

func (systemdBackend) Stop(ctx context.Context, m *Manager) error {
	_, _ = m.runner().Run(ctx, "systemctl", "--user", "stop", SystemdUnitName)
	m.waitForProbeStopped()
	return m.stopDetached()
}

func (b systemdBackend) Uninstall(ctx context.Context, m *Manager) error {
	r := m.runner()
	_, _ = r.Run(ctx, "systemctl", "--user", "disable", "--now", SystemdUnitName)
	if err := removeIfExists(b.UnitPath(m)); err != nil {
		return err
	}
	_, _ = r.Run(ctx, "systemctl", "--user", "daemon-reload")
	return nil
}

func (b systemdBackend) writeUnit(m *Manager) error {
	unitPath := b.UnitPath(m)
	if err := os.MkdirAll(filepath.Dir(unitPath), 0o755); err != nil {
		return err
	}
	bin := m.binaryPath()
	execArgs := fmt.Sprintf("%s daemon run --service %s", systemdQuote(bin), ModeSystemd)
	if m.needsExplicitStateFlag() {
		execArgs += " --state-file " + systemdQuote(m.statePath())
	}

	var buf strings.Builder
	buf.WriteString("[Unit]\n")
	buf.WriteString("Description=Agy Auto Resume Host Daemon\n")
	buf.WriteString("After=default.target\n\n")
	buf.WriteString("[Service]\n")
	buf.WriteString("Type=simple\n")
	fmt.Fprintf(&buf, "ExecStart=%s\n", execArgs)
	buf.WriteString("Restart=on-failure\n")
	buf.WriteString("RestartSec=2\n")
	fmt.Fprintf(&buf, "Environment=%s\n", systemdQuote("HERDR_AGY_RESUME_SERVICE="+ModeSystemd))
	fmt.Fprintf(&buf, "Environment=%s\n", systemdQuote("PATH="+m.ServicePathEnv()))
	buf.WriteString("\n[Install]\n")
	buf.WriteString("WantedBy=default.target\n")

	return fsutil.WriteFileAtomic(unitPath, []byte(buf.String()), 0o644)
}

func systemdQuote(s string) string {
	escaped := strings.ReplaceAll(s, `\`, `\\`)
	escaped = strings.ReplaceAll(escaped, `"`, `\"`)
	return `"` + escaped + `"`
}
