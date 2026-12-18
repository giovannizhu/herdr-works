// Drag Runtime (`core/pane-drag.js`) behaviour through its public interface: a fake herdr port,
// fake geometry, and real pointer events. Asserts the commands sent through `herdr.run` and the
// `herdr-works.arbor.dragCommit` payloads; no source-text matching except the import boundary.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as paneDrag from "../mods/arbor-pane/core/pane-drag.js";
import { createFakeCx } from "./support/drag-driver.js";
import { API, WS_API, makeLayout, makeWorld } from "./support/drag-world.js";

const { DRAG_COMMIT_KEY, DRAG_SHARED_KEY, createDragRuntime, dragInternals } = paneDrag;
const { DRAG_GEOMETRY_SYMBOL, PANE_GEOMETRY_KEY, SIDEBAR_GEOMETRY_KEY } = dragInternals;

const here = path.dirname(fileURLToPath(import.meta.url));
const modsDir = path.resolve(here, "..", "mods");

const left = (x, y) => ({ position: { x, y }, pressed_button: "left" });
const paneSource = (paneId, terminal, paneCount = 2) => ({
  kind: "pane",
  origin: "pane",
  tabId: "tab-main",
  paneId,
  terminal,
  spaceId: "sp-api",
  workspaceKey: WS_API,
  machine: null,
  paneCount,
  label: paneId,
});

/**
 * arbor-pane realms for pA / pB, arbor-sidebar and arbor-dock realms; geometry registered in
 * window px (logical px times zoom), as GPUI reports it.
 */
function mountArbor(world, { pins } = {}) {
  const mk = (region, extra = {}) =>
    createDragRuntime({ region, herdr: world.herdr, root: world.realm(), ...extra });
  const z = world.zoom;
  const px = (x, y, width, height) => ({ x: x * z, y: y * z, width: width * z, height: height * z });
  const paneA = mk("pane");
  const paneB = mk("pane");
  const sidebar = mk("sidebar");
  const dock = mk("dock", { pins });
  paneA.geometry({ paneId: "pA", tabId: "tab-main", bounds: px(280, 50, 496, 30) });
  paneB.geometry({ paneId: "pB", tabId: "tab-main", bounds: px(784, 50, 496, 30) });
  sidebar.geometry({ bounds: px(0, 40, 272, 760) });
  dock.geometry({ bounds: px(272, 0, 1008, 42), publish: true });
  return { paneA, paneB, sidebar, dock };
}

async function consume(dock) {
  const cx = createFakeCx();
  const fresh = dock.consumeHandoff(cx);
  const [result] = await Promise.all(cx.spawned);
  return { fresh, result };
}

describe("Drag Runtime — public interface", () => {
  it("exports one factory plus the shared keys, and keeps the rest internal (pins live in the Pin Store)", () => {
    assert.deepEqual(Object.keys(paneDrag).sort(), [
      "DRAG_COMMIT_KEY",
      "DRAG_SHARED_KEY",
      "createDragRuntime",
      "dragInternals",
    ]);
    assert.ok(Object.isFrozen(dragInternals));
    const runtime = createDragRuntime({ region: "pane", herdr: {}, root: {} });
    assert.deepEqual(Object.keys(runtime).sort(), [
      "canDrag",
      "cancel",
      "consumeHandoff",
      "dispose",
      "drop",
      "geometry",
      "getState",
      "isDragging",
      "move",
      "press",
      "preview",
      "release",
    ]);
    assert.throws(() => createDragRuntime({ region: "status", herdr: {} }), /unknown region/);
  });

  it("is imported by mods only through createDragRuntime (no mod reaches into dragInternals or writes dragCommit)", () => {
    const files = [];
    const walk = (dir) => {
      for (const name of readdirSync(dir)) {
        const full = path.join(dir, name);
        if (statSync(full).isDirectory()) walk(full);
        else if (name.endsWith(".js") && name !== "pane-drag.js") files.push(full);
      }
    };
    walk(modsDir);
    for (const file of files) {
      const src = readFileSync(file, "utf8");
      const rel = path.relative(modsDir, file);
      assert.doesNotMatch(src, /dragInternals/, `${rel} imports dragInternals`);
      assert.doesNotMatch(src, /DRAG_COMMIT_KEY|herdr-works\.arbor\.dragCommit/, `${rel} touches the dragCommit key`);
    }
  });
});

