import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  DOCK_TABS_STORAGE_KEY,
  closeDockTabs,
  moveDockTab,
  normalizeDockTabs,
  openDockTab,
  reconcileDockTabs,
} from "../mods/arbor-dock/core/dock-tabs.js";
import { createDockController } from "../mods/arbor-dock/core/dock-controller.js";

describe("Dock Tabs model", () => {
  const live = new Set(["a", "b", "c", "d"]);
  const none = new Set();

  it("normalizes to unique non-empty ids", () => {
    assert.deepEqual(normalizeDockTabs(["a", " b ", "", "a", 3, null]), ["a", "b"]);
    assert.deepEqual(normalizeDockTabs("a"), []);
  });

  it("appends a visited Session at the end, with no limit", () => {
    const tabs = reconcileDockTabs(["a", "b"], { liveTabIds: live, pinnedTabIds: none, closingTabIds: none, visitedTabId: "d" });
    assert.deepEqual(tabs, ["a", "b", "d"]);
    assert.deepEqual(
      reconcileDockTabs(tabs, { liveTabIds: live, pinnedTabIds: none, closingTabIds: none, visitedTabId: "a" }),
      ["a", "b", "d"],
      "revisiting an open tab never moves it",
    );
  });

  it("drops tabs whose Session ended or got pinned, but not before live state loads", () => {
    const opts = { liveTabIds: new Set(["a"]), pinnedTabIds: new Set(["b"]), closingTabIds: none };
    assert.deepEqual(reconcileDockTabs(["a", "b", "gone"], opts), ["a"]);
    assert.deepEqual(reconcileDockTabs(["a", "gone"], { ...opts, ready: false }), ["a", "gone"]);
  });

  it("opens, closes, and moves tabs", () => {
    assert.deepEqual(openDockTab(["a"], "b"), ["a", "b"]);
    assert.deepEqual(openDockTab(["a", "b"], "a"), ["a", "b"]);
    assert.deepEqual(closeDockTabs(["a", "b", "c"], ["a", "c"]), ["b"]);
    assert.deepEqual(moveDockTab(["a", "b", "c"], "c", "a", "before"), ["c", "a", "b"]);
    assert.deepEqual(moveDockTab(["a", "b", "c"], "a", "c", "after"), ["b", "c", "a"]);
    assert.deepEqual(moveDockTab(["a", "b"], "a", "zz", "after"), ["a", "b"]);
  });
});

describe("Focus Dock — Dock Tabs mode", () => {
  const session = (tabId, focused = false) => ({
    key: tabId,
    tabId,
    spaceId: "sp",
    paneId: `p-${tabId}`,
    address: tabId,
    workspaceKey: "local:/r",
    workspaceName: "r",
    accentKey: "indigo",
    folder: "/r",
    displayPath: "/r",
    machine: null,
    title: `Task ${tabId}`,
    status: "idle",
    focused,
    program: null,
  });
  const makeHost = (storage = new Map(), shared = new Map()) => ({
    storage,
    shared: (k) => shared.get(k),
    setShared: (k, v) => shared.set(k, v),
    run: () => {},
    readStorage: (k) => storage.get(k),
    writeStorage: (k, v) => storage.set(k, v),
  });
  const snap = (ids, focusedId) => ({
    home: "/home/u",
    window: { platform: "macos", titlebar: "none" },
    spaces: [{ id: "sp", name: "r", folder: "/r", active: true, tabs: ids.map((id) => ({ id })) }],
    panes: [],
    arborSettings: { dockRightZone: "tabs" },
    dockContext: { workspaces: [], sessions: ids.map((id) => session(id, id === focusedId)) },
  });
  const tabIds = (vm) => vm.recentItems.map((p) => p.tabId);

  it("keeps every visited Session as a tab in visit order and persists the list", () => {
    const host = makeHost();
    const dock = createDockController(host);
    const all = ["a", "b", "c", "d", "e"];
    for (const id of ["b", "a", "e", "d", "c"]) dock.project(snap(all, id));
    const vm = dock.project(snap(all, "c"));
    assert.deepEqual(tabIds(vm), ["b", "a", "e", "d", "c"], "no recent limit, no reordering on visit");
    assert.equal(vm.dockRightZone, "tabs");
    assert.deepEqual(host.storage.get(DOCK_TABS_STORAGE_KEY), ["b", "a", "e", "d", "c"]);

    const reopened = createDockController(makeHost(host.storage));
    assert.deepEqual(tabIds(reopened.project(snap(all, "c"))), ["b", "a", "e", "d", "c"]);
  });

  it("closing the focused Session's tab keeps it closed until the user visits it again", () => {
    const dock = createDockController(makeHost());
    dock.project(snap(["a", "b"], "a"));
    const vm = dock.project(snap(["a", "b"], "b"));
    dock.dismissPill(vm.recentItems.find((p) => p.tabId === "b"));
    assert.deepEqual(tabIds(dock.project(snap(["a", "b"], "b"))), ["a"]);
    dock.project(snap(["a", "b"], "a"));
    assert.deepEqual(tabIds(dock.project(snap(["a", "b"], "b"))), ["a", "b"]);
  });

  it("drops tabs whose Session ended and keeps stored tabs through a cold start", () => {
    const host = makeHost(new Map([[DOCK_TABS_STORAGE_KEY, ["a", "b"]]]));
    const dock = createDockController(host);
    const cold = { ...snap([], null), spaces: [], dockContext: { workspaces: [], sessions: [] } };
    assert.deepEqual(tabIds(dock.project(cold)), []);
    assert.deepEqual(host.storage.get(DOCK_TABS_STORAGE_KEY), ["a", "b"], "cold start must not wipe tabs");
    assert.deepEqual(tabIds(dock.project(snap(["b", "c"], "c"))), ["b", "c"]);
    assert.deepEqual(host.storage.get(DOCK_TABS_STORAGE_KEY), ["b", "c"]);
  });

  it("reorders tabs by drag", () => {
    const dock = createDockController(makeHost());
    for (const id of ["a", "b", "c"]) dock.project(snap(["a", "b", "c"], id));
    dock.moveTab("c", "a", "before");
    assert.deepEqual(tabIds(dock.project(snap(["a", "b", "c"], "c"))), ["c", "a", "b"]);
  });

  it("wires tab reorder drag and Dock Tab / Unpin × tooltips in the dock view", () => {
    const src = (f) => readFileSync(new URL(`../mods/arbor-dock/${f}`, import.meta.url), "utf8");
    assert.match(src("main.js"), /onTabMove: \(item, e, moveCx\) => trackTabDropTarget\(this, item, e, moveCx\)/);
    const pill = src("pill-view.js");
    assert.match(pill, /dock\.action\.closeTab/);
    assert.match(pill, /dock\.action\.unpinSession/);
    assert.doesNotMatch(pill, /dock\.action\.dismiss/);
    assert.doesNotMatch(pill, /dock\.action\.closeSession/);
  });
});
