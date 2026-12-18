<p align="center">
  <picture>
    <source media="(prefers-color-scheme: light)" srcset="docs/media/hero-light.png">
    <img src="docs/media/hero-dark.png" alt="Arbor, the main layout in herdr-works: agents and terminals filed in a tree by folder, repository, and branch on the left, a coding agent at work in the center, and a Peek Window in front asking to allow npm publish --dry-run." width="100%">
  </picture>
</p>

<h1 align="center">herdr-works</h1>

<p align="center">
  Layouts and mods for <a href="https://herdr.dev">Herdr</a>, built for daily use and written to be read.<br>
  Each work installs on its own, runs as native GPUI in plain JavaScript, and discloses every command it runs.
</p>

<p align="center">
  <b>English</b> · <a href="README.zh-CN.md">简体中文</a>
</p>

<p align="center">
  <a href="#works">Works</a> ·
  <a href="#arbor">Arbor</a> ·
  <a href="#companion-and-standalone-works">More works</a> ·
  <a href="#install">Install</a> ·
  <a href="#how-every-work-is-built">How they are built</a> ·
  <a href="LICENSE">MIT</a>
</p>

---

## Works

| Work | Kind | What it does |
| :--- | :--- | :--- |
| [**Arbor**](arbor/RECIPE.md) | Layout, 5 mods, suggested keys | One workspace for running many coding agents across machines: a directory and worktree tree, To-Do follow-up queue, Focus Dock, transcript-fed Peek Windows, composable Canopy telemetry, extensible Settings, and one-click session resume. |
| [**Arbor Peek**](arbor-peek/RECIPE.md) | Standalone mod (`arbor-toast`) | Arbor's session toasts, live answerable Peek Windows, and silent desktop notifications packaged for any Herdr layout. |
| [**Arbor Canopy**](arbor-canopy/RECIPE.md) | Standalone mods (`arbor-pane`, `arbor-status`) | Arbor's 18-chip pane header and bottom status bar with shared telemetry, opt-in Account Usage, and its standalone bar composer for any Herdr layout. |
| [**Account Manager**](account-manager/RECIPE.md) | Mod + Go executable | Switch isolated Claude Code and Antigravity (`agy`) accounts across local and remote machines without touching `~/.claude` or `~/.gemini/antigravity-cli`, compare quota snapshots, route launches, and restart Arbor sessions under their own account. Ships `herdr-accounts`. |
| [**Agy Auto Resume**](agy-auto-resume/RECIPE.md) | Mod + Go Host Daemon | Watches Antigravity (`agy`) sessions on local and remote hosts via Stop Hooks and automatically sends `continue` after quota or rate-limit windows reset, even while your laptop sleeps or Herdr is closed. Ships `herdr-agy-resume`. |
| [**Status Bar Editor**](status-bar-editor/RECIPE.md) | Standalone workbench mod | Visual drag-and-drop editor with live resizable ANSI preview, diff-confirmed Apply, backups, and shared Snapshots for global Claude Code, Antigravity, Codex, and Pi status bars across local and remote SSH machines. |
| [**Translate**](translate/RECIPE.md) | Floating mod, suggested keys | Row-aligned terminal translation Loupe over the focused agent: reads prose in your language while keeping code, diffs, and paths untouched, translates replies back to English, and answers permission menus in place using your own Google Cloud credentials. |
| [**Voice**](voice/RECIPE.md) | Floating & settings mods, suggested keys | Local, private speech dictation into coding agents on macOS via `whisper.cpp`: live Preview while you talk, pause-to-paste segments without touching clipboard history, one-click setup, and a built-in model manager. |

Each work lives in its own folder and installs independently. Works with an Arbor Settings tab (`Account Manager`, `Agy Auto Resume`, `Status Bar Editor`, and `Voice`) also embed automatically inside **Arbor Settings** when Arbor is installed.

## Arbor

**A calm workspace for running many coding agents at once.**

Ten agents across three machines turn a flat tab bar into noise and scatter context across separate lists. Arbor replaces Herdr's sidebar, tab bar, pane header, footer, and toasts with five coordinated mods that share one model of where your code lives and which agent needs you.