describe("Drag Runtime — pointer gesture", () => {
  it("treats travel under 5px as a click: no drag state, no commands", () => {
    const world = makeWorld();
    const { paneB } = mountArbor(world);
    paneB.press({ position: { x: 900, y: 65 } }, { source: paneSource("pB", "tB"), meta: { paneId: "pB" } });
    assert.equal(paneB.move(left(903, 68)).phase, "pending");
    assert.equal(paneB.isDragging(), false);
    const res = paneB.release({ position: { x: 903, y: 68 } });
    assert.equal(res.outcome, "click");
    assert.deepEqual(res.gesture.meta, { paneId: "pB" });
    assert.equal(world.shared.get(DRAG_SHARED_KEY), undefined);
    assert.deepEqual(world.runCalls, []);
  });

  it("starts at 5px, publishes one transition-only drag state per target, and normalizes zoom", () => {
    const world = makeWorld({ zoom: 2 });
    const { paneB } = mountArbor(world);
    // Window px at 2x zoom: (1800, 130) is logical (900, 65).
    paneB.press({ position: { x: 1800, y: 130 } }, { source: paneSource("pB", "tB") });
    const started = paneB.move(left(1800, 140));
    assert.equal(started.phase, "started");
    assert.deepEqual(started.pointer, { x: 900, y: 70 });

    const over = paneB.move(left(800, 600)); // logical (400, 300): pA left edge
    assert.equal(over.phase, "dragging");
    assert.equal(over.changed, true);
    assert.equal(over.resolved.targetPane, "pA");
    assert.equal(over.resolved.action, "split-left");
    const again = paneB.move(left(804, 604));
    assert.equal(again.changed, false, "same target: no re-render");
    assert.equal(world.shared.get(DRAG_SHARED_KEY).action, "split-left");
  });

  it("cancels on Escape or a right-button event, only while active unless armed is asked", () => {
    const world = makeWorld();
    const { paneB } = mountArbor(world);
    paneB.press({ position: { x: 900, y: 65 } }, { source: paneSource("pB", "tB") });
    assert.equal(paneB.cancel({ key: "escape" }).cancelled, false, "a pending press ignores Escape");
    assert.equal(paneB.cancel({ key: "escape" }, { armed: true }).cancelled, true);

    paneB.press({ position: { x: 900, y: 65 } }, { source: paneSource("pB", "tB") });
    paneB.move(left(400, 300));
    assert.ok(world.shared.get(DRAG_SHARED_KEY)?.active);
    assert.equal(paneB.cancel({ key: "a" }).cancelled, false);
    assert.equal(paneB.cancel({ button: "left" }).cancelled, false);
    const res = paneB.cancel({ button: "right" });
    assert.deepEqual([res.cancelled, res.wasActive], [true, true]);
    assert.equal(world.shared.get(DRAG_SHARED_KEY), null, "cancel clears the shared drag state");
    assert.equal(paneB.release({ position: { x: 400, y: 300 } }).outcome, "none");
    assert.deepEqual(world.runCalls, []);
    assert.deepEqual(world.commits, []);
  });

  it("cancels when the left button is no longer held during a move", () => {
    const world = makeWorld();
    const { paneB } = mountArbor(world);
    paneB.press({ position: { x: 900, y: 65 } }, { source: paneSource("pB", "tB") });
    paneB.move(left(400, 300));
    const step = paneB.move({ position: { x: 410, y: 300 }, pressed_button: null });
    assert.deepEqual([step.phase, step.changed], ["cancelled", true]);
    assert.equal(paneB.getState(), null);
    assert.equal(world.shared.get(DRAG_SHARED_KEY), null);
  });
});

