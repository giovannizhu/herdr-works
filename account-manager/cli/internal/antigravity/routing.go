package antigravity

import (
	"fmt"

	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/harness"
	"github.com/giovannizhu/herdr-works/account-manager/cli/internal/routing"
)

const shimMarker = "# herdr-accounts-shim: harness=antigravity version=1"
const shimMarkerPrefix = "# herdr-accounts-shim: harness=antigravity"

func (m *Manager) routingConfig() routing.Config {
	return routing.Config{
		HarnessID:        harness.IDAntigravity,
		BinaryName:       "agy",
		UserHome:         m.Paths.UserHome,
		DefaultShimPath:  m.Paths.DefaultShim,
		PointerPath:      m.Paths.PointerPath,
		OverlapPaths:     []string{m.Paths.DefaultHome},
		ShimMarkerPrefix: shimMarkerPrefix,
		ShimScript:       shimScript(),
	}
}

// ShellInit returns the resolved shell name ("bash", "zsh", or "fish") and the
// thin-delegator Shell Hook snippet for `agy` (ADR 0003 & ADR 0007).
//
// Invariants:
//   - Explicit `--app_data_dir` / `-app_data_dir` arguments bypass routing directly to `command agy`.
//   - Absent, empty, or `default` Active Pointer takes a zero-overhead fast path to `command agy`
//     (unless inheriting HERDR_ACCOUNTS_INJECTED_APP_DATA_DIR from a parent managed session).
//   - Non-empty Active Pointers delegate to `herdr-accounts run --harness antigravity --active --`.
//   - Missing `herdr-accounts` or an unreadable pointer fails closed (never falls back to Default Account).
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
	return fmt.Sprintf(`# herdr-accounts routing shell-init (antigravity, %s)
agy() {
  local _ha_arg
  for _ha_arg in "$@"; do
    case "$_ha_arg" in
      --) break ;;
      --app_data_dir|-app_data_dir|--app_data_dir=*|-app_data_dir=*)
        command agy "$@"
        return $?
        ;;
    esac
  done
  local _ha_root="${HERDR_ACCOUNTS_ANTIGRAVITY_ROOT:-${AGY_PROFILES_ROOT:-$HOME/.gemini/agy-profiles}}"
  local _ha_ptr="${_ha_root}/selected"
  local _ha_sel=""
  if [ -e "$_ha_ptr" ] || [ -L "$_ha_ptr" ]; then
    if [ -f "$_ha_ptr" ] && [ -r "$_ha_ptr" ]; then
      IFS=$' \t\r' read -r _ha_sel < "$_ha_ptr" || true
    else
      _ha_sel="(unreadable)"
    fi
  fi
  if { [ -z "$_ha_sel" ] || [ "$_ha_sel" = "default" ]; } && [ -z "${HERDR_ACCOUNTS_INJECTED_APP_DATA_DIR:-}" ]; then
    command agy "$@"
    return $?
  fi
  if command -v herdr-accounts >/dev/null 2>&1; then
    herdr-accounts run --harness antigravity --active -- "$@"
  elif [ -x "$HOME/.local/bin/herdr-accounts" ]; then
    "$HOME/.local/bin/herdr-accounts" run --harness antigravity --active -- "$@"
  else
    printf 'herdr-accounts: not found on PATH or in ~/.local/bin, so the Active Pointer (%%s) cannot be routed; refusing instead of launching the Default Account.\nInstall herdr-accounts, delete %%s to use the Default Account, or run "command agy" to bypass routing once.\n' "$_ha_sel" "$_ha_ptr" >&2
    return 1
  fi
}
`, shellName)
}

