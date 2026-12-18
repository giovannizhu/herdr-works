# 0004 — Built-in locale catalogs that follow Arbor's Display Language

Status: Accepted

## Context

Translate draws its own floating surfaces (Loupe HUD, quiet lines, Setup card, error strip, folded paragraphs, Expand card, Composer, Paused Pill, and Settings dialog) and also mounts as the **Translate** tab inside Arbor Settings. With Arbor set to another language, English-only chrome in Translate looked inconsistent beside the rest of the workspace.

## Decision

- **Eight static catalogs, no UI language setting of its own.** `mods/translate/core/locales/` ships `en`, `zh-CN`, `zh-TW`, `ja`, `ko`, `es`, `fr`, and `de` as frozen, flat, dotted, alphabetically sorted key maps — the same eight locales as Arbor (Arbor ADR 0008). Translate's own Reading Language and Agent Language govern terminal translation only. `core/i18n.js` reads `shared("herdr-works.arbor.settings").locale` on every `render` (and Loupe includes it in its poll redraw signature), so switching Display Language in Arbor updates open surfaces live. Without Arbor, UI text stays English.
- **Byte-identical runtime, piece-owned catalogs.** `core/i18n.js` is copied byte-for-byte from `status-bar-editor` and `agy-auto-resume` with zero GPUI, Herdr, or `Intl` dependencies; only `core/locales/*.js` are specific to Translate.
- **Translate at render time.** GPUI-free core modules (`core/error-text.js`, `core/loupe-engine.js`, `core/shortcut.js`) emit `msg(key, params)` descriptors so notices, errors, folded-piece placeholders, quiet lines, and shortcut messages already on screen follow live language switches. `LANGUAGES` in `core/settings.js` keeps canonical English data and is translated by `language.<code>` at render time. Input placeholders (`InputState` / `TextareaState`) are fixed at creation and follow the active locale at open time.
- **What stays verbatim.** Product, tool, and protocol names (`Herdr`, `GPUI`, `Arbor`, `Google Cloud Translation`, `gcloud`, `ADC`, `PATH`, `Esc`, `Tab`, `v2`/`v3`), filenames and env/header names (`keys.json`, `secrets.json`, `GOOGLE_TRANSLATE_API_KEY`, `x-goog-user-project`), CLI commands, key chords (`cmd-shift-y`), layout/pane/program names, raw host/delivery errors, units (`KB`, `MB`, `px`), and symbols (`✕`, `×`) are never translated.
- **Tab title comes from Arbor Settings.** The Settings tab title is localized through `arborSettings.titles` in `mod.json` (Arbor ADR 0017).

## Considered Options

- **Import Arbor's catalogs**: Couples a standalone piece to Arbor's layout and key namespace; Translate must still work without Arbor.
- **Follow Translate's Reading Language**: Reading Language is for terminal output (a user may keep Herdr's UI in English while reading another language, or vice versa). Following Arbor's Display Language keeps all workspace chrome aligned.
- **Translate inside `core/`**: Freezes notices and errors in whatever locale was active when they were created and makes core tests depend on a locale.

## Consequences

- Every new user-visible string needs a key in all eight catalogs with identical `{placeholder}` names and `.one`/`.other` plural pairs. `tests/i18n.test.js` enforces catalog parity, `core/i18n.js` byte parity, key coverage, and no orphan keys.
- Core tests inspect descriptors in English with `localizeMessage("en", …)`.
- Compact controls are widened for longer localized strings: the Paused Pill is 108px wide (up from 86px) for `En pausa` / `En pause` / `Pausiert`, the language triggers in Settings are 240px wide (up from 208px) for German/French names like `Chinesisch (traditionell)`, and the inline Setup card is 460px wide (up from 420px) so localized save buttons and hints fit cleanly.
