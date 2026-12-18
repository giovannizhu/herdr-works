# Arbor

The unified tree workspace layout and sidebar work that organizes Herdr sessions under their real machine directory hierarchy and Git branches instead of separating spaces and agents. Repository-wide terms are defined in the root `GLOSSARY.md`.

## Language

**Arbor**:
The unified tree layout and sidebar work in this repository.
_Avoid_: Better Sidebar, Space-Agent list

**Workspace**:
A Git repository root or non-Git directory on a local or remote machine tracked persistently by Arbor across session closures ([ADR 0001](docs/adr/0001-persistent-workspace-registry.md)), anchoring its Git branches, live Sessions, and Session History. Unlike a Herdr space, a Workspace continues to exist when no terminals are running inside it.
_Avoid_: Space, tab group, repo card

**Workspace Accent**:
A compact per-Workspace color anchor that remains consistent for the same project across devices ([ADR 0003](docs/adr/0003-inherit-host-theme-and-reserve-color-for-attention.md), [ADR 0006](docs/adr/0006-cross-device-workspace-accent-identity-and-sync.md), [ADR 0013](docs/adr/0013-borderless-flush-focus-dock-and-single-pane-fusion.md))—rendered as a rounded color square beside the Workspace title paired with a subtle matching vertical spine along its expanded branches and Sessions in the sidebar (and along Inbox Needs-you prompt snippets), as a bottom-rail hierarchy on Focus Dock tabs (inset `4px` `2px`-tall soft bottom rail on untinted inactive tabs, rising to a full-width `2px`/`2.5px` `100%` saturated bottom bar on the focused tab, with zero leading dot and zero background tint/glow on dock tabs), and as a compact color square in Focus Dock Hover Cards, the MRU switcher, Inbox, Narrow Rail, Peek Window, and notification cards—linking project identity across regions without repeating project names or rendering letter avatars. Without the Arbor sidebar (standalone Arbor Peek), no Workspace Accent exists: notification cards and Peek Windows draw a neutral `muted` swatch instead (`NEUTRAL_ACCENT_KEY`).
_Owner_: `core/accent.js` (mirrored in arbor-sidebar, arbor-dock, arbor-toast)
_Avoid_: Space avatar, folder badge

**Accent Identity**:
The canonical, machine-free name of a project that its Workspace Accent derives from ([ADR 0006](docs/adr/0006-cross-device-workspace-accent-identity-and-sync.md)): the normalized Git `origin` remote (`github.com/owner/repo`), or `path:` plus the `~`-relative folder when there is no `origin`. Linked worktrees share their main Workspace's identity.
_Avoid_: Workspace key, folder hash

**Accent Override**:
A manually picked Workspace Accent stored as a timestamped `{ color, updatedAt }` record keyed by Accent Identity ([ADR 0006](docs/adr/0006-cross-device-workspace-accent-identity-and-sync.md)); the newest record wins, and resetting to `Auto` writes a `color: null` record so an older custom color cannot return.
_Avoid_: Custom color setting, accentColor

**Host Sidecar**:
Arbor's per-machine JSON file (`~/.config/herdr-core/herdr-works-arbor.json`) that every Herdr client attached to that machine reads, holding Arbor metadata that must follow the machine rather than one client ([ADR 0006](docs/adr/0006-cross-device-workspace-accent-identity-and-sync.md), [ADR 0007](docs/adr/0007-dual-layer-session-title-persistence.md)). Strictly client-local UI preferences such as Arbor's display `locale` never write to the Host Sidecar ([ADR 0008](docs/adr/0008-static-builtin-locale-catalogs.md)).
_Avoid_: Config file, cache file

**Dormant Workspace**:
A tracked Workspace that currently has zero live Sessions running and rests below active siblings in its directory group until a new Session starts or the user archives it ([ADR 0001](docs/adr/0001-persistent-workspace-registry.md)).
_Avoid_: Closed space, deleted project, dead folder

**Archived Workspace**:
A Workspace the user has explicitly hidden from the directory tree without deleting any files on disk, recoverable on demand. Archiving affects only that one Workspace and its own Sessions; Workspaces in descendant directories are independent and stay untouched.
_Avoid_: Deleted workspace, closed space

