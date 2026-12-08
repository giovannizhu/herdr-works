import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  ACCENT_PALETTE_KEYS,
  MAX_VISIBLE_PANE_PIPS,
  PILL_CAPSULE_SPECS,
  VARIANT_A_RAIL_ALPHA,
  buildSplitPanePips,
  contrastRatio,
  compositeOver,
  countPorcelainZChanges,
  createDockController,
  hexAlpha,
  isAmbiguousPillTitle,
  mixHexColors,
  resolveAccentHex,
  resolvePanePipColor,
  resolvePillDisplayTitle,
  resolveTabTrailingActionIcon,
  resolveTabTrailingSlot,
} from "../mods/arbor-dock/core/dock-controller.js";
import { createDockLayout } from "../mods/arbor-dock/core/dock-layout.js";

function makeDockHost() {
  const calls = { run: [], storage: new Map(), shared: new Map() };
  const host = {
    run(cmd, args) {
      calls.run.push({ cmd, args });
    },
    shared(key) {
      return calls.shared.get(key);
    },
    setShared(key, val) {
      calls.shared.set(key, val);
    },
    readStorage(key) {
      return calls.storage.get(key);
    },
    writeStorage(key, val) {
      calls.storage.set(key, val);
    },
  };
  return { host, calls };
}

function makeLayout({ sidebarPx = 272, sidebarHidden = false, panelHidden = true, panelActive = "files" } = {}) {
  return {
    id: "root",
    type: "row",
    titlebar: "none",
    traffic_lights: [12, 16],
    children: [
      { id: "sidebar", hidden: sidebarHidden, size: { px: sidebarPx } },
      {
        id: "work",
        children: [
          { id: "tabs", size: { px: 42 } },
          {
            id: "work-body",
            children: [
              { id: "main" },
              {
                id: "panel",
                hidden: panelHidden,
                children: [{ id: "panel-body", active: panelActive }],
              },
            ],
          },
        ],
      },
    ],
  };
}

describe("DockController — traffic-light inset, window controls, panel memory, and dirty indicator", () => {
  it("computes dynamic macOS traffic-light left padding when sidebar is narrow or hidden", () => {
    const { host } = makeDockHost();
    const dock = createDockController(host);

    // Wide sidebar on macOS -> base 10px padding
    const wide = dock.project({
      layout: makeLayout({ sidebarPx: 272 }),
      window: { platform: "macos", titlebar: "none", fullscreen: false, buttons: false },
      settings: { zoom: 1 },
      spaces: [],
    });
    assert.equal(wide.lightsPadding, 10);

    // Hidden sidebar on macOS at zoom=1 -> (12 + 64) / 1 - 0 = 76px
    const hidden = dock.project({
      layout: makeLayout({ sidebarPx: 272, sidebarHidden: true }),
      window: { platform: "macos", titlebar: "none", fullscreen: false, buttons: false },
      settings: { zoom: 1 },
      spaces: [],
    });
    assert.equal(hidden.lightsPadding, 76);

    // Dragged-narrow 44px sidebar on macOS at zoom=1 -> 76 - 44 = 32px
    const narrowed = dock.project({
      layout: makeLayout({ sidebarPx: 44, sidebarHidden: false }),
      window: { platform: "macos", titlebar: "none", fullscreen: false, buttons: false },
      settings: { zoom: 1 },
      spaces: [],
    });
    assert.equal(narrowed.lightsPadding, 32);

    // Zoomed 2x with hidden sidebar -> 76 / 2 = 38px
    const zoomed = dock.project({
      layout: makeLayout({ sidebarHidden: true }),
      window: { platform: "macos", titlebar: "none", fullscreen: false, buttons: false },
      settings: { zoom: 2 },
      spaces: [],
    });
    assert.equal(zoomed.lightsPadding, 38);

    // Fullscreen macOS or Linux -> always 10px
    const linux = dock.project({
      layout: makeLayout({ sidebarHidden: true }),
      window: { platform: "linux", titlebar: "none", fullscreen: false, buttons: true, maximized: false },
      settings: { zoom: 1 },
      spaces: [],
    });
    assert.equal(linux.lightsPadding, 10);
    assert.equal(linux.windowButtons.show, true);
    assert.equal(linux.windowButtons.platform, "linux");
  });

  it("remembers Files/Changes panel choice per space and toggles layout commands cleanly", () => {
    const { host, calls } = makeDockHost();
    const dock = createDockController(host);

    const sp1 = { id: "sp-1", name: "api", folder: "/Users/alice/api", machine: null, active: true, tabs: [] };
    const sp2 = { id: "sp-2", name: "web", folder: "/Users/alice/web", machine: null, active: false, tabs: [] };

    // On sp-1, user opens Changes panel
    dock.sync({
      now: 1_000,
      spaces: [sp1, sp2],
      layout: makeLayout({ panelHidden: true }),
      window: { platform: "macos", titlebar: "none" },
    });
    dock.togglePanel("changes", {
      layout: makeLayout({ panelHidden: true }),
    });
    assert.deepEqual(calls.run.slice(-2), [
      { cmd: "layout.select", args: { stack: "panel-body", child: "changes" } },
      { cmd: "layout.show", args: { id: "panel" } },
    ]);

    // Layout reflects Changes open on sp-1 -> dock records sp-1 => "changes"
    dock.sync({
      now: 1_500,
      spaces: [sp1, sp2],
      layout: makeLayout({ panelHidden: false, panelActive: "changes" }),
      window: { platform: "macos", titlebar: "none" },
    });

    // Switch to sp-2 (which has no panel open) -> dock hides panel
    calls.run.length = 0;
    dock.sync({
      now: 2_000,
      spaces: [{ ...sp1, active: false }, { ...sp2, active: true }],
      layout: makeLayout({ panelHidden: false, panelActive: "changes" }),
      window: { platform: "macos", titlebar: "none" },
    });
    assert.deepEqual(calls.run, [{ cmd: "layout.hide", args: { id: "panel" } }]);

    // Lagging echo at t=2_200 still showing panel open MUST NOT overwrite sp-2's remembered null choice
    dock.sync({
      now: 2_200,
      spaces: [{ ...sp1, active: false }, { ...sp2, active: true }],
      layout: makeLayout({ panelHidden: false, panelActive: "changes" }),
      window: { platform: "macos", titlebar: "none" },
    });

    // Switch back to sp-1 -> restores "changes"
    calls.run.length = 0;
    dock.sync({
      now: 3_500,
      spaces: [sp1, sp2],
      layout: makeLayout({ panelHidden: true }),
      window: { platform: "macos", titlebar: "none" },
    });
    assert.deepEqual(calls.run, [
      { cmd: "layout.select", args: { stack: "panel-body", child: "changes" } },
      { cmd: "layout.show", args: { id: "panel" } },
    ]);

    // Clicking active "changes" hides panel
    calls.run.length = 0;
    dock.togglePanel("changes", {
      layout: makeLayout({ panelHidden: false, panelActive: "changes" }),
    });
    assert.deepEqual(calls.run, [{ cmd: "layout.hide", args: { id: "panel" } }]);
  });

  it("exposes changed-file count indicator on Changes toggle and dispatches window control actions", () => {
    const { host, calls } = makeDockHost();
    const dock = createDockController(host);

    assert.equal(countPorcelainZChanges(""), 0);
    assert.equal(countPorcelainZChanges(" M src/a.js\0?? src/b.js\0"), 2);
    assert.equal(countPorcelainZChanges("R  new.js\0old.js\0 M c.js\0"), 2);

    const vm = dock.project({
      spaces: [{ id: "sp-1", name: "api", folder: "/Users/alice/api", machine: null, active: true, tabs: [] }],
      panes: [],
      layout: makeLayout({ panelHidden: true }),
      window: { platform: "windows", titlebar: "none", buttons: true, maximized: true },
      dirtyRepos: { "local:/Users/alice/api": 4 },
    });

    const changesBtn = vm.panelButtons.find((b) => b.id === "changes");
    assert.equal(changesBtn.changedCount, 4);
    assert.equal(changesBtn.hasChanges, true);

    dock.windowAction("minimize");
    dock.windowAction("maximize");
    dock.windowAction("close");
    assert.deepEqual(calls.run, [
      { cmd: "window.minimize", args: undefined },
      { cmd: "window.maximize", args: undefined },
      { cmd: "window.close", args: undefined },
    ]);
  });
});

