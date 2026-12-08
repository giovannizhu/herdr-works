import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DRAG_SHARED_KEY, DRAG_COMMIT_KEY, createDragRuntime, dragInternals } from "../mods/arbor-pane/core/pane-drag.js";
import { ambientRoot, createDragDriver, createFakeCx, livePort } from "./support/drag-driver.js";
import { createDockController, SHARED_KEYS } from "../mods/arbor-dock/core/dock-controller.js";
import { PINS_SHARED_KEY, createPinStore } from "../mods/arbor-dock/core/pin-store.js";
import { createDockLayout } from "../mods/arbor-dock/core/dock-layout.js";

const {
  DOCK_GEOMETRY_KEY,
  PANE_GEOMETRY_KEY,
  createDragGeometryRegistry,
  publishDockGeometryShared,
  publishPaneGeometryShared,
  resolveDockDropIndicator,
  shouldStartPaneDrag,
  isPaneClickFocus,
} = dragInternals;

function makeLayout() {
  return {
    id: "root",
    type: "row",
    divider: { width: 1 },
    children: [
      { id: "sidebar", hidden: false, size: { px: 272 } },
      {
        id: "work",
        type: "column",
        children: [
          { id: "tabs", size: { px: 42 } },
          {
            id: "work-body",
            type: "row",
            padding: 8,
            gap: 8,
            children: [
              {
                id: "main",
                content: {
                  tab: "active",
                  pane: {
                    gap: 8,
                    header: { height: 30, position: "top", reveal: "always" },
                  },
                },
              },
              { id: "panel", hidden: true, size: { px: 368 } },
            ],
          },
          { id: "status", hidden: false, size: { px: 28 } },
        ],
      },
    ],
  };
}

describe("pane-drag — Focus Dock geometry, slot hit-testing & external dock indicators", () => {
  it("resolves Pinned Items drop slots and Recent Sessions detach highlight for external Split Pane drags with transition-only shared writes", () => {
    const registry = createDragGeometryRegistry();
    registry.recordDockBounds({ x: 272, y: 0, width: 1008, height: 42 }, 1);
    registry.recordDockLayout({
      dockMode: "single-row",
      pillAreaBounds: { x: 282, y: 0, width: 780, height: 42 },
      pinnedBounds: [
        { left: 282, right: 382, top: 7, bottom: 35, pinIndex: 0 },
        { left: 388, right: 488, top: 7, bottom: 35, pinIndex: 2 },
      ],
      dividerX: 496,
      dividerBounds: { left: 495, right: 497, top: 14, bottom: 28 },
      pinnedCount: 2,
      recentCount: 2,
    });

    const sharedMap = new Map();
    const sharedWrites = [];
    const coord = createDragDriver(
      {
        spaces: () => [
          {
            id: "sp-api",
            name: "api",
            folder: "/Users/alice/Projects/api",
            machine: null,
            active: true,
            tabs: [{ id: "tab-multi", active: true, panes: 2, zoomed: false }],
          },
        ],
        panes: () => [
          { pane: "p1", tab: "tab-multi", terminal: "term-1", cwd: "/Users/alice/Projects/api", focused: true },
          { pane: "p2", tab: "tab-multi", terminal: "term-2", cwd: "/Users/alice/Projects/api", focused: false },
        ],
        focused: () => ({ space: "sp-api", tab: "tab-multi", pane: "p1", terminal: "term-1" }),
        layout: makeLayout,
        settings: () => ({ zoom: 1 }),
        viewportSize: () => ({ width: 1280, height: 800 }),
        shared: (k) => sharedMap.get(k),
        setShared: (k, v) => {
          sharedMap.set(k, v);
          if (k === DRAG_SHARED_KEY) sharedWrites.push(v);
        },
        run: () => {},
      },
      { geometryRegistry: registry },
    );

    const splitPaneSource = {
      kind: "pane",
      origin: "pane",
      tabId: "tab-multi",
      paneId: "p2",
      terminal: "term-2",
      spaceId: "sp-api",
      workspaceKey: "local:/Users/alice/Projects/api",
      machine: null,
      folder: "/Users/alice/Projects/api",
      label: "Shell",
      paneCount: 2,
    };

    assert.ok(coord.beginDrag(splitPaneSource, { x: 850, y: 65 }));

    // Hover between first and second pinned pills (slot 1 -> raw pinIndex 2)
    const s1a = coord.updatePointer({ x: 385, y: 20 });
    const s1b = coord.updatePointer({ x: 390, y: 21 });
    assert.equal(s1a.targetRegion, "dock");
    assert.equal(s1a.dockZone, "pinned");
    assert.equal(s1a.dropSlot, 1);
    assert.equal(s1a.rawDropSlot, 2);
    assert.equal(s1a.action, "detach-pin");
    assert.equal(sharedWrites.length, 1, "per-pixel motion in same dock slot must not spam setShared");
    assert.deepEqual(resolveDockDropIndicator(s1b), {
      zone: "pinned",
      dropSlot: 1,
      action: "detach-pin",
      label: "Detach & Pin",
    });

    // Hover over Recent Sessions zone (right of dividerX=496, inside pillAreaBounds)
    const recentState = coord.updatePointer({ x: 600, y: 20 });
    assert.equal(recentState.targetRegion, "dock");
    assert.equal(recentState.dockZone, "recent");
    assert.equal(recentState.dropSlot, null);
    assert.equal(recentState.action, "detach-recent");
    assert.deepEqual(resolveDockDropIndicator(recentState), {
      zone: "recent",
      dropSlot: null,
      action: "detach-recent",
      label: "Detach to Session",
    });

    // Hover over right controls (outside pillAreaBounds: x=1150) -> clears dock target
    const rightCtrl = coord.updatePointer({ x: 1150, y: 20 });
    assert.equal(rightCtrl.targetRegion, "none");
    assert.equal(sharedMap.get(DRAG_SHARED_KEY), null);
  });

  it("allows single-pane Session header to target Pinned Items only (pin-item) and rejects Recent zone when divider is present", () => {
    const registry = createDragGeometryRegistry();
    registry.recordDockBounds({ x: 272, y: 0, width: 1008, height: 42 }, 1);
    registry.recordDockLayout({
      dockMode: "single-row",
      pillAreaBounds: { x: 282, y: 0, width: 780, height: 42 },
      pinnedBounds: [{ left: 282, right: 382, top: 7, bottom: 35, pinIndex: 0 }],
      dividerX: 390,
      dividerBounds: { left: 389, right: 391, top: 14, bottom: 28 },
      pinnedCount: 1,
      recentCount: 1,
    });

    const sharedMap = new Map();
    const coord = createDragDriver(
      {
        spaces: () => [
          {
            id: "sp-api",
            name: "api",
            folder: "/Users/alice/Projects/api",
            machine: null,
            active: true,
            tabs: [{ id: "tab-solo", active: true, panes: 1, zoomed: false }],
          },
        ],
        panes: () => [
          { pane: "p-solo", tab: "tab-solo", terminal: "term-solo", cwd: "/Users/alice/Projects/api", focused: true },
        ],
        focused: () => ({ space: "sp-api", tab: "tab-solo", pane: "p-solo", terminal: "term-solo" }),
        layout: makeLayout,
        settings: () => ({ zoom: 1 }),
        viewportSize: () => ({ width: 1280, height: 800 }),
        shared: (k) => sharedMap.get(k),
        setShared: (k, v) => sharedMap.set(k, v),
        run: () => {},
      },
      { geometryRegistry: registry },
    );

    const soloSource = {
      kind: "pane",
      origin: "pane",
      tabId: "tab-solo",
      paneId: "p-solo",
      terminal: "term-solo",
      spaceId: "sp-api",
      workspaceKey: "local:/Users/alice/Projects/api",
      machine: null,
      folder: "/Users/alice/Projects/api",
      label: "Claude Code",
      paneCount: 1,
    };

    assert.ok(coord.beginDrag(soloSource, { x: 500, y: 65 }));

    // Left of pill 0 midpoint -> pin-item at slot 0
    const pinSlot0 = coord.updatePointer({ x: 300, y: 20 });
    assert.equal(pinSlot0.targetRegion, "dock");
    assert.equal(pinSlot0.dockZone, "pinned");
    assert.equal(pinSlot0.dropSlot, 0);
    assert.equal(pinSlot0.action, "pin-item");

    // Over Recent zone (right of divider) -> not detachable, returns none
    const overRecent = coord.updatePointer({ x: 520, y: 20 });
    assert.equal(overRecent.targetRegion, "none");
    assert.equal(overRecent.action, null);
  });
});