**Directory Group**:
A collapsible path-prefix node in the tree formed by compacting single-child intermediate filesystem directories so users see where Workspaces live without deep empty folder chains.
_Avoid_: Space folder, category

**Branch Group**:
A Git branch checkout (main checkout or linked worktree) belonging to a Workspace, rendered in multi-branch/worktree mode as a compact spine-mounted subtitle (`├─ ⎇ branch [· worktree]`) growing directly out of the Workspace's vertical spine with its live Sessions aligned beneath its branch glyph. Linked worktrees affiliate under their main repository's Workspace rather than appearing under their physical worktree storage path.
_Avoid_: Orphan worktree space

**Session**:
A tab-level unit of live interactive work mounted under a Workspace or Branch Group—containing either a single coding agent/plain terminal pane (with optional nested Child Terminals) or multiple Split Panes (marked by a leading split indicator when expanded or a split-count badge when collapsed, morphing in place to a fold chevron on hover)—unpinned Sessions are ordered by their Last State Change, and Sessions without one follow in tab order.
_Avoid_: Detached agent row

**Last State Change**:
The most recent moment, as recorded by herdr-core, that any agent in a Session changed its reported state. Every Herdr client sees the same value, so it orders Sessions identically on every device. Looking at a done agent does not count as a change. Plain-terminal Sessions, and agents on cores that omit the time, have none ([ADR 0018](docs/adr/0018-session-recency-uses-only-core-shared-state-change.md)).
_Avoid_: Last meaningful activity, recency, last active

**Order Hold**:
While the pointer rests on the Expanded Sidebar (or a sidebar menu, drag, or inline rename has carried it away), Sessions and Inbox items keep the order they are shown in; their status, titles, and ages still update, closed ones leave, and new ones join at the end. Pin changes apply at once. Once the hold lifts, or the window is inactive or hidden, they re-sort by Last State Change.
_Avoid_: Hover freeze, sort lock

**Split Pane**:
An individual live terminal or coding agent tile sharing a multi-pane Session, expanded by default beneath its parent Session in the sidebar (folded via the parent Session's leading split toggle) and independently focusable, renamable, re-splittable, swappable, or detachable back into its own standalone Session via quick detach or tear-off drag into the sidebar or Focus Dock.
_Avoid_: Split-agent-only child, sub-tab

**Child Terminal**:
A separate Herdr background terminal whose parent is the terminal that spawned it: the Session itself in a single-pane Session, or the specific Split Pane that launched it in a multi-pane Session (or another Child Terminal, for grandchildren). It nests beneath that parent in the sidebar, and its enclosing Session only aggregates the count when its parent is folded out of view—distinct from an agent CLI's internal in-process sub-agents, which run inside the parent Session itself. A Child Terminal without a pane of its own shows one title on every surface, its sidebar row and its Peek Window alike: its name or a telling live title, then its template, program name, or address, then the localized "Child terminal" label—never its parent Session's title.
_Owner_: `core/session-projection.js` (`headlessTerminalTitle`)
_Avoid_: In-process sub-agent, internal agent thread

**Inbox**:
The optional top attention section that surfaces every Session requiring user review—grouped into urgent blocked Sessions waiting on input, permission, or authentication (with a brief prompt summary) above unseen finished Sessions (as compact single-line titles). Marking an item as read removes only that item from the Inbox and every attention count (Dock badge, window title, `needs you`) until the Session's state changes again; its status everywhere else is untouched.
_Avoid_: Notification history, toast log

**Mark as read**:
Acknowledging one `Needs you` or `Done` Session without handling it. The mark records the Session's state stamp (`changed_at`, else the lead agent's `seq`) and holds until that stamp changes. Every attention count decides read / unread through the owner: the Inbox, the Session menu, the Narrow Rail, the Dock badge, the window title, and the `global.agents` detector's `needs you` count.
_Owner_: `core/session-read.js` (mirrored in arbor-sidebar, arbor-pane, arbor-status)
_Avoid_: Dismiss, acknowledge, seen flag

