import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  PINS_SHARED_KEY,
  createPinStore,
  describePinZone,
  normalizePinList,
  pinId,
  pinRanks,
  sortPinnedFirst,
} from "../mods/arbor-sidebar/core/pin-store.js";
import { createDockController } from "../mods/arbor-dock/core/dock-controller.js";

const arborDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ids = (list) => list.map((p) => pinId(p.kind, p.key));
const ws = (key) => ({ kind: "workspace", key });
const sess = (key, workspaceKey = "w1") => ({ kind: "session", key, workspaceKey });
const bg = (key) => ({ kind: "branch-group", key, workspaceKey: "w1", folder: `/r/${key}`, branch: key });

/** One window: a shared map plus any number of Pin Stores over it (sidebar, dock, overlay). */
function makeWindow(initial) {
  const shared = new Map();
  if (initial !== undefined) shared.set(PINS_SHARED_KEY, initial);
  const writes = [];
  const store = (opts = {}) =>
    createPinStore({
      readShared: () => shared.get(PINS_SHARED_KEY),
      setShared: (v) => {
        writes.push(v);
        shared.set(PINS_SHARED_KEY, v);
      },
      ...opts,
    });
  return { shared, writes, store, live: () => ids(normalizePinList(shared.get(PINS_SHARED_KEY))) };
}