| What breaks at scale | How Arbor solves it |
| :--- | :--- |
| Spaces and agents sit in separate lists, and closing the last terminal deletes the space | **One spatial tree** (`Machine › folder › repository › branch › session`) keeps repositories in place as zero-process Dormant Workspaces with full resume history. |
| Jumping between active tasks across repos means hunting through folders | **A decoupled Focus Dock** on top holds only your pinned items and visited tabs across every project and machine, with `< >` history, previous-session ping-pong, and an MRU switcher. |
| Checking a blocked agent means switching context or squinting at a cramped terminal modal | **Transcript-fed Peek Windows** show your last prompt, numbered permission choices (`1–9`, `Enter`, `Esc`), or the finished Markdown reply, with a one-line reply box right below. |
| Separate status lines, badges, and alerts compete for attention with conflicting colors | **Four consistent states** (`Needs you`, `Working`, `Done`, `Idle`) look identical on every surface; color is spent only on attention and one project accent per Git repository. |
| Multiple panes duplicate hardware probes or read credentials behind your back | **Canopy** puts 18 composable chips behind one shared Telemetry Hub: unplaced chips run no probes, hidden windows pause polling, and Account Usage is off by default (zero network calls). |
| Busy agents get closed by mistake, and renamed sessions vanish on restart | **Two-step `End?` guards** protect live agents everywhere, archiving lists active agents before closing, `Restart agent` resumes in place, and renames persist on the host and in agent history. |

### Spatial tree on the left, Focus Dock on top

Arbor separates **where code lives** (the left tree, which never moves a project out of its folder) from **what you are working on now** (the top Focus Dock, which follows you across directories and machines).

- **Filesystem and worktree hierarchy.** Sessions file under `Machine › folder › repository › branch` on local and remote hosts. Linked Git worktrees group under their main repository instead of scattering by worktree path, and single-child directory chains fold into one line (like `~/work/platform/`).
- **Zero-process Dormant Workspaces.** Closing every terminal in a repository leaves it dimmed in the tree at zero background process cost, ready to relaunch in one click or resume past conversations. Archiving hides a Workspace without touching files on disk.
- **Split Panes and Child Terminals visible in place.** Multi-pane sessions expand by default so every pane is individually focusable, renamable, or detachable. Background Child Terminals nest under the pane that started them.
- **Focus Dock, single-row or multi-row.** Pinned Workspaces, Branch Groups, and Sessions lead the dock (and rise to the top of their own parent in the tree without leaving it); visited Dock Tabs stay on the right until you close them, and closing a tab never stops the session. Switch between a wheel-pannable single row and full-width multi-row packing (up to 3 rows). Multi-pane tabs show per-pane status dots (`● ● ●`) and split-aware hover cards to jump to or detach any pane directly.
- **Fast movement across every machine.** Move with browser-style `< >` Back/Forward history, one-key previous-session ping-pong, an MRU switcher, a `Needs you`-first **Quick Switcher**, and a cross-machine **Folder Navigator** that browses and creates folders on local or remote hosts.
- **Narrow Rail or hidden sidebar.** Drag the sidebar below `160 px` to collapse it into a strip of one-click session buttons grouped by project accent bracket, or set Herdr's `Settings > Look` sidebar option to hide it with a restore button in the Focus Dock.

<p align="center">
  <img src="docs/media/quick-switcher.png" alt="Arbor's spatial directory tree and Focus Dock behind the Quick Switcher dialog, which ranks agents needing attention first above Workspaces and Sessions, with a Folder Navigator tab beside it." width="100%">
</p>

### Attention and Peek Windows

- **One attention language everywhere.** `Needs you`, `Working`, `Done`, and `Idle` use the same glyphs and theme tokens in the tree, Inbox, Narrow Rail, Focus Dock, pane header, status bar, toasts, and macOS Dock badge or window title. Steady chrome stays neutral so alerts stand out immediately.
- **Inbox with Mark as read, plus a self-hiding To-Do queue.** An optional Inbox at the top of the tree lists blocked agents (with what they asked) above unseen finished sessions; marking an item as read clears it from every counter until its state changes again. Alongside it, an orthogonal **To-Do** section holds sessions you queue for follow-up (via right-click menu or drag-and-drop in the tree, Focus Dock, or Narrow Rail), stays hidden when empty, and auto-clears as an agent moves forward or closes.
- **In-App Toasts and silent System Notifications.** Arbor stacks notification cards in the bottom-right corner with click-to-focus, hover-pause, and one-click Peek. When Herdr is unfocused, high-signal events also mirror silently to macOS Notification Center (with click-to-focus when `terminal-notifier` is installed, and zero-install `osascript` fallback) and Windows or WSL Action Center, keeping Herdr's native `Settings > Alerts` as the sole sound source. Toggle or test delivery in Settings.
- **Transcript-fed Peek Windows.** Instead of shrinking a full TUI into a cramped box, each Peek Window reads the agent's transcript (Claude Code JSONL, Codex rollouts, Antigravity transcripts, or a cleaned screen tail for other programs) and renders your last prompt, the active tool or held permission menu, or the finished reply as selectable Markdown. Answer prompts with `1–9`, `Enter`, or `Esc`, or type an instruction in the reply box below without leaving your current workspace. Multiple Peek Windows float side by side, resize automatically to keep choices visible, suppress duplicate toasts for that terminal while open, and close themselves when the terminal ends. Headless Child Terminals also open in Peek with one-click promote to a full session.

