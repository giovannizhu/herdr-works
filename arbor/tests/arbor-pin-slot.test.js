// Pin Slot hit-test: the Drag Runtime alone decides where a pointer lands among the Focus
// Dock's Pinned Items, for drags from the sidebar, a pane header and the dock itself. Geometry is
// the dock layout's real `exportLayout`, published the way the dock view publishes it; gestures
// run through the drag driver (real press / move / release on the public runtime interface).
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createDragRuntime } from "../mods/arbor-pane/core/pane-drag.js";
import { resolveDockLocalDrop } from "../mods/arbor-dock/core/dock-controller.js";
import { createDockLayout } from "../mods/arbor-dock/core/dock-layout.js";
import { createDragDriver } from "./support/drag-driver.js";
import { API, WS_API, makeWorld } from "./support/drag-world.js";

const DOCK_BOUNDS = { x: 272, y: 0, width: 1008, height: 42 };
const PINNED = ["p0", "p1", "p2"].map((id, pinIndex) => ({ id: `session:${id}`, pinIndex }));
const RECENT = [{ id: "session:r0" }, { id: "session:r1" }];

/** Single-Row dock: three 100px pins at x 340..640; the divider centre renders at x 647. */
function singleRowLayout({ dividerAt = null } = {}) {
  const layout = createDockLayout();
  for (const pill of PINNED) layout.recordPill(pill.id, { width: 100 }, 1);
  layout.measure({ viewportWidth: 600, origin: { left: 340, top: 0 } });
  const exportArgs = {
    pinnedItems: PINNED,
    recentItems: RECENT,
    dockMode: "single-row",
    lightsPadding: 10,
    dockBounds: DOCK_BOUNDS,
  };
  if (dividerAt === null) return layout.exportLayout(exportArgs);
  // The divider is recorded after a render has laid the pills out, as in the dock view.
  layout.exportLayout(exportArgs);
  layout.recordDivider({ x: dividerAt - 1, y: 12, width: 2, height: 18 }, 1);
  return layout.exportLayout(exportArgs);
}

/** Multi-Row dock (70px, two rows): four long pins wrap onto the second row. */
const MULTI_BOUNDS = { x: 272, y: 0, width: 640, height: 70 };
function multiRowLayout() {
  const layout = createDockLayout();
  layout.setDockMode("multi-row");
  layout.measure({ dockWidth: 640, rightControlsWidth: 120 });
  const pinnedItems = Array.from({ length: 4 }, (_, i) => ({
    id: `session:m${i}`,
    pinIndex: i,
    label: `Long pinned session item ${i}`,
  }));
  return layout.exportLayout({
    pinnedItems,
    recentItems: [{ id: "session:r0", label: "Recent tab" }],
    dockMode: "multi-row",
    lightsPadding: 10,
    leadingOffset: 56,
    dockBounds: MULTI_BOUNDS,
  });
}

const withoutDivider = (layout) => ({ ...layout, dividerX: null, dividerBounds: null });

const SOURCES = {
  sidebar: {
    kind: "session",
    origin: "sidebar",
    tabId: "tab-solo",
    paneId: "pS",
    terminal: "tS",
    spaceId: "sp-api",
    workspaceKey: WS_API,
    folder: API,
    label: "Solo",
    paneCount: 1,
  },
  pane: {
    kind: "pane",
    origin: "pane",
    tabId: "tab-main",
    paneId: "pB",
    terminal: "tB",
    spaceId: "sp-api",
    workspaceKey: WS_API,
    label: "Shell",
    paneCount: 2,
  },
  dock: {
    kind: "session",
    origin: "dock",
    tabId: "tab-solo",
    paneId: "pS",
    terminal: "tS",
    spaceId: "sp-api",
    workspaceKey: WS_API,
    label: "Solo",
    paneCount: 1,
    sourceZone: "recent",
  },
};
const START = { sidebar: { x: 120, y: 300 }, pane: { x: 900, y: 65 }, dock: { x: 1000, y: 20 } };