describe("Drag Runtime — commit or handoff", () => {
  it("hands a pane drop to the dock as one dragCommit payload, which the dock runs once", async () => {
    const world = makeWorld();
    const { paneA, paneB, dock } = mountArbor(world);
    for (const rt of [paneA, paneB]) assert.equal(typeof rt.consumeHandoff, "function");

    paneB.press({ position: { x: 900, y: 65 } }, { source: paneSource("pB", "tB") });
    const hover = paneB.move(left(140, 300)).resolved;
    assert.deepEqual([hover.targetRegion, hover.action], ["sidebar", "detach-sidebar"]);
    const res = paneB.release({ position: { x: 140, y: 300 } });
    assert.equal(res.outcome, "handed-off");
    assert.deepEqual(world.runCalls, [], "the pane never runs a cross-region drop itself");
    assert.equal(world.shared.get(DRAG_SHARED_KEY), null);

    assert.equal(world.commits.length, 1);
    const commit = world.commits[0];
    assert.deepEqual(Object.keys(commit).sort(), ["commitId", "issuedAt", "preFocus", "resolved", "source"]);
    assert.equal(commit.commitId, res.commitId);
    assert.match(commit.commitId, /^pane-\d+-1$/);
    assert.deepEqual(commit.preFocus, { paneId: "pA", tabId: "tab-main", spaceId: "sp-api" });
    assert.equal(commit.source.terminal, "tB");
    assert.equal(commit.resolved.action, "detach-sidebar");

    const { fresh, result } = await consume(dock);
    assert.equal(fresh, true);
    assert.equal(result.outcome, "detach-sidebar");
    assert.deepEqual(
      world.runCalls.map((c) => c.cmd),
      ["terminal.park", "terminal.keep", "tab.rename", "tab.select", "pane.focus"],
    );
    assert.equal(world.focused().pane, "pA", "an unfocused pane's detach keeps focus on pA");
    assert.equal(world.shared.get(DRAG_COMMIT_KEY), null, "the dock clears the consumed commit");

    // The same payload is never run twice.
    world.shared.set(DRAG_COMMIT_KEY, commit);
    world.runCalls.length = 0;
    assert.equal(dock.consumeHandoff(createFakeCx()), false);
    assert.deepEqual(world.runCalls, []);
  });

  it("drops a stale dragCommit (older than 5s) without running it", async () => {
    const clock = 50_000;
    const world = makeWorld();
    const dock = createDragRuntime({ region: "dock", herdr: world.herdr, root: world.realm(), now: () => clock });
    world.shared.set(DRAG_COMMIT_KEY, {
      commitId: "pane-1-1",
      issuedAt: clock - 5_001,
      source: paneSource("pB", "tB"),
      resolved: { targetRegion: "sidebar", action: "detach-sidebar", disabled: false },
      preFocus: null,
    });
    const { fresh } = await consume(dock);
    assert.equal(fresh, false);
    assert.equal(world.shared.get(DRAG_COMMIT_KEY), null, "a stale commit is still cleared");
    assert.deepEqual(world.runCalls, []);
  });

  it("cancels a cross-region drop when arbor-dock (the Drop Executor) leaves the layout mid-drag", () => {
    const world = makeWorld();
    const { paneB } = mountArbor(world);
    paneB.press({ position: { x: 900, y: 65 } }, { source: paneSource("pB", "tB") });
    paneB.move(left(140, 300));
    world.setLayout(makeLayout({ dock: false }));
    const res = paneB.release({ position: { x: 140, y: 300 } });
    assert.deepEqual([res.outcome, res.reason, res.action], ["cancelled", "no-drop-executor", "detach-sidebar"]);
    assert.deepEqual(world.commits, []);
    assert.deepEqual(world.runCalls, []);
    assert.equal(world.shared.get(DRAG_SHARED_KEY), null);
  });

  it("leaves a pane header press a plain click when the layout does not show arbor-dock", () => {
    // Standalone Canopy: nothing would execute a header drop, so Herdr's own pane grip moves panes.
    const world = makeWorld({ dock: false, sidebar: false });
    const { paneB } = mountArbor(world);
    assert.equal(paneB.canDrag(), false);

    paneB.press({ position: { x: 900, y: 65 } }, { source: paneSource("pB", "tB") });
    assert.equal(paneB.move(left(140, 300)).phase, "pending");
    assert.equal(paneB.isDragging(), false);
    const res = paneB.release({ position: { x: 140, y: 300 } });
    assert.notEqual(res.outcome, "handed-off");
    assert.equal(res.gesture?.active, false);
    assert.equal(world.shared.get(DRAG_SHARED_KEY) ?? null, null);

    paneB.press({ position: { x: 900, y: 65 } }, { source: paneSource("pB", "tB") });
    assert.equal(paneB.release({ position: { x: 900, y: 65 } }).outcome, "click");
    assert.deepEqual(world.commits, []);
    assert.deepEqual(world.runCalls, []);
  });

  it("starts a pane header drag only while the layout shows arbor-dock, with or without the sidebar", () => {
    const cases = [
      [{ dock: true, sidebar: false }, "started"],
      [{ dock: true, sidebar: "hidden" }, "started"],
      [{ dock: false, sidebar: true }, "pending"],
      [{ dock: "hidden", sidebar: true }, "pending"],
    ];
    for (const [mounts, phase] of cases) {
      const { paneB } = mountArbor(makeWorld(mounts));
      assert.equal(paneB.canDrag(), phase === "started", JSON.stringify(mounts));
      paneB.press({ position: { x: 900, y: 65 } }, { source: paneSource("pB", "tB") });
      assert.equal(paneB.move(left(140, 300)).phase, phase, JSON.stringify(mounts));
      paneB.cancel("test");
    }
  });

  it("still runs an in-sidebar tear-off when arbor-dock is not mounted", async () => {
    const world = makeWorld({ dock: false });
    const { sidebar } = mountArbor(world);
    sidebar.press({ position: { x: 100, y: 180 } }, { source: paneSource("pB", "tB") });
    sidebar.move(left(110, 260));
    const res = sidebar.release({ position: { x: 110, y: 260 } }, { cx: createFakeCx() });
    assert.equal(res.outcome, "executing");
    assert.equal((await res.done).outcome, "detach-sidebar");
    assert.deepEqual(world.commits, []);
  });

  it("runs a sidebar tear-off (detach-sidebar) in the sidebar itself, without a handoff", async () => {
    const world = makeWorld();
    const { sidebar } = mountArbor(world);
    sidebar.press(
      { position: { x: 100, y: 180 }, bounds: { x: 24, y: 168, width: 240, height: 25 } },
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
        meta: { rowKey: "split:pB" },
      },
    );
    assert.equal(sidebar.getState().source.kind, "pane");
    assert.equal(sidebar.move(left(110, 260)).resolved.action, "detach-sidebar");
    const cx = createFakeCx();
    const res = sidebar.release({ position: { x: 110, y: 260 } }, { cx });
    assert.equal(res.outcome, "executing");
    assert.equal((await res.done).outcome, "detach-sidebar");
    assert.equal(cx.notified, 1, "the finished drop re-renders the sidebar");
    assert.deepEqual(world.commits, []);
    assert.deepEqual(
      world.runCalls.map((c) => c.cmd),
      ["terminal.park", "terminal.keep", "tab.rename", "tab.select", "pane.focus"],
    );
  });

  it("hands every other sidebar drop (split into a pane) to the dock", () => {
    const world = makeWorld();
    const { sidebar } = mountArbor(world);
    sidebar.press(
      { position: { x: 100, y: 200 } },
      {
        item: {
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
        },
      },
    );
    assert.equal(sidebar.move(left(1240, 400)).resolved.action, "split-right");
    const res = sidebar.release({ position: { x: 1240, y: 400 } });
    assert.equal(res.outcome, "handed-off");
    assert.match(world.commits[0].commitId, /^sidebar-/);
    assert.deepEqual(world.runCalls, []);
  });

  it("executes a dock pill's central drop in the dock and leaves dock-local drops to the adapter", async () => {
    const world = makeWorld();
    const merges = [];
    const { dock } = mountArbor(world, {
      pins: { apply: (op) => merges.push(op) },
    });
    const pill = {
      kind: "session",
      origin: "dock",
      tabId: "tab-solo",
      paneId: "pS",
      terminal: "tS",
      spaceId: "sp-api",
      workspaceKey: WS_API,
      machine: null,
      paneCount: 1,
      label: "Solo",
    };

    // In-dock reorder: the adapter's localDrop takes it; nothing runs.
    const meta = { sourceZone: "recent", dropSlot: 0 };
    dock.press({ position: { x: 400, y: 20 } }, { source: pill, meta, localDrag: true });
    dock.move(left(320, 20));
    const seen = [];
    const local = dock.release({ position: { x: 320, y: 20 } }, { localDrop: (s) => seen.push(s.meta) > 0 });
    assert.equal(local.outcome, "local");
    assert.equal(seen[0], meta, "the adapter gets its own meta back");
    assert.deepEqual(world.runCalls, []);

    // Below the dock: split into pA's right edge, run here (the dock is the Drop Executor).
    dock.press({ position: { x: 400, y: 20 } }, { source: pill, meta: { sourceZone: "recent" }, localDrag: true });
    assert.equal(dock.move(left(760, 400)).resolved.action, "split-right");
    const cx = createFakeCx();
    const res = dock.release({ position: { x: 760, y: 400 } }, { cx, localDrop: () => false });
    assert.equal(res.outcome, "executing");
    assert.equal((await res.done).outcome, "split-right");
    assert.deepEqual(world.commits, []);
    assert.deepEqual(world.runCalls.map((c) => c.cmd), ["terminal.park", "pane.focus", "terminal.keep"]);
    assert.deepEqual(merges.map((m) => [m.type, m.sourceTabId, m.target.tabId]), [["reconcileMerge", "tab-solo", "tab-main"]]);
  });

  it("drops with no target, or a pending press, are cancelled with zero side effects", () => {
    const world = makeWorld();
    const { dock } = mountArbor(world);
    // A pinned Workspace pill has no cross-region source: only in-dock drops apply.
    dock.press({ position: { x: 400, y: 20 } }, { source: { kind: "workspace", origin: "dock", workspaceKey: WS_API }, localDrag: true });
    assert.equal(dock.getState().source, null);
    dock.move(left(700, 400));
    const res = dock.release({ position: { x: 700, y: 400 } }, { localDrop: () => false });
    assert.deepEqual([res.outcome, res.reason], ["cancelled", "no-target"]);

    // A press without a source or localDrag never starts, and its far release is not a click.
    dock.press({ position: { x: 400, y: 20 } }, {});
    assert.equal(dock.move(left(700, 400)).phase, "pending");
    assert.equal(dock.release({ position: { x: 700, y: 400 } }).outcome, "cancelled");
    assert.deepEqual(world.runCalls, []);
    assert.deepEqual(world.commits, []);
  });
});

