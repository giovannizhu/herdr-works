import { describe, it } from "node:test";
import assert from "node:assert/strict";

import {
  DOCK_NAV_CLUSTER_METRICS,
  HISTORY_POPUP_MAX_ITEMS,
  MAX_HISTORY_ENTRIES,
  buildHistoryMenuOverlaySpec,
  buildMruDialogOverlaySpec,
  buildMruEntries,
  createDockHistory,
  estimateHistoryMenuHeight,
  formatNavButtonTooltip,
  formatNavShortcut,
  mruKeyBindings,
  parseDockCommand,
  resolveMruInitialIndex,
  resolveMruKeyAction,
  resolvePreviewHighlightPillId,
  resolvePreviewHistoryTabId,
  stepMruSelection,
} from "../mods/arbor-dock/core/dock-history.js";

describe("createDockHistory — linear Back/Forward stack & strict MRU", () => {
  it("records visits, deduplicates consecutive entries, truncates forward history on new visit, and caps at 50", () => {
    const h = createDockHistory();
    assert.deepEqual(h.snapshot(), { history: [], historyIndex: -1, mru: [] });
    assert.equal(h.backTarget(), null);
    assert.equal(h.forwardTarget(), null);
    assert.equal(h.previousMruTarget(), null);

    h.recordVisit("t1");
    h.recordVisit("t1"); // consecutive duplicate collapsed
    h.recordVisit("t2");
    h.recordVisit("t3");
    assert.deepEqual(h.snapshot(), {
      history: ["t1", "t2", "t3"],
      historyIndex: 2,
      mru: ["t3", "t2", "t1"],
    });
    assert.equal(h.backTarget(), "t2");
    assert.equal(h.forwardTarget(), null);
    assert.equal(h.previousMruTarget("t3"), "t2");

    // Step back twice without pushing history
    assert.equal(h.stepBack(), "t2");
    assert.deepEqual(h.snapshot(), {
      history: ["t1", "t2", "t3"],
      historyIndex: 1,
      mru: ["t2", "t3", "t1"],
    });
    assert.equal(h.backTarget(), "t1");
    assert.equal(h.forwardTarget(), "t3");

    assert.equal(h.stepBack(), "t1");
    assert.equal(h.backTarget(), null);
    assert.equal(h.forwardTarget(), "t2");
    assert.equal(h.stepBack(), null);

    // Step forward once to t2, then visit t4 -> truncates t3
    assert.equal(h.stepForward(), "t2");
    assert.equal(h.forwardTarget(), "t3");
    h.recordVisit("t4");
    assert.deepEqual(h.snapshot(), {
      history: ["t1", "t2", "t4"],
      historyIndex: 2,
      mru: ["t4", "t2", "t1", "t3"],
    });
    assert.equal(h.forwardTarget(), null);

    // Cap at MAX_HISTORY_ENTRIES (50)
    const capped = createDockHistory();
    for (let i = 1; i <= 60; i += 1) {
      capped.recordVisit(`tab-${i}`);
    }
    const snap = capped.snapshot();
    assert.equal(snap.history.length, MAX_HISTORY_ENTRIES);
    assert.equal(snap.history[0], "tab-11");
    assert.equal(snap.history[49], "tab-60");
    assert.equal(snap.historyIndex, 49);
  });

  it("prunes ended Sessions cleanly, collapses newly adjacent duplicates, clamps historyIndex, and never lands on dead targets", () => {
    const h = createDockHistory();
    for (const id of ["a", "b", "c", "b", "d"]) {
      h.recordVisit(id);
    }
    // Step back to "c" (index 2)
    h.stepBack(); // d -> b (index 3)
    h.stepBack(); // b -> c (index 2)
    assert.equal(h.snapshot().historyIndex, 2);

    // "c" ends -> ["a", "b", "b", "d"] collapses to ["a", "b", "d"] with cursor clamped to "b" (index 1)
    h.prune(["a", "b", "d"]);
    assert.deepEqual(h.snapshot().history, ["a", "b", "d"]);
    assert.equal(h.snapshot().historyIndex, 1);
    assert.equal(h.backTarget(), "a");
    assert.equal(h.forwardTarget(), "d");
    assert.ok(!h.snapshot().mru.includes("c"));

    // Prune cursor at 0 when head dies -> clamps to 0 on surviving tail
    const h2 = createDockHistory();
    h2.recordVisit("x");
    h2.recordVisit("y");
    h2.recordVisit("z");
    h2.stepBack();
    h2.stepBack(); // index 0 ("x")
    h2.prune(["y", "z"]);
    assert.deepEqual(h2.snapshot().history, ["y", "z"]);
    assert.equal(h2.snapshot().historyIndex, 0);
    assert.equal(h2.backTarget(), null);
    assert.equal(h2.forwardTarget(), "z");

    // Prune all -> empty stack, historyIndex -1
    h2.prune([]);
    assert.deepEqual(h2.snapshot(), { history: [], historyIndex: -1, mru: [] });

    // Live filter on backTarget / forwardTarget / previousMruTarget skips dead targets even before prune()
    const h3 = createDockHistory();
    h3.recordVisit("s1");
    h3.recordVisit("s2");
    h3.recordVisit("s3");
    assert.equal(h3.backTarget(new Set(["s1", "s3"])), "s1");
    assert.equal(h3.previousMruTarget("s3", new Set(["s1", "s3"])), "s1");
    assert.equal(h3.stepBack(new Set(["s1", "s3"])), "s1");
    assert.equal(h3.forwardTarget(new Set(["s1", "s3"])), "s3");
  });

  it("supports strict A <-> B ping-pong via previousMruTarget + recordVisit", () => {
    const h = createDockHistory();
    h.recordVisit("alpha");
    h.recordVisit("beta");
    h.recordVisit("gamma");
    // MRU: [gamma, beta, alpha]
    const first = h.previousMruTarget("gamma");
    assert.equal(first, "beta");
    h.recordVisit(first, { pushHistory: true });
    // MRU: [beta, gamma, alpha]
    const second = h.previousMruTarget("beta");
    assert.equal(second, "gamma");
    h.recordVisit(second, { pushHistory: true });
    // MRU: [gamma, beta, alpha]
    assert.equal(h.previousMruTarget("gamma"), "beta");
  });
});

