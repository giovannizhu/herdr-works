import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  DOCK_COMMAND_KEY,
  DOCK_COMMAND_TTL_MS,
  dockCloseLabelKey,
  dockCloseTabIds,
  dockSessionMenuHeight,
  dockSessionMenuRows,
  isFreshDockCommand,
  makeDockCommand,
} from "../mods/arbor-sidebar/core/dock-menu.js";
import { sessionMenuHeight, sessionMenuRows } from "../mods/arbor-sidebar/core/session-menu.js";
import { createDockController } from "../mods/arbor-dock/core/dock-controller.js";

const src = (p) => readFileSync(new URL(`../mods/${p}`, import.meta.url), "utf8");

describe("Dock Session menu model", () => {
  it("shows Pin, the close rows, Peek · Copy · Restart, and Close session last", () => {
    const sep = "separator";
    assert.deepEqual(dockSessionMenuRows({ zone: "recent" }), [
      "dock-pin", sep,
      "dock-close", "dock-close-others", "dock-close-right", "dock-close-all", sep,
      "peek", "copy", "restart", sep,
      "end-session",
    ]);
    assert.deepEqual(dockSessionMenuRows({ zone: "pinned" }).slice(0, 4), ["dock-pin", sep, "dock-close-all", sep]);
    const target = { origin: "dock", dock: { zone: "recent" } };
    assert.deepEqual(sessionMenuRows(target), dockSessionMenuRows(target.dock));
    assert.equal(sessionMenuHeight(target), dockSessionMenuHeight(target.dock));
    // 9 rows × 30 + 3 separators × 9 + 11 gaps × 2 + 2 × 6 padding
    assert.equal(dockSessionMenuHeight({ zone: "recent" }), 270 + 27 + 22 + 12);
  });

  it("resolves which tabs each close row acts on", () => {
    const dock = { tabIds: ["a", "b", "c", "d"] };
    assert.deepEqual(dockCloseTabIds("dock-close", "b", dock), ["b"]);
    assert.deepEqual(dockCloseTabIds("dock-close-others", "b", dock), ["a", "c", "d"]);
    assert.deepEqual(dockCloseTabIds("dock-close-right", "b", dock), ["c", "d"]);
    assert.deepEqual(dockCloseTabIds("dock-close-right", "d", dock), []);
    assert.deepEqual(dockCloseTabIds("dock-close-all", "pinned-x", dock), ["a", "b", "c", "d"]);
    assert.deepEqual(dockCloseTabIds("dock-close-others", "pinned-x", dock), []);
  });

  it("labels close rows Close… in Dock Tabs mode and Dismiss… in Recent mode", () => {
    assert.equal(dockCloseLabelKey("dock-close-right", "tabs"), "menu.dock.closeRight");
    assert.equal(dockCloseLabelKey("dock-close-right", "recent"), "menu.dock.dismissRight");
    assert.equal(dockCloseLabelKey("dock-close-all", "recent"), "menu.dock.dismissAll");
  });

  it("accepts each fresh command once and drops stale or malformed ones", () => {
    const cmd = makeDockCommand("close", { tabIds: ["a"] }, 1000);
    assert.equal(isFreshDockCommand(cmd, null, 1500), true);
    assert.equal(isFreshDockCommand(cmd, cmd.id, 1500), false);
    assert.equal(isFreshDockCommand(cmd, null, 1000 + DOCK_COMMAND_TTL_MS + 1), false);
    assert.equal(isFreshDockCommand({ ...cmd, action: "rm -rf" }, null, 1500), false);
    assert.equal(isFreshDockCommand(null), false);
  });
});