describe("pane-drag — detach-and-pin, detach-to-Recent, address-title cleanup & single-pane pinning", () => {
  function makeDetachEnv({
    initialPins = [
      { kind: "workspace", key: "local:/Users/alice/Projects/api" },
      { kind: "workspace", key: "local:/Users/alice/Projects/web" },
    ],
    paneCount = 2,
    secondPaneCwd = "/Users/alice/.herdr/worktrees/api-feat",
  } = {}) {
    const registry = createDragGeometryRegistry();
    registry.recordDockBounds({ x: 272, y: 0, width: 1008, height: 42 }, 1);
    registry.recordDockLayout({
      dockMode: "single-row",
      pillAreaBounds: { x: 282, y: 0, width: 780, height: 42 },
      pinnedBounds: [
        { left: 282, right: 382, top: 7, bottom: 35, pinIndex: 0 },
        { left: 388, right: 488, top: 7, bottom: 35, pinIndex: 1 },
      ],
      dividerX: 496,
      dividerBounds: { left: 495, right: 497, top: 14, bottom: 28 },
      pinnedCount: 2,
      recentCount: 1,
    });

    const sharedMap = new Map();
    sharedMap.set("herdr-works.arbor.pins", initialPins);
    const runCalls = [];
    let spacesState = [
      {
        id: "sp-api",
        name: "api",
        folder: "/Users/alice/Projects/api",
        machine: null,
        active: true,
        tabs: [
          {
            id: "tab-multi",
            name: "1",
            named: false,
            active: true,
            panes: paneCount,
            zoomed: false,
          },
        ],
      },
    ];
    let panesState = [
      {
        pane: "p1",
        tab: "tab-multi",
        terminal: "term-1",
        cwd: "/Users/alice/Projects/api",
        title: "Claude Code",
        focused: true,
      },
      ...(paneCount > 1
        ? [
            {
              pane: "p2",
              tab: "tab-multi",
              terminal: "term-2",
              cwd: secondPaneCwd,
              title: "Codex worktree",
              focused: false,
            },
          ]
        : []),
    ];

    let tabSeq = 50;
    const parkedCwds = new Map();
    const coord = createDragDriver(
      {
        spaces: () => spacesState,
        panes: () => panesState,
        focused: () => {
          const f = panesState.find((p) => p.focused) ?? panesState[0] ?? null;
          return f ? { space: "sp-api", tab: f.tab, pane: f.pane, terminal: f.terminal } : null;
        },
        layout: makeLayout,
        settings: () => ({ zoom: 1 }),
        viewportSize: () => ({ width: 1280, height: 800 }),
        shared: (k) => sharedMap.get(k),
        setShared: (k, v) => sharedMap.set(k, v),
        sleep: async () => {},
        run: (cmd, args) => {
          runCalls.push({ cmd, args });
          if (cmd === "terminal.park") {
            const existing = panesState.find((p) => p.terminal === args.terminal);
            if (existing) parkedCwds.set(args.terminal, existing.cwd);
            panesState = panesState.filter((p) => p.terminal !== args.terminal);
          } else if (cmd === "terminal.keep" && args.place === "tab") {
            const newTabId = `tab-detached-${++tabSeq}`;
            const newPaneId = `p-detached-${tabSeq}`;
            const cwd = parkedCwds.get(args.terminal) ?? "/Users/alice/Projects/api";
            // Simulate Herdr auto-naming the kept tab with raw terminal address (named: true)
            spacesState = spacesState.map((sp) =>
              sp.id === "sp-api"
                ? {
                    ...sp,
                    tabs: [
                      ...sp.tabs.map((t) => ({ ...t, active: false })),
                      {
                        id: newTabId,
                        name: args.terminal,
                        named: true,
                        active: true,
                        panes: 1,
                        zoomed: false,
                      },
                    ],
                  }
                : sp,
            );
            panesState = [
              ...panesState.map((p) => ({ ...p, focused: false })),
              {
                pane: newPaneId,
                tab: newTabId,
                terminal: args.terminal,
                cwd,
                title: "Codex worktree",
                focused: true,
              },
            ];
          } else if (cmd === "tab.rename") {
            spacesState = spacesState.map((sp) => ({
              ...sp,
              tabs: sp.tabs.map((t) =>
                t.id === args.id
                  ? { ...t, name: args.name === "" ? String(sp.tabs.length) : args.name, named: args.name !== "" }
                  : t,
              ),
            }));
          } else if (cmd === "tab.select") {
            spacesState = spacesState.map((sp) => ({
              ...sp,
              tabs: sp.tabs.map((t) => ({ ...t, active: t.id === args.id })),
            }));
          } else if (cmd === "pane.focus") {
            panesState = panesState.map((p) => ({
              ...p,
              focused: p.pane === args.pane || (args.terminal && p.terminal === args.terminal),
            }));
          }
        },
      },
      {
        geometryRegistry: registry,
        // The dock's Pin Store, sharing this window's `herdr-works.arbor.pins`.
        pins: createPinStore({
          readShared: () => sharedMap.get(PINS_SHARED_KEY),
          setShared: (list) => sharedMap.set(PINS_SHARED_KEY, list),
        }),
      },
    );

    return {
      coord,
      registry,
      sharedMap,
      runCalls,
      getSpaces: () => spacesState,
      getPanes: () => panesState,
    };
  }

  it("detaches a Split Pane onto Focus Dock Pinned Items, clears raw address auto-naming via tab.rename, and pins at exact dropped slot", async () => {
    const env = makeDetachEnv();
    const src = {
      kind: "pane",
      origin: "pane",
      tabId: "tab-multi",
      paneId: "p2",
      terminal: "term-2",
      spaceId: "sp-api",
      workspaceKey: "local:/Users/alice/Projects/api",
      machine: null,
      folder: "/Users/alice/.herdr/worktrees/api-feat",
      label: "Codex worktree",
      paneCount: 2,
    };

    env.coord.beginDrag(src, { x: 900, y: 65 });
    // Drop between pin 0 (api) and pin 1 (web) -> slot 1
    env.coord.updatePointer({ x: 385, y: 20 });
    const res = await env.coord.commitDrop();

    assert.equal(res.outcome, "detach-pin");
    assert.equal(res.newTabId, "tab-detached-51");
    assert.equal(res.dropSlot, 1);
    assert.equal(res.wasDraggedPaneFocused, false);
    assert.deepEqual(env.runCalls, [
      { cmd: "terminal.park", args: { terminal: "term-2" } },
      { cmd: "terminal.keep", args: { terminal: "term-2", place: "tab" } },
      { cmd: "tab.rename", args: { id: "tab-detached-51", name: "" } },
      { cmd: "tab.select", args: { id: "tab-multi" } },
      { cmd: "pane.focus", args: { pane: "p1" } },
    ]);

    // Raw terminal-address name was cleared (named: false)
    const detachedTab = env.getSpaces()[0].tabs.find((t) => t.id === "tab-detached-51");
    assert.equal(detachedTab.named, false);
    // Live worktree cwd preserved for automatic Branch Group re-affiliation
    const detachedPane = env.getPanes().find((p) => p.tab === "tab-detached-51");
    assert.equal(detachedPane.cwd, "/Users/alice/.herdr/worktrees/api-feat");

    // Pinned at exact slot 1 between api and web
    const pins = env.sharedMap.get("herdr-works.arbor.pins");
    assert.deepEqual(
      pins.map((p) => ({ kind: p.kind, key: p.key })),
      [
        { kind: "workspace", key: "local:/Users/alice/Projects/api" },
        { kind: "session", key: "tab-detached-51" },
        { kind: "workspace", key: "local:/Users/alice/Projects/web" },
      ],
    );
    assert.equal(env.sharedMap.get(DRAG_SHARED_KEY), null);
  });

  it("detaches a Split Pane onto Focus Dock Recent Sessions without altering existing Pinned Items and clears raw address auto-naming", async () => {
    const env = makeDetachEnv();
    const src = {
      kind: "pane",
      origin: "pane",
      tabId: "tab-multi",
      paneId: "p2",
      terminal: "term-2",
      spaceId: "sp-api",
      workspaceKey: "local:/Users/alice/Projects/api",
      machine: null,
      folder: "/Users/alice/.herdr/worktrees/api-feat",
      label: "Codex worktree",
      paneCount: 2,
    };

    env.coord.beginDrag(src, { x: 900, y: 65 });
    // Drop on Recent Sessions zone (right of dividerX=496)
    env.coord.updatePointer({ x: 640, y: 20 });
    const res = await env.coord.commitDrop();

    assert.equal(res.outcome, "detach-recent");
    assert.equal(res.newTabId, "tab-detached-51");
    assert.equal(res.wasDraggedPaneFocused, false);
    assert.deepEqual(env.runCalls, [
      { cmd: "terminal.park", args: { terminal: "term-2" } },
      { cmd: "terminal.keep", args: { terminal: "term-2", place: "tab" } },
      { cmd: "tab.rename", args: { id: "tab-detached-51", name: "" } },
      { cmd: "tab.select", args: { id: "tab-multi" } },
      { cmd: "pane.focus", args: { pane: "p1" } },
    ]);
    // Existing Pinned Items untouched
    assert.deepEqual(
      env.sharedMap.get("herdr-works.arbor.pins").map((p) => p.key),
      ["local:/Users/alice/Projects/api", "local:/Users/alice/Projects/web"],
    );
  });

  it("pins a single-pane Session header at the dropped Pinned Items slot without parking or keeping, and cancels harmlessly on central drop", async () => {
    const env = makeDetachEnv({ paneCount: 1 });
    env.registry.recordPaneHeader("p1", { x: 280, y: 50, width: 1000, height: 30 }, { tabId: "tab-multi" });

    const soloSrc = {
      kind: "pane",
      origin: "pane",
      tabId: "tab-multi",
      paneId: "p1",
      terminal: "term-1",
      spaceId: "sp-api",
      workspaceKey: "local:/Users/alice/Projects/api",
      machine: null,
      folder: "/Users/alice/Projects/api",
      label: "Claude Code",
      paneCount: 1,
    };

    // 1. Drag single-pane header to Pinned Items slot 0 -> pins without park/keep/rename
    env.coord.beginDrag(soloSrc, { x: 500, y: 65 });
    env.coord.updatePointer({ x: 295, y: 20 });
    const pinRes = await env.coord.commitDrop();
    assert.equal(pinRes.outcome, "pin-item");
    assert.deepEqual(env.runCalls, [], "single-pane header pin must not call terminal.park or terminal.keep");
    assert.deepEqual(
      env.sharedMap.get("herdr-works.arbor.pins").map((p) => p.key),
      ["tab-multi", "local:/Users/alice/Projects/api", "local:/Users/alice/Projects/web"],
    );

    // 2. Drag single-pane header back onto central area -> cancels cleanly
    env.coord.beginDrag(soloSrc, { x: 500, y: 65 });
    const centralState = env.coord.updatePointer({ x: 750, y: 350 });
    assert.equal(centralState.targetRegion, "none");
    assert.equal(centralState.action, null);
    const cancelRes = await env.coord.commitDrop();
    assert.equal(cancelRes.outcome, "cancelled");
    assert.deepEqual(env.runCalls, []);
  });

  it("supports empty Focus Dock (0 pins) and pinned-only Focus Dock (0 recents) for Split Pane detach-pin vs detach-recent", () => {
    // 0 pinned, 0 recent -> left landing strip = detach-pin slot 0; right side = detach-recent
    const regEmpty = createDragGeometryRegistry();
    regEmpty.recordDockBounds({ x: 272, y: 0, width: 1008, height: 42 }, 1);
    regEmpty.recordDockLayout({
      dockMode: "single-row",
      pillAreaBounds: { x: 282, y: 0, width: 780, height: 42 },
      pinnedBounds: [],
      dividerX: null,
      dividerBounds: null,
      pinnedCount: 0,
      recentCount: 0,
    });
    const splitSrc = {
      kind: "pane",
      origin: "pane",
      tabId: "tab-multi",
      paneId: "p2",
      terminal: "term-2",
      spaceId: "sp-api",
      workspaceKey: "local:/Users/alice/Projects/api",
      machine: null,
      paneCount: 2,
      label: "Shell",
    };
    const coordEmpty = createDragDriver(
      {
        spaces: () => [],
        panes: () => [],
        layout: makeLayout,
        settings: () => ({ zoom: 1 }),
        shared: () => null,
        setShared: () => {},
        run: () => {},
      },
      { geometryRegistry: regEmpty },
    );
    coordEmpty.beginDrag(splitSrc, { x: 800, y: 65 });
    const leftRes = coordEmpty.updatePointer({ x: 310, y: 20 });
    assert.equal(leftRes.action, "detach-pin");
    assert.equal(leftRes.dropSlot, 0);
    const rightRes = coordEmpty.updatePointer({ x: 600, y: 20 });
    assert.equal(rightRes.action, "detach-recent");
    assert.equal(rightRes.dockZone, "recent");

    // 1 pinned, 0 recent -> near pinned pill = detach-pin; further right = detach-recent
    const regPinnedOnly = createDragGeometryRegistry();
    regPinnedOnly.recordDockBounds({ x: 272, y: 0, width: 1008, height: 42 }, 1);
    regPinnedOnly.recordDockLayout({
      dockMode: "single-row",
      pillAreaBounds: { x: 282, y: 0, width: 780, height: 42 },
      pinnedBounds: [{ left: 282, right: 382, top: 7, bottom: 35, pinIndex: 0 }],
      dividerX: null,
      dividerBounds: null,
      dividerOffset: 7,
      pinnedCount: 1,
      recentCount: 0,
    });
    const coordPO = createDragDriver(
      {
        spaces: () => [],
        panes: () => [],
        layout: makeLayout,
        settings: () => ({ zoom: 1 }),
        shared: () => null,
        setShared: () => {},
        run: () => {},
      },
      { geometryRegistry: regPinnedOnly },
    );
    coordPO.beginDrag(splitSrc, { x: 800, y: 65 });
    const appendPin = coordPO.updatePointer({ x: 388, y: 20 });
    assert.equal(appendPin.action, "detach-pin");
    assert.equal(appendPin.dropSlot, 1);
    const openRecent = coordPO.updatePointer({ x: 520, y: 20 });
    assert.equal(openRecent.action, "detach-recent");
    assert.equal(openRecent.dockZone, "recent");
  });
});

