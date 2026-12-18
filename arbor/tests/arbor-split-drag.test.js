import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DRAG_SHARED_KEY, dragInternals } from "../mods/arbor-pane/core/pane-drag.js";
import { createDragDriver } from "./support/drag-driver.js";
import { createDockController, SHARED_KEYS } from "../mods/arbor-dock/core/dock-controller.js";

const {
  DRAG_GEOMETRY_SYMBOL,
  PANE_DRAG_THRESHOLD_PX,
  EDGE_BAND_RATIO,
  createDragGeometryRegistry,
  acquireDragGeometryRegistry,
  computeMainWorkAreaBounds,
  reconstructPaneRects,
  hitTestPaneZone,
  hitTestSidebarZone,
  computePaneZoneRects,
  resolvePaneZoneGuide,
  resolveFallbackDropPreview,
  resolveSidebarDropIndicator,
  isEligibleCentralDragSource,
  isSameWorkspaceForSplit,
  resolvePaneDropIndicator,
  resolvePaneDropPreview,
} = dragInternals;

function makeLayout({
  sidebarPx = 272,
  sidebarHidden = false,
  tabsPx = 42,
  panelPx = 368,
  panelHidden = true,
  statusPx = 28,
  statusHidden = false,
  headerReveal = "always",
  headerPosition = "top",
  paneGap = 8,
  padding = 8,
} = {}) {
  return {
    id: "root",
    type: "row",
    divider: { width: 1 },
    children: [
      { id: "sidebar", hidden: sidebarHidden, size: { px: sidebarPx } },
      {
        id: "work",
        type: "column",
        children: [
          { id: "tabs", size: { px: tabsPx } },
          {
            id: "work-body",
            type: "row",
            padding,
            gap: 8,
            children: [
              {
                id: "main",
                content: {
                  tab: "active",
                  pane: {
                    gap: paneGap,
                    header: {
                      height: 30,
                      position: headerPosition,
                      reveal: headerReveal,
                    },
                  },
                },
              },
              { id: "panel", hidden: panelHidden, size: { px: panelPx } },
            ],
          },
          { id: "status", hidden: statusHidden, size: { px: statusPx } },
        ],
      },
    ],
  };
}

