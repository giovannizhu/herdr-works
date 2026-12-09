// High-level tests for bidirectional & cross-region To-Do drag-and-drop through the
// Drag Runtime's public `createDragRuntime` seam. Covers zoom-normalized To-Do/tree geometry,
// Sidebar -> To-Do (empty on-demand strip and non-empty container), Focus Dock -> To-Do
// cross-region commit handoff, To-Do -> Workspace tree removal, To-Do -> Focus Dock / Main Pane
// passthrough, exclusions, click threshold, and Escape / right-click cancellation.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { DRAG_COMMIT_KEY, DRAG_SHARED_KEY, createDragRuntime, dragInternals } from "../mods/arbor-sidebar/core/pane-drag.js";
import { createFakeCx } from "./support/drag-driver.js";
import { API, WS_API, makeWorld } from "./support/drag-world.js";

const { SIDEBAR_GEOMETRY_KEY } = dragInternals;

const left = (x, y) => ({ position: { x, y }, pressed_button: "left" });

function mountTodoWorld({ zoom = 1, dock = true, sidebarMounted = true, todoBounds = null, treeBounds = { x: 0, y: 140, width: 272, height: 620 }, onSidebarCommit = null } = {}) {
  const world = makeWorld({ dock, zoom });
  if (!sidebarMounted) {
    const origLayout = world.herdr.layout;
    world.herdr.layout = () => {
      const l = origLayout();
      return { ...l, children: l.children.filter((c) => c.id !== "sidebar") };
    };
  }
  const z = world.zoom;
  const px = (r) => (r ? { x: r.x * z, y: r.y * z, width: r.width * z, height: r.height * z } : null);
  const mk = (region, extra = {}) =>
    createDragRuntime({ region, herdr: world.herdr, root: world.realm(), ...extra });

  const paneA = mk("pane");
  const paneB = mk("pane");
  const sidebar = mk("sidebar", onSidebarCommit ? { onSidebarCommit } : {});
  const dockRt = mk("dock");

  paneA.geometry({ paneId: "pA", tabId: "tab-main", bounds: px({ x: 280, y: 50, width: 496, height: 30 }) });
  paneB.geometry({ paneId: "pB", tabId: "tab-main", bounds: px({ x: 784, y: 50, width: 496, height: 30 }) });
  sidebar.geometry({
    bounds: px({ x: 0, y: 40, width: 272, height: 760 }),
    treeBounds: px(treeBounds),
    ...(todoBounds ? { todoBounds: px(todoBounds) } : {}),
  });
  dockRt.geometry({
    bounds: px({ x: 272, y: 0, width: 1008, height: 42 }),
    layout: {
      dockMode: "single-row",
      pillAreaBounds: { x: 280, y: 0, width: 900, height: 42 },
      pinnedBounds: [{ left: 286, right: 414, pinIndex: 0 }],
      dividerX: 430,
      dividerBounds: { left: 428, right: 432 },
      pinnedCount: 1,
      recentCount: 1,
    },
    publish: true,
  });

  return { world, paneA, paneB, sidebar, dock: dockRt, px, z };
}

function sidebarSessionItem(overrides = {}) {
  return {
    kind: "session",
    tabId: "tab-solo",
    paneId: "pS",
    terminal: "tS",
    spaceId: "sp-api",
    workspaceKey: WS_API,
    machine: null,
    folder: API,
    title: "Solo",
    paneCount: 1,
    ...overrides,
  };
}

