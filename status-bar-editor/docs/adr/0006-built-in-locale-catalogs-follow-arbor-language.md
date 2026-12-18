# 0006 — Built-in locale catalogs that follow Arbor's Display Language

Status: Accepted

## Context

Status Bar Editor opens as its own dialog, as a tab, and inside **Arbor Settings → Status Bar**. With Arbor set to another language, English-only text in the editor looked broken. The editor also has a lot of text that is not UI chrome: segment and Codex item names, preset and scenario labels, adapter warnings, and Apply/recovery errors raised deep in `core/`.

## Decision

- **Eight static catalogs, no language setting of its own.** `mods/status-bar-editor/core/locales/` ships `en`, `zh-CN`, `zh-TW`, `ja`, `ko`, `es`, `fr` and `de` as frozen, flat, dotted key maps, the same set as Arbor (Arbor's ADR 0008). `core/i18n.js` reads `shared("herdr-works.arbor.settings").locale` on every `render`, so a language switch in Arbor re-renders the editor live. Without Arbor, the text stays English.
- **The runtime is shared, the catalogs are not.** `core/i18n.js` is byte-identical to Agy Auto Resume's copy. Only `core/locales/*.js` differ.
- **Translate at render time.** GPUI-free core modules (adapters, backups, apply transaction, controller, real test) store and throw `msg(key, params)` descriptors instead of English text. Pure projections take a `tr` argument that defaults to English. A thrown `Error` keeps an English `message` for logs and carries its descriptor in `err.i18n`, which the view renders with `tr.msg()`. Notices and errors already on screen therefore follow a language switch.
- **Catalog data stays English and is translated by id.** `capabilities.js`, `codex-items.js`, `schema.js` presets and `mocks.js` scenarios keep their English labels as canonical data. `core/ui-text.js` resolves each display name through `segment.<type>.*`, `codexItem.<id>.*`, `preset.<id>.*` and `scenario.<id>.*` keys.
- **What stays verbatim.** These are never translated: product names (Status Bar Editor, Claude Code, Antigravity CLI, Codex CLI, Pi Coding Agent), config keys, file paths, commands, keycaps, Codex `StatusLineItem` ids, mock payload sample values, runner stdout/stderr, host error text and TOML parser details.
- **Tab title comes from Arbor Settings.** The Settings tab title is localized through `arborSettings.titles` in `mod.json` (Arbor's ADR 0017).

## Considered Options

- **Import Arbor's catalogs**: This would couple a standalone piece to Arbor's file layout and key namespace. The editor must still work without Arbor.
- **Translate inside `core/`**: Text would be frozen in the language that was active when a notice was raised, and core tests would depend on a locale.
- **Translate the catalog data in place**: This would break the English ids and labels that specs, snapshots and Codex mappings rely on.

## Consequences

- Every new user-visible string needs a key in all eight catalogs, with identical `{placeholder}` names and `.one`/`.other` plural pairs. `tests/i18n.test.js` checks this. It also checks that every key the mod references, and every key built from catalog data, exists in `en`.
- Core tests check descriptors in their English form with `localizeMessage("en", …)`.
- Internal invariant errors that only a bug can trigger stay plain English.