describe("pane-drag — 2D pane geometry registry & reconstruction", () => {
  it("normalizes zoom on header bounds and reconstructs 1-, 2-, 3-, and 4-pane 2D rectangles accurately", () => {
    assert.equal(DRAG_SHARED_KEY, "herdr-works.arbor.drag");
    assert.equal(PANE_DRAG_THRESHOLD_PX, 5);
    assert.equal(EDGE_BAND_RATIO, 0.25);
    assert.equal(typeof DRAG_GEOMETRY_SYMBOL, "symbol");

    const fakeRoot = {};
    const regA = acquireDragGeometryRegistry(fakeRoot);
    const regB = acquireDragGeometryRegistry(fakeRoot);
    assert.equal(regA, regB, "VM-scoped registry must return the same singleton instance");

    // Zoom 1.25 -> 350/1.25 = 280, 62.5/1.25 = 50, 500/1.25 = 400, 37.5/1.25 = 30
    regA.recordPaneHeader("p1", { x: 350, y: 62.5, width: 500, height: 37.5 }, {
      zoom: 1.25,
      tabId: "t1",
      headerPosition: "top",
    });
    const stored = regA.getPaneHeaders("t1").get("p1");
    assert.deepEqual(stored, {
      paneId: "p1",
      tabId: "t1",
      x: 280,
      y: 50,
      width: 400,
      height: 30,
      headerPosition: "top",
    });

    const mainBounds = computeMainWorkAreaBounds({
      layout: makeLayout({ sidebarPx: 272, tabsPx: 42, statusPx: 28, panelHidden: true }),
      dockBounds: { x: 273, y: 0, width: 1007, height: 42 },
      viewportSize: { width: 1280, height: 800 },
      zoom: 1,
    });
    // work-body starts at y=42, padding=8 -> y=50; status=28 + divider=1 -> bottom=771, minus pad 8 -> height=713
    assert.deepEqual(mainBounds, { x: 281, y: 50, width: 991, height: 713 });

    // 1-pane layout
    const reg1 = createDragGeometryRegistry();
    reg1.recordPaneHeader("p1", { x: 281, y: 50, width: 991, height: 30 }, { tabId: "t1" });
    const onePane = reconstructPaneRects({
      panes: [{ pane: "p1", tab: "t1", focused: true, zoomed: false }],
      activeTabId: "t1",
      headerBoundsMap: reg1.getPaneHeaders("t1"),
      mainBounds,
      paneGap: 8,
    });
    assert.equal(onePane.fallback, false);
    assert.equal(onePane.rects.length, 1);
    assert.deepEqual(
      { x: onePane.rects[0].x, y: onePane.rects[0].y, width: onePane.rects[0].width, height: onePane.rects[0].height },
      { x: 281, y: 50, width: 991, height: 713 },
    );

    // 2-pane side-by-side (L | R)
    const reg2h = createDragGeometryRegistry();
    const box = { x: 280, y: 50, width: 1000, height: 600 };
    reg2h.recordPaneHeader("pL", { x: 280, y: 50, width: 496, height: 30 }, { tabId: "t2" });
    reg2h.recordPaneHeader("pR", { x: 784, y: 50, width: 496, height: 30 }, { tabId: "t2" });
    const twoH = reconstructPaneRects({
      panes: [
        { pane: "pL", tab: "t2", focused: true, zoomed: false },
        { pane: "pR", tab: "t2", focused: false, zoomed: false },
      ],
      activeTabId: "t2",
      headerBoundsMap: reg2h.getPaneHeaders("t2"),
      mainBounds: box,
      paneGap: 8,
    });
    assert.deepEqual(
      twoH.rects.map((r) => ({ id: r.paneId, x: r.x, y: r.y, w: r.width, h: r.height })),
      [
        { id: "pL", x: 280, y: 50, w: 496, h: 600 },
        { id: "pR", x: 784, y: 50, w: 496, h: 600 },
      ],
    );

    // 3-pane 1+2 (tall Left | Top-Right / Bottom-Right)
    const reg3 = createDragGeometryRegistry();
    reg3.recordPaneHeader("pL", { x: 280, y: 50, width: 496, height: 30 }, { tabId: "t3" });
    reg3.recordPaneHeader("pTR", { x: 784, y: 50, width: 496, height: 30 }, { tabId: "t3" });
    reg3.recordPaneHeader("pBR", { x: 784, y: 354, width: 496, height: 30 }, { tabId: "t3" });
    const three = reconstructPaneRects({
      panes: [
        { pane: "pL", tab: "t3", focused: true, zoomed: false },
        { pane: "pTR", tab: "t3", focused: false, zoomed: false },
        { pane: "pBR", tab: "t3", focused: false, zoomed: false },
      ],
      activeTabId: "t3",
      headerBoundsMap: reg3.getPaneHeaders("t3"),
      mainBounds: box,
      paneGap: 8,
    });
    assert.deepEqual(
      three.rects.map((r) => ({ id: r.paneId, x: r.x, y: r.y, w: r.width, h: r.height })),
      [
        { id: "pL", x: 280, y: 50, w: 496, h: 600 },
        { id: "pTR", x: 784, y: 50, w: 496, h: 296 },
        { id: "pBR", x: 784, y: 354, w: 496, h: 296 },
      ],
    );

    // 4-pane 2x2 grid (TL|TR / BL|BR)
    const reg4 = createDragGeometryRegistry();
    reg4.recordPaneHeader("pTL", { x: 280, y: 50, width: 496, height: 30 }, { tabId: "t4" });
    reg4.recordPaneHeader("pTR", { x: 784, y: 50, width: 496, height: 30 }, { tabId: "t4" });
    reg4.recordPaneHeader("pBL", { x: 280, y: 354, width: 496, height: 30 }, { tabId: "t4" });
    reg4.recordPaneHeader("pBR", { x: 784, y: 354, width: 496, height: 30 }, { tabId: "t4" });
    const four = reconstructPaneRects({
      panes: [
        { pane: "pTL", tab: "t4", focused: false, zoomed: false },
        { pane: "pTR", tab: "t4", focused: true, zoomed: false },
        { pane: "pBL", tab: "t4", focused: false, zoomed: false },
        { pane: "pBR", tab: "t4", focused: false, zoomed: false },
      ],
      activeTabId: "t4",
      headerBoundsMap: reg4.getPaneHeaders("t4"),
      mainBounds: box,
      paneGap: 8,
    });
    assert.deepEqual(
      four.rects.map((r) => ({ id: r.paneId, x: r.x, y: r.y, w: r.width, h: r.height })),
      [
        { id: "pTL", x: 280, y: 50, w: 496, h: 296 },
        { id: "pTR", x: 784, y: 50, w: 496, h: 296 },
        { id: "pBL", x: 280, y: 354, w: 496, h: 296 },
        { id: "pBR", x: 784, y: 354, w: 496, h: 296 },
      ],
    );

    // Bottom header position reconstruction (3-pane L | TR/BR)
    const regBottom = createDragGeometryRegistry();
    regBottom.recordPaneHeader("pL", { x: 280, y: 620, width: 496, height: 30 }, { tabId: "t3b", headerPosition: "bottom" });
    regBottom.recordPaneHeader("pTR", { x: 784, y: 316, width: 496, height: 30 }, { tabId: "t3b", headerPosition: "bottom" });
    regBottom.recordPaneHeader("pBR", { x: 784, y: 620, width: 496, height: 30 }, { tabId: "t3b", headerPosition: "bottom" });
    const threeBottom = reconstructPaneRects({
      panes: [
        { pane: "pL", tab: "t3b", focused: true, zoomed: false },
        { pane: "pTR", tab: "t3b", focused: false, zoomed: false },
        { pane: "pBR", tab: "t3b", focused: false, zoomed: false },
      ],
      activeTabId: "t3b",
      headerBoundsMap: regBottom.getPaneHeaders("t3b"),
      mainBounds: box,
      headerPosition: "bottom",
      paneGap: 8,
    });
    assert.deepEqual(
      threeBottom.rects.map((r) => ({ id: r.paneId, x: r.x, y: r.y, w: r.width, h: r.height })),
      [
        { id: "pL", x: 280, y: 50, w: 496, h: 600 },
        { id: "pTR", x: 784, y: 50, w: 496, h: 296 },
        { id: "pBR", x: 784, y: 354, w: 496, h: 296 },
      ],
    );
  });

  it("falls back to mainBounds targeting the focused pane when Canopy headers are Hidden or a pane is Zoomed", () => {
    const mainBounds = { x: 280, y: 50, width: 1000, height: 600 };

    // Canopy Hidden (no headers mounted)
    const hidden = reconstructPaneRects({
      panes: [
        { pane: "p1", tab: "t1", focused: false, zoomed: false },
        { pane: "p2", tab: "t1", focused: true, zoomed: false },
      ],
      activeTabId: "t1",
      headerBoundsMap: new Map(),
      mainBounds,
      headersHidden: true,
    });
    assert.equal(hidden.fallback, true);
    assert.equal(hidden.rects.length, 1);
    assert.equal(hidden.rects[0].paneId, "p2");
    assert.deepEqual(
      { x: hidden.rects[0].x, y: hidden.rects[0].y, width: hidden.rects[0].width, height: hidden.rects[0].height },
      mainBounds,
    );

    // Zoomed pane occupies all of mainBounds even if sibling header was previously cached
    const regZ = createDragGeometryRegistry();
    regZ.recordPaneHeader("p1", { x: 280, y: 50, width: 496, height: 30 }, { tabId: "t1" });
    regZ.recordPaneHeader("p2", { x: 280, y: 50, width: 1000, height: 30 }, { tabId: "t1" });
    const zoomed = reconstructPaneRects({
      panes: [
        { pane: "p1", tab: "t1", focused: false, zoomed: false },
        { pane: "p2", tab: "t1", focused: true, zoomed: true },
      ],
      activeTabId: "t1",
      headerBoundsMap: regZ.getPaneHeaders("t1"),
      mainBounds,
    });
    assert.equal(zoomed.rects.length, 1);
    assert.equal(zoomed.rects[0].paneId, "p2");
    assert.equal(zoomed.rects[0].width, 1000);
    assert.equal(zoomed.rects[0].height, 600);
  });
});