describe("Pin Store (ADR 0009, ADR 0011)", () => {
  it("pins, unpins, and toggles Workspaces, Branch Groups, and Sessions from rows, pills, or entries", () => {
    const w = makeWindow();
    const pins = w.store();
    assert.deepEqual(pins.read(), []);
    assert.equal(pins.apply({ type: "toggle", item: { kind: "workspace", workspaceKey: "w1" } }).pinned, true);
    // A sidebar Session row carries agentAddress; a dock pill carries label.
    pins.apply({ type: "toggle", item: { kind: "session", tabId: "t1", agentAddress: "a1", title: "Fix" } });
    pins.apply({ type: "pin", item: { kind: "session", key: "t2", label: "Pill" } });
    pins.apply({ type: "pin", item: bg("feat") });
    assert.deepEqual(w.live(), ["workspace:w1", "session:t1", "session:t2", "branch-group:feat"]);
    assert.equal(pins.read()[1].address, "a1");
    assert.equal(pins.read()[2].title, "Pill");
    assert.equal(pins.has("session", "t2"), true);
    const res = pins.apply({ type: "toggle", item: { kind: "session", key: "t1" } });
    assert.equal(res.pinned, false);
    assert.equal(res.changed, true);
    pins.apply({ type: "unpin", kind: "branch-group", key: "feat" });
    assert.deepEqual(w.live(), ["workspace:w1", "session:t2"]);
    assert.equal(pins.apply({ type: "unpin", kind: "session", key: "nope" }).changed, false);
  });

  it("refuses new pins its canPin port rejects, but still unpins them", () => {
    const w = makeWindow([ws("archived")]);
    const pins = w.store({ canPin: (e) => e.key !== "archived" });
    assert.equal(pins.apply({ type: "toggle", item: ws("archived") }).pinned, false, "unpinning is always allowed");
    assert.equal(pins.apply({ type: "toggle", item: ws("archived") }).changed, false);
    assert.equal(pins.apply({ type: "pin", item: ws("archived"), slot: 0 }).changed, false);
    assert.deepEqual(w.live(), []);
  });

  it("inserts at a raw Pin Slot and moves an already pinned item to one", () => {
    const w = makeWindow([ws("a"), { kind: "session", key: "t1", tabId: "t1" }, ws("b")]);
    const pins = w.store();
    pins.apply({ type: "pin", item: { kind: "session", key: "new" }, slot: 1 });
    assert.deepEqual(w.live(), ["workspace:a", "session:new", "session:t1", "workspace:b"]);
    pins.apply({ type: "pin", item: { kind: "session", key: "t1", title: "Fresh" }, slot: 4 });
    assert.deepEqual(w.live(), ["workspace:a", "session:new", "workspace:b", "session:t1"]);
    assert.equal(pins.read()[3].title, "Fresh");
    pins.apply({ type: "pin", item: { kind: "session", key: "t1" }, slot: 0 });
    assert.deepEqual(w.live(), ["session:t1", "workspace:a", "session:new", "workspace:b"]);
    pins.apply({ type: "pin", item: ws("end") });
    assert.equal(w.live().at(-1), "workspace:end");
  });

  it("moves the pin at an index to a raw Pin Slot, ignoring no-op slots", () => {
    const w = makeWindow([ws("a"), ws("b"), ws("c")]);
    const pins = w.store();
    assert.equal(pins.apply({ type: "moveToSlot", from: 0, slot: 1 }).changed, false);
    assert.equal(pins.apply({ type: "moveToSlot", from: 9, slot: 0 }).changed, false);
    pins.apply({ type: "moveToSlot", from: 2, slot: 0 });
    assert.deepEqual(w.live(), ["workspace:c", "workspace:a", "workspace:b"]);
    pins.apply({ type: "moveToSlot", from: 0, slot: 3 });
    assert.deepEqual(w.live(), ["workspace:a", "workspace:b", "workspace:c"]);
  });

  it("hands a merged Session's pin slot to the survivor, or drops the duplicate when both were pinned", () => {
    const w = makeWindow([ws("a"), { kind: "session", key: "src" }, ws("b")]);
    const pins = w.store();
    pins.apply({ type: "reconcileMerge", sourceTabId: "src", target: { tabId: "tgt", paneId: "p", title: "T" } });
    assert.deepEqual(w.live(), ["workspace:a", "session:tgt", "workspace:b"]);
    assert.equal(pins.read()[1].paneId, "p");
    const w2 = makeWindow([{ kind: "session", key: "src" }, ws("a"), { kind: "session", key: "tgt" }]);
    w2.store().apply({ type: "reconcileMerge", sourceTabId: "src", target: { tabId: "tgt" } });
    assert.deepEqual(w2.live(), ["workspace:a", "session:tgt"]);
    const w3 = makeWindow([ws("a")]);
    assert.equal(w3.store().apply({ type: "reconcileMerge", sourceTabId: "x", target: { tabId: "y" } }).changed, false);
  });

  it("forgets a Workspace together with every pin inside it", () => {
    const w = makeWindow([ws("w1"), sess("t1", "w1"), bg("feat"), sess("t2", "w2"), ws("w2")]);
    w.store().apply({ type: "forgetWorkspace", workspaceKey: "w1" });
    assert.deepEqual(w.live(), ["session:t2", "workspace:w2"]);
  });

  it("is the single writer: compare-before-write, and every store in the window sees one list", () => {
    const w = makeWindow([ws("a")]);
    const sidebar = w.store();
    const dock = w.store();
    sidebar.read();
    dock.apply({ type: "pin", item: ws("a"), slot: 0 });
    assert.equal(w.writes.length, 0, "a no-op op never writes");
    dock.apply({ type: "pin", item: ws("b") });
    assert.equal(w.writes.length, 1);
    assert.deepEqual(ids(sidebar.read()), ["workspace:a", "workspace:b"]);
    const events = [];
    const off = sidebar.subscribe((e) => events.push(e));
    sidebar.apply({ type: "unpin", kind: "workspace", key: "a" });
    sidebar.apply({ type: "unpin", kind: "workspace", key: "a" });
    off();
    sidebar.apply({ type: "pin", item: ws("c") });
    assert.deepEqual(events.map((e) => [e.op.type, e.changed]), [["unpin", true], ["unpin", false]]);
    assert.equal(w.writes.length, 3);
  });

  it("persists every change, including other regions' changes, but never before the live list exists", () => {
    const w = makeWindow();
    const saved = [];
    const sidebar = w.store({ persist: (list) => saved.push(ids(list)) });
    assert.deepEqual(sidebar.read(), []);
    assert.equal(saved.length, 0, "an absent live list must not clobber the durable one");
    sidebar.apply({ type: "hydrate", pins: [ws("disk")] });
    assert.deepEqual(saved, [["workspace:disk"]]);
    const dock = w.store();
    dock.apply({ type: "pin", item: sess("t1") });
    sidebar.read();
    sidebar.read();
    assert.deepEqual(saved, [["workspace:disk"], ["workspace:disk", "session:t1"]]);
  });

  it("round-trips through the durable store: hydrate merges disk pins after the live ones", () => {
    const w = makeWindow([sess("live"), ws("both")]);
    const disk = [];
    const sidebar = w.store({ persist: (list) => disk.splice(0, disk.length, ...list) });
    sidebar.apply({ type: "hydrate", pins: [ws("both"), bg("feat")] });
    assert.deepEqual(ids(disk), ["session:live", "workspace:both", "branch-group:feat"]);
    // Next launch: a fresh window hydrates from what was persisted.
    const next = makeWindow();
    next.store().apply({ type: "hydrate", pins: disk });
    assert.deepEqual(next.live(), ["session:live", "workspace:both", "branch-group:feat"]);
  });

  it("migrates the dock's legacy localStorage copy once, then clears it and never writes it", () => {
    let legacy = [ws("old"), sess("t-old")];
    const legacyPort = { read: () => legacy, clear: () => (legacy = undefined) };
    const w = makeWindow([ws("live")]);
    const dock = w.store({ legacy: legacyPort });
    assert.deepEqual(ids(dock.read()), ["workspace:live", "workspace:old", "session:t-old"]);
    assert.equal(legacy, undefined);
    dock.apply({ type: "unpin", kind: "workspace", key: "old" });
    assert.equal(legacy, undefined, "the legacy copy is never written again");
    const w2 = makeWindow();
    let empty = null;
    const quiet = w2.store({ legacy: { read: () => empty, clear: () => (empty = "cleared") } });
    assert.deepEqual(quiet.read(), []);
    assert.equal(w2.writes.length, 0);
  });

  it("normalizes all three pin kinds and drops duplicates and junk", () => {
    const list = normalizePinList([
      ws("w1"),
      { kind: "branch-group", key: " w1#/r/feat ", workspaceKey: "w1", folder: "/r/feat", branch: "feat", machine: "" },
      sess("t1"),
      ws("w1"),
      { kind: "folder", key: "x" },
      null,
    ]);
    assert.deepEqual(ids(list), ["workspace:w1", "branch-group:w1#/r/feat", "session:t1"]);
    assert.deepEqual(list[1], {
      kind: "branch-group",
      key: "w1#/r/feat",
      workspaceKey: "w1",
      folder: "/r/feat",
      branch: "feat",
      machine: null,
    });
    assert.equal(list[2].tabId, "t1");
  });

  it("lifts pinned children to the top of their parent in pin order, never by activity", () => {
    const ranks = pinRanks([sess("c"), ws("other"), sess("a")]);
    const rows = [
      { key: "a", t: 1 },
      { key: "b", t: 9 },
      { key: "c", t: 2 },
      { key: "d", t: 5 },
    ];
    const sorted = sortPinnedFirst(rows, ranks, () => "session", (r) => r.key, (x, y) => y.t - x.t);
    assert.deepEqual(sorted.map((r) => r.key), ["c", "a", "b", "d"]);
  });

  it("describes each row's pin zone with the parent's pinned sibling ids", () => {
    const ranks = pinRanks([sess("a"), sess("b")]);
    const zone = describePinZone("w1", [sess("a"), sess("b"), sess("c"), sess("d")], ranks);
    assert.deepEqual(
      zone.map((z) => [z.key, z.pinned, z.firstUnpinned]),
      [["a", true, false], ["b", true, false], ["c", false, true], ["d", false, false]],
    );
    assert.deepEqual(zone[2].pinnedSiblingIds, ["session:a", "session:b"]);
  });

  describe("dropInParent (sidebar drags, ADR 0009)", () => {
    const pins = [sess("a"), ws("elsewhere"), sess("b")];
    const zone = describePinZone("w1", [sess("a"), sess("b"), sess("c"), sess("d")], pinRanks(pins));
    const [za, zb, zc, zd] = zone;
    const drop = (list, item, itemParentKey, target, place) => {
      const w = makeWindow(list);
      const res = w.store().apply({ type: "dropInParent", item, itemParentKey, target, place });
      return res.changed ? w.live() : null;
    };

    it("reorders inside the pinned zone, keeping other parents' pins in place", () => {
      assert.deepEqual(drop(pins, sess("b"), "w1", za, "before"), ["session:b", "session:a", "workspace:elsewhere"]);
    });

    it("pins an unpinned row dropped onto the pinned zone", () => {
      assert.deepEqual(drop(pins, sess("d"), "w1", za, "after"), ["session:a", "session:d", "workspace:elsewhere", "session:b"]);
    });

    it("pins at the end of the parent's pinned zone when dropped before the first unpinned row", () => {
      assert.deepEqual(drop(pins, sess("d"), "w1", zc, "before"), ["session:a", "workspace:elsewhere", "session:b", "session:d"]);
    });

    it("pins the first row of a parent with no pins yet", () => {
      const fresh = describePinZone("w2", [sess("x", "w2"), sess("y", "w2")], pinRanks(pins));
      assert.deepEqual(drop(pins, sess("y", "w2"), "w2", fresh[0], "before"), [...ids(pins), "session:y"]);
    });

    it("unpins a pinned row dragged into the unpinned zone", () => {
      assert.deepEqual(drop(pins, sess("a"), "w1", zd, "before"), ["workspace:elsewhere", "session:b"]);
    });

    it("changes nothing for no-op drops, unpinned-zone shuffles, and cross-parent drags", () => {
      assert.equal(drop(pins, sess("b"), "w1", zc, "before"), null);
      assert.equal(drop(pins, sess("a"), "w1", zb, "before"), null);
      assert.equal(drop(pins, sess("c"), "w1", zd, "after"), null);
      assert.equal(drop(pins, sess("a"), "w1", za, "after"), null);
      assert.equal(drop(pins, sess("q", "w9"), "w9", za, "before"), null);
    });

    it("pins Branch Groups and Workspaces the same way", () => {
      const groups = describePinZone("w1", [bg("main"), bg("feat")], pinRanks([]));
      assert.deepEqual(drop([], bg("feat"), "w1", groups[0], "before"), ["branch-group:feat"]);
      const dirs = describePinZone("dir:/r", [ws("a"), ws("b")], pinRanks([]));
      assert.deepEqual(drop([], ws("b"), "dir:/r", dirs[0], "before"), ["workspace:b"]);
    });
  });
});

