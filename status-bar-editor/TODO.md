# TODO — status-bar-editor

Deferred ideas and post-Phase 2 enhancements tracked inside this piece.

- **Shipped in v1**: Global configuration editing, live preview, safe surgical Apply, named Snapshots, and automatic Target Backups / One-Click Restore across Claude Code, Antigravity CLI, Codex CLI (native built-in items), and Pi Coding Agent.
- **Shipped in Phase 2**:
  - [x] **Multi-machine remote deployment**: Header machine selector (`herdr.machines()` + `hc machine ls --json`), dual-port `targetPorts` / `localStoragePorts` split (ADR 0004), remote runtime bundle deployment (`runner.mjs` + `spec.json`), host-scoped local backups (`hosts/<slug>/backups/`), and offline/`needs_login` safety guards.
  - [x] **Verified real-agent payload contracts & Split Divider**: Calibrated against `agy 1.5.28`, `claude 2.1.330`, `codex 0.173.0`, and `pi 1.5.0`; profile-level `splitDivider` (`space` | `rule` | `dotted` | `dashed` | `bar` | `custom`).
  - [x] **Direct-manipulation workbench UX**: Zoom-normalized drag & drop (Palette → Canvas and Canvas → Canvas), continuous draggable preview width (`48..200 cols` with soft-snap), zero-shift `[Sim | Live]` Run Real Test, authentic bold/dim preview, live palette mini-previews, tabbed Inspector, and overlay `×` / `Esc` dismiss.

## Backlog (Post-Phase 2)

- [ ] **Codex MCP `status_line_provider` bridge**: Offer an optional local MCP server (paired with `[tui] status_line_provider = { server = "...", tool = "..." }` in `~/.codex/config.toml`) so Codex users who want multi-segment/custom formatting beyond the 33 native `StatusLineItem` IDs can opt into Tier 1 programmable rendering.
- [ ] **Project-local configuration scope**: Add a Global / Project scope switcher targeting the active Herdr Space's `.claude/settings.json`, `.codex/config.toml`, and `.pi/extensions/`, with effective-config inheritance preview.
- [ ] **Custom shell & environment segments**: Allow user-defined command or `$ENV_VAR` segments for Claude Code and Antigravity with configurable timeout, TTL cache, regex/JSON extraction, and safe-command warnings.
- [ ] **Import & export shareable Preset bundles**: Export/import single-file JSON theme presets via clipboard or `herdr.pickFiles()`, plus optional migration importers for popular third-party Claude statusline tools (e.g., `ccstatusline`).
- [ ] **Terminal title editor (`title` / `terminal_title`)**: Companion mode to visually edit Antigravity CLI's `title` script (`~/.gemini/antigravity-cli/settings.json`) and Codex CLI's `[tui] terminal_title = [...]` array alongside status bars.
- [ ] **Live session payload capture**: Opt-in debug switch in `runner.mjs` to save the latest sanitized `stdin` JSON payload from a real running Claude Code or Antigravity session so users can preview against real session telemetry in addition to mock scenarios.
- [ ] **Custom RGB / TrueColor & Nerd Font glyph picker**: Interactive hex/RGB color swatch editor, Nerd Font icon picker with fallback detection, and smooth gradient progress bars.
- [ ] **Cross-device sync guide**: Document a recommended syncing pattern so `spec.json` and named Snapshots stay in sync across Devices while per-machine absolute `node` paths re-resolve locally.