describe("pane-drag — 4-way edge (25%) + center (50%x50%) hit-testing & Workspace boundary rules", () => {
  it("partitions a pane rect into exact 25% directional edges and 50%x50% center", () => {
    const rect = { x: 100, y: 100, width: 400, height: 200 };
    // Center 50%x50%: x in [200, 400], y in [150, 250]
    assert.equal(hitTestPaneZone(rect, { x: 300, y: 200 }), "center");
    assert.equal(hitTestPaneZone(rect, { x: 200, y: 150 }), "center");
    assert.equal(hitTestPaneZone(rect, { x: 400, y: 250 }), "center");

    // Four 25% directional edges
    assert.equal(hitTestPaneZone(rect, { x: 150, y: 200 }), "left");
    assert.equal(hitTestPaneZone(rect, { x: 450, y: 200 }), "right");
    assert.equal(hitTestPaneZone(rect, { x: 300, y: 120 }), "top");
    assert.equal(hitTestPaneZone(rect, { x: 300, y: 280 }), "bottom");

    // 1:1 5-rectangle partition: top & bottom bands span full width (ny < 0.25 -> top, ny > 0.75 -> bottom)
    assert.equal(hitTestPaneZone(rect, { x: 110, y: 140 }), "top");    // ny=0.20 < 0.25 -> top strip
    assert.equal(hitTestPaneZone(rect, { x: 180, y: 110 }), "top");    // ny=0.05 < 0.25 -> top strip
    assert.equal(hitTestPaneZone(rect, { x: 490, y: 270 }), "bottom"); // ny=0.85 > 0.75 -> bottom strip
    assert.equal(hitTestPaneZone(rect, { x: 110, y: 200 }), "left");   // middle row, nx=0.025 < 0.25 -> left
    assert.equal(hitTestPaneZone(rect, { x: 490, y: 200 }), "right");  // middle row, nx=0.975 > 0.75 -> right

    // Outside rect returns null
    assert.equal(hitTestPaneZone(rect, { x: 50, y: 200 }), null);
    assert.equal(hitTestPaneZone(rect, { x: 520, y: 200 }), null);

    // 5-zone spatial guide produces 5 strictly non-overlapping tiles with 6px inset and 4px gaps
    const tiles = computePaneZoneRects(500, 600);
    assert.deepEqual(
      tiles.map((z) => z.zone),
      ["top", "left", "center", "right", "bottom"],
    );
    for (let i = 0; i < tiles.length; i += 1) {
      const a = tiles[i];
      assert.ok(a.x >= 6 && a.y >= 6);
      assert.ok(a.x + a.width <= 494 && a.y + a.height <= 594);
      for (let j = i + 1; j < tiles.length; j += 1) {
        const b = tiles[j];
        const overlapsX = a.x < b.x + b.width && a.x + a.width > b.x;
        const overlapsY = a.y < b.y + b.height && a.y + a.height > b.y;
        assert.equal(overlapsX && overlapsY, false, `zones ${a.zone} and ${b.zone} must not overlap`);
      }
    }

    // resolvePaneZoneGuide renders all 5 zones even on disabled cross-Workspace edge hover
    const disabledGuide = resolvePaneZoneGuide(
      {
        active: true,
        targetRegion: "main",
        targetPane: "p1",
        zone: "left",
        action: null,
        label: null,
        canSplitEdges: false,
        centerLabel: "Switch to Session",
        disabled: true,
        disabledReason: "Same Workspace only",
        targetRect: { x: 280, y: 50, width: 500, height: 630 },
      },
      "p1",
      { excludeHeader: true, headerHeight: 30 },
    );
    assert.ok(disabledGuide);
    assert.equal(disabledGuide.zones.length, 5);
    assert.equal(disabledGuide.zones.find((z) => z.zone === "left").active, true);
    assert.equal(disabledGuide.zones.find((z) => z.zone === "left").disabled, true);
    assert.equal(disabledGuide.zones.find((z) => z.zone === "center").disabled, false);
    assert.equal(disabledGuide.zones.find((z) => z.zone === "center").label, "Switch to Session");
    assert.equal(disabledGuide.disabledReason, "Same Workspace only");

    // Fallback preview in Canopy Hidden mode also exposes all 5 zones
    const fbGuide = resolveFallbackDropPreview({
      active: true,
      fallbackMode: true,
      targetRegion: "main",
      targetPane: "p1",
      zone: "center",
      action: "swap-pane",
      label: "Swap Pane",
      canSplitEdges: true,
      centerLabel: "Swap Pane",
      disabled: false,
      targetRect: { x: 280, y: 50, width: 990, height: 700 },
    });
    assert.ok(fbGuide);
    assert.equal(fbGuide.zones.length, 5);
    assert.equal(fbGuide.zones.find((z) => z.zone === "center").active, true);
    assert.equal(fbGuide.zones.find((z) => z.zone === "center").label, "Swap Pane");
  });

  it("enforces source eligibility and same-Workspace (including linked worktree Branch Groups) vs cross-Workspace/cross-machine boundaries", () => {
    // Eligible: single-pane live session
    assert.equal(
      isEligibleCentralDragSource({ kind: "session", tabId: "t1", terminal: "term-1", paneCount: 1 }),
      true,
    );
    // Ineligible: Workspace pill or multi-pane ◫N session pill
    assert.equal(
      isEligibleCentralDragSource({ kind: "workspace", workspaceKey: "local:/proj/api" }),
      false,
    );
    assert.equal(
      isEligibleCentralDragSource({ kind: "session", tabId: "t2", terminal: "term-2", paneCount: 2 }),
      false,
    );

    // Same Workspace (same space)
    assert.equal(
      isSameWorkspaceForSplit(
        { spaceId: "sp-1", workspaceKey: "local:/proj/api", machine: null },
        { spaceId: "sp-1", workspaceKey: "local:/proj/api", machine: null },
      ),
      true,
    );
    // Same Workspace across linked worktree Branch Groups (different spaceId, same workspaceKey & machine)
    assert.equal(
      isSameWorkspaceForSplit(
        { spaceId: "sp-wt", workspaceKey: "local:/proj/api", machine: null },
        { spaceId: "sp-main", workspaceKey: "local:/proj/api", machine: null },
      ),
      true,
    );
    // Cross-Workspace (same machine, different workspaceKey)
    assert.equal(
      isSameWorkspaceForSplit(
        { spaceId: "sp-web", workspaceKey: "local:/proj/web", machine: null },
        { spaceId: "sp-api", workspaceKey: "local:/proj/api", machine: null },
      ),
      false,
    );
    // Cross-machine (even if folder basename looks similar)
    assert.equal(
      isSameWorkspaceForSplit(
        { spaceId: "vps/sp-api", workspaceKey: "vps:/srv/api", machine: "vps" },
        { spaceId: "sp-api", workspaceKey: "local:/srv/api", machine: null },
      ),
      false,
    );

    // Legacy resolvePaneDropIndicator stays backward compatible
    assert.deepEqual(
      resolvePaneDropIndicator({ targetPane: "p1", zone: "right" }, "p1"),
      { zone: "right", label: "Split Right" },
    );
    assert.deepEqual(
      resolvePaneDropIndicator({ targetPane: "p1", zone: "down" }, "p1"),
      { zone: "down", label: "Split Down" },
    );
    assert.deepEqual(
      resolvePaneDropIndicator({ targetPane: "p1", zone: "left", action: "split-left", label: "Split Left" }, "p1"),
      { zone: "left", label: "Split Left" },
    );
    assert.equal(
      resolvePaneDropPreview({ active: true, targetPane: "p1", zone: "left", action: null, disabled: true }, "p1"),
      null,
    );
    const preview = resolvePaneDropPreview(
      {
        active: true,
        targetPane: "p1",
        zone: "left",
        action: "split-left",
        label: "Split Left",
        targetRect: { x: 280, y: 50, width: 400, height: 600 },
      },
      "p1",
    );
    assert.equal(preview.label, "Split Left");
    assert.equal(preview.zone, "left");
    assert.deepEqual(preview.band, { x: 0, y: 0, width: 200, height: 600 });
  });
});