describe("pane-drag — sibling Split Pane header 4-way re-split, center swap & threshold", () => {
  function makeSiblingEnv() {
    const registry = createDragGeometryRegistry();
    registry.recordDockBounds({ x: 272, y: 0, width: 1008, height: 42 }, 1);
    registry.recordPaneHeader("p1", { x: 280, y: 50, width: 496, height: 30 }, { tabId: "tab-multi" });
    registry.recordPaneHeader("p2", { x: 784, y: 50, width: 496, height: 30 }, { tabId: "tab-multi" });

    const sharedMap = new Map();
    const runCalls = [];
    const mergeCalls = [];
    let panesState = [
      {
        pane: "p1",
        tab: "tab-multi",
        terminal: "term-1",
        cwd: "/Users/alice/Projects/api",
        focused: true,
        zoomed: false,
      },
      {
        pane: "p2",
        tab: "tab-multi",
        terminal: "term-2",
        cwd: "/Users/alice/.herdr/worktrees/api-feat",
        focused: false,
        zoomed: false,
      },
    ];
    let seq = 200;
    const coord = createDragDriver(
      {
        spaces: () => [
          {
            id: "sp-api",
            name: "api",
            folder: "/Users/alice/Projects/api",
            machine: null,
            active: true,
            tabs: [{ id: "tab-multi", active: true, panes: 2, zoomed: false }],
          },
        ],
        panes: () => panesState,
        focused: () => {
          const f = panesState.find((p) => p.focused) ?? panesState[0];
          return { space: "sp-api", tab: f.tab, pane: f.pane, terminal: f.terminal };
        },
        layout: makeLayout,
        settings: () => ({ zoom: 1 }),
        viewportSize: () => ({ width: 1280, height: 687 }),
        shared: (k) => sharedMap.get(k),
        setShared: (k, v) => sharedMap.set(k, v),
        sleep: async () => {},
        onMergeComplete: (info) => mergeCalls.push(info),
        run: (cmd, args) => {
          runCalls.push({ cmd, args });
          if (cmd === "terminal.park") {
            panesState = panesState.filter((p) => p.terminal !== args.terminal);
          } else if (cmd === "pane.focus") {
            panesState = panesState.map((p) => ({ ...p, focused: p.pane === args.pane }));
          } else if (cmd === "terminal.keep") {
            const newId = `p-resplit-${++seq}`;
            panesState = [
              ...panesState.map((p) => ({ ...p, focused: false })),
              { pane: newId, tab: "tab-multi", terminal: args.terminal, focused: true, zoomed: false },
            ];
          }
        },
      },
      { geometryRegistry: registry },
    );

    const p2Source = {
      kind: "pane",
      origin: "pane",
      tabId: "tab-multi",
      paneId: "p2",
      terminal: "term-2",
      spaceId: "sp-api",
      workspaceKey: "local:/Users/alice/Projects/api",
      machine: null,
      folder: "/Users/alice/.herdr/worktrees/api-feat",
      label: "Worktree pane",
      paneCount: 2,
    };

    return { coord, p2Source, runCalls, mergeCalls, sharedMap };
  }

  it("re-splits a sibling Split Pane on all 4 directional edges without triggering cross-tab pin reconciliation", async () => {
    // Top edge of p1 (x in [280, 776], y in [50, 650]) -> place:'down' + pane.swap
    const envTop = makeSiblingEnv();
    envTop.coord.beginDrag(envTop.p2Source, { x: 900, y: 65 });
    const topHover = envTop.coord.updatePointer({ x: 500, y: 80 });
    assert.equal(topHover.targetPane, "p1");
    assert.equal(topHover.action, "split-top");
    assert.equal(topHover.label, "Split Top");
    const topRes = await envTop.coord.commitDrop();
    assert.equal(topRes.outcome, "split-top");
    assert.deepEqual(envTop.runCalls, [
      { cmd: "terminal.park", args: { terminal: "term-2" } },
      { cmd: "pane.focus", args: { pane: "p1" } },
      { cmd: "terminal.keep", args: { terminal: "term-2", place: "down" } },
      { cmd: "pane.swap", args: { pane: "p-resplit-201", target: "p1" } },
    ]);
    assert.equal(envTop.mergeCalls.length, 0, "same-tab sibling re-split must not reconcile pins as cross-tab merge");

    // Bottom edge of p1 -> place:'down' without swap
    const envBot = makeSiblingEnv();
    envBot.coord.beginDrag(envBot.p2Source, { x: 900, y: 65 });
    envBot.coord.updatePointer({ x: 500, y: 610 });
    const botRes = await envBot.coord.commitDrop();
    assert.equal(botRes.outcome, "split-bottom");
    assert.deepEqual(envBot.runCalls, [
      { cmd: "terminal.park", args: { terminal: "term-2" } },
      { cmd: "pane.focus", args: { pane: "p1" } },
      { cmd: "terminal.keep", args: { terminal: "term-2", place: "down" } },
    ]);

    // Left edge of p1 -> place:'right' + pane.swap
    const envLeft = makeSiblingEnv();
    envLeft.coord.beginDrag(envLeft.p2Source, { x: 900, y: 65 });
    envLeft.coord.updatePointer({ x: 310, y: 350 });
    const leftRes = await envLeft.coord.commitDrop();
    assert.equal(leftRes.outcome, "split-left");
    assert.deepEqual(envLeft.runCalls, [
      { cmd: "terminal.park", args: { terminal: "term-2" } },
      { cmd: "pane.focus", args: { pane: "p1" } },
      { cmd: "terminal.keep", args: { terminal: "term-2", place: "right" } },
      { cmd: "pane.swap", args: { pane: "p-resplit-201", target: "p1" } },
    ]);

    // Right edge of p1 -> place:'right' without swap
    const envRight = makeSiblingEnv();
    envRight.coord.beginDrag(envRight.p2Source, { x: 900, y: 65 });
    envRight.coord.updatePointer({ x: 740, y: 350 });
    const rightRes = await envRight.coord.commitDrop();
    assert.equal(rightRes.outcome, "split-right");
    assert.deepEqual(envRight.runCalls, [
      { cmd: "terminal.park", args: { terminal: "term-2" } },
      { cmd: "pane.focus", args: { pane: "p1" } },
      { cmd: "terminal.keep", args: { terminal: "term-2", place: "right" } },
    ]);
  });

  it("swaps sibling panes via pane.swap on center 50%x50% release and cancels cleanly on self-drop or Escape", async () => {
    const env = makeSiblingEnv();
    env.coord.beginDrag(env.p2Source, { x: 900, y: 65 });

    // Center 50%x50% of p1 (x in [404, 652], y in [200, 500]) -> swap-pane
    const swapHover = env.coord.updatePointer({ x: 528, y: 350 });
    assert.equal(swapHover.targetPane, "p1");
    assert.equal(swapHover.zone, "center");
    assert.equal(swapHover.action, "swap-pane");
    assert.equal(swapHover.label, "Swap Pane");
    const swapRes = await env.coord.commitDrop();
    assert.equal(swapRes.outcome, "swap-pane");
    assert.deepEqual(env.runCalls, [{ cmd: "pane.swap", args: { pane: "p2", target: "p1" } }]);

    // Dropping p2 back onto itself cancels cleanly
    const envSelf = makeSiblingEnv();
    envSelf.coord.beginDrag(envSelf.p2Source, { x: 900, y: 65 });
    const selfHover = envSelf.coord.updatePointer({ x: 1000, y: 350 });
    assert.equal(selfHover.targetRegion, "none");
    assert.equal(selfHover.action, null);
    assert.equal((await envSelf.coord.commitDrop()).outcome, "cancelled");
    assert.deepEqual(envSelf.runCalls, []);

    // Escape / right-click cancel clears shared drag state with zero commands
    const envEsc = makeSiblingEnv();
    envEsc.coord.beginDrag(envEsc.p2Source, { x: 900, y: 65 });
    envEsc.coord.updatePointer({ x: 528, y: 350 });
    assert.ok(envEsc.sharedMap.get(DRAG_SHARED_KEY)?.active);
    envEsc.coord.cancelDrag("escape");
    assert.equal(envEsc.sharedMap.get(DRAG_SHARED_KEY), null);
    assert.deepEqual(envEsc.runCalls, []);

    // < 5px click-to-focus vs >= 5px drag activation threshold
    assert.equal(isPaneClickFocus({ x: 100, y: 60 }, { x: 103, y: 63 }), true);
    assert.equal(shouldStartPaneDrag({ x: 100, y: 60 }, { x: 103, y: 63 }), false);
    assert.equal(shouldStartPaneDrag({ x: 100, y: 60 }, { x: 105, y: 60 }), true);
    assert.equal(isPaneClickFocus({ x: 100, y: 60 }, { x: 105, y: 60 }), false);
  });
});

