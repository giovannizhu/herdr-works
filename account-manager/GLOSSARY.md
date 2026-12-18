# Account Manager

The piece that manages multiple isolated sign-in identities per coding-agent Harness on each Machine and routes new launches to the chosen one. Kit-wide terms such as Piece are defined in the root `GLOSSARY.md`.

## Language

**Account Manager**:
The piece in this kit that creates, inspects, switches, and monitors isolated sign-in identities for coding-agent Harnesses across local and remote Machines.
_Owner_: `mods/account-manager/core/panel-session.js`
_Avoid_: Account switcher, credential manager, profile sync

**Harness**:
A supported coding-agent CLI whose sign-in identities Account Manager can isolate, inspect, and launch, including Claude Code (`claude`) and Antigravity CLI (`antigravity`, alias `agy`), and extensible to others such as Codex.
_Owner_: `cli/internal/harness/harness.go`, `cli/internal/harness/registry.go`, `cli/internal/claude/manager.go`, `cli/internal/antigravity/manager.go`
_Avoid_: Provider, vendor, backend, runtime

**Machine**:
One local or remote `herdr-core` host on which Harnesses run and Accounts are stored independently; credentials and Active Pointers never cross Machines.
_Owner_: `mods/account-manager/core/machine-store.js` (`createMachineStore`, `resolveMachineOptions`, `resolveDefaultMachine`)
_Avoid_: Device, node, server, client

**Account**:
One selectable identity or execution profile for a Harness on a Machine: the user's untouched Default Account, an isolated Managed Profile signed in to its own subscription, a Magpie Link, or an API Endpoint Account.
_Owner_: `cli/internal/claude/account.go` (`Account`, `KindResolver`; one resolver per kind); shared status shape in `cli/internal/harness/types.go` (`AccountStatus`, `AccountCapabilities`); mod card projection and uniform metadata in `mods/account-manager/core/cards.js`
_Avoid_: Login, slot, workspace, credential

**Default Account**:
A Harness's native home directory on a Machine (such as `~/.claude` for Claude Code or `~/.gemini/antigravity-cli` for Antigravity), treated as the read-only source of shared configuration and never modified or removed by profile operations.
_Owner_: `cli/internal/claude/paths.go` (`ResolvePaths`, overlap guards), `cli/internal/antigravity/paths.go`
_Avoid_: Primary profile, root account, system profile

**Native Settings Override**:
The state in which the Default Account's native `settings.json` carries private routing keys (a credential, an endpoint, a cloud provider, or a credential helper) that make its new sessions run on those settings instead of its own subscription; once one is present, every private routing key present is listed. A `model` pick or effort preference alone still runs on the subscription and is not a Native Settings Override. Account Manager reports the key names and offers Magpie's restore, but never rewrites the native config.
_Owner_: `cli/internal/claude/native_override.go` (`inspectNativeOverride`, `RestoreNative`); warning and Restore in `mods/account-manager/core/native-override.js`
_Avoid_: Hijacked default, polluted settings, Default override (without "native")

**Managed Profile**:
An isolated Account directory created and owned by Account Manager (identified by an ownership marker) that holds private credentials and runtime state while sharing conversation history, user assets, and merged configuration from the Default Account.
_Owner_: `cli/internal/claude/kind_oauth_profile.go` (`managedProfiles` resolver, `Create`); isolated directory and marker in `cli/internal/claude/paths.go` (`AccountDir`, `ReadMarker`, `WriteMarker`), `cli/internal/claude/isolated.go`, and `cli/internal/antigravity/profile.go`
_Avoid_: Clone, shadow home, alias, copy

**Magpie Preset**:
A named snapshot of agent settings owned and edited by the external Magpie tool, of which Account Manager reads only the part that maps a Harness's model tiers to gateway models.
_Avoid_: Magpie profile (collides with Managed Profile), Magpie account, snapshot

**Magpie Link**:
An Account that refers to one Magpie Preset by name and resolves that Preset's current model mapping and gateway connection at every launch, so launches follow Magpie's changes without touching Magpie's global agent state.
_Owner_: `cli/internal/claude/kind_magpie_link.go` (`KindMagpieLink`); mod projection, gateway state, quota card, preferences, and section in `mods/account-manager/core/magpie-link.js`
_Avoid_: Imported profile, external profile, Magpie import, Magpie copy

**Link Override**:
A per-Link choice of gateway model for one model tier, stored by Account Manager and applied on top of the live Preset at launch; tiers without an override keep following the Preset, and clearing the override returns the tier to it.
_Owner_: `cli/internal/claude/kind_magpie_link_prefs.go` (`SetLinkOverride`, `withOverrides`); mod editor and CLI actions in `mods/account-manager/core/magpie-link.js`
_Avoid_: Preset edit, local Preset, pinned mapping

**Hidden Link**:
A Magpie Link the user folded away behind a collapsed row; it stays listed by the executable and still launches.
_Owner_: `cli/internal/claude/kind_magpie_link_prefs.go` (`SetLinkHidden`); mod folding and toggle in `mods/account-manager/core/magpie-link.js`
_Avoid_: Disabled Link, removed Link

**Orphaned Link**:
The isolated directory of a Magpie Link whose Magpie Preset no longer yields a Link (deleted, renamed, or moved off the gateway). It is kept because it may hold session state, reported by status, never launchable, and deleted only by an explicit remove.
_Owner_: `cli/internal/claude/magpie_status.go` (`orphans`, `orphanedLink`); mod projection and removal adapter in `mods/account-manager/core/magpie-link.js`
_Avoid_: Stale link, dead link, ghost profile