describe("pane-drag — unified drag coordinator (transition-only shared state, async park->unzoom->focus->keep->swap, center switch, cancel)", () => {
  function makeMockEnv({
    activeTabId = "tab-main",
    targetZoomed = false,
    headersHidden = false,
    sourceWorkspaceKey = "local:/Users/alice/Projects/api",
    sourceMachine = null,
    sourceSpaceId = "sp-api",
    targetWorkspaceKey = "local:/Users/alice/Projects/api",
    targetMachine = null,
    targetSpaceId = "sp-api",
    multiPane = false,
    // The mod's Canopy Store copy, as arbor-sidebar and arbor-pane hand it to their runtimes.
    canopy = null,
  } = {}) {
    const sharedMap = new Map();
    const sharedWrites = [];
    const runCalls = [];
    const mergeCallbacks = [];
    const registry = createDragGeometryRegistry();

    let spacesState = [
      {
        id: targetSpaceId,
        name: "api",
        folder: "/Users/alice/Projects/api",
        machine: targetMachine,
        active: true,
        tabs: [
          { id: activeTabId, active: true, panes: multiPane ? 2 : 1, zoomed: targetZoomed },
          ...(sourceSpaceId === targetSpaceId
            ? [{ id: "tab-src", active: false, panes: 1, zoomed: false }]
            : []),
        ],
      },
      ...(sourceSpaceId !== targetSpaceId
        ? [
            {
              id: sourceSpaceId,
              name: sourceWorkspaceKey.split("/").pop(),
              folder: sourceWorkspaceKey.split(":")[1] ?? "/Users/alice/Projects/other",
              machine: sourceMachine,
              active: false,
              tabs: [{ id: "tab-src", active: true, panes: 1, zoomed: false }],
            },
          ]
        : []),
    ];

    let panesState = [
      {
        pane: "p-target-1",
        tab: activeTabId,
        terminal: "term-t1",
        cwd: "/Users/alice/Projects/api",
        focused: true,
        zoomed: targetZoomed,
      },
      ...(multiPane
        ? [
            {
              pane: "p-target-2",
              tab: activeTabId,
              terminal: "term-t2",
              cwd: "/Users/alice/Projects/api",
              focused: false,
              zoomed: false,
            },
          ]
        : []),
      {
        pane: "p-src",
        tab: "tab-src",
        terminal: "term-src",
        cwd: sourceWorkspaceKey.split(":")[1] ?? "/Users/alice/Projects/api",
        focused: false,
        zoomed: false,
      },
    ];

    const dockContext = {
      workspaces: [],
      sessions: [
        {
          tabId: activeTabId,
          spaceId: targetSpaceId,
          paneId: "p-target-1",
          workspaceKey: targetWorkspaceKey,
          machine: targetMachine,
        },
        {
          tabId: "tab-src",
          spaceId: sourceSpaceId,
          paneId: "p-src",
          workspaceKey: sourceWorkspaceKey,
          machine: sourceMachine,
        },
      ],
    };
    sharedMap.set("herdr-works.arbor.dockContext", dockContext);

    if (!headersHidden) {
      if (multiPane && !targetZoomed) {
        registry.recordPaneHeader("p-target-1", { x: 280, y: 50, width: 496, height: 30 }, { tabId: activeTabId });
        registry.recordPaneHeader("p-target-2", { x: 784, y: 50, width: 496, height: 30 }, { tabId: activeTabId });
      } else {
        registry.recordPaneHeader("p-target-1", { x: 280, y: 50, width: 1000, height: 30 }, { tabId: activeTabId });
      }
    }
    registry.recordDockBounds({ x: 272, y: 0, width: 1008, height: 42 });

    let nextPaneSeq = 100;
    const host = {
      spaces: () => spacesState,
      panes: () => panesState,
      focused: () => {
        const fp = panesState.find((p) => p.focused) ?? panesState[0] ?? null;
        return fp ? { space: targetSpaceId, tab: fp.tab, pane: fp.pane, terminal: fp.terminal } : null;
      },
      layout: () =>
        makeLayout({
          sidebarPx: 272,
          tabsPx: 42,
          statusPx: 28,
          panelHidden: true,
          headerReveal: headersHidden ? "never" : "always",
        }),
      settings: () => ({ zoom: 1 }),
      viewportSize: () => ({ width: 1280, height: 687 }),
      shared: (k) => sharedMap.get(k),
      setShared: (k, v) => {
        sharedMap.set(k, v);
        if (k === DRAG_SHARED_KEY) {
          sharedWrites.push(v);
        }
      },
      sleep: async () => {},
      onMergeComplete: (info) => mergeCallbacks.push(info),
      run: (cmd, args) => {
        runCalls.push({ cmd, args });
        if (cmd === "terminal.park") {
          panesState = panesState.filter((p) => p.terminal !== args.terminal);
          spacesState = spacesState.map((sp) => ({
            ...sp,
            tabs: sp.tabs.filter((t) => panesState.some((p) => p.tab === t.id)),
          }));
        } else if (cmd === "pane.zoom") {
          panesState = panesState.map((p) =>
            p.pane === args.pane ? { ...p, zoomed: !p.zoomed } : p,
          );
          spacesState = spacesState.map((sp) => ({
            ...sp,
            tabs: sp.tabs.map((t) => ({
              ...t,
              zoomed: panesState.some((p) => p.tab === t.id && p.zoomed),
            })),
          }));
        } else if (cmd === "pane.focus") {
          panesState = panesState.map((p) => ({
            ...p,
            focused: p.pane === args.pane || (args.terminal && p.terminal === args.terminal),
          }));
        } else if (cmd === "terminal.keep") {
          const focused = panesState.find((p) => p.focused) ?? panesState[0];
          const newPaneId = `p-kept-${++nextPaneSeq}`;
          panesState = [
            ...panesState.map((p) => ({ ...p, focused: false })),
            {
              pane: newPaneId,
              tab: focused.tab,
              terminal: args.terminal,
              cwd: "/Users/alice/Projects/api",
              focused: true,
              zoomed: false,
            },
          ];
        }
      },
    };

    const coordinator = createDragDriver(host, { geometryRegistry: registry, canopy });
    return { coordinator, host, sharedMap, sharedWrites, runCalls, mergeCallbacks, registry };
  }

  it("writes transition-only updates to shared('herdr-works.arbor.drag') and executes park -> focus -> keep (+ swap for Left/Top)", async () => {
    const env = makeMockEnv({ multiPane: true });
    const source = {
      kind: "session",
      origin: "dock",
      tabId: "tab-src",
      paneId: "p-src",
      terminal: "term-src",
      spaceId: "sp-api",
      workspaceKey: "local:/Users/alice/Projects/api",
      machine: null,
      paneCount: 1,
      label: "Worker",
    };

    env.coordinator.beginDrag(source, { x: 400, y: 20 });

    // Move multiple pixels within p-target-2's LEFT 25% edge (x in [784, 908]) -> only ONE setShared write!
    env.coordinator.updatePointer({ x: 800, y: 200 });
    env.coordinator.updatePointer({ x: 805, y: 205 });
    env.coordinator.updatePointer({ x: 810, y: 210 });
    assert.equal(env.sharedWrites.length, 1, "per-pixel motion in same target+zone must not spam setShared");
    assert.equal(env.sharedWrites[0].targetPane, "p-target-2");
    assert.equal(env.sharedWrites[0].zone, "left");
    assert.equal(env.sharedWrites[0].action, "split-left");
    assert.equal(env.sharedWrites[0].label, "Split Left");

    const res = await env.coordinator.commitDrop();
    assert.equal(res.outcome, "split-left");
    assert.equal(env.sharedMap.get(DRAG_SHARED_KEY), null, "drop must clear shared drag state");
    assert.deepEqual(env.runCalls, [
      { cmd: "terminal.park", args: { terminal: "term-src" } },
      { cmd: "pane.focus", args: { pane: "p-target-2" } },
      { cmd: "terminal.keep", args: { terminal: "term-src", place: "right" } },
      { cmd: "pane.swap", args: { pane: "p-kept-101", target: "p-target-2" } },
    ]);
    assert.equal(env.mergeCallbacks.length, 1);
    assert.equal(env.mergeCallbacks[0].sourceTabId, "tab-src");
    assert.equal(env.mergeCallbacks[0].targetTabId, "tab-main");
  });

  it("executes Split Right and Split Bottom without pane.swap, and Split Top with place:'down' + pane.swap", async () => {
    // Split Right (no swap)
    const envR = makeMockEnv();
    const src = {
      kind: "session",
      origin: "dock",
      tabId: "tab-src",
      paneId: "p-src",
      terminal: "term-src",
      spaceId: "sp-api",
      workspaceKey: "local:/Users/alice/Projects/api",
      machine: null,
      paneCount: 1,
      label: "Worker",
    };
    envR.coordinator.beginDrag(src, { x: 400, y: 20 });
    envR.coordinator.updatePointer({ x: 1200, y: 300 }); // right 25% of [280, 1280]
    const resR = await envR.coordinator.commitDrop();
    assert.equal(resR.outcome, "split-right");
    assert.deepEqual(
      envR.runCalls.map((c) => c.cmd),
      ["terminal.park", "pane.focus", "terminal.keep"],
    );
    assert.deepEqual(envR.runCalls[2].args, { terminal: "term-src", place: "right" });

    // Split Bottom (no swap)
    const envB = makeMockEnv();
    envB.coordinator.beginDrag(src, { x: 400, y: 20 });
    envB.coordinator.updatePointer({ x: 750, y: 610 }); // bottom 25%
    const resB = await envB.coordinator.commitDrop();
    assert.equal(resB.outcome, "split-bottom");
    assert.deepEqual(
      envB.runCalls.map((c) => c.cmd),
      ["terminal.park", "pane.focus", "terminal.keep"],
    );
    assert.deepEqual(envB.runCalls[2].args, { terminal: "term-src", place: "down" });

    // Split Top (place:'down' + pane.swap)
    const envT = makeMockEnv();
    envT.coordinator.beginDrag(src, { x: 400, y: 20 });
    envT.coordinator.updatePointer({ x: 750, y: 80 }); // top 25%
    const resT = await envT.coordinator.commitDrop();
    assert.equal(resT.outcome, "split-top");
    assert.deepEqual(envT.runCalls, [
      { cmd: "terminal.park", args: { terminal: "term-src" } },
      { cmd: "pane.focus", args: { pane: "p-target-1" } },
      { cmd: "terminal.keep", args: { terminal: "term-src", place: "down" } },
      { cmd: "pane.swap", args: { pane: "p-kept-101", target: "p-target-1" } },
    ]);
  });

  it("automatically unzooms a Zoomed target multi-pane Session before attaching the new Split Pane", async () => {
    const env = makeMockEnv({ multiPane: true, targetZoomed: true });
    const src = {
      kind: "session",
      origin: "dock",
      tabId: "tab-src",
      paneId: "p-src",
      terminal: "term-src",
      spaceId: "sp-api",
      workspaceKey: "local:/Users/alice/Projects/api",
      machine: null,
      paneCount: 1,
      label: "Worker",
    };

    env.coordinator.beginDrag(src, { x: 400, y: 20 });
    env.coordinator.updatePointer({ x: 1200, y: 300 });
    const res = await env.coordinator.commitDrop();
    assert.equal(res.outcome, "split-right");
    assert.deepEqual(env.runCalls, [
      { cmd: "terminal.park", args: { terminal: "term-src" } },
      { cmd: "pane.zoom", args: { pane: "p-target-1" } },
      { cmd: "pane.focus", args: { pane: "p-target-1" } },
      { cmd: "terminal.keep", args: { terminal: "term-src", place: "right" } },
    ]);
  });

  it("switches focus on center 50%x50% drop, and disables 4-way split edges while allowing center switch for cross-Workspace / remote drags", async () => {
    // Cross-Workspace drag
    const env = makeMockEnv({
      sourceSpaceId: "sp-web",
      sourceWorkspaceKey: "local:/Users/alice/Projects/web",
      sourceMachine: null,
    });
    const crossSrc = {
      kind: "session",
      origin: "dock",
      tabId: "tab-src",
      paneId: "p-src",
      terminal: "term-src",
      spaceId: "sp-web",
      workspaceKey: "local:/Users/alice/Projects/web",
      machine: null,
      paneCount: 1,
      label: "Web task",
    };

    env.coordinator.beginDrag(crossSrc, { x: 400, y: 20 });
    // Hover over left 25% edge -> disabled!
    const edgeState = env.coordinator.updatePointer({ x: 320, y: 300 });
    assert.equal(edgeState.action, null);
    assert.equal(edgeState.disabled, true);
    assert.equal(resolvePaneDropPreview(edgeState, "p-target-1"), null);

    // Dropping on disabled edge cancels with zero side effects
    const edgeDrop = await env.coordinator.commitDrop();
    assert.equal(edgeDrop.outcome, "cancelled");
    assert.deepEqual(env.runCalls, []);

    // Drag again to center 50%x50% -> Switch to Session!
    env.coordinator.beginDrag(crossSrc, { x: 400, y: 20 });
    const centerState = env.coordinator.updatePointer({ x: 750, y: 350 });
    assert.equal(centerState.zone, "center");
    assert.equal(centerState.action, "switch-session");
    assert.equal(centerState.label, "Switch to Session");
    const centerDrop = await env.coordinator.commitDrop();
    assert.equal(centerDrop.outcome, "switch-session");
    assert.deepEqual(env.runCalls, [{ cmd: "pane.focus", args: { pane: "p-src" } }]);

    // Remote machine drag -> edges disabled, center switches!
    const envRemote = makeMockEnv({
      sourceSpaceId: "vps/sp-api",
      sourceWorkspaceKey: "vps:/srv/api",
      sourceMachine: "vps",
    });
    const remoteSrc = {
      ...crossSrc,
      spaceId: "vps/sp-api",
      workspaceKey: "vps:/srv/api",
      machine: "vps",
    };
    envRemote.coordinator.beginDrag(remoteSrc, { x: 400, y: 20 });
    assert.equal(envRemote.coordinator.updatePointer({ x: 320, y: 300 }).disabled, true);
    assert.equal(envRemote.coordinator.updatePointer({ x: 750, y: 350 }).action, "switch-session");
    assert.equal((await envRemote.coordinator.commitDrop()).outcome, "switch-session");
    assert.deepEqual(envRemote.runCalls, [{ cmd: "pane.focus", args: { pane: "p-src" } }]);
  });

  it("supports Canopy Hidden fallback targeting the focused pane via main work area bounds", async () => {
    const env = makeMockEnv({ headersHidden: true });
    const src = {
      kind: "session",
      origin: "dock",
      tabId: "tab-src",
      paneId: "p-src",
      terminal: "term-src",
      spaceId: "sp-api",
      workspaceKey: "local:/Users/alice/Projects/api",
      machine: null,
      paneCount: 1,
      label: "Worker",
    };

    env.coordinator.beginDrag(src, { x: 400, y: 20 });
    const state = env.coordinator.updatePointer({ x: 1200, y: 300 });
    assert.equal(state.fallbackMode, true);
    assert.equal(state.targetPane, "p-target-1");
    assert.equal(state.action, "split-right");

    const res = await env.coordinator.commitDrop();
    assert.equal(res.outcome, "split-right");
    assert.deepEqual(
      env.runCalls.map((c) => c.cmd),
      ["terminal.park", "pane.focus", "terminal.keep"],
    );
  });

  it("activates Canopy Hidden fallback when the mod's Canopy Store says paneHeader.reveal is 'hidden'", () => {
    const env = makeMockEnv({ canopy: { get: () => ({ paneHeader: { reveal: "hidden" } }) } });
    const src = {
      kind: "session",
      origin: "dock",
      tabId: "tab-src",
      paneId: "p-src",
      terminal: "term-src",
      spaceId: "sp-api",
      workspaceKey: "local:/Users/alice/Projects/api",
      machine: null,
      paneCount: 1,
      label: "Worker",
    };

    env.coordinator.beginDrag(src, { x: 400, y: 20 });
    const state = env.coordinator.updatePointer({ x: 1200, y: 300 });
    assert.equal(state.fallbackMode, true);
    assert.equal(state.targetPane, "p-target-1");
    assert.equal(state.action, "split-right");
  });

  it("cancels cleanly with zero side effects on cancelDrag (Escape/right-click), self-drop, or invalid release", async () => {
    const env = makeMockEnv();
    const src = {
      kind: "session",
      origin: "dock",
      tabId: "tab-src",
      paneId: "p-src",
      terminal: "term-src",
      spaceId: "sp-api",
      workspaceKey: "local:/Users/alice/Projects/api",
      machine: null,
      paneCount: 1,
      label: "Worker",
    };

    // Escape / right-click cancel while hovering valid split target
    env.coordinator.beginDrag(src, { x: 400, y: 20 });
    env.coordinator.updatePointer({ x: 320, y: 300 });
    assert.ok(env.sharedMap.get(DRAG_SHARED_KEY)?.active);
    env.coordinator.cancelDrag("escape");
    assert.equal(env.sharedMap.get(DRAG_SHARED_KEY), null);
    assert.deepEqual(env.runCalls, []);

    // Self-drop (dragging active tab onto itself) -> zero preview and zero commands
    const selfSrc = {
      ...src,
      tabId: "tab-main",
      paneId: "p-target-1",
      terminal: "term-t1",
    };
    env.coordinator.beginDrag(selfSrc, { x: 400, y: 20 });
    const selfState = env.coordinator.updatePointer({ x: 750, y: 350 });
    assert.equal(selfState.action, null);
    assert.equal((await env.coordinator.commitDrop()).outcome, "cancelled");
    assert.deepEqual(env.runCalls, []);

    // Release over invalid region (sidebar x=100)
    env.coordinator.beginDrag(src, { x: 400, y: 20 });
    const sidebarState = env.coordinator.updatePointer({ x: 100, y: 300 });
    assert.equal(sidebarState.action, null);
    assert.equal((await env.coordinator.commitDrop()).outcome, "cancelled");
    assert.deepEqual(env.runCalls, []);
  });

  it("allows same-Workspace split merge across linked worktree Branch Groups and targets bottom-right pane in a 4-pane 2x2 layout", async () => {
    const env = makeMockEnv({
      sourceSpaceId: "sp-api-wt",
      sourceWorkspaceKey: "local:/Users/alice/Projects/api",
      targetSpaceId: "sp-api-main",
      targetWorkspaceKey: "local:/Users/alice/Projects/api",
    });

    // Replace active tab panes with a 4-pane 2x2 grid
    const sharedMap = env.sharedMap;
    const fourPanes = [
      { pane: "p-tl", tab: "tab-main", terminal: "term-tl", cwd: "/Users/alice/Projects/api", focused: true, zoomed: false },
      { pane: "p-tr", tab: "tab-main", terminal: "term-tr", cwd: "/Users/alice/Projects/api", focused: false, zoomed: false },
      { pane: "p-bl", tab: "tab-main", terminal: "term-bl", cwd: "/Users/alice/Projects/api", focused: false, zoomed: false },
      { pane: "p-br", tab: "tab-main", terminal: "term-br", cwd: "/Users/alice/Projects/api", focused: false, zoomed: false },
      { pane: "p-src", tab: "tab-src", terminal: "term-src", cwd: "/Users/alice/.herdr/worktrees/api-feat", focused: false, zoomed: false },
    ];
    let livePanes = [...fourPanes];
    const reg4 = createDragGeometryRegistry();
    reg4.recordDockBounds({ x: 272, y: 0, width: 1008, height: 42 });
    reg4.recordPaneHeader("p-tl", { x: 280, y: 50, width: 496, height: 30 }, { tabId: "tab-main" });
    reg4.recordPaneHeader("p-tr", { x: 784, y: 50, width: 496, height: 30 }, { tabId: "tab-main" });
    reg4.recordPaneHeader("p-bl", { x: 280, y: 354, width: 496, height: 30 }, { tabId: "tab-main" });
    reg4.recordPaneHeader("p-br", { x: 784, y: 354, width: 496, height: 30 }, { tabId: "tab-main" });

    const runCalls = [];
    const coord = createDragDriver(
      {
        spaces: () => [
          {
            id: "sp-api-main",
            name: "api",
            folder: "/Users/alice/Projects/api",
            machine: null,
            active: true,
            tabs: [{ id: "tab-main", active: true, panes: 4, zoomed: false }],
          },
          {
            id: "sp-api-wt",
            name: "api-feat",
            folder: "/Users/alice/.herdr/worktrees/api-feat",
            machine: null,
            active: false,
            tabs: [{ id: "tab-src", active: true, panes: 1, zoomed: false }],
          },
        ],
        panes: () => livePanes,
        focused: () => ({ space: "sp-api-main", tab: "tab-main", pane: "p-tl", terminal: "term-tl" }),
        layout: () => makeLayout(),
        settings: () => ({ zoom: 1 }),
        viewportSize: () => ({ width: 1280, height: 687 }),
        shared: (k) => sharedMap.get(k),
        setShared: (k, v) => sharedMap.set(k, v),
        sleep: async () => {},
        run: (cmd, args) => {
          runCalls.push({ cmd, args });
          if (cmd === "terminal.park") {
            livePanes = livePanes.filter((p) => p.terminal !== args.terminal);
          } else if (cmd === "pane.focus") {
            livePanes = livePanes.map((p) => ({ ...p, focused: p.pane === args.pane }));
          } else if (cmd === "terminal.keep") {
            livePanes = [...livePanes, { pane: "p-new-wt", tab: "tab-main", terminal: args.terminal, focused: true }];
          }
        },
      },
      { geometryRegistry: reg4 },
    );

    const wtSource = {
      kind: "session",
      origin: "dock",
      tabId: "tab-src",
      paneId: "p-src",
      terminal: "term-src",
      spaceId: "sp-api-wt",
      workspaceKey: "local:/Users/alice/Projects/api",
      machine: null,
      paneCount: 1,
      label: "Worktree agent",
    };

    coord.beginDrag(wtSource, { x: 400, y: 20 });
    // Pointer inside bottom-right pane p-br (x in [784, 1280], y in [354, 650]), bottom 25% edge (y=630)
    const state = coord.updatePointer({ x: 1000, y: 630 });
    assert.equal(state.targetPane, "p-br");
    assert.equal(state.zone, "bottom");
    assert.equal(state.action, "split-bottom");

    const res = await coord.commitDrop();
    assert.equal(res.outcome, "split-bottom");
    assert.deepEqual(runCalls, [
      { cmd: "terminal.park", args: { terminal: "term-src" } },
      { cmd: "pane.focus", args: { pane: "p-br" } },
      { cmd: "terminal.keep", args: { terminal: "term-src", place: "down" } },
    ]);
  });
});