import {
  SHARED_KEYS,
  createDockController,
} from "../mods/arbor-dock/core/dock-controller.js";
import { createDockLayout } from "../mods/arbor-dock/core/dock-layout.js";

function makeDockHost(initialShared = {}) {
  const sharedMap = new Map(Object.entries(initialShared));
  const runs = [];
  const overlays = [];
  const storage = new Map();
  return {
    sharedMap,
    runs,
    overlays,
    host: {
      run: (cmd, args) => runs.push({ cmd, args }),
      openOverlay: (spec) => {
        overlays.push(spec);
        return `ov-${overlays.length}`;
      },
      shared: (key) => sharedMap.get(key),
      setShared: (key, val) => sharedMap.set(key, val),
      readStorage: (key) => storage.get(key),
      writeStorage: (key, val) => storage.set(key, val),
    },
  };
}

function makeDockContext(activeTabId, overrides = {}) {
  const sessions = overrides.sessions ?? [
    {
      key: "tab-a",
      tabId: "tab-a",
      spaceId: "sp-local",
      paneId: "p-a",
      address: "t1",
      workspaceKey: "local:/work/api",
      workspaceName: "api",
      branch: "main",
      folder: "/work/api",
      machine: null,
      title: "API Server",
      status: "working",
      focused: activeTabId === "tab-a",
      accentKey: "indigo",
      program: { key: "claude", name: "Claude Code", icon: "icons/claude.svg", tint: true },
    },
    {
      key: "tab-b",
      tabId: "tab-b",
      spaceId: "vps/sp-remote",
      paneId: "vps/p-b",
      address: "vps/t2",
      workspaceKey: "vps:/srv/web",
      workspaceName: "web",
      branch: "feat/nav",
      folder: "/srv/web",
      machine: "vps",
      title: "Remote Build",
      status: "blocked",
      focused: activeTabId === "tab-b",
      accentKey: "emerald",
      program: { key: "codex", name: "Codex", icon: "icons/codex.svg", tint: true },
    },
    {
      key: "tab-c",
      tabId: "tab-c",
      spaceId: "sp-local",
      paneId: "p-c",
      address: "t3",
      workspaceKey: "local:/work/api",
      workspaceName: "api",
      branch: "main",
      folder: "/work/api",
      machine: null,
      title: "Tests",
      status: "done",
      focused: activeTabId === "tab-c",
      accentKey: "indigo",
      program: { key: "shell", name: "zsh", icon: null, tint: true },
    },
  ];
  return {
    workspaces: [
      {
        key: "local:/work/api",
        name: "api",
        folder: "/work/api",
        machine: null,
        dormant: false,
        active: activeTabId === "tab-a" || activeTabId === "tab-c",
        accentKey: "indigo",
        primarySpaceId: "sp-local",
        latestSession: { tabId: "tab-a", paneId: "p-a", spaceId: "sp-local" },
      },
      {
        key: "vps:/srv/web",
        name: "web",
        folder: "/srv/web",
        machine: "vps",
        dormant: false,
        active: activeTabId === "tab-b",
        accentKey: "emerald",
        primarySpaceId: "vps/sp-remote",
        latestSession: { tabId: "tab-b", paneId: "vps/p-b", spaceId: "vps/sp-remote" },
      },
    ],
    sessions,
  };
}

