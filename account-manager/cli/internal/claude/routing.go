package claude

import (
	"fmt"

	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/harness"
	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/routing"
)

const shimMarker = "# herdr-accounts-shim: harness=claude version=1"
const shimMarkerPrefix = "# herdr-accounts-shim: harness=claude"

// RoutingStatusEnvelope is the top-level schemaVersion 1 payload for `routing status --json`.
type RoutingStatusEnvelope = harness.RoutingStatusEnvelope

// ShimResult holds the JSON-facing output of routing shim install|uninstall|status.
type ShimResult = harness.ShimResult

func (m *Manager) routingConfig() routing.Config {
	return routing.Config{
		HarnessID:        harness.IDClaude,
		BinaryName:       "claude",
		UserHome:         m.Paths.UserHome,
		DefaultShimPath:  m.Paths.DefaultShim,
		PointerPath:      m.Paths.PointerPath,
		OverlapPaths:     []string{m.Paths.DefaultHome, m.Paths.LegacyConfig},
		ShimMarkerPrefix: shimMarkerPrefix,
		ShimScript:       shimScript(),
	}
}

// ShellInit returns the resolved shell name ("bash", "zsh", or "fish") and the
// thin-delegator Shell Hook snippet. When shellName is empty, the user's login
// shell ($SHELL) is auto-detected. The snippet never hardcodes CLAUDE_CONFIG_DIR
// assignments or auth-env stripping (ADR 0003); non-empty Active Pointers
// delegate to `herdr-accounts run --harness claude --active --`.
func (m *Manager) ShellInit(shellName string) (string, string, error) {
	sh, err := routing.ResolveShell(shellName)
	if err != nil {
		return "", "", err
	}
	if sh == "fish" {
		return sh, fishShellInitSnippet(), nil
	}
	return sh, posixShellInitSnippet(sh), nil
}

func posixShellInitSnippet(shellName string) string {
	return fmt.Sprintf(`# herdr-accounts routing shell-init (claude, %s)
claude() {
  if [ -n "${CLAUDE_CONFIG_DIR:-}" ] && [ "${CLAUDE_CONFIG_DIR:-}" != "${HERDR_ACCOUNTS_INJECTED_CONFIG_DIR:-}" ]; then
    command claude "$@"
    return $?
  fi
  local _ha_root="${HERDR_ACCOUNTS_CLAUDE_ROOT:-${CLAUDE_PROFILES_ROOT:-$HOME/.claude-profiles}}"
  local _ha_ptr="${_ha_root}/selected"
  local _ha_sel=""
  if [ -e "$_ha_ptr" ]; then
    if [ -f "$_ha_ptr" ] && [ -r "$_ha_ptr" ]; then
      IFS=$' \t\r' read -r _ha_sel < "$_ha_ptr" || true
    else
      _ha_sel="(unreadable)"
    fi
  fi
  if { [ -z "$_ha_sel" ] || [ "$_ha_sel" = "default" ]; } && [ -z "${CLAUDE_CONFIG_DIR:-}" ]; then
    command claude "$@"
    return $?
  fi
  if command -v herdr-accounts >/dev/null 2>&1; then
    herdr-accounts run --harness claude --active -- "$@"
  elif [ -x "$HOME/.local/bin/herdr-accounts" ]; then
    "$HOME/.local/bin/herdr-accounts" run --harness claude --active -- "$@"
  else
    printf 'herdr-accounts: not found on PATH or in ~/.local/bin, so the Active Pointer (%%s) cannot be routed; refusing instead of launching the Default Account.\nInstall herdr-accounts, delete %%s to use the Default Account, or run "command claude" to bypass routing once.\n' "$_ha_sel" "$_ha_ptr" >&2
    return 1
  fi
}
`, shellName)
}

func fishShellInitSnippet() string {
	return `# herdr-accounts routing shell-init (claude, fish)
function claude --wraps=claude --description 'Route claude via herdr-accounts Active Pointer'
  if set -q CLAUDE_CONFIG_DIR; and test -n "$CLAUDE_CONFIG_DIR"
    if not set -q HERDR_ACCOUNTS_INJECTED_CONFIG_DIR; or test "$CLAUDE_CONFIG_DIR" != "$HERDR_ACCOUNTS_INJECTED_CONFIG_DIR"
      command claude $argv
      return $status
    end
  end
  set -l _ha_root "$HOME/.claude-profiles"
  if set -q HERDR_ACCOUNTS_CLAUDE_ROOT; and test -n "$HERDR_ACCOUNTS_CLAUDE_ROOT"
    set _ha_root "$HERDR_ACCOUNTS_CLAUDE_ROOT"
  else if set -q CLAUDE_PROFILES_ROOT; and test -n "$CLAUDE_PROFILES_ROOT"
    set _ha_root "$CLAUDE_PROFILES_ROOT"
  end
  set -l _ha_ptr "$_ha_root/selected"
  set -l _ha_sel ""
  if test -e "$_ha_ptr"
    if test -f "$_ha_ptr"; and test -r "$_ha_ptr"
      read -l _ha_line < "$_ha_ptr"
      set _ha_sel (string trim -- "$_ha_line")
    else
      set _ha_sel "(unreadable)"
    end
  end
  if test -z "$_ha_sel"; or test "$_ha_sel" = "default"
    if not set -q CLAUDE_CONFIG_DIR; or test -z "$CLAUDE_CONFIG_DIR"
      command claude $argv
      return $status
    end
  end
  if command -sq herdr-accounts
    herdr-accounts run --harness claude --active -- $argv
  else if test -x "$HOME/.local/bin/herdr-accounts"
    "$HOME/.local/bin/herdr-accounts" run --harness claude --active -- $argv
  else
    printf 'herdr-accounts: not found on PATH or in ~/.local/bin, so the Active Pointer (%s) cannot be routed; refusing instead of launching the Default Account.\nInstall herdr-accounts, delete %s to use the Default Account, or run "command claude" to bypass routing once.\n' "$_ha_sel" "$_ha_ptr" >&2
    return 1
  end
end
`
}

