# 0006 — Built-in locale catalogs that follow Arbor's Display Language

Status: Accepted

## Context

Account Manager opens as a docked panel, as a tab, as an overlay dialog, and inside **Arbor Settings → Accounts**. With Arbor set to another language, English-only text in Account Manager looked broken alongside a translated Arbor shell.

## Decision

- **Eight static catalogs, no language setting of its own.** `mods/account-manager/core/locales/` ships `en`, `zh-CN`, `zh-TW`, `ja`, `ko`, `es`, `fr`, and `de` as frozen, flat, dotted key maps, matching Arbor's supported locales (Arbor ADR 0008). `core/i18n.js` reads `shared("herdr-works.arbor.settings").locale` on every `render`, so a language switch in Arbor re-renders Account Manager live. Without Arbor, the text stays English.
- **The runtime is shared, the catalogs are not.** `core/i18n.js` is byte-identical to `agy-auto-resume`, `status-bar-editor`, and `translate`. Only `core/locales/*.js` differ.
- **Pure projections take `tr`; stateful/async modules emit `msg(key, params)` descriptors.** Pure projection and formatting modules in `core/` remain GPUI-free and accept an optional translator `tr` defaulting to English (`createTranslator("en")`). Stateful or asynchronous `core/` modules emit `msg(key, params)` descriptors resolved at render time via `tr.msg()`, so notices, progress messages, and errors follow live locale switches.
- **Canonical protocol and catalog boundaries.** `core/shared-bridge.js` stays canonical English as a locale-independent cross-mod protocol. `TIERS` in `core/tiers.js` keeps its canonical English metadata and CLI flags and is translated by key (`tier.<key>.label`, `tier.<key>.fieldLabel`, `tier.<key>.placeholder`). `InputState` placeholders follow the active locale at `init` time. The **Arbor Settings** tab title is localized through `arborSettings.titles` in `mod.json` (Arbor ADR 0017).
- **What stays verbatim.** Never translated: product, CLI, tool, platform, and keycap names (`Account Manager`, `Claude Code`, `Magpie`, `herdr-accounts`, `claude`, `hc`, `gh`, `Go`, `mise`, `Homebrew`, `PATH`, `Fish`, `IDEs`, `macOS`, `Linux`, `Windows`, `WSL`, `Esc`), file paths, commands, environment variable names, account IDs, emails and orgs, model IDs, Claude Code effort tokens (`low`, `medium`, `high`, `xhigh`, `max`), and raw Go CLI output (`error.message`, `hint`, `warningDetail`, `activePointer.detail`, `magpie.detail`, stderr).

## Considered Options

- **Import Arbor's catalogs**: This would couple a standalone piece to Arbor's file layout and key namespace. Account Manager must still install and work without Arbor.
- **Translate inside stateful `core/` modules**: Text would be frozen in the locale active when an action or error happened, and core tests would depend on a locale.
- **`Intl` / runtime locale data**: Herdr mods run without a guaranteed `Intl` locale database, so static catalogs are the only reliable choice.
- **Translate `TIERS` or `shared-bridge.js` in place**: This would break canonical cross-mod contracts and CLI/form mappings.

## Consequences

- Every user-visible string needs a key in all eight catalogs, with identical `{placeholder}` names and `.one`/`.other` plural pairs. `tests/i18n.test.js` checks key, placeholder, and plural parity, and checks that every referenced key exists in `en` with no orphan keys.
- Core tests check descriptors in their English form with `localizeMessage("en", …)`, and pure projections default `tr` to English so existing tests remain English unless a translator is passed.
- Internal invariant errors that only a bug can trigger stay plain English.