describe("dock-history helpers — hover preview, MRU model, popup height, and key actions", () => {
  it("resolves previewHistoryTabId and highlights matching Session pill or pinned Workspace fallback", () => {
    const nav = {
      backTarget: { tabId: "tab-b", title: "Remote Build", workspaceName: "web" },
      forwardTarget: { tabId: "tab-c", title: "Tests", workspaceName: "api" },
    };
    assert.equal(resolvePreviewHistoryTabId("back", nav), "tab-b");
    assert.equal(resolvePreviewHistoryTabId("forward", nav), "tab-c");
    assert.equal(resolvePreviewHistoryTabId(null, nav), null);

    const pinned = [
      { id: "workspace:local:/work/api", kind: "workspace", dormant: false, latestSession: { tabId: "tab-a" } },
      { id: "session:tab-b", kind: "session", tabId: "tab-b" },
    ];
    const recent = [{ id: "session:tab-c", kind: "session", tabId: "tab-c" }];

    assert.equal(resolvePreviewHighlightPillId("tab-b", pinned, recent), "session:tab-b");
    assert.equal(resolvePreviewHighlightPillId("tab-c", pinned, recent), "session:tab-c");
    assert.equal(resolvePreviewHighlightPillId("tab-a", pinned, recent), "workspace:local:/work/api");
    assert.equal(resolvePreviewHighlightPillId("tab-missing", pinned, recent), null);
  });

  it("builds MRU entries with Current / Previous / Pinned / Tab roles, pre-selects index 1, and steps cyclically", () => {
    const ctx = makeDockContext("tab-b");
    const entries = buildMruEntries({
      mru: ["tab-b", "tab-a"],
      sessions: ctx.sessions,
      activeTabId: "tab-b",
      pinnedSessionKeys: new Set(["tab-c"]),
    });
    assert.deepEqual(
      entries.map((e) => [e.tabId, e.role]),
      [
        ["tab-b", "current"],
        ["tab-a", "previous"],
        ["tab-c", "pinned"],
      ],
    );
    assert.equal(resolveMruInitialIndex(entries), 1);
    assert.equal(resolveMruInitialIndex([entries[0]]), 0);
    assert.equal(resolveMruInitialIndex([]), -1);

    assert.equal(stepMruSelection(1, 3, 1), 2);
    assert.equal(stepMruSelection(2, 3, 1), 0);
    assert.equal(stepMruSelection(0, 3, -1), 2);
  });

  it("formats platform-aware shortcuts from live keysList and DEFAULT_SHORTCUTS on macOS, Linux, and Windows", () => {
    const dualKeys = [
      { section: "layout:arbor", keys: "cmd-[", action: "arbor-dock.back" },
      { section: "layout:arbor", keys: "cmd-]", action: "arbor-dock.forward" },
      { section: "layout:arbor", keys: "alt-left", action: "arbor-dock.back" },
      { section: "layout:arbor", keys: "alt-right", action: "arbor-dock.forward" },
      { section: "layout:arbor", keys: "ctrl-tab", action: "arbor-dock.mru" },
    ];
    assert.equal(formatNavShortcut("arbor-dock.back", [], "macos"), "⌘[");
    assert.equal(formatNavShortcut("arbor-dock.forward", [], "macos"), "⌘]");
    assert.equal(formatNavShortcut("arbor-dock.back", [], "linux"), "Alt+←");
    assert.equal(formatNavShortcut("arbor-dock.forward", [], "windows"), "Alt+→");
    assert.equal(formatNavShortcut("arbor-dock.back", dualKeys, "macos"), "⌘[");
    assert.equal(formatNavShortcut("arbor-dock.forward", dualKeys, "macos"), "⌘]");
    assert.equal(formatNavShortcut("arbor-dock.back", dualKeys, "linux"), "Alt+←");
    assert.equal(formatNavShortcut("arbor-dock.forward", dualKeys, "windows"), "Alt+→");
    assert.equal(
      formatNavShortcut(
        "arbor-dock.back",
        [{ section: "layout:arbor", keys: "secondary-k", action: "arbor-dock.back" }],
        "linux",
      ),
      "Ctrl+K",
    );
    assert.equal(
      formatNavShortcut(
        "arbor-dock.back",
        [{ section: "layout:arbor", keys: "secondary-k", action: "arbor-dock.back" }],
        "macos",
      ),
      "⌘K",
    );
    assert.equal(
      formatNavButtonTooltip("back", { tabId: "tab-a", title: "API", workspaceName: "api" }, { locale: "en", platform: "linux" }),
      "Back to API (api) · Alt+← · Right-click for history",
    );
  });

  it("maps MRU dialog key events, Tab bindings, command parsing, shortcuts, and explicit popup heights", () => {
    assert.deepEqual(resolveMruKeyAction({ key: "ArrowDown" }), { type: "move", delta: 1 });
    assert.deepEqual(resolveMruKeyAction({ key: "down" }), { type: "move", delta: 1 });
    assert.deepEqual(resolveMruKeyAction({ key: "up" }), { type: "move", delta: -1 });
    assert.deepEqual(resolveMruKeyAction({ key: "tab", modifiers: {} }), { type: "move", delta: 1 });
    assert.deepEqual(resolveMruKeyAction({ key: "tab", modifiers: { shift: true } }), { type: "move", delta: -1 });
    assert.deepEqual(resolveMruKeyAction({ key: "enter" }), { type: "confirm" });
    assert.deepEqual(resolveMruKeyAction({ key: "escape" }), { type: "close" });

    assert.equal(mruKeyBindings().length, 2);
    assert.equal(parseDockCommand("back"), "back");
    assert.equal(parseDockCommand("arbor-dock.forward"), "forward");
    assert.equal(parseDockCommand({ command: "arbor-dock.previous" }), "previous");
    assert.equal(parseDockCommand("mru"), "mru");
    assert.equal(parseDockCommand("unknown"), null);

    assert.equal(formatNavShortcut("arbor-dock.back", [], "macos"), "⌘[");
    assert.equal(
      formatNavShortcut(
        "arbor-dock.back",
        [{ section: "layout:arbor", keys: "cmd-[", action: "arbor-dock.back" }],
        "macos",
      ),
      "⌘[",
    );

    const h1 = estimateHistoryMenuHeight(1);
    const h8 = estimateHistoryMenuHeight(8);
    const h20 = estimateHistoryMenuHeight(20);
    assert.ok(h1 >= 78 && h1 < h8);
    assert.equal(h8, h20);
    assert.ok(h8 <= 320);

    const popupSpec = buildHistoryMenuOverlaySpec({ mru: ["tab-a", "tab-b"], at: { x: 40, y: 38 }, itemCount: 2 });
    assert.equal(popupSpec.kind, "popup");
    assert.equal(popupSpec.props.overlayMode, "history-menu");
    assert.equal(popupSpec.height, estimateHistoryMenuHeight(2));

    const dialogSpec = buildMruDialogOverlaySpec({ mru: ["tab-b", "tab-a"], sessionNonce: "s1", openSeq: 1 });
    assert.equal(dialogSpec.kind, "dialog");
    assert.equal(dialogSpec.props.overlayMode, "mru");
    assert.equal(dialogSpec.width, 520);
  });
});

