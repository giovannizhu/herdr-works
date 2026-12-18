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
  <a href="#account-manager">Account Manager</a> ·
  <a href="#agy-auto-resume">Agy Auto Resume</a> ·
  <a href="#status-bar-editor">Status Bar Editor</a> ·
  <a href="#translate">Translate</a> ·
  <a href="#voice">Voice</a> ·
  <a href="#install">Install</a> ·
  <a href="#how-every-work-is-built">How they are built</a> ·
  <a href="LICENSE">MIT</a>
</p>

---

## Works

| Work | Kind | What it does |
| :--- | :--- | :--- |
| [**Arbor**](arbor/RECIPE.md) | Layout, 5 mods, suggested keys | Complete workspace for running many coding agents across machines: spatial directory/worktree tree, cross-project Focus Dock, transcript-fed Peek Windows, Canopy telemetry bars, and one-click session resume. |
| [**Arbor Peek**](arbor-peek/RECIPE.md) | Standalone mod (`arbor-toast`) | Arbor's agent toasts, floating PiP Peek Windows, and unfocused desktop notifications packaged for any Herdr layout. |
| [**Arbor Canopy**](arbor-canopy/RECIPE.md) | Standalone mods (`arbor-pane`, `arbor-status`) | Arbor's composable pane header and status bar (18 chips + drag-and-drop composer) packaged for any Herdr layout. |
| [**Account Manager**](account-manager/RECIPE.md) | Mod + Go executable | Switch isolated Claude Code and Antigravity CLI (`agy`) accounts across local and remote machines, compare quota windows, route launches via Shell Hook or PATH Shim, and run Magpie Links or custom API Endpoints. Ships `herdr-accounts` ([why](account-manager/docs/adr/0001-go-single-binary-host-engine-and-harness-contract.md)). |
| [**Agy Auto Resume**](agy-auto-resume/RECIPE.md) | Mod + Go Host Daemon | Watches Antigravity (`agy`) sessions via native Stop Hooks on local and remote hosts and sends `continue` when quota or rate-limit windows reset, even while asleep or with Herdr closed. Ships `herdr-agy-resume` ([why](agy-auto-resume/docs/adr/0001-host-daemon-is-a-go-binary.md)). |
| [**Status Bar Editor**](status-bar-editor/RECIPE.md) | Standalone workbench mod | Visual drag-and-drop editor, resizable live ANSI preview, diff-confirmed multi-Target Apply, backups, and shared Snapshots for Claude Code, Antigravity CLI, Codex CLI, and Pi status bars on local and remote hosts. |
| [**Translate**](translate/RECIPE.md) | Floating mod, suggested keys | Floating, row-aligned terminal translation Loupe and reply Composer powered by your own Google Cloud Translation credentials, leaving inline code, diffs, and prompts untouched. |
| [**Voice**](voice/RECIPE.md) | Floating & settings mods, suggested keys | Local, private macOS dictation into a coding agent's input box via `whisper.cpp` and Silero VAD, with live Preview, pause-to-paste Segments, project-aware Vocabulary Hints, and a built-in model manager. |

Each work lives in its own folder and installs independently. Works with an Arbor Settings tab (`Account Manager`, `Agy Auto Resume`, `Status Bar Editor`, `Translate`, and `Voice`) also embed automatically inside **Arbor Settings** when Arbor is installed.

## Arbor

**A calm workspace for running many coding agents across machines.**

Arbor replaces Herdr's sidebar, tab bar, pane header, footer, and notification toasts with five coordinated mods (`arbor-sidebar`, `arbor-dock`, `arbor-pane`, `arbor-status`, `arbor-toast`) sharing one model of where your code lives and which agent needs you.

- **Spatial tree & Focus Dock**: Files sessions under `Machine › folder › repository › branch` with linked Git worktrees grouped together, zero-process Dormant Workspaces, an optional Inbox and `To-Do` follow-up queue, a collapsible Narrow Rail, Quick Switcher, and cross-machine Folder Navigator. On top, a decoupled single- or multi-row **Focus Dock** holds pinned items and visited tabs across projects with `< >` history, previous-session ping-pong, and an MRU switcher.
- **Attention & Peek Windows**: Four consistent states (`Needs you`, `Working`, `Done`, `Idle`) appear identically across every surface. Stacked toasts and silent unfocused OS notifications pair with transcript-fed floating **Peek Windows** where you read replies, answer permission menus (`1–9`, `Enter`, `Esc`), or send a quick reply without leaving your current tab.
- **Resume, rename, restart & drag-split**: Browse per-workspace Claude Code, Codex, and Antigravity history for one-click resume, restart an agent in place without losing panes or pins, sync renames across devices and agent history, drag sessions across regions to split 4 ways or detach panes, and stay protected by two-step `End?` guards on active agents.
- **Canopy telemetry bars**: Arrange **18 composable chips** (program, branch, model, context, cost, agent status, host load, Git sync, opt-in Account Usage) across the pane header and bottom status bar from `Arbor Settings → Bars & Detectors`, backed by one shared Telemetry Hub with zero duplicate probes and zero network calls unless Account Usage is placed.
- **Multi-machine, native look & 8 languages**: First-class remote `herdr-core` hosts, consistent per-repo project accents across devices, light/dark theme and Flush pane support, TUI header color fusion, and live switching across 8 languages (English, 简体中文, 繁體中文, 日本語, 한국어, Español, Français, Deutsch).

