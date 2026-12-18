# Contributing

Thanks for helping. This guide covers how the repository is laid out, the checks every change must pass, the coding standards reviewers apply, and the Herdr runtime behaviour that is easy to get wrong.

## 1. Repository layout

Every work lives in its own folder and shares nothing with the others:

```
<work>/
├── RECIPE.md        what it does, what it touches, how to verify it
├── preview.png
├── mods/<mod>/      mod.json, main.js, view modules, core/ (GPUI-free logic)
├── layouts/         layout JSON and previews
├── themes/
├── keys.json        suggested keybindings
├── templates/       hc agent templates
├── tests/           node --test suites
├── GLOSSARY.md      the work's vocabulary
├── docs/adr/        the work's architecture decisions
└── mirrors.json     shared core/ modules copied into several mods
```

Repository-wide files (`README.md`, `CONTRIBUTING.md`, `AGENTS.md`, `GLOSSARY.md`, `GLOSSARY-MAP.md`, `install.sh`, `scripts/`, `.githooks/`) stay at the root.

- Scaffold a new work with `./scripts/new-work.sh <work> [--mod <name>] [--layout <name>]`.
- Persist mod files under `${appHome()}/data/herdr-works/<work>/` and name shared keys `herdr-works.<work>.<key>`.
- Add the work to the table in both `README.md` and `README.zh-CN.md`.
- **Exceptions**:
  - **Host Go executables (`account-manager/`, `agy-auto-resume/`)**: works that must run outside Herdr (shell hooks, PATH shims, or a persistent Host Daemon) keep a zero-dependency Go module under `<work>/cli/` (`herdr-accounts` and `herdr-agy-resume`), while their Herdr mods stay plain JavaScript. Their release workflows under `.github/workflows/` trigger only on `<work>-v*` / `<binary>-v*` tags and pass `--latest=false`.
  - **Standalone mod packages (`arbor-peek/`, `arbor-canopy/`)**: mod-only works (no `layouts/`) that package individual Arbor mods (`arbor-toast`, and `arbor-pane` + `arbor-status`) for use in any layout. Keep their mod copies in sync with `arbor/mods/`.

## 2. Language

Write every file, code comment, canonical (`en`) UI label, and commit message in English. Three exceptions:

- `README.zh-CN.md`, the Simplified Chinese homepage. Keep it in step with `README.md`.
- Built-in locale catalogs (`**/core/locales/*.js`, `**/core/i18n*.js`) and their tests, which hold translations and endonym language labels. Automated key and placeholder parity checks against `en` guard them (see [Arbor ADR 0008](arbor/docs/adr/0008-static-builtin-locale-catalogs.md)).
- Localized Arbor Settings tab titles in a mod's `mod.json` (`arborSettings.titles`, [Arbor ADR 0017](arbor/docs/adr/0017-manifest-declared-settings-extensions.md)).

## 3. Checks

```sh
git config core.hooksPath .githooks   # once per clone: runs the checks on commit
./scripts/check.sh <work>             # what CI runs
node --test <work>/tests/*.test.js    # logic tests only
```

`check.sh` exits non-zero on any of:

- a `RECIPE.md` missing one of its six sections, containing leftover `TODO(scaffold)` placeholders, larger than 48 KB, or with a first paragraph over 500 characters;
- invalid JSON;
- GPUI hygiene: `setTimeout`, `setInterval`, DOM globals, window queries on a callback `cx`, numeric `.line_height(N)`, a `main.js` whose `init()` bails on `!herdr.window()` without retrying from `render()`;
- a `core/` module that imports `gpui-kit`, `gpui-base`, or `herdr`, or a view module over 800 lines;
- duplicate ADR numbers, or a glossary `_Owner_:` path that does not exist;
- a layout that references a mod which is neither in the work nor shipped with Herdr;
- a Go module under `<work>/cli/go.mod` failing `go vet ./...`, `CGO_ENABLED=0 go test -count=1 ./...`, or `CGO_ENABLED=0 GOOS=windows GOARCH=amd64 go build -o /dev/null ./...` (skipped with a warning when `go` is not on `PATH`, unless `REQUIRE_GO=1`);
- drifted or undeclared mirror copies (fix with `./scripts/mirror.sh <work> --fix`);
- environment leakage: your home directory path, or any string listed in an optional, untracked `.leakcheck` file at the repository root (one host name, machine name, or user name per line);
- `herdr-app check` failing on a mod (skipped with a warning when `herdr-app` is not on `PATH`);
- a failing `node --test` suite.