describe("createDockController — navigation history, ping-pong previous, nextCommand dispatch & drag offset", () => {
  it("tracks Back/Forward without truncating forward history when focus catches up, and prunes ended Sessions", () => {
    const { host, runs } = makeDockHost({
      [SHARED_KEYS.SETTINGS]: { dockMode: "single-row", dockRightZone: "tabs" },
    });
    const ctrl = createDockController(host);

    let vm = ctrl.project({ dockContext: makeDockContext("tab-a") });
    assert.equal(vm.leadingOffset, DOCK_NAV_CLUSTER_METRICS.leadingOffset);
    assert.equal(vm.nav.canGoBack, false);
    assert.equal(vm.nav.canGoForward, false);

    vm = ctrl.project({ dockContext: makeDockContext("tab-b") });
    vm = ctrl.project({ dockContext: makeDockContext("tab-c") });
    assert.equal(vm.nav.canGoBack, true);
    assert.equal(vm.nav.backTarget.tabId, "tab-b");
    assert.equal(vm.nav.backTarget.workspaceName, "web");
    assert.equal(vm.nav.canGoForward, false);

    // Step back via command -> focuses remote pane vps/p-b
    const backRes = ctrl.handleCommand("arbor-dock.back");
    assert.equal(backRes.target.tabId, "tab-b");
    assert.deepEqual(runs.at(-1), { cmd: "pane.focus", args: { pane: "vps/p-b" } });

    // Next render: Herdr focus catches up to tab-b -> MUST NOT truncate forward target tab-c!
    vm = ctrl.project({ dockContext: makeDockContext("tab-b") });
    assert.equal(vm.nav.backTarget.tabId, "tab-a");
    assert.equal(vm.nav.forwardTarget.tabId, "tab-c");
    assert.equal(vm.nav.canGoBack, true);
    assert.equal(vm.nav.canGoForward, true);

    // Step forward via command -> focuses tab-c
    const fwdRes = ctrl.handleCommand("forward");
    assert.equal(fwdRes.target.tabId, "tab-c");
    assert.deepEqual(runs.at(-1), { cmd: "pane.focus", args: { pane: "p-c" } });
    vm = ctrl.project({ dockContext: makeDockContext("tab-c") });
    assert.equal(vm.nav.canGoForward, false);
    assert.equal(vm.nav.backTarget.tabId, "tab-b");

    // End tab-b -> history prunes tab-b so back lands cleanly on live tab-a
    const withoutB = makeDockContext("tab-c", {
      sessions: makeDockContext("tab-c").sessions.filter((s) => s.tabId !== "tab-b"),
    });
    vm = ctrl.project({ dockContext: withoutB });
    assert.equal(vm.nav.backTarget.tabId, "tab-a");
  });

  it("ping-pongs reliably between two most recently visited live Sessions across local/remote hosts in both Dock Tabs and Recent Sessions modes", () => {
    for (const rightZone of ["tabs", "recent"]) {
      const { host, runs } = makeDockHost({
        [SHARED_KEYS.SETTINGS]: { dockMode: "single-row", dockRightZone: rightZone, dockRecentLimit: 3 },
      });
      const ctrl = createDockController(host);
      ctrl.project({ dockContext: makeDockContext("tab-a") });
      ctrl.project({ dockContext: makeDockContext("tab-b") });

      // Press 1: tab-b -> tab-a (local)
      const r1 = ctrl.handleCommand("arbor-dock.previous");
      assert.equal(r1.target.tabId, "tab-a", `mode=${rightZone}`);
      assert.deepEqual(runs.at(-1), { cmd: "pane.focus", args: { pane: "p-a" } });
      ctrl.project({ dockContext: makeDockContext("tab-a") });

      // Press 2: tab-a -> tab-b (remote vps)
      const r2 = ctrl.handleCommand("arbor-dock.previous");
      assert.equal(r2.target.tabId, "tab-b", `mode=${rightZone}`);
      assert.deepEqual(runs.at(-1), { cmd: "pane.focus", args: { pane: "vps/p-b" } });
      ctrl.project({ dockContext: makeDockContext("tab-b") });

      // Press 3: tab-b -> tab-a again
      const r3 = ctrl.handleCommand("arbor-dock.previous");
      assert.equal(r3.target.tabId, "tab-a", `mode=${rightZone}`);
    }
  });

  it("opens the centered MRU dialog on first arbor-dock.mru and advances selection on repeat command while open", () => {
    const { host, overlays, sharedMap } = makeDockHost();
    const ctrl = createDockController(host);
    ctrl.project({ dockContext: makeDockContext("tab-a") });
    ctrl.project({ dockContext: makeDockContext("tab-b") });

    const first = ctrl.handleCommand("arbor-dock.mru", { sessionNonce: "nonce-1" });
    assert.equal(first.action, "open-mru");
    assert.equal(overlays.length, 1);
    assert.equal(overlays[0].kind, "dialog");
    assert.equal(overlays[0].props.overlayMode, "mru");
    assert.deepEqual(overlays[0].props.mru, ["tab-b", "tab-a"]);

    // Simulate open MRU overlay registering itself in shared state
    sharedMap.set("herdr-works.arbor.mruState", { open: true, sessionNonce: "nonce-1", stepSeq: 0 });
    const second = ctrl.handleCommand("arbor-dock.mru", { sessionNonce: "nonce-1" });
    assert.equal(second.action, "advance-mru");
    assert.equal(overlays.length, 1); // did not open a second dialog
    assert.equal(sharedMap.get("herdr-works.arbor.mruState").stepSeq, 1);

    // Right-click history menu opens explicit-height popup capped at 8 items
    const popRes = ctrl.openHistoryMenu({ at: { x: 24, y: 38 } });
    assert.equal(popRes.action, "open-history-menu");
    assert.equal(overlays.length, 2);
    assert.equal(overlays[1].kind, "popup");
    assert.equal(overlays[1].props.overlayMode, "history-menu");
    assert.equal(overlays[1].height, estimateHistoryMenuHeight(3));
  });

  it("clears pendingActiveTabId when focus moves to a different tab so previous and MRU stay accurate", () => {
    const { host, runs } = makeDockHost({
      [SHARED_KEYS.SETTINGS]: { dockMode: "single-row", dockRightZone: "tabs" },
    });
    const ctrl = createDockController(host);

    ctrl.project({ dockContext: makeDockContext("tab-a") });
    ctrl.project({ dockContext: makeDockContext("tab-b") });
    ctrl.project({ dockContext: makeDockContext("tab-c") });

    // Start navigating back to tab-b (sets pendingActiveTabId = "tab-b"),
    // then supersede it before focus catches up by clicking tab-a directly.
    const backRes = ctrl.handleCommand("arbor-dock.back");
    assert.equal(backRes.target.tabId, "tab-b");
    ctrl.project({ dockContext: makeDockContext("tab-a") });

    // MRU must treat live focused tab-a as current (never stale tab-b)
    const mruEntries = ctrl.listMruEntries();
    assert.equal(mruEntries[0].tabId, "tab-a");
    assert.equal(mruEntries[0].role, "current");

    // arbor-dock.previous must jump away from tab-a, never re-targeting already-active tab-a
    const prevRes = ctrl.handleCommand("arbor-dock.previous");
    assert.ok(prevRes, "expected a previous target");
    assert.notEqual(prevRes.target.tabId, "tab-a");
    assert.equal(prevRes.target.tabId, "tab-b");
    assert.deepEqual(runs.at(-1), { cmd: "pane.focus", args: { pane: "vps/p-b" } });

    // Same supersession guard after goPrevious(): pending target is tab-b, user jumps to tab-c instead
    ctrl.project({ dockContext: makeDockContext("tab-c") });
    const afterSupersede = ctrl.listMruEntries();
    assert.equal(afterSupersede[0].tabId, "tab-c");
    assert.equal(afterSupersede[0].role, "current");
    const prevAfter = ctrl.handleCommand("arbor-dock.previous");
    assert.equal(prevAfter.target.tabId, "tab-b");
  });

  it("never wedges arbor-dock.mru when shared open: true latch is stale, mismatched, or unacknowledged", () => {
    const { host, overlays, sharedMap } = makeDockHost();
    const ctrl = createDockController(host);
    ctrl.project({ dockContext: makeDockContext("tab-a") });
    ctrl.project({ dockContext: makeDockContext("tab-b") });

    // 1. Stale persisted latch from a previous dock session (different sessionNonce) -> reopens
    sharedMap.set("herdr-works.arbor.mruState", {
      open: true,
      overlayId: "ov-old",
      sessionNonce: "old-nonce",
      stepSeq: 0,
      ackSeq: 0,
    });
    const r1 = ctrl.handleCommand("arbor-dock.mru", { sessionNonce: "live-nonce", now: 1000 });
    assert.equal(r1.action, "open-mru");
    assert.equal(overlays.length, 1);

    // Simulate the opened overlay ("ov-1") registering itself live with ackSeq: 0
    sharedMap.set("herdr-works.arbor.mruState", {
      open: true,
      overlayId: "ov-1",
      sessionNonce: "live-nonce",
      stepSeq: 0,
      ackSeq: 0,
    });

    // 2. First repeat press advances selection and records advancedAt
    const r2 = ctrl.handleCommand("arbor-dock.mru", { sessionNonce: "live-nonce", now: 1100 });
    assert.equal(r2.action, "advance-mru");
    assert.equal(sharedMap.get("herdr-works.arbor.mruState").stepSeq, 1);

    // 3. If the overlay was closed without running close(), ackSeq stays 0.
    //    After the ack grace window elapses, the next command must detect the wedge and reopen!
    const r3 = ctrl.handleCommand("arbor-dock.mru", { sessionNonce: "live-nonce", now: 1600 });
    assert.equal(r3.action, "open-mru");
    assert.equal(overlays.length, 2);

    // 4. When overlay IS alive and acks stepSeq, repeated presses keep advancing cleanly
    sharedMap.set("herdr-works.arbor.mruState", {
      open: true,
      overlayId: "ov-2",
      sessionNonce: "live-nonce",
      stepSeq: 1,
      ackSeq: 1,
      advancedAt: 1700,
    });
    const r4 = ctrl.handleCommand("arbor-dock.mru", { sessionNonce: "live-nonce", now: 2500 });
    assert.equal(r4.action, "advance-mru");
    assert.equal(r4.stepSeq, 2);
    assert.equal(overlays.length, 2);

    // 5. Mismatched overlayId against the last opened overlay -> reopens
    sharedMap.set("herdr-works.arbor.mruState", {
      open: true,
      overlayId: "ov-stale-other",
      sessionNonce: "live-nonce",
      stepSeq: 0,
      ackSeq: 0,
    });
    const r5 = ctrl.handleCommand("arbor-dock.mru", { sessionNonce: "live-nonce", now: 2600 });
    assert.equal(r5.action, "open-mru");
    assert.equal(overlays.length, 3);
  });

  it("keeps readOnly overlay dock controllers completely free of storage and shared-state mutations during init and project()", () => {
    const writes = [];
    const sharedWrites = [];
    const sharedMap = new Map([
      [SHARED_KEYS.SETTINGS, { dockMode: "single-row", dockRightZone: "tabs" }],
      [SHARED_KEYS.PINS, []],
    ]);
    const storageMap = new Map([
      ["arbor.dockTabs", ["tab-b"]],
      ["arbor.pins", [{ kind: "workspace", key: "local:/work/api" }]],
    ]);
    const overlayHost = {
      readOnly: true,
      run: () => {},
      shared: (k) => sharedMap.get(k),
      setShared: (k, v) => sharedWrites.push({ k, v }),
      readStorage: (k) => storageMap.get(k),
      writeStorage: (k, v) => writes.push({ k, v }),
    };

    const ctrl = createDockController(overlayHost);
    // tab-a is focused, yet closed from arbor.dockTabs (only tab-b is open)
    ctrl.project({ dockContext: makeDockContext("tab-a") });

    assert.deepEqual(writes, [], "readOnly overlay controller must never write localStorage");
    assert.deepEqual(sharedWrites, [], "readOnly overlay controller must never write shared state");
    assert.deepEqual(storageMap.get("arbor.dockTabs"), ["tab-b"], "closed-but-focused Dock Tab must not be re-opened");

    const entries = ctrl.listMruEntries({ mruOverride: ["tab-a", "tab-b"] });
    assert.deepEqual(
      entries.map((e) => e.tabId),
      ["tab-a", "tab-b", "tab-c"],
    );
  });

  it("shifts Focus Dock drag drop-slot geometry accurately by DOCK_NAV_CLUSTER_METRICS.leadingOffset", () => {
    const layout = createDockLayout();
    layout.recordPill("session:tab-a", { width: 128 }, 1);
    layout.recordPill("session:tab-b", { width: 140 }, 1);
    layout.measure({ viewportWidth: 700 });
    const lead = DOCK_NAV_CLUSTER_METRICS.leadingOffset;
    const exported = layout.exportLayout({
      pinnedItems: [
        { id: "session:tab-a", pinIndex: 0 },
        { id: "session:tab-b", pinIndex: 1 },
      ],
      recentItems: [{ id: "session:tab-c" }],
      dockMode: "single-row",
      lightsPadding: 10,
      leadingOffset: lead,
      dockBounds: { x: 264, y: 0, width: 1000, height: 38 },
    });
    const expectedLeft = 264 + 10 + lead;
    assert.equal(exported.pillAreaBounds.x, expectedLeft);
    assert.deepEqual(
      exported.pinnedBounds.map((b) => [b.left, b.right]),
      [
        [expectedLeft, expectedLeft + 128],
        [expectedLeft + 128, expectedLeft + 268],
      ],
    );
  });
});

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const arborDir = path.resolve(__dirname, "..");