<p align="center">
  <img src="arbor/docs/media/peek.gif" alt="An agent in another workspace asks for permission. A toast appears in the corner, Peek opens the agent's prompt in a floating window, and choosing Yes sends the agent back to work without leaving the current session." width="100%">
</p>

### Resume, rename, restart, and arrange

- **Session History per Workspace.** Right-click any active or dormant Workspace to browse its past Claude Code, Codex, and Antigravity conversations with branch and age. One click runs `claude --resume`, `codex resume`, or `agy --resume` in that folder.
- **Restart agent in place (with Account attribution).** From the Session menu, `Restart agent` sends `SIGTERM` to the foreground agent and resumes the same conversation inside the same shell, keeping your tab, split panes, pins, and title intact. When [Account Manager](account-manager/RECIPE.md) is installed on that machine, Claude Code sessions restart under their own attributed Account even after you switch the active account, with a `Restart with account ▸` submenu to pick another.
- **Names that survive everywhere.** Double-click any Session, Split Pane, or history entry to rename it. The name saves on the machine running the agent (so every Herdr window attached to that `herdr-core` stays in sync) and writes through into the agent's own title store when the conversation id is certain, so `--resume` pickers display it too.
- **Cross-region drag and drop.** Drag a Session or Split Pane from the Focus Dock, tree, or any pane header onto a pane edge to split 4 ways, onto the center to switch or swap, onto `Pinned Items` to pin at an exact slot, or out into the sidebar or Focus Dock to detach a split pane into its own session. Escape or right-click cancels. Every pane header also includes a contextual **+ New** button for that pane's Workspace, plus split right, split down, zoom, and close.
- **Live-agent safety guards.** Clicking `×` on a `Working` or `Needs you` row in the sidebar or pane header arms an inline two-step `End?` pill instead of stopping the agent on one click; archiving a Workspace with active agents lists the running or waiting sessions and asks before closing.

<p align="center">
  <img src="docs/media/drag-split.png" alt="Dragging the cargo test tab from the Focus Dock over an active Claude Code pane reveals Arbor's five-zone split guide (Split Top, Split Left, Switch to Session, Split Right highlighted, and Split Bottom)." width="100%">
</p>

### Canopy: composable telemetry bars

The pane header and bottom status bar are built from **18 Telemetry Chips**, each placeable on either bar or both:

| Per pane (10) | Per window (8) |
| :--- | :--- |
| Program and title, Git branch with dirty mark, working folder, model and effort, context use, turn and elapsed time, tokens and estimated cost, process CPU and memory, agent status, account usage | Machine host (click for Multi-Machine Summary), CPU and RAM, disk, network, Git ahead / behind, agents needing you, account usage summary (click for provider breakdown), command palette shortcut |

Start from a preset (`Quiet`, `Balanced`, `Single Bottom Bar`) and drag chips between bars in `Arbor Settings -> Bars & Detectors` — or open the same composer standalone via `Canopy: Customize Bars` (and the status bar gear) when using [Arbor Canopy](arbor-canopy/RECIPE.md) in another layout. All pane headers and the status bar share one in-memory **Telemetry Hub**, so ten open panes run zero duplicate collectors. Unplaced chips run no probes, unsupported chips collapse to `0 px` on plain shells, and probes pause while the window is hidden.

Account Usage is opt-in. It normalizes Claude Code, Codex, and Antigravity subscription limits onto one used-% scale (`5h`, `7d`) with reset countdowns. Both quota chips default to off; with them off, Arbor reads zero credentials and makes zero network calls.