**To-Do**:
An optional, self-hiding personal follow-up queue of live Sessions placed between the Inbox and the Workspace tree—orthogonal to Inbox, Mark as read, Agent Status, and Pinned Items ([ADR 0016](docs/adr/0016-orthogonal-todo-queue-over-manual-unread.md)). Users add or remove a Session manually via right-click or drag, and an entry clears automatically once its agent's status progresses (entering `working` or a new turn from `idle`/`done`, leaving `blocked`, or ending a `working` turn—never merely from viewing a `done` Session into `idle`) or when the Session closes, keeping To-Do distinct from a permanent Pinned Item.
_Owner_: `mods/arbor-sidebar/core/session-todo.js` (membership predicates in `core/todo-membership.js`, mirrored in arbor-sidebar, arbor-dock, arbor-pane)
_Avoid_: Unread workspace, manual unread, reminder pin

**Focus Dock**:
The cross-directory attention bar above the terminal area ([ADR 0002](docs/adr/0002-decouple-spatial-tree-and-focus-dock.md), [ADR 0013](docs/adr/0013-borderless-flush-focus-dock-and-single-pane-fusion.md)) rendered as full-height, borderless flush tabs (`38px` Single-Row, M1 full-width `38 / 70 / 102px` Multi-Row where Row 1 shares width with `< >` and `Files / Changes`, Rows 2+ span full dock width, and rows with `>= 3` tabs fill edge-to-edge right up to `+`) using pure Variant A Bottom-Rail Hierarchy (untinted `chrome` surface with inset `4px` `2px` soft Workspace Accent bottom rail on inactive tabs, seamless `theme().background` + full-width `100%` bottom bar on the focused tab, zero leading dot and zero background tint/glow), a zero-jitter trailing status/`×` slot, and a leading `< >` Session navigation cluster (Back/Forward history, right-click recent-session popup, and MRU Quick-Switcher)—holding manually ordered Pinned Items on the left and Dock Tabs on the right, followed by a quiet strip-end `+` quick-launch button.
_Avoid_: Space tab bar, breadcrumb bar

**Recent Session**:
A recently visited live Session surfaced in recency order through the Focus Dock's `< >` Back/Forward history cluster, right-click recent-session popup, and centered MRU Quick-Switcher (legacy persisted `dockRightZone: "recent"` settings normalize silently to Dock Tabs).
_Avoid_: Auto-surfaced working tab, history log

**Dock Tab**:
An unpinned live Session the user has visited that stays in the right zone of the Focus Dock until the user closes the tab or the Session ends, never rolling off on its own. Closing a Dock Tab removes only the tab; the Session keeps running.
_Avoid_: Recent Session, editor tab, closing a session

**Pinned Item**:
A Workspace, Branch Group, or Session the user has pinned. There is one shared, manually ordered pin list: Pinned Items lead the Focus Dock, and in the sidebar each one rises to the top of its own parent (a Directory Group, Workspace, or Branch Group) without leaving the directory tree. A Pinned Item keeps its position until the user drags it or unpins it; activity never reorders it ([ADR 0009](docs/adr/0009-sidebar-pins-rise-within-their-parent.md)).
_Avoid_: Favorite, starred tab, pinned section

**Pin Slot**:
The drop target a parent shows on the edge of its pinned zone while one of its rows is being dragged in the sidebar. It says what dropping there does: pin an unpinned row, or unpin a Pinned Item. In the Focus Dock, a Pin Slot is the index between Pinned Items where a drop lands; the Drag Runtime alone hit-tests it, with one pin/Recent boundary for sidebar, pane and dock drags.
_Avoid_: Drop zone, pin area

**Session History**:
The per-Workspace record of past agent Sessions that enables inspecting prior work, renaming past conversations, and directly resuming supported agents in the same Workspace.
_Avoid_: Terminal scrollback

**Title Override**:
A user-chosen Session or Session History name stored as a last-write-wins `{ title, updatedAt }` record on the machine that runs the agent ([ADR 0007](docs/adr/0007-dual-layer-session-title-persistence.md)), where an empty title is a reset back to the automatic title.
_Avoid_: Nickname, local label

**Native Title Write-through**:
Copying a Title Override into the agent CLI's own title store (Claude Code transcript, Codex session index, Antigravity annotation) so `--resume` pickers show it ([ADR 0007](docs/adr/0007-dual-layer-session-title-persistence.md)); done only when the agent conversation is identified with certainty.
_Avoid_: Transcript patching, SQLite rename