func shimScript() string {
	return `#!/bin/sh
` + shimMarker + `
set -e

_ha_self_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd -P)

# Strip this shim directory from PATH (comparing physical dirs for symlink parity).
_ha_new_path=""
_ha_old_ifs=$IFS
IFS=:
set -f
for _ha_d in ${PATH:-}; do
  [ -n "$_ha_d" ] || continue
  _ha_phys=$(CDPATH= cd -- "$_ha_d" 2>/dev/null && pwd -P) || _ha_phys=$_ha_d
  if [ "$_ha_phys" = "$_ha_self_dir" ]; then
    continue
  fi
  if [ -z "$_ha_new_path" ]; then
    _ha_new_path=$_ha_d
  else
    _ha_new_path="$_ha_new_path:$_ha_d"
  fi
done
set +f
IFS=$_ha_old_ifs
PATH=$_ha_new_path
export PATH

# Honor explicit manual CLAUDE_CONFIG_DIR overrides.
if [ -n "${CLAUDE_CONFIG_DIR:-}" ] && [ "${CLAUDE_CONFIG_DIR:-}" != "${HERDR_ACCOUNTS_INJECTED_CONFIG_DIR:-}" ]; then
  exec claude "$@"
fi

# Fast path when Active Pointer is absent/empty/default and no injected config dir is inherited.
_ha_root=${HERDR_ACCOUNTS_CLAUDE_ROOT:-${CLAUDE_PROFILES_ROOT:-$HOME/.claude-profiles}}
_ha_ptr="$_ha_root/selected"
_ha_sel=""
if [ -e "$_ha_ptr" ]; then
  if [ -f "$_ha_ptr" ] && [ -r "$_ha_ptr" ]; then
    IFS=' 	' read -r _ha_sel < "$_ha_ptr" || true
    _ha_cr=$(printf '\r')
    _ha_sel=${_ha_sel%"$_ha_cr"}
  else
    # Exists but cannot be read: unresolved, never the Default Account.
    _ha_sel="(unreadable)"
  fi
fi
if [ -z "$_ha_sel" ] || [ "$_ha_sel" = "default" ]; then
  if [ -z "${CLAUDE_CONFIG_DIR:-}" ]; then
    exec claude "$@"
  fi
fi

if command -v herdr-accounts >/dev/null 2>&1; then
  exec herdr-accounts run --harness claude --active -- "$@"
elif [ -x "$HOME/.local/bin/herdr-accounts" ]; then
  exec "$HOME/.local/bin/herdr-accounts" run --harness claude --active -- "$@"
fi

printf 'herdr-accounts: not found on PATH or in ~/.local/bin, so the Active Pointer (%s) cannot be routed; refusing instead of launching the Default Account.\nInstall herdr-accounts, or delete %s to use the Default Account.\n' "$_ha_sel" "$_ha_ptr" >&2
exit 1
`
}

// InstallShim atomically installs the recursion-safe PATH Shim at <dir>/claude
// (default <profilesRoot>/bin/claude). Refuses to overwrite any foreign file or symlink.
func (m *Manager) InstallShim(dirOverride string) (ShimResult, error) {
	return routing.InstallShim(m.routingConfig(), dirOverride)
}

// UninstallShim removes a managed PATH Shim at <dir>/claude without touching foreign binaries.
func (m *Manager) UninstallShim(dirOverride string) (ShimResult, error) {
	return routing.UninstallShim(m.routingConfig(), dirOverride)
}

// ShimStatus reports the current installation and PATH precedence status of the PATH Shim.
func (m *Manager) ShimStatus(dirOverride string) (ShimResult, error) {
	return routing.ShimStatus(m.routingConfig(), dirOverride)
}

// InspectRouting inspects the user's login shell rc hook, installed PATH Shim,
// and effective PATH precedence to compute Routing Health for status --json.
func (m *Manager) InspectRouting(binaryPath string, ptr PointerResolution) RoutingStatus {
	return routing.InspectRouting(m.routingConfig(), binaryPath, routing.PointerHint{
		ActiveAccount: ptr.ActiveAccount,
		WarningCode:   ptr.WarningCode,
		WarningDetail: ptr.WarningDetail,
	})
}

// RoutingStatusReport computes the full schemaVersion 1 Routing Health payload
// for `herdr-accounts routing status [--dir <path>] [--json]`.
func (m *Manager) RoutingStatusReport(dirOverride string) (RoutingStatusEnvelope, error) {
	ptr := m.ResolvePointer()
	return routing.RoutingStatusReport(m.routingConfig(), dirOverride, routing.PointerHint{
		ActiveAccount: ptr.ActiveAccount,
		WarningCode:   ptr.WarningCode,
		WarningDetail: ptr.WarningDetail,
	})
}