describe("Dock Layout — 2x18px mx(6) flush divider geometry", () => {
  it("computes single-row and wrapped multi-row divider bounds for w(2) h(18) mx(6) with 0px strip gap", () => {
    const layout = createDockLayout();

    const pills = [
      { id: "workspace:a", width: 80 },
      { id: "workspace:b", width: 100 },
    ];
    for (const p of pills) layout.recordPill(p.id, { width: p.width }, 1);

    // Single-row flush (0px gap): a = [10, 90], b = [90, 190].
    // Divider: mx(6) -> left 196, right 198, center dividerX = 197.
    layout.measure({ viewportWidth: 400, origin: { left: 10, top: 0 } });
    const single = layout.pinnedLayout({
      pinnedItems: [{ id: "workspace:a" }, { id: "workspace:b" }],
      dockMode: "single-row",
      scrollX: 0,
      lightsPadding: 10,
    });
    assert.equal(single.dividerX, 197);

    // Multi-row (fits on row 0): viewport width 200 -> originX=10, maxRight=210.
    // a = [10, 90], b = [90, 190], cursorX = 190, dx = 190 + 6 = 196, dx + 8 = 204 <= 210.
    // Vertically centered in 34px row (top=0): top = 8, bottom = 26.
    layout.measure({ viewportWidth: 200, origin: { left: 10, top: 0 } });
    const multiFit = layout.pinnedLayout({
      pinnedItems: [{ id: "workspace:a" }, { id: "workspace:b" }],
      dockMode: "multi-row",
      scrollX: 0,
      lightsPadding: 10,
    });
    assert.deepEqual(multiFit.dividerBounds, { left: 196, right: 198, top: 8, bottom: 26 });
    assert.equal(multiFit.dividerX, 197);

    // Multi-row wrap: viewport width 190 -> originX=10, maxRight=200.
    // a = [10, 90], b = [90, 190] (fits <= 200), divider needs 6+2+6 = 14px -> dx = 196, dx+8 = 204 > 200 -> wraps to row 1!
    // Row 1 top = 34; divider left = 10 + 6 = 16, right = 18, top = 42, bottom = 60, dividerX = 17.
    layout.measure({ viewportWidth: 190, origin: { left: 10, top: 0 } });
    const multiWrap = layout.pinnedLayout({
      pinnedItems: [{ id: "workspace:a" }, { id: "workspace:b" }],
      dockMode: "multi-row",
      scrollX: 0,
      lightsPadding: 10,
    });
    assert.deepEqual(multiWrap.dividerBounds, { left: 16, right: 18, top: 42, bottom: 60 });
    assert.equal(multiWrap.dividerX, 17);
  });

  it("highlights the 2x18px rounded divider in accent only during active leftward cross-zone Recent drags", () => {
    const { host } = makeDockHost();
    const dock = createDockController(host);

    const darkTheme = {
      chrome: "#18181b",
      raised: "#27272a",
      hover: "#ffffff14",
      border: "#2e2e32",
      muted: "#a1a1aa",
      dim: "#71717a",
      foreground: "#fafafa",
      accent: "#60a5fa",
    };
    const lightTheme = {
      chrome: "#f4f4f5",
      raised: "#ffffff",
      hover: "#0000000f",
      border: "#d4d4d8",
      muted: "#52525b",
      dim: "#71717a",
      foreground: "#18181b",
      accent: "#2563eb",
    };

    // Steady-state (no drag) uses 2x18px mx(6) rounded(RADIUS.pill) higher-contrast muted tint (not faint border)
    const steadyDark = dock.resolveDividerVisualState({ drag: null, theme: darkTheme });
    assert.deepEqual(steadyDark, {
      width: 2,
      height: 18,
      marginX: 6,
      radius: 999, // RADIUS.pill: a 2px-wide bar rounds fully
      highlighted: false,
      bg: "#a1a1aa7a",
    });
    const steadyLight = dock.resolveDividerVisualState({ drag: null, theme: lightTheme });
    assert.equal(steadyLight.highlighted, false);
    assert.equal(steadyLight.bg, "#52525b7a");
    assert.notEqual(steadyLight.bg, lightTheme.border);

    // Non-qualifying drags stay unhighlighted:
    // 1. Mouse-down not yet past drag threshold (active: false)
    assert.equal(
      dock.resolveDividerVisualState({
        drag: { active: false, sourceZone: "recent", dropSlot: 0 },
        theme: darkTheme,
      }).highlighted,
      false,
    );
    // 2. Reordering inside Pinned Items (sourceZone: "pinned")
    assert.equal(
      dock.resolveDividerVisualState({
        drag: { active: true, sourceZone: "pinned", dropSlot: 1 },
        theme: darkTheme,
      }).highlighted,
      false,
    );
    // 3. Active Recent drag that has not crossed left of divider (dropSlot: null)
    assert.equal(
      dock.resolveDividerVisualState({
        drag: { active: true, sourceZone: "recent", dropSlot: null },
        theme: darkTheme,
      }).highlighted,
      false,
    );

    // Active leftward drag from Recent Session into a valid pin slot highlights in theme.accent
    const activeCrossDark = dock.resolveDividerVisualState({
      drag: { active: true, sourceZone: "recent", dropSlot: 0 },
      theme: darkTheme,
    });
    assert.equal(activeCrossDark.highlighted, true);
    assert.equal(activeCrossDark.bg, darkTheme.accent);

    const activeCrossLight = dock.resolveDividerVisualState({
      drag: { active: true, sourceZone: "recent", dropSlot: 2 },
      theme: lightTheme,
    });
    assert.equal(activeCrossLight.highlighted, true);
    assert.equal(activeCrossLight.bg, lightTheme.accent);
  });
});