**In-App Toast**:
A transient notification card in Arbor's bottom-right floating stack that surfaces Session attention, remote login, and general alerts while supporting click-to-focus, opening a Peek Window, hover-pause, and auto-expiry. A terminal whose Peek Window is already open never raises an In-App Toast of any kind: the Peek Window already shows that state, while the Inbox and any System Notification still record the event.
_Avoid_: Desktop popup, system alert

**System Notification**:
An additive native operating-system notification (macOS Notification Center or Windows Action Center) dispatched for the same events as an In-App Toast (including events whose toast is withheld because a Peek Window is open) when the Herdr window is unfocused ([ADR 0015](docs/adr/0015-unfocused-system-notifications-via-platform-exec.md)).
_Avoid_: In-app toast, OS popup, system dialog

**Notification Target**:
What one notification event resolves to against one host snapshot: its kind (Session, machine login, alert, preview, or collapse-peek), the Session's Workspace (key, name, accent key), machine, Session title, terminal/pane/tab ids and Agent Status, and its worthiness `{ inApp, system }`. In-App Toast shows every event; a System Notification needs a worthy kind (Session Needs you or Done, machine login, warning or error alert) and an inactive window ([ADR 0015](docs/adr/0015-unfocused-system-notifications-via-platform-exec.md)). The In-App Toast, the Peek Window it opens, and the System Notification all read this one resolution, so they name the same Workspace and Session; System Notification only delivers.
_Owner_: `mods/arbor-toast/core/toast-model.js` (`buildHostSnapshot`, `resolveNotificationTarget`, `resolveSessionTarget`, `NOTIFICATION_WORTHINESS`)
_Avoid_: Toast target, notify filter

**Peek Window**:
A persistent, draggable floating Picture-in-Picture card ([ADR 0005](docs/adr/0005-native-pip-peek-window-over-modal-and-text-polling.md), [ADR 0010](docs/adr/0010-transcript-fed-quick-reply-peek-body.md)) opened per terminal from a notification card or launched on a headless Child Terminal—allowing multiple sessions to float simultaneously in cascaded positions—combining a Workspace-anchored header (with Focus or Promote-to-Session, Collapse-to-Toast, and Close controls) and a quick-reply body: the user's last prompt, then what the agent said, is doing, or asks about, with a one-line reply box beneath, so users can follow and answer a Session without leaving their active Workspace. It is a toast grown into a window, not a second terminal. Its body always keeps the newest output in view (following the bottom until the user scrolls back), and a blocked menu's choices are all visible at once, never hidden behind a scroll. It closes itself when its terminal ends.
_Avoid_: Peek Card, modal preview, text-polling preview, Hover Peek

**Canopy**:
The configurable top-and-bottom telemetry bar subsystem in Arbor ([ADR 0004](docs/adr/0004-in-memory-telemetry-hub-and-static-canopy-chips.md), [ADR 0014](docs/adr/0014-demand-gated-account-usage-telemetry.md))—comprising the per-pane header and window-wide footer—where users select and order read-only machine, Session, and opt-in Account Usage metrics in the Bars & Detectors composer. The composer is `arbor-status`'s Settings Extension tab in Arbor Settings ([ADR 0019](docs/adr/0019-canopy-store-and-composer-owned-by-arbor-status.md)); its edits go only to the Canopy Store. Without the Arbor sidebar, the same composer opens as a standalone dialog from the palette entry "Canopy: Customize Bars" or from the **Composer Gear** the Status Bar draws at its far right whenever the shown layout mounts no `arbor-sidebar`; Arbor's own Status Bar draws no gear. Standalone, the composer renders in English, because only Arbor Settings publishes a display language.
_Owner_: `mods/arbor-status/settings-canopy.js` (composer view), with `composer-view.js` (embedded body, standalone dialog chrome, Composer Gear), `core/status-role.js` (which surface a copy renders; whether the gear shows), `core/canopy-composer.js` (pure composer model) and `core/canopy-composer-actions.js` (store-backed edits), all in arbor-status
_Avoid_: Vitals bar, custom statusline wrapper