describe("Dock controller over the Pin Store", () => {
  function makeDock(storage = new Map()) {
    const w = makeWindow();
    const dock = createDockController({
      run: () => {},
      shared: (k) => w.shared.get(k),
      setShared: (k, v) => w.shared.set(k, v),
      readStorage: (k) => storage.get(k),
      writeStorage: (k, v) => storage.set(k, v),
    });
    return { w, dock, storage };
  }

  it("exposes the store as its only pin interface and never writes localStorage pins", () => {
    const storage = new Map([["arbor.pins", [ws("old")]]]);
    const { w, dock } = makeDock(storage);
    for (const gone of ["unpin", "reorderPin", "movePinToSlot", "pinItemAtSlot", "promoteRecentToPin", "togglePillPin", "reconcilePinsAfterMerge"]) {
      assert.equal(dock[gone], undefined, `${gone} is replaced by dock.pins.apply`);
    }
    assert.deepEqual(ids(dock.pins.read()), ["workspace:old"], "the legacy copy migrates into the live list");
    assert.equal(storage.get("arbor.pins"), null);
    dock.pins.apply({ type: "pin", item: { kind: "session", tabId: "t1", label: "One" }, slot: 0 });
    assert.deepEqual(w.live(), ["session:t1", "workspace:old"]);
    assert.equal(storage.get("arbor.pins"), null, "the dock persists nothing; the sidebar owns the registry");
  });

  it("keeps an unpinned Session as a Dock Tab unless the Session is ending", () => {
    const { dock, storage } = makeDock();
    dock.pins.apply({ type: "pin", item: { kind: "session", tabId: "t1" } });
    dock.pins.apply({ type: "pin", item: { kind: "session", tabId: "t2" } });
    dock.pins.apply({ type: "unpin", kind: "session", key: "t1" });
    assert.deepEqual(storage.get("arbor.dockTabs"), ["t1"]);
    dock.pins.apply({ type: "unpin", kind: "session", key: "t2", reopenAsTab: false });
    assert.deepEqual(storage.get("arbor.dockTabs"), ["t1"]);
    assert.deepEqual(dock.pins.read(), []);
  });
});