describe("DockController — Variant A borderless flush tabs, active bottom underline, reserved 22px trailing slot & >=4.5:1 contrast", () => {
  const GRAPHITE_THEME = {
    background: "#12141a",
    chrome: "#16181e",
    surface: "#1e222b",
    popover: "#1c2028",
    raised: "#1d2026",
    hover: "#ffffff14",
    selected: "#ffffff18",
    border: "#ffffff18",
    muted: "#aab3c4",
    dim: "#8c95a8",
    foreground: "#eef1f7",
    accent: "#73a7ff",
    working: "#34d399",
    blocked: "#f59e0b",
    done: "#60a5fa",
  };
  const PAPER_THEME = {
    background: "#ffffff",
    chrome: "#f1f3f7",
    surface: "#e4e7ee",
    popover: "#ffffff",
    raised: "#ffffff",
    hover: "#0000000f",
    selected: "#00000014",
    border: "#00000017",
    muted: "#464e60",
    dim: "#576074",
    foreground: "#171a22",
    accent: "#2563eb",
    working: "#10b981",
    blocked: "#d97706",
    done: "#2563eb",
  };

  function projectSamplePills() {
    const { host } = makeDockHost();
    const dock = createDockController(host);
    host.setShared("herdr-works.arbor.pins", [
      { kind: "workspace", key: "local:/Users/alice/api" },
      { kind: "workspace", key: "local:/Users/alice/web" },
      { kind: "workspace", key: "local:/Users/alice/dormant" },
    ]);
    const vm1 = dock.project({
      layout: makeLayout(),
      window: { platform: "macos", titlebar: "none" },
      registry: {
        workspaces: {
          "local:/Users/alice/dormant": {
            key: "local:/Users/alice/dormant",
            name: "dormant",
            folder: "/Users/alice/dormant",
            machine: null,
            lifecycle: "active",
          },
        },
      },
      spaces: [
        {
          id: "sp-api",
          name: "api",
          folder: "/Users/alice/api",
          machine: null,
          active: true,
          tabs: [{ id: "t-api", active: true, status: "idle" }],
        },
        {
          id: "sp-web",
          name: "web",
          folder: "/Users/alice/web",
          machine: null,
          active: false,
          tabs: [{ id: "t-web", active: true, status: "working" }],
        },
      ],
      panes: [
        { pane: "p-api", tab: "t-api", cwd: "/Users/alice/api", title: "API", focused: true },
        { pane: "p-web", tab: "t-web", cwd: "/Users/alice/web", title: "Web", focused: false },
      ],
    });
    const vm2 = dock.project({
      layout: makeLayout(),
      window: { platform: "macos", titlebar: "none" },
      registry: {
        workspaces: {
          "local:/Users/alice/dormant": {
            key: "local:/Users/alice/dormant",
            name: "dormant",
            folder: "/Users/alice/dormant",
            machine: null,
            lifecycle: "active",
          },
        },
      },
      spaces: [
        {
          id: "sp-api",
          name: "api",
          folder: "/Users/alice/api",
          machine: null,
          active: false,
          tabs: [{ id: "t-api", active: true, status: "idle" }],
        },
        {
          id: "sp-web",
          name: "web",
          folder: "/Users/alice/web",
          machine: null,
          active: true,
          tabs: [{ id: "t-web", active: true, status: "working" }],
        },
      ],
      panes: [
        { pane: "p-api", tab: "t-api", cwd: "/Users/alice/api", title: "API", focused: false },
        { pane: "p-web", tab: "t-web", cwd: "/Users/alice/web", title: "Web", focused: true },
      ],
    });

    return {
      dock,
      focusedPinned: vm1.pinnedItems.find((p) => p.key === "local:/Users/alice/api"),
      unfocusedPinned: vm2.pinnedItems.find((p) => p.key === "local:/Users/alice/api"),
      dormantPinned: vm2.pinnedItems.find((p) => p.key === "local:/Users/alice/dormant"),
      unfocusedRecent: vm2.recentItems.find((p) => p.key === "t-api"),
      focusedRecent: vm2.recentItems.find((p) => p.key === "t-web"),
    };
  }

  it("resolves pure Variant A Bottom-Rail Hierarchy tokens (zero surface tint/glow, inset 2px bottom rail on inactive tabs, seamless t.background + full-width bottom bar on focused tabs) across dark and light themes", () => {
    const { dock, focusedPinned, unfocusedPinned, dormantPinned, unfocusedRecent, focusedRecent } =
      projectSamplePills();

    assert.deepEqual(VARIANT_A_RAIL_ALPHA, {
      darkRest: "9e",
      lightRest: "a6",
      darkHover: "d4",
      lightHover: "db",
      darkDormantRest: "4a",
      lightDormantRest: "52",
      darkDormantHover: "85",
      lightDormantHover: "8f",
    });

    for (const [isLight, theme] of [
      [false, GRAPHITE_THEME],
      [true, PAPER_THEME],
    ]) {
      const restAlpha = isLight ? VARIANT_A_RAIL_ALPHA.lightRest : VARIANT_A_RAIL_ALPHA.darkRest;
      const hoverAlpha = isLight ? VARIANT_A_RAIL_ALPHA.lightHover : VARIANT_A_RAIL_ALPHA.darkHover;
      const dormantRestAlpha = isLight
        ? VARIANT_A_RAIL_ALPHA.lightDormantRest
        : VARIANT_A_RAIL_ALPHA.darkDormantRest;
      const dormantHoverAlpha = isLight
        ? VARIANT_A_RAIL_ALPHA.lightDormantHover
        : VARIANT_A_RAIL_ALPHA.darkDormantHover;

      // Focused tabs (Pinned or Dock Tab): fuse into t.background with zero four-sided border,
      // zero bottom seam, medium foreground text, and crisp full-width 100% Workspace Accent bar
      for (const fp of [focusedPinned, focusedRecent]) {
        const accentHex = resolveAccentHex(fp.accentKey, theme);
        const v = dock.resolveDockPillVisuals(fp, theme);
        assert.equal(v.accentHex, accentHex);
        assert.equal(v.spineColor, hexAlpha(accentHex, isLight ? "66" : "4d"));
        assert.equal(v.bg, theme.background);
        assert.equal(v.borderWidthPx, 0);
        assert.equal(v.borderColor, null);
        assert.equal(v.bottomBorderColor, null);
        assert.equal(v.barColor, accentHex);
        assert.equal(v.barHeightPx, 2);
        assert.equal(v.activeBarHeightPx, 2);
        assert.equal(v.barInsetPx, 0);
        assert.equal(v.barTopRadiusPx, 0);
        assert.equal(v.textColor, theme.foreground);
        assert.equal(v.iconColor, theme.foreground);
        assert.equal(v.fontMedium, true);
        assert.equal(v.dormant, false);
        assert.ok(v.rightHairlineColor, "tabs carry a subtle right hairline");
        // Hovering an already-focused tab keeps the fused background & full-width accent underline
        assert.deepEqual(dock.resolveDockPillVisuals(fp, theme, { hovered: true }), v);
        // Multi-row focused tab uses 2.5px full-width bottom Workspace Accent bar
        const vMulti = dock.resolveDockPillVisuals(fp, theme, { multiRow: true });
        assert.equal(vMulti.barHeightPx, 2.5);
        assert.equal(vMulti.activeBarHeightPx, 2.5);
        assert.equal(vMulti.barInsetPx, 0);
        assert.equal(vMulti.barTopRadiusPx, 0);
        assert.equal(vMulti.barColor, accentHex);
      }

      // Unfocused rest tabs (Pinned & Dock Tab): clean transparent surface over t.chrome (ZERO tint/glow)
      // + inset 4px 2px soft Workspace Accent bottom rail (~42% dark / ~46% light)
      for (const inactive of [unfocusedPinned, unfocusedRecent]) {
        const accentHex = resolveAccentHex(inactive.accentKey, theme);
        const v = dock.resolveDockPillVisuals(inactive, theme);
        assert.equal(v.bg, null, "inactive tab must have transparent/untinted chrome background");
        assert.equal(v.borderWidthPx, 0);
        assert.equal(v.borderColor, null);
        assert.equal(v.barColor, hexAlpha(accentHex, restAlpha));
        assert.equal(v.barHeightPx, 2);
        assert.equal(v.activeBarHeightPx, 2);
        assert.equal(v.barInsetPx, 4);
        assert.equal(v.barTopRadiusPx, 4);
        assert.equal(v.bottomBorderColor, null);
        assert.equal(v.fontMedium, false);
        assert.equal(v.dormant, false);

        // Multi-row inactive tab uses the same untinted chrome + 2px inset bottom rail
        const vMulti = dock.resolveDockPillVisuals(inactive, theme, { multiRow: true });
        assert.equal(vMulti.bg, null);
        assert.equal(vMulti.barColor, v.barColor);
        assert.equal(vMulti.barHeightPx, 2);
        assert.equal(vMulti.barInsetPx, 4);
      }

      // Dormant Pinned Workspace: transparent surface + softer inset bottom rail (~22% dark / ~24% light)
      const dormantAccent = resolveAccentHex(dormantPinned.accentKey, theme);
      const dp = dock.resolveDockPillVisuals(dormantPinned, theme);
      assert.equal(dp.dormant, true);
      assert.equal(dp.bg, null);
      assert.equal(dp.borderWidthPx, 0);
      assert.equal(dp.borderColor, null);
      assert.equal(dp.barColor, hexAlpha(dormantAccent, dormantRestAlpha));
      assert.equal(dp.barHeightPx, 2);
      assert.equal(dp.barInsetPx, 4);
      assert.equal(dp.barTopRadiusPx, 4);
      assert.notEqual(dp.barColor, dock.resolveDockPillVisuals({ ...dormantPinned, dormant: false }, theme).barColor);
      assert.notEqual(dp.folderIconColor, dock.resolveDockPillVisuals(unfocusedPinned, theme).folderIconColor);

      // Hovered inactive tabs: clean t.hover (ZERO Workspace tint) + brightened inset bottom rail (~78% dark / ~82% light)
      for (const pill of [unfocusedPinned, unfocusedRecent, dormantPinned]) {
        const accentHex = resolveAccentHex(pill.accentKey, theme);
        const expectedAlpha = pill.dormant ? dormantHoverAlpha : hoverAlpha;
        const hv = dock.resolveDockPillVisuals(pill, theme, { hovered: true });
        assert.equal(hv.bg, theme.hover);
        assert.equal(hv.borderWidthPx, 0);
        assert.equal(hv.borderColor, null);
        assert.equal(hv.barColor, hexAlpha(accentHex, expectedAlpha));
        assert.equal(hv.barHeightPx, 2);
        assert.equal(hv.barInsetPx, 4);
        assert.equal(hv.barTopRadiusPx, 4);
      }
    }
  });

  it("ensures Variant A text and unboxed folder icon colors maintain >= 4.5:1 WCAG AA contrast across all 8 accents in dark and light themes", () => {
    const { host } = makeDockHost();
    const dock = createDockController(host);

    for (const [themeName, theme] of [
      ["graphite", GRAPHITE_THEME],
      ["paper", PAPER_THEME],
    ]) {
      for (const accentKey of ACCENT_PALETTE_KEYS) {
        for (const pill of [
          { zone: "pinned", kind: "workspace", accentKey, focused: false, dormant: false },
          { zone: "pinned", kind: "workspace", accentKey, focused: true, dormant: false },
          { zone: "pinned", kind: "workspace", accentKey, focused: false, dormant: true },
          { zone: "recent", kind: "session", accentKey, focused: false, dormant: false },
          { zone: "recent", kind: "session", accentKey, focused: true, dormant: false },
        ]) {
          for (const hovered of [false, true]) {
            const visuals = dock.resolveDockPillVisuals(pill, theme, { hovered });
            assert.equal(visuals.iconTile, undefined, "muddy 19x19 iconTile must stay removed");
            const effectiveBg = visuals.bg ? compositeOver(visuals.bg, theme.chrome) : theme.chrome;
            const iconRatio = contrastRatio(visuals.folderIconColor, effectiveBg);
            assert.ok(
              iconRatio >= 4.5,
              `${themeName}/${accentKey} (zone=${pill.zone}, focused=${pill.focused}, dormant=${pill.dormant}, hovered=${hovered}) folderIconColor ${visuals.folderIconColor} on ${effectiveBg} contrast ${iconRatio.toFixed(2)} < 4.5`,
            );
            const textRatio = contrastRatio(visuals.textColor, effectiveBg);
            assert.ok(
              textRatio >= 4.5,
              `${themeName}/${accentKey} (zone=${pill.zone}, focused=${pill.focused}, dormant=${pill.dormant}, hovered=${hovered}) textColor ${visuals.textColor} on ${effectiveBg} contrast ${textRatio.toFixed(2)} < 4.5`,
            );
          }
        }
      }
    }
  });

  it("resolves the reserved 22px trailing slot state (single-pane status at rest -> x on hover; persistent x on idle focused tabs; empty on idle unfocused tabs; multi-pane pips never collide with x)", () => {
    // 1. Inactive idle tab: empty reserved slot at rest, single x on hover
    const idleUnfocused = { kind: "session", zone: "recent", focused: false, status: "idle", paneCount: 1 };
    assert.deepEqual(resolveTabTrailingSlot(idleUnfocused, { hovered: false }), { kind: "empty" });
    assert.deepEqual(resolveTabTrailingSlot(idleUnfocused, { hovered: true }), { kind: "close" });

    // 2. Inactive single-pane tab with live status: shows status at rest, swaps in-place to x on hover
    for (const status of ["working", "blocked", "done"]) {
      const pill = { kind: "session", zone: "recent", focused: false, status, paneCount: 1 };
      assert.deepEqual(resolveTabTrailingSlot(pill, { hovered: false }), { kind: "status", status });
      assert.deepEqual(resolveTabTrailingSlot(pill, { hovered: true }), { kind: "close" });
    }

    // 3. Focused idle tab: x stays persistently visible at rest and on hover
    const idleFocused = { kind: "session", zone: "recent", focused: true, status: "idle", paneCount: 1 };
    assert.deepEqual(resolveTabTrailingSlot(idleFocused, { hovered: false }), { kind: "close" });
    assert.deepEqual(resolveTabTrailingSlot(idleFocused, { hovered: true }), { kind: "close" });

    // 4. Focused single-pane tab with active status: shows status at rest, swaps in-place to x on hover
    const workingFocused = { kind: "session", zone: "recent", focused: true, status: "working", paneCount: 1 };
    assert.deepEqual(resolveTabTrailingSlot(workingFocused, { hovered: false }), { kind: "status", status: "working" });
    assert.deepEqual(resolveTabTrailingSlot(workingFocused, { hovered: true }), { kind: "close" });

    // 5. Multi-pane Session: pips sit to the left of trailing slot, so trailing slot never duplicates status
    const multiUnfocused = {
      kind: "session",
      zone: "recent",
      focused: false,
      status: "working",
      paneCount: 3,
      splitPanes: [{ status: "working" }, { status: "idle" }, { status: "idle" }],
    };
    assert.deepEqual(resolveTabTrailingSlot(multiUnfocused, { hovered: false }), { kind: "empty" });
    assert.deepEqual(resolveTabTrailingSlot(multiUnfocused, { hovered: true }), { kind: "close" });

    const multiFocused = { ...multiUnfocused, focused: true };
    assert.deepEqual(resolveTabTrailingSlot(multiFocused, { hovered: false }), { kind: "close" });
    assert.deepEqual(resolveTabTrailingSlot(multiFocused, { hovered: true }), { kind: "close" });

  });

  it("marks Pinned Items with a pin in the trailing slot at rest unless a single-pane live status claims it (Plan A)", () => {
    const pinnedIdle = { kind: "session", zone: "pinned", focused: false, status: "idle", paneCount: 1, closeAction: "unpin" };
    assert.deepEqual(resolveTabTrailingSlot(pinnedIdle, { hovered: false }), { kind: "pin" });
    // Hover keeps the existing actionable unpin (rendered by the `close` slot as pin-off for Pinned Items).
    assert.deepEqual(resolveTabTrailingSlot(pinnedIdle, { hovered: true }), { kind: "close" });

    for (const status of ["working", "blocked", "done"]) {
      const pill = { ...pinnedIdle, status };
      assert.deepEqual(resolveTabTrailingSlot(pill, { hovered: false }), { kind: "status", status });
      assert.deepEqual(resolveTabTrailingSlot(pill, { hovered: true }), { kind: "close" });
    }

    // Dormant Pinned Workspace: status never shows, so the pin marker does.
    const dormantWs = { kind: "workspace", zone: "pinned", focused: false, dormant: true, status: "working" };
    assert.deepEqual(resolveTabTrailingSlot(dormantWs, { hovered: false }), { kind: "pin" });
    assert.deepEqual(resolveTabTrailingSlot(dormantWs, { hovered: true }), { kind: "close" });

    // Multi-pane pinned Session: pips carry status, so the slot shows the pin marker.
    const multiPinned = {
      kind: "session",
      zone: "pinned",
      focused: false,
      status: "working",
      paneCount: 3,
      splitPanes: [{ status: "working" }, { status: "idle" }, { status: "idle" }],
    };
    assert.deepEqual(resolveTabTrailingSlot(multiPinned, { hovered: false }), { kind: "pin" });
    assert.deepEqual(resolveTabTrailingSlot({ ...multiPinned, focused: true }, { hovered: false }), { kind: "pin" });

    // Focused idle pin: pin marker wins over the focused close at rest; hover still offers unpin.
    const focusedPin = { ...pinnedIdle, focused: true };
    assert.deepEqual(resolveTabTrailingSlot(focusedPin, { hovered: false }), { kind: "pin" });
    assert.deepEqual(resolveTabTrailingSlot(focusedPin, { hovered: true }), { kind: "close" });

    // Focused pin with a live status still shows the status.
    assert.deepEqual(
      resolveTabTrailingSlot({ ...focusedPin, status: "blocked" }, { hovered: false }),
      { kind: "status", status: "blocked" },
    );
  });

  it("scales bare dynamic multi-pane status dots from 2 to 6 panes with +N overflow above 6 and legible idle dots", () => {
    assert.equal(MAX_VISIBLE_PANE_PIPS, 6);
    assert.equal(buildSplitPanePips([{ paneId: "p-1", status: "working" }], 1, GRAPHITE_THEME), null);

    for (const count of [2, 3, 4, 5, 6]) {
      const panes = Array.from({ length: count }, (_, i) => ({
        paneId: `p-${i + 1}`,
        status: ["working", "blocked", "done", "idle"][i % 4],
        focused: i === 0,
      }));
      const res = buildSplitPanePips(panes, count, GRAPHITE_THEME);
      assert.equal(res.pips.length, count);
      assert.equal(res.overflowCount, 0);
      assert.equal(res.totalCount, count);
    }

    const eightPanes = Array.from({ length: 8 }, (_, i) => ({
      paneId: `p-${i + 1}`,
      status: i === 0 ? "working" : i === 1 ? "blocked" : i === 2 ? "done" : "idle",
      focused: i === 0,
    }));
    const eight = buildSplitPanePips(eightPanes, 8, GRAPHITE_THEME);
    assert.equal(eight.pips.length, 6);
    assert.equal(eight.overflowCount, 2);
    assert.equal(eight.totalCount, 8);
    assert.deepEqual(
      eight.pips.map((p) => p.color),
      [
        GRAPHITE_THEME.working,
        GRAPHITE_THEME.blocked,
        GRAPHITE_THEME.done,
        GRAPHITE_THEME.dim,
        GRAPHITE_THEME.dim,
        GRAPHITE_THEME.dim,
      ],
    );

    assert.equal(resolvePanePipColor("idle", GRAPHITE_THEME), GRAPHITE_THEME.dim);
    assert.equal(resolvePanePipColor("idle", PAPER_THEME), PAPER_THEME.dim);
    assert.ok(contrastRatio(resolvePanePipColor("idle", GRAPHITE_THEME), GRAPHITE_THEME.surface) >= 4.5);
    assert.ok(contrastRatio(resolvePanePipColor("idle", PAPER_THEME), PAPER_THEME.popover) >= 4.5);
  });

  it("enforces pure Variant A Bottom-Rail borderless flush tab geometry (zero leading dot on tabs, reserved 22px trailing slot, strip-end +, inset/full-width bottom rail, zero four-sided border) and 800-line view caps", () => {
    assert.deepEqual(PILL_CAPSULE_SPECS.pinned, {
      idPrefix: "arbor-pin",
      radius: 0,
      padLeft: 12,
      padRight: 6,
      gap: 6,
      textSize: 12.5,
      labelMaxW: 196,
      trailingSlotPx: 22,
      activeBarHeight: 2,
      multiRowActiveBarHeight: 2.5,
      allowDormant: true,
      trackLayout: true,
    });
    assert.deepEqual(PILL_CAPSULE_SPECS.recent, {
      idPrefix: "arbor-recent",
      radius: 0,
      padLeft: 12,
      padRight: 6,
      gap: 6,
      textSize: 12.5,
      labelMaxW: 196,
      trailingSlotPx: 22,
      activeBarHeight: 2,
      multiRowActiveBarHeight: 2.5,
      allowDormant: false,
      trackLayout: false,
    });

    const pillViewSrc = readFileSync(new URL("../mods/arbor-dock/pill-view.js", import.meta.url), "utf8");
    const mainSrc = readFileSync(new URL("../mods/arbor-dock/main.js", import.meta.url), "utf8");
    const visualsSrc = readFileSync(
      new URL("../mods/arbor-dock/core/dock-visuals.js", import.meta.url),
      "utf8",
    );

    assert.ok(pillViewSrc.split("\n").length <= 800, "pill-view.js must stay <= 800 lines");
    assert.ok(mainSrc.split("\n").length <= 800, "main.js must stay <= 800 lines");
    assert.ok(visualsSrc.split("\n").length <= 800, "dock-visuals.js must stay <= 800 lines");

    // Zero four-sided capsule borders, zero overlapping hover action overlay, zero inline pill +, zero glow,
    // and ZERO leading 6x6 dot on Focus Dock tabs (kept only in Hover Cards).
    assert.doesNotMatch(pillViewSrc, /shadow_/);
    assert.doesNotMatch(pillViewSrc, /\.border_1\(\)/);
    assert.doesNotMatch(pillViewSrc, /arbor-pill-actions-/);
    assert.doesNotMatch(pillViewSrc, /arbor-pill-plus-/);
    assert.doesNotMatch(visualsSrc, /JEWEL_PALETTE|INNER_CORE_SURFACES/);
    assert.doesNotMatch(pillViewSrc, /pillIconTile/);
    assert.doesNotMatch(pillViewSrc, /\.child\(pillAccentSwatch\(t,\s*effectivePill\.accentKey,\s*dormant\)\)/);

    // Pure Variant A Bottom-Rail flush tab + reserved 22px trailing slot + inset/full-width bottom rail + strip-end +
    assert.match(pillViewSrc, /\.border_r\(1\)/);
    assert.match(pillViewSrc, /renderTabTrailingSlot\(/);
    assert.match(pillViewSrc, /arbor-pill-trailing-\$\{pill\.id\}/);
    assert.match(pillViewSrc, /arbor-pill-close-\$\{pill\.id\}/);
    assert.match(
      pillViewSrc,
      /\.when\(Boolean\(visuals\.barColor\),\s*\(el\)\s*=>[\s\S]*?\.id\(`arbor-pill-bar-\$\{pill\.id\}`\)\s*\.absolute\(\)\s*\.left\(visuals\.barInsetPx\)\s*\.right\(visuals\.barInsetPx\)\s*\.bottom\(0\)\s*\.h\(visuals\.barHeightPx\)\s*\.when\(visuals\.barTopRadiusPx > 0,\s*\(bar\)\s*=>\s*bar\.rounded_t\(visuals\.barTopRadiusPx\)\)\s*\.bg\(visuals\.barColor\)/,
    );
    assert.match(pillViewSrc, /export function renderStripEndPlusButton\(/);
    assert.match(mainSrc, /arbor-dock-bottom-hairline/);
    assert.match(mainSrc, /renderStripEndPlusButton\(/);
    assert.match(mainSrc, /handleStripPlusClick\(/);
    assert.match(pillViewSrc, /pillProgramIcon\(pill\.program,\s*14,\s*visuals\.iconColor\)/);
    assert.match(pillViewSrc, /folder\.svg"\)\s*\.size\(13\)\s*\.flex_none\(\)\s*\.text_color\(visuals\.folderIconColor\)/);
    assert.match(pillViewSrc, /\.gap\(SPACE\.s2\)\s*\.flex_none\(\)/);
    assert.match(pillViewSrc, /resolveTabTrailingActionIcon\(pill\)/);
    assert.match(pillViewSrc, /svg\("mods\/workspace-chrome\/pin-off\.svg"\)\.size\(11\.5\)/);
    assert.match(pillViewSrc, /svg\("mods\/pane\/close\.svg"\)\.size\(10\.5\)/);
    assert.match(pillViewSrc, /resolvePillDisplayTitle\(effectivePill\)/);
    assert.doesNotMatch(pillViewSrc, /split-right|split-down/, "bare multi-pane pips must never prepend a split icon");
  });

  it("decouples Pinned unpin icon (pin-off.svg at 11.5px) from Close tab icon (close.svg at 10.5px)", () => {
    for (const pinnedPill of [
      { kind: "workspace", zone: "pinned", closeAction: "unpin" },
      { kind: "workspace", zone: "pinned" },
      { kind: "branch-group", zone: "pinned", closeAction: "unpin" },
      { kind: "session", zone: "pinned", closeAction: "unpin" },
      { kind: "session", zone: "pinned" },
    ]) {
      assert.deepEqual(resolveTabTrailingActionIcon(pinnedPill), {
        action: "unpin",
        icon: "mods/workspace-chrome/pin-off.svg",
        size: 11.5,
      });
    }

    for (const unpinnedPill of [
      { kind: "session", zone: "recent", closeAction: "close-tab" },
      { kind: "session", zone: "recent" },
      { kind: "session", zone: "pinned", closeAction: "close-tab" },
    ]) {
      assert.deepEqual(resolveTabTrailingActionIcon(unpinnedPill), {
        action: "close-tab",
        icon: "mods/pane/close.svg",
        size: 10.5,
      });
    }
  });

  it("disambiguates ONLY ambiguous titles (Session Projection's genericTitle flag and Branch Groups) with a muted workspaceName prefix while keeping distinct task titles untouched", () => {
    // Generic-shell detection lives in Session Projection (tests/arbor-session-projection.test.js);
    // the dock only renders the flag.
    assert.equal(isAmbiguousPillTitle({ kind: "session", label: "zsh -l", genericTitle: true }), true);
    assert.deepEqual(
      resolvePillDisplayTitle({ kind: "session", label: "zsh -l", genericTitle: true, workspaceName: "payments-api" }),
      { prefix: "payments-api", title: "zsh -l", ambiguous: true },
    );
    // No prefix when the title already starts with the Workspace name.
    assert.deepEqual(
      resolvePillDisplayTitle({ kind: "session", label: "payments-api: ~", genericTitle: true, workspaceName: "payments-api" }),
      { prefix: null, title: "payments-api: ~", ambiguous: true },
    );

    // Branch Group pills -> always ambiguous and prefixed when workspaceName is distinct
    assert.equal(isAmbiguousPillTitle({ kind: "branch-group", label: "main", workspaceName: "arbor" }), true);
    assert.deepEqual(
      resolvePillDisplayTitle({ kind: "branch-group", label: "main", workspaceName: "arbor" }),
      { prefix: "arbor", title: "main", ambiguous: true },
    );
    assert.deepEqual(
      resolvePillDisplayTitle({ kind: "branch-group", label: "main", workspaceName: "main" }),
      { prefix: null, title: "main", ambiguous: true },
    );
    assert.deepEqual(
      resolvePillDisplayTitle({ kind: "branch-group", label: "main", workspaceName: null }),
      { prefix: null, title: "main", ambiguous: true },
    );

    // Sessions without the flag stay untouched (NO workspace prefix), whatever the label says
    for (const pill of [
      { kind: "session", label: "Migrate billing table styles" },
      { kind: "session", label: "zsh", genericTitle: false },
    ]) {
      assert.equal(isAmbiguousPillTitle(pill), false);
      assert.deepEqual(
        resolvePillDisplayTitle({ ...pill, workspaceName: "payments-api" }),
        { prefix: null, title: pill.label, ambiguous: false },
      );
    }

    // Workspace pills are never prefixed
    assert.deepEqual(
      resolvePillDisplayTitle({ kind: "workspace", label: "zsh", workspaceName: "zsh" }),
      { prefix: null, title: "zsh", ambiguous: false },
    );
  });
});
