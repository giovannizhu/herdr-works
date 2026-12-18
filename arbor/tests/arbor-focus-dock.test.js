import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  ACCENT_PALETTE,
  ACCENT_PALETTE_KEYS,
  buildPillHoverCardModel,
  createDockController,
  formatPillTooltip,
  hashWorkspaceAccentKey,
  isLightTheme,
  resolveAccentHex,
  SHARED_KEYS,
} from "../mods/arbor-dock/core/dock-controller.js";
import { createDockLayout } from "../mods/arbor-dock/core/dock-layout.js";
import { createArborController } from "../mods/arbor-sidebar/core/controller.js";
import { ARBOR_DATA_SUBDIR } from "../mods/arbor-sidebar/core/storage.js";

function makeFakeFs(initialFiles = {}) {
  const files = new Map(Object.entries(initialFiles));
  const port = {
    appHome: () => "/fake/herdr-home",
    async mkdir() {},
    async readTextFile(path) {
      return files.has(path) ? files.get(path) : null;
    },
    async writeTextFile(path, text, expected) {
      const current = files.has(path) ? files.get(path) : null;
      if (current !== expected) throw new Error(`CAS mismatch for ${path}`);
      files.set(path, text);
      return null;
    },
  };
  return { port, files };
}

function makeSharedBridge(fakeFs) {
  const sharedMap = new Map();
  const storageMap = new Map();
  const sidebarCalls = { run: [], agentOrders: [], openOverlay: [] };
  const dockCalls = { run: [], openOverlay: [] };

  const sidebarHost = {
    appHome: fakeFs.port.appHome,
    mkdir: fakeFs.port.mkdir,
    readTextFile: fakeFs.port.readTextFile,
    writeTextFile: fakeFs.port.writeTextFile,
    run: (cmd, args) => sidebarCalls.run.push({ cmd, args }),
    setAgentOrder: (ids) => sidebarCalls.agentOrders.push([...ids]),
    openOverlay: (spec) => sidebarCalls.openOverlay.push(spec),
    shared: (k) => sharedMap.get(k),
    setShared: (k, v) => sharedMap.set(k, v),
    readStorage: (k) => storageMap.get(`sidebar:${k}`),
    writeStorage: (k, v) => storageMap.set(`sidebar:${k}`, v),
  };

  const dockHost = {
    run: (cmd, args) => dockCalls.run.push({ cmd, args }),
    openOverlay: (spec) => dockCalls.openOverlay.push(spec),
    shared: (k) => sharedMap.get(k),
    setShared: (k, v) => sharedMap.set(k, v),
    readStorage: (k) => storageMap.get(`dock:${k}`),
    writeStorage: (k, v) => storageMap.set(`dock:${k}`, v),
  };

  return { sharedMap, storageMap, sidebarHost, dockHost, sidebarCalls, dockCalls };
}

function makeLayout({ tabsPx = 38, sidebarPx = 272 } = {}) {
  return {
    id: "root",
    type: "row",
    titlebar: "none",
    traffic_lights: [12, 16],
    children: [
      { id: "sidebar", hidden: false, size: { px: sidebarPx } },
      {
        id: "work",
        children: [
          { id: "tabs", size: { px: tabsPx } },
          {
            id: "work-body",
            children: [
              { id: "main" },
              { id: "panel", hidden: true, children: [{ id: "panel-body", active: "files" }] },
            ],
          },
        ],
      },
    ],
  };
}

function makeSpace({ id, name, folder, machine = null, active = false, status = "idle", tabs = [] }) {
  return {
    id,
    index: 1,
    name,
    named: false,
    folder,
    machine,
    branch: null,
    active,
    status,
    tabs,
  };
}

function makeTab({ id, name = "Claude Code", active = false, status = "idle", changed_at = 1_000 }) {
  return {
    id,
    index: 1,
    name,
    named: false,
    active,
    status,
    panes: 1,
    zoomed: false,
    settled: false,
    settled_at: null,
    changed_at,
    working_since: null,
  };
}

function makePane({ pane, tab, terminal, title = "Fix auth", cwd, status = "idle", focused = false }) {
  return {
    pane,
    terminal,
    tab,
    title,
    name: null,
    cwd,
    branch: null,
    status,
    app: "claude-code",
    program: { key: "claude", name: "Claude Code", icon: "icons/claude.svg", tint: true, agent: true, shell: false },
    focused,
    zoomed: false,
    movable: true,
  };
}

describe("Focus Dock — Workspace & Session pins, strict manual order, and click/unpin dispatch", () => {
  it("persists Workspace pins across Dormant state and restarts, supports live Session pins, and dispatches click/unpin cleanly", async () => {
    const fake = makeFakeFs();
    const bridge = makeSharedBridge(fake);
    const sidebar = createArborController(bridge.sidebarHost);
    const dock = createDockController(bridge.dockHost);
    await sidebar.loadPersistence();

    const snapLive = {
      home: "/Users/alice",
      now: 10_000,
      layout: makeLayout(),
      window: { platform: "macos", titlebar: "none", fullscreen: false, buttons: false },
      settings: { zoom: 1 },
      spaces: [
        makeSpace({
          id: "sp-api",
          name: "api",
          folder: "/Users/alice/Projects/api",
          active: true,
          status: "working",
          tabs: [
            makeTab({ id: "tab-api-1", status: "idle", changed_at: 2_000 }),
            makeTab({ id: "tab-api-2", status: "working", active: true, changed_at: 9_000 }),
          ],
        }),
        makeSpace({
          id: "sp-web",
          name: "web",
          folder: "/Users/alice/Projects/web",
          active: false,
          status: "done",
          tabs: [makeTab({ id: "tab-web-1", status: "done", changed_at: 5_000 })],
        }),
      ],
      panes: [
        makePane({ pane: "p-api-1", tab: "tab-api-1", terminal: "t1", title: "Old task", cwd: "/Users/alice/Projects/api", status: "idle" }),
        makePane({ pane: "p-api-2", tab: "tab-api-2", terminal: "t2", title: "Auth refactor", cwd: "/Users/alice/Projects/api", status: "working", focused: true }),
        makePane({ pane: "p-web-1", tab: "tab-web-1", terminal: "t3", title: "Landing polish", cwd: "/Users/alice/Projects/web", status: "done" }),
      ],
      // Each agent's core `since` is its Last State Change (ADR 0018).
      agents: [
        { address: "t1", pane: "p-api-1", tab: "tab-api-1", title: "Old task", status: "idle", since: 2_000, seq: 1, focused: false, program: { key: "claude", name: "Claude Code", icon: "icons/claude.svg", tint: true, agent: true, shell: false } },
        { address: "t2", pane: "p-api-2", tab: "tab-api-2", title: "Auth refactor", status: "working", since: 9_000, seq: 2, focused: true, program: { key: "claude", name: "Claude Code", icon: "icons/claude.svg", tint: true, agent: true, shell: false } },
        { address: "t3", pane: "p-web-1", tab: "tab-web-1", title: "Landing polish", status: "done", since: 5_000, seq: 3, focused: false, program: { key: "claude", name: "Claude Code", icon: "icons/claude.svg", tint: true, agent: true, shell: false } },
      ],
      machines: [{ name: null, layout: "ready" }],
    };

    sidebar.sync(snapLive);

    // Pin Workspace `web`, Workspace `api`, and live Session `tab-api-1`
    sidebar.pins.apply({ type: "toggle", item: { kind: "workspace", key: "local:/Users/alice/Projects/web" } }).pinned;
    sidebar.pins.apply({ type: "toggle", item: { kind: "workspace", key: "local:/Users/alice/Projects/api" } }).pinned;
    sidebar.pins.apply({ type: "toggle", item: { ...{
      tabId: "tab-api-1",
      spaceId: "sp-api",
      paneId: "p-api-1",
      workspaceKey: "local:/Users/alice/Projects/api",
      title: "Old task",
    }, kind: "session" } }).pinned;

    const sbVm = sidebar.sync(snapLive);
    const dockVm = dock.sync(snapLive);

    // Manual insertion order preserved: web (workspace), api (workspace), tab-api-1 (session)
    assert.deepEqual(
      dockVm.pinnedItems.map((p) => ({
        kind: p.kind,
        key: p.key,
        label: p.label,
        status: p.status,
        focused: p.focused,
        dormant: p.dormant,
      })),
      [
        { kind: "workspace", key: "local:/Users/alice/Projects/web", label: "web", status: "done", focused: false, dormant: false },
        { kind: "workspace", key: "local:/Users/alice/Projects/api", label: "api", status: "working", focused: true, dormant: false },
        { kind: "session", key: "tab-api-1", label: "Old task", status: "idle", focused: false, dormant: false },
      ],
    );

    // Sidebar projects `pinned: true` on pinned Workspaces and pinned Sessions
    const dirChildren = sbVm.machines[0].nodes[0].children;
    const apiWs = dirChildren.find((w) => w.name === "api");
    const webWs = dirChildren.find((w) => w.name === "web");
    assert.equal(apiWs.pinned, true);
    assert.equal(webWs.pinned, true);
    assert.equal(apiWs.sessions.find((s) => s.tabId === "tab-api-1").pinned, true);
    assert.equal(apiWs.sessions.find((s) => s.tabId === "tab-api-2").pinned, false);

    // Clicking pinned active Workspace `api` focuses its latest active Session (`p-api-2`)
    dock.activatePill(dockVm.pinnedItems[1]);
    assert.deepEqual(bridge.dockCalls.run.at(-1), { cmd: "pane.focus", args: { pane: "p-api-2" } });

    // Clicking pinned live Session `tab-api-1` focuses that exact Session (`p-api-1`)
    dock.activatePill(dockVm.pinnedItems[2]);
    assert.deepEqual(bridge.dockCalls.run.at(-1), { cmd: "pane.focus", args: { pane: "p-api-1" } });

    // Close `web` (transitions to Dormant) and close `tab-api-1`:
    // - Pinned Workspace `web` survives in Dormant state
    // - Closed live Session `tab-api-1` disappears cleanly from rendered pinned pills
    const snapWebDormant = {
      ...snapLive,
      now: 20_000,
      spaces: [
        makeSpace({
          id: "sp-api",
          name: "api",
          folder: "/Users/alice/Projects/api",
          active: true,
          status: "working",
          tabs: [makeTab({ id: "tab-api-2", status: "working", active: true, changed_at: 9_000 })],
        }),
      ],
      panes: [
        makePane({ pane: "p-api-2", tab: "tab-api-2", terminal: "t2", title: "Auth refactor", cwd: "/Users/alice/Projects/api", status: "working", focused: true }),
      ],
    };
    sidebar.sync(snapWebDormant);
    const dockDormant = dock.sync(snapWebDormant);
    assert.deepEqual(
      dockDormant.pinnedItems.map((p) => ({ kind: p.kind, key: p.key, dormant: p.dormant, status: p.status })),
      [
        { kind: "workspace", key: "local:/Users/alice/Projects/web", dormant: true, status: null },
        { kind: "workspace", key: "local:/Users/alice/Projects/api", dormant: false, status: "working" },
      ],
    );

    // Clicking Dormant pinned Workspace `web` opens its quick-launch/workspace-menu overlay
    dock.activatePill(dockDormant.pinnedItems[0], { at: { x: 120, y: 42 } });
    assert.equal(bridge.dockCalls.openOverlay.length, 1);
    assert.equal(bridge.dockCalls.openOverlay[0].mod, "arbor-sidebar");
    assert.equal(bridge.dockCalls.openOverlay[0].props.overlayMode, "workspace-menu");
    assert.equal(bridge.dockCalls.openOverlay[0].props.workspaceKey, "local:/Users/alice/Projects/web");
    assert.equal(bridge.dockCalls.openOverlay[0].props.dormant, true);

    // Flush to disk and simulate full restart: Workspace pins `web` then `api` survive in exact manual order!
    await sidebar.flushPersistence();
    const regRaw = fake.files.get(`/fake/herdr-home/${ARBOR_DATA_SUBDIR}/registry.json`);
    assert.ok(regRaw, "registry.json should be persisted");

    const bridge2 = makeSharedBridge(fake);
    const sidebar2 = createArborController(bridge2.sidebarHost);
    const dock2 = createDockController(bridge2.dockHost);
    await sidebar2.loadPersistence();

    const snapRestarted = { ...snapWebDormant, spaces: [], panes: [] };
    sidebar2.sync(snapRestarted);
    const dockRestarted = dock2.sync(snapRestarted);
    assert.deepEqual(
      dockRestarted.pinnedItems.map((p) => ({ kind: p.kind, key: p.key, dormant: p.dormant })),
      [
        { kind: "workspace", key: "local:/Users/alice/Projects/web", dormant: true },
        { kind: "workspace", key: "local:/Users/alice/Projects/api", dormant: true },
      ],
    );

    // Right-click / unpin removes `web` immediately and persists
    dock2.pins.apply({ type: "unpin", kind: "workspace", key: "local:/Users/alice/Projects/web" }).changed;
    sidebar2.sync(snapRestarted);
    await sidebar2.flushPersistence();

    const dockAfterUnpin = dock2.sync(snapRestarted);
    assert.deepEqual(
      dockAfterUnpin.pinnedItems.map((p) => p.key),
      ["local:/Users/alice/Projects/api"],
    );
  });

  it("keeps Pinned Items in 100% manual order across activity/status transitions and persists horizontal drag reorder", async () => {
    const fake = makeFakeFs();
    const bridge = makeSharedBridge(fake);
    const sidebar = createArborController(bridge.sidebarHost);
    const dock = createDockController(bridge.dockHost);
    await sidebar.loadPersistence();

    const snap1 = {
      home: "/Users/alice",
      now: 10_000,
      layout: makeLayout(),
      window: { platform: "linux", titlebar: "none", buttons: true },
      spaces: [
        makeSpace({
          id: "sp-a",
          name: "alpha",
          folder: "/Users/alice/Projects/alpha",
          active: true,
          status: "idle",
          tabs: [makeTab({ id: "t-a", status: "idle", changed_at: 1_000 })],
        }),
        makeSpace({
          id: "sp-b",
          name: "beta",
          folder: "/Users/alice/Projects/beta",
          status: "idle",
          tabs: [makeTab({ id: "t-b", status: "idle", changed_at: 2_000 })],
        }),
        makeSpace({
          id: "sp-c",
          name: "gamma",
          folder: "/Users/alice/Projects/gamma",
          status: "idle",
          tabs: [makeTab({ id: "t-c", status: "idle", changed_at: 3_000 })],
        }),
      ],
      panes: [
        makePane({ pane: "p-a", tab: "t-a", terminal: "ta", cwd: "/Users/alice/Projects/alpha", status: "idle", focused: true }),
        makePane({ pane: "p-b", tab: "t-b", terminal: "tb", cwd: "/Users/alice/Projects/beta", status: "idle" }),
        makePane({ pane: "p-c", tab: "t-c", terminal: "tc", cwd: "/Users/alice/Projects/gamma", status: "idle" }),
      ],
      agents: [],
      machines: [{ name: null, layout: "ready" }],
    };

    sidebar.sync(snap1);
    sidebar.pins.apply({ type: "toggle", item: { kind: "workspace", key: "local:/Users/alice/Projects/alpha" } }).pinned;
    sidebar.pins.apply({ type: "toggle", item: { kind: "workspace", key: "local:/Users/alice/Projects/beta" } }).pinned;
    sidebar.pins.apply({ type: "toggle", item: { kind: "workspace", key: "local:/Users/alice/Projects/gamma" } }).pinned;
    sidebar.sync(snap1);

    // gamma becomes blocked with a much newer updateTime, beta becomes working -> manual order MUST NOT change!
    const snapBusy = {
      ...snap1,
      now: 50_000,
      spaces: [
        snap1.spaces[0],
        makeSpace({
          id: "sp-b",
          name: "beta",
          folder: "/Users/alice/Projects/beta",
          status: "working",
          tabs: [makeTab({ id: "t-b", status: "working", changed_at: 48_000 })],
        }),
        makeSpace({
          id: "sp-c",
          name: "gamma",
          folder: "/Users/alice/Projects/gamma",
          status: "blocked",
          tabs: [makeTab({ id: "t-c", status: "blocked", changed_at: 50_000 })],
        }),
      ],
      panes: [
        snap1.panes[0],
        makePane({ pane: "p-b", tab: "t-b", terminal: "tb", cwd: "/Users/alice/Projects/beta", status: "working" }),
        makePane({ pane: "p-c", tab: "t-c", terminal: "tc", cwd: "/Users/alice/Projects/gamma", status: "blocked" }),
      ],
    };

    sidebar.sync(snapBusy);
    const vmBeforeDrag = dock.sync(snapBusy);
    assert.deepEqual(
      vmBeforeDrag.pinnedItems.map((p) => p.label),
      ["alpha", "beta", "gamma"],
    );

    // Drag gamma (index 2) to slot 0 (before alpha) -> [gamma, alpha, beta]
    dock.pins.apply({ type: "moveToSlot", from: 2, slot: 0 });
    sidebar.sync(snapBusy);
    const vmAfterDrag = dock.sync(snapBusy);
    assert.deepEqual(
      vmAfterDrag.pinnedItems.map((p) => p.label),
      ["gamma", "alpha", "beta"],
    );

    // Persist and restart -> manual drag order [gamma, alpha, beta] survives!
    await sidebar.flushPersistence();
    const bridge2 = makeSharedBridge(fake);
    const sidebar2 = createArborController(bridge2.sidebarHost);
    const dock2 = createDockController(bridge2.dockHost);
    await sidebar2.loadPersistence();
    sidebar2.sync(snapBusy);
    const vmRestarted = dock2.sync(snapBusy);
    assert.deepEqual(
      vmRestarted.pinnedItems.map((p) => p.label),
      ["gamma", "alpha", "beta"],
    );
  });
});

