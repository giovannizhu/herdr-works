# herdr-works: agent guide

Layouts and mods for **Herdr** (`herdr-app` + `herdr-core`). Each work is a self-contained folder that installs on its own. Arbor (`arbor/`) is the first work and the main layout.

## Before you change anything

- Read [`CONTRIBUTING.md`](CONTRIBUTING.md): section 4 for coding standards, section 5 for Herdr runtime gotchas (popup heights, coordinates, cold start, file I/O, multi-machine commands).
- Read the work's `RECIPE.md`, `GLOSSARY.md`, and the ADRs under `<work>/docs/adr/` that touch the area. Use the glossary's terms and avoid the ones under `_Avoid_`.
- Look up exact GPUI builders and `herdr` runtime signatures in the type definitions and shipped mods that come with your Herdr install, not from memory.

## Rules

- **English in the repository**: files, comments, canonical (`en`) UI labels, and commit messages. Exceptions: `README.zh-CN.md`, built-in locale catalogs (`**/core/locales/*.js`, `**/core/i18n*.js`) and their tests, and localized Arbor Settings tab titles in `mod.json` (`arborSettings.titles`, Arbor ADR 0017).
- **Zero environment leakage**: no host names, IPs, machine names, user names, local absolute paths, or credentials in tracked files. Test fixtures use made-up paths such as `/Users/alice`. Private strings to guard against go in the untracked `.leakcheck` file.
- **Plain, auditable JavaScript**: no minifier, bundler, or compiled assets.
  - Exception (`account-manager/` and `agy-auto-resume/`): `account-manager/` keeps its host account and routing engine in the `herdr-accounts` Go executable (`account-manager/cli/`, [ADR 0001](account-manager/docs/adr/0001-go-single-binary-host-engine-and-harness-contract.md)), and `agy-auto-resume/` keeps its persistent Host Daemon in the `herdr-agy-resume` Go executable (`agy-auto-resume/cli/`, [ADR 0001](agy-auto-resume/docs/adr/0001-host-daemon-is-a-go-binary.md)). Both mods stay plain JavaScript; this is not precedent for works that do not require a standalone host executable.
- **One folder per work**: `RECIPE.md`, `preview.png`, `mods/`, `layouts/`, `themes/`, `keys.json`, `templates/`, `tests/`, `GLOSSARY.md`, `docs/adr/`. Scaffold with `./scripts/new-work.sh <work>`.
  - Exception (standalone mod packages): `arbor-peek/` and `arbor-canopy/` ship standalone copies of Arbor's `arbor-toast` and `arbor-pane` + `arbor-status` mods (with no `layouts/`) so any layout can install them independently; keep their mod files in sync with `arbor/mods/`.
- **Namespaces**: persist files under `${appHome()}/data/herdr-works/<work>/` and name shared keys `herdr-works.<work>.<key>`.
- **Mirrors**: a `core/` module shared by several mods is a byte-identical copy in each, declared in `<work>/mirrors.json`. Edit one copy, then run `./scripts/mirror.sh <work> --fix`.

## Herdr / GPUI invariants

1. **Native GPUI**: build trees with `gpui-kit` and `gpui-base`, schedule with `cx.timer`, animate with `.spin(ms)`, `.frames(...)`, `.loop(...)`, or `.transition(...)`. No `setTimeout`, `setInterval`, or DOM APIs.
2. **Callback-scoped `cx`**: use only the `cx` passed to the active `init`, `render`, event handler, `cx.spawn`, or `cx.timer` callback.
3. **Check-safe and cold-start-safe**: put tasks, I/O, `exec`, and `hc` in an idempotent `startLiveRuntime(cx)` that bails while `herdr.checking?.() || !herdr.window()`; call it from `init()` and again from `render(cx)`. Pause polling while `window()?.visible === false`.
4. **Theme tokens and multiple machines**: style with `theme()` tokens; reserve `working`, `blocked`, and `done` colors for agent status. Pass `{ cwd: space.folder, on: space.machine }` to `exec()` and `{ on: space.machine }` to `readTextFile()`.
5. **GPUI-free core**: logic in `mods/<mod>/core/` imports nothing from `gpui-kit`, `gpui-base`, or `herdr`, so `node --test` can run it.
6. **Bounded `close(cx)`**: release timers, folder watches, and child processes within Herdr's 250 ms quit budget.

## Definition of done

1. `./scripts/check.sh <work>` exits 0 (`RECIPE.md` structure and placeholders, JSON, GPUI hygiene, leakage, mirrors, Go `cli/` vet/test/Windows build when present, `herdr-app check`, `node --test`).
2. For anything users see: verify it in a live Herdr as described in `CONTRIBUTING.md` section 8, including every overlay or popup you touched.
3. `<work>/RECIPE.md` (all six sections) and the works tables in `README.md` and `README.zh-CN.md` match what ships.
