package claude

import (
	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/harness"
	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/routing"
)

// Managed Shell Hook block constants (ADR 0003 amendment).
const (
	ShellHookStartMarker = harness.ShellHookStartMarker
	ShellHookEndMarker   = harness.ShellHookEndMarker

	ShellHookAbsent    = harness.ShellHookAbsent
	ShellHookInstalled = harness.ShellHookInstalled
	ShellHookManual    = harness.ShellHookManual
)

// ShellHookResult is the JSON payload of `routing hook install|uninstall|status`.
type ShellHookResult = harness.ShellHookResult

// ShellHookBlock returns the exact unified managed block text for a shell.
func (m *Manager) ShellHookBlock(sh string) string {
	return routing.ShellHookBlock(m.Paths.UserHome, sh)
}

// ShellHookStatus reports the managed block's state without writing anything.
func (m *Manager) ShellHookStatus(shellName string) (ShellHookResult, error) {
	return routing.ShellHookStatus(m.routingConfig(), shellName)
}

// InstallShellHook writes or upgrades the unified managed block in place.
func (m *Manager) InstallShellHook(shellName string) (ShellHookResult, error) {
	return routing.InstallShellHook(m.routingConfig(), shellName)
}

// UninstallShellHook removes only the managed block (and the separator newline
// install added). A fish hook file left empty is deleted.
func (m *Manager) UninstallShellHook(shellName string) (ShellHookResult, error) {
	return routing.UninstallShellHook(m.routingConfig(), shellName)
}