describe("arbor/keys.json & navigation view contracts", () => {
  it("validates arbor/keys.json bindings against arbor-dock commands and forbids terminal-reserved / Option dead-key chords", () => {
    const keysPath = path.join(arborDir, "keys.json");
    const raw = fs.readFileSync(keysPath, "utf8");
    const parsed = JSON.parse(raw);
    assert.equal(typeof parsed, "object");
    assert.ok(parsed["layout:arbor"], "expected layout:arbor section in arbor/keys.json");

    const bindings = parsed["layout:arbor"];
    const actions = Object.values(bindings);
    assert.ok(actions.includes("arbor-dock.back"), "missing arbor-dock.back binding");
    assert.ok(actions.includes("arbor-dock.forward"), "missing arbor-dock.forward binding");
    assert.ok(actions.includes("arbor-dock.previous"), "missing arbor-dock.previous binding");
    assert.ok(actions.includes("arbor-dock.mru"), "missing arbor-dock.mru binding");

    assert.equal(bindings["cmd-["], "arbor-dock.back");
    assert.equal(bindings["cmd-]"], "arbor-dock.forward");
    assert.equal(bindings["alt-left"], "arbor-dock.back");
    assert.equal(bindings["alt-right"], "arbor-dock.forward");

    const forbiddenTerminalChords = new Set([
      "ctrl-c",
      "ctrl-d",
      "ctrl-l",
      "ctrl-r",
      "ctrl-w",
      "ctrl-a",
      "ctrl-e",
      "ctrl-u",
      "ctrl-k",
      "ctrl-z",
      "ctrl-[",
      "secondary-[",
    ]);
    const macOptionCharacterRe = /^alt-[a-z0-9`\-=\[\]\\;',./]$/;
    for (const chord of Object.keys(bindings)) {
      const norm = chord.trim().toLowerCase();
      assert.ok(!forbiddenTerminalChords.has(norm), `forbidden terminal chord: ${chord}`);
      assert.ok(!macOptionCharacterRe.test(norm), `forbidden macOS Option dead-key chord: ${chord}`);
      assert.ok(!norm.startsWith("ctrl-alt-"), `forbidden Windows AltGr chord: ${chord}`);
    }
  });

  it("formats localized Back/Forward tooltips in en and zh-CN", () => {
    const target = { tabId: "tab-a", title: "API Server", workspaceName: "api" };
    assert.equal(
      formatNavButtonTooltip("back", target, { locale: "en", shortcut: "⌘[" }),
      "Back to API Server (api) · ⌘[ · Right-click for history",
    );
    assert.equal(
      formatNavButtonTooltip("forward", null, { locale: "en" }),
      "No forward session in history · Right-click for history",
    );
    assert.match(
      formatNavButtonTooltip("back", target, { locale: "zh-CN", shortcut: "⌘[" }),
      /返回：API Server（api）/,
    );
    assert.match(
      formatNavButtonTooltip("back", null, { locale: "zh-CN" }),
      /没有可返回的会话/,
    );
  });

  it("enforces overlay-role isolation, check-safe nextCommand guard, synchronous MRU close clear, and explicit popup height in arbor-dock views", () => {
    const mainSrc = fs.readFileSync(path.join(arborDir, "mods/arbor-dock/main.js"), "utf8");
    const navSrc = fs.readFileSync(path.join(arborDir, "mods/arbor-dock/nav-view.js"), "utf8");
    const mruSrc = fs.readFileSync(path.join(arborDir, "mods/arbor-dock/mru-view.js"), "utf8");
    const historySrc = fs.readFileSync(path.join(arborDir, "mods/arbor-dock/core/dock-history.js"), "utf8");

    assert.match(mainSrc, /this\.overlayMode === "mru" \|\| this\.overlayMode === "history-menu"/);
    assert.match(mainSrc, /renderDockOverlayView\(this, herdr\)/);
    assert.match(mainSrc, /closeDockOverlay\(this, herdr\)/);
    // Overlay branch must occur BEFORE constructing the mutating host with writeStorage/setShared
    const overlayBranchIdx = mainSrc.indexOf('this.overlayMode === "mru" || this.overlayMode === "history-menu"');
    const writeStorageIdx = mainSrc.indexOf("writeStorage:");
    assert.ok(overlayBranchIdx > 0 && writeStorageIdx > overlayBranchIdx, "overlay branch must precede mutating host creation");
    assert.match(mainSrc, /readOnly:\s*true/);
    assert.match(navSrc, /if \(herdr\.checking\?\.\(\) \|\| !herdr\.window\(\)\) return;/);
    assert.match(navSrc, /\.w_full\(\)\s*\.min_h\(0\)\s*\.h\(computedHeight\)/);
    // MRU closeSelf must clear shared latch synchronously before calling closeOverlay
    const closeSelfIdx = mruSrc.indexOf("const closeSelf = () =>");
    const closeSelfBlock = mruSrc.slice(closeSelfIdx, closeSelfIdx + 280);
    const clearCallIdx = closeSelfBlock.indexOf("clearMruSharedState");
    const closeOverlayCallIdx = closeSelfBlock.indexOf("closeOverlay");
    assert.ok(clearCallIdx >= 0 && closeOverlayCallIdx > clearCallIdx, "closeSelf must clear MRU shared latch synchronously before closeOverlay");
    assert.doesNotMatch(historySrc, /DOCK_HISTORY_SHARED_KEY/, "unused DOCK_HISTORY_SHARED_KEY should be removed");
  });
});