describe("Focus Dock — Dock Tabs right zone (locked, no working/blocked auto-surfacing), deduplication, and cross-divider promotion", () => {
  it("never auto-surfaces unvisited working/blocked sessions, surfaces visited unpinned live Sessions as Dock Tabs even under pinned Workspaces, promotes across divider, and silently normalizes legacy dockRightZone='recent' to 'tabs'", async () => {
    const fake = makeFakeFs();
    const bridge = makeSharedBridge(fake);
    const sidebar = createArborController(bridge.sidebarHost);
    const dock = createDockController(bridge.dockHost);
    await sidebar.loadPersistence();
    // Legacy persisted "recent" right-zone setting silently normalizes to "tabs".
    sidebar.registry.updateSettings({ dockRightZone: "recent" });

    const makeBaseSnap = ({
      focusedTab = "t-api",
      apiStatus = "working",
      webStatus = "idle",
      cliStatus = "idle",
      opsStatus = "idle",
      now = 10_000,
    }) => ({
      home: "/Users/alice",
      now,
      layout: makeLayout(),
      window: { platform: "macos", titlebar: "none", fullscreen: false, buttons: false },
      settings: { zoom: 1 },
      spaces: [
        makeSpace({
          id: "sp-api",
          name: "api",
          folder: "/Users/alice/Projects/api",
          active: focusedTab === "t-api",
          status: apiStatus,
          tabs: [makeTab({ id: "t-api", status: apiStatus, active: focusedTab === "t-api", changed_at: now })],
        }),
        makeSpace({
          id: "sp-web",
          name: "web",
          folder: "/Users/alice/Projects/web",
          active: focusedTab === "t-web",
          status: webStatus,
          tabs: [makeTab({ id: "t-web", status: webStatus, active: focusedTab === "t-web", changed_at: now })],
        }),
        makeSpace({
          id: "sp-cli",
          name: "cli",
          folder: "/Users/alice/Projects/cli",
          active: focusedTab === "t-cli",
          status: cliStatus,
          tabs: [makeTab({ id: "t-cli", status: cliStatus, active: focusedTab === "t-cli", changed_at: now })],
        }),
        makeSpace({
          id: "sp-ops",
          name: "ops",
          folder: "/Users/alice/Projects/ops",
          active: focusedTab === "t-ops",
          status: opsStatus,
          tabs: [makeTab({ id: "t-ops", status: opsStatus, active: focusedTab === "t-ops", changed_at: now })],
        }),
      ],
      panes: [
        makePane({ pane: "p-api", tab: "t-api", terminal: "ta", title: "API work", cwd: "/Users/alice/Projects/api", status: apiStatus, focused: focusedTab === "t-api" }),
        makePane({ pane: "p-web", tab: "t-web", terminal: "tw", title: "Web build", cwd: "/Users/alice/Projects/web", status: webStatus, focused: focusedTab === "t-web" }),
        makePane({ pane: "p-cli", tab: "t-cli", terminal: "tc", title: "CLI tests", cwd: "/Users/alice/Projects/cli", status: cliStatus, focused: focusedTab === "t-cli" }),
        makePane({ pane: "p-ops", tab: "t-ops", terminal: "to", title: "Deploy check", cwd: "/Users/alice/Projects/ops", status: opsStatus, focused: focusedTab === "t-ops" }),
      ],
      agents: [],
      machines: [{ name: null, layout: "ready" }],
    });

    // Pin Workspace `api` and Workspace `ops`. `t-api` is focused; `t-cli` is working and `t-web` is blocked (both unvisited).
    const s1 = makeBaseSnap({
      focusedTab: "t-api",
      apiStatus: "working",
      webStatus: "blocked",
      cliStatus: "working",
      opsStatus: "idle",
      now: 10_000,
    });
    sidebar.sync(s1);
    sidebar.pins.apply({ type: "toggle", item: { kind: "workspace", key: "local:/Users/alice/Projects/api" } }).pinned;
    sidebar.pins.apply({ type: "toggle", item: { kind: "workspace", key: "local:/Users/alice/Projects/ops" } }).pinned;
    sidebar.sync(s1);

    const vm1 = dock.sync(s1);
    assert.equal("dockAutoSurfaceActive" in vm1, false);
    assert.equal("activeItems" in vm1, false);
    assert.equal("promoteActiveToPin" in dock, false);
    assert.equal(vm1.dockRecentLimit, 3);
    // Pinned Workspace `api` does NOT suppress its unpinned Session `t-api` from Recent Sessions,
    // while unvisited working `t-cli` and blocked `t-web` MUST NOT be auto-surfaced!
    assert.deepEqual(
      vm1.recentItems.map((r) => ({ kind: r.kind, key: r.key, label: r.label, status: r.status })),
      [{ kind: "session", key: "t-api", label: "API work", status: "working" }],
    );
    assert.equal(vm1.showDivider, true);

    // Focus `t-web` -> appears in Recent Sessions after `t-api`
    const s2 = makeBaseSnap({
      focusedTab: "t-web",
      apiStatus: "working",
      webStatus: "blocked",
      cliStatus: "working",
      opsStatus: "idle",
      now: 12_000,
    });
    sidebar.sync(s2);
    const vm2 = dock.sync(s2);
    assert.deepEqual(
      vm2.recentItems.map((r) => r.key),
      ["t-api", "t-web"],
    );

    // Drag Recent Session `t-web` left across divider to drop slot 1 (between `api` and `ops`)
    dock.pins.apply({ type: "pin", item: vm2.recentItems[1], slot: 1 }).pins;
    sidebar.sync(s2);
    const vm3 = dock.sync(s2);
    assert.deepEqual(
      vm3.pinnedItems.map((p) => ({ kind: p.kind, key: p.key })),
      [
        { kind: "workspace", key: "local:/Users/alice/Projects/api" },
        { kind: "session", key: "t-web" },
        { kind: "workspace", key: "local:/Users/alice/Projects/ops" },
      ],
    );
    // Pinned Session `t-web` is deduplicated out of Recent Sessions while `t-api` remains
    assert.deepEqual(
      vm3.recentItems.map((r) => r.key),
      ["t-api"],
    );

    // Legacy dockRightZone="recent" + dockRecentLimit settings are silently ignored; right zone stays locked to Dock Tabs
    bridge.sharedMap.set(SHARED_KEYS.SETTINGS, { dockMode: "single-row", dockRecentLimit: 0, dockRightZone: "recent" });
    const vmLegacy = dock.sync(s2);
    assert.equal(vmLegacy.dockRightZone, "tabs");
    assert.deepEqual(
      vmLegacy.recentItems.map((r) => r.key),
      ["t-api"],
    );
    assert.equal(vmLegacy.showDivider, true);
  });

  it("keeps Dock Tabs in visit order with zero jumping on visible pill focus/click, no auto-eviction at 3+ tabs, and graceful legacy dockRightZone='recent' normalization", () => {
    const fake = makeFakeFs();
    const bridge = makeSharedBridge(fake);
    const dock = createDockController(bridge.dockHost);

    const makeSnap = (focusedTab, openTabs = ["t1", "t2", "t3", "t4"], dockRecentLimit = 3) => ({
      home: "/Users/alice",
      now: 10_000,
      layout: makeLayout(),
      window: { platform: "macos", titlebar: "none", fullscreen: false, buttons: false },
      settings: { zoom: 1 },
      arborSettings: { dockMode: "single-row", dockRecentLimit, dockRightZone: "recent" },
      spaces: [
        makeSpace({
          id: "sp-main",
          name: "api",
          folder: "/Users/alice/Projects/api",
          active: true,
          tabs: openTabs.map((id) => makeTab({ id, active: id === focusedTab })),
        }),
      ],
      panes: openTabs.map((id) =>
        makePane({
          pane: `p-${id}`,
          tab: id,
          terminal: `term-${id}`,
          title: `Task ${id}`,
          cwd: "/Users/alice/Projects/api",
          focused: id === focusedTab,
        }),
      ),
      agents: [],
    });

    // Visit t1 -> t2 -> t3: appends in visit order [t1, t2, t3] with right zone locked to "tabs"
    assert.equal(dock.sync(makeSnap("t1")).dockRightZone, "tabs");
    assert.deepEqual(dock.sync(makeSnap("t2")).recentItems.map((r) => r.key), ["t1", "t2"]);
    const vm3 = dock.sync(makeSnap("t3"));
    assert.deepEqual(vm3.recentItems.map((r) => r.key), ["t1", "t2", "t3"]);

    // Clicking and focusing t1 keeps tab order [t1, t2, t3] stable (zero slot jump)
    dock.activatePill(vm3.recentItems[0]);
    const vmBackToT1 = dock.sync(makeSnap("t1"));
    assert.deepEqual(vmBackToT1.recentItems.map((r) => r.key), ["t1", "t2", "t3"]);

    // Visiting t4 appends without auto-evicting t2 (Dock Tabs stay until closed)
    const vmWithT4 = dock.sync(makeSnap("t4"));
    assert.deepEqual(vmWithT4.recentItems.map((r) => r.key), ["t1", "t2", "t3", "t4"]);

    // Ending t4 removes only t4 -> [t1, t2, t3]
    const vmAfterEnd = dock.sync(makeSnap("t3", ["t1", "t2", "t3"]));
    assert.deepEqual(vmAfterEnd.recentItems.map((r) => r.key), ["t1", "t2", "t3"]);
  });
});