<p align="center">
  <img src="docs/media/canopy-studio.png" alt="Arbor Settings opened to Bars & Detectors, showing presets (Quiet, Balanced, Single Bottom Bar), interactive Pane Bar and Bottom Window Bar drag-and-drop zones around a drop-to-remove canvas, and the 18-detector tray." width="100%">
</p>

### Many machines, native Herdr fit

- **Remote machines as first-class groups.** Connected `herdr-core` hosts appear in the tree with their own sessions, remote folder browsing, session history, machine health summary, and Peek Windows.
- **Consistent project accents across devices.** Each Workspace derives its accent color from its Git `origin` remote (or `~`-relative path), so the same repository keeps the same color on your laptop, your server, and every Herdr window. Manual overrides sync across windows via the host sidecar and Herdr's `settings.json`.
- **Native themes, Flush panes, and TUI header fusion.** Arbor inherits your Herdr light or dark theme and adopts native `Settings > Look` options, including square, edge-to-edge **Flush** panes and folded Child Terminals. When a full-screen terminal app paints its own background, the pane header matches it and adjusts text contrast automatically.
- **Eight built-in languages and extensible Settings.** Ships in English, 简体中文, 繁體中文, 日本語, 한국어, Español, Français, and Deutsch, switchable live in Settings without restarting. Companion works can declare an `arborSettings` entry in `mod.json` to appear as native tabs inside Arbor Settings and inherit the active display language.

### What it is made of

Five self-contained mods and one layout, plain JavaScript with no build step.

| Mod | Where it sits |
| :--- | :--- |
| `arbor-sidebar` | Left: directory tree, Inbox, Narrow Rail, Quick Switcher, Folder Navigator, and Arbor Settings |
| `arbor-dock` | Top: Focus Dock, session history, MRU switcher, and drag-drop commit executor |
| `arbor-pane` | Each pane's Canopy header bar and contextual `+ New` launcher |
| `arbor-status` | Bottom: Canopy status bar, Multi-Machine Summary, and Account Usage popup |
| `arbor-toast` | Bottom right: In-App Toasts, Peek Windows, and unfocused System Notifications |

Suggested terminal-safe keybindings ship in [`arbor/keys.json`](arbor/keys.json) (not auto-merged; add the ones you want to your Herdr `keys.json`):

| Keys | Action |
| :--- | :--- |
| <kbd>Cmd</kbd> <kbd>[</kbd> / <kbd>Cmd</kbd> <kbd>]</kbd>, or <kbd>Alt</kbd> <kbd>←</kbd> / <kbd>Alt</kbd> <kbd>→</kbd> | Back / forward through sessions |
| <kbd>Ctrl</kbd> <kbd>Shift</kbd> <kbd>Tab</kbd> | Jump to the previous session |
| <kbd>Ctrl</kbd> <kbd>Tab</kbd> | Recent sessions switcher (MRU) |

Read more: [`RECIPE.md`](arbor/RECIPE.md) (every command, file path, and network call) · [architecture decisions](arbor/docs/adr/) · [glossary](arbor/GLOSSARY.md)

## Companion and standalone works