function mountWorld(dockLayout, dockBounds = DOCK_BOUNDS) {
  const world = makeWorld();
  const root = world.realm();
  const driver = createDragDriver(world.herdr, { root });
  const pane = (paneId, x) =>
    createDragRuntime({ region: "pane", herdr: world.herdr, root }).geometry({
      paneId,
      tabId: "tab-main",
      bounds: { x, y: 50, width: 496, height: 30 },
    });
  pane("pA", 280);
  pane("pB", 784);
  createDragRuntime({ region: "sidebar", herdr: world.herdr, root }).geometry({
    bounds: { x: 0, y: 40, width: 272, height: 760 },
  });
  driver.publishDock({ bounds: dockBounds, layout: dockLayout });
  return { world, driver };
}

/** "pinned:<slot>" when the pointer lands on a Pin Slot, else "recent". */
function sideAndSlot(resolved) {
  return resolved?.targetRegion === "dock" && resolved.dockZone === "pinned"
    ? `pinned:${resolved.dropSlot}`
    : "recent";
}

function hitFrom(origin, dockLayout, pointer, dockBounds) {
  const { driver } = mountWorld(dockLayout, dockBounds);
  assert.ok(driver.beginDrag(SOURCES[origin], START[origin], { meta: { sourceZone: "recent" } }) !== undefined);
  return sideAndSlot(driver.updatePointer(pointer));
}

describe("Pin Slot hit-test — one boundary for every drag source", () => {
  const cases = [
    // Single-Row, the dock's own divider estimate (centre at 647).
    { name: "single-row, last pin's right half", layout: singleRowLayout, x: 600, y: 20, want: "pinned:3" },
    { name: "single-row, just left of the divider", layout: singleRowLayout, x: 645, y: 20, want: "pinned:3" },
    { name: "single-row, old 7-24px gap (+10)", layout: singleRowLayout, x: 650, y: 20, want: "recent" },
    { name: "single-row, old 7-24px gap (+20)", layout: singleRowLayout, x: 660, y: 20, want: "recent" },
    { name: "single-row, Recent pills", layout: singleRowLayout, x: 760, y: 20, want: "recent" },
    // No divider published: the boundary comes from the published divider metrics (647 again).
    { name: "no divider, just left of the metrics boundary", layout: () => withoutDivider(singleRowLayout()), x: 645, y: 20, want: "pinned:3" },
    { name: "no divider, old 7-24px gap (+10)", layout: () => withoutDivider(singleRowLayout()), x: 650, y: 20, want: "recent" },
    { name: "no divider, old 7-24px gap (+20)", layout: () => withoutDivider(singleRowLayout()), x: 660, y: 20, want: "recent" },
    // A divider the dock recorded on screen wins (centre at 656).
    { name: "recorded divider, left of it", layout: () => singleRowLayout({ dividerAt: 656 }), x: 650, y: 20, want: "pinned:3" },
    { name: "recorded divider, right of it", layout: () => singleRowLayout({ dividerAt: 656 }), x: 660, y: 20, want: "recent" },
  ];
  for (const c of cases) {
    it(`${c.name}: sidebar, pane and dock agree`, () => {
      const got = Object.keys(SOURCES).map((origin) => [origin, hitFrom(origin, c.layout(), { x: c.x, y: c.y })]);
      assert.deepEqual(got, Object.keys(SOURCES).map((origin) => [origin, c.want]));
    });
  }

  it("Multi-Row: earlier rows are pinned side; on the divider row the divider decides, with or without it", () => {
    const layout = multiRowLayout();
    const last = layout.pinnedBounds.at(-1);
    const first = layout.pinnedBounds[0];
    assert.ok(last.top > first.top, "the fixture wraps pins onto a second row");
    const lastRow = (last.top + last.bottom) / 2;
    const firstRow = (first.top + first.bottom) / 2;
    const points = [
      [{ x: first.right - 2, y: firstRow }, "pinned:1"],
      [{ x: last.right - 3, y: lastRow }, "pinned:4"],
      [{ x: last.right + 3, y: lastRow }, "pinned:4"],
      [{ x: last.right + 10, y: lastRow }, "recent"],
      [{ x: last.right + 20, y: lastRow }, "recent"],
    ];
    for (const variant of [layout, withoutDivider(layout)]) {
      for (const [pointer, want] of points) {
        for (const origin of Object.keys(SOURCES)) {
          assert.equal(hitFrom(origin, variant, pointer, MULTI_BOUNDS), want, `${origin} at ${JSON.stringify(pointer)}`);
        }
      }
    }
  });
});

