package service

import "context"

// serviceBackend abstracts OS-specific Host Daemon service lifecycle operations
// (systemd --user, launchd LaunchAgent, Windows HKCU Run, and detached fallback).
type serviceBackend interface {
	Name() string
	Available(ctx context.Context, m *Manager) bool
	UnitPath(m *Manager) string
	IsInstalled(ctx context.Context, m *Manager) bool
	Start(ctx context.Context, m *Manager) (daemonStatus, error)
	Restart(ctx context.Context, m *Manager, prev daemonStatus) (daemonStatus, error)
	Stop(ctx context.Context, m *Manager) error
	Uninstall(ctx context.Context, m *Manager) error
}

func backendByMode(mode string) (serviceBackend, bool) {
	switch mode {
	case ModeSystemd:
		return systemdBackend{}, true
	case ModeLaunchd:
		return launchdBackend{}, true
	case ModeWindows:
		return windowsRunBackend{}, true
	case ModeDetached:
		return detachedBackend{}, true
	default:
		return nil, false
	}
}

func nativeBackendForOS(goos string) serviceBackend {
	switch goos {
	case "linux":
		return systemdBackend{}
	case "darwin":
		return launchdBackend{}
	case "windows":
		return windowsRunBackend{}
	default:
		return nil
	}
}