describe("Sidebar pin drag (ADR 0009)", async () => {
  const { pinDragItem, placeInBounds, pointInBounds } = await import("../mods/arbor-sidebar/core/pin-drag.js");
  const zone = { parentKey: "w1", kind: "session", key: "t1", pinned: false, firstUnpinned: true, pinnedSiblingIds: [] };

  it("builds the pin entry and parent a Session, Branch Group, or Workspace row drags with", () => {
    assert.deepEqual(
      pinDragItem("session", { tabId: "t1", spaceId: "sp", paneId: "p", workspaceKey: "w1", agentAddress: "a1", title: "Fix", pinZone: zone }),
      {
        parentKey: "w1",
        entry: { kind: "session", key: "t1", tabId: "t1", spaceId: "sp", paneId: "p", workspaceKey: "w1", address: "a1", title: "Fix" },
      },
    );
    assert.deepEqual(
      pinDragItem("branch-group", { key: "w1#/r/feat", workspaceKey: "w1", folder: "/r/feat", branch: "feat", machine: null, pinZone: { parentKey: "w1" } }).entry,
      { kind: "branch-group", key: "w1#/r/feat", workspaceKey: "w1", folder: "/r/feat", branch: "feat", machine: null },
    );
    assert.deepEqual(pinDragItem("workspace", { key: "w1", pinZone: { parentKey: "local:/r" } }), {
      parentKey: "local:/r",
      entry: { kind: "workspace", key: "w1" },
    });
    assert.equal(pinDragItem("workspace", { key: "w1" }), null);
    assert.equal(pinDragItem("child-terminal", { key: "x", pinZone: zone }), null);
  });

  it("lands before in a row's upper half and after in its lower half, and checks containment", () => {
    const b = { x: 10, y: 100, width: 200, height: 28 };
    assert.equal(placeInBounds({ x: 50, y: 105 }, b), "before");
    assert.equal(placeInBounds({ x: 50, y: 120 }, b), "after");
    assert.equal(placeInBounds({ x: 50, y: 120 }, { ...b, height: 0 }), null);
    assert.equal(pointInBounds({ x: 50, y: 120 }, b), true);
    assert.equal(pointInBounds({ x: 50, y: 140 }, b), false);
    assert.equal(pointInBounds({ x: 50, y: 120 }, null), false);
  });

  it("wires pin drags on Session, Branch Group, and Workspace rows and commits them before any cross-region drop", () => {
    const src = (f) => fs.readFileSync(path.join(arborDir, "mods", "arbor-sidebar", f), "utf8");
    const rows = src("session-rows.js");
    assert.match(rows, /pin: pinDragItem\("session", session\)/);
    assert.match(rows, /attachPinDropTarget\(mainRowBase, t, view, sessionRowKey, session\.pinZone, \{ inset/);
    const tree = src("sidebar-tree.js");
    assert.match(tree, /pin: pinDragItem\("branch-group", bg\)/);
    assert.equal((tree.match(/pin: pinDragItem\("workspace", ws\)/g) ?? []).length, 2);
    assert.match(tree, /branchGroup: \{ key: bg\.key, branch: bg\.branch \}/);
    const drag = src("sidebar-drag.js");
    const up = drag.slice(drag.indexOf("export function handleSidebarMouseUp"));
    // The Drag Runtime asks `localDrop` before it commits or hands off (see arbor-drag-runtime.test.js).
    assert.match(up, /localDrop: \(state\) => commitPinDrop\(view, state\.meta, e\?\.position\)/, "pin drop must win over detach");
  });
});