describe("Pin Slot hit-test — dock-internal drags through the drag driver", () => {
  const pinnedWorkspace = { kind: "workspace", origin: "dock", workspaceKey: WS_API, label: "api", sourceZone: "pinned" };
  const recentPill = { ...SOURCES.dock, item: { id: "session:r0", tabId: "tab-solo" } };
  const localDrops = [];
  const localDrop = (tabTarget = null, position = null) => (state) => {
    const op = resolveDockLocalDrop(state, tabTarget, position);
    if (op) localDrops.push(op);
    return Boolean(op);
  };

  it("reorders a Pinned Item to the slot the runtime resolved", async () => {
    localDrops.length = 0;
    const { driver, world } = mountWorld(singleRowLayout());
    driver.beginDrag(pinnedWorkspace, { x: 390, y: 20 }, { meta: { sourceZone: "pinned", pinIndex: 0, item: { id: "workspace:api" } } });
    const resolved = driver.updatePointer({ x: 600, y: 20 });
    assert.deepEqual([resolved.targetRegion, resolved.dockZone, resolved.dropSlot, resolved.rawDropSlot], ["dock", "pinned", 3, 3]);
    assert.equal(driver.getState().source, null, "a Workspace pill has no cross-region source");
    const res = await driver.commitDrop({ localDrop: localDrop() });
    assert.equal(res.outcome, "local");
    assert.deepEqual(localDrops, [{ type: "moveToSlot", from: 0, slot: 3 }]);
    assert.deepEqual(world.runCalls, []);
  });

  it("pins a Recent pill at the exact Pin Slot under the pointer", async () => {
    localDrops.length = 0;
    const { driver } = mountWorld(singleRowLayout());
    driver.beginDrag(SOURCES.dock, START.dock, { meta: { sourceZone: "recent", item: recentPill.item } });
    assert.equal(sideAndSlot(driver.updatePointer({ x: 450, y: 20 })), "pinned:1");
    const res = await driver.commitDrop({ localDrop: localDrop() });
    assert.equal(res.outcome, "local");
    assert.deepEqual(localDrops, [{ type: "pin", item: recentPill.item, slot: 1 }]);
  });

  it("reorders Dock Tabs on the Recent side, where no Pin Slot resolves", async () => {
    localDrops.length = 0;
    const { driver } = mountWorld(singleRowLayout());
    driver.beginDrag(SOURCES.dock, START.dock, { meta: { sourceZone: "recent", item: recentPill.item } });
    assert.equal(sideAndSlot(driver.updatePointer({ x: 900, y: 20 })), "recent");
    const tabTarget = { tabId: "tab-main", place: "after", bounds: { x: 880, y: 4, width: 80, height: 30 } };
    const res = await driver.commitDrop({ localDrop: localDrop(tabTarget, { x: 900, y: 20 }) });
    assert.equal(res.outcome, "local");
    assert.deepEqual(localDrops, [{ type: "moveTab", tabId: "tab-solo", targetTabId: "tab-main", place: "after" }]);
  });

  it("hands a pill dragged below the dock to the cross-region target", async () => {
    localDrops.length = 0;
    const { driver, world } = mountWorld(singleRowLayout());
    driver.beginDrag(SOURCES.dock, START.dock, { meta: { sourceZone: "recent", item: recentPill.item } });
    const resolved = driver.updatePointer({ x: 760, y: 400 });
    assert.equal(resolved.action, "split-right");
    const res = await driver.commitDrop({ localDrop: localDrop() });
    assert.equal(res.outcome, "split-right");
    assert.deepEqual(localDrops, []);
    assert.deepEqual(world.runCalls.map((c) => c.cmd), ["terminal.park", "pane.focus", "terminal.keep"]);
  });

  it("cancels on Escape with nothing applied", () => {
    const { driver, world } = mountWorld(singleRowLayout());
    driver.beginDrag(pinnedWorkspace, { x: 390, y: 20 }, { meta: { sourceZone: "pinned", pinIndex: 0 } });
    assert.equal(sideAndSlot(driver.updatePointer({ x: 600, y: 20 })), "pinned:3");
    assert.equal(driver.pressKey({ keystroke: "escape" }).cancelled, true);
    assert.equal(driver.isDragging(), false);
    assert.deepEqual(world.runCalls, []);
    assert.equal(world.shared.get("herdr-works.arbor.drag") ?? null, null);
  });
});