<p align="center">
  <img src="arbor/docs/media/peek.gif" alt="An agent in another workspace asks for permission. A toast appears in the corner, Peek opens the agent's prompt in a floating window, and choosing Yes sends the agent back to work without leaving the current session." width="100%">
</p>

> **Use Peek or Canopy standalone:** Don't want the full Arbor layout? Install [**Arbor Peek**](arbor-peek/RECIPE.md) (`arbor-toast`) for agent toasts and floating Peek Windows, or [**Arbor Canopy**](arbor-canopy/RECIPE.md) (`arbor-pane`, `arbor-status`) for the 18-chip telemetry bars and drag-and-drop composer on any Herdr layout.

Suggested terminal-safe keybindings ship in [`arbor/keys.json`](arbor/keys.json) (`Cmd+[` / `Cmd+]` or `Alt+←` / `Alt+→` for history, `Ctrl+Shift+Tab` for previous session, `Ctrl+Tab` for MRU).

Read more: [`RECIPE.md`](arbor/RECIPE.md) · [architecture decisions](arbor/docs/adr/) · [glossary](arbor/GLOSSARY.md)

---

## Account Manager

**Switch isolated Claude Code and Antigravity CLI accounts without touching your default config.**

Account Manager pairs a native GPUI switchboard with the static `herdr-accounts` Go executable so you can run multiple accounts side by side on local and remote machines while keeping `~/.claude` and `~/.gemini/antigravity-cli` untouched.

- **Isolated Managed Profiles**: Each profile isolates credentials and live sessions while sharing conversation history, skills, and merged settings from your Default Account through Tiered Sharing. Sign in new profiles inside Herdr or launch any account directly in a new tab.
- **Quota Snapshots & switch suggestions**: Compare `5h`/`7d` Claude windows and Antigravity dual-pool quotas (`Gemini Models`, `Claude and GPT models`) across machines, with group-aware switch suggestions when the active account nears its limit.
- **Unified routing**: Route plain `claude` and `agy` launches via a marked Bash/Zsh/Fish Shell Hook or optional per-Harness PATH Shim, failing closed on broken pointers or incompatible binaries and exporting `HERDR_ACCOUNTS_ACCOUNT` for status lines and Arbor.
- **Magpie Links & API Endpoints (Claude Code)**: Launch Magpie gateway Presets side by side with per-tier model overrides, or add custom API Endpoint accounts whose keys stay in macOS Keychain / host files and never enter the mod.
- **Native fit**: Includes one-click local and remote binary install/update and opens as a docked panel, dialog, tab, or **Arbor Settings → Accounts** tab in 8 languages.

<p align="center">
  <img src="account-manager/preview.png" alt="Account Manager dialog showing Claude Code accounts, an API Endpoint account awaiting its key, and live Magpie Links with tier model mappings, gateway status, and 5h/7d quota bars." width="100%">
</p>

Read more: [`RECIPE.md`](account-manager/RECIPE.md) · [architecture decisions](account-manager/docs/adr/) · [glossary](account-manager/GLOSSARY.md)

---

## Agy Auto Resume

**Automatically resume Antigravity (`agy`) sessions when quota or rate-limit windows reset.**

Agy Auto Resume runs a lightweight `herdr-agy-resume` Host Daemon on each local or remote machine so rate-limited Antigravity sessions continue reliably even while your laptop sleeps or Herdr is closed.

- **Native Stop Hook + persistent queue**: Listens to Antigravity's Stop Hook (zero TUI scraping), persists each host's Resume Queue to disk, and verifies live terminal safety before sending `continue`.
- **Multi-machine control panel**: Discovers Local and connected remote hosts with clear per-machine cards (`Ready`, `Paused`, `Setup needed`, `Not installed`, `Update needed`, `Offline`), live reset countdowns, per-host toggles, and single-session cancel.
- **One-click setup & updates**: Installs the binary, registers the Stop Hook, and configures the OS user service (`launchd`, `systemd`, Windows Run) across macOS, Linux, native Windows, and remote SSH hosts—only when you click.
- **Native fit**: Opens standalone as a dialog, tab, or right panel, or embeds inline as **Arbor Settings → Auto Resume** in 8 languages.

<p align="center">
  <img src="agy-auto-resume/preview.png" alt="Agy Auto Resume dialog over Arbor showing the Local host in Ready state with its toggle enabled and two waiting Antigravity sessions counting down to their reset times." width="100%">
</p>

Read more: [`RECIPE.md`](agy-auto-resume/RECIPE.md) · [architecture decisions](agy-auto-resume/docs/adr/) · [glossary](agy-auto-resume/GLOSSARY.md)

---

## Status Bar Editor

