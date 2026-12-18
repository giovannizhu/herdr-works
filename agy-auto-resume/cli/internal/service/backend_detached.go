package service

import (
	"context"
	"fmt"
	"os"
	"strings"
)

type detachedBackend struct{}

func (detachedBackend) Name() string { return ModeDetached }

func (detachedBackend) Available(_ context.Context, _ *Manager) bool { return true }

func (detachedBackend) UnitPath(_ *Manager) string { return "" }

func (detachedBackend) IsInstalled(_ context.Context, _ *Manager) bool { return false }

func (detachedBackend) Start(_ context.Context, m *Manager) (daemonStatus, error) {
	return m.startDetached(ModeDetached)
}

func (detachedBackend) Restart(_ context.Context, m *Manager, _ daemonStatus) (daemonStatus, error) {
	if err := m.stopDetached(); err != nil {
		return daemonStatus{}, err
	}
	return m.startDetached(ModeDetached)
}

func (detachedBackend) Stop(_ context.Context, m *Manager) error {
	return m.stopDetached()
}

func (detachedBackend) Uninstall(_ context.Context, _ *Manager) error { return nil }

func (m *Manager) startDetached(serviceLabel string) (daemonStatus, error) {
	if strings.TrimSpace(serviceLabel) == "" {
		serviceLabel = ModeDetached
	}
	sp := m.statePath()
	pc := m.process()
	if cur := m.probe(); cur.Running {
		return cur, nil
	}

	args := []string{"daemon", "run", "--service", serviceLabel, "--state-file", sp}
	env := mergeEnv(os.Environ(), map[string]string{
		"HERDR_AGY_RESUME_SERVICE": serviceLabel,
		"PATH":                     m.ServicePathEnv(),
	}, m.goos() == "windows")

	pid, err := pc.SpawnDetached(detachedSpawnSpec{
		BinaryPath: m.binaryPath(),
		Args:       args,
		Env:        env,
		LogPath:    LogPath(sp),
	})
	if err != nil {
		return daemonStatus{}, fmt.Errorf("spawn detached daemon: %w", err)
	}

	var ready daemonStatus
	if pollUntil(m.waitTimeout(), m.pollIntervalOrDefault(), func() pollResult {
		st := m.probe()
		if st.Running && st.PID == pid {
			ready = st
			return pollDone
		}
		if !pc.PIDAlive(pid) {
			return pollAbort
		}
		return pollContinue
	}) {
		return ready, nil
	}
	if st := m.probe(); st.Running && st.PID == pid {
		return st, nil
	}
	return daemonStatus{}, fmt.Errorf("detached daemon (pid %d) did not become ready within %s", pid, m.waitTimeout())
}

func (m *Manager) stopDetached() error {
	sp := m.statePath()
	pc := m.process()
	cur := m.probe()
	if cur.Running && cur.PID > 0 && cur.PID != pc.SelfPID() {
		if err := m.stopPID(cur.PID); err != nil {
			return err
		}
	}
	pc.CleanupStale(sp)
	return nil
}

// migrateFromDetached stops a previously running detached Host Daemon before
// handing lifecycle management to a native OS service backend.
func (m *Manager) migrateFromDetached(prev daemonStatus) {
	if prev.Running && prev.Service == ModeDetached && prev.PID > 0 && prev.PID != m.process().SelfPID() {
		_ = m.stopPID(prev.PID)
	}
}
