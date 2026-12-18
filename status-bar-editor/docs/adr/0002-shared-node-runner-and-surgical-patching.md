# 0002 — Shared Zero-Dependency Node Runner, Thin Pi Extension, and Surgical Config Patching

## Context

Three real-world failure modes break status bar generators:

1. **Shell/jq fragility & `sh -c` PATH loss**: Bash + `jq` scripts fail when `jq` is absent, miscompute wide-character/emoji widths, and drift visually from GUI previews. Furthermore, Claude Code and Antigravity execute `statusLine.command` via non-interactive `sh -c`, which often omits `nvm`, `fnm`, `volta`, `mise`, or Homebrew directories from `PATH`. Also, Herdr's sandboxed `fs/promises` does not expose `chmod`.
2. **Destructive config rewrites**: User global configs (`settings.json` and `config.toml`) hold permissions, hooks, MCP servers, profiles, and hand-written comments. Rewriting `~/.codex/config.toml` through a generic JSON/TOML serializer strips comments and reorders unrelated sections; writing invalid types to `~/.gemini/antigravity-cli/settings.json` triggers Antigravity's startup Settings Error screen.
3. **Preview vs terminal drift**: Separate layout logic in GPUI and in target scripts quickly diverges on truncation widths, separators, and threshold colors.

## Decision

1. **Isomorphic GPUI-Free Renderer (`core/renderer.js`)**:
   - Pure JavaScript module outputting structured `StyledSpan[][]` (`{ text, fg, bg, bold, dim, link }`) given `(spec, normalizedState, width)`.
   - The GPUI preview view maps `StyledSpan[][]` directly onto `herdr.theme()` (`ansi0`..`ansi15`, `background`, `foreground`, `dim`) using the user's `settings().font_family`.
   - The generated runtime serializes the exact same `StyledSpan[][]` to ANSI SGR (and optional OSC 8 hyperlinks for Claude Code).
2. **Shared Zero-Dependency Node ESM Runner (`runtime/runner.mjs`) for Claude Code and Antigravity**:
   - Invoked via absolute resolved `node` (or `bun`) path discovered at Apply time through `herdr.exec` — e.g. `"/path/to/node" "~/.config/herdr-app/data/herdr-works/status-bar-editor/runtime/runner.mjs" --agent=claude`.
   - Eliminates `jq` and `chmod +x` requirements, works across macOS/Linux/Windows, handles Unicode display widths accurately, and reads `spec.json` directly so subsequent spec updates take effect without changing `settings.json` (except when native options like `padding` or `refreshInterval` change).
   - Optional git working-tree status lookup uses a bounded 300ms timeout and a 2-second per-`cwd` cache so the runner stays well inside Antigravity's 5s timeout / 30-failure circuit breaker.
3. **Thin Self-Contained Pi Extension (`~/.pi/agent/extensions/herdr-status-bar.js`)**:
   - Written as plain ES module JS (zero external npm imports; works with Pi's `jiti` loader regardless of `@earendil-works/*` vs `@mariozechner/*` package renames).
   - Attaches `ctx.ui.setFooter(...)` on `session_start`, registers `/herdr-status` to toggle on/off in-session, renders `footerData.getExtensionStatuses()` when enabled, and watches `spec.json` with a debounced `fs.watch` (cleaned up on `dispose()` and `session_shutdown`) for instant live updates without `/reload`.
   - Scans `~/.pi/agent/extensions/` for other files mentioning `setFooter` and surfaces a clear collision warning before Apply.
4. **Surgical, Non-Destructive Config Patching**:
   - **JSON (`claude`, `antigravity`)**: Parse existing JSON, patch ONLY `statusLine` (and `usageIndicators` for `antigravity`), preserve all unknown/unrelated keys, validate schema types strictly, and write atomically via `herdr.writeTextFile(path, text, expected)`.
   - **TOML (`codex`)**: Use a dedicated line- and section-preserving TOML patcher (`core/toml-patch.js`) that modifies ONLY `status_line` and `status_line_use_colors` inside `[tui]` (creating `[tui]` at EOF only if missing) while preserving every comment, blank line, and unrelated table byte-for-byte.

## Consequences

- Preview fidelity matches live terminal output closely because both run the exact same layout and width engine.
- Editing and saving `spec.json` updates running Pi sessions immediately and running Claude/Antigravity sessions on their next event tick without re-patching `settings.json` unless native keys changed.
- If `node` cannot be found on the machine during Apply, the confirmation dialog surfaces a clear actionable warning instead of writing a broken `command`.