describe("Drag Runtime — drop() without a gesture", () => {
  it("runs a button detach in its own region and refuses non-detachable sources", async () => {
    const world = makeWorld();
    const { dock } = mountArbor(world);
    const solo = await dock.drop({ source: paneSource("pS", "tS", 1) }, "detach-recent");
    assert.deepEqual(solo, { outcome: "cancelled", reason: "not-detachable" });
    assert.deepEqual(await dock.drop({}, "detach-recent"), { outcome: "cancelled", reason: "no-source" });

    const res = await dock.drop({ source: paneSource("pB", "tB") }, "detach-recent", {
      preFocus: { paneId: "pA", tabId: "tab-main", spaceId: "sp-api" },
    });
    assert.equal(res.outcome, "detach-recent");
    assert.equal(world.focused().pane, "pA");
    assert.deepEqual(world.commits, []);
  });
});

describe("Drag Runtime — Canopy pane header reveal", () => {
  const CANOPY_SHARED = "herdr-works.arbor.canopy";
  const canopyReader = (reveal) => ({ get: () => ({ paneHeader: { position: "top", reveal } }) });

  /** Drags a sidebar Session over pane pA's body; `sidebarExtra` is what the sidebar mod hands its runtime. */
  function dragOverPane({ sharedReveal = null, sidebarExtra = {} } = {}) {
    const world = makeWorld();
    if (sharedReveal) world.shared.set(CANOPY_SHARED, { paneHeader: { position: "top", reveal: sharedReveal } });
    const { paneA } = mountArbor(world);
    const sidebar = createDragRuntime({ region: "sidebar", herdr: world.herdr, root: world.realm(), ...sidebarExtra });
    sidebar.geometry({ bounds: { x: 0, y: 40, width: 272, height: 760 } });
    sidebar.press(
      { position: { x: 100, y: 200 } },
      { item: { kind: "session", tabId: "tab-solo", paneId: "pS", terminal: "tS", spaceId: "sp-api", workspaceKey: WS_API, machine: null, folder: API, title: "Solo", paneCount: 1 } },
    );
    const { resolved } = sidebar.move(left(600, 400));
    paneA.dispose();
    return resolved;
  }

  it("reads the reveal through the Canopy Store copy its mod hands it, not the shared key", () => {
    // The mod's store says the headers show: a stale shared value cannot switch to the fallback guide.
    assert.equal(dragOverPane({ sharedReveal: "hidden", sidebarExtra: { canopy: canopyReader("always") } }).fallbackMode, false);
    // The mod's store says they are hidden: the drop uses the fallback guide.
    assert.equal(dragOverPane({ sharedReveal: "always", sidebarExtra: { canopy: canopyReader("hidden") } }).fallbackMode, true);
  });

  it("follows the layout alone in a mod without a Canopy Store (arbor-dock)", () => {
    assert.equal(dragOverPane({ sharedReveal: "hidden" }).fallbackMode, false);
  });
});

