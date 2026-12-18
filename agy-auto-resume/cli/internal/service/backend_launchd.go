package service

import (
	"bytes"
	"context"
	"encoding/xml"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"github.com/giovannizhu/herdr-works/agy-auto-resume/cli/internal/fsutil"
)

type launchdBackend struct{}

func (launchdBackend) Name() string { return ModeLaunchd }

func (b launchdBackend) domain(m *Manager) string {
	return fmt.Sprintf("gui/%d", m.uid())
}

func (b launchdBackend) target(m *Manager) string {
	return b.domain(m) + "/" + LaunchdLabel
}

func (b launchdBackend) Available(ctx context.Context, m *Manager) bool {
	r := m.runner()
	if _, err := r.LookPath("launchctl"); err != nil {
		return false
	}
	probeCtx, cancel := context.WithTimeout(ctx, probeCmdTimeout)
	defer cancel()
	_, err := r.Run(probeCtx, "launchctl", "print", b.domain(m))
	return err == nil
}

func (launchdBackend) UnitPath(m *Manager) string {
	return filepath.Join(m.homeDir(), "Library", "LaunchAgents", LaunchdLabel+".plist")
}

func (b launchdBackend) IsInstalled(_ context.Context, m *Manager) bool {
	return fileExists(b.UnitPath(m))
}

func (b launchdBackend) Start(ctx context.Context, m *Manager) (daemonStatus, error) {
	plistPath, err := b.writePlist(m)
	if err != nil {
		return daemonStatus{}, err
	}
	if err := b.bootstrapOrKickstart(ctx, m, plistPath); err != nil {
		return daemonStatus{}, err
	}
	return m.waitForProbeRunning(0), nil
}

func (b launchdBackend) Restart(ctx context.Context, m *Manager, prev daemonStatus) (daemonStatus, error) {
	m.migrateFromDetached(prev)
	plistPath, err := b.writePlist(m)
	if err != nil {
		return daemonStatus{}, err
	}
	_, _ = m.runner().Run(ctx, "launchctl", "bootout", b.target(m))
	if err := b.bootstrapOrKickstart(ctx, m, plistPath); err != nil {
		return daemonStatus{}, err
	}
	return m.waitForProbeRunning(prev.PID), nil
}

func (b launchdBackend) Stop(ctx context.Context, m *Manager) error {
	_, _ = m.runner().Run(ctx, "launchctl", "bootout", b.target(m))
	m.waitForProbeStopped()
	return m.stopDetached()
}

func (b launchdBackend) Uninstall(ctx context.Context, m *Manager) error {
	_, _ = m.runner().Run(ctx, "launchctl", "bootout", b.target(m))
	return removeIfExists(b.UnitPath(m))
}

func (b launchdBackend) bootstrapOrKickstart(ctx context.Context, m *Manager, plistPath string) error {
	r := m.runner()
	if out, err := r.Run(ctx, "launchctl", "bootstrap", b.domain(m), plistPath); err != nil {
		// If already bootstrapped, kickstart ensures the service is running.
		if kOut, kErr := r.Run(ctx, "launchctl", "kickstart", "-k", b.target(m)); kErr != nil {
			return fmt.Errorf("launchctl bootstrap %s: %v (%s); kickstart: %v (%s)",
				plistPath, err, strings.TrimSpace(string(out)), kErr, strings.TrimSpace(string(kOut)))
		}
	}
	return nil
}

func (b launchdBackend) writePlist(m *Manager) (string, error) {
	plistPath := b.UnitPath(m)
	if err := os.MkdirAll(filepath.Dir(plistPath), 0o755); err != nil {
		return "", err
	}
	logPath := LogPath(m.statePath())
	if err := os.MkdirAll(filepath.Dir(logPath), 0o700); err != nil {
		return "", err
	}

	args := []string{m.binaryPath(), "daemon", "run", "--service", ModeLaunchd}
	if m.needsExplicitStateFlag() {
		args = append(args, "--state-file", m.statePath())
	}

	var buf strings.Builder
	buf.WriteString(`<?xml version="1.0" encoding="UTF-8"?>` + "\n")
	buf.WriteString(`<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">` + "\n")
	buf.WriteString(`<plist version="1.0">` + "\n")
	buf.WriteString("<dict>\n")
	buf.WriteString("  <key>Label</key>\n")
	fmt.Fprintf(&buf, "  <string>%s</string>\n", xmlEscape(LaunchdLabel))
	buf.WriteString("  <key>ProgramArguments</key>\n")
	buf.WriteString("  <array>\n")
	for _, a := range args {
		fmt.Fprintf(&buf, "    <string>%s</string>\n", xmlEscape(a))
	}
	buf.WriteString("  </array>\n")
	buf.WriteString("  <key>RunAtLoad</key>\n")
	buf.WriteString("  <true/>\n")
	buf.WriteString("  <key>KeepAlive</key>\n")
	buf.WriteString("  <true/>\n")
	buf.WriteString("  <key>EnvironmentVariables</key>\n")
	buf.WriteString("  <dict>\n")
	buf.WriteString("    <key>HERDR_AGY_RESUME_SERVICE</key>\n")
	fmt.Fprintf(&buf, "    <string>%s</string>\n", xmlEscape(ModeLaunchd))
	buf.WriteString("    <key>PATH</key>\n")
	fmt.Fprintf(&buf, "    <string>%s</string>\n", xmlEscape(m.ServicePathEnv()))
	buf.WriteString("  </dict>\n")
	buf.WriteString("  <key>StandardOutPath</key>\n")
	fmt.Fprintf(&buf, "  <string>%s</string>\n", xmlEscape(logPath))
	buf.WriteString("  <key>StandardErrorPath</key>\n")
	fmt.Fprintf(&buf, "  <string>%s</string>\n", xmlEscape(logPath))
	buf.WriteString("</dict>\n")
	buf.WriteString("</plist>\n")

	if err := fsutil.WriteFileAtomic(plistPath, []byte(buf.String()), 0o644); err != nil {
		return "", err
	}
	return plistPath, nil
}

func xmlEscape(s string) string {
	var buf bytes.Buffer
	_ = xml.EscapeText(&buf, []byte(s))
	return buf.String()
}