describe("Focus Dock — pill right-click menu", () => {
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
    program: { key: "claude", name: "Claude" },
  });
  const makeHost = () => {
    const shared = new Map();
    const calls = { run: [], overlays: [] };
    return {
      calls,
      shared: (k) => shared.get(k),
      setShared: (k, v) => shared.set(k, v),
      run: (cmd, args) => calls.run.push({ cmd, args }),
      openOverlay: (spec) => calls.overlays.push(spec),
      readStorage: () => undefined,
      writeStorage: () => {},
    };
  };
  const snap = (ids, focusedId, rightZone = "tabs") => ({
    home: "/home/u",
    window: { platform: "macos", titlebar: "none" },
    spaces: [{ id: "sp", name: "r", folder: "/r", active: true, tabs: ids.map((id) => ({ id })) }],
    panes: [],
    arborSettings: { dockRightZone: rightZone },
    dockContext: { workspaces: [], sessions: ids.map((id) => session(id, id === focusedId)) },
  });
  const tabIds = (vm) => vm.recentItems.map((p) => p.tabId);
  const visitAll = (dock, ids, rightZone) => {
    let vm;
    for (const id of ids) vm = dock.project(snap(ids, id, rightZone));
    return vm;
  };

  it("opens the dock Session menu in arbor-sidebar with the right zone's tabs", () => {
    const host = makeHost();
    const dock = createDockController(host);
    const vm = visitAll(dock, ["a", "b", "c"]);
    const pill = vm.recentItems.find((p) => p.tabId === "b");
    assert.equal(dock.openPillMenu(pill, { at: { x: 5, y: 6 }, recentTabIds: tabIds(vm) }), true);
    const spec = host.calls.overlays[0];
    assert.equal(spec.mod, "arbor-sidebar");
    assert.equal(spec.props.overlayMode, "session-menu");
    assert.deepEqual(spec.at, { x: 5, y: 6 });
    const target = spec.props.sessionTarget;
    assert.equal(target.origin, "dock");
    assert.deepEqual(target.dock, { zone: "recent", mode: "tabs", tabIds: ["a", "b", "c"] });
    assert.equal(target.tabId, "b");
    assert.equal(spec.height, sessionMenuHeight(target), "the popup height matches what the sidebar renders");
  });

  it("closes other tabs and tabs to the right without ending any Session", () => {
    const dock = createDockController(makeHost());
    const ids = ["a", "b", "c", "d"];
    visitAll(dock, ids);
    dock.applyDockCommand(makeDockCommand("close", { tabIds: ["c", "d"] }));
    assert.deepEqual(tabIds(dock.project(snap(ids, "b"))), ["a", "b"]);
    dock.applyDockCommand(makeDockCommand("close", { tabIds: ["a"] }));
    assert.deepEqual(tabIds(dock.project(snap(ids, "b"))), ["b"]);
  });

  it("normalizes legacy dockRightZone='recent' to Dock Tabs mode and closes tabs cleanly", () => {
    const dock = createDockController(makeHost());
    const ids = ["a", "b", "c"];
    const vm = visitAll(dock, ids, "recent");
    assert.equal(vm.dockRightZone, "tabs");
    dock.applyDockCommand(makeDockCommand("close", { tabIds: ["a", "b"] }));
    assert.deepEqual(tabIds(dock.project(snap(ids, "c", "recent"))), ["c"]);
  });

  it("pins and ends Sessions through dock commands", () => {
    const host = makeHost();
    const dock = createDockController(host);
    const ids = ["a", "b"];
    const vm = visitAll(dock, ids);
    const pill = vm.recentItems.find((p) => p.tabId === "a");
    dock.applyDockCommand(makeDockCommand("toggle-pin", { tabId: "a", pin: { tabId: "a", spaceId: "sp", title: "Task a" } }));
    const pinned = dock.project(snap(ids, "b"));
    assert.deepEqual(pinned.pinnedItems.map((p) => p.tabId), ["a"]);
    assert.equal(tabIds(pinned).includes("a"), false);
    assert.ok(pill);

    dock.applyDockCommand(makeDockCommand("end-session", { tabId: "b" }));
    assert.deepEqual(host.calls.run, [{ cmd: "tab.close", args: { id: "b" } }]);
  });

  it("opens the Workspace menu for Workspace and Branch Group pills", () => {
    const host = makeHost();
    const dock = createDockController(host);
    dock.openPillMenu({ kind: "workspace", key: "local:/r", label: "r", folder: "/r", primarySpaceId: "sp" });
    const props = host.calls.overlays[0].props;
    assert.equal(props.overlayMode, "workspace-menu");
    assert.equal(props.workspaceKey, "local:/r");
    assert.deepEqual(props.spaceIds, ["sp"]);
    assert.equal(props.dormant, false);
  });

  it("routes dock commands through shared herdr-works.arbor.dockCommand", () => {
    assert.equal(DOCK_COMMAND_KEY, "herdr-works.arbor.dockCommand");
    assert.match(src("arbor-sidebar/session-menu-view.js"), /herdr\.setShared\?\.\(DOCK_COMMAND_KEY, makeDockCommand\(action, payload\)\)/);
    assert.match(src("arbor-dock/main.js"), /consumeDockMenuCommand\(this, cx\)/);
    assert.match(src("arbor-dock/drop-preview.js"), /view\.controller\?\.applyDockCommand\(cmd\)/);
  });
});