describe("To-Do drag-and-drop — geometry & Sidebar -> To-Do", () => {
  it("registers zoom-normalized todoBounds and treeBounds while keeping SIDEBAR_GEOMETRY_KEY backward-compatible", () => {
    const { world, sidebar } = mountTodoWorld({
      zoom: 2,
      todoBounds: { x: 0, y: 80, width: 272, height: 56 },
      treeBounds: { x: 0, y: 140, width: 272, height: 620 },
    });
    assert.deepEqual(world.shared.get(SIDEBAR_GEOMETRY_KEY), {
      sidebarBounds: { x: 0, y: 40, width: 272, height: 760 },
      todoBounds: { x: 0, y: 80, width: 272, height: 56 },
      treeBounds: { x: 0, y: 140, width: 272, height: 620 },
    });

    // Clearing todoBounds omits it from the shared payload while preserving sidebar/tree bounds.
    sidebar.geometry({ todoBounds: null });
    assert.deepEqual(world.shared.get(SIDEBAR_GEOMETRY_KEY), {
      sidebarBounds: { x: 0, y: 40, width: 272, height: 760 },
      treeBounds: { x: 0, y: 140, width: 272, height: 620 },
    });
  });

  it("drags a Sidebar Session onto the non-empty To-Do container at 2x zoom and commits locally without stealing focus", () => {
    const commits = [];
    const { world, sidebar } = mountTodoWorld({
      zoom: 2,
      todoBounds: { x: 0, y: 80, width: 272, height: 60 },
      treeBounds: { x: 0, y: 140, width: 272, height: 620 },
      onSidebarCommit: (commit) => commits.push(commit),
    });

    sidebar.press({ position: { x: 200, y: 500 } }, { item: sidebarSessionItem(), meta: { rowKey: "session:tab-solo" } });
    // Travel >= 5px logically (10px at 2x zoom) inside tree -> To-Do addTarget becomes visible (dashed), not yet armed
    const started = sidebar.move(left(200, 480));
    assert.equal(started.phase, "started");
    assert.deepEqual(sidebar.preview({ kind: "todo", locale: "en" }), {
      addTarget: { visible: true, armed: false, label: "Drop here to add to To-Do" },
      removeTarget: { visible: false, armed: false, label: null },
    });

    // Move into todoBounds (logical y=100 -> window y=200 at 2x zoom) -> armed solid accent
    const overTodo = sidebar.move(left(200, 200));
    assert.equal(overTodo.resolved.targetRegion, "sidebar");
    assert.equal(overTodo.resolved.action, "todo-add");
    assert.equal(overTodo.resolved.targetTabId, "tab-solo");
    assert.deepEqual(sidebar.preview({ kind: "todo", locale: "en" }), {
      addTarget: { visible: true, armed: true, label: "Release to add to To-Do" },
      removeTarget: { visible: false, armed: false, label: null },
    });

    const cx = createFakeCx();
    const res = sidebar.release({ position: { x: 200, y: 200 } }, { cx });
    assert.equal(res.outcome, "local");
    assert.equal(res.action, "todo-add");
    assert.equal(commits.length, 1);
    assert.equal(commits[0].resolved.action, "todo-add");
    assert.equal(commits[0].source.tabId, "tab-solo");
    assert.deepEqual(world.commits, [], "Sidebar-origin To-Do drop commits locally without dragCommit");
    assert.deepEqual(world.runCalls, [], "Adding to To-Do never emits focus or terminal commands");
    assert.equal(world.focused().pane, "pA");
  });

  it("anchors the on-demand empty To-Do drop strip at [treeBounds.y, treeBounds.y + h] (never above over Inbox/header) and synthesizes size-only todoBounds", () => {
    const commits = [];
    const { world, sidebar } = mountTodoWorld({
      zoom: 1,
      todoBounds: null,
      treeBounds: { x: 0, y: 140, width: 272, height: 620 },
      onSidebarCommit: (commit) => commits.push(commit),
    });

    sidebar.press({ position: { x: 100, y: 240 } }, { item: sidebarSessionItem() });
    sidebar.move(left(100, 220));
    const pendingPreview = sidebar.preview({ kind: "todo", locale: "zh-CN" });
    assert.equal(pendingPreview.addTarget.visible, true);
    assert.equal(pendingPreview.addTarget.armed, false);
    assert.equal(pendingPreview.addTarget.label, "拖放到此处加入待办");

    // Hovering above treeBounds.y (over Inbox at y=120 or header at y=20) MUST NOT arm todo-add.
    assert.equal(sidebar.move(left(100, 120)).resolved.action, null);
    assert.equal(sidebar.preview({ kind: "todo", locale: "zh-CN" }).addTarget.armed, false);
    assert.equal(sidebar.move(left(100, 20)).resolved.action, null);

    // Pointer enters fallback strip anchored at [treeBounds.y, treeBounds.y + h] (y=156 is inside [140, 178])
    const overStrip = sidebar.move(left(100, 156));
    assert.equal(overStrip.resolved.action, "todo-add");
    const armedPreview = sidebar.preview({ kind: "todo", locale: "zh-CN" });
    assert.equal(armedPreview.addTarget.armed, true);
    assert.equal(armedPreview.addTarget.label, "松开以加入待办");

    // Even when the tree reports shifted bounds while the strip is visible, a size-only
    // todoBounds (from GPUI on_size_change) synthesizes its origin at pre-strip treeBounds.y.
    sidebar.geometry({ treeBounds: { x: 0, y: 178, width: 272, height: 582 }, todoVisible: true });
    sidebar.geometry({ todoBounds: { width: 272, height: 38 } });
    assert.deepEqual(world.shared.get(SIDEBAR_GEOMETRY_KEY).todoBounds, {
      x: 0,
      y: 140,
      width: 272,
      height: 38,
    });

    const res = sidebar.release({ position: { x: 100, y: 156 } }, { cx: createFakeCx() });
    assert.equal(res.outcome, "local");
    assert.equal(commits.length, 1);
    assert.equal(commits[0].source.tabId, "tab-solo");
    assert.deepEqual(world.runCalls, []);
  });
});