**Canopy Store**:
The one owner of Canopy settings ([ADR 0019](docs/adr/0019-canopy-store-and-composer-owned-by-arbor-status.md)): which chips each bar shows and in what order, the pane header's position and reveal, Status Bar visibility, and the system toggles. It persists them to `canopy.json` in Arbor's data folder and publishes them as `herdr-works.arbor.canopy`, only when the payload changed. Every Canopy reader (sidebar, pane header, Status Bar) hydrates its own copy: it adopts the published value if there is one, otherwise shows defaults, reads the file, and publishes; it accepts no edit before that read completes. Only the composer in arbor-status edits it, and writes each burst of edits once it settles and again when the composer closes. When `canopy.json` is missing, the store seeds it once from the legacy `canopy` field of Arbor Settings' `settings.json`, which Arbor Settings keeps verbatim and never adds. Last write wins. The store also owns **Canopy layout sync**: an edit to the pane header, Status Bar visibility, a preset, or Reset Defaults brings the live layout in line through diff-guarded commands, and once per window the first reader to hydrate reconciles the layout with the stored settings. Layout sync touches only nodes Canopy owns: the tab block's pane header while it is absent or mounts `arbor-pane`, the root `movable` flag while Canopy owns that header and the layout mounts `arbor-dock` (`false` exactly while the header shows and drags panes, per the pane-drag rule in `core/layout-mounts.js`), and the `status` node only when it mounts `arbor-status`.
_Owner_: `core/canopy-store.js`, layout planning in `core/canopy-layout.js` (both mirrored in arbor-sidebar, arbor-pane, arbor-status)
_Avoid_: Canopy settings in Arbor Settings, settings.json canopy

**Telemetry Chip**:
An atomic, read-only unit of machine hardware, Session runtime, or opt-in Account Usage state (such as `Context Meter`, `Model & Effort`, `Account Usage`, `Account Usage Summary`, `Machine CPU & RAM`, `Machine Disk`, or `Machine Net`) that can be toggled and ordered independently inside a Canopy bar zone and collapses silently when inapplicable ([ADR 0004](docs/adr/0004-in-memory-telemetry-hub-and-static-canopy-chips.md), [ADR 0014](docs/adr/0014-demand-gated-account-usage-telemetry.md)). Which Telemetry Hub collector feeds each chip, and whether a chip is placed on a visible bar, is decided only by the owner; the Telemetry Hub runs and pauses its probe adapters from that answer.
_Owner_: `core/canopy-schema.js` (`DETECTOR_COLLECTORS`, `chipPlacements`, `isAnyChipPlaced`; mirrored in arbor-sidebar, arbor-pane, arbor-status); the composer's chip catalog and tray live in arbor-status's `core/canopy-composer.js`
_Avoid_: Interactive widget, status plugin

**Telemetry Hub**:
The one VM-wide in-memory owner of Canopy telemetry ([ADR 0004](docs/adr/0004-in-memory-telemetry-hub-and-static-canopy-chips.md)). It holds versioned **probe adapters** (id, version, fed detector, cadence, probe) and alone decides when each runs: only while a chip it feeds is placed and the window is visible. Each Canopy mod attaches once and gets a detach; whichever mod attached first, detaching one keeps telemetry running for the rest, and a newer adapter version replaces a stale one.
_Owner_: `core/telemetry-hub.js` (lifecycle), `core/canopy-telemetry.js` (probe adapter catalog and the per-mod attach), mirrored in arbor-pane and arbor-status
_Avoid_: Collector singleton, per-mod poller

**Account Usage**:
Opt-in, demand-gated read-only coding-agent subscription quota telemetry (`pane.quota` and `global.quota`, plus the anchored Account Usage popup) normalized to a unified **used-%** scale (`5h`, `7d`, etc.) across Claude Code, Antigravity, and Codex on the active local or remote machine ([ADR 0014](docs/adr/0014-demand-gated-account-usage-telemetry.md)). Both chips default to off so zero credentials are read and zero network calls run until the user enables a chip or triggers a refresh.
_Avoid_: Billing meter, token balance, quota scraper