## 4. Coding standards

Reviewers apply these on top of what `check.sh` enforces.

### 4.1 Domain and architecture

- **Use the work's vocabulary.** Every canonical UI label, tooltip, setting title, identifier, and `RECIPE.md` paragraph in `<work>/` follows `<work>/GLOSSARY.md` and the root `GLOSSARY.md`, avoiding terms listed under `_Avoid_`. Non-English catalogs map each glossary concept to one translation across every mod in the work.
- **Arbor text goes through i18n.** Inside `arbor/`, every user-visible string resolves through the shared translator (`createTranslator(locale)` / `t()` / `formatCount()` / `formatRelativeAge()` from `core/i18n.js`, with the live locale from `readSharedLocale(herdr)`), never an inline English literal. Add each new key to `en` and the seven other catalogs (`zh-CN`, `zh-TW`, `ja`, `ko`, `es`, `fr`, `de`) in the same change, give countable phrases `.one` / `.other` forms, keep `{placeholder}` names identical, and propagate edited `core/i18n.js` and `core/locales/*.js` to all five mods with `./scripts/mirror.sh arbor --fix`. Other works ship English only until they adopt their own ADR.
- **Honor ADRs.** A change inside `<work>/` follows the accepted decisions in `<work>/docs/adr/`, or supersedes one explicitly in the same change.
- **GPUI-free core.** State machines, sorting, tree projection, persistence, and CLI output parsers live in plain ES modules under `mods/<mod>/core/` with no `gpui-kit`, `gpui-base`, or `herdr` imports. Host I/O comes in through ports, so `<work>/tests/*.test.js` can exercise behaviour directly under `node --test`.
- **One owner per rule.** A glossary term with an `_Owner_:` line is decided only in that module. Don't re-derive an owned rule next to its owner; call the owner. A new rule that two or more surfaces must agree on gets a GPUI-free owner module and an `_Owner_:` line in the same change. A bug fix on one surface of an owned rule touches the owner.
- **Invariant tests over example tests.** A test for a shared rule iterates the whole catalog (every chip id, every row kind, every attention surface) and asserts the surfaces agree, so a new member is covered without a new test. Don't assert on source text that pins a literal value; assert the owner's exported constant or its behaviour.
- **Focused view modules.** Keep each GPUI view file under about 800 lines so one read captures the whole module. Extract sub-renderers before a file sprawls.

### 4.2 State, lifecycle, and persistence

- **Render runs before hydration.** GPUI calls `render(cx)` on the first frame, before async work started in `init()` has read disk state. Reconciling live `spaces()` / `terminals()` in those early renders must never queue a write that overwrites persisted records before hydration merges them in.
- **Scoped `cx`, loop-free shared state.** Use only the `cx` passed to the active callback (`init`, `render`, an event handler, `cx.spawn`, `cx.timer`); never store it on `this`. Compare serialized payloads before `setShared(key, value)`, and never write shared keys unconditionally inside `render()`.
- **Multi-machine parity.** Never assume a local path or local `exec` for a Space or Terminal. Pass `{ cwd, on: machine }` wherever `machine` can be non-null, guard local-only APIs (`watchFolder`, `pickFolder`, `writeTextFile`) when `machine !== null`, and don't prune a remote machine's persisted state while `machines()` reports it as `"loading"` or `"unavailable"`.
- **Faked host ports must exist live.** When a test injects a host capability (`viewportSize`, `layout`, `exec`, a `cx` stub), check that the production adapter calls an API that Herdr's `herdr.d.ts` / `gpui-kit.d.ts` declares, on the right receiver (ambient `window`, callback `cx`, or `herdr`). A fake that answers where the real call returns `undefined` keeps tests green while the feature is dead.

### 4.3 Visual and interaction craft