function dockSessionSource(overrides = {}) {
  return {
    kind: "session",
    origin: "dock",
    tabId: "tab-solo",
    paneId: "pS",
    terminal: "tS",
    spaceId: "sp-api",
    workspaceKey: WS_API,
    machine: null,
    folder: API,
    label: "Solo",
    paneCount: 1,
    pinned: false,
    sourceZone: "recent",
    ...overrides,
  };
}

describe("To-Do drag-and-drop — Focus Dock -> Sidebar To-Do cross-region handoff", () => {
  it("publishes eligible dock drag early so Sidebar reveals the empty To-Do strip, then hands off and sidebar.consumeHandoff runs once", () => {
    const { world, sidebar, dock } = mountTodoWorld({
      zoom: 2,
      todoBounds: null,
      treeBounds: { x: 0, y: 140, width: 272, height: 620 },
    });

    // Start dragging a Focus Dock pill inside the dock at 2x zoom (logical (400, 20) -> (420, 20))
    dock.press({ position: { x: 800, y: 40 } }, { source: dockSessionSource(), localDrag: true });
    const started = dock.move(left(840, 40));
    assert.equal(started.phase, "started");
    assert.ok(world.shared.get(DRAG_SHARED_KEY)?.active, "eligible dock Session drag publishes early to DRAG_SHARED_KEY");
    assert.deepEqual(sidebar.preview({ kind: "todo", locale: "en" }), {
      addTarget: { visible: true, armed: false, label: "Drop here to add to To-Do" },
      removeTarget: { visible: false, armed: false, label: null },
    });

    // Drag pointer onto the Sidebar empty To-Do strip (logical (120, 156) -> window (240, 312))
    const overStrip = dock.move(left(240, 312));
    assert.equal(overStrip.resolved.targetRegion, "sidebar");
    assert.equal(overStrip.resolved.action, "todo-add");
    assert.equal(sidebar.preview({ kind: "todo", locale: "en" }).addTarget.armed, true);

    const res = dock.release({ position: { x: 240, y: 312 } }, { localDrop: () => false });
    assert.equal(res.outcome, "handed-off");
    assert.equal(res.action, "todo-add");
    assert.equal(world.shared.get(DRAG_SHARED_KEY), null);
    assert.equal(world.commits.length, 1);
    const commit = world.commits[0];
    assert.deepEqual(Object.keys(commit).sort(), ["commitId", "issuedAt", "preFocus", "resolved", "source"]);
    assert.match(commit.commitId, /^dock-\d+-1$/);

    // Dock's consumeHandoff MUST ignore Sidebar To-Do commits without clearing DRAG_COMMIT_KEY.
    assert.equal(dock.consumeHandoff(createFakeCx()), false);
    assert.equal(world.shared.get(DRAG_COMMIT_KEY)?.commitId, commit.commitId);

    // Sidebar consumes it once and clears DRAG_COMMIT_KEY without focus commands.
    const received = [];
    const cx = createFakeCx();
    assert.equal(sidebar.consumeHandoff(cx, (c) => received.push(c)), true);
    assert.equal(received.length, 1);
    assert.equal(received[0].source.tabId, "tab-solo");
    assert.equal(received[0].resolved.action, "todo-add");
    assert.equal(world.shared.get(DRAG_COMMIT_KEY), null);
    assert.deepEqual(world.runCalls, []);

    // Same commitId is never consumed twice.
    world.shared.set(DRAG_COMMIT_KEY, commit);
    assert.equal(sidebar.consumeHandoff(createFakeCx(), (c) => received.push(c)), false);
    assert.equal(received.length, 1);
  });

  it("supports multi-pane Focus Dock Session tabs dropping onto Sidebar To-Do", () => {
    const { world, sidebar, dock } = mountTodoWorld({
      todoBounds: { x: 0, y: 80, width: 272, height: 60 },
    });
    dock.press(
      { position: { x: 400, y: 20 } },
      { source: dockSessionSource({ tabId: "tab-main", paneId: "pA", terminal: "tA", paneCount: 2 }), localDrag: true },
    );
    dock.move(left(420, 20));
    assert.equal(sidebar.preview({ kind: "todo", locale: "en" }).addTarget.visible, true);

    const overTodo = dock.move(left(120, 100));
    assert.equal(overTodo.resolved.action, "todo-add");
    assert.equal(overTodo.resolved.targetTabId, "tab-main");

    const res = dock.release({ position: { x: 120, y: 100 } }, { localDrop: () => false });
    assert.equal(res.outcome, "handed-off");
    const received = [];
    assert.equal(sidebar.consumeHandoff(createFakeCx(), (c) => received.push(c)), true);
    assert.equal(received[0].source.tabId, "tab-main");
    assert.deepEqual(world.runCalls, []);
  });

  it("drops stale Sidebar To-Do commits (> 5s) and cancels dock -> To-Do when arbor-sidebar is unmounted", () => {
    const clock = 90_000;
    const { world } = mountTodoWorld({ sidebarMounted: false, todoBounds: { x: 0, y: 80, width: 272, height: 60 } });
    const dock = createDragRuntime({ region: "dock", herdr: world.herdr, root: world.realm(), now: () => clock });
    const sidebar = createDragRuntime({ region: "sidebar", herdr: world.herdr, root: world.realm(), now: () => clock });
    sidebar.geometry({ todoBounds: { x: 0, y: 80, width: 272, height: 60 } });

    dock.press({ position: { x: 400, y: 20 } }, { source: dockSessionSource(), localDrag: true });
    dock.move(left(120, 100));
    const res = dock.release({ position: { x: 120, y: 100 } }, { localDrop: () => false });
    assert.deepEqual([res.outcome, res.reason, res.action], ["cancelled", "no-drop-executor", "todo-add"]);
    assert.deepEqual(world.commits, []);

    // Stale commit is cleared without invoking callback.
    const received = [];
    world.shared.set(DRAG_COMMIT_KEY, {
      commitId: "dock-1-1",
      issuedAt: clock - 5_001,
      source: dockSessionSource(),
      resolved: { targetRegion: "sidebar", targetTabId: "tab-solo", action: "todo-add", disabled: false },
      preFocus: null,
    });
    assert.equal(sidebar.consumeHandoff(createFakeCx(), (c) => received.push(c)), false);
    assert.equal(world.shared.get(DRAG_COMMIT_KEY), null);
    assert.deepEqual(received, []);
  });
});

