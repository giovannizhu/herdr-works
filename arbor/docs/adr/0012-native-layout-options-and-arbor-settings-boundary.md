# ADR 0012: Single-Source Boundary Between Native Layout Options and Arbor Settings

Herdr `0.1.19` lets layouts declare native `options` (`switch` and 2–6 static-English `choice` values persisted under `settings.json`'s `layouts.<name>.<key>`, with optional declarative `set` patches) in `Settings > Look`, while Arbor already maintains its own 8-locale `Arbor Settings` dialog backed by `${appHome()}/data/herdr-works/arbor/settings.json` and `shared("herdr-works.arbor.settings")`. Putting overlapping settings in both places would create split-brain state, and patching nodes that Arbor mutates dynamically at runtime (`status`, `main.content.pane.header`, `sidebar`, `tabs`, `panel`) through declarative `option.set` violates Herdr `0.1.19`'s option-set validator (which rejects runtime `layout.show`/`hide`/`resize` on locked fields and fails `layout.set` when Canopy hides and removes `content.pane.header`).

Arbor therefore draws a strict single-source boundary:

- **`arbor/layouts/arbor.json` native `options` (`Settings > Look`)** own layout chrome geometry and host-aligned surface controls that never collide with runtime layout mutations:
  - `pane_gaps`, labelled **Pane style** (`flush` / `off` / `4` / `8` [default] / `12`, declarative `set` patching only `work-body` / `sheet` container spacing, `panel` corners/padding, and `main.content.pane` frame/gap/corners — never `header`, `status`, `sidebar`, `tabs`, or `panel.hidden`). `flush` (zero `work-body` padding, zero gaps, no corner radii, no resting pane border, `1px` `border` dividers) is a choice on this one option rather than a separate rounded-corners switch, because two options patching the same `main.content.pane` node have no defined merge order and gaps-without-corners is not a wanted look. The key stays `pane_gaps` so saved choices survive the relabel.
  - `sidebar_button` (`rail` [default] / `hide`, read live via `herdr.layoutOptions()`).
  - `child_terminals` (`show` [default] / `folded`, read live via `herdr.layoutOptions()`; explicit per-Session toggles win, and any `blocked` Child Terminal forces expansion).
- **`Arbor Settings`** remains the sole owner of localized workflow preferences (`Locale Catalog` across 8 languages, `Inbox` and `Dormant Workspace` visibility, `Focus Dock` layout/right-zone/recent-limit, dynamic `Default Primary Agent`), the `Canopy` telemetry composer (including `statusBar.visible` and `paneHeader.position`/`reveal`), and `Archived Workspaces` management — with a direct link to `Settings > Look` (`run("app.settings", { section: "look" })`) rather than duplicating Look controls.

## Consequences

- `canopy-layout.js` stays free to show/hide `status` and toggle `main.content.pane.header` (preserving `program_background: true` on restore) without conflicting with Herdr's `option.set` locks or header-existence checks.
- All user-authored workflow controls keep full 8-language localization ([ADR 0008](0008-static-builtin-locale-catalogs.md)), while layout geometry choices survive layout updates, resets, and `layout.clone` natively via `settings.json`.

> Amended by [ADR 0019](0019-canopy-store-and-composer-owned-by-arbor-status.md): the Canopy composer and Canopy settings (including `statusBar.visible` and `paneHeader.position`/`reveal`) move from Arbor Settings to the Canopy Store and the `arbor-status` composer, embedded in Arbor Settings as a Settings Extension, and `core/canopy-layout.js` moves with them. The boundary against native layout options is unchanged.
