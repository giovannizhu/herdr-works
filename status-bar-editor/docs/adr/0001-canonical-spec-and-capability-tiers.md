# 0001 — Canonical Status Spec with Two-Tier Capability Model

## Context

The four Targets supported by Status Bar Editor expose genuinely asymmetric customization contracts:

- **Claude Code** (`~/.claude/settings.json` `statusLine`) and **Antigravity CLI** (`~/.gemini/antigravity-cli/settings.json` `statusLine` + `usageIndicators`) pipe session JSON to an external shell command and render multi-line ANSI `stdout`.
- **Pi Coding Agent** (`~/.pi/agent/extensions/*.js`) executes an in-process extension calling `ctx.ui.setFooter((tui, theme, footerData) => Component)` with full multi-line ANSI/theme layout control and access to `sessionManager`, `model`, `getContextUsage()`, and `footerData`.
- **Codex CLI** (`~/.codex/config.toml` `[tui]`) natively configures a single-row ordered array (`status_line = [...]`) chosen from 33 built-in `StatusLineItem` identifiers plus `status_line_use_colors` (free-form custom output requires an MCP server wired to `status_line_provider`, which is deferred beyond v1).

Forcing all four Targets through a lowest-common-denominator model would strip multi-row layouts, progress bars, threshold colors, and rich telemetry from Claude Code, Antigravity, and Pi. Pretending Codex supports arbitrary multi-row ANSI rendering would produce broken expectations.

## Decision

1. Maintain one **Canonical Status Spec** (`spec.json`) with two layers:
   - **`shared`** (`Shared Profile`): visual style (separator style, bar style, color palette) and 1–3 rows of Left/Right Segments for Tier 1 Targets.
   - **`targets`**: per-Target entries for `claude`, `antigravity`, `pi` (`inheritShared: boolean`, optional override rows/style, plus Target-native options such as Claude's `padding`/`refreshInterval`/`hideVimModeIndicator` and Antigravity's `enabled`/`padding`/`stack_with_default`/`usageIndicators`), and `codex` (ordered list of canonical `StatusLineItem` IDs plus `useColors: boolean`).
2. Model Target differences explicitly in a single GPUI-free capability registry (`core/capabilities.js`):
   - **Tier 1 (Programmable Canvas)**: `claude`, `antigravity`, `pi` share the row/slot visual canvas and filter the Segment Palette by Target availability (unsupported segments stay visible with clear capability badges rather than silently failing).
   - **Tier 2 (Declarative Item List)**: `codex` renders a dedicated categorized 33-item picker & orderable list with live Codex-style preview and a one-click **"Sync from Shared"** bridge that best-effort maps overlapping Shared Segments into Codex item IDs while reporting skipped visual-only settings.
3. Keep v1 strictly scoped to **global** configuration paths (`~/.claude/settings.json`, `~/.gemini/antigravity-cli/settings.json`, `~/.codex/config.toml`, `~/.pi/agent/extensions/herdr-status-bar.js`). Project-local configs, multi-machine remote apply, and Codex MCP `status_line_provider` are recorded in `status-bar-editor/TODO.md`.

## Consequences

- Users configure one Shared Profile once and get consistent visual bars across Claude Code, Antigravity, and Pi, while still exposing each Target's unique fields (`prompt_cache`, `subagents`, `extension_statuses`, etc.).
- Codex remains 100% lossless on round-trip import/export of `[tui] status_line` and `status_line_use_colors` with zero fake promises or hidden MCP daemons.
- Extending v2 with Codex MCP `status_line_provider` or project-local scopes requires adding an adapter mode without changing the Canonical Status Spec root structure.