function todoRowItem(overrides = {}) {
  return {
    kind: "todo-item",
    key: "todo:tab-solo",
    sessionKey: "tab-solo",
    tabId: "tab-solo",
    paneId: "pS",
    terminal: "tS",
    address: "tS",
    spaceId: "sp-api",
    workspaceKey: WS_API,
    machine: null,
    folder: API,
    title: "Solo",
    paneCount: 1,
    ...overrides,
  };
}

describe("To-Do drag-and-drop — To-Do -> Workspace tree removal & Dock/Main passthrough", () => {
  it("drags a To-Do row downward into the Workspace tree, previews dashed -> solid, and removes locally without focus theft", () => {
    const commits = [];
    const { world, sidebar } = mountTodoWorld({
      zoom: 1,
      todoBounds: { x: 0, y: 80, width: 272, height: 60 },
      treeBounds: { x: 0, y: 140, width: 272, height: 620 },
      onSidebarCommit: (c) => commits.push(c),
    });

    sidebar.press({ position: { x: 100, y: 105 } }, { item: todoRowItem(), meta: { rowKey: "todo:tab-solo" } });
    // Travel 10px still inside todoBounds -> removeTarget visible (dashed), NOT armed; addTarget stays hidden
    const started = sidebar.move(left(100, 115));
    assert.equal(started.phase, "started");
    assert.equal(started.resolved.action, null);
    assert.deepEqual(sidebar.preview({ kind: "todo", locale: "en" }), {
      addTarget: { visible: false, armed: false, label: null },
      removeTarget: { visible: true, armed: false, label: "Drop in tree to remove from To-Do" },
    });

    // Move downward into treeBounds (y=200) -> armed solid accent `todo-remove`
    const overTree = sidebar.move(left(100, 200));
    assert.equal(overTree.resolved.targetRegion, "sidebar");
    assert.equal(overTree.resolved.action, "todo-remove");
    assert.equal(overTree.resolved.targetTabId, "tab-solo");
    assert.deepEqual(sidebar.preview({ kind: "todo", locale: "en" }), {
      addTarget: { visible: false, armed: false, label: null },
      removeTarget: { visible: true, armed: true, label: "Release to remove from To-Do" },
    });

    const res = sidebar.release({ position: { x: 100, y: 200 } }, { cx: createFakeCx() });
    assert.equal(res.outcome, "local");
    assert.equal(res.action, "todo-remove");
    assert.equal(commits.length, 1);
    assert.equal(commits[0].resolved.action, "todo-remove");
    assert.equal(commits[0].source.tabId, "tab-solo");
    assert.deepEqual(world.commits, []);
    assert.deepEqual(world.runCalls, []);
  });

  it("never falls back todo-remove to full sidebarBounds when treeBounds is null (upward drags over Inbox/header never remove)", () => {
    const { sidebar } = mountTodoWorld({
      zoom: 1,
      todoBounds: { x: 0, y: 100, width: 272, height: 60 },
      treeBounds: null,
    });

    // Drag upward above todoBounds (y=60 over Inbox/header): MUST NOT arm todo-remove.
    sidebar.press({ position: { x: 100, y: 130 } }, { item: todoRowItem() });
    assert.equal(sidebar.move(left(100, 60)).resolved.action, null);
    assert.equal(sidebar.preview({ kind: "todo", locale: "en" }).removeTarget.armed, false);

    // Drag downward strictly below todoBounds.y + todoBounds.height (160): DOES arm todo-remove.
    const belowTodo = sidebar.move(left(100, 200));
    assert.equal(belowTodo.resolved.action, "todo-remove");
    assert.equal(sidebar.preview({ kind: "todo", locale: "en" }).removeTarget.armed, true);
    sidebar.cancel("test");

    // When both treeBounds and todoBounds are null, todo-remove never arms anywhere in sidebarBounds.
    sidebar.geometry({ todoBounds: null, treeBounds: null });
    sidebar.press({ position: { x: 100, y: 130 } }, { item: todoRowItem() });
    assert.equal(sidebar.move(left(100, 200)).resolved.action, null);
    assert.equal(sidebar.move(left(100, 60)).resolved.action, null);
    sidebar.cancel("test");
  });

  it("lets To-Do rows still pin onto Focus Dock and split/switch onto Main Panes via standard dock handoff", async () => {
    const pinnedOps = [];
    const { world, sidebar } = mountTodoWorld({
      todoBounds: { x: 0, y: 80, width: 272, height: 60 },
      treeBounds: { x: 0, y: 140, width: 272, height: 620 },
    });
    const dock = createDragRuntime({
      region: "dock",
      herdr: world.herdr,
      root: world.realm(),
      pins: { apply: (op) => pinnedOps.push(op) },
    });

    // 1. To-Do row -> Focus Dock Pinned Items -> pin-item
    sidebar.press({ position: { x: 100, y: 105 } }, { item: todoRowItem() });
    const overDock = sidebar.move(left(300, 20));
    assert.equal(overDock.resolved.targetRegion, "dock");
    assert.equal(overDock.resolved.action, "pin-item");
    const dockRes = sidebar.release({ position: { x: 300, y: 20 } });
    assert.equal(dockRes.outcome, "handed-off");
    assert.equal(sidebar.consumeHandoff(createFakeCx(), () => { throw new Error("sidebar must ignore dock commit"); }), false);
    const cxPin = createFakeCx();
    assert.equal(dock.consumeHandoff(cxPin), true);
    await Promise.all(cxPin.spawned);
    assert.equal(pinnedOps.some((op) => op.type === "pin" && op.item?.tabId === "tab-solo"), true);

    // 2. To-Do row -> Main Pane right edge -> split-right
    sidebar.press({ position: { x: 100, y: 105 } }, { item: todoRowItem() });
    const overMainEdge = sidebar.move(left(1240, 400));
    assert.equal(overMainEdge.resolved.targetRegion, "main");
    assert.equal(overMainEdge.resolved.action, "split-right");
    const splitRes = sidebar.release({ position: { x: 1240, y: 400 } });
    assert.equal(splitRes.outcome, "handed-off");
    const cxSplit = createFakeCx();
    assert.equal(dock.consumeHandoff(cxSplit), true);
    await Promise.all(cxSplit.spawned);
    assert.deepEqual(world.runCalls.map((c) => c.cmd), ["terminal.park", "pane.focus", "terminal.keep"]);

    // 3. To-Do row -> Main Pane center -> switch-session
    sidebar.press({ position: { x: 100, y: 105 } }, { item: todoRowItem() });
    const overMainCenter = sidebar.move(left(520, 400));
    assert.equal(overMainCenter.resolved.targetRegion, "main");
    assert.equal(overMainCenter.resolved.action, "switch-session");
    sidebar.cancel("done");
  });
});