describe("Focus Dock controller + Dock Layout — exported geometry & pinItemAtSlot", () => {
  function makeDockEnv(initialPins = []) {
    const sharedMap = new Map();
    const storageMap = new Map();
    sharedMap.set(SHARED_KEYS.PINS, initialPins);
    const dock = createDockController({
      run: () => {},
      shared: (k) => sharedMap.get(k),
      setShared: (k, v) => sharedMap.set(k, v),
      readStorage: (k) => storageMap.get(k),
      writeStorage: (k, v) => storageMap.set(k, v),
    });
    return { dock, sharedMap, storageMap };
  }

  it("exports window-absolute logical dock layout (including pinIndex and pillAreaBounds) using dockBounds fallback before viewport hover", () => {
    const { dock } = makeDockEnv([
      { kind: "workspace", key: "local:/Users/alice/Projects/api" },
      { kind: "session", key: "tab-ghost" },
      { kind: "workspace", key: "local:/Users/alice/Projects/web" },
    ]);
    const layout = createDockLayout();
    layout.measure({ viewportWidth: 780 });
    layout.recordPill("workspace:local:/Users/alice/Projects/api", { width: 90 }, 1);
    layout.recordPill("workspace:local:/Users/alice/Projects/web", { width: 100 }, 1);

    const vm = dock.project({
      home: "/Users/alice",
      layout: makeLayout(),
      window: { platform: "macos", titlebar: "none" },
      spaces: [
        {
          id: "sp-api",
          name: "api",
          folder: "/Users/alice/Projects/api",
          machine: null,
          active: true,
          tabs: [{ id: "tab-recent", active: true, panes: 1, status: "idle" }],
        },
        {
          id: "sp-web",
          name: "web",
          folder: "/Users/alice/Projects/web",
          machine: null,
          active: false,
          tabs: [{ id: "tab-web", active: true, panes: 1, status: "idle" }],
        },
      ],
      panes: [
        { pane: "p1", tab: "tab-recent", terminal: "t1", cwd: "/Users/alice/Projects/api", focused: true },
        { pane: "p2", tab: "tab-web", terminal: "t2", cwd: "/Users/alice/Projects/web", focused: false },
      ],
      agents: [],
    });

    const exported = layout.exportLayout({
      pinnedItems: vm.pinnedItems,
      recentItems: vm.recentItems,
      dockMode: vm.dockMode,
      lightsPadding: vm.lightsPadding,
      dockBounds: { x: 273, y: 0, width: 1007, height: 38 },
    });

    // originX must include dockBounds.x (273) + lightsPadding (10) = 283
    assert.deepEqual(exported.pillAreaBounds, { x: 283, y: 0, width: 780, height: 38 });
    assert.equal(exported.pinnedCount, 2);
    assert.equal(exported.recentCount, 1);
    assert.equal(exported.pinnedBounds[0].left, 283);
    assert.equal(exported.pinnedBounds[0].right, 373);
    assert.equal(exported.pinnedBounds[0].pinIndex, 0);
    assert.equal(exported.pinnedBounds[1].left, 373);
    assert.equal(exported.pinnedBounds[1].right, 473);
    assert.equal(exported.pinnedBounds[1].pinIndex, 2);
  });

  it("pins detached or standalone Sessions at exact raw slots via pinItemAtSlot and moves already-pinned items cleanly", () => {
    const { dock, sharedMap } = makeDockEnv([
      { kind: "workspace", key: "local:/proj/a" },
      { kind: "workspace", key: "local:/proj/b" },
    ]);

    // Insert detached session at slot 1 (between a and b)
    const afterInsert = dock.pins.apply({ type: "pin", item: {
        kind: "session",
        key: "tab-detached-1",
        tabId: "tab-detached-1",
        spaceId: "sp-1",
        paneId: "p-detached-1",
        workspaceKey: "local:/proj/a",
        address: "term-2",
        title: "Detached agent",
      }, slot: 1 }).pins;
    assert.deepEqual(
      afterInsert.map((p) => p.key),
      ["local:/proj/a", "tab-detached-1", "local:/proj/b"],
    );
    assert.deepEqual(
      sharedMap.get(SHARED_KEYS.PINS).map((p) => p.key),
      ["local:/proj/a", "tab-detached-1", "local:/proj/b"],
    );

    // Dragging an already-pinned single-pane Session header to slot 3 moves it after b
    const afterMove = dock.pins.apply({ type: "pin", item: {
        kind: "session",
        key: "tab-detached-1",
        tabId: "tab-detached-1",
      }, slot: 3 }).pins;
    assert.deepEqual(
      afterMove.map((p) => p.key),
      ["local:/proj/a", "local:/proj/b", "tab-detached-1"],
    );
  });

  it("bridges external arbor-pane detach-pin directly into Focus Dock Pin Store", async () => {
    const sharedMap = new Map();
    const storageMap = new Map();
    sharedMap.set(SHARED_KEYS.PINS, [
      { kind: "workspace", key: "local:/Users/alice/Projects/api" },
      { kind: "workspace", key: "local:/Users/alice/Projects/web" },
    ]);
    const dock = createDockController({
      run: () => {},
      shared: (k) => sharedMap.get(k),
      setShared: (k, v) => sharedMap.set(k, v),
      readStorage: (k) => storageMap.get(k),
      writeStorage: (k, v) => storageMap.set(k, v),
    });

    const registry = createDragGeometryRegistry();
    registry.recordDockBounds({ x: 272, y: 0, width: 1008, height: 42 }, 1);
    registry.recordDockLayout({
      dockMode: "single-row",
      pillAreaBounds: { x: 282, y: 0, width: 780, height: 42 },
      pinnedBounds: [
        { left: 282, right: 382, top: 7, bottom: 35, pinIndex: 0 },
        { left: 388, right: 488, top: 7, bottom: 35, pinIndex: 1 },
      ],
      dividerX: 496,
      dividerBounds: { left: 495, right: 497, top: 14, bottom: 28 },
      pinnedCount: 2,
      recentCount: 1,
    });

    let panesState = [
      { pane: "p1", tab: "tab-multi", terminal: "term-1", cwd: "/Users/alice/Projects/api", focused: true },
      { pane: "p2", tab: "tab-multi", terminal: "term-2", cwd: "/Users/alice/Projects/api", focused: false },
    ];
    let spacesState = [
      {
        id: "sp-api",
        name: "api",
        folder: "/Users/alice/Projects/api",
        machine: null,
        active: true,
        tabs: [{ id: "tab-multi", active: true, panes: 2, zoomed: false }],
      },
    ];
    const runCalls = [];
    const paneCoord = createDragDriver(
      {
        spaces: () => spacesState,
        panes: () => panesState,
        layout: makeLayout,
        settings: () => ({ zoom: 1 }),
        shared: (k) => sharedMap.get(k),
        setShared: (k, v) => sharedMap.set(k, v),
        sleep: async () => {},
        run: (cmd, args) => {
          runCalls.push({ cmd, args });
          if (cmd === "terminal.park") {
            panesState = panesState.filter((p) => p.terminal !== args.terminal);
          } else if (cmd === "terminal.keep" && args.place === "tab") {
            spacesState[0].tabs.push({ id: "tab-new-99", name: args.terminal, named: true, active: true, panes: 1 });
            panesState.push({ pane: "p-new-99", tab: "tab-new-99", terminal: args.terminal, cwd: "/Users/alice/Projects/api", focused: true });
          }
        },
      },
      { geometryRegistry: registry, pins: dock.pins },
    );

    paneCoord.beginDrag(
      {
        kind: "pane",
        origin: "pane",
        tabId: "tab-multi",
        paneId: "p2",
        terminal: "term-2",
        spaceId: "sp-api",
        workspaceKey: "local:/Users/alice/Projects/api",
        machine: null,
        label: "Terminal",
        paneCount: 2,
      },
      { x: 900, y: 65 },
    );
    paneCoord.updatePointer({ x: 385, y: 20 });
    const res = await paneCoord.commitDrop();

    assert.equal(res.outcome, "detach-pin");
    assert.deepEqual(runCalls, [
      { cmd: "terminal.park", args: { terminal: "term-2" } },
      { cmd: "terminal.keep", args: { terminal: "term-2", place: "tab" } },
      { cmd: "tab.rename", args: { id: "tab-new-99", name: "" } },
      { cmd: "tab.select", args: { id: "tab-multi" } },
      { cmd: "pane.focus", args: { pane: "p1" } },
    ]);
    assert.deepEqual(
      sharedMap.get(SHARED_KEYS.PINS).map((p) => p.key),
      ["local:/Users/alice/Projects/api", "tab-new-99", "local:/Users/alice/Projects/web"],
    );
    assert.equal(storageMap.has("arbor.pins"), false, "the dock never writes the legacy localStorage copy (ADR 0011)");
  });
});