describe("Focus Dock — Workspace Accent palette, fallback metadata, and rich hover tooltips", () => {
  it("resolves canonical FNV-1a Workspace Accents across dark/light themes and propagates accentKey, branch, and displayPath from dockContext and fallback context", () => {
    assert.deepEqual(ACCENT_PALETTE_KEYS, [
      "indigo",
      "teal",
      "violet",
      "amber",
      "sky",
      "coral",
      "emerald",
      "rose",
    ]);
    assert.equal(ACCENT_PALETTE.indigo.dark, "#7c8cf8");
    assert.equal(ACCENT_PALETTE.indigo.light, "#4f5ee6");
    assert.equal(ACCENT_PALETTE.emerald.dark, "#4ac985");
    assert.equal(ACCENT_PALETTE.emerald.light, "#1e8e56");

    // Deterministic 32-bit FNV-1a vectors
    assert.equal(hashWorkspaceAccentKey(""), "coral");
    assert.equal(hashWorkspaceAccentKey("local:/Users/alice/Projects/api"), "violet");
    assert.equal(hashWorkspaceAccentKey("vps:/srv/ops"), "amber");

    // Luminance threshold: dark chrome -> .dark, light chrome -> .light (including 3/4-char shorthand hex)
    assert.equal(isLightTheme({ chrome: "#fff" }), true);
    assert.equal(isLightTheme({ chrome: "#111f" }), false);
    assert.equal(resolveAccentHex("teal", { chrome: "#18181b" }), "#2cc5b3");
    assert.equal(resolveAccentHex("teal", { chrome: "#f5f5f7" }), "#168c7e");
    assert.equal(resolveAccentHex("rose", { background: "#ffffff" }), "#be3e74");

    // Fallback context (no dockContext shared): honors registry.workspaces[k].accentColor, pane.branch, and home-abbreviated displayPath
    const fake = makeFakeFs();
    const bridge = makeSharedBridge(fake);
    const dock = createDockController(bridge.dockHost);
    bridge.sharedMap.set(SHARED_KEYS.PINS, [
      { kind: "workspace", key: "local:/Users/alice/Projects/api" },
      { kind: "workspace", key: "local:/Users/alice/Projects/web" },
    ]);

    const vmFallback = dock.project({
      home: "/Users/alice",
      layout: makeLayout(),
      window: { platform: "macos", titlebar: "none" },
      registry: {
        version: 1,
        workspaces: {
          "local:/Users/alice/Projects/api": {
            key: "local:/Users/alice/Projects/api",
            folder: "/Users/alice/Projects/api",
            name: "api",
            lifecycle: "active",
            accentColor: "emerald",
          },
          "local:/Users/alice/Projects/web": {
            key: "local:/Users/alice/Projects/web",
            folder: "/Users/alice/Projects/web",
            name: "web",
            lifecycle: "dormant",
            accentColor: "sky",
          },
        },
      },
      spaces: [
        {
          ...makeSpace({
            id: "sp-api",
            name: "api",
            folder: "/Users/alice/Projects/api",
            active: true,
            status: "working",
            tabs: [makeTab({ id: "t-api", active: true, status: "working" })],
          }),
          branch: "feat/auth",
        },
      ],
      panes: [
        {
          ...makePane({
            pane: "p-api",
            tab: "t-api",
            terminal: "term-api",
            title: "Auth refactor",
            cwd: "/Users/alice/Projects/api",
            status: "working",
            focused: true,
          }),
          branch: "feat/auth",
        },
      ],
      agents: [],
    });

    assert.equal(vmFallback.pinnedItems[0].accentKey, "emerald");
    assert.equal(vmFallback.pinnedItems[0].branch, "feat/auth");
    assert.equal(vmFallback.pinnedItems[0].displayPath, "~/Projects/api");
    assert.equal(vmFallback.pinnedItems[1].accentKey, "sky");
    assert.equal(vmFallback.pinnedItems[1].dormant, true);
    assert.equal(vmFallback.pinnedItems[1].displayPath, "~/Projects/web");

    assert.equal(vmFallback.recentItems.length, 1);
    assert.equal(vmFallback.recentItems[0].accentKey, "emerald");
    assert.equal(vmFallback.recentItems[0].branch, "feat/auth");
    assert.equal(vmFallback.recentItems[0].displayPath, "~/Projects/api");

    // Explicit dockContext accentKey takes precedence over fallback hash
    const vmFromContext = dock.project({
      home: "/Users/alice",
      layout: makeLayout(),
      window: { platform: "macos", titlebar: "none" },
      dockContext: {
        workspaces: [
          {
            key: "local:/Users/alice/Projects/api",
            name: "api",
            folder: "/Users/alice/Projects/api",
            displayPath: "~/Projects/api",
            machine: null,
            dormant: false,
            active: true,
            status: "working",
            primarySpaceId: "sp-api",
            latestSession: { tabId: "t-api", paneId: "p-api", spaceId: "sp-api", address: "term-api" },
            accentKey: "rose",
            inlineBranch: "main",
          },
        ],
        sessions: [
          {
            key: "t-api",
            tabId: "t-api",
            spaceId: "sp-api",
            paneId: "p-api",
            address: "term-api",
            workspaceKey: "local:/Users/alice/Projects/api",
            workspaceName: "api",
            accentKey: "rose",
            branch: "main",
            folder: "/Users/alice/Projects/api",
            displayPath: "~/Projects/api",
            machine: null,
            title: "Auth refactor",
            status: "working",
            focused: true,
            program: null,
          },
        ],
      },
    });
    assert.equal(vmFromContext.pinnedItems[0].accentKey, "rose");
    assert.equal(vmFromContext.pinnedItems[0].branch, "main");
    assert.equal(vmFromContext.recentItems[0].accentKey, "rose");
    assert.equal(vmFromContext.recentItems[0].branch, "main");

    // Fresh registry accentColor overrides stale dockContext immediately (even while sidebar is hidden)
    const vmRegistryOverride = dock.project({
      home: "/Users/alice",
      layout: makeLayout(),
      window: { platform: "macos", titlebar: "none" },
      registry: {
        version: 1,
        workspaces: {
          "local:/Users/alice/Projects/api": {
            key: "local:/Users/alice/Projects/api",
            folder: "/Users/alice/Projects/api",
            name: "api",
            lifecycle: "active",
            accentColor: "emerald",
          },
        },
      },
      dockContext: {
        workspaces: [
          {
            key: "local:/Users/alice/Projects/api",
            name: "api",
            folder: "/Users/alice/Projects/api",
            displayPath: "~/Projects/api",
            machine: null,
            dormant: false,
            active: true,
            status: "working",
            primarySpaceId: "sp-api",
            latestSession: { tabId: "t-api", paneId: "p-api", spaceId: "sp-api", address: "term-api" },
            accentKey: "rose",
            accentCustom: true,
            inlineBranch: "main",
          },
        ],
        sessions: [
          {
            key: "t-api",
            tabId: "t-api",
            spaceId: "sp-api",
            paneId: "p-api",
            address: "term-api",
            workspaceKey: "local:/Users/alice/Projects/api",
            workspaceName: "api",
            accentKey: "rose",
            accentCustom: true,
            branch: "main",
            folder: "/Users/alice/Projects/api",
            displayPath: "~/Projects/api",
            machine: null,
            title: "Auth refactor",
            status: "working",
            focused: true,
            program: null,
          },
        ],
      },
    });
    assert.equal(vmRegistryOverride.pinnedItems[0].accentKey, "emerald");
    assert.equal(vmRegistryOverride.pinnedItems[0].accentCustom, true);
    assert.equal(vmRegistryOverride.recentItems[0].accentKey, "emerald");
    assert.equal(vmRegistryOverride.recentItems[0].accentCustom, true);

    // Non-git session whose cwd differs from its git space's folder MUST NOT inherit space.branch
    const vmDifferentFolder = dock.project({
      home: "/Users/alice",
      layout: makeLayout(),
      window: { platform: "macos", titlebar: "none" },
      spaces: [
        {
          ...makeSpace({
            id: "sp-git",
            name: "api",
            folder: "/Users/alice/Projects/api",
            active: true,
            tabs: [makeTab({ id: "t-scratch", active: true, status: "idle" })],
          }),
          branch: "main",
        },
      ],
      panes: [
        makePane({
          pane: "p-scratch",
          tab: "t-scratch",
          terminal: "term-scratch",
          title: "Scratch shell",
          cwd: "/tmp/non-git-scratch",
          status: "idle",
          focused: true,
        }),
      ],
      agents: [],
    });
    const scratchPill = vmDifferentFolder.recentItems.find((r) => r.tabId === "t-scratch");
    assert.ok(scratchPill);
    assert.equal(scratchPill.branch, null);
    assert.equal(scratchPill.tooltip.includes("⎇ main"), false);
  });

  it("formats rich hover tooltips with title, project, branch, machine, folder, status word, and action hint on all pinned and recent pills", () => {
    const recentTip = formatPillTooltip({
      zone: "recent",
      kind: "session",
      label: "Auth refactor",
      workspaceName: "api",
      branch: "feat/auth",
      machine: null,
      displayPath: "~/Projects/api",
      status: "working",
      dormant: false,
    });
    assert.match(recentTip, /Auth refactor/);
    assert.match(recentTip, /Working/);
    assert.match(recentTip, /\bapi\b/);
    assert.match(recentTip, /⎇ feat\/auth/);
    assert.match(recentTip, /This computer/);
    assert.match(recentTip, /~\/Projects\/api/);
    assert.match(recentTip, /Right-click or drag left to pin/);

    const pinnedRemoteBlockedTip = formatPillTooltip({
      zone: "pinned",
      kind: "session",
      label: "Deploy check",
      workspaceName: "ops",
      branch: "main",
      machine: "vps-prod",
      displayPath: "/srv/ops",
      status: "blocked",
      dormant: false,
    });
    assert.match(pinnedRemoteBlockedTip, /Deploy check/);
    assert.match(pinnedRemoteBlockedTip, /Needs you/);
    assert.match(pinnedRemoteBlockedTip, /\bops\b/);
    assert.match(pinnedRemoteBlockedTip, /⎇ main/);
    assert.match(pinnedRemoteBlockedTip, /vps-prod/);
    assert.match(pinnedRemoteBlockedTip, /\/srv\/ops/);
    assert.match(pinnedRemoteBlockedTip, /Right-click to unpin/);

    const dormantWsTip = formatPillTooltip({
      zone: "pinned",
      kind: "workspace",
      label: "web",
      branch: null,
      machine: null,
      displayPath: "~/Projects/web",
      status: null,
      dormant: true,
    });
    assert.match(dormantWsTip, /web/);
    assert.match(dormantWsTip, /Dormant/);
    assert.match(dormantWsTip, /This computer/);
    assert.match(dormantWsTip, /~\/Projects\/web/);
    assert.match(dormantWsTip, /Click to open, right-click to unpin/);

    const idleSessionTip = formatPillTooltip({
      zone: "recent",
      kind: "session",
      label: "Shell",
      workspaceName: "api",
      branch: null,
      machine: null,
      displayPath: "~/Projects/api",
      status: "idle",
      dormant: false,
    });
    assert.equal(/\b(Idle|Working|Needs you|Done|Dormant)\b/i.test(idleSessionTip), false);

    // Controller attaches formatted `tooltip` directly onto projected pinned and recent pills
    const fake = makeFakeFs();
    const bridge = makeSharedBridge(fake);
    const dock = createDockController(bridge.dockHost);
    bridge.sharedMap.set(SHARED_KEYS.PINS, [
      { kind: "workspace", key: "local:/Users/alice/Projects/api" },
      { kind: "session", key: "t-done" },
    ]);
    const vm = dock.project({
      home: "/Users/alice",
      layout: makeLayout(),
      window: { platform: "macos", titlebar: "none" },
      spaces: [
        {
          ...makeSpace({
            id: "sp-api",
            name: "api",
            folder: "/Users/alice/Projects/api",
            active: true,
            status: "done",
            tabs: [
              makeTab({ id: "t-done", status: "done", active: false }),
              makeTab({ id: "t-focus", status: "working", active: true }),
            ],
          }),
          branch: "release/v1.1",
        },
      ],
      panes: [
        {
          ...makePane({
            pane: "p-done",
            tab: "t-done",
            terminal: "td",
            title: "Docs update",
            cwd: "/Users/alice/Projects/api",
            status: "done",
          }),
          branch: "release/v1.1",
        },
        {
          ...makePane({
            pane: "p-focus",
            tab: "t-focus",
            terminal: "tf",
            title: "Build fix",
            cwd: "/Users/alice/Projects/api",
            status: "working",
            focused: true,
          }),
          branch: "release/v1.1",
        },
      ],
      agents: [],
    });

    assert.match(vm.pinnedItems[0].tooltip, /api/);
    assert.match(vm.pinnedItems[0].tooltip, /Done/);
    assert.match(vm.pinnedItems[0].tooltip, /⎇ release\/v1\.1/);
    assert.match(vm.pinnedItems[1].tooltip, /Docs update/);
    assert.match(vm.pinnedItems[1].tooltip, /Right-click to unpin/);
    assert.match(vm.recentItems[0].tooltip, /Build fix/);
    assert.match(vm.recentItems[0].tooltip, /Working/);
    assert.match(vm.recentItems[0].tooltip, /Right-click or drag left to pin/);
  });
});