**API Endpoint Account**:
An Account whose launches go to a user-supplied third-party endpoint with its own key and model mapping, owned entirely by Account Manager and independent of Magpie. Its key is either a stored secret (macOS Keychain, else an owner-only file) or the name of an environment variable; the key never appears in status output, shared state, or the mod.
_Avoid_: Custom provider, proxy profile, Magpie Link
_Owner_: `cli/internal/claude/kind_api_endpoint.go` (`apiEndpoints` resolver, `CreateEndpoint`, `EditEndpoint`); secret store in `cli/internal/claude/endpoint_secret.go` (`EndpointSecretStore`); form, mutations, and card in `mods/account-manager/core/endpoint.js`

**Active Pointer**:
The per-Machine, per-Harness pointer file recording which Account new routed launches use by default; an empty or absent pointer selects the Default Account. A non-empty pointer that names no launchable Account is *unresolved*: routed launches refuse rather than fall back to the Default Account.
_Owner_: `cli/internal/harness/pointer.go` (`ResolvePointer`, `WritePointer`); unresolved banner in `mods/account-manager/core/routing.js` (`projectBrokenPointer`)
_Avoid_: Current account, global env, lockfile

**Routing Mode**:
The mechanism by which plain Harness commands resolve the Active Pointer on a Machine: Shell Hook (interactive shell function), PATH Shim (executable wrapper), or Explicit Only (no global interception; launches go through Account Manager directly).
_Owner_: `cli/internal/routing/routing.go` (`InstallShim`, `UninstallShim`), `cli/internal/routing/shell_hook.go` (`ShellHookBlock`, `InstallShellHook`), `cli/internal/claude/routing.go`, `cli/internal/antigravity/routing.go`; mod actions and Shell Hook cache in `mods/account-manager/core/routing.js` (`createRouting`)
_Avoid_: Wrapper, proxy, alias mode

**Routing Health**:
The verification state reporting whether invoking a Harness command on a Machine reaches its configured Routing Mode without being shadowed by a version manager or earlier `PATH` entry.
_Owner_: `cli/internal/routing/routing.go` (`InspectRouting`, `RoutingStatusReport`); probe interpretation and projection in `mods/account-manager/core/routing.js` (`interpretRoutingProbe`, `projectRoutingView`, `hookInactiveReason`)
_Avoid_: Doctor check, PATH lint

**Tiered Sharing**:
The boundary separating what a Managed Profile symlinks from the Default Account (conversation history and user assets), merges (settings via key digests and user preferences via allowlist), and keeps strictly private (credentials, authentication and model routing settings, live session registries, shell snapshots, caches, and backups).
_Owner_: `cli/internal/claude/sharing.go` (`ApplyTier1And2`; merges in `cli/internal/claude/settings.go` and `cli/internal/claude/state.go`; private routing set in `cli/internal/claude/private_routing.go`), `cli/internal/antigravity/tiered_sharing.go`
_Avoid_: Blanket symlink, full mirror

**Quota Snapshot**:
A point-in-time, credential-free reading of an Account's quota, tagged with its `source`: `anthropic-oauth` (a subscription plan and rolling utilization windows such as `5h` and `7d`, normalized to integer used percentages and reset times), `antigravity-cli` (grouped rolling windows across model pools such as `Gemini Models` and `Claude and GPT models`, captured from official `agy usage --json`), `magpie` (the provider behind a Magpie Link's main model: its windows, its money balance, or both), or `none` (a kind with no quota source, reported `unsupported`). Quota is an optional capability of each kind's resolver.
_Owner_: `cli/internal/claude/quota.go` (`Quota`, `ParseUsagePayload`, `quotaKind`), `cli/internal/antigravity/quota.go` (`ProbeQuota`, `ParseUsagePayload`); Link readings in `cli/internal/claude/kind_magpie_link_quota.go` and `cli/internal/magpie/quota.go`; formatting in `mods/account-manager/core/quota-format.js`, `mods/account-manager/core/provider-quota.js`, and `mods/account-manager/core/magpie-link.js`; bridge in `mods/account-manager/core/shared-bridge.js`
_Avoid_: Usage balance, billing counter, token dump

**Switch Suggestion**:
The engine's advice, carried by `status` and `quota`, to move the Active Pointer when any window of its Account is at or above `90%` used: it names the launchable Account (never a hidden Magpie Link) whose most-used window is lowest, comparing only used-percentage windows (never a money balance) and, when a Harness reports distinct model groups, comparing candidates within the saturated group. It never acts by itself; only an explicit `use` switches. The user may dismiss it until that window resets.
_Owner_: `cli/internal/harness/suggestion.go` (`SuggestSwitch`, `SwitchThresholdPct`); banner and dismissals in `mods/account-manager/core/switch-suggestion.js`
_Avoid_: Recommendation, auto-switch, failover

**Live Session**:
A running Harness process on a Machine attributed to its owning Account through that Account's private session registry or isolated launch arguments.
_Owner_: `cli/internal/claude/sessions.go` (`DiscoverLiveSessions`), `cli/internal/antigravity/sessions.go` (`DiscoverLiveSessionsByAccount`)
_Avoid_: Active tab, open agent, background job

**Sign-in Terminal**:
An interactive Herdr terminal opened against a specific Managed Profile's isolated environment so the user can complete OAuth authentication directly inside Herdr.
_Owner_: `mods/account-manager/core/terminal-flows.js` (`planSignInLaunch`, `createTerminalFlows`)
_Avoid_: Login popup, auth modal, credential prompt