- **Color is for attention.** Reserve `theme().working`, `theme().blocked`, and `theme().done` for live agent and session states (`done` is blue in `graphite`, not an "online" green). Draw steady chrome with `foreground`, `muted`, `dim`, and `border`, and show host health or destructive actions without borrowing agent-status colors.
- **Arbor visual scale.** Inside `arbor/`, size type with `TYPE`, corners with `RADIUS`, and padding, spacing, and gaps with `SPACE` from the mod's mirrored `core/scale.js`. Take the ready green only from `readyInk(theme)` and disabled text only from `disabledInk(theme)`; never stack `opacity` on `dim` text. Snap new values to the nearest step (type ties round up, spacing and radius ties round down). A value that encodes a layout contract becomes a named geometry constant; an off-scale radius or font size also needs a commented entry in `GEOMETRY_CONSTANTS` in `arbor/tests/arbor-scale-hygiene.test.js`. See [`arbor/docs/recipe/shared.md`](arbor/docs/recipe/shared.md).
- **Popups need explicit heights.** Every `openOverlay({ kind: "popup" })` view sets a bounded pixel height, `.w_full().min_h(0).h(px)`, derived from its visible items (see 5.1).
- **Peek-style windows look like cards.** An `openOverlay({ kind: "window" })` that hosts live terminal output uses `frame: "none"` with card chrome (`popover` background, radius, shadow, and a recessed rounded `{ terminal }` well), not a bare system frame.
- **Match the approved design.** When implementing an approved mockup, compare it with a live screenshot side by side and keep row count, card size, and control heights within about 15%. If a layout slot clips those dimensions and no overlay can escape it, raise the constraint instead of squeezing rows to fit.
- **Hover actions never move layout.** Buttons revealed on hover (`+`, `×`, pin, archive) on compact rows or pills either occupy a reserved trailing slot or sit in an `.absolute()` strip that matches the surface under it. Inside `window_drag: true` regions, stop `left`, `right`, and `click` propagation on interactive strips, and dismiss hover cards on mouse-down or wheel scroll.

## 5. Herdr runtime gotchas

Non-obvious `herdr-app` and `gpui-kit` / `gpui-base` behaviour, verified against live macOS builds and Herdr's shipped mods.

### 5.1 Overlays and floating surfaces

- **`kind: "popup"` needs an explicit pixel height.** `openOverlay({ kind: "popup", width, height })` wraps the mod in an auto-sizing host capped at `height`. A `.size_full()` + `.flex_1().min_h(0)` root collapses the scrollable body to `0px`, leaving only fixed headers. Compute a bounded height from the visible sections and set `.w_full().min_h(0).h(computedPx)` on the root, as Herdr's shipped `new-menu` mod does.
- **`kind: "dialog"` has a definite frame.** `.size_full()` + `.flex_1().min_h(0).overflow_y_scrollbar().track_scroll(handle)` works directly. Close with `closeOverlay(props().overlay)`.
- **Hover cards escape narrow blocks through `Popup`.** Children of a narrow layout block (a `42px` top bar, say) clip to its bounds. Wrap the trigger in `Popup.new(id, triggerEl).anchor("top_left").when(open, (el) => el.content(cardEl))` from `gpui-base` to paint the card in a window-level layer. Track a hover token with `cx.timer.after(220, ...)` and clear it on any `on_mouse_down` or `on_scroll_wheel`.
- **The shipped `menu` mod is fixed-tab only.** It renders `tab: "pane" | "tab" | "space" | "global"`. Build custom context or launch menus as prop-routed popup modes of your own mod (`props: { overlayMode: "..." }`).
- **The root `"toast"` slot clips to `338×70px`.** Herdr's toast stack ignores `mod.json` `overlay.height` for notifications without `fitHeight`. For taller cards, have the `"toast"` receiver enqueue into `shared(...)`, close its own overlay at once (`cx.timer.after(0, ...)`), and render a `Popup.new(id, div().size(0)).anchor("bottom_right")` stack from a `0×0` floating anchor.
- **Closing a `kind: "window"` overlay needs its id.** `closeOverlay(id)` / `run("overlay.close", { id })` closes it; a bare `overlay.close` reaches only the top dialog or popup. Record the window's live id (its header sees it in `props().overlay`; a same-key reopen changes it). Herdr does not close a window whose layout has no `{ terminal }` block when the terminal it shows ends: watch `terminals()` and `machines()` yourself.
- **Window overlays and focus.** `openOverlay({ kind: "window", frame: "none", key, layout })` renders a frameless layout tree with a live `{ terminal }` block, local (`t7`) or remote (`<machine>/t7`). Because `pane.focus { terminal }` prefers a visible layout terminal block over a model pane, a Focus action inside such a window must `closeOverlay(overlayId)` before dispatching `space.select` → `tab.select` → `pane.focus`. When a mod mounts itself inside overlay blocks via `props().role`, branch early in `init()`, `render()`, and `close()` so helper instances never run the host mod's loops.