**Visual workbench for Claude Code, Antigravity CLI, Codex CLI, and Pi status bars.**

Design, preview, apply, snapshot, and restore global terminal status bars on `This computer` or connected remote SSH machines without hand-editing JSON, TOML, or shell scripts.

- **Shared Profile & per-Target overrides**: Drag and drop from 27 live-preview telemetry segments across up to 3 dual-lane rows with customizable split dividers, or toggle and reorder all 33 native Codex `StatusLineItem` entries.
- **Resizable live ANSI preview**: Drag-resize the terminal preview from `48` to `200` columns across 5 scenarios, and click **Run Real Test** to compare simulated and live output inline on the active host.
- **Diff-confirmed Apply & rollback**: Every write is explicit, compare-and-swap safe, and diff-previewed before patching `~/.claude/settings.json`, `~/.gemini/antigravity-cli/settings.json`, `~/.codex/config.toml`, or Pi extensions—with automatic first-takeover Original Backups, rolling host-scoped history, and cross-host Named Snapshots.
- **Multi-machine & Arbor fit**: Supports macOS, Linux, remote SSH hosts, and native Windows Antigravity CLI; opens as a dialog, full tab, or **Arbor Settings → Status Bar** quick-entry tab in 8 languages.

<p align="center">
  <img src="status-bar-editor/preview.png" alt="Status Bar Editor workbench showing the resizable 120-column live ANSI preview, 27-segment palette on the left, dual-lane drag-and-drop canvas in the center, and segment style inspector on the right." width="100%">
</p>

Read more: [`RECIPE.md`](status-bar-editor/RECIPE.md) · [architecture decisions](status-bar-editor/docs/adr/) · [glossary](status-bar-editor/GLOSSARY.md)

---

## Translate

**Row-aligned terminal translation overlay that leaves code and diffs untouched.**

Translate opens a floating Loupe over the focused terminal that renders agent prose in your reading language row for row while letting code blocks, diffs, and prompts show straight through.

- **Floating Loupe & Yield interaction**: Toggle with `Cmd+Shift+Y` (macOS) or `Alt+Shift+T` (customizable in Settings), drag or resize from either edge, hold `Space` for X-Ray Peek, or click/scroll to step aside into a Paused Pill so the terminal takes direct input.
- **Code-safe & interactive**: Inline code, paths, identifiers, and Protected Terms stay verbatim; code blocks, diffs, and tool summaries pass through untouched; blocked numbered permission menus turn into clickable translated cards; the **Composer** translates your replies back into English before sending.
- **Private & cost-aware**: Uses your own Google Cloud Translation credentials (v2 API key or v3 gcloud ADC) kept on device, with a local LRU cache, streaming-tail settle delay, long-paragraph Cost Breaker, and a monthly Soft Cap warning.
- **Standalone or in Arbor**: Runs on any Herdr layout and embeds its Settings panel as **Arbor Settings → Translate** when Arbor is installed.

<p align="center">
  <img src="translate/preview.png" alt="Translate Loupe floating over an agent terminal, displaying Chinese translations aligned row for row over prose while keeping code diffs and tool summaries verbatim, with the reply Composer translating a Chinese instruction to English below." width="100%">
</p>

Read more: [`RECIPE.md`](translate/RECIPE.md) · [architecture decisions](translate/docs/adr/) · [glossary](translate/GLOSSARY.md)

---

## Voice

**Local, private dictation into your coding agent's input box (macOS).**

Voice floats a compact **Capsule** pill over Herdr backed by a local `whisper.cpp` Engine on a Unix socket—audio never leaves your Mac.

- **Hold or tap to dictate**: Press `⇧⌘Space` or the Capsule's mic (`350 ms` hold, or quick tap to stay listening) to watch a live Preview follow your words; each `0.7 s` pause pastes the finished Segment into the focused agent without pressing Enter or polluting clipboard history. If you switch panes mid-dictation, words wait safely as Pending Segments until you return.
- **Project-aware accuracy & cleanup**: Seeds recognition with your Git branch, recently changed filenames, and custom Vocabulary; formats Simplified/Traditional Chinese to match macOS Language & Region and adds clean CJK/Latin spacing.
- **One-click setup & model manager**: Installs missing Homebrew dependencies (`whisper.cpp`, `ffmpeg`) and checksum-verified speech/VAD models with live progress, lets you switch between three catalog models (`190–874 MB`) or reuse a matching model already on your Mac.
- **Customizable Capsule & Arbor fit**: Pick from four pill sizes (`Mini`, `Narrow`, `Standard`, `Wide`), auto-hide while idle (`⌥⇧⌘Space`), rebind shortcuts in place, and open Voice Settings standalone or as **Arbor Settings → Voice** in 8 languages.

<p align="center">
  <img src="voice/preview.png" alt="Floating Voice Capsule pill listening over a terminal pane, showing the red stop button, live level meter, recognized preview text, and Target agent label." width="500">
</p>

Read more: [`RECIPE.md`](voice/RECIPE.md) · [architecture decisions](voice/docs/adr/) · [glossary](voice/GLOSSARY.md)

---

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