- [**Arbor Peek**](arbor-peek/RECIPE.md) — Packages `arbor-toast` on its own for any Herdr layout. Add `"toast": "arbor-toast"` to your layout root (and optionally the floating toast host) for session toasts, live answerable Peek Windows, and silent background desktop notifications, running in English on neutral defaults without the rest of Arbor.
- [**Arbor Canopy**](arbor-canopy/RECIPE.md) — Packages `arbor-pane` and `arbor-status` for any Herdr layout. Mount one `"id": "status"` block with `arbor-status` to get 18 configurable telemetry chips across pane headers and the bottom bar, opt-in Account Usage, and the standalone `Canopy: Customize Bars` composer.
- [**Account Manager**](account-manager/RECIPE.md) — Switch between isolated Claude Code and Antigravity CLI (`agy`) accounts across local and remote machines without touching `~/.claude` or `~/.gemini/antigravity-cli`. Compare `5h`/`7d` and dual-pool quota snapshots, route launches via unified Shell Hook or per-harness PATH Shim, sign in managed profiles inside Herdr, run Magpie gateway presets or API endpoint accounts with protected keys, get group-aware switch suggestions near limits, and embed as an `Accounts` tab in Arbor Settings. Ships the `herdr-accounts` Go executable ([why](account-manager/docs/adr/0001-go-single-binary-host-engine-and-harness-contract.md)).
- [**Agy Auto Resume**](agy-auto-resume/RECIPE.md) — Runs a lightweight `herdr-agy-resume` Host Daemon ([why](agy-auto-resume/docs/adr/0001-host-daemon-is-a-go-binary.md)) on local and remote hosts to watch Antigravity (`agy`) Stop Hooks, queue rate-limited sessions on disk, and send `continue` safely when quota windows reset — even while your laptop sleeps or Herdr is closed. Embeds as an `Auto Resume` tab in Arbor Settings and follows Arbor's language.
- [**Status Bar Editor**](status-bar-editor/RECIPE.md) — Visual workbench for global Claude Code, Antigravity CLI, Codex CLI, and Pi Coding Agent status bars on local and remote SSH machines (including native Windows Antigravity CLI). Drag and drop 27 telemetry segments with custom dividers or toggle Codex's 33 native items, drag-resize the live ANSI preview, review file diffs before applying, and roll back via host-scoped backups and shared Snapshots. Embeds as a `Status Bar` tab in Arbor Settings in 8 languages.
- [**Translate**](translate/RECIPE.md) — A floating, draggable, edge-resizable Loupe over the focused terminal that paints English agent prose in your reading language row for row while letting inline code, paths, code blocks, diffs, and prompts pass through untouched. Write replies in your own language via the Composer (sent as English) and answer blocked permission menus in place, backed by your own Google Cloud Translation credentials (v2 key or v3 gcloud ADC), a local cache, and a monthly soft cap.
- [**Voice**](voice/RECIPE.md) — Local, private dictation into coding agents on macOS. Hold or press `⇧⌘Space` (or the floating Capsule's mic) to see a live Preview as you talk; each pause pastes the recognized segment from a local `whisper.cpp` engine into the focused agent without pressing Enter or touching clipboard history. Includes one-click Homebrew setup, a 3-model manager (`190–874 MB`), custom vocabulary, and a tab in Arbor Settings.

## Install

Requires `herdr-app` 0.1.20 or later.

**Ask your coding agent** (recommended, since it audits the code before installing):

```text
Read https://github.com/giovannizhu/herdr-works and review the RECIPE.md and
source of the <work> work, reporting any external commands, network calls, or
file access. Then install it into my Herdr app home and run herdr-app check.
```

**Or use the installer:**

```sh
git clone https://github.com/giovannizhu/herdr-works.git
cd herdr-works
./install.sh --list              # see every work
./install.sh arbor               # copy one into ~/.config/herdr-app
./install.sh --link arbor        # or symlink it, to change it live
./install.sh account-manager     # install any companion or standalone work
```

The installer respects `$HERDR_APP_HOME`, skips any mod or layout you already have unless you pass `--force`, leaves your `keys.json` untouched (printing the path to `<work>/keys.json` when a work ships suggested bindings), records `source.json` for works with a Go `cli/` so their mod can build locally if desired, and runs `herdr-app check` on everything it installed. For `arbor`, pick the **Arbor** layout in Herdr; for `account-manager` and `agy-auto-resume`, install their host executable from the mod UI or via `<work>/install.sh`.

## How every work is built

- **Self-contained folders.** Each work carries its own mods, layouts, suggested keys, tests, and docs. Removing the folder removes all of it.
- **Plain JavaScript, native GPUI.** Mods ship without a bundler, minifier, webview, or build step so you or your agent can read and adapt every line directly. Works that must operate outside Herdr (`account-manager` and `agy-auto-resume`) pair their plain-JS mods with zero-dependency Go executables under `<work>/cli/`.
- **Upfront disclosure.** Each `RECIPE.md` uses the same six-section contract to list every external command, file path, and network call before you install.
- **Decisions on record.** Design tradeoffs live as ADRs under `<work>/docs/adr/` alongside a work-level `GLOSSARY.md`.
- **GPUI-free logic tested on Node (and Go where used).** Pure mod logic lives under `core/` and runs with `node --test <work>/tests/*.test.js` without launching Herdr; Go modules under `<work>/cli/` run `go vet`, `go test`, and cross-platform builds.

## Contributing

Issues and pull requests are welcome. Before opening a pull request, run:

```sh
./scripts/check.sh <work>
```

It validates the recipe structure and placeholders, JSON, GPUI hygiene, mirror parity, leakage rules, Go `cli/` vet/test/Windows builds, and Node tests, and runs `herdr-app check`. See [`CONTRIBUTING.md`](CONTRIBUTING.md) for the coding standards and how to verify UI changes.

## License

[MIT](LICENSE)