describe("pane-drag — cross-mod shared geometry sync, permanent dragCommit handoff & detach focus preservation", () => {
  it("syncs dockGeometry and paneGeometry across isolated mod realms via shared() with strict diff guards", () => {
    const sharedMap = new Map();
    const writes = { dock: 0, pane: 0 };
    const sharedHost = {
      shared: (k) => sharedMap.get(k),
      setShared: (k, v) => {
        if (k === DOCK_GEOMETRY_KEY) writes.dock += 1;
        if (k === PANE_GEOMETRY_KEY) writes.pane += 1;
        sharedMap.set(k, v);
      },
    };

    // 1. arbor-dock realm publishes dockBounds & dockLayout (rounded, diff-guarded)
    const dockBounds = { x: 272.4, y: 0, width: 1007.6, height: 42 };
    const dockLayout = {
      dockMode: "single-row",
      pillAreaBounds: { x: 282.2, y: 0, width: 780.4, height: 42 },
      pinnedBounds: [{ left: 282.2, right: 382.4, top: 7, bottom: 35, pinIndex: 0 }],
      dividerX: 390.1,
      dividerBounds: { left: 389, right: 391, top: 14, bottom: 28 },
      pinnedCount: 1,
      recentCount: 1,
    };
    const r1 = publishDockGeometryShared(sharedHost, dockBounds, dockLayout, null);
    const r2 = publishDockGeometryShared(sharedHost, dockBounds, dockLayout, r1.json);
    assert.equal(r1.changed, true);
    assert.equal(r2.changed, false);
    assert.equal(writes.dock, 1, "stationary dock geometry must not repeat setShared");

    // 2. arbor-pane realm publishes integer-rounded pane headers (diff-guarded, prunes on close)
    const paneReg = createDragGeometryRegistry();
    paneReg.recordPaneHeader("p1", { x: 280.2, y: 50.4, width: 495.8, height: 30.1 }, { tabId: "tab-1" });
    paneReg.recordPaneHeader("p2", { x: 784.1, y: 50.2, width: 496.2, height: 30.0 }, { tabId: "tab-1" });
    assert.equal(
      publishPaneGeometryShared(sharedHost, paneReg, { activeTabId: "tab-1", livePaneIds: ["p1", "p2"] }),
      true,
    );
    assert.equal(
      publishPaneGeometryShared(sharedHost, paneReg, { activeTabId: "tab-1", livePaneIds: ["p1", "p2"] }),
      false,
      "moving mouse within stationary header must do zero setShared writes",
    );
    assert.equal(writes.pane, 1);

    // 3. Isolated third mod realm (empty local geometryRegistry!) resolves BOTH dock & pane targets from shared()
    const isolatedReg = createDragGeometryRegistry();
    const coord = createDragDriver(
      {
        spaces: () => [
          {
            id: "sp-api",
            name: "api",
            folder: "/Users/alice/Projects/api",
            machine: null,
            active: true,
            tabs: [{ id: "tab-1", active: true, panes: 2, zoomed: false }],
          },
        ],
        panes: () => [
          { pane: "p1", tab: "tab-1", terminal: "term-1", cwd: "/Users/alice/Projects/api", focused: true },
          { pane: "p2", tab: "tab-1", terminal: "term-2", cwd: "/Users/alice/Projects/api", focused: false },
        ],
        focused: () => ({ space: "sp-api", tab: "tab-1", pane: "p1", terminal: "term-1" }),
        layout: makeLayout,
        settings: () => ({ zoom: 1 }),
        viewportSize: () => ({ width: 1280, height: 800 }),
        shared: (k) => sharedMap.get(k),
        setShared: (k, v) => sharedMap.set(k, v),
        run: () => {},
      },
      { geometryRegistry: isolatedReg },
    );

    const srcP2 = {
      kind: "pane",
      origin: "pane",
      tabId: "tab-1",
      paneId: "p2",
      terminal: "term-2",
      spaceId: "sp-api",
      workspaceKey: "local:/Users/alice/Projects/api",
      machine: null,
      paneCount: 2,
      label: "Shell",
    };
    coord.beginDrag(srcP2, { x: 900, y: 65 });
    const dockTarget = coord.updatePointer({ x: 300, y: 20 });
    assert.equal(dockTarget.targetRegion, "dock");
    assert.equal(dockTarget.action, "detach-pin");

    const paneTarget = coord.updatePointer({ x: 520, y: 350 });
    assert.equal(paneTarget.targetRegion, "main");
    assert.equal(paneTarget.targetPane, "p1");
    assert.equal(paneTarget.zone, "center");
    assert.equal(paneTarget.action, "swap-pane");

    // Closing p2 prunes it from shared paneGeometry
    paneReg.removePaneHeader("p2");
    assert.equal(
      publishPaneGeometryShared(sharedHost, paneReg, {
        activeTabId: "tab-1",
        livePaneIds: ["p1"],
        removePaneId: "p2",
      }),
      true,
    );
    assert.deepEqual(Object.keys(sharedMap.get(PANE_GEOMETRY_KEY).headers), ["p1"]);
  });

  it("hands off drop commit via herdr-works.arbor.dragCommit to arbor-dock and preserves focus accurately for both focused and unfocused detached panes", async () => {
    const sharedMap = new Map();
    sharedMap.set(SHARED_KEYS.PINS, [{ kind: "workspace", key: "local:/Users/alice/Projects/api" }]);
    const storageMap = new Map();
    const runCalls = [];

    let spacesState = [
      {
        id: "sp-api",
        name: "api",
        folder: "/Users/alice/Projects/api",
        machine: null,
        active: true,
        tabs: [{ id: "tab-multi", name: "1", named: false, active: true, panes: 2, zoomed: false }],
      },
    ];
    let panesState = [
      { pane: "pA", tab: "tab-multi", terminal: "term-A", cwd: "/Users/alice/Projects/api", focused: true },
      { pane: "pB", tab: "tab-multi", terminal: "term-B", cwd: "/Users/alice/Projects/api", focused: false },
    ];
    let tabSeq = 10;

    const dockCtrl = createDockController({
      run: (cmd, args) => runCalls.push({ cmd, args }),
      shared: (k) => sharedMap.get(k),
      setShared: (k, v) => sharedMap.set(k, v),
      readStorage: (k) => storageMap.get(k),
      writeStorage: (k, v) => storageMap.set(k, v),
    });

    const dockHost = {
      spaces: () => spacesState,
      panes: () => panesState,
      focused: () => {
        const fp = panesState.find((p) => p.focused) ?? panesState[0] ?? null;
        return fp ? { space: "sp-api", tab: fp.tab, pane: fp.pane, terminal: fp.terminal } : null;
      },
      layout: makeLayout,
      settings: () => ({ zoom: 1 }),
      viewportSize: () => ({ width: 1280, height: 800 }),
      shared: (k) => sharedMap.get(k),
      setShared: (k, v) => sharedMap.set(k, v),
      sleep: async () => {},
      onPinAtSlot: (item, rawSlot) => dockCtrl.pins.apply({ type: "pin", item: item, slot: rawSlot }).pins,
      run: (cmd, args) => {
        runCalls.push({ cmd, args });
        if (cmd === "terminal.park") {
          panesState = panesState.filter((p) => p.terminal !== args.terminal);
        } else if (cmd === "terminal.keep" && args.place === "tab") {
          const newTabId = `tab-detached-${++tabSeq}`;
          const newPaneId = `p-detached-${tabSeq}`;
          spacesState[0].tabs = spacesState[0].tabs
            .map((t) => ({ ...t, active: false }))
            .concat({ id: newTabId, name: args.terminal, named: true, active: true, panes: 1, zoomed: false });
          panesState = panesState
            .map((p) => ({ ...p, focused: false }))
            .concat({
              pane: newPaneId,
              tab: newTabId,
              terminal: args.terminal,
              cwd: "/Users/alice/Projects/api",
              focused: true,
            });
        } else if (cmd === "tab.select") {
          spacesState[0].tabs = spacesState[0].tabs.map((t) => ({ ...t, active: t.id === args.id }));
        } else if (cmd === "pane.focus") {
          panesState = panesState.map((p) => ({ ...p, focused: p.pane === args.pane }));
        }
      },
    };

    // Publish dock geometry from arbor-dock realm
    publishDockGeometryShared(
      dockHost,
      { x: 272, y: 0, width: 1008, height: 42 },
      {
        dockMode: "single-row",
        pillAreaBounds: { x: 282, y: 0, width: 780, height: 42 },
        pinnedBounds: [{ left: 282, right: 382, top: 7, bottom: 35, pinIndex: 0 }],
        dividerX: 390,
        dividerBounds: { left: 389, right: 391, top: 14, bottom: 28 },
        pinnedCount: 1,
        recentCount: 1,
      },
    );

    // The arbor-pane runtime hands the drop off; the arbor-dock runtime (Drop Executor) runs it.
    const paneCoord = createDragDriver(dockHost, { geometryRegistry: createDragGeometryRegistry() });

    // Case 1: pA is focused, user drags UNFOCUSED pB to Focus Dock Recent zone -> both tabs open, focus restored to pA!
    const srcB = {
      kind: "pane",
      origin: "pane",
      tabId: "tab-multi",
      paneId: "pB",
      terminal: "term-B",
      spaceId: "sp-api",
      workspaceKey: "local:/Users/alice/Projects/api",
      machine: null,
      paneCount: 2,
      label: "Shell B",
    };
    paneCoord.beginDrag(srcB, { x: 900, y: 65 });
    paneCoord.updatePointer({ x: 560, y: 20 });
    const res1 = await paneCoord.commitDrop();
    const commit1 = paneCoord.lastHandoff;
    assert.ok(commit1?.commitId);
    assert.equal(commit1.resolved.action, "detach-recent");
    assert.deepEqual(commit1.preFocus, { paneId: "pA", tabId: "tab-multi", spaceId: "sp-api" });
    assert.equal(sharedMap.get(DRAG_SHARED_KEY), null, "the handoff clears herdr-works.arbor.drag");
    assert.equal(sharedMap.get(DRAG_COMMIT_KEY), null, "the Drop Executor clears the consumed commit");
    assert.equal(res1.outcome, "detach-recent");
    assert.equal(res1.wasDraggedPaneFocused, false);
    assert.equal(spacesState[0].tabs.length, 2, "both original and detached tabs must remain open");
    assert.equal(dockHost.focused().pane, "pA", "unfocused pane detach must restore focus to pA");
    assert.equal(spacesState[0].tabs.find((t) => t.active).id, "tab-multi");

    // Case 2: Re-split pC into tab-multi and focus pC, then drag FOCUSED pC to Focus Dock Pinned -> focuses new detached tab!
    runCalls.length = 0;
    panesState = panesState
      .map((p) => ({ ...p, focused: false }))
      .concat({ pane: "pC", tab: "tab-multi", terminal: "term-C", cwd: "/Users/alice/Projects/api", focused: true });
    const srcC = {
      kind: "pane",
      origin: "pane",
      tabId: "tab-multi",
      paneId: "pC",
      terminal: "term-C",
      spaceId: "sp-api",
      workspaceKey: "local:/Users/alice/Projects/api",
      machine: null,
      paneCount: 2,
      label: "Shell C",
    };
    paneCoord.beginDrag(srcC, { x: 900, y: 65 });
    paneCoord.updatePointer({ x: 300, y: 20 });
    const res2 = await paneCoord.commitDrop();
    assert.deepEqual(paneCoord.lastHandoff.preFocus, { paneId: "pC", tabId: "tab-multi", spaceId: "sp-api" });
    assert.equal(res2.outcome, "detach-pin");
    assert.equal(res2.wasDraggedPaneFocused, true);
    assert.equal(dockHost.focused().pane, res2.newPaneId, "focused pane detach must focus new standalone pane");
    assert.equal(spacesState[0].tabs.find((t) => t.active).id, res2.newTabId);
    assert.equal(sharedMap.get(SHARED_KEYS.PINS)[0].key, res2.newTabId);
  });
  it("resolves cross-mod pane-header drag over shared herdr-works.arbor.sidebarGeometry to detach-sidebar and hands off commit via herdr-works.arbor.dragCommit", async () => {
    const sharedMap = new Map();
    const runCalls = [];
    const sidebarHost = {
      shared: (k) => sharedMap.get(k),
      setShared: (k, v) => sharedMap.set(k, v),
    };
    const { SIDEBAR_GEOMETRY_KEY, publishSidebarGeometryShared } = dragInternals;

    publishSidebarGeometryShared(sidebarHost, { x: 0, y: 40, width: 272, height: 700 });
    assert.deepEqual(sharedMap.get(SIDEBAR_GEOMETRY_KEY), {
      sidebarBounds: { x: 0, y: 40, width: 272, height: 700 },
    });

    let spacesState = [
      {
        id: "sp-api",
        name: "api",
        folder: "/Users/alice/Projects/api",
        machine: null,
        active: true,
        tabs: [{ id: "tab-multi", name: "1", named: false, active: true, panes: 2, zoomed: false }],
      },
    ];
    let panesState = [
      { pane: "pA", tab: "tab-multi", terminal: "tA", cwd: "/Users/alice/Projects/api", title: "Claude A", focused: true, zoomed: false },
      { pane: "pB", tab: "tab-multi", terminal: "tB", cwd: "/Users/alice/Projects/api", title: "Shell B", focused: false, zoomed: false },
    ];
    let focusedPaneId = "pA";
    let focusedTabId = "tab-multi";

    const paneHost = {
      spaces: () => spacesState,
      panes: () => panesState,
      focused: () => ({ space: "sp-api", tab: focusedTabId, pane: focusedPaneId }),
      layout: () => makeLayout(),
      settings: () => ({ zoom: 1 }),
      viewportSize: () => ({ width: 1280, height: 800 }),
      shared: (k) => sharedMap.get(k),
      setShared: (k, v) => sharedMap.set(k, v),
      run: () => {},
    };
    const dockHost = {
      ...paneHost,
      sleep: async () => {},
      run: (cmd, args) => {
        runCalls.push({ cmd, args });
        if (cmd === "terminal.park") {
          panesState = panesState.filter((p) => p.terminal !== args.terminal);
        } else if (cmd === "terminal.keep" && args.place === "tab") {
          spacesState[0].tabs.push({ id: "tab-detached", name: args.terminal, named: true, active: true, panes: 1, zoomed: false });
          focusedTabId = "tab-detached";
          focusedPaneId = "p-detached";
          panesState = panesState.map((p) => ({ ...p, focused: false })).concat({
            pane: "p-detached",
            tab: "tab-detached",
            terminal: args.terminal,
            cwd: "/Users/alice/Projects/api",
            title: "Shell B",
            focused: true,
            zoomed: false,
          });
        } else if (cmd === "tab.select") {
          focusedTabId = args.id;
          spacesState[0].tabs = spacesState[0].tabs.map((t) => ({ ...t, active: t.id === args.id }));
        } else if (cmd === "pane.focus") {
          focusedPaneId = args.pane;
          panesState = panesState.map((p) => ({ ...p, focused: p.pane === args.pane }));
        }
      },
    };

    // Separate realms: each mod's runtime has its own geometry registry and herdr port.
    const paneRuntime = createDragRuntime({ region: "pane", herdr: livePort(paneHost), root: ambientRoot(paneHost) });
    const dockRuntime = createDragRuntime({ region: "dock", herdr: livePort(dockHost), root: ambientRoot(dockHost) });

    paneRuntime.press(
      { position: { x: 900, y: 65 } },
      {
        source: {
        kind: "pane",
        origin: "pane",
        tabId: "tab-multi",
        paneId: "pB",
        terminal: "tB",
        spaceId: "sp-api",
        workspaceKey: "local:/Users/alice/Projects/api",
        machine: null,
        paneCount: 2,
        label: "Shell B",
        },
      },
    );
    const hover = paneRuntime.move({ position: { x: 140, y: 240 }, pressed_button: "left" }).resolved;
    assert.equal(hover.targetRegion, "sidebar");
    assert.equal(hover.action, "detach-sidebar");
    assert.equal(hover.label, "Detach to Session");

    // The pane never executes a cross-region drop: it hands one payload to the dock.
    const released = paneRuntime.release({ position: { x: 140, y: 240 } });
    assert.equal(released.outcome, "handed-off");
    assert.equal(runCalls.length, 0);
    const commit = sharedMap.get(DRAG_COMMIT_KEY);
    assert.equal(commit?.commitId, released.commitId);
    assert.equal(commit.resolved.action, "detach-sidebar");
    assert.deepEqual(commit.preFocus, { paneId: "pA", tabId: "tab-multi", spaceId: "sp-api" });

    const cx = createFakeCx();
    assert.equal(dockRuntime.consumeHandoff(cx), true);
    const [res] = await Promise.all(cx.spawned);
    assert.equal(sharedMap.get(DRAG_COMMIT_KEY), null, "the Drop Executor clears the consumed commit");
    assert.equal(res.outcome, "detach-sidebar");
    assert.equal(res.wasDraggedPaneFocused, false);
    assert.equal(dockHost.focused().pane, "pA", "unfocused pane detach via sidebar drop must restore pA focus");
    assert.deepEqual(
      runCalls.map((c) => c.cmd),
      ["terminal.park", "terminal.keep", "tab.rename", "tab.select", "pane.focus"],
    );
  });
});