### 5.2 Per-mod import sandbox

- **Each mod is its own import root.** `herdr-app` resolves every ES module `import` against `mods/<mod>/` and rejects `../sibling-mod/...` paths and symlinks that leave the folder.
- **Multi-mod works.** Keep each mod's pure helpers in `mods/<mod>/core/`. Share live state across mods through `shared("herdr-works.<work>.*")` / `setShared(...)`, comparing serialized values before writing. When several mods need the same pure module, keep one byte-identical copy per mod, declare the group in `<work>/mirrors.json`, edit one copy, and run `./scripts/mirror.sh <work> --fix`.

### 5.3 Coordinates, scrolling, and flex layout

- **Window pixels vs logical pixels.** `on_size_change` sizes and mouse event coordinates (`e.position`, `e.bounds`) are window pixels; `.w()`, `.h()`, `.left()`, and `ScrollHandle` metrics are logical pixels. Divide by `settings().zoom || 1` before mixing them.
- **Window size comes from the ambient `window`.** `viewport_size()`, `bounds()`, and `mouse_position()` live on the global `window`; the callback `cx` has none of them, so `cx?.viewport_size?.()` is silently `undefined` live while tests that inject a size still pass. Read `window.viewport_size()` inside a host call and wrap it in `try` / `catch`. Arbor's mirrored `core/viewport.js` does this.
- **Horizontal wheel panning.** `ScrollHandle` has no horizontal `set_offset(x)`. Pan single-row strips with an `.overflow_hidden()` viewport that handles `.on_scroll_wheel`, and an inner `.relative().left(-scrollX)` strip measured with `.on_size_change`.
- **Wrap gaps and clamping.** Use `.gap_x(px)` / `.gap_y(px)` on `.flex_wrap()` containers (`row_gap` / `column_gap` don't exist). There is no `line_clamp`: bound multi-line text with `.whitespace_normal().overflow_hidden().max_h(px)` plus string truncation, and pair `.truncate()` with `.min_w(0)` on flex ancestors.
- **`.line_height` takes a pixel string.** A bare `.line_height(16)` is a 16× multiplier. Use `.line_height("16px")`, and keep bare numbers for small ratios (`1.2`–`1.6`).
- **`window_drag: true` regions.** Interactive elements inside one call `cx.stop_propagation()` on both `.on_mouse_down("left", ...)` and `.on_mouse_down("right", ...)`, so clicks never start an OS window drag.

### 5.4 Check-safe lifecycle and file I/O

- **`herdr-app check` runs `init()` headless.** `window()` is `null` and `checking?.()` is `true`. Guard side effects (`cx.timer`, `cx.spawn`, `exec`, `hc`, `watchFolder`, `writeTextFile`) with `if (herdr.checking?.() || !herdr.window()) return;`, and pause polling while `window()?.visible === false`.
- **Cold start runs `init()` before the window attaches.** On launch and `app.restart`, `init()` can see `checking?.() === false` and `window() === null`, then the window attaches before the first `render(cx)`. A window guard at the top of `init()` would skip the live runtime forever. Put live start in an idempotent `startLiveRuntime(cx)` (flag `this.liveRuntimeStarted`; bail when closed, checking, or windowless), call it at the end of `init()`, and retry it first thing in `render(cx)`. `check.sh` enforces this.
- **Restricted `fs/promises` and `os`.** `fs/promises` exports only `readFile`, `writeFile`, `readdir`, `exists`, `unlink`, `rmdir`, and `mkdir` (no `rename`, `stat`, or `rm`) and only reaches paths inside `$HOME`. `os` exports only `platform`, `arch`, and `EOL`; read `$HOME` with `herdr.home()` and the app config root with `herdr.appHome()`.
- **Atomic JSON persistence.** Create `${appHome()}/data/herdr-works/<work>/` with `await fs.mkdir(dir, { recursive: true })`, then write with `herdr.writeTextFile(path, json, expected)`, passing the expected current text and retrying on mismatch.

### 5.5 `run()` commands and multiple machines

- **`tab.new` takes `folder`.** `run("tab.new", { space, folder, argv, name, focus })`; `cwd` is ignored.
- **`space.new` on the local machine.** Pass `machine: machine ?? ""`. Passing `null` or omitting it inherits the focused space's remote machine.
- **Folder picker.** `await herdr.pickFolder({ prompt: "Open folder" })`, local machine only.
- **Remote ids vs `hc` labels.** Remote `space.id`, `tab.id`, `pane.pane`, and `terminal.address` carry a `<machine>/` prefix (`"vps/t7"`); `hc` labels on that machine's core (`herdr.space`, `herdr.tab`) don't. Pass `{ cwd, on: machine }` to `exec()` and `{ on: machine }` to `readTextFile()` / `knownAgents()`.
- **`hc read` is plain text.** `hc read <addr> --json` has no colors. When a surface needs real agent TUI output, mount a `{ terminal }` block in `openOverlay({ kind: "window", ... })` instead of drawing `hc read` output yourself.
- **Keep canonical slot ids.** Preserve `"sidebar"`, `"tabs"`, `"main"`, `"panel"`, `"panel-body"`, `"files"`, `"changes"`, and `"status"` in custom layouts so built-in commands (`layout.toggle`, `layout.resize`, `layout.select`, `layout.show` / `hide`) and user shortcuts keep working.

## 6. `RECIPE.md`

Each work's `RECIPE.md` is written from the real implementation, in this order, and updated whenever behaviour, geometry, or host access changes:

1. `# Name`, then one plain-language paragraph of at most 500 characters saying what the user gets, a short overview, and `![Name](preview.png)`. The Herdr gallery shows that first paragraph as the card blurb and matches searches against it, so name the features people would search for and keep code, sizes, and ADR numbers out of it.
2. `## What you see`: regions in reading order, sizes, theme tokens, typography, and the data shown.
3. `## How it behaves`: status rendering (`working`, `blocked`, `done`, `idle`), pointer, keyboard, and hover interactions, and animation.
4. `## Built from`: layout slots, mods and `props`, `herdr` APIs and commands, and a **complete** list of every external command (`exec`, `hc`), network call (`fetch`), folder watch, and file path read or written outside the mod folder, saying which run locally and which run remotely with `{ on: machine }`.
5. `## Watch out`: edge cases, limits, remote-machine caveats, and setup assumptions.
6. `## Done when`: concrete checks that match current behaviour and test coverage.

A work with many surfaces keeps one summary bullet per surface in the first two sections and moves detail to `<work>/docs/recipe/<surface>.md` (see `arbor/docs/recipe/`). `Built from` stays complete in `RECIPE.md` itself, because it is what a user reads before installing. The gallery skips a `RECIPE.md` over 64 KiB, so `check.sh` fails at 48 KB to leave room.

## 7. Glossaries and ADRs

- `GLOSSARY-MAP.md` lists each work's glossary and decision folder. A work's terms live in `<work>/GLOSSARY.md`; repository-wide terms in the root `GLOSSARY.md`.
- When a term's rule must agree across surfaces, name its owner module on an `_Owner_:` line between the definition and `_Avoid_`. The path resolves against the work, or against any of its mods for `core/...` paths.
- Record a choice that shapes a work as `<work>/docs/adr/NNNN-short-title.md`: context, decision, and consequences. If a change contradicts an ADR, say so in the pull request and update or supersede the ADR in the same change.

## 8. Verifying UI changes and opening a pull request

1. Run `./scripts/check.sh <work>`.
2. Install your branch with `./install.sh --link <work>` so Herdr picks up edits live, and confirm `herdr-app status` reports `errors: []`.
3. Look at the change in both a dark and a light theme. For Arbor, also check a CJK locale and a long European one (`de`).
4. If the change touches an overlay, popup, popover, or hover card, open each affected surface on screen and confirm it has height, scrolls, and lines up.
5. If it touches drag, hover, click, or keyboard handling, try it with real input.
6. Attach screenshots to the pull request, before and after when you replace an existing surface, and update `RECIPE.md` and `preview.png` if what users see changed.