describe("Focus Dock controller — paneCount projection and pin inheritance/deduplication on merge", () => {
  function makeDockEnv(initialPins = []) {
    const sharedMap = new Map();
    const storageMap = new Map();
    sharedMap.set(SHARED_KEYS.PINS, initialPins);
    const runCalls = [];
    const dock = createDockController({
      run: (cmd, args) => runCalls.push({ cmd, args }),
      shared: (k) => sharedMap.get(k),
      setShared: (k, v) => sharedMap.set(k, v),
      readStorage: (k) => storageMap.get(k),
      writeStorage: (k, v) => storageMap.set(k, v),
    });
    return { dock, sharedMap, runCalls };
  }

  it("exposes live paneCount on projected Session pills so single-pane pills can drag-to-split while multi-pane pills cannot", () => {
    const { dock } = makeDockEnv([
      { kind: "session", key: "tab-single" },
      { kind: "session", key: "tab-multi" },
    ]);

    const vm = dock.project({
      home: "/Users/alice",
      layout: makeLayout(),
      window: { platform: "macos", titlebar: "none" },
      spaces: [
        {
          id: "sp-1",
          name: "api",
          folder: "/Users/alice/Projects/api",
          machine: null,
          active: true,
          tabs: [
            { id: "tab-single", active: false, panes: 1, status: "idle" },
            { id: "tab-multi", active: true, panes: 2, status: "working" },
          ],
        },
      ],
      panes: [
        { pane: "p1", tab: "tab-single", terminal: "t1", title: "Single", cwd: "/Users/alice/Projects/api", focused: false },
        { pane: "p2a", tab: "tab-multi", terminal: "t2a", title: "Left", cwd: "/Users/alice/Projects/api", focused: true },
        { pane: "p2b", tab: "tab-multi", terminal: "t2b", title: "Right", cwd: "/Users/alice/Projects/api", focused: false },
      ],
      agents: [],
    });

    const singlePill = vm.pinnedItems.find((p) => p.tabId === "tab-single");
    const multiPill = vm.pinnedItems.find((p) => p.tabId === "tab-multi");
    assert.equal(singlePill.paneCount, 1);
    assert.equal(multiPill.paneCount, 2);
    assert.equal(isEligibleCentralDragSource({ ...singlePill, terminal: singlePill.address }), true);
    assert.equal(isEligibleCentralDragSource({ ...multiPill, terminal: multiPill.address }), false);
  });

  it("inherits pin slot when merging a Pinned single-pane Session into an unpinned Session, and deduplicates keeping target's slot when both are Pinned", () => {
    // Case 1: Pinned source (slot 1, between ws-a and ws-b) merged into unpinned target -> target inherits slot 1!
    const env1 = makeDockEnv([
      { kind: "workspace", key: "local:/proj/a" },
      { kind: "session", key: "tab-src", tabId: "tab-src", spaceId: "sp-1", paneId: "p-src" },
      { kind: "workspace", key: "local:/proj/b" },
    ]);
    const inherited = env1.dock.pins.apply({ type: "reconcileMerge", sourceTabId: "tab-src", target: {
      tabId: "tab-target",
      spaceId: "sp-1",
      paneId: "p-target",
      workspaceKey: "local:/proj/a",
      address: "term-target",
      title: "Merged target",
    } }).pins;
    assert.deepEqual(
      inherited.map((p) => ({ kind: p.kind, key: p.key })),
      [
        { kind: "workspace", key: "local:/proj/a" },
        { kind: "session", key: "tab-target" },
        { kind: "workspace", key: "local:/proj/b" },
      ],
    );
    assert.deepEqual(
      env1.sharedMap.get(SHARED_KEYS.PINS).map((p) => p.key),
      ["local:/proj/a", "tab-target", "local:/proj/b"],
    );

    // Case 2: Both source (slot 0) and target (slot 2) are Pinned -> keep target's slot and remove duplicate source!
    const env2 = makeDockEnv([
      { kind: "session", key: "tab-src", tabId: "tab-src" },
      { kind: "workspace", key: "local:/proj/a" },
      { kind: "session", key: "tab-target", tabId: "tab-target", title: "Target" },
      { kind: "workspace", key: "local:/proj/b" },
    ]);
    const deduped = env2.dock.pins.apply({ type: "reconcileMerge", sourceTabId: "tab-src", target: {
      tabId: "tab-target",
      spaceId: "sp-1",
      paneId: "p-target",
    } }).pins;
    assert.deepEqual(
      deduped.map((p) => ({ kind: p.kind, key: p.key })),
      [
        { kind: "workspace", key: "local:/proj/a" },
        { kind: "session", key: "tab-target" },
        { kind: "workspace", key: "local:/proj/b" },
      ],
    );

    // Case 3: Unpinned source merged into unpinned or pinned target -> pins unchanged!
    const env3 = makeDockEnv([
      { kind: "workspace", key: "local:/proj/a" },
      { kind: "session", key: "tab-target", tabId: "tab-target" },
    ]);
    const unchanged = env3.dock.pins.apply({ type: "reconcileMerge", sourceTabId: "tab-unpinned", target: {
      tabId: "tab-target",
      spaceId: "sp-1",
      paneId: "p-target",
    } }).pins;
    assert.deepEqual(
      unchanged.map((p) => p.key),
      ["local:/proj/a", "tab-target"],
    );
  });
});