describe("pane-drag — arbor-pane & arbor-dock view wiring", () => {
  // Gesture wiring (threshold, cancel, handoff, commit consumer) is covered by behaviour tests in
  // arbor-drag-runtime.test.js; these checks keep the visual rules of the drop guides.
  it("keeps a centered 6-dot grip that does not stop propagation and borderless, capsule-free 5-zone guides", () => {
    const paneMain = readFileSync(
      new URL("../mods/arbor-pane/main.js", import.meta.url),
      "utf8",
    );
    assert.match(paneMain, /arbor-pane-grip-/);

    // 5-zone translucent guide must have zero borders and zero popover capsules
    const overlayStart = paneMain.indexOf("renderDropPreviewOverlay(");
    const overlayEnd = paneMain.indexOf("render(cx)");
    assert.ok(overlayStart >= 0 && overlayEnd > overlayStart);
    const overlayFn = paneMain.slice(overlayStart, overlayEnd);
    assert.equal(overlayFn.includes(".border("), false, "5-zone guide must have zero borders");
    assert.equal(overlayFn.includes("t.popover"), false, "5-zone guide must have zero capsules");
    assert.equal(paneMain.includes("resolvePaneDropIndicator"), false, "old header dropHint capsule must be removed");

    // 6-dot grip must NOT call stop_propagation so dragging on it triggers unified header drag
    const gripStart = paneMain.indexOf("renderPaneGrip(");
    assert.ok(gripStart >= 0 && overlayStart > gripStart);
    const gripFn = paneMain.slice(gripStart, overlayStart);
    assert.equal(gripFn.includes("stop_propagation"), false, "6-dot grip must not stop propagation");

    const dockMain = readFileSync(
      new URL("../mods/arbor-dock/main.js", import.meta.url),
      "utf8",
    );
    const dockPreview = readFileSync(
      new URL("../mods/arbor-dock/drop-preview.js", import.meta.url),
      "utf8",
    );
    assert.match(dockMain, /renderRecentDetachChip/);

    // Fallback 5-zone guide in drop-preview.js must also have zero borders and zero popover capsules
    const fbStart = dockPreview.indexOf("export function renderFallbackDropOverlay(");
    const fbEnd = dockPreview.indexOf("function windowButton(");
    assert.ok(fbStart >= 0 && fbEnd > fbStart);
    const fbFn = dockPreview.slice(fbStart, fbEnd);
    assert.equal(fbFn.includes(".border("), false, "fallback 5-zone guide must have zero borders");
    assert.equal(fbFn.includes("t.popover"), false, "fallback 5-zone guide must have zero capsules");
  });

  it("retires terminal.peek: executes peek-window via frameless Peek Window overlay and promote-child via terminal.keep({ place: 'tab' })", async () => {
    const sharedMap = new Map();
    const runCalls = [];
    const overlayCalls = [];
    const coord = createDragDriver({
      spaces: () => [],
      panes: () => [],
      focused: () => null,
      layout: () => makeLayout(),
      settings: () => ({ zoom: 1 }),
      viewportSize: () => ({ width: 1280, height: 800 }),
      shared: (k) => sharedMap.get(k),
      setShared: (k, v) => sharedMap.set(k, v),
      openOverlay: (spec) => {
        overlayCalls.push(spec);
        return `ov-${overlayCalls.length}`;
      },
      run: (cmd, args) => runCalls.push({ cmd, args }),
    });

    const childSource = {
      kind: "child-terminal",
      origin: "sidebar",
      terminal: "t-child-9",
      paneId: null,
      spaceId: "sp-1",
      tabId: "tab-1",
      workspaceKey: "local:/Users/alice/Projects/api",
      folder: "/Users/alice/Projects/api",
      machine: null,
      label: "Worker 9",
    };

    const peekRes = await coord.executeResolvedDrop(childSource, {
      action: "peek-window",
      disabled: false,
    });
    assert.equal(peekRes.outcome, "peek-window");
    assert.equal(peekRes.terminal, "t-child-9");
    assert.equal(runCalls.length, 0);
    assert.equal(overlayCalls.length, 1);
    assert.equal(overlayCalls[0].kind, "window");
    assert.equal(overlayCalls[0].key, "arbor-pip:t-child-9");
    assert.equal(overlayCalls[0].frame, "none");
    assert.equal(overlayCalls[0].layout.children[1].content.props.terminal, "t-child-9");
    assert.equal(overlayCalls[0].layout.children[1].content.props.role, "peek-body");
    assert.equal(overlayCalls[0].layout.children[0].content.props.isChildTerminal, true);
    assert.equal(overlayCalls[0].layout.children[0].content.props.promoteEligible, true);

    const promoteRes = await coord.executeResolvedDrop(childSource, {
      action: "promote-child",
      disabled: false,
    });
    assert.equal(promoteRes.outcome, "promote-child");
    assert.equal(promoteRes.terminal, "t-child-9");
    assert.deepEqual(runCalls, [
      { cmd: "terminal.keep", args: { terminal: "t-child-9", place: "tab" } },
    ]);
  });

});
