# Status Bar Editor — Technical & UI Specification (v1 + Phase 2)

## 1. Scope & Goals

Build `status-bar-editor`, a self-contained Herdr Piece (plain unminified ES modules, zero build step, zero npm dependencies) providing a visual status bar workbench for **global** configurations of:

1. **Claude Code** (`~/.claude/settings.json` → `statusLine`)
2. **Antigravity CLI (`agy`)** (`~/.gemini/antigravity-cli/settings.json` → `statusLine`, `usageIndicators`)
3. **Codex CLI** (`~/.codex/config.toml` → `[tui] status_line`, `status_line_use_colors`)
4. **Pi Coding Agent** (`~/.pi/agent/extensions/herdr-status-bar.js` → `ctx.ui.setFooter(...)`)

Out of scope for v1 (tracked in `status-bar-editor/TODO.md`): Codex MCP `status_line_provider`, project-local config files, remote machine apply _(promoted into Phase 2 — see Section 7)_, custom arbitrary shell segments, terminal title editing, and live session payload capture.

---

## 2. Visual Direction (6-Line Pre-Build Brief)

1. **User & Task**: Desktop Herdr developers (`1100×760` Tab or `88% × 86%` centered Dialog) who run Claude Code, Antigravity CLI, Codex, and Pi and want to compose status bars visually, preview authentic terminal output, and safely apply, snapshot, or restore global configs.
2. **Focal Point & Primary Action**: One visual protagonist — the full-width **Live Terminal Preview Stage** pinned directly beneath the single-row top header (rendered in `t.background`, `t.ansi0`–`t.ansi15`, and the user's monospace `settings().font_family`). One primary solid button — **`Apply…`** (`t.solid` / `t.solid_foreground`) at top-right. Presets, Snapshots/Restore, Reset, and Real Test stay quiet secondary controls.
3. **Baseline & Intentional Deviation**: Standard 3-column workbench below the preview stage (Left: Segment Palette `240px` | Center: Visual Row Canvas `flex_1` | Right: Segment & Target Inspector `280px`). Deliberate deviation from boxed settings forms: zero nested card-inside-card borders; separate workbench regions with `1px t.border` hairlines and inside-column whitespace/type weight; when `Codex` is selected, replace the multi-row canvas with a dedicated native 33-item categorized toggle/reorder workbench instead of greyed-out multi-row chrome.
4. **North Star**: **Terminal Console Workbench** — opens directly into the live tool (no hero banners or marketing prose), crisp low-noise precision chrome anchored by one authentic live terminal bar.
5. **Typography, Color & Visuals**: System UI sans (`13px` semibold headers, `12px` controls/chips, `11px` muted metadata), user monospace (`settings().font_family || "JetBrains Mono"`) for preview rows and Apply diffs. Strict Herdr semantic tokens (`chrome`, `surface`, `background`, `raised`, `hover`, `selected`, `border`, `foreground`, `muted`, `dim`, `accent`, `solid`, `solid_foreground`, `ansi0`–`ansi15`); attention colors (`working`, `blocked`, `done`) stay reserved for live preview state badges and adoption/status notices.
6. **Motion & States**: `Apply…` opens an in-view confirmation modal with exact file paths and unified before/after preview, running a 90ms braille spinner while writing. Reordering/toggling chips updates the live preview on the same frame. Explicitly handles: `default`, `managed`, `external` (custom script detected), `conflict` (competing Pi `setFooter` extension), `dirty` (unsaved draft vs applied), `error` (read/write/node-missing), `empty` (0 segments enabled), and `snapshots/restore` drawer.

---

## 3. Canonical Data Model (`core/schema.js`)

Persisted at `${appHome()}/data/herdr-works/status-bar-editor/spec.json`:

```json
{
  "version": 1,
  "updatedAt": "2026-12-10T00:00:00.000Z",
  "shared": {
    "separator": "pipe",
    "splitDivider": "space",
    "splitDividerChar": "─",
    "barStyle": "blocks",
    "colorMode": "ansi",
    "rows": [
      {
        "id": "row-1",
        "left": [
          { "id": "seg-1", "type": "model", "enabled": true, "options": { "showEffort": true }, "color": "ansi4", "bold": true },
          { "id": "seg-2", "type": "cwd", "enabled": true, "options": { "mode": "basename" }, "color": "ansi6" },
          { "id": "seg-3", "type": "git_branch", "enabled": true, "options": { "showDirty": true }, "color": "ansi5" }
        ],
        "right": [
          { "id": "seg-4", "type": "context_bar", "enabled": true, "options": { "width": 10, "showPercent": true, "mode": "used" }, "thresholds": { "warn": 70, "crit": 90 } },
          { "id": "seg-5", "type": "cost", "enabled": true, "options": { "decimals": 2 }, "color": "ansi3" }
        ]
      }
    ]
  },
  "targets": {
    "claude": {
      "inheritShared": true,
      "override": null,
      "native": { "padding": 0, "refreshInterval": 0, "hideVimModeIndicator": false }
    },
    "antigravity": {
      "inheritShared": true,
      "override": null,
      "native": { "enabled": true, "padding": 0, "stackWithDefault": false, "usageIndicators": [] }
    },
    "pi": {
      "inheritShared": true,
      "override": null,
      "native": { "showExtensionStatuses": true, "liveWatch": true }
    },
    "codex": {
      "useColors": true,
      "items": ["model-with-reasoning", "current-dir", "git-branch", "context-remaining", "five-hour-limit", "weekly-limit"]
    }
  }
}
```

### Segment Catalog (`core/capabilities.js`)

_(Calibrated in Phase 2 against real CLI binaries: `agy 1.5.28`, `claude 2.1.330`, `codex 0.173.0`, `pi 1.5.0`.)_

| Segment `type` | Label | Category | Claude | Agy | Pi | Codex Mapping |
|---|---|---|---|---|---|---|
| `model` | Model (+ Effort) | Model | yes | yes | yes | `model-with-reasoning` / `model` |
| `effort` | Effort / Thinking | Model | yes | yes | yes (if `model.reasoning`) | `reasoning` |
| `fast_mode` | Fast Mode | Model | yes | — | — | `fast-mode` |
| `cwd` | Directory | Workspace | yes | yes | yes | `current-dir` |
| `git_branch` | Git Branch | Workspace | yes (git) | yes (git) | yes (native) | `git-branch` |
| `worktree` | Git Worktree | Workspace | yes | — | — | — |
| `pr` | Pull Request / MR | Workspace | yes | — | — | `pull-request-number` |
| `context_bar` | Context Bar / % | Context & Cost | yes | yes | yes | `context-used` / `context-remaining` |
| `tokens` | Token Totals | Context & Cost | yes | yes | yes | `used-tokens` |
| `cost` | Session Cost | Context & Cost | yes | yes | yes | `estimated-thread-cost` |
| `lines_changed` | Lines +/- | Context & Cost | yes | — | — | `branch-changes` |
| `duration` | Session Duration | Context & Cost | yes | — | — | — |
| `rate_limit_5h` | 5h Rate Limit | Quota & Cache | yes | yes | — | `five-hour-limit` |
| `rate_limit_7d` | 7d Rate Limit | Quota & Cache | yes | yes | — | `weekly-limit` |
| `quota` | Model Quota | Quota & Cache | — | yes | — | — |
| `prompt_cache` | Prompt Cache | Quota & Cache | yes | yes | yes (hit%) | — |
| `agent_state` | Agent State | Runtime | — | yes | yes | `run-state` |
| `cycle_mode` | Cycle Mode | Runtime | — | yes | — | `approval-mode` |
| `subagents` | Subagents | Runtime | — | yes | — | — |
| `tasks_artifacts` | Tasks & Artifacts | Runtime | — | yes | — | `task-progress` |
| `sandbox` | Sandbox Badge | Runtime | — | yes | — | `permissions` |
| `vim_mode` | Vim Mode | Runtime | yes | yes | — | — |
| `session_name` | Session Title | Runtime | yes | yes | yes | `thread-name` |
| `extension_statuses` | Extension Statuses | Runtime | — | — | yes | — |
| `version` | CLI Version | Runtime | yes | yes | — | `codex-version` |
| `clock` | Clock | Custom | yes | yes | yes | — |
| `text` | Static Label | Custom | yes | yes | yes | — |

Codex exposes all **33 canonical `StatusLineItem` IDs** (matching upstream `openai/codex` `status_line_setup.rs`, verified on `codex 0.173.0`) with descriptions, category grouping, all **8 legacy alias normalizations** (`model-name` → `model`, `model-provider` → `provider`, `project` → `project-name`, `project-root` → `project-name`, `status` → `run-state`, `approval` → `approval-mode`, `context-usage` → `context-used`, `session-id` → `thread-id`), and lossless round-trip read/write.

---

## 4. Target Adapters & Safety Contracts

All adapters accept injected filesystem/exec ports (`readTextFile`, `writeTextFile`, `readdir`, `mkdir`, `unlink`, `exec`) so every code path is unit-tested under `node --test`.

1. **Claude Code (`core/adapters/claude.js`)**:
   - Path: `${home}/.claude/settings.json`.
   - Reads existing JSON, classifies `Adoption State` (`default` / `managed` / `external`).
   - Patches only `statusLine`: `{ type: "command", command, ...(padding > 0 ? { padding } : {}), ...(refreshInterval >= 1 ? { refreshInterval } : {}), ...(hideVimModeIndicator ? { hideVimModeIndicator: true } : {}) }`.
   - `command`: `"<resolvedNode>" "<runnerPath>" --agent=claude`.
   - Reset removes only `statusLine`.
2. **Antigravity CLI (`core/adapters/antigravity.js`)**:
   - Path: `${home}/.gemini/antigravity-cli/settings.json`.
   - Patches `statusLine`: `{ type: "command", command, enabled, ...(padding > 0 ? { padding } : {}), ...(stackWithDefault ? { stack_with_default: true } : {}) }` (`padding` specifies vertical blank lines rendered above the status bar) AND `usageIndicators` (only valid strings from `["context", "quota", "reset"]`, default `[]`; written only when non-empty or already present in `settings.json` so clean user configs are never polluted with default empty arrays).
   - `command`: `"<resolvedNode>" "<runnerPath>" --agent=antigravity` on POSIX/remote hosts; on Windows, writes the quote-free pure-backslash path to `${appHome()}/data/herdr-works/status-bar-editor/runtime/antigravity.cmd` (minimal CRLF UTF-8 no-BOM batch launcher invoking `"<node.exe>" "%~dp0runner.mjs" --agent=antigravity`) so Go's `exec.Command("cmd", "/c", command)` executes cleanly without `\"` quote-escaping failures.
   - Never writes boolean `statusLine: true|false` (always an object, per official Antigravity docs).
   - Reset removes `statusLine` and `usageIndicators`.
3. **Codex CLI (`core/adapters/codex.js` + `core/toml-patch.js`)**:
   - Path: `${home}/.codex/config.toml`.
   - Reads `[tui]` `status_line` (handling multi-line TOML arrays, inline comments, aliases) and `status_line_use_colors` (default `true`).
   - Preserves any existing `status_line_provider` untouched (warns if an MCP provider is active so the user knows built-in items may be overridden).
   - Writes ONLY `status_line = [...]` and `status_line_use_colors = true|false` inside `[tui]` via `core/toml-patch.js`, keeping all comments, whitespace, and other sections byte-identical.
   - Reset removes `status_line` and `status_line_use_colors` keys inside `[tui]` (or restores `original.json`).
4. **Pi Coding Agent (`core/adapters/pi.js` + `core/runtime-bundle.js`)**:
   - Path: `${home}/.pi/agent/extensions/herdr-status-bar.js`.
   - Scans `${home}/.pi/agent/extensions/` (`*.js`, `*.ts`, `*/index.js`, `*/index.ts`) for competing `setFooter` calls and reports `conflict` + filenames.
   - Writes a self-contained ES module extension (`MANAGED_HEADER` marker) reading `spec.json`, rendering with embedded renderer helpers, attaching on `session_start`, watching `spec.json` with debounced `fs.watch` (cleaned up on `dispose()` / `session_shutdown`), and registering `/herdr-status` command.
   - Reset removes `herdr-status-bar.js`.

---

## 5. Backups, Named Snapshots & One-Click Restore (`core/backups.js`)

Stored under `${appHome()}/data/herdr-works/status-bar-editor/`:
- **Auto Original Backup** (`backups/<target>/original.json`): captured once on first modification of each Target (`{ target, capturedAt, configPath, existed, rawContent, fragment }`). Never overwritten by subsequent applies.
- **Rolling Pre-Apply Backup** (`backups/<target>/history/<ts>.json`): written before every Apply, capped at 20 entries per Target.
- **Named Snapshots** (`snapshots/index.json` + `snapshots/<id>.json`): user-created named captures of the full `StatusSpec` with **Save Snapshot**, **Load Draft**, **Restore & Apply…**, and **Delete**.
- **One-Click Recovery Actions**:
  - Per-Target: **Undo Last Apply**, **Restore Original**, **Reset to Default**.
  - Global: **Restore All Originals** (with explicit confirmation diff).

---

## 6. Vertical Implementation Slices

1. **Slice 1 — Core Schema, Capabilities, Renderer & TOML Patcher** (`core/schema.js`, `core/capabilities.js`, `core/renderer.js`, `core/mocks.js`, `core/toml-patch.js` + unit tests).
2. **Slice 2 — Runtime Bundle, 4 Target Adapters & Backup/Snapshot Store** (`core/runtime-bundle.js`, `core/backups.js`, `core/adapters/{claude,antigravity,codex,pi}.js`, `core/storage.js` + full unit tests including real `node` smoke execution of generated `runner.mjs`).
3. **Slice 3 — Native GPUI Workbench Views** (`mod.json`, `main.js`, `preview-view.js`, `canvas-view.js`, `inspector-view.js`, `modals-view.js` — each `<= 800` lines, check-safe & cold-start-safe `startLiveRuntime(cx)`).
4. **Slice 4 — Verification, Polish & Docs** (`./scripts/check.sh status-bar-editor`, two-axis `/code-review`, live macOS sandbox visual & interaction verification across main workbench + Apply modal + Snapshots drawer + Codex view, save `preview.png`, finalize 6-section `RECIPE.md` + root `README.md` catalog row).

---

## 7. Phase 2 Addendum — Remote Multi-Machine, Real-Agent Calibration & Workbench UX

Phase 2 addresses 10 end-user feedback deliverables on top of v1 without breaking existing local `Status Spec` files, local Target Backups, or single-port unit tests.

### 7.1 Remote Multi-Machine Support (Deliverable 1 — ADR 0004)

- **Header Machine Selector (`core/machines.js`)**:
  - Merges live `herdr.machines()` (`{ name, layout }`) with `hc machine ls --json` (`{ machines: [{ name, target, via?, state, why?, temporary? }] }`).
  - Always filters out ephemeral machines (`!m.temporary`).
  - Places `This computer` (`id: null`, `isLocal: true`) first, followed by configured Herdr SSH machines with normalized states (`connected`, `loading`, `needs_login`, `unreachable`).
  - Defaults on open to the active Herdr Space's machine (`resolveDefaultMachine(spaces, machines)`), falling back to `This computer` if unset or absent.
- **Dual-Port Architecture (`host-ports.js`, `core/host-scripts.js`, `core/backups.js`, `core/controller.js`)**:
  - **`targetPorts`** operates on the active machine (`{ on: machine }` for remote hosts; local filesystem for `This computer`):
    - Reads and atomically writes Target global configs (`~/.claude/settings.json`, `~/.gemini/antigravity-cli/settings.json`, `~/.codex/config.toml`, `~/.pi/agent/extensions/herdr-status-bar.js`).
    - Resolves `remoteHome` via a remote POSIX `$HOME` probe, lists Pi extensions via a POSIX directory-listing script (`D\t<name>` / `F\t<name>`, exiting `0` when directory is missing), and writes remote files atomically via `writeTextFileCas` in `core/host-scripts.js` (chunked Base64 + SHA-256 over `herdr.exec("sh", ..., { on: machine })` with explicit caller-supplied file `mode` and a `1 MiB` `MAX_CAS_PAYLOAD_BYTES` cap).
    - Deploys the remote Managed Runner and active `spec.json` to `${remoteHome}/.config/herdr-app/data/herdr-works/status-bar-editor/` (`runtime/runner.mjs` and `spec.json`), preserving `MANAGED_RUNNER_NEEDLE` detection and Pi's `resolveSpecPath()` fallback path.
    - Expands POSIX runtime discovery in `resolveNodeRuntime` (`core/host-scripts.js`) with common Linux Node paths (`$HOME/.local/bin/node`, `/snap/bin/node`, `$HOME/.nix-profile/bin/node`, `/nix/var/nix/profiles/default/bin/node`).
    - Executes **Run Real Test** (`core/real-test.js`) on the active target machine using that machine's resolved Node runtime and deployed runner.
  - **`localStoragePorts`** always targets the local host (`herdr.appHome()`):
    - Named **Snapshots** remain global under `${appHome()}/data/herdr-works/status-bar-editor/snapshots/` so saved profiles can be loaded and applied onto any machine.
    - **Target Backups** are host-scoped: local backups stay at `${dataDir}/backups/<target>/` (100% backward-compatible with v1), while remote host backups live at `${dataDir}/hosts/<slug>/backups/<target>/` where `<slug>` is produced deterministically by `sanitizeHostSlug(machineId)`.
- **Offline / Auth-Required Safety & Race Protection**:
  - Switching machines increments a hydration sequence token so stale in-flight SSH probes are discarded cleanly.
  - When a remote machine is `unreachable`, `needs_login`, or `loading`, remote writes, **Apply**, **Run Real Test**, and remote **Refresh** are disabled with a clear status banner, while local host-scoped Target Backups and global Snapshots remain inspectable.

### 7.2 Verified Real-Agent Payload Contracts (Deliverable 5)

All 4 Target adapters, payload normalizers, embedded runtimes, and mock scenarios are calibrated against verified real CLI binaries (`agy 1.5.28`, `claude 2.1.330`, `codex 0.173.0`, `pi 1.5.0`):

1. **Antigravity CLI (`agy 1.5.28`)**:
   - Capabilities: `rate_limit_5h: yes`, `rate_limit_7d: yes`, `prompt_cache: yes`.
   - `data.quota` is `map[string]StatusLineQuotaBucket` keyed by bucket ID (e.g. `"gemini-5h"`, `"gemini-weekly"`, `"3p-5h"`, `"3p-weekly"`), each containing `{ remaining_fraction?, remaining_amount?, reset_time?, reset_in_seconds?, disabled? }`. Normalizer selects active model family (`gemini-*` when `model.id`/`display_name` matches `/gemini/i`, else `3p-*`, falling back to any non-disabled matching bucket), computes `usedPct = clamp(0, 100, (1 - remaining_fraction) * 100)`, preserves `resetsAt`/`resetInSeconds`, and populates `rate5h`, `rate7d`, and primary `quota` summary (preserving legacy flat-object fallback).
   - `prompt_cache` hit percentage is computed from `context_window.current_usage` (`cache_read_input_tokens`, `cache_creation_input_tokens`, `input_tokens`).
   - `sandbox` is `{ enabled: boolean, allow_network?: boolean }` (renders `"sandbox"`, `"sandbox:net"`, or `"sandbox:isolated"`, retaining legacy `sandbox.mode` fallback).
   - `usageIndicators` defaults to `[]` and is written to `settings.json` only when non-empty or already present on disk.
   - `padding` represents vertical blank lines above the status bar.
2. **Claude Code (`claude 2.1.330`)**:
   - `effort` accepts both real object shape `{ level: "low" | "medium" | "high" | "xhigh" | "max" }` and legacy string (`data.effort` / `data.reasoning_effort`), eliminating `[object Object]` output.
   - `prompt_cache` prefers `data.prompt_cache.hit_ratio` (scaling `0..1` ratios to `0..100%`) with `context_window.current_usage` fallback.
   - `worktree` checks `data.worktree?.name || data.workspace?.git_worktree`, extracting the basename when given a full filesystem path.
   - `pr` supports `data.pr.kind === "mr"` (rendering `MR #<n>` instead of hardcoded `PR #<n>`) and preserves `review_state`.
   - `rate_limits.five_hour.resets_at` and `rate_limits.seven_day.resets_at` are preserved.
3. **Pi Coding Agent (`pi 1.5.0`)**:
   - Capabilities: `agent_state: yes`, derived from `ctx.isIdle()` and `ctx.hasPendingMessages()` (`working` when `!isIdle`, `queued` when idle with pending messages, otherwise `idle`).
   - Session usage aggregation scans all 4 entry types matching Pi's built-in `FooterComponent`: `entry.type === "usage"`, `entry.message?.role === "assistant"`, `entry.message?.role === "toolResult"` with `.usage`, and `entry.type === "branch_summary" || entry.type === "compaction"` with `.usage`.
   - Generated extension guards `if (!ctx.hasUI || (ctx.mode && ctx.mode !== "tui")) return;` before registering `ctx.ui.setFooter(...)`.
   - Effort/thinking level is surfaced only when `ctx.model?.reasoning !== false`.
   - `extensionStatuses` are sorted alphabetically by key before rendering.
   - Mock `gitBranch` omits any fabricated `*` dirty suffix (real `footerData.getGitBranch()` returns branch name or `"detached"`).
4. **Codex CLI (`codex 0.173.0`)**:
   - All 33 canonical `StatusLineItem` IDs, 8 legacy aliases, and `[tui]` keys (`status_line`, `status_line_use_colors`, preserving `status_line_provider`) verified exact against `codex 0.173.0`; cosmetic mock version updated to `codex v0.173.0`.

### 7.3 Split Divider Engine (Deliverable 3)

- **Schema (`core/schema.js`)**:
  - `SPLIT_DIVIDERS = ["space", "rule", "dotted", "dashed", "bar", "custom"]`.
  - Profile fields `splitDivider` (default `"space"`) and `splitDividerChar` (default `"─"`, trimmed to 1–2 characters, control and ANSI sequences stripped).
- **Isomorphic Rendering (`core/renderer.js`, `core/runtime-bundle.js`, `core/pi-extension-bundle.js`)**:
  - `buildSplitDividerSpan(gap, profile, isMono)` renders between non-empty Left and Right zones when `gap > 0`.
  - When `splitDivider === "space"` or `gap < 3`, gracefully degrades to plain spaces (`" ".repeat(gap)`).
  - When `gap >= 3`, fills the gap with 1-space breathing margins on each side:
    - `rule`: `" " + "─".repeat(gap - 2) + " "`
    - `dotted`: `" " + "·".repeat(gap - 2) + " "`
    - `dashed`: `" " + "┄".repeat(gap - 2) + " "`
    - `bar`: single `"│"` centered within `gap` spaces
    - `custom`: repeats sanitized `splitDividerChar` bounded strictly by `displayWidth` to `gap - 2` columns with 1-space margins
  - Styled with `{ fg: isMono ? null : "dim", bg: null, bold: false, dim: true }` and bundled through `buildEmbeddedRendererSource("runner" | "pi")` in `core/renderer.js` so Claude, Antigravity, Pi, and GPUI preview render identically.
- **Canvas Representation**:
  - Visual Row Canvas renders each row horizontally as `LEFT | [Divider] | RIGHT` so the user edits Left placement, Split Divider style, and Right placement in natural reading order.

### 7.4 Authentic Bold & Dim GPUI Preview (Deliverable 4)

- Removes the `!span.fg` gate that previously prevented `dim` styling from rendering on colored spans; applies `.opacity(0.52)` to the text node itself while keeping pill/powerline backgrounds crisp and opaque.
- Applies explicit per-span `.font_family(monoFont)` and `.font_weight(800)` (bold) / `.font_weight(400)` (regular), paired with a verified visual emphasis fallback if the active bundled monospace face does not expose a distinct heavy weight.

### 7.5 Zero-Shift `Run Real Test` (Deliverable 6)

- **Run Real Test** never expands an inline diagnostic panel beneath the terminal preview (0px vertical layout shift).
- On success, the fixed preview stage header switches in-place to an inline `[Sim | Live]` segmented toggle (`realTestViewMode: "sim" | "live"`, auto-selecting `"live"`) plus a compact `×` dismiss control (`clearRealTest()`).
- Errors, exit details, and Sim-vs-Live ANSI diffs open on demand in a dismissible floating `Popup` anchored to the preview header.

### 7.6 Main Dialog Close & Overlay Ergonomics (Deliverable 7)

- When mounted as an overlay (`props().overlay`), the unified `44px` top header displays a crisp `×` close button at top-right, and root `Escape` dismisses the dialog (after any open nested modal or popup consumes `Escape` first).

### 7.7 Draggable Continuous Preview Width (Deliverable 8)

- Replaces the static `[80][100][120][140]` preset buttons and `"budget"` jargon with a right-edge `cursor_ew_resize` drag handle on the terminal preview frame.
- Supports continuous width resizing across `48..200 cols` (`MIN_PREVIEW_COLUMNS = 48`, `MAX_PREVIEW_COLUMNS = 200`, `DEFAULT_PREVIEW_COLUMNS = 120`) using zoom-normalized drag math in `core/drag-layout.js` (`computeDraggedColumns`, `computeFrameWidthPx`).
- Soft-snaps within `±2 cols` (`PREVIEW_SNAP_TOLERANCE = 2`) to `80`, `100`, `120`, and `160` cols, displays a live `N cols` pill while dragging, and resets to `120 cols` on double-click.

### 7.8 Left Segment Palette Live Mini-Previews (Deliverable 9)

- Each Segment Palette row uses a compact two-line layout:
  - Line 1: Segment label, `✓` placed badge (when present in the active profile) or `N/A` unsupported badge (when unsupported by the active Target), and zero-jitter hover-only `[+L][+R]` quick-insert buttons.
  - Line 2: Live rendered mini-preview chip generated from the active scenario's mock payload so users see exact real formatting before dragging or inserting a Segment.

### 7.9 Direct-Manipulation Drag & Drop & Workbench Polish (Deliverables 2 & 10)

- **Zoom-Normalized Drag Engine (`core/drag-layout.js`)**:
  - `DRAG_THRESHOLD_PX = 4` prevents accidental drags during click selection.
  - All pointer coordinates and bounds are normalized by `settings().zoom || 1` (`normalizePoint`, `normalizeRect`).
  - `resolveDropSlot(pointer, zoneRects, chipRects)` computes exact insertion indices across wrapped multi-line `.flex_wrap()` rows (placing before a chip when the pointer is on a row above or on the same row left of the chip's midpoint).
  - Supports both **Palette → Canvas** (`insertSegmentAt(rowIndex, side, slotIndex, type)`) and **Canvas → Canvas** reorder / cross-side / cross-row moves with a floating drag ghost, highlighted Left/Right drop zone, and crisp `2px` accent insertion caret.
- **Workbench Chrome & Inspector Refinement**:
  - Unified `44px` single-row header containing Machine selector, Target switcher, `Presets ▾` popup trigger, secondary Snapshots/Real Test actions, primary `Apply…` CTA, and overlay `×` close button.
  - Zero-jitter hover-only action strip on canvas chips (fixed layout footprint so hovering never shifts neighbors).
  - Tabbed `Segment | Style & Target` right Inspector using native pill toggles to eliminate vertical crowding.
  - Codex workbench receives a matching `34px` subheader and live preview pills for item parity with the Tier 1 workbench.

### 7.10 Phase 2 Vertical Slices & Verification Plan

1. **Wave 1A (`core/schema.js`, `core/capabilities.js`, `core/mocks.js`, `core/renderer.js`, `core/runtime-bundle.js`, `core/pi-extension-bundle.js`, `core/codex-items.js`, `core/adapters/antigravity.js`)**: Real-agent payload calibration + Split Divider engine + `tests/real-payloads.test.js` (including real `node` execution of generated runner and dynamic `import()` of generated Pi extension).
2. **Wave 1B (`core/machines.js`, `core/drag-layout.js`, `core/host-scripts.js`, `host-ports.js`, `core/backups.js`, `core/adapters/claude.js`, `core/real-test.js`, `core/controller.js`)**: Dual-port remote multi-machine support + drag/width layout math + Phase 2 controller actions + `tests/remote-machines.test.js` & `tests/drag-layout.test.js`.
3. **Wave 2 (GPUI views: `main.js`, `preview-view.js`, `canvas-view.js`, `inspector-view.js`, `modals-view.js`, `codex-view.js`)**: Unified `44px` header + Machine selector + `Presets ▾` popup + overlay `×`/`Esc`, zero-shift `[Sim | Live]` preview + draggable `48..200` cols handle + authentic bold/dim, two-line palette mini-previews, direct-manipulation drag & drop + horizontal `LEFT | [Divider] | RIGHT` canvas rows, tabbed Inspector, Codex parity.
4. **Wave 3 (Verification & Docs)**: `./scripts/check.sh status-bar-editor`, live macOS sandbox visual & real-input verification (overlay close, width drag, palette/canvas drag & drop, `[Sim | Live]` toggle + popup, remote machine selector & offline guard), refresh `preview.png`, update `RECIPE.md` & `README.md`.

### 7.11 Arbor Settings Quick Entry (`arborSettings` Manifest Integration)

- **Manifest Registration (`mod.json`)**: Declares `"arborSettings": { "id": "status-bar-editor", "title": "Status Bar", "order": 60 }` matching Arbor's ADR 0017 `Settings Extensions` contract so Arbor Settings discovers the tab automatically without cross-piece imports.
- **GPUI-Free Entry Seam (`core/settings-entry.js`)**: Owns embedded-mode detection (`embedded === true` or `overlayMode === "arbor-settings-tab"`), launch-prop normalization (`initialTab`, explicit `initialMachine` including `null` for Local `"This computer"`, and `initialAction` `"apply"` / `"snapshots"`), close-before-open overlay handoff (`herdr.closeOverlay(overlayId)` before `openOverlay` or `tab.new` so dialogs never stack), and state projection for Target adoption badges, multi-host pills, offline gating, and Snapshot counts.
- **Embedded Companion View (`settings-entry-view.js`)**: Renders inside Arbor Settings' `580 × 547` body (`t.popover` background, zero duplicate chrome or Esc/close controls) with Quick Launch (**Open Editor** / **Open in Tab**), clickable Target rows jumping directly to each Target tab, and Quick Actions (**Apply Changes…** and **Snapshots & Restore**). Embedded mode skips standalone `InputState` setup, focus capture, and `herdr.nextCommand()` consumption while keeping live hydration and machine-connectivity refresh active.