func fishShellInitSnippet() string {
	return `# herdr-accounts routing shell-init (antigravity, fish)
function agy --wraps=agy --description 'Route agy via herdr-accounts Active Pointer'
  for _ha_arg in $argv
    if test "$_ha_arg" = "--"
      break
    end
    if test "$_ha_arg" = "--app_data_dir"; or test "$_ha_arg" = "-app_data_dir"; or string match -q -- '--app_data_dir=*' "$_ha_arg"; or string match -q -- '-app_data_dir=*' "$_ha_arg"
      command agy $argv
      return $status
    end
  end
  set -l _ha_root "$HOME/.gemini/agy-profiles"
  if set -q HERDR_ACCOUNTS_ANTIGRAVITY_ROOT; and test -n "$HERDR_ACCOUNTS_ANTIGRAVITY_ROOT"
    set _ha_root "$HERDR_ACCOUNTS_ANTIGRAVITY_ROOT"
  else if set -q AGY_PROFILES_ROOT; and test -n "$AGY_PROFILES_ROOT"
    set _ha_root "$AGY_PROFILES_ROOT"
  end
  set -l _ha_ptr "$_ha_root/selected"
  set -l _ha_sel ""
  if test -e "$_ha_ptr"; or test -L "$_ha_ptr"
    if test -f "$_ha_ptr"; and test -r "$_ha_ptr"
      read -l _ha_line < "$_ha_ptr"
      set _ha_sel (string trim -- "$_ha_line")
    else
      set _ha_sel "(unreadable)"
    end
  end
  if test -z "$_ha_sel"; or test "$_ha_sel" = "default"
    if not set -q HERDR_ACCOUNTS_INJECTED_APP_DATA_DIR; or test -z "$HERDR_ACCOUNTS_INJECTED_APP_DATA_DIR"
      command agy $argv
      return $status
    end
  end
  if command -sq herdr-accounts
    herdr-accounts run --harness antigravity --active -- $argv
  else if test -x "$HOME/.local/bin/herdr-accounts"
    "$HOME/.local/bin/herdr-accounts" run --harness antigravity --active -- $argv
  else
    printf 'herdr-accounts: not found on PATH or in ~/.local/bin, so the Active Pointer (%s) cannot be routed; refusing instead of launching the Default Account.\nInstall herdr-accounts, delete %s to use the Default Account, or run "command agy" to bypass routing once.\n' "$_ha_sel" "$_ha_ptr" >&2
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

# Honor explicit manual --app_data_dir / -app_data_dir overrides.
for _ha_arg in "$@"; do
  case "$_ha_arg" in
    --) break ;;
    --app_data_dir|-app_data_dir|--app_data_dir=*|-app_data_dir=*)
      exec agy "$@"
      ;;
  esac
done

# Fast path when Active Pointer is absent/empty/default and no injected app_data_dir is inherited.
_ha_root=${HERDR_ACCOUNTS_ANTIGRAVITY_ROOT:-${AGY_PROFILES_ROOT:-$HOME/.gemini/agy-profiles}}
_ha_ptr="$_ha_root/selected"
_ha_sel=""
if [ -e "$_ha_ptr" ] || [ -L "$_ha_ptr" ]; then
  if [ -f "$_ha_ptr" ] && [ -r "$_ha_ptr" ]; then
    IFS=' 	' read -r _ha_sel < "$_ha_ptr" || true
    _ha_cr=$(printf '\r')
    _ha_sel=${_ha_sel%"$_ha_cr"}
  else
    # Exists (or dangling symlink) and cannot be read: unresolved, never the Default Account.
    _ha_sel="(unreadable)"
  fi
fi
if [ -z "$_ha_sel" ] || [ "$_ha_sel" = "default" ]; then
  if [ -z "${HERDR_ACCOUNTS_INJECTED_APP_DATA_DIR:-}" ]; then
    exec agy "$@"
  fi
fi

if command -v herdr-accounts >/dev/null 2>&1; then
  exec herdr-accounts run --harness antigravity --active -- "$@"
elif [ -x "$HOME/.local/bin/herdr-accounts" ]; then
  exec "$HOME/.local/bin/herdr-accounts" run --harness antigravity --active -- "$@"
fi

printf 'herdr-accounts: not found on PATH or in ~/.local/bin, so the Active Pointer (%s) cannot be routed; refusing instead of launching the Default Account.\nInstall herdr-accounts, or delete %s to use the Default Account.\n' "$_ha_sel" "$_ha_ptr" >&2
exit 1
`
}

// InspectRouting inspects the user's login shell rc hook, installed PATH Shim,
// and effective PATH precedence to compute Routing Health for status --json.
func (m *Manager) InspectRouting(binPath string, ptr PointerResolution) harness.RoutingStatus {
	return routing.InspectRouting(m.routingConfig(), binPath, routing.PointerHint{
		ActiveAccount: ptr.ActiveAccount,
		WarningCode:   ptr.WarningCode,
		WarningDetail: ptr.WarningDetail,
	})
}

// RoutingStatusReport computes the full schemaVersion 1 Routing Health payload
// for `herdr-accounts routing status --harness antigravity [--dir <path>] [--json]`.
func (m *Manager) RoutingStatusReport(dirOverride string) (harness.RoutingStatusEnvelope, error) {
	ptr := m.ResolvePointer()
	return routing.RoutingStatusReport(m.routingConfig(), dirOverride, routing.PointerHint{
		ActiveAccount: ptr.ActiveAccount,
		WarningCode:   ptr.WarningCode,
		WarningDetail: ptr.WarningDetail,
	})
}

// InstallShim atomically installs the recursion-safe PATH Shim at <dir>/agy
// (default <profilesRoot>/bin/agy). Refuses to overwrite any foreign file or symlink.
func (m *Manager) InstallShim(dirOverride string) (harness.ShimResult, error) {
	return routing.InstallShim(m.routingConfig(), dirOverride)
}

// UninstallShim removes a managed PATH Shim at <dir>/agy without touching foreign binaries.
func (m *Manager) UninstallShim(dirOverride string) (harness.ShimResult, error) {
	return routing.UninstallShim(m.routingConfig(), dirOverride)
}

// ShimStatus reports the current installation and PATH precedence of the Antigravity PATH Shim.
func (m *Manager) ShimStatus(dirOverride string) (harness.ShimResult, error) {
	return routing.ShimStatus(m.routingConfig(), dirOverride)
}

// InstallShellHook writes or upgrades the unified managed Shell Hook block in place.
func (m *Manager) InstallShellHook(shellName string) (harness.ShellHookResult, error) {
	return routing.InstallShellHook(m.routingConfig(), shellName)
}

// UninstallShellHook removes the managed Shell Hook block without touching user lines.
func (m *Manager) UninstallShellHook(shellName string) (harness.ShellHookResult, error) {
	return routing.UninstallShellHook(m.routingConfig(), shellName)
}

// ShellHookStatus reports the managed Shell Hook block's state for Antigravity.
func (m *Manager) ShellHookStatus(shellName string) (harness.ShellHookResult, error) {
	return routing.ShellHookStatus(m.routingConfig(), shellName)
}