**Account Bridge**:
Arbor's optional, read-only use of the state an account manager mod publishes to `shared("herdr-works.account-manager.state")`. When it lists a pane's agent process under one of several Accounts, the pane header's identity chip shows that Account's label (the Default Account through Arbor's own catalog); when its Default Account quota reading is `ok` and under 4 minutes old, Account Usage shows it instead of probing the same credentials again, and Refresh always probes. Readers key only on labels and owning Account ids, never on Account kind names. With the state absent, malformed, or stale, Arbor behaves exactly as without it. The shared state is only a fast path: the session locator also reports which Account's session registry holds a live Claude Code process (only for a profile folder carrying the account manager's `profile.json` ownership marker, under the account manager's profiles root), so the badge and **Account Restart** work while the account manager's panel is closed. While the shared state covers a machine, an owner it does not list is never badged.
_Owner_: `mods/arbor-pane/core/account-bridge.js` (mirrored in `arbor-status` and `arbor-sidebar`)
_Avoid_: Account Manager dependency, account lookup

**Account Restart**:
With an account manager on a Session's machine, the Session menu's (Sidebar or Focus Dock) `Restart agent` relaunches the agent through the host executable's explicit per-Account launch (`herdr-accounts run --harness <harness> <account> -- <resume args>`) under the Account the session ran under, even after the Active Pointer moved; `Restart with account ▸` relaunches it under a chosen launchable Account. Before ending the agent, the host executable checks on that machine that the relaunch would proceed (`run --check`); when the session's own Account is gone, cannot be told, or is refused, the menu explains it and asks for a choice before ending anything; it never falls back silently. An agent started through a custom resume runner restarts with the plain resume command. Without an account manager, `Restart agent` types the plain resume command.
_Owner_: `mods/arbor-sidebar/core/account-restart.js`
_Avoid_: Account switch, re-login

**Narrow Rail**:
The collapsed sidebar strip that exposes uncollapsed Inbox items, Workspace-bracketed live Sessions, and quick-launch `+` actions for direct one-click operation without letter avatars; hovering a puck names its Session and nothing more.
_Avoid_: Collapsed avatar strip, mini sidebar

**Sidebar Chrome**:
The sidebar's expanded, Narrow Rail, or hidden state and its remembered expanded width, as driven by the `sidebar_button` layout option ([ADR 0012](docs/adr/0012-native-layout-options-and-arbor-settings-boundary.md)). The owner holds the widths and thresholds once (`272px` default, Narrow Rail below `160px`, `180px` minimum restore, `76px` windowed macOS / `48px` otherwise rail), remembers only expanded widths at or above `160px`, and keeps the previous `sidebar_button` mode in one VM-wide singleton: the first mod to observe a mode change carries it out and the other finds nothing left to do. The sidebar's toggle and the Focus Dock's restore button both plan through it.
_Owner_: `core/sidebar-chrome.js` (mirrored in arbor-sidebar, arbor-dock)
_Avoid_: Sidebar mode, collapse state

**Quick Switcher**:
Arbor's cross-machine search palette for jumping directly to any Active or Dormant Workspace, Branch Group, live Session, or filesystem path.
_Avoid_: Built-in space picker

**Folder Navigator**:
Arbor's cross-machine directory browser for exploring existing project folders on any local or remote machine, creating new project directories, and opening them as Workspaces.
_Avoid_: Local-only OS folder dialog

**Landing Action**:
What confirming a Quick Switcher or Folder Navigator target does: `Start Primary Agent` (`Enter`, a plain terminal when no coding agent is installed, or focus for a live target), `Open Terminal` (`Alt+Enter`), or `Add to Sidebar Only` (`Cmd/Ctrl+Enter`, registering a Dormant Workspace; on a Dormant Workspace in Quick Switcher it reveals and highlights that Workspace in the sidebar instead). It always focuses or opens a Workspace and never changes a running terminal's working directory.
_Avoid_: Open folder, cd into

**Locale Catalog**:
A GPUI-free built-in ES module (`core/locales/{en,zh-CN,zh-TW,ja,ko,es,fr,de}.js`) mirrored byte-for-byte across all five Arbor mods that maps every Arbor-authored UI key to canonical English or a built-in translation with safe `en` fallback ([ADR 0008](docs/adr/0008-static-builtin-locale-catalogs.md)). Users pick their active locale from the scalable `Endonym + code` Language Select dropdown in `Arbor Settings -> General`, persisted strictly in client-local `${appHome()}/data/herdr-works/arbor/settings.json` and broadcast live via `shared("herdr-works.arbor.settings")`.
_Avoid_: External language pack, runtime JSON locale file

**Agent Status**:
The status an agent terminal shows on every Arbor surface: one of `blocked` (Needs you), `working`, `done`, `idle`, or `ended`. A raw Herdr `error` is `blocked`; any status Herdr does not define is `idle`. Urgency ranks `blocked > done > working > idle > ended`, and each status names one theme token (`blocked`, `working`, `done`, `muted` for idle, `dim` for ended), never a colour. A live agent is one that is `working` or `blocked`; Confirm Guard asks Agent Status, never its own set. The Peek Window's transcript correction (`herdr-works.arbor.peekFeedStatus`, Peek its only writer) wins for its terminal while its entry exists. A `done` whose Session is marked as read (decided by `core/session-read.js`) shows as `idle`; `blocked` keeps its Mark-as-read semantics. The sidebar, Focus Dock, Quick Switcher, toasts, Peek, the pane header and the status bar never normalize, rank, or colour a status any other way.
_Owner_: `core/agent-status.js` (mirrored in all five Arbor mods)
_Avoid_: Status tier helper, status colour map

**Session Projection**:
The single GPUI-free rule set (`core/session-projection.js`, mirrored byte-for-byte into every mod that displays a Session) that turns a Herdr tab plus its panes into what Arbor shows for one Session: lead pane, displayed title (Title Override first, then a telling live title, then the program name), status, Split Panes, and whether the displayed title is generic (`genericTitle`: a shell token followed only by flags, `(login)`, sizes, paths, or `user@host`, such as `zsh -l` or `bash (login)`). The sidebar, Focus Dock, and Toast must never derive a Session title, or judge whether it is generic, any other way.
_Owner_: `core/session-projection.js`
_Avoid_: Title helper, tab label logic

**Drag Runtime**:
The mirrored drag module (`core/pane-drag.js`) behind which one pointer gesture — threshold, ambient-window viewport sampling, hit-testing, drop preview, and the commit-or-handoff decision — is owned end to end. Each participating mod only registers its region and renders the preview it is handed; only the Drag Runtime produces a `herdr-works.arbor.dragCommit` payload.
_Owner_: `core/pane-drag.js`
_Avoid_: Drag helper, drag adapter per mod

**Pane-Drag Rule**:
Which of two paths moves a pane: the Arbor pane header's own drag while the layout shows `arbor-dock` (the mod that executes handed-off drops), otherwise Herdr's own top-center grip. The Drag Runtime and Canopy layout sync read the same rule, so exactly one path is live: layout sync sets root `movable: false` only while the header shows and drags panes, and touches `movable` only on a layout that mounts `arbor-dock`.
_Owner_: `core/layout-mounts.js` (mirrored in arbor-sidebar, arbor-dock, arbor-pane, arbor-status)
_Avoid_: Drop executor check, grip toggle

**Pin Store**:
The one owner of Pinned Items and Pin Slots: it reads, applies pin operations (pin, unpin, move to slot, reconcile after merge, promote a Recent Session), persists through the Workspace registry, and broadcasts `herdr-works.arbor.pins`. No other module writes that key. Only the sidebar's Pin Store persists; the dock's keeps its changes live until the sidebar adopts them ([ADR 0011](docs/adr/0011-pins-persist-only-through-the-workspace-registry.md)).
_Owner_: `core/pin-store.js`
_Avoid_: Pin list, pinnedOrder writer

**Confirm Guard**:
The two-step inline confirmation every destructive Arbor click goes through. Callers name a target, never a boolean: an agent-close target (Session and Split Pane `×`, the pane header `×`) is guarded exactly while Agent Status calls the agent live (`working` or `blocked`, including a raw `error`); an always-guarded target (Archived Workspace `Forget`, Canopy `Reset Defaults`) always is. The first click arms it (`End?` / `Confirm?`), a second click on the same target confirms. It owns its one pending reset through a timer port the view hands it once, and disarms (cancelling that reset) after `3.5s`, on hover leave or entry into another target, and when an armed target stops being guarded. It also declares the End? pill geometry (`42×20px`, two trailing slots plus their gap) both close surfaces draw.
_Owner_: `core/confirm-guard.js` (mirrored in arbor-sidebar, arbor-pane, arbor-status; arbor-status's copy guards the composer's `Reset Defaults`)
_Avoid_: Close confirm copy, per-surface confirm timer, close-guard predicate

**Agent Transcript Adapter**:
One per supported coding-agent program (Claude Code, Codex, Antigravity), satisfying one interface to locate a Session's transcript on its machine, read its turns, derive history entries and titles, discover recent Sessions, recognise a resume id in a launch argv, and write a Title Override back to the agent's own title store. Two operations are optional, and an adapter that lacks one reports it unsupported instead of callers naming programs: reading Session telemetry from a located transcript tail (Claude Code, Antigravity; not Codex) and tailing a machine's newest transcript (Codex, for the Account Usage rollout fallback). Session History, the Peek Window, the session and Account Usage probe adapters, and Title Override write-through reach agent files only through these adapters. The module exposes only the adapter lookup, native-session discovery, the agent-key normaliser and the program-key list; locate scripts, SQL, path encoding and parsers stay private, and generic helpers live in modules named for what they do (`core/platform-time.js`, `core/path-title.js`, the Peek Window's prompt cap in `core/peek-spec.js`).
_Owner_: `core/agent-transcripts.js` (mirrored in arbor-sidebar, arbor-toast, arbor-pane, arbor-status)
_Avoid_: Transcript parser, per-agent if-chain