describe("Focus Dock — Single-Row wheel pan, IDEA Multi-Row 38/70/102px resize, drag drop index, and narrow rail indicators", () => {
  it("pans Single-Row scrollX cleanly within [0, max(0, contentWidth - viewportWidth)] with zoom scaling and NEVER switches terminal focus", () => {
    const fake = makeFakeFs();
    const bridge = makeSharedBridge(fake);
    const dock = createDockController(bridge.dockHost);
    const layout = createDockLayout();

    // Report window-pixel sizes at zoom=2 -> logical viewportW=300, contentW=620 => maxScrollX=320
    layout.measure({ zoom: 2, viewportWidth: 600 });
    layout.measure({ zoom: 2, contentWidth: 1240 });

    const vm0 = dock.sync({
      layout: makeLayout({ tabsPx: 38 }),
      window: { platform: "macos", titlebar: "none" },
      settings: { zoom: 2 },
      spaces: [],
      wrappedHeight: layout.rows().wrappedHeight,
    });
    assert.equal(vm0.dockMode, "single-row");
    layout.setDockMode(vm0.dockMode);
    assert.equal(layout.scroll().scrollX, 0);
    assert.equal(layout.scroll().maxScrollX, 320);

    // Wheel down / swipe forward (negative delta.y) pans right (positive scrollX)
    assert.equal(layout.wheel({ delta: { x: 0, y: -120 } }), 120);
    // Horizontal wheel delta takes precedence when |delta.x| > |delta.y|
    assert.equal(layout.wheel({ delta: { x: -100, y: -10 } }), 220);
    // Line-based wheel delta multiplies by line step and clamps at maxScrollX (320)
    assert.equal(layout.wheel({ delta: { x: 0, y: 0 }, delta_lines: { x: 0, y: -10 } }), 320);
    // Wheel up clamps cleanly at 0
    assert.equal(layout.wheel({ delta: { x: 0, y: 900 } }), 0);

    // Pan to 280, then widen viewport so maxScrollX drops to 120 -> scrollX re-clamps to 120!
    layout.wheel({ delta: { x: 0, y: -280 } });
    layout.measure({ zoom: 2, viewportWidth: 1000 }); // logical 500, content 620 => maxScrollX = 120
    assert.equal(layout.scroll().scrollX, 120);
    assert.equal(layout.scroll().maxScrollX, 120);

    // Zero focus-switching commands emitted by syncing and wheel panning!
    assert.deepEqual(bridge.dockCalls.run, []);
  });

  it("resizes top tabs slot across 38 / 70 / 102px in IDEA Multi-Row mode with zoom division, guards redundant layout.resize calls, and restores 38px on switch back to single-row", async () => {
    const fake = makeFakeFs();
    const bridge = makeSharedBridge(fake);
    const sidebar = createArborController(bridge.sidebarHost);
    const dock = createDockController(bridge.dockHost);
    const layout = createDockLayout();
    await sidebar.loadPersistence();

    const makeSnap = ({ tabsPx = 38, zoom = 1 } = {}) => ({
      layout: makeLayout({ tabsPx }),
      window: { platform: "macos", titlebar: "none" },
      settings: { zoom },
      spaces: [],
      wrappedHeight: layout.rows().wrappedHeight,
    });

    // Switch to IDEA Multi-Row mode in Arbor Settings
    sidebar.registry.updateSettings({ dockMode: "multi-row" });

    // 1 row wrapped height (34 logical px = 68 window px at zoom=2) -> stays 38px (no resize needed)
    layout.measure({ zoom: 2, wrappedHeight: 68 });
    const vm1 = dock.sync(makeSnap({ tabsPx: 38, zoom: 2 }));
    assert.equal(vm1.dockMode, "multi-row");
    assert.equal(vm1.targetDockHeight, 38);
    assert.equal(vm1.verticalOverflow, false);
    assert.deepEqual(bridge.dockCalls.run, []);

    // 2 rows wrapped height (68 logical px = 136 window px at zoom=2) -> emits layout.resize 70 ONCE
    layout.measure({ zoom: 2, wrappedHeight: 136 });
    const vm2 = dock.sync(makeSnap({ tabsPx: 38, zoom: 2 }));
    assert.equal(vm2.targetDockHeight, 70);
    assert.equal(vm2.verticalOverflow, false);
    assert.deepEqual(bridge.dockCalls.run, [{ cmd: "layout.resize", args: { id: "tabs", px: 70 } }]);

    // Re-syncing before layout echoes 70 MUST NOT spam duplicate layout.resize calls
    dock.sync(makeSnap({ tabsPx: 38, zoom: 2 }));
    assert.equal(bridge.dockCalls.run.length, 1);

    // Layout echoes 70, then pills wrap to 4 rows (136 logical px = 272 window px at zoom=2)
    // -> caps at 102px with verticalOverflow: true!
    layout.measure({ zoom: 2, wrappedHeight: 272 });
    const vm4 = dock.sync(makeSnap({ tabsPx: 70, zoom: 2 }));
    assert.equal(vm4.targetDockHeight, 102);
    assert.equal(vm4.verticalOverflow, true);
    assert.deepEqual(bridge.dockCalls.run.at(-1), { cmd: "layout.resize", args: { id: "tabs", px: 102 } });

    // Switch back to single-row while layout is at 102px -> restores 38px once!
    bridge.dockCalls.run.length = 0;
    sidebar.registry.updateSettings({ dockMode: "single-row" });
    const vmSingle = dock.sync(makeSnap({ tabsPx: 102, zoom: 2 }));
    assert.equal(vmSingle.dockMode, "single-row");
    assert.equal(vmSingle.targetDockHeight, 38);
    assert.deepEqual(bridge.dockCalls.run, [{ cmd: "layout.resize", args: { id: "tabs", px: 38 } }]);

    // Once layout echoes 38px, no further resize emitted
    bridge.dockCalls.run.length = 0;
    dock.sync(makeSnap({ tabsPx: 38, zoom: 2 }));
    assert.deepEqual(bridge.dockCalls.run, []);
  });

  it("tracks pinned pill bounds across reorders and scroll and surfaces pinned/active indicators in narrow <160px sidebar rail", async () => {
    const fake = makeFakeFs();
    const bridge = makeSharedBridge(fake);
    const sidebar = createArborController(bridge.sidebarHost);
    const dock = createDockController(bridge.dockHost);
    const layout = createDockLayout();
    await sidebar.loadPersistence();

    // Bounds tracking invalidates stale bounds across reorders, wheel scroll, and unpins
    const pillsInitial = [
      { id: "workspace:a", width: 80 },
      { id: "workspace:b", width: 100 },
      { id: "workspace:c", width: 90 },
    ];
    for (const p of pillsInitial) layout.recordPill(p.id, { width: p.width }, 1);
    layout.measure({ viewportWidth: 320, origin: { left: 10, top: 6 } });
    // Record hovered bounds before reorder/scroll
    layout.recordPill("workspace:a", { bounds: { x: 10, y: 7, width: 80, height: 28 } }, 1);
    layout.recordPill("workspace:b", { bounds: { x: 96, y: 7, width: 100, height: 28 } }, 1);
    layout.recordPill("workspace:c", { bounds: { x: 202, y: 7, width: 90, height: 28 } }, 1);

    // After reorder to [c, a, b], stale bounds MUST be invalidated so geometry reflects the new flush order!
    const reorderedLayout = layout.pinnedLayout({
      pinnedItems: [{ id: "workspace:c" }, { id: "workspace:a" }, { id: "workspace:b" }],
      dockMode: "single-row",
      scrollX: 0,
      lightsPadding: 10,
    });
    assert.deepEqual(
      reorderedLayout.pinnedBounds.map((b) => ({ left: b.left, right: b.right })),
      [
        { left: 10, right: 100 },
        { left: 100, right: 180 },
        { left: 180, right: 280 },
      ],
    );

    // After wheel scrollX = 50, bounds shift left by 50px cleanly without stale pre-scroll boxes!
    const scrolledLayout = layout.pinnedLayout({
      pinnedItems: [{ id: "workspace:c" }, { id: "workspace:a" }, { id: "workspace:b" }],
      dockMode: "single-row",
      scrollX: 50,
      lightsPadding: 10,
    });
    assert.deepEqual(
      scrolledLayout.pinnedBounds.map((b) => ({ left: b.left, right: b.right })),
      [
        { left: -40, right: 50 },
        { left: 50, right: 130 },
        { left: 130, right: 230 },
      ],
    );

    // Multi-row layout estimation synthesizes row-wrapped pillBounds + dividerBounds even without hover
    layout.measure({ viewportWidth: 195, origin: { left: 10, top: 0 } });
    const multiLayout = layout.pinnedLayout({
      pinnedItems: [{ id: "workspace:c" }, { id: "workspace:a" }, { id: "workspace:b" }],
      dockMode: "multi-row",
      scrollX: 0,
      lightsPadding: 10,
    });
    // Row 0 fits c (90) + a (80) = 170 <= 195; b (100) wraps to Row 1 (top = 34)
    assert.equal(multiLayout.pinnedBounds[0].top, 0);
    assert.equal(multiLayout.pinnedBounds[1].top, 0);
    assert.equal(multiLayout.pinnedBounds[2].top, 34);
    assert.equal(multiLayout.dividerBounds.top >= 34, true);

    // Narrow <160px sidebar rail includes pinned active and pinned Dormant Workspaces with pinned/status indicators
    const snapLive = {
      home: "/Users/alice",
      now: 10_000,
      layout: makeLayout({ sidebarPx: 76 }),
      window: { platform: "macos", titlebar: "none" },
      spaces: [
        makeSpace({
          id: "sp-api",
          name: "api",
          folder: "/Users/alice/Projects/api",
          active: true,
          status: "working",
          tabs: [makeTab({ id: "t-api", status: "working", active: true })],
        }),
        makeSpace({
          id: "sp-web",
          name: "web",
          folder: "/Users/alice/Projects/web",
          status: "idle",
          tabs: [makeTab({ id: "t-web", status: "idle" })],
        }),
      ],
      panes: [
        makePane({ pane: "p-api", tab: "t-api", terminal: "ta", cwd: "/Users/alice/Projects/api", status: "working", focused: true }),
        makePane({ pane: "p-web", tab: "t-web", terminal: "tw", cwd: "/Users/alice/Projects/web", status: "idle" }),
      ],
      agents: [],
      machines: [{ name: null, layout: "ready" }],
    };
    sidebar.sync(snapLive);
    sidebar.pins.apply({ type: "toggle", item: { kind: "workspace", key: "local:/Users/alice/Projects/web" } }).pinned;

    // Close `web` so it becomes Dormant while remaining pinned
    const vmNarrow = sidebar.sync({
      ...snapLive,
      spaces: [snapLive.spaces[0]],
      panes: [snapLive.panes[0]],
    });
    assert.equal(vmNarrow.narrow, true);
    assert.deepEqual(
      vmNarrow.rail.machines[0].workspaces.map((r) => ({
        label: r.name,
        pinned: r.pinned,
        dormant: r.dormant,
        statuses: r.sessions.map((s) => s.status),
      })),
      [
        { label: "api", pinned: false, dormant: false, statuses: ["working"] },
        { label: "web", pinned: true, dormant: true, statuses: [] },
      ],
    );
  });
});