describe("Drag Runtime — region geometry and previews", () => {
  it("publishes zoom-normalized pane headers and removes them on dispose", () => {
    const world = makeWorld({ zoom: 2 });
    const root = world.realm();
    const pane = createDragRuntime({ region: "pane", herdr: world.herdr, root });
    const header = pane.geometry({ paneId: "pA", tabId: "tab-main", bounds: { x: 560, y: 100, width: 992, height: 60 } });
    assert.deepEqual([header.x, header.y, header.width, header.height], [280, 50, 496, 30]);
    assert.equal(root[DRAG_GEOMETRY_SYMBOL].getPaneHeaders("tab-main").has("pA"), true);
    assert.equal(world.shared.get(PANE_GEOMETRY_KEY).headers.pA.width, 496);

    // A size-change event (no origin) keeps the last known origin.
    pane.geometry({ paneId: "pA", bounds: { width: 1000, height: 60 } });
    assert.equal(world.shared.get(PANE_GEOMETRY_KEY).headers.pA.x, 280);
    assert.equal(world.shared.get(PANE_GEOMETRY_KEY).headers.pA.width, 500);

    pane.dispose();
    assert.equal(root[DRAG_GEOMETRY_SYMBOL].getPaneHeaders("tab-main").has("pA"), false);
    assert.equal(world.shared.get(PANE_GEOMETRY_KEY)?.headers?.pA ?? null, null);
  });

  it("publishes and clears sidebar bounds; a checking or windowless runtime publishes nothing", () => {
    const world = makeWorld();
    const sidebar = createDragRuntime({ region: "sidebar", herdr: world.herdr, root: world.realm() });
    sidebar.geometry({ bounds: { x: 0, y: 40, width: 272, height: 760 } });
    assert.deepEqual(world.shared.get(SIDEBAR_GEOMETRY_KEY), { sidebarBounds: { x: 0, y: 40, width: 272, height: 760 } });
    sidebar.geometry({ clear: true });
    assert.equal(world.shared.get(SIDEBAR_GEOMETRY_KEY)?.sidebarBounds ?? null, null);

    const quiet = makeWorld();
    quiet.herdr.checking = () => true;
    const checking = createDragRuntime({ region: "sidebar", herdr: quiet.herdr, root: quiet.realm() });
    checking.geometry({ bounds: { x: 0, y: 40, width: 272, height: 760 } });
    assert.equal(quiet.shared.get(SIDEBAR_GEOMETRY_KEY), undefined);
    assert.equal(checking.consumeHandoff(createFakeCx()), false);
  });

  it("hands each region the preview it renders, localized from the shared locale", () => {
    const world = makeWorld();
    const { paneA, paneB, sidebar, dock } = mountArbor(world);
    paneB.press({ position: { x: 900, y: 65 } }, { source: paneSource("pB", "tB") });
    paneB.move(left(400, 300));

    const guide = paneA.preview({ paneId: "pA", widthPx: 496 });
    assert.equal(guide.paneId, "pA");
    assert.equal(guide.zones.find((z) => z.active).zone, "left");
    assert.equal(guide.zones.find((z) => z.zone === "left").label, "Split Left");
    assert.equal(paneB.preview({ paneId: "pB", widthPx: 496 }), null, "only the target pane shows the guide");
    assert.equal(paneA.preview({ paneId: "pA", widthPx: 496, locale: "zh-CN" }).zones.find((z) => z.zone === "left").label, "向左分屏");

    const dockPreview = dock.preview();
    assert.deepEqual(Object.keys(dockPreview).sort(), ["dock", "fallback"]);
    assert.equal(dockPreview.dock, null);

    paneB.move(left(140, 300));
    assert.equal(sidebar.preview({ tabId: "tab-main" }).action, "detach-sidebar");
    assert.equal(sidebar.preview({ tabId: "tab-solo" }), null);
    paneB.cancel("test");
  });

  it("isolates dock and sidebar consumeHandoff channels over the single dragCommit key", async () => {
    const world = makeWorld();
    const { paneB, sidebar, dock } = mountArbor(world);
    sidebar.geometry({ todoBounds: { x: 0, y: 80, width: 272, height: 60 }, treeBounds: { x: 0, y: 140, width: 272, height: 620 } });

    // A pane -> sidebar detach commit belongs to dock; sidebar ignores it without clearing dragCommit.
    paneB.press({ position: { x: 900, y: 65 } }, { source: paneSource("pB", "tB") });
    paneB.move(left(140, 300));
    assert.equal(paneB.release({ position: { x: 140, y: 300 } }).outcome, "handed-off");
    const sidebarSeen = [];
    assert.equal(sidebar.consumeHandoff(createFakeCx(), (c) => sidebarSeen.push(c)), false);
    assert.deepEqual(sidebarSeen, []);
    assert.ok(world.shared.get(DRAG_COMMIT_KEY)?.commitId);
    const { fresh } = await consume(dock);
    assert.equal(fresh, true);
    assert.equal(world.shared.get(DRAG_COMMIT_KEY), null);
  });
});