**Workspace Projection**:
The GPUI-free module that turns live Herdr spaces, the Workspace registry, and machine homes into the sidebar tree of Workspaces, Directory Groups, Branch Groups, linked-worktree affiliation, and Dormant Workspaces, independent of the sidebar controller's UI state.
_Avoid_: Tree builder, controller tree logic

**Trailing Column**:
The right-hand column every sidebar tree row ends in (Directory Group, Workspace, Dormant Workspace, Branch Group, Session, Split Pane, Child Terminal): fixed slots for pin, status, `+`, count, and `×`, so those cells line up vertically across row kinds and hover states. Slot size, gap, row right padding, chevron slot, and tree indent come only from the owner.
_Owner_: `mods/arbor-sidebar/core/row-geometry.js`
_Avoid_: Action strip, row buttons

**Pane Style**:
How the terminal panes and the Files/Changes panel sit inside the work area, chosen in Settings > Look ([ADR 0012](docs/adr/0012-native-layout-options-and-arbor-settings-boundary.md)): rounded cards separated by a gap (`4` / `8` / `12`), rounded and gapless (`Off`), or **Flush**: square-cornered panes that fill the work area edge to edge with only hairline dividers between splits.
_Avoid_: Pane gaps (the setting's old label), full-bleed, borderless mode

**Visual Scale**:
The one set of type, radius, and spacing steps every Arbor surface draws with: type `TYPE.xs/sm/md/lg` (`10.5 / 11.5 / 12.5 / 14px`), radius `RADIUS.sm/md/lg/pill` (`4 / 6 / 8px` and a full pill), and spacing `SPACE.s1..s8` on a `2px` grid (`2 / 4 / 6 / 8 / 12 / 16px`), plus the two shared inks: `readyInk` (the ready or connected green, light/dark aware) and `disabledInk` (the only disabled-text color). A value that encodes a layout contract (row height, dock height, reserved slot size, square accent swatch, native Peek Window frame corner) is a named geometry constant instead, never a scale step.
_Owner_: `core/scale.js` (mirrored byte-for-byte into all five mods)
_Avoid_: Magic number, ad-hoc font size, dim plus opacity for disabled text

**Settings Extension**:
An optional tab contributed to Arbor Settings by an installed companion mod that declares an `arborSettings` manifest block in its `mod.json` ([ADR 0017](docs/adr/0017-manifest-declared-settings-extensions.md)). Arbor discovers extensions generically on open and mounts the active extension's view inline inside the Arbor Settings dialog without knowing what the extension does. Arbor's own Bars & Detectors tab is one: `arbor-status` declares `canopy-composer` at order `0`, so it follows General and Shortcuts; the retired tab ids `canopy` and `bars` stay reserved and open it ([ADR 0019](docs/adr/0019-canopy-store-and-composer-owned-by-arbor-status.md)).
_Owner_: `mods/arbor-sidebar/core/settings-extensions.js`
_Avoid_: Settings plugin, hardcoded tab
