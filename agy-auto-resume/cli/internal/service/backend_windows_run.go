package service

import (
	"context"
	"fmt"
	"strings"
)

type windowsRunBackend struct{}

func (windowsRunBackend) Name() string { return ModeWindows }

func (windowsRunBackend) Available(_ context.Context, m *Manager) bool {
	_, err := m.runner().LookPath("reg")
	return err == nil
}

func (windowsRunBackend) UnitPath(_ *Manager) string {
	return WindowsRunKey + `\` + WindowsRunValueName
}

func (windowsRunBackend) IsInstalled(ctx context.Context, m *Manager) bool {
	probeCtx, cancel := context.WithTimeout(ctx, probeCmdTimeout)
	defer cancel()
	_, err := m.runner().Run(probeCtx, "reg", "query", WindowsRunKey, "/v", WindowsRunValueName)
	return err == nil
}

func (b windowsRunBackend) Start(ctx context.Context, m *Manager) (daemonStatus, error) {
	if err := b.registerRunKey(ctx, m); err != nil {
		return daemonStatus{}, err
	}
	return m.startDetached(ModeWindows)
}

func (b windowsRunBackend) Restart(ctx context.Context, m *Manager, _ daemonStatus) (daemonStatus, error) {
	if err := b.registerRunKey(ctx, m); err != nil {
		return daemonStatus{}, err
	}
	if err := m.stopDetached(); err != nil {
		return daemonStatus{}, err
	}
	return m.startDetached(ModeWindows)
}

func (windowsRunBackend) Stop(_ context.Context, m *Manager) error {
	return m.stopDetached()
}

func (windowsRunBackend) Uninstall(ctx context.Context, m *Manager) error {
	_, _ = m.runner().Run(ctx, "reg", "delete", WindowsRunKey, "/v", WindowsRunValueName, "/f")
	return nil
}

func (windowsRunBackend) runCommand(m *Manager) string {
	cmd := fmt.Sprintf(`"%s" daemon start --service %s`, m.binaryPath(), ModeWindows)
	if m.needsExplicitStateFlag() {
		cmd += fmt.Sprintf(` --state-file "%s"`, m.statePath())
	}
	return cmd
}

func (b windowsRunBackend) registerRunKey(ctx context.Context, m *Manager) error {
	out, err := m.runner().Run(
		ctx,
		"reg",
		"add",
		WindowsRunKey,
		"/v",
		WindowsRunValueName,
		"/t",
		"REG_SZ",
		"/d",
		b.runCommand(m),
		"/f",
	)
	if err != nil {
		return fmt.Errorf("reg add %s: %v (%s)", WindowsRunKey, err, strings.TrimSpace(string(out)))
	}
	return nil
}