describe("To-Do drag-and-drop — exclusions, click threshold, and cancellation", () => {
  it("never arms add-to-To-Do for Sessions already in To-Do (via shared registry) from Sidebar or Focus Dock", () => {
    const { world, sidebar, dock } = mountTodoWorld({
      todoBounds: { x: 0, y: 80, width: 272, height: 60 },
      treeBounds: { x: 0, y: 140, width: 272, height: 620 },
    });
    world.shared.set("herdr-works.arbor.registry", {
      version: 1,
      workspaces: {},
      todo: { "tab-solo": { addedAt: 1000, statusAtAdd: "idle", stateStamp: 1, workingSince: null, isAgent: false } },
    });

    // Sidebar tree drag of already-queued Session
    sidebar.press({ position: { x: 100, y: 240 } }, { item: sidebarSessionItem() });
    const sbMove = sidebar.move(left(100, 100));
    assert.equal(sbMove.resolved.action, null);
    assert.equal(sidebar.preview({ kind: "todo", locale: "en" }).addTarget.visible, false);
    assert.equal(sidebar.release({ position: { x: 100, y: 100 } }).outcome, "cancelled");

    // Focus Dock drag of already-queued Session
    dock.press({ position: { x: 400, y: 20 } }, { source: dockSessionSource(), localDrag: true });
    dock.move(left(420, 20));
    assert.equal(world.shared.get(DRAG_SHARED_KEY) ?? null, null, "already-in-To-Do dock drag stays local");
    const dockMove = dock.move(left(100, 100));
    assert.equal(dockMove.resolved.action, null);
    assert.equal(sidebar.preview({ kind: "todo", locale: "en" }).addTarget.visible, false);
    assert.equal(dock.release({ position: { x: 100, y: 100 } }, { localDrop: () => false }).outcome, "cancelled");
  });

  it("keeps Split Pane tear-off (detach-sidebar) intact and ignores Workspace / Child Terminal drags", () => {
    const { sidebar } = mountTodoWorld({
      todoBounds: { x: 0, y: 80, width: 272, height: 60 },
      treeBounds: { x: 0, y: 140, width: 272, height: 620 },
    });

    // Split Pane dragged over todoBounds still resolves detach-sidebar (never todo-add)
    sidebar.press(
      { position: { x: 100, y: 220 }, bounds: { x: 24, y: 208, width: 240, height: 25 } },
      {
        item: {
          kind: "split-pane",
          paneId: "pB",
          tabId: "tab-main",
          spaceId: "sp-api",
          terminal: "tB",
          workspaceKey: WS_API,
          machine: null,
          cwd: API,
          title: "Shell",
          paneCount: 2,
        },
      },
    );
    const overTodo = sidebar.move(left(100, 100));
    assert.equal(overTodo.resolved.action, "detach-sidebar");
    assert.equal(sidebar.preview({ kind: "todo", locale: "en" }).addTarget.visible, false);
    sidebar.cancel("test");

    // Workspace and Child Terminal drags never arm To-Do
    for (const item of [
      { kind: "workspace", key: WS_API, name: "api", folder: API, machine: null },
      { kind: "child-terminal", address: "t-child", terminal: "t-child", spaceId: "sp-api", workspaceKey: WS_API },
    ]) {
      sidebar.press({ position: { x: 100, y: 240 } }, { item });
      const mv = sidebar.move(left(100, 100));
      assert.equal(mv.resolved.action, null);
      assert.equal(sidebar.preview({ kind: "todo", locale: "en" }).addTarget.visible, false);
      sidebar.cancel("test");
    }
  });

  it("keeps < 5px pointer travel as a click and cancels cleanly on Escape or right-click", () => {
    const commits = [];
    const { world, sidebar } = mountTodoWorld({
      todoBounds: { x: 0, y: 80, width: 272, height: 60 },
      treeBounds: { x: 0, y: 140, width: 272, height: 620 },
      onSidebarCommit: (c) => commits.push(c),
    });

    // < 5px travel -> click
    sidebar.press({ position: { x: 100, y: 105 } }, { item: todoRowItem(), meta: { rowKey: "todo:tab-solo" } });
    assert.equal(sidebar.move(left(102, 107)).phase, "pending");
    assert.equal(sidebar.release({ position: { x: 102, y: 107 } }).outcome, "click");
    assert.deepEqual(commits, []);

    // Escape cancel mid-drag
    sidebar.press({ position: { x: 100, y: 105 } }, { item: todoRowItem() });
    sidebar.move(left(100, 200));
    assert.equal(sidebar.preview({ kind: "todo" }).removeTarget.armed, true);
    assert.equal(sidebar.cancel({ key: "escape" }).wasActive, true);
    assert.equal(world.shared.get(DRAG_SHARED_KEY), null);
    assert.equal(sidebar.preview({ kind: "todo" }).removeTarget.visible, false);
    assert.equal(sidebar.release({ position: { x: 100, y: 200 } }).outcome, "none");

    // Right-click cancel mid-drag
    sidebar.press({ position: { x: 100, y: 240 } }, { item: sidebarSessionItem() });
    sidebar.move(left(100, 100));
    assert.equal(sidebar.preview({ kind: "todo" }).addTarget.armed, true);
    assert.equal(sidebar.cancel({ button: "right" }).wasActive, true);
    assert.equal(world.shared.get(DRAG_SHARED_KEY), null);
    assert.equal(sidebar.preview({ kind: "todo" }).addTarget.visible, false);
    assert.deepEqual(commits, []);
    assert.deepEqual(world.commits, []);
    assert.deepEqual(world.runCalls, []);
  });
});
