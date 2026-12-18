# Built-in locale catalogs that follow Arbor's Display Language

Status: accepted

Agy Auto Resume is shown as its own panel and as a tab in Arbor Settings, so English-only text next to a translated Arbor looked broken. The mod now ships eight static, GPUI-free catalogs in `mods/agy-auto-resume/core/locales/` (`en`, `zh-CN`, `zh-TW`, `ja`, `ko`, `es`, `fr`, `de`), the same set as Arbor (see Arbor's ADR 0008). It has no language setting of its own. `core/i18n.js` reads `shared("herdr-works.arbor.settings").locale` in `render`, so a language switch in Arbor re-renders this panel live. Without Arbor, the text stays English.

## Decision

- **Translate at render time.** GPUI-free core modules (protocol, controller, installer) never format text for display. They emit `msg(key, params)` descriptors, and the view resolves them with `tr.msg()` when it renders. That way progress steps, busy captions and errors already on screen follow a language switch too. A param can be another descriptor, or an array of them (installer notes, joined with `; `).
- **Raw machine text stays verbatim.** These are plain strings and are never translated: stderr, host daemon notices, Go binary errors, command lines, and file contents.
- **Only the names stay in English.** The product name "Agy Auto Resume", the `Esc` keycap and CLI names (`herdr-agy-resume`, `hc`, `gh`, Go) are not translated.
- **Tab titles come from Arbor Settings.** The Settings tab title is localized through `arborSettings.titles` in `mod.json` (Arbor's ADR 0017).
- **The runtime is shared, the catalogs are not.** `core/i18n.js` is byte-identical to Status Bar Editor's copy. Only `core/locales/*.js` differ.

## Considered Options

- **Import Arbor's catalogs**: This would couple a standalone piece to Arbor's file layout and key namespace. Agy Auto Resume must still install and work without Arbor.
- **Translate in core modules**: Text would be frozen in the language that was active when a step or error happened, and core tests would depend on a locale.
- **`Intl` / runtime locale data**: Herdr mods run without a guaranteed `Intl` locale database, so static catalogs are the only reliable choice.

## Consequences

- Every new user-visible string needs a key in all eight catalogs, with identical `{placeholder}` names and `.one`/`.other` plural pairs. `tests/i18n.test.js` checks key and placeholder parity, and checks that every key the mod references exists in `en`.
- Core tests check descriptors in their English form with `localizeMessage("en", …)`.