describe("pane-drag — view wiring across participating Arbor mods", () => {
  it("hit-tests expanded sidebar bounds for detachable Split Panes and formats the sidebar drop indicator", () => {
    const reg = createDragGeometryRegistry();
    assert.deepEqual(
      reg.recordSidebarBounds({ x: 0, y: 80, width: 544, height: 1400 }, 2),
      { x: 0, y: 40, width: 272, height: 700 },
    );

    const detachable = {
      kind: "pane",
      origin: "sidebar",
      tabId: "tab-split",
      paneId: "p-2",
      terminal: "t-2",
      paneCount: 2,
      label: "zsh",
    };
    const rowBounds = { x: 20, y: 180, width: 240, height: 25 };

    assert.equal(
      hitTestSidebarZone({
        sidebarBounds: reg.getSidebarBounds(),
        sourceBounds: rowBounds,
        pointer: { x: 80, y: 192 },
        source: detachable,
      }),
      null,
    );
    const hit = hitTestSidebarZone({
      sidebarBounds: reg.getSidebarBounds(),
      sourceBounds: rowBounds,
      pointer: { x: 80, y: 240 },
      source: detachable,
    });
    assert.deepEqual(hit, {
      targetRegion: "sidebar",
      action: "detach-sidebar",
      label: "Detach to Session",
    });

    assert.deepEqual(
      resolveSidebarDropIndicator(
        {
          active: true,
          disabled: false,
          targetRegion: "sidebar",
          action: "detach-sidebar",
          label: "Detach to Session",
          source: detachable,
        },
        "tab-split",
      ),
      {
        action: "detach-sidebar",
        label: "Detach to Session",
        sourceTabId: "tab-split",
        sourcePaneId: "p-2",
        sourceLabel: "zsh",
      },
    );
  });

  // Geometry, cancel, and commit wiring are Drag Runtime behaviour (arbor-drag-runtime.test.js);
  // the views only host the drop previews in explicit-height Popups.
  it("hosts the pane 5-zone guide and the Canopy Hidden fallback guide in Popups", () => {
    const paneMain = readFileSync(
      new URL("../mods/arbor-pane/main.js", import.meta.url),
      "utf8",
    );
    assert.match(paneMain, /Popup\.new\(`arbor-pane-drop-popup-\$\{paneId\}`/);

    const dockMain = readFileSync(
      new URL("../mods/arbor-dock/main.js", import.meta.url),
      "utf8",
    );
    assert.match(dockMain, /Popup\.new\("arbor-dock-fallback-drop-popup"/);
  });
});