describe("Focus Dock v1.2 — pill folder fallback, quick launch (+), and dismiss (x)", () => {
  it("falls back cleanly to non-empty folder on Session and Workspace pills even when dockContext omits folder", () => {
    const fake = makeFakeFs();
    const bridge = makeSharedBridge(fake);
    const dock = createDockController(bridge.dockHost);
    bridge.sharedMap.set(SHARED_KEYS.PINS, [
      { kind: "workspace", key: "local:/Users/alice/Projects/api" },
      { kind: "workspace", key: "local:empty-ws" },
    ]);

    const vm = dock.project({
      home: "/Users/alice",
      layout: makeLayout(),
      window: { platform: "macos", titlebar: "none" },
      spaces: [
        makeSpace({
          id: "sp-api",
          name: "api",
          folder: "/Users/alice/Projects/api",
          active: true,
          tabs: [
            makeTab({ id: "t-from-space", active: true }),
            makeTab({ id: "t-empty", active: false }),
          ],
        }),
      ],
      panes: [],
      dockContext: {
        workspaces: [
          {
            key: "local:/Users/alice/Projects/api",
            name: "api",
            folder: "",
            machine: null,
            dormant: false,
            active: true,
            status: "idle",
            primarySpaceId: "sp-api",
            latestSession: { tabId: "t-from-space", paneId: null, spaceId: "sp-api", address: null },
          },
          {
            key: "local:empty-ws",
            name: "scratch",
            folder: "",
            machine: null,
            dormant: true,
            active: false,
            status: null,
            primarySpaceId: null,
            latestSession: null,
          },
        ],
        sessions: [
          {
            key: "t-from-space",
            tabId: "t-from-space",
            spaceId: "sp-api",
            paneId: null,
            workspaceKey: "local:/Users/alice/Projects/api",
            workspaceName: "api",
            folder: "",
            machine: null,
            title: "Space fallback",
            status: "idle",
            focused: true,
          },
          {
            key: "t-empty",
            tabId: "t-empty",
            spaceId: null,
            paneId: null,
            workspaceKey: "local:empty-ws",
            workspaceName: "scratch",
            folder: "",
            machine: null,
            title: "Home fallback",
            status: "idle",
            focused: false,
          },
        ],
      },
    });

    assert.equal(vm.pinnedItems[0].folder, "/Users/alice/Projects/api");
    assert.equal(vm.pinnedItems[1].folder, "~");
    assert.equal(vm.recentItems[0].folder, "/Users/alice/Projects/api");

    // Focus the second session (no folder anywhere) -> falls back to "~"
    const vm2 = dock.project({
      home: "/Users/alice",
      layout: makeLayout(),
      window: { platform: "macos", titlebar: "none" },
      spaces: [],
      panes: [],
      dockContext: {
        workspaces: [],
        sessions: [
          {
            key: "t-empty",
            tabId: "t-empty",
            spaceId: null,
            paneId: null,
            workspaceKey: "local:empty-ws",
            workspaceName: "scratch",
            folder: "",
            machine: null,
            title: "Home fallback",
            status: "idle",
            focused: true,
          },
        ],
      },
    });
    assert.equal(vm2.recentItems[0].folder, "~");
  });

  it("handles pill [+] plain click (Quick Launch popup) and Alt+Click (immediate terminal via tab.new vs space.new, including shared multi-worktree Spaces and remote machines)", () => {
    const fake = makeFakeFs();
    const bridge = makeSharedBridge(fake);
    const dock = createDockController(bridge.dockHost);

    // Null pill -> safe no-op
    assert.equal(dock.handlePillPlus(null), null);

    // 1. Plain click on Session pill with branch -> Quick Launch popup with targetKind: "branch-group"
    const branchSessionPill = {
      id: "session:t-wt",
      zone: "recent",
      kind: "session",
      key: "t-wt",
      tabId: "t-wt",
      spaceId: "sp-main",
      workspaceKey: "local:/Users/alice/Projects/repo",
      workspaceName: "repo",
      folder: "/Users/alice/Projects/repo-wt/",
      machine: null,
      branch: "feat/dock-v12",
      label: "Claude Code",
    };
    const menuRes = dock.handlePillPlus(branchSessionPill, {
      modifiers: { alt: false },
      at: { x: 240, y: 40 },
    });
    assert.deepEqual(menuRes, { action: "menu" });
    assert.deepEqual(bridge.dockCalls.openOverlay.at(-1), {
      mod: "arbor-sidebar",
      kind: "popup",
      width: 248,
      height: 360,
      at: { x: 240, y: 40 },
      props: {
        overlayMode: "quick-launch",
        targetKind: "branch-group",
        workspaceKey: "local:/Users/alice/Projects/repo",
        workspaceName: "repo",
        folder: "/Users/alice/Projects/repo-wt",
        machine: null,
        branch: "feat/dock-v12",
        spaceId: "sp-main",
      },
    });

    // 2. Plain click on Session pill without branch & without workspaceName -> targetKind: "workspace", workspaceName falls back to folderBasename
    const plainSessionPill = {
      id: "session:t-shell",
      zone: "pinned",
      kind: "session",
      key: "t-shell",
      tabId: "t-shell",
      spaceId: "sp-tools",
      workspaceKey: null,
      workspaceName: null,
      folder: "/Users/alice/tools",
      machine: null,
      branch: null,
      label: "zsh",
    };
    assert.deepEqual(dock.handlePillPlus(plainSessionPill), { action: "menu" });
    assert.deepEqual(bridge.dockCalls.openOverlay.at(-1), {
      mod: "arbor-sidebar",
      kind: "popup",
      width: 248,
      height: 360,
      props: {
        overlayMode: "quick-launch",
        targetKind: "workspace",
        workspaceKey: null,
        workspaceName: "tools",
        folder: "/Users/alice/tools",
        machine: null,
        branch: null,
        spaceId: "sp-tools",
      },
    });

    // 3. Plain click on Pinned Workspace pill -> targetKind: "workspace", spaceId from primarySpaceId
    const wsPill = {
      id: "workspace:vps:/srv/ops",
      zone: "pinned",
      kind: "workspace",
      key: "vps:/srv/ops",
      workspaceKey: "vps:/srv/ops",
      label: "ops",
      folder: "/srv/ops",
      machine: "vps",
      branch: "main",
      primarySpaceId: "vps/sp-ops",
      dormant: false,
    };
    assert.deepEqual(dock.handlePillPlus(wsPill, { at: { x: 88, y: 38 } }), { action: "menu" });
    assert.deepEqual(bridge.dockCalls.openOverlay.at(-1), {
      mod: "arbor-sidebar",
      kind: "popup",
      width: 248,
      height: 360,
      at: { x: 88, y: 38 },
      props: {
        overlayMode: "quick-launch",
        targetKind: "workspace",
        workspaceKey: "vps:/srv/ops",
        workspaceName: "ops",
        folder: "/srv/ops",
        machine: "vps",
        branch: "main",
        spaceId: "vps/sp-ops",
      },
    });

    // 4. Alt+Click on multi-worktree shared Space Session -> tab.new in parent spaceId with worktree folder!
    const openSpaces = [
      makeSpace({
        id: "sp-main",
        name: "repo",
        folder: "/Users/alice/Projects/repo",
        machine: null,
        tabs: [makeTab({ id: "t-main" }), makeTab({ id: "t-wt" })],
      }),
      makeSpace({
        id: "vps/sp-ops",
        name: "ops",
        folder: "/srv/ops",
        machine: "vps",
        tabs: [makeTab({ id: "vps/t-ops" })],
      }),
    ];
    const openPanes = [
      makePane({ pane: "p-main", tab: "t-main", terminal: "tm", cwd: "/Users/alice/Projects/repo" }),
      makePane({ pane: "p-wt", tab: "t-wt", terminal: "tw", cwd: "/Users/alice/Projects/repo-wt" }),
      makePane({ pane: "vps/p-ops", tab: "vps/t-ops", terminal: "vps/to", cwd: "/srv/ops" }),
    ];

    const altSharedRes = dock.handlePillPlus(branchSessionPill, {
      modifiers: { alt: true },
      spaces: openSpaces,
      panes: openPanes,
    });
    assert.deepEqual(altSharedRes, {
      action: "terminal",
      cmd: "tab.new",
      args: { space: "sp-main", folder: "/Users/alice/Projects/repo-wt" },
    });
    assert.deepEqual(bridge.dockCalls.run.at(-1), {
      cmd: "tab.new",
      args: { space: "sp-main", folder: "/Users/alice/Projects/repo-wt" },
    });

    // 5. Alt+Click when another open Space matches folder directly on same machine -> prefers folder match
    const separateWtSpace = makeSpace({
      id: "sp-wt",
      name: "repo-wt",
      folder: "/Users/alice/Projects/repo-wt",
      machine: null,
      tabs: [makeTab({ id: "t-wt-own" })],
    });
    const altFolderRes = dock.handlePillPlus(branchSessionPill, {
      modifiers: { alt: true },
      spaces: [...openSpaces, separateWtSpace],
      panes: openPanes,
    });
    assert.deepEqual(altFolderRes, {
      action: "terminal",
      cmd: "tab.new",
      args: { space: "sp-wt", folder: "/Users/alice/Projects/repo-wt" },
    });

    // 6. Alt+Click on Dormant Pinned Workspace (no matching open space) -> space.new with machine: "" (local) or remote machine
    const dormantLocalPill = {
      id: "workspace:local:/Users/alice/Projects/web",
      zone: "pinned",
      kind: "workspace",
      key: "local:/Users/alice/Projects/web",
      label: "web",
      folder: "/Users/alice/Projects/web",
      machine: null,
      branch: null,
      primarySpaceId: null,
      dormant: true,
    };
    const altDormantRes = dock.handlePillPlus(dormantLocalPill, {
      modifiers: { alt: true },
      spaces: openSpaces,
      panes: openPanes,
    });
    assert.deepEqual(altDormantRes, {
      action: "terminal",
      cmd: "space.new",
      args: { folder: "/Users/alice/Projects/web", machine: "" },
    });
    assert.deepEqual(bridge.dockCalls.run.at(-1), {
      cmd: "space.new",
      args: { folder: "/Users/alice/Projects/web", machine: "" },
    });

    // 7. Alt+Click on Dormant Remote Workspace -> isolates by machine (doesn't match local spaces) and passes machine name
    const dormantRemotePill = {
      id: "workspace:vps2:/Users/alice/Projects/repo",
      zone: "pinned",
      kind: "workspace",
      key: "vps2:/Users/alice/Projects/repo",
      label: "repo",
      folder: "/Users/alice/Projects/repo",
      machine: "vps2",
      branch: null,
      primarySpaceId: null,
      dormant: true,
    };
    const altRemoteRes = dock.handlePillPlus(dormantRemotePill, {
      modifiers: { alt: true },
      spaces: openSpaces,
      panes: openPanes,
    });
    assert.deepEqual(altRemoteRes, {
      action: "terminal",
      cmd: "space.new",
      args: { folder: "/Users/alice/Projects/repo", machine: "vps2" },
    });
  });

  it("handles strip-end global + against the active Workspace on both local and remote machines (plain menu, Alt terminal, Shift/Cmd/Ctrl primary agent)", () => {
    const fake = makeFakeFs();
    const bridge = makeSharedBridge(fake);
    const dock = createDockController(bridge.dockHost);

    // No open spaces -> safe no-op
    assert.equal(dock.handleStripPlus({ spaces: [], panes: [] }), null);

    const localSpace = {
      ...makeSpace({
        id: "sp-api",
        name: "api",
        folder: "/Users/alice/Projects/api",
        machine: null,
        active: true,
        tabs: [makeTab({ id: "t-api", active: true })],
      }),
      branch: "feat/flush",
    };
    const remoteSpace = {
      ...makeSpace({
        id: "vps/sp-ops",
        name: "ops",
        folder: "/srv/ops",
        machine: "vps",
        active: false,
        tabs: [makeTab({ id: "vps/t-ops", active: false })],
      }),
      branch: "main",
    };
    const panes = [
      {
        ...makePane({
          pane: "p-api",
          tab: "t-api",
          terminal: "term-api",
          cwd: "/Users/alice/Projects/api",
          focused: true,
        }),
        branch: "feat/flush",
      },
      {
        ...makePane({
          pane: "vps/p-ops",
          tab: "vps/t-ops",
          terminal: "vps/term-ops",
          cwd: "/srv/ops/deploy",
          focused: false,
        }),
        branch: "main",
      },
    ];

    // 1. Plain click targets active local Workspace -> opens quick-launch popup anchored at `at`
    const localMenu = dock.handleStripPlus({
      spaces: [localSpace, remoteSpace],
      panes,
      at: { x: 640, y: 42 },
    });
    assert.deepEqual(localMenu, { action: "menu" });
    assert.deepEqual(bridge.dockCalls.openOverlay.at(-1), {
      mod: "arbor-sidebar",
      kind: "popup",
      width: 248,
      height: 360,
      at: { x: 640, y: 42 },
      props: {
        overlayMode: "quick-launch",
        targetKind: "workspace",
        workspaceKey: "local:/Users/alice/Projects/api",
        workspaceName: "api",
        folder: "/Users/alice/Projects/api",
        machine: null,
        branch: "feat/flush",
        spaceId: "sp-api",
      },
    });

    // 2. Plain click when remote Space is active -> preserves remote machine & live pane cwd
    const remoteSpaces = [
      { ...localSpace, active: false },
      { ...remoteSpace, active: true },
    ];
    const remotePanes = [
      { ...panes[0], focused: false },
      { ...panes[1], focused: true },
    ];
    assert.deepEqual(
      dock.handleStripPlus({ spaces: remoteSpaces, panes: remotePanes, at: { x: 700, y: 42 } }),
      { action: "menu" },
    );
    assert.deepEqual(bridge.dockCalls.openOverlay.at(-1).props, {
      overlayMode: "quick-launch",
      targetKind: "workspace",
      workspaceKey: "vps:/srv/ops/deploy",
      workspaceName: "ops",
      folder: "/srv/ops/deploy",
      machine: "vps",
      branch: "main",
      spaceId: "vps/sp-ops",
    });

    // 3. Alt+Click on remote active Workspace -> direct tab.new in remote space with remote folder
    const altRemote = dock.handleStripPlus({
      modifiers: { alt: true },
      spaces: remoteSpaces,
      panes: remotePanes,
    });
    assert.deepEqual(altRemote, {
      action: "terminal",
      cmd: "tab.new",
      args: { space: "vps/sp-ops", folder: "/srv/ops/deploy" },
    });

    // 4. Shift+Click with installed agents (honoring defaultAgent setting) -> direct primary agent launch
    bridge.sharedMap.set(SHARED_KEYS.SETTINGS, { defaultAgent: "codex" });
    const installedAgents = [
      { key: "claude", name: "Claude Code", installed: true, run: ["claude"] },
      { key: "codex", name: "Codex", installed: true, run: ["codex"] },
    ];
    const shiftLocal = dock.handleStripPlus({
      modifiers: { shift: true },
      spaces: [localSpace, remoteSpace],
      panes,
      agents: installedAgents,
    });
    assert.deepEqual(shiftLocal, {
      action: "agent",
      agent: "codex",
      cmd: "tab.new",
      args: { space: "sp-api", folder: "/Users/alice/Projects/api", argv: ["codex"] },
    });

    // 5. Shift+Click with zero installed agents -> falls back cleanly to quick-launch menu
    const shiftFallback = dock.handleStripPlus({
      modifiers: { shift: true },
      spaces: [localSpace, remoteSpace],
      panes,
      agents: [{ key: "claude", name: "Claude Code", installed: false, run: ["claude"] }],
      at: { x: 640, y: 42 },
    });
    assert.deepEqual(shiftFallback, { action: "menu" });
  });

  it("× never ends a Session: it unpins, closes the Dock Tab, or dismisses the Recent pill; endSession runs tab.close", async () => {
    const fake = makeFakeFs();
    const bridge = makeSharedBridge(fake);
    const sidebar = createArborController(bridge.sidebarHost);
    const dock = createDockController(bridge.dockHost);
    await sidebar.loadPersistence();

    const snap = {
      home: "/Users/alice",
      now: 10_000,
      layout: makeLayout(),
      window: { platform: "macos", titlebar: "none" },
      spaces: [
        makeSpace({
          id: "sp-api",
          name: "api",
          folder: "/Users/alice/Projects/api",
          active: true,
          tabs: [
            makeTab({ id: "t-pin", active: false }),
            makeTab({ id: "t-recent", active: true }),
          ],
        }),
      ],
      panes: [
        makePane({ pane: "p-pin", tab: "t-pin", terminal: "tp", title: "Pinned task", cwd: "/Users/alice/Projects/api" }),
        makePane({ pane: "p-recent", tab: "t-recent", terminal: "tr", title: "Recent task", cwd: "/Users/alice/Projects/api", focused: true }),
      ],
      agents: [],
      machines: [{ name: null, layout: "ready" }],
    };

    sidebar.sync(snap);
    sidebar.pins.apply({ type: "toggle", item: { kind: "workspace", key: "local:/Users/alice/Projects/api" } }).pinned;
    sidebar.pins.apply({ type: "toggle", item: { ...{
      tabId: "t-pin",
      spaceId: "sp-api",
      paneId: "p-pin",
      workspaceKey: "local:/Users/alice/Projects/api",
      title: "Pinned task",
    }, kind: "session" } }).pinned;
    sidebar.sync(snap);

    const vm = dock.sync(snap);
    assert.equal(dock.dismissPill(null), null);

    // 1. Dismissing Pinned Workspace unpins without closing any tabs
    const wsPill = vm.pinnedItems.find((p) => p.kind === "workspace");
    const wsRes = dock.dismissPill(wsPill);
    assert.deepEqual(wsRes, {
      action: "unpin",
      kind: "workspace",
      key: "local:/Users/alice/Projects/api",
    });
    assert.deepEqual(bridge.dockCalls.run, []);
    assert.deepEqual(
      bridge.sharedMap.get(SHARED_KEYS.PINS).map((p) => `${p.kind}:${p.key}`),
      ["session:t-pin"],
    );

    // 2. × on a Pinned Session unpins it without closing it; in Dock Tabs mode it stays as a tab
    const pinnedSessPill = vm.pinnedItems.find((p) => p.kind === "session");
    assert.equal(pinnedSessPill.closeAction, "unpin");
    assert.deepEqual(dock.dismissPill(pinnedSessPill), { action: "unpin", kind: "session", key: "t-pin" });
    assert.deepEqual(bridge.dockCalls.run, []);
    assert.deepEqual(bridge.sharedMap.get(SHARED_KEYS.PINS), []);
    const vmTabs = dock.sync(snap);
    assert.deepEqual(vmTabs.recentItems.map((r) => r.tabId), ["t-recent", "t-pin"]);
    assert.ok(vmTabs.recentItems.every((r) => r.closeAction === "close-tab"));

    // 3. × on a Dock Tab closes only the tab
    assert.deepEqual(dock.dismissPill(vmTabs.recentItems[1]), { action: "close-tab", tabId: "t-pin" });
    assert.deepEqual(bridge.dockCalls.run, []);
    assert.deepEqual(dock.sync(snap).recentItems.map((r) => r.tabId), ["t-recent"]);

    // 4. Legacy persisted dockRightZone="recent" still resolves to Dock Tabs ("close-tab")
    sidebar.registry.updateSettings({ dockRightZone: "recent" });
    sidebar.sync(snap);
    const vmLegacyRecent = dock.sync(snap);
    assert.equal(vmLegacyRecent.dockRightZone, "tabs");
    const tabPill = vmLegacyRecent.recentItems.find((p) => p.tabId === "t-recent");
    assert.equal(tabPill.closeAction, "close-tab");
    assert.deepEqual(dock.dismissPill(tabPill), { action: "close-tab", tabId: "t-recent" });
    assert.deepEqual(bridge.dockCalls.run, []);
    assert.deepEqual(dock.sync(snap).recentItems.map((r) => r.tabId), []);

    // 5. endSession is the one path that ends a Session
    assert.deepEqual(dock.endSession(tabPill), { action: "close-session", tabId: "t-recent" });
    assert.deepEqual(bridge.dockCalls.run.at(-1), { cmd: "tab.close", args: { id: "t-recent" } });
  });

  it("prevents 1-frame flicker when ending a focused Session while dockContext is still stale", () => {
    const fake = makeFakeFs();
    const bridge = makeSharedBridge(fake);
    const dock = createDockController(bridge.dockHost);

    const staleContext = {
      workspaces: [
        {
          key: "local:/Users/alice/Projects/api",
          name: "api",
          folder: "/Users/alice/Projects/api",
          displayPath: "~/Projects/api",
          machine: null,
          dormant: false,
          active: true,
          status: "working",
          primarySpaceId: "sp-api",
          accentKey: "indigo",
          inlineBranch: "main",
          latestSession: { tabId: "t-focus", paneId: "p-focus", spaceId: "sp-api", address: "tf" },
        },
      ],
      sessions: [
        {
          key: "t-focus",
          tabId: "t-focus",
          spaceId: "sp-api",
          paneId: "p-focus",
          address: "tf",
          workspaceKey: "local:/Users/alice/Projects/api",
          workspaceName: "api",
          accentKey: "indigo",
          branch: "main",
          folder: "/Users/alice/Projects/api",
          displayPath: "~/Projects/api",
          machine: null,
          title: "Focused task",
          status: "working",
          focused: true,
          program: null,
        },
        {
          key: "t-pinned-focus",
          tabId: "t-pinned-focus",
          spaceId: "sp-api",
          paneId: "p-pinned",
          address: "tp",
          workspaceKey: "local:/Users/alice/Projects/api",
          workspaceName: "api",
          accentKey: "indigo",
          branch: "main",
          folder: "/Users/alice/Projects/api",
          displayPath: "~/Projects/api",
          machine: null,
          title: "Pinned task",
          status: "idle",
          focused: false,
          program: null,
        },
      ],
    };

    const staleSpaces = [
      makeSpace({
        id: "sp-api",
        name: "api",
        folder: "/Users/alice/Projects/api",
        active: true,
        tabs: [
          makeTab({ id: "t-focus", active: true }),
          makeTab({ id: "t-pinned-focus", active: false }),
        ],
      }),
    ];

    bridge.sharedMap.set(SHARED_KEYS.PINS, [{ kind: "session", key: "t-pinned-focus" }]);

    // Initial projection surfaces t-pinned-focus in pinnedItems and t-focus in recentItems
    const vm0 = dock.project({
      home: "/Users/alice",
      layout: makeLayout(),
      window: { platform: "macos", titlebar: "none" },
      spaces: staleSpaces,
      panes: [],
      dockContext: staleContext,
    });
    assert.deepEqual(vm0.pinnedItems.map((p) => p.tabId), ["t-pinned-focus"]);
    assert.deepEqual(vm0.recentItems.map((p) => p.tabId), ["t-focus"]);

    // Dismiss focused recent session t-focus, then immediately re-project with stale dockContext
    dock.endSession(vm0.recentItems[0]);
    const vmStaleAfterRecentClose = dock.project({
      home: "/Users/alice",
      layout: makeLayout(),
      window: { platform: "macos", titlebar: "none" },
      spaces: staleSpaces,
      panes: [],
      dockContext: staleContext,
    });
    assert.deepEqual(
      vmStaleAfterRecentClose.recentItems.map((p) => p.tabId),
      [],
      "stale dockContext must NOT re-surface just-closed focused Recent Session",
    );

    // Dismiss pinned session t-pinned-focus and pass explicit stale pins + stale dockContext -> must NOT flicker back
    dock.endSession(vm0.pinnedItems[0]);
    const vmStaleAfterPinnedClose = dock.project({
      home: "/Users/alice",
      layout: makeLayout(),
      window: { platform: "macos", titlebar: "none" },
      spaces: staleSpaces,
      panes: [],
      pins: [{ kind: "session", key: "t-pinned-focus" }],
      dockContext: staleContext,
    });
    assert.deepEqual(vmStaleAfterPinnedClose.pinnedItems, []);
    assert.deepEqual(vmStaleAfterPinnedClose.recentItems, []);

    // Once dockContext drops the closed tabs, closingTabIds prunes cleanly
    const vmClean = dock.project({
      home: "/Users/alice",
      layout: makeLayout(),
      window: { platform: "macos", titlebar: "none" },
      spaces: [],
      panes: [],
      dockContext: { workspaces: staleContext.workspaces, sessions: [] },
    });
    assert.deepEqual(vmClean.pinnedItems, []);
    assert.deepEqual(vmClean.recentItems, []);
  });

  it("keeps branch: null on multi-branch Workspace pills when dockContext sets inlineBranch: null", () => {
    const fake = makeFakeFs();
    const bridge = makeSharedBridge(fake);
    const dock = createDockController(bridge.dockHost);
    bridge.sharedMap.set(SHARED_KEYS.PINS, [
      { kind: "workspace", key: "local:/Users/alice/Projects/repo" },
      { kind: "workspace", key: "local:/Users/alice/Projects/legacy" },
    ]);

    const vm = dock.project({
      home: "/Users/alice",
      layout: makeLayout(),
      window: { platform: "macos", titlebar: "none" },
      spaces: [
        {
          ...makeSpace({
            id: "sp-repo",
            name: "repo",
            folder: "/Users/alice/Projects/repo",
            active: true,
            tabs: [makeTab({ id: "t-main", active: true })],
          }),
          branch: "main",
        },
        {
          ...makeSpace({
            id: "sp-legacy",
            name: "legacy",
            folder: "/Users/alice/Projects/legacy",
            active: false,
            tabs: [makeTab({ id: "t-leg" })],
          }),
          branch: "release",
        },
      ],
      panes: [],
      dockContext: {
        workspaces: [
          {
            key: "local:/Users/alice/Projects/repo",
            name: "repo",
            folder: "/Users/alice/Projects/repo",
            displayPath: "~/Projects/repo",
            machine: null,
            dormant: false,
            active: true,
            status: "idle",
            primarySpaceId: "sp-repo",
            inlineBranch: null,
            latestSession: null,
          },
          {
            key: "local:/Users/alice/Projects/legacy",
            name: "legacy",
            folder: "/Users/alice/Projects/legacy",
            displayPath: "~/Projects/legacy",
            machine: null,
            dormant: false,
            active: false,
            status: "idle",
            primarySpaceId: "sp-legacy",
            // Intentionally omits `inlineBranch` to verify fallback to `space?.branch`
            latestSession: null,
          },
        ],
        sessions: [],
      },
    });

    const multiBranchPill = vm.pinnedItems.find((p) => p.key === "local:/Users/alice/Projects/repo");
    const legacyPill = vm.pinnedItems.find((p) => p.key === "local:/Users/alice/Projects/legacy");

    assert.equal(multiBranchPill.branch, null);
    assert.equal(multiBranchPill.tooltip.includes("⎇ main"), false);
    assert.equal(legacyPill.branch, "release");
    assert.match(legacyPill.tooltip, /⎇ release/);

    // Plain click [+] on multi-branch Workspace pill passes branch: null
    dock.handlePillPlus(multiBranchPill);
    assert.equal(bridge.dockCalls.openOverlay.at(-1).props.branch, null);
  });

  it("renders pure Variant A Bottom-Rail borderless flush tabs with zero leading dot (untinted chrome + inset/full-width bottom rail), M1 elastic sizing, zero-overlap 22px trailing slot (status -> x), quiet strip-end +, and stop-propagation in arbor-dock views", () => {
    const mainSrc = readFileSync(
      new URL("../mods/arbor-dock/main.js", import.meta.url),
      "utf8",
    );
    const pillViewSrc = readFileSync(
      new URL("../mods/arbor-dock/pill-view.js", import.meta.url),
      "utf8",
    );
    const combinedSrc = `${mainSrc}\n${pillViewSrc}`;
    assert.doesNotMatch(pillViewSrc, /pillIconTile/);
    assert.doesNotMatch(pillViewSrc, /shadow_/);
    assert.doesNotMatch(pillViewSrc, /arbor-pill-actions-/);
    assert.doesNotMatch(pillViewSrc, /arbor-pill-plus-/);
    assert.doesNotMatch(pillViewSrc, /\.child\(pillAccentSwatch\(t,\s*effectivePill\.accentKey,\s*dormant\)\)/);
    assert.match(pillViewSrc, /function renderPillLeadingIcon\(/);
    assert.match(pillViewSrc, /export function renderSplitPanePips\(/);
    assert.match(pillViewSrc, /buildSplitPanePips\(/);
    assert.match(pillViewSrc, /resolveTabTrailingSlot\(/);
    assert.match(pillViewSrc, /resolveTabTrailingActionIcon\(pill\)/);
    assert.match(pillViewSrc, /mods\/workspace-chrome\/pin-off\.svg/);
    assert.match(pillViewSrc, /resolvePillDisplayTitle\(effectivePill\)/);
    assert.doesNotMatch(pillViewSrc, /split-right|split-down/);
    assert.doesNotMatch(combinedSrc, /pillAccentBar/);
    assert.match(mainSrc, /this\.hoveredPillId = null/);
    assert.match(mainSrc, /this\.plusAnchor = null/);
    assert.match(mainSrc, /handlePillHover\(/);
    assert.match(pillViewSrc, /\.h\(tabHeight\)[\s\S]*?\.pl\(spec\.padLeft\)\s*\.pr\(spec\.padRight\)\s*\.gap\(spec\.gap\)/);
    assert.match(pillViewSrc, /\.border_r\(1\)/);
    assert.match(pillViewSrc, /\.id\(`arbor-pill-bar-\$\{pill\.id\}`\)\s*\.absolute\(\)\s*\.left\(visuals\.barInsetPx\)\s*\.right\(visuals\.barInsetPx\)\s*\.bottom\(0\)\s*\.h\(visuals\.barHeightPx\)\s*\.when\(visuals\.barTopRadiusPx > 0,\s*\(bar\)\s*=>\s*bar\.rounded_t\(visuals\.barTopRadiusPx\)\)\s*\.bg\(visuals\.barColor\)/);
    assert.match(pillViewSrc, /arbor-pill-trailing-\$\{pill\.id\}/);
    assert.match(pillViewSrc, /arbor-pill-close-\$\{pill\.id\}/);
    assert.match(pillViewSrc, /arbor-dock-strip-plus/);
    assert.match(pillViewSrc, /resolvePillHoverActionSurface\(pill,\s*t\)/);
    assert.match(pillViewSrc, /\.bg\(surface\.btnHoverBg\)/);
    assert.match(mainSrc, /handleStripPlusClick\(/);
    assert.match(mainSrc, /handleStripPlus\(/);
    assert.match(mainSrc, /dismissPill\(/);
  });
});

describe("Focus Dock v1.3 — structured hover card view-model and GPUI Popup card", () => {
  it("builds structured hover card models for Pinned Dormant Workspace, Pinned Remote Blocked Session, and Recent Local Working/Idle Sessions", () => {
    assert.equal(buildPillHoverCardModel(null), null);

    // 1. Pinned Dormant Workspace
    const dormantWsCard = buildPillHoverCardModel({
      id: "workspace:local:/Users/alice/Projects/web",
      zone: "pinned",
      kind: "workspace",
      label: "web",
      accentKey: "sky",
      dormant: true,
      status: null,
      workspaceName: "should-be-ignored-for-workspace",
      branch: null,
      machine: null,
      displayPath: "~/Projects/web",
      folder: "/Users/alice/Projects/web",
      program: null,
    });
    assert.deepEqual(dormantWsCard, {
      title: "web",
      kind: "workspace",
      accentKey: "sky",
      dormant: true,
      program: null,
      statusBadge: { label: "Dormant", tone: "dormant" },
      workspaceName: null,
      branch: null,
      machineLabel: "This computer",
      isRemote: false,
      displayPath: "~/Projects/web",
    });

    // 2. Pinned Remote Blocked Session (with branch, workspaceName, and program)
    const claudeProgram = {
      key: "claude",
      name: "Claude Code",
      icon: "icons/claude.svg",
      tint: true,
    };
    const remoteBlockedCard = buildPillHoverCardModel({
      id: "session:vps/t-ops",
      zone: "pinned",
      kind: "session",
      label: "Deploy check",
      accentKey: "amber",
      dormant: false,
      status: "blocked",
      workspaceName: "ops",
      branch: "main",
      machine: "vps-prod",
      displayPath: "/srv/ops",
      folder: "/srv/ops",
      program: claudeProgram,
    });
    assert.deepEqual(remoteBlockedCard, {
      title: "Deploy check",
      kind: "session",
      accentKey: "amber",
      dormant: false,
      program: claudeProgram,
      statusBadge: { label: "Needs you", tone: "blocked" },
      workspaceName: "ops",
      branch: "main",
      machineLabel: "vps-prod",
      isRemote: true,
      displayPath: "/srv/ops",
    });

    // 3. Recent Local Working Session
    const recentWorkingCard = buildPillHoverCardModel({
      id: "session:t-auth",
      zone: "recent",
      kind: "session",
      label: "Auth refactor",
      accentKey: "emerald",
      dormant: false,
      status: "working",
      workspaceName: "api",
      branch: "feat/auth",
      machine: null,
      displayPath: "~/Projects/api",
      folder: "/Users/alice/Projects/api",
      program: claudeProgram,
    });
    assert.deepEqual(recentWorkingCard, {
      title: "Auth refactor",
      kind: "session",
      accentKey: "emerald",
      dormant: false,
      program: claudeProgram,
      statusBadge: { label: "Working", tone: "working" },
      workspaceName: "api",
      branch: "feat/auth",
      machineLabel: "This computer",
      isRemote: false,
      displayPath: "~/Projects/api",
    });

    // 4. Recent Local Idle Session (falls back to folder when displayPath is missing)
    const recentIdleCard = buildPillHoverCardModel({
      id: "session:t-shell",
      zone: "recent",
      kind: "session",
      label: "zsh",
      accentKey: "indigo",
      dormant: false,
      status: "idle",
      workspaceName: "",
      branch: "",
      machine: null,
      displayPath: "",
      folder: "/Users/alice/Projects/api",
      program: undefined,
    });
    assert.deepEqual(recentIdleCard, {
      title: "zsh",
      kind: "session",
      accentKey: "indigo",
      dormant: false,
      program: null,
      statusBadge: null,
      workspaceName: null,
      branch: null,
      machineLabel: "This computer",
      isRemote: false,
      displayPath: "/Users/alice/Projects/api",
    });

    // 5. Pinned Done Workspace
    const doneWsCard = buildPillHoverCardModel({
      id: "workspace:local:/Users/alice/Projects/api",
      zone: "pinned",
      kind: "workspace",
      label: "api",
      accentKey: "violet",
      dormant: false,
      status: "done",
      branch: "release/v1.3",
      machine: null,
      displayPath: "~/Projects/api",
      folder: "/Users/alice/Projects/api",
    });
    assert.deepEqual(doneWsCard.statusBadge, { label: "Done", tone: "done" });
    assert.equal(doneWsCard.workspaceName, null);
    assert.equal(doneWsCard.branch, "release/v1.3");
  });

  it("attaches hoverCard alongside tooltip on projected pinned and recent pills", () => {
    const fake = makeFakeFs();
    const bridge = makeSharedBridge(fake);
    const dock = createDockController(bridge.dockHost);
    bridge.sharedMap.set(SHARED_KEYS.PINS, [
      { kind: "workspace", key: "local:/Users/alice/Projects/api" },
      { kind: "session", key: "t-done" },
    ]);

    const vm = dock.project({
      home: "/Users/alice",
      layout: makeLayout(),
      window: { platform: "macos", titlebar: "none" },
      spaces: [
        {
          ...makeSpace({
            id: "sp-api",
            name: "api",
            folder: "/Users/alice/Projects/api",
            active: true,
            status: "done",
            tabs: [
              makeTab({ id: "t-done", status: "done", active: false }),
              makeTab({ id: "t-focus", status: "working", active: true }),
            ],
          }),
          branch: "release/v1.3",
        },
      ],
      panes: [
        {
          ...makePane({
            pane: "p-done",
            tab: "t-done",
            terminal: "td",
            title: "Docs update",
            cwd: "/Users/alice/Projects/api",
            status: "done",
          }),
          branch: "release/v1.3",
        },
        {
          ...makePane({
            pane: "p-focus",
            tab: "t-focus",
            terminal: "tf",
            title: "Build fix",
            cwd: "/Users/alice/Projects/api",
            status: "working",
            focused: true,
          }),
          branch: "release/v1.3",
        },
      ],
      agents: [],
    });

    assert.equal(vm.pinnedItems[0].hoverCard.title, "api");
    assert.deepEqual(vm.pinnedItems[0].hoverCard.statusBadge, { label: "Done", tone: "done" });
    assert.equal(vm.pinnedItems[0].hoverCard.branch, "release/v1.3");

    assert.equal(vm.pinnedItems[1].hoverCard.title, "Docs update");
    assert.equal(vm.pinnedItems[1].hoverCard.workspaceName, "api");

    assert.equal(vm.recentItems[0].hoverCard.title, "Build fix");
    assert.deepEqual(vm.recentItems[0].hoverCard.statusBadge, { label: "Working", tone: "working" });
  });

  it("wires GPUI Popup hover cards with 220ms dwell, instant mouse-down dismissal, and no raw pill.tooltip in arbor-dock views", () => {
    const mainSrc = readFileSync(
      new URL("../mods/arbor-dock/main.js", import.meta.url),
      "utf8",
    );
    const pillViewSrc = readFileSync(
      new URL("../mods/arbor-dock/pill-view.js", import.meta.url),
      "utf8",
    );
    const combinedSrc = `${mainSrc}\n${pillViewSrc}`;
    assert.match(pillViewSrc, /import \{[^}]*\bPopup\b[^}]*\} from "gpui-base";/);
    assert.match(pillViewSrc, /buildPillHoverCardModel/);
    assert.doesNotMatch(combinedSrc, /\.tooltip\(pill\.tooltip\)/);
    assert.match(mainSrc, /this\.hoverCardPillId = null/);
    assert.match(mainSrc, /this\.hoverCardToken = 0/);
    assert.match(mainSrc, /dismissHoverCard\(/);
    assert.match(mainSrc, /hoverCx\.timer\.after\(220,/);
    assert.match(pillViewSrc, /export function renderPillHoverCard\(/);
    assert.match(pillViewSrc, /wrapPillPopup\(t,\s*pill,\s*pillEl/);
    assert.match(pillViewSrc, /Popup\.new\(`arbor-pill-popup-\$\{pill\.id\}`/);
    assert.match(pillViewSrc, /arbor-hover-card-\$\{pill\.id\}/);
    assert.match(pillViewSrc, /pillAccentSwatch\(t,\s*card\.accentKey,\s*card\.dormant\)/);
    assert.match(pillViewSrc, /\.when\(card\.isRemote && Boolean\(card\.displayPath\),/);
  });
});

describe("Focus Dock hover card — full title, no hint chin", () => {
  const pillView = readFileSync(new URL("../mods/arbor-dock/pill-view.js", import.meta.url), "utf8");

  it("wraps the card title to at most two lines instead of truncating it", () => {
    const at = pillView.indexOf("// Full title, wrapped to at most two lines");
    assert.ok(at > 0);
    const titleChain = pillView.slice(at, pillView.indexOf(".child(card.title)", at));
    assert.match(titleChain, /\.whitespace_normal\(\)/);
    assert.match(titleChain, /\.max_h\(TITLE_LINE_PX \* 2\)/);
    assert.equal(/\.truncate\(\)/.test(titleChain), false);
  });

  it("renders no operation-hint footer", () => {
    assert.equal(/card\.hints/.test(pillView), false);
  });
});

describe("Focus Dock — Branch Group pins (ADR 0009)", () => {
  const wsKey = "local:/Users/alice/Projects/api";
  const bgKey = `${wsKey}#/Users/alice/Projects/api-feat`;
  const pin = {
    kind: "branch-group",
    key: bgKey,
    workspaceKey: wsKey,
    folder: "/Users/alice/Projects/api-feat",
    branch: "feat/login",
    machine: null,
  };
  const workspace = {
    key: wsKey,
    name: "api",
    folder: "/Users/alice/Projects/api",
    displayPath: "~/Projects/api",
    machine: null,
    dormant: false,
    active: true,
    status: "idle",
    accentKey: "rose",
  };
  const project = (dock, branchGroups) =>
    dock.project({
      home: "/Users/alice",
      layout: makeLayout(),
      window: { platform: "macos", titlebar: "none" },
      dockContext: { workspaces: [workspace], sessions: [], branchGroups },
    });

  it("focuses the Branch Group's latest Session while it is live", () => {
    const bridge = makeSharedBridge(makeFakeFs());
    bridge.sharedMap.set("herdr-works.arbor.pins", [pin]);
    const dock = createDockController(bridge.dockHost);
    const vm = project(dock, [
      {
        key: bgKey,
        workspaceKey: wsKey,
        workspaceName: "api",
        branch: "feat/login",
        folder: "/Users/alice/Projects/api-feat",
        displayPath: "~/Projects/api-feat",
        machine: null,
        status: "working",
        accentKey: "rose",
        latestSession: { tabId: "t-feat", paneId: "p-feat", spaceId: "sp-api", address: "term-feat" },
      },
    ]);
    const pill = vm.pinnedItems[0];
    assert.equal(pill.kind, "branch-group");
    assert.equal(pill.label, "feat/login");
    assert.equal(pill.workspaceName, "api");
    assert.equal(pill.accentKey, "rose");
    assert.equal(pill.dormant, false);
    assert.equal(pill.status, "working");
    dock.activatePill(pill);
    assert.deepEqual(bridge.dockCalls.run.at(-1), { cmd: "pane.focus", args: { pane: "p-feat" } });
  });

  it("opens the Workspace menu on the worktree folder when no Session is live, and unpins on ×", () => {
    const bridge = makeSharedBridge(makeFakeFs());
    bridge.sharedMap.set("herdr-works.arbor.pins", [pin]);
    const dock = createDockController(bridge.dockHost);
    const pill = project(dock, []).pinnedItems[0];
    assert.equal(pill.dormant, true);
    assert.equal(pill.label, "feat/login");
    dock.activatePill(pill);
    const spec = bridge.dockCalls.openOverlay.at(-1);
    assert.equal(spec.props.overlayMode, "workspace-menu");
    assert.equal(spec.props.workspaceKey, wsKey);
    assert.equal(spec.props.folder, "/Users/alice/Projects/api-feat");
    assert.deepEqual(spec.props.branchGroup, { key: bgKey, branch: "feat/login" });

    assert.deepEqual(dock.dismissPill(pill), { action: "unpin", kind: "branch-group", key: bgKey });
    assert.deepEqual(bridge.sharedMap.get("herdr-works.arbor.pins"), []);
  });
});
