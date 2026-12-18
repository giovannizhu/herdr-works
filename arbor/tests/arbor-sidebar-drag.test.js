import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DRAG_SHARED_KEY, dragInternals } from "../mods/arbor-sidebar/core/pane-drag.js";
import { createDragDriver } from "./support/drag-driver.js";
import { createArborController } from "../mods/arbor-sidebar/core/controller.js";
import { createDockController, SHARED_KEYS } from "../mods/arbor-dock/core/dock-controller.js";
import { readSessionRowViews } from "./support/session-row-views.js";

const {
  SIDEBAR_GEOMETRY_KEY,
  PANE_DRAG_THRESHOLD_PX,
  acquireDragGeometryRegistry,
  buildSidebarDragSource,
  createDragGeometryRegistry,
  hitTestSidebarZone,
  isEligibleCentralDragSource,
  isEligibleDockDragSource,
  publishSidebarGeometryShared,
  resolveDockDropIndicator,
  resolvePaneDropPreview,
  resolveFallbackDropPreview,
  resolveSidebarDropIndicator,
  shouldStartPaneDrag,
  isPaneClickFocus,
  readViewportSize,
} = dragInternals;

function makeLayout({ headerReveal = "always" } = {}) {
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
                    header: { height: 30, position: "top", reveal: headerReveal },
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

function makeSidebarHost() {
  const shared = new Map();
  const storage = new Map();
  const runs = [];
  return {
    runs,
    sharedMap: shared,
    host: {
      run: (cmd, args) => runs.push({ cmd, args }),
      shared: (k) => shared.get(k),
      setShared: (k, v) => shared.set(k, v),
      readStorage: (k) => storage.get(k),
      writeStorage: (k, v) => storage.set(k, v),
      setAgentOrder: () => {},
    },
  };
}

function findWorkspaces(nodes = []) {
  const out = [];
  for (const n of nodes) {
    if (n.kind === "workspace") out.push(n);
    else if (n.kind === "directory-group") out.push(...findWorkspaces(n.children));
  }
  return out;
}

describe("sidebar-drag — drag source eligibility from projected sidebar rows", () => {
  it("builds valid drag sources for single-pane Sessions, expanded Split Panes, Child Terminals, and Workspaces while excluding collapsed ◫N, Inbox, and Session History", () => {
    const { host } = makeSidebarHost();
    const ctrl = createArborController(host, { storageOptions: { readOnly: true } });

    const snapshot = {
      home: "/Users/alice",
      now: 1700000000000,
      layout: makeLayout(),
      window: { platform: "macos", visible: true },
      machines: [
        { name: null, layout: "ready" },
        { name: "vps", layout: "ready" },
      ],
      remoteMachines: [{ name: "vps", state: "connected" }],
      spaces: [
        {
          id: "sp-api",
          name: "api",
          folder: "/Users/alice/Projects/api",
          machine: null,
          active: true,
          tabs: [
            { id: "tab-solo", index: 1, name: "1", named: false, active: false, panes: 1, status: "blocked" },
            { id: "tab-split", index: 2, name: "2", named: false, active: true, panes: 2, status: "working" },
          ],
        },
        {
          id: "vps/sp-ops",
          name: "ops",
          folder: "/srv/ops",
          machine: "vps",
          active: false,
          tabs: [
            { id: "vps/tab-1", index: 1, name: "1", named: false, active: true, panes: 1, status: "done" },
          ],
        },
      ],
      panes: [
        {
          pane: "p-solo",
          tab: "tab-solo",
          terminal: "term-solo",
          cwd: "/Users/alice/Projects/api",
          title: "Fix auth retry",
          status: "blocked",
          program: { key: "claude", name: "Claude Code", agent: true },
        },
        {
          pane: "p-s1",
          tab: "tab-split",
          terminal: "term-s1",
          cwd: "/Users/alice/Projects/api",
          title: "Refactor router",
          status: "working",
          focused: true,
          program: { key: "codex", name: "Codex", agent: true },
        },
        {
          pane: "p-s2",
          tab: "tab-split",
          terminal: "term-s2",
          cwd: "/Users/alice/Projects/api",
          title: "npm run dev",
          status: "idle",
          program: { key: "zsh", name: "zsh", agent: false },
        },
        {
          pane: "vps/p-1",
          tab: "vps/tab-1",
          terminal: "vps/term-1",
          cwd: "/srv/ops",
          title: "Deploy check",
          status: "done",
          program: { key: "claude", name: "Claude Code", agent: true },
        },
      ],
      agents: [
        {
          address: "term-solo",
          pane: "p-solo",
          tab: "tab-solo",
          title: "Fix auth retry",
          status: "blocked",
          program: { key: "claude", name: "Claude Code", agent: true },
        },
        {
          address: "term-s1",
          pane: "p-s1",
          tab: "tab-split",
          title: "Refactor router",
          status: "working",
          focused: true,
          program: { key: "codex", name: "Codex", agent: true },
        },
        {
          address: "vps/term-1",
          pane: "vps/p-1",
          tab: "vps/tab-1",
          title: "Deploy check",
          status: "done",
          program: { key: "claude", name: "Claude Code", agent: true },
        },
      ],
      terminals: [
        { address: "term-solo", status: "blocked", state: "running" },
        {
          address: "term-sub1",
          parent: "term-solo",
          name: "Sub Worker",
          status: "working",
          state: "running",
          program: { key: "claude", name: "Claude Code", agent: true },
        },
      ],
      focused: { space: "sp-api", tab: "tab-split", pane: "p-s1", terminal: "term-s1" },
    };

    // First projection: tab-split is collapsed (◫2)
    const vmCollapsed = ctrl.project(snapshot);
    const localMachine = vmCollapsed.machines.find((m) => m.isLocal);
    const remoteMachine = vmCollapsed.machines.find((m) => m.id === "vps");
    const apiWs = findWorkspaces(localMachine.nodes).find((w) => w.name === "api");
    const opsWs = findWorkspaces(remoteMachine.nodes).find((w) => w.name === "ops");
    assert.ok(apiWs, "local api workspace projected");
    assert.ok(opsWs, "remote ops workspace projected");

    const soloSession = apiWs.sessions.find((s) => s.tabId === "tab-solo");
    const collapsedSplitSession = apiWs.sessions.find((s) => s.tabId === "tab-split");
    const remoteSession = opsWs.sessions.find((s) => s.tabId === "vps/tab-1");

    // Single-pane Session row -> eligible for central split + Dock pin
    const soloSrc = buildSidebarDragSource(soloSession);
    assert.ok(soloSrc);
    assert.equal(soloSrc.kind, "session");
    assert.equal(soloSrc.origin, "sidebar");
    assert.equal(soloSrc.tabId, "tab-solo");
    assert.equal(soloSrc.paneId, "p-solo");
    assert.equal(soloSrc.terminal, "term-solo");
    assert.equal(soloSrc.workspaceKey, "local:/Users/alice/Projects/api");
    assert.equal(soloSrc.machine, null);
    assert.equal(soloSrc.paneCount, 1);
    assert.equal(isEligibleCentralDragSource(soloSrc), true);
    assert.equal(isEligibleDockDragSource(soloSrc), true);

    // Remote single-pane Session preserves remote machine
    const remoteSrc = buildSidebarDragSource(remoteSession);
    assert.ok(remoteSrc);
    assert.equal(remoteSrc.machine, "vps");
    assert.equal(remoteSrc.workspaceKey, "vps:/srv/ops");

    // Multi-pane ◫2 parent Session row -> Dock-pin-only (NOT central split eligible)
    assert.equal(collapsedSplitSession.paneCount, 2);
    const splitSessionSrc = buildSidebarDragSource(collapsedSplitSession);
    assert.ok(splitSessionSrc);
    assert.equal(splitSessionSrc.kind, "session");
    assert.equal(splitSessionSrc.tabId, "tab-split");
    assert.equal(splitSessionSrc.paneCount, 2);
    assert.equal(isEligibleDockDragSource(splitSessionSrc), true);
    assert.equal(isEligibleCentralDragSource(splitSessionSrc), false);

    // Default-expanded ◫2 session -> both agent and plain shell Split Pane children are eligible
    const expandedSplitSession = apiWs.sessions.find((s) => s.tabId === "tab-split");
    assert.equal(expandedSplitSession.splitExpanded, true);
    assert.equal(expandedSplitSession.splitPanes.length, 2);

    const agentPaneRow = expandedSplitSession.splitPanes.find((p) => p.paneId === "p-s1");
    const shellPaneRow = expandedSplitSession.splitPanes.find((p) => p.paneId === "p-s2");
    const agentPaneSrc = buildSidebarDragSource(agentPaneRow);
    const shellPaneSrc = buildSidebarDragSource(shellPaneRow);
    assert.equal(agentPaneSrc.kind, "pane");
    assert.equal(agentPaneSrc.origin, "sidebar");
    assert.equal(agentPaneSrc.paneId, "p-s1");
    assert.equal(agentPaneSrc.terminal, "term-s1");
    assert.equal(agentPaneSrc.paneCount, 2);
    assert.equal(shellPaneSrc.kind, "pane");
    assert.equal(shellPaneSrc.paneId, "p-s2");
    assert.equal(shellPaneSrc.terminal, "term-s2");
    assert.equal(isEligibleCentralDragSource(shellPaneSrc), true);
    assert.equal(isEligibleDockDragSource(shellPaneSrc), true);

    // Zoomed split pane (Herdr sets movable: false when zoomed) remains draggable from sidebar
    const zoomedPaneSrc = buildSidebarDragSource({ ...shellPaneRow, movable: false, zoomed: true });
    assert.ok(zoomedPaneSrc);
    assert.equal(zoomedPaneSrc.kind, "pane");
    assert.equal(zoomedPaneSrc.paneId, "p-s2");
    assert.equal(zoomedPaneSrc.terminal, "term-s2");
    assert.equal(isEligibleCentralDragSource(zoomedPaneSrc), true);
    assert.equal(isEligibleDockDragSource(zoomedPaneSrc), true);

    // Expanded background Child Terminal row -> eligible for central keep/peek + Dock promote
    const subRow = soloSession.childTerminals.list[0];
    assert.ok(subRow);
    const subSrc = buildSidebarDragSource(subRow);
    assert.equal(subSrc.kind, "child-terminal");
    assert.equal(subSrc.origin, "sidebar");
    assert.equal(subSrc.terminal, "term-sub1");
    assert.equal(subSrc.tabId, null);
    assert.equal(subSrc.paneId, null);
    assert.equal(subSrc.spaceId, "sp-api");
    assert.equal(subSrc.workspaceKey, "local:/Users/alice/Projects/api");
    assert.equal(subSrc.folder, "/Users/alice/Projects/api");
    assert.equal(subSrc.machine, null);
    assert.equal(isEligibleCentralDragSource(subSrc), true);
    assert.equal(isEligibleDockDragSource(subSrc), true);

    // Workspace row -> Dock-pin-only (NOT central split eligible)
    const wsSrc = buildSidebarDragSource(apiWs);
    assert.equal(wsSrc.kind, "workspace");
    assert.equal(wsSrc.origin, "sidebar");
    assert.equal(wsSrc.workspaceKey, "local:/Users/alice/Projects/api");
    assert.equal(isEligibleDockDragSource(wsSrc), true);
    assert.equal(isEligibleCentralDragSource(wsSrc), false);

    // Inbox blocked & done rows -> excluded
    assert.ok(vmCollapsed.inbox.blockedItems.length > 0);
    assert.ok(vmCollapsed.inbox.doneItems.length > 0);
    assert.equal(buildSidebarDragSource(vmCollapsed.inbox.blockedItems[0]), null);
    assert.equal(buildSidebarDragSource(vmCollapsed.inbox.doneItems[0]), null);

    // Session History row & non-draggable tree nodes -> excluded
    assert.equal(buildSidebarDragSource({ kind: "history", id: "h1", title: "Past session" }), null);
    assert.equal(buildSidebarDragSource({ kind: "branch-group", key: "bg1" }), null);
    assert.equal(buildSidebarDragSource({ kind: "directory-group", key: "dg1" }), null);
    assert.equal(buildSidebarDragSource(null), null);
  });
});

function makeDragTestEnv({
  initialPins = [
    { kind: "workspace", key: "local:/Users/alice/Projects/api" },
    { kind: "workspace", key: "local:/Users/alice/Projects/web" },
  ],
  activeSpaceId = "sp-api",
  activeTabId = "tab-active",
  extraSpaces = [],
  panes = null,
  headers = null,
  headerReveal = "always",
  viewportSize = () => ({ width: 1280, height: 800 }),
  root = null,
} = {}) {
  const registry = createDragGeometryRegistry();
  registry.recordDockBounds({ x: 272, y: 0, width: 1008, height: 42 }, 1);
  registry.recordDockLayout({
    dockMode: "single-row",
    pillAreaBounds: { x: 282, y: 0, width: 780, height: 42 },
    pinnedBounds: initialPins.map((_, idx) => ({
      left: 282 + idx * 106,
      right: 382 + idx * 106,
      top: 7,
      bottom: 35,
      pinIndex: idx,
    })),
    dividerX: initialPins.length > 0 ? 282 + initialPins.length * 106 + 2 : null,
    dividerBounds:
      initialPins.length > 0
        ? {
            left: 282 + initialPins.length * 106 + 1,
            right: 282 + initialPins.length * 106 + 3,
            top: 14,
            bottom: 28,
          }
        : null,
    pinnedCount: initialPins.length,
    recentCount: 1,
  });

  const sharedMap = new Map();
  sharedMap.set(SHARED_KEYS.PINS, initialPins);
  const runCalls = [];
  const overlayCalls = [];

  let spacesState = [
    {
      id: "sp-api",
      name: "api",
      folder: "/Users/alice/Projects/api",
      machine: null,
      active: activeSpaceId === "sp-api",
      tabs: [
        { id: "tab-active", name: "1", named: false, active: activeTabId === "tab-active", panes: 1, zoomed: false },
        { id: "tab-other", name: "2", named: false, active: activeTabId === "tab-other", panes: 1, zoomed: false },
      ],
    },
    ...extraSpaces,
  ];

  let panesState =
    panes ??
    [
      {
        pane: "p-active",
        tab: "tab-active",
        terminal: "term-active",
        cwd: "/Users/alice/Projects/api",
        title: "Main Agent",
        focused: activeTabId === "tab-active",
        zoomed: false,
      },
      {
        pane: "p-other",
        tab: "tab-other",
        terminal: "term-other",
        cwd: "/Users/alice/Projects/api",
        title: "Side Agent",
        focused: activeTabId === "tab-other",
        zoomed: false,
      },
    ];

  const defaultHeaders = headers ?? [
    { paneId: "p-active", tabId: "tab-active", bounds: { x: 281, y: 50, width: 991, height: 30 } },
  ];
  for (const h of defaultHeaders) {
    registry.recordPaneHeader(h.paneId, h.bounds, { zoom: 1, tabId: h.tabId, headerPosition: "top" });
  }

  let focusedSpaceId = activeSpaceId;
  let focusedTabId = activeTabId;
  let focusedPaneId =
    panesState.find((p) => p.tab === activeTabId && p.focused)?.pane ??
    panesState.find((p) => p.tab === activeTabId)?.pane ??
    null;

  const dockStorage = new Map();
  const dockCtrl = createDockController({
    run: (cmd, args) => runCalls.push({ cmd, args }),
    shared: (k) => sharedMap.get(k),
    setShared: (k, v) => sharedMap.set(k, v),
    readStorage: (k) => dockStorage.get(k),
    writeStorage: (k, v) => dockStorage.set(k, v),
  });

  let paneSeq = 80;
  let tabSeq = 80;
  const parkedCwds = new Map();

  const coord = createDragDriver(
    {
      spaces: () => spacesState,
      panes: () => panesState,
      focused: () => {
        const fp = panesState.find((p) => p.pane === focusedPaneId) ?? null;
        return {
          space: focusedSpaceId,
          tab: fp?.tab ?? focusedTabId,
          pane: fp?.pane ?? focusedPaneId,
          terminal: fp?.terminal ?? null,
        };
      },
      layout: () => makeLayout({ headerReveal }),
      settings: () => ({ zoom: 1 }),
      viewportSize,
      shared: (k) => sharedMap.get(k),
      setShared: (k, v) => sharedMap.set(k, v),
      sleep: async () => {},
      openOverlay: (spec) => {
        overlayCalls.push(spec);
        return `ov-${overlayCalls.length}`;
      },
      run: (cmd, args) => {
        runCalls.push({ cmd, args });
        if (cmd === "space.select") {
          focusedSpaceId = args.id;
          spacesState = spacesState.map((sp) => ({ ...sp, active: sp.id === args.id }));
        } else if (cmd === "terminal.park") {
          const prev = panesState.find((p) => p.terminal === args.terminal);
          if (prev?.cwd) parkedCwds.set(args.terminal, prev.cwd);
          panesState = panesState.filter((p) => p.terminal !== args.terminal);
        } else if (cmd === "pane.zoom") {
          panesState = panesState.map((p) => (p.pane === args.pane ? { ...p, zoomed: !p.zoomed } : p));
        } else if (cmd === "pane.focus") {
          const hit = panesState.find((p) => p.pane === args.pane || p.terminal === args.terminal);
          if (hit) {
            focusedPaneId = hit.pane;
            focusedTabId = hit.tab;
            panesState = panesState.map((p) => ({ ...p, focused: p.pane === hit.pane }));
          }
        } else if (cmd === "terminal.keep") {
          paneSeq += 1;
          const newPaneId = `p-kept-${paneSeq}`;
          if (args.place === "tab") {
            tabSeq += 1;
            const newTabId = `tab-kept-${tabSeq}`;
            const targetSp = spacesState.find((sp) => sp.active) ?? spacesState[0];
            targetSp.tabs.push({
              id: newTabId,
              name: args.terminal,
              named: true,
              active: true,
              panes: 1,
              zoomed: false,
            });
            focusedSpaceId = targetSp.id;
            focusedTabId = newTabId;
            focusedPaneId = newPaneId;
            panesState = panesState
              .map((p) => ({ ...p, focused: false }))
              .concat({
                pane: newPaneId,
                tab: newTabId,
                terminal: args.terminal,
                cwd: parkedCwds.get(args.terminal) ?? targetSp.folder,
                title: "Promoted Session",
                focused: true,
                zoomed: false,
              });
          } else {
            const targetPane = panesState.find((p) => p.pane === focusedPaneId) ?? panesState[0];
            panesState.push({
              pane: newPaneId,
              tab: targetPane.tab,
              terminal: args.terminal,
              cwd: parkedCwds.get(args.terminal) ?? targetPane.cwd,
              title: "Kept Split",
              focused: false,
              zoomed: false,
            });
          }
        } else if (cmd === "tab.select") {
          focusedTabId = args.id;
          for (const sp of spacesState) {
            if (sp.tabs.some((tb) => tb.id === args.id)) {
              sp.tabs = sp.tabs.map((tb) => ({ ...tb, active: tb.id === args.id }));
            }
          }
        } else if (cmd === "tab.rename") {
          for (const sp of spacesState) {
            for (const tb of sp.tabs) {
              if (tb.id === args.id) {
                tb.name = args.name === "" ? String(sp.tabs.indexOf(tb) + 1) : args.name;
                tb.named = args.name !== "";
              }
            }
          }
        }
      },
    },
    { geometryRegistry: registry, pins: dockCtrl.pins, ...(root ? { root } : {}) },
  );

  return {
    registry,
    sharedMap,
    runCalls,
    overlayCalls,
    coord,
    dockCtrl,
    getSpaces: () => spacesState,
    getPanes: () => panesState,
    getPins: () => sharedMap.get(SHARED_KEYS.PINS),
  };
}

describe("sidebar-drag — Child Terminal 4-way keep, center peek, and Focus Dock promote", () => {
  it("promotes a background Child Terminal directly via terminal.keep (skipping terminal.park) on 4-way edge drop and swaps on Left/Top", async () => {
    const env = makeDragTestEnv({
      initialPins: [
        { kind: "session", key: "tab-other", tabId: "tab-other", workspaceKey: "local:/Users/alice/Projects/api" },
      ],
    });
    const subSource = buildSidebarDragSource({
      kind: "child-terminal",
      address: "term-sub1",
      terminal: "term-sub1",
      title: "Research Worker",
      hasPane: false,
      paneId: null,
      spaceId: "sp-api",
      tabId: "tab-other",
      workspaceKey: "local:/Users/alice/Projects/api",
      machine: null,
      folder: "/Users/alice/Projects/api",
    });

    assert.ok(env.coord.beginDrag(subSource, { x: 140, y: 210 }));
    // Left 25% band of p-active (x: 281..1272, y: 50..763) -> split-left
    const hover = env.coord.updatePointer({ x: 310, y: 400 });
    assert.equal(hover.targetRegion, "main");
    assert.equal(hover.zone, "left");
    assert.equal(hover.action, "split-left");
    assert.equal(hover.disabled, false);

    const res = await env.coord.commitDrop();
    assert.equal(res.outcome, "split-left");
    assert.equal(
      env.runCalls.some((c) => c.cmd === "terminal.park"),
      false,
      "background Child Terminal must NOT call terminal.park",
    );
    assert.deepEqual(
      env.runCalls.map((c) => c.cmd),
      ["pane.focus", "terminal.keep", "pane.swap"],
    );
    assert.deepEqual(env.runCalls[1].args, { terminal: "term-sub1", place: "right" });
    assert.equal(env.runCalls[2].args.target, "p-active");
    // Parent Session's pin must remain untouched!
    assert.deepEqual(
      env.getPins().map((p) => p.key),
      ["tab-other"],
    );
  });

  it("opens frameless Peek Window (never terminal.peek) when a background Child Terminal is released in the center 50%x50% zone (even cross-Workspace)", async () => {
    const env = makeDragTestEnv({
      extraSpaces: [
        {
          id: "sp-web",
          name: "web",
          folder: "/Users/alice/Projects/web",
          machine: null,
          active: false,
          tabs: [{ id: "tab-web", name: "1", named: false, active: true, panes: 1, zoomed: false }],
        },
      ],
    });
    const crossWsSubSource = buildSidebarDragSource({
      kind: "child-terminal",
      address: "term-sub-web",
      terminal: "term-sub-web",
      title: "Web Worker",
      hasPane: false,
      paneId: null,
      spaceId: "sp-web",
      tabId: "tab-web",
      workspaceKey: "local:/Users/alice/Projects/web",
      machine: null,
      folder: "/Users/alice/Projects/web",
    });

    assert.ok(env.coord.beginDrag(crossWsSubSource, { x: 140, y: 240 }));
    // Cross-Workspace 4-way edge is disabled
    const edgeHover = env.coord.updatePointer({ x: 310, y: 400 });
    assert.equal(edgeHover.disabled, true);
    assert.equal(edgeHover.action, null);

    // Center 50%x50% resolves to peek-window
    const centerHover = env.coord.updatePointer({ x: 760, y: 400 });
    assert.equal(centerHover.zone, "center");
    assert.equal(centerHover.action, "peek-window");
    assert.equal(centerHover.label, "Peek Window");
    assert.equal(centerHover.disabled, false);

    const res = await env.coord.commitDrop();
    assert.equal(res.outcome, "peek-window");
    assert.equal(res.terminal, "term-sub-web");
    assert.deepEqual(env.runCalls, []);
    assert.equal(env.overlayCalls.length, 1);
    assert.equal(env.overlayCalls[0].kind, "window");
    assert.equal(env.overlayCalls[0].key, "arbor-pip:term-sub-web");
    assert.equal(env.overlayCalls[0].frame, "none");
    assert.equal(env.overlayCalls[0].layout.children[1].content.props.terminal, "term-sub-web");
    assert.equal(env.overlayCalls[0].layout.children[1].content.props.role, "peek-body");
    assert.equal(env.overlayCalls[0].layout.children[0].content.props.isChildTerminal, true);
  });

  it("promotes a background Child Terminal to a standalone Session tab on Focus Dock (Pinned or Recent) with raw address-title cleanup and no terminal.park", async () => {
    const env = makeDragTestEnv({
      activeSpaceId: "sp-web",
      activeTabId: "tab-web",
      extraSpaces: [
        {
          id: "sp-web",
          name: "web",
          folder: "/Users/alice/Projects/web",
          machine: null,
          active: true,
          tabs: [{ id: "tab-web", name: "1", named: false, active: true, panes: 1, zoomed: false }],
        },
      ],
    });

    const subSource = buildSidebarDragSource({
      kind: "child-terminal",
      address: "term-sub2",
      terminal: "term-sub2",
      title: "Migration Worker",
      hasPane: false,
      paneId: null,
      spaceId: "sp-api",
      tabId: "tab-active",
      workspaceKey: "local:/Users/alice/Projects/api",
      machine: null,
      folder: "/Users/alice/Projects/api",
    });

    // Drop onto Pinned Items slot 1 (between pin 0 and pin 1)
    assert.ok(env.coord.beginDrag(subSource, { x: 140, y: 240 }));
    const pinnedHover = env.coord.updatePointer({ x: 385, y: 20 });
    assert.equal(pinnedHover.targetRegion, "dock");
    assert.equal(pinnedHover.dockZone, "pinned");
    assert.equal(pinnedHover.dropSlot, 1);
    assert.equal(pinnedHover.action, "detach-pin");
    assert.equal(pinnedHover.label, "Promote & Pin");
    assert.deepEqual(resolveDockDropIndicator(pinnedHover), {
      zone: "pinned",
      dropSlot: 1,
      action: "detach-pin",
      label: "Promote & Pin",
    });

    const pinRes = await env.coord.commitDrop();
    assert.equal(pinRes.outcome, "detach-pin");
    assert.ok(pinRes.newTabId);
    assert.equal(
      env.runCalls.some((c) => c.cmd === "terminal.park"),
      false,
      "unmounted Child Terminal must skip terminal.park",
    );
    assert.deepEqual(
      env.runCalls.map((c) => c.cmd),
      ["space.select", "terminal.keep", "tab.rename", "tab.select", "pane.focus"],
    );
    assert.deepEqual(env.runCalls[0].args, { id: "sp-api" });
    assert.deepEqual(env.runCalls[1].args, { terminal: "term-sub2", place: "tab" });
    assert.deepEqual(env.runCalls[2].args, { id: pinRes.newTabId, name: "" });
    assert.deepEqual(env.runCalls[3].args, { id: pinRes.newTabId });
    assert.deepEqual(env.runCalls[4].args, { pane: pinRes.newPaneId });

    // Inserted at exact slot 1 between api and web workspaces
    assert.deepEqual(
      env.getPins().map((p) => p.key),
      ["local:/Users/alice/Projects/api", pinRes.newTabId, "local:/Users/alice/Projects/web"],
    );
    const createdTab = env.getSpaces().find((s) => s.id === "sp-api").tabs.find((t) => t.id === pinRes.newTabId);
    assert.equal(createdTab.named, false, "raw address title cleared by tab.rename");

    // Promote another Child Terminal to Recent zone (unpinned standalone tab)
    env.runCalls.length = 0;
    const subSourceRecent = buildSidebarDragSource({
      kind: "child-terminal",
      address: "term-sub3",
      terminal: "term-sub3",
      title: "Test Runner",
      hasPane: false,
      paneId: null,
      spaceId: "sp-api",
      tabId: "tab-active",
      workspaceKey: "local:/Users/alice/Projects/api",
      machine: null,
      folder: "/Users/alice/Projects/api",
    });
    assert.ok(env.coord.beginDrag(subSourceRecent, { x: 140, y: 260 }));
    const recentHover = env.coord.updatePointer({ x: 640, y: 20 });
    assert.equal(recentHover.targetRegion, "dock");
    assert.equal(recentHover.dockZone, "recent");
    assert.equal(recentHover.action, "detach-recent");
    assert.equal(recentHover.label, "Promote to Session");

    const recentRes = await env.coord.commitDrop();
    assert.equal(recentRes.outcome, "detach-recent");
    assert.deepEqual(
      env.runCalls.map((c) => c.cmd),
      ["terminal.keep", "tab.rename", "tab.select", "pane.focus"],
    );
    assert.equal(
      env.getPins().some((p) => p.key === recentRes.newTabId),
      false,
      "dropping in Recent zone must NOT pin the promoted Child Terminal",
    );
  });
});

describe("sidebar-drag — single-pane Session, expanded Split Pane, Workspace Dock-pin & cancel paths", () => {
  it("supports single-pane Session 4-way split (same Workspace), cross-Workspace center switch only, and Focus Dock exact-slot pin", async () => {
    const env = makeDragTestEnv({
      extraSpaces: [
        {
          id: "sp-web",
          name: "web",
          folder: "/Users/alice/Projects/web",
          machine: null,
          active: false,
          tabs: [{ id: "tab-web", name: "1", named: false, active: true, panes: 1, zoomed: false }],
        },
      ],
    });

    // 1. Same-Workspace single-pane Session -> Right edge split
    const sameWsSess = buildSidebarDragSource({
      kind: "session",
      tabId: "tab-other",
      paneId: "p-other",
      terminal: "term-other",
      spaceId: "sp-api",
      workspaceKey: "local:/Users/alice/Projects/api",
      machine: null,
      folder: "/Users/alice/Projects/api",
      title: "Side Agent",
      paneCount: 1,
    });
    assert.ok(env.coord.beginDrag(sameWsSess, { x: 120, y: 180 }));
    const rightHover = env.coord.updatePointer({ x: 1240, y: 400 });
    assert.equal(rightHover.zone, "right");
    assert.equal(rightHover.action, "split-right");
    assert.ok(resolvePaneDropPreview(rightHover, "p-active"));
    const splitRes = await env.coord.commitDrop();
    assert.equal(splitRes.outcome, "split-right");
    assert.deepEqual(
      env.runCalls.map((c) => c.cmd),
      ["terminal.park", "pane.focus", "terminal.keep"],
    );

    // 2. Cross-Workspace single-pane Session -> edges disabled, center switches Session
    env.runCalls.length = 0;
    const crossWsSess = buildSidebarDragSource({
      kind: "session",
      tabId: "tab-web",
      paneId: "p-web",
      terminal: "term-web",
      spaceId: "sp-web",
      workspaceKey: "local:/Users/alice/Projects/web",
      machine: null,
      folder: "/Users/alice/Projects/web",
      title: "Web Dev",
      paneCount: 1,
    });
    assert.ok(env.coord.beginDrag(crossWsSess, { x: 120, y: 310 }));
    const edgeDisabled = env.coord.updatePointer({ x: 310, y: 400 });
    assert.equal(edgeDisabled.disabled, true);
    assert.equal(edgeDisabled.action, null);
    assert.equal(resolvePaneDropPreview(edgeDisabled, "p-active"), null);

    const centerSwitch = env.coord.updatePointer({ x: 760, y: 400 });
    assert.equal(centerSwitch.zone, "center");
    assert.equal(centerSwitch.action, "switch-session");
    assert.equal(centerSwitch.disabled, false);
    const switchRes = await env.coord.commitDrop();
    assert.equal(switchRes.outcome, "switch-session");
    assert.deepEqual(env.runCalls, [{ cmd: "pane.focus", args: { pane: "p-web" } }]);

    // 3. Single-pane Session dragged onto Focus Dock Pinned Items slot 0 -> pins at slot 0
    env.runCalls.length = 0;
    assert.ok(env.coord.beginDrag(crossWsSess, { x: 120, y: 310 }));
    const dockHover = env.coord.updatePointer({ x: 300, y: 20 });
    assert.equal(dockHover.targetRegion, "dock");
    assert.equal(dockHover.dockZone, "pinned");
    assert.equal(dockHover.dropSlot, 0);
    assert.equal(dockHover.action, "pin-item");
    const pinRes = await env.coord.commitDrop();
    assert.equal(pinRes.outcome, "pin-item");
    assert.equal(pinRes.key, "tab-web");
    assert.equal(env.runCalls.length, 0, "pinning single-pane Session emits no park/keep");
    assert.deepEqual(
      env.getPins().map((p) => p.key),
      ["tab-web", "local:/Users/alice/Projects/api", "local:/Users/alice/Projects/web"],
    );

    // 4. Self-drop of currently active single-pane Session cancels harmlessly
    const selfSess = buildSidebarDragSource({
      kind: "session",
      tabId: "tab-active",
      paneId: "p-active",
      terminal: "term-active",
      spaceId: "sp-api",
      workspaceKey: "local:/Users/alice/Projects/api",
      machine: null,
      folder: "/Users/alice/Projects/api",
      title: "Main Agent",
      paneCount: 1,
    });
    assert.ok(env.coord.beginDrag(selfSess, { x: 120, y: 150 }));
    const selfHover = env.coord.updatePointer({ x: 760, y: 400 });
    assert.equal(selfHover.targetRegion, "none");
    assert.equal(selfHover.action, null);
    assert.equal((await env.coord.commitDrop()).outcome, "cancelled");
  });

  it("supports expanded ◫N Split Pane child row sibling swap, cross-tab split without stealing source pin, and Focus Dock detach-to-tab", async () => {
    const env = makeDragTestEnv({
      initialPins: [
        { kind: "session", key: "tab-multi", tabId: "tab-multi", workspaceKey: "local:/Users/alice/Projects/api" },
        { kind: "workspace", key: "local:/Users/alice/Projects/web" },
      ],
      activeTabId: "tab-multi",
      extraSpaces: [],
      panes: [
        { pane: "p-m1", tab: "tab-multi", terminal: "term-m1", cwd: "/Users/alice/Projects/api", title: "Claude", focused: true, zoomed: false },
        { pane: "p-m2", tab: "tab-multi", terminal: "term-m2", cwd: "/Users/alice/Projects/api", title: "Shell", focused: false, zoomed: false },
        { pane: "p-other", tab: "tab-other", terminal: "term-other", cwd: "/Users/alice/Projects/api", title: "Other", focused: false, zoomed: false },
      ],
      headers: [
        { paneId: "p-m1", tabId: "tab-multi", bounds: { x: 281, y: 50, width: 492, height: 30 } },
        { paneId: "p-m2", tabId: "tab-multi", bounds: { x: 781, y: 50, width: 491, height: 30 } },
      ],
    });
    // Add tab-multi to sp-api
    env.getSpaces()[0].tabs.push({
      id: "tab-multi",
      name: "3",
      named: false,
      active: true,
      panes: 2,
      zoomed: false,
    });

    const splitPaneSource = buildSidebarDragSource({
      kind: "split-pane",
      paneId: "p-m2",
      tabId: "tab-multi",
      spaceId: "sp-api",
      terminal: "term-m2",
      address: "term-m2",
      workspaceKey: "local:/Users/alice/Projects/api",
      machine: null,
      cwd: "/Users/alice/Projects/api",
      title: "Shell",
      paneCount: 2,
      movable: true,
    });

    // 1. Sibling center swap (drag p-m2 onto center of p-m1)
    assert.ok(env.coord.beginDrag(splitPaneSource, { x: 130, y: 200 }));
    const swapHover = env.coord.updatePointer({ x: 520, y: 400 });
    assert.equal(swapHover.targetPane, "p-m1");
    assert.equal(swapHover.zone, "center");
    assert.equal(swapHover.action, "swap-pane");
    const swapRes = await env.coord.commitDrop();
    assert.equal(swapRes.outcome, "swap-pane");
    assert.deepEqual(env.runCalls, [{ cmd: "pane.swap", args: { pane: "p-m2", target: "p-m1" } }]);

    // 2. Detach Split Pane from sidebar onto Focus Dock Pinned slot 1
    env.runCalls.length = 0;
    assert.ok(env.coord.beginDrag(splitPaneSource, { x: 130, y: 200 }));
    const dockPinHover = env.coord.updatePointer({ x: 385, y: 20 });
    assert.equal(dockPinHover.action, "detach-pin");
    assert.equal(dockPinHover.dropSlot, 1);
    const detachRes = await env.coord.commitDrop();
    assert.equal(detachRes.outcome, "detach-pin");
    assert.deepEqual(
      env.runCalls.map((c) => c.cmd),
      ["terminal.park", "terminal.keep", "tab.rename", "tab.select", "pane.focus"],
    );
    assert.deepEqual(env.runCalls[2].args, { id: detachRes.newTabId, name: "" });
    assert.deepEqual(env.runCalls[3].args, { id: "tab-multi" });
    assert.deepEqual(env.runCalls[4].args, { pane: "p-m1" });
    assert.deepEqual(
      env.getPins().map((p) => p.key),
      ["tab-multi", detachRes.newTabId, "local:/Users/alice/Projects/web"],
    );
  });

  it("preserves the source ◫N Session pin when dragging one of its Split Pane children into another Session tab", async () => {
    const env = makeDragTestEnv({
      initialPins: [
        { kind: "session", key: "tab-multi", tabId: "tab-multi", workspaceKey: "local:/Users/alice/Projects/api" },
      ],
      activeTabId: "tab-active",
      panes: [
        { pane: "p-active", tab: "tab-active", terminal: "term-active", cwd: "/Users/alice/Projects/api", title: "Main", focused: true, zoomed: false },
        { pane: "p-m1", tab: "tab-multi", terminal: "term-m1", cwd: "/Users/alice/Projects/api", title: "Claude", focused: false, zoomed: false },
        { pane: "p-m2", tab: "tab-multi", terminal: "term-m2", cwd: "/Users/alice/Projects/api", title: "Shell", focused: false, zoomed: false },
      ],
    });
    env.getSpaces()[0].tabs.push({
      id: "tab-multi",
      name: "3",
      named: false,
      active: false,
      panes: 2,
      zoomed: false,
    });

    const splitPaneSource = buildSidebarDragSource({
      kind: "split-pane",
      paneId: "p-m2",
      tabId: "tab-multi",
      spaceId: "sp-api",
      terminal: "term-m2",
      workspaceKey: "local:/Users/alice/Projects/api",
      machine: null,
      cwd: "/Users/alice/Projects/api",
      title: "Shell",
      paneCount: 2,
      movable: true,
    });

    assert.ok(env.coord.beginDrag(splitPaneSource, { x: 130, y: 200 }));
    const bottomHover = env.coord.updatePointer({ x: 760, y: 740 });
    assert.equal(bottomHover.action, "split-bottom");
    const res = await env.coord.commitDrop();
    assert.equal(res.outcome, "split-bottom");

    // tab-multi still has p-m1 alive, so its pin MUST stay intact!
    assert.deepEqual(
      env.getPins().map((p) => p.key),
      ["tab-multi"],
      "moving one pane out of a still-alive ◫2 Session must not steal its pin",
    );
  });

  it("pins active or dormant Workspace rows at exact Focus Dock slots while showing zero central split target", async () => {
    const env = makeDragTestEnv({
      initialPins: [
        { kind: "workspace", key: "local:/Users/alice/Projects/api" },
        { kind: "workspace", key: "local:/Users/alice/Projects/web" },
      ],
      headerReveal: "never",
    });

    const dormantWsSource = buildSidebarDragSource({
      kind: "workspace",
      key: "local:/Users/alice/Projects/docs",
      name: "docs",
      folder: "/Users/alice/Projects/docs",
      machine: null,
      dormant: true,
      primarySpaceId: null,
    });

    assert.ok(env.coord.beginDrag(dormantWsSource, { x: 110, y: 410 }));

    // Hovering anywhere over central area -> targetRegion "none", no split target, no fallback preview
    const overCenter = env.coord.updatePointer({ x: 760, y: 400 });
    assert.equal(overCenter.targetRegion, "none");
    assert.equal(overCenter.action, null);
    assert.equal(resolveFallbackDropPreview(overCenter), null);
    assert.equal(env.sharedMap.get(DRAG_SHARED_KEY), undefined);

    // Hovering over Recent side of Focus Dock -> not detachable, returns none
    const overRecent = env.coord.updatePointer({ x: 640, y: 20 });
    assert.equal(overRecent.targetRegion, "none");
    assert.equal(overRecent.action, null);

    // Hovering over Pinned Items insertion bar between pin 0 and pin 1 -> slot 1
    const overPinnedSlot1 = env.coord.updatePointer({ x: 385, y: 20 });
    assert.equal(overPinnedSlot1.targetRegion, "dock");
    assert.equal(overPinnedSlot1.dockZone, "pinned");
    assert.equal(overPinnedSlot1.dropSlot, 1);
    assert.equal(overPinnedSlot1.action, "pin-item");
    assert.equal(overPinnedSlot1.label, "Pin Workspace");

    const pinRes = await env.coord.commitDrop();
    assert.equal(pinRes.outcome, "pin-item");
    assert.equal(pinRes.kind, "workspace");
    assert.equal(pinRes.key, "local:/Users/alice/Projects/docs");
    assert.deepEqual(
      env.getPins().map((p) => p.key),
      [
        "local:/Users/alice/Projects/api",
        "local:/Users/alice/Projects/docs",
        "local:/Users/alice/Projects/web",
      ],
    );
    assert.equal(env.runCalls.length, 0);
  });

  it("pins a multi-pane ◫N Session row onto Focus Dock Pinned Items while disallowing central-pane split drops", async () => {
    const env = makeDragTestEnv({
      initialPins: [
        { kind: "workspace", key: "local:/Users/alice/Projects/api" },
        { kind: "workspace", key: "local:/Users/alice/Projects/web" },
      ],
    });

    const multiPaneSessionSource = buildSidebarDragSource({
      kind: "session",
      tabId: "tab-split",
      paneId: "p-s1",
      terminal: "term-s1",
      spaceId: "sp-api",
      workspaceKey: "local:/Users/alice/Projects/api",
      machine: null,
      folder: "/Users/alice/Projects/api",
      title: "Split Claude",
      paneCount: 2,
    });
    assert.ok(multiPaneSessionSource);
    assert.equal(isEligibleDockDragSource(multiPaneSessionSource), true);
    assert.equal(isEligibleCentralDragSource(multiPaneSessionSource), false);

    assert.ok(env.coord.beginDrag(multiPaneSessionSource, { x: 110, y: 260 }));

    // Central pane hover stays disabled (targetRegion "none", no split/switch action)
    const overCentralEdge = env.coord.updatePointer({ x: 310, y: 400 });
    assert.equal(overCentralEdge.targetRegion, "none");
    assert.equal(overCentralEdge.action, null);
    const overCentralCenter = env.coord.updatePointer({ x: 760, y: 400 });
    assert.equal(overCentralCenter.targetRegion, "none");
    assert.equal(overCentralCenter.action, null);

    // Recent side of Focus Dock is not a detach target for a parent ◫N Session row
    const overRecent = env.coord.updatePointer({ x: 640, y: 20 });
    assert.equal(overRecent.targetRegion, "none");
    assert.equal(overRecent.action, null);

    // Focus Dock Pinned Items insertion bar between pin 0 and pin 1 -> pins at slot 1
    const overPinnedSlot1 = env.coord.updatePointer({ x: 385, y: 20 });
    assert.equal(overPinnedSlot1.targetRegion, "dock");
    assert.equal(overPinnedSlot1.dockZone, "pinned");
    assert.equal(overPinnedSlot1.dropSlot, 1);
    assert.equal(overPinnedSlot1.action, "pin-item");
    assert.equal(overPinnedSlot1.label, "Pin Session");

    const pinRes = await env.coord.commitDrop();
    assert.equal(pinRes.outcome, "pin-item");
    assert.equal(pinRes.kind, "session");
    assert.equal(pinRes.key, "tab-split");
    assert.deepEqual(
      env.getPins().map((p) => p.key),
      [
        "local:/Users/alice/Projects/api",
        "tab-split",
        "local:/Users/alice/Projects/web",
      ],
    );
    assert.equal(env.runCalls.length, 0);
  });

  it("drags an expanded zoomed Split Pane (movable: false) from the sidebar for central split and Focus Dock detach-pin", async () => {
    const env = makeDragTestEnv({
      initialPins: [
        { kind: "workspace", key: "local:/Users/alice/Projects/api" },
        { kind: "workspace", key: "local:/Users/alice/Projects/web" },
      ],
      activeTabId: "tab-zoomed",
      panes: [
        { pane: "p-z1", tab: "tab-zoomed", terminal: "term-z1", cwd: "/Users/alice/Projects/api", title: "Zoomed Claude", focused: true, zoomed: true },
        { pane: "p-z2", tab: "tab-zoomed", terminal: "term-z2", cwd: "/Users/alice/Projects/api", title: "Hidden Shell", focused: false, zoomed: false },
      ],
    });
    env.getSpaces()[0].tabs.push({
      id: "tab-zoomed",
      name: "3",
      named: false,
      active: true,
      panes: 2,
      zoomed: true,
    });
    env.registry.recordPaneHeader(
      "p-z1",
      { x: 281, y: 50, width: 970, height: 30 },
      { tabId: "tab-zoomed", headerPosition: "top", zoom: 1 },
    );

    const zoomedSplitSource = buildSidebarDragSource({
      kind: "split-pane",
      paneId: "p-z2",
      tabId: "tab-zoomed",
      spaceId: "sp-api",
      terminal: "term-z2",
      address: "term-z2",
      workspaceKey: "local:/Users/alice/Projects/api",
      machine: null,
      cwd: "/Users/alice/Projects/api",
      title: "Hidden Shell",
      paneCount: 2,
      movable: false,
      zoomed: true,
    });
    assert.ok(zoomedSplitSource);

    // 1. Central right-edge split unzooms p-z1 and attaches term-z2 beside it
    assert.ok(env.coord.beginDrag(zoomedSplitSource, { x: 130, y: 240 }));
    const rightHover = env.coord.updatePointer({ x: 1200, y: 400 });
    assert.equal(rightHover.targetRegion, "main");
    assert.equal(rightHover.targetPane, "p-z1");
    assert.equal(rightHover.zone, "right");
    assert.equal(rightHover.action, "split-right");
    const splitRes = await env.coord.commitDrop();
    assert.equal(splitRes.outcome, "split-right");
    assert.deepEqual(
      env.runCalls.map((c) => c.cmd),
      ["terminal.park", "pane.zoom", "pane.focus", "terminal.keep"],
    );

    // 2. Focus Dock detach-pin also works on a movable: false zoomed Split Pane child
    env.runCalls.length = 0;
    assert.ok(env.coord.beginDrag(zoomedSplitSource, { x: 130, y: 240 }));
    const dockHover = env.coord.updatePointer({ x: 385, y: 20 });
    assert.equal(dockHover.targetRegion, "dock");
    assert.equal(dockHover.action, "detach-pin");
    assert.equal(dockHover.dropSlot, 1);
    const detachRes = await env.coord.commitDrop();
    assert.equal(detachRes.outcome, "detach-pin");
    assert.deepEqual(
      env.runCalls.map((c) => c.cmd),
      ["terminal.park", "terminal.keep", "tab.rename", "tab.select", "pane.focus"],
    );
  });

  it("skips redundant setShared writes in applyPinAtSlot when serialized pin payload is unchanged", async () => {
    const sharedState = new Map([
      [
        "herdr-works.arbor.pins",
        [
          { kind: "workspace", key: "local:/Users/alice/Projects/api" },
          { kind: "workspace", key: "local:/Users/alice/Projects/web" },
        ],
      ],
    ]);
    let pinWrites = 0;
    const registry = createDragGeometryRegistry();
    registry.recordDockBounds({ x: 273, y: 0, width: 1007, height: 42 }, 1);
    registry.recordDockLayout({
      dockMode: "single-row",
      pillAreaBounds: { x: 283, y: 0, width: 820, height: 42 },
      pinnedBounds: [
        { left: 283, right: 383, pinIndex: 0 },
        { left: 388, right: 488, pinIndex: 1 },
      ],
      dividerX: 500,
      pinnedCount: 2,
      recentCount: 0,
    });
    const coord = createDragDriver(
      {
        shared: (k) => sharedState.get(k),
        setShared: (k, v) => {
          if (k === "herdr-works.arbor.pins") pinWrites += 1;
          sharedState.set(k, v);
        },
        run: () => {},
      },
      { geometryRegistry: registry },
    );

    const wsSource = buildSidebarDragSource({
      kind: "workspace",
      key: "local:/Users/alice/Projects/api",
      name: "api",
      folder: "/Users/alice/Projects/api",
      machine: null,
    });
    assert.ok(coord.beginDrag(wsSource, { x: 100, y: 100 }));
    const overSlot0 = coord.updatePointer({ x: 300, y: 20 });
    assert.equal(overSlot0.action, "pin-item");
    assert.equal(overSlot0.dropSlot, 0);
    await coord.commitDrop();
    assert.equal(pinWrites, 0, "re-pinning an item at its existing slot must not call setShared");
  });

  it("cancels cleanly on Escape/right-click and enforces 5px drag threshold & 3-mod pane-drag.js mirror parity", () => {
    assert.equal(PANE_DRAG_THRESHOLD_PX, 5);
    assert.equal(isPaneClickFocus({ x: 100, y: 100 }, { x: 103, y: 103 }), true);
    assert.equal(shouldStartPaneDrag({ x: 100, y: 100 }, { x: 103, y: 103 }), false);
    assert.equal(shouldStartPaneDrag({ x: 100, y: 100 }, { x: 105, y: 100 }), true);

    const env = makeDragTestEnv();
    const sessSource = buildSidebarDragSource({
      kind: "session",
      tabId: "tab-other",
      paneId: "p-other",
      terminal: "term-other",
      spaceId: "sp-api",
      workspaceKey: "local:/Users/alice/Projects/api",
      machine: null,
      folder: "/Users/alice/Projects/api",
      title: "Side Agent",
      paneCount: 1,
    });

    env.coord.beginDrag(sessSource, { x: 100, y: 100 });
    env.coord.updatePointer({ x: 310, y: 400 });
    assert.ok(env.sharedMap.get(DRAG_SHARED_KEY)?.active);

    const cancelled = env.coord.cancelDrag("escape");
    assert.equal(cancelled.outcome, "cancelled");
    assert.equal(env.coord.isDragging(), false);
    assert.equal(env.sharedMap.get(DRAG_SHARED_KEY), null);
    assert.equal(env.runCalls.length, 0);

    // 3-mod byte-for-byte mirror parity
    const sidebarSrc = readFileSync(new URL("../mods/arbor-sidebar/core/pane-drag.js", import.meta.url), "utf8");
    const paneSrc = readFileSync(new URL("../mods/arbor-pane/core/pane-drag.js", import.meta.url), "utf8");
    const dockSrc = readFileSync(new URL("../mods/arbor-dock/core/pane-drag.js", import.meta.url), "utf8");
    assert.equal(sidebarSrc, paneSrc, "arbor-sidebar and arbor-pane pane-drag.js must match byte-for-byte");
    assert.equal(sidebarSrc, dockSrc, "arbor-sidebar and arbor-dock pane-drag.js must match byte-for-byte");
  });
});

describe("sidebar-drag — arbor-sidebar view wiring", () => {
  it("wires sidebar drag initiation on Session, Split Pane, Child Terminal, and Workspace rows with Escape/right-click cancel and keeps Inbox/History excluded", () => {
    const mainSrc = readFileSync(new URL("../mods/arbor-sidebar/main.js", import.meta.url), "utf8");
    const treeSrc = readFileSync(
      new URL("../mods/arbor-sidebar/sidebar-tree.js", import.meta.url),
      "utf8",
    );
    const inboxSrc = readFileSync(
      new URL("../mods/arbor-sidebar/sidebar-inbox.js", import.meta.url),
      "utf8",
    );
    const sessionRowsSrc = readSessionRowViews();
    const dragHelperSrc = readFileSync(
      new URL("../mods/arbor-sidebar/sidebar-drag.js", import.meta.url),
      "utf8",
    );
    const overlaysSrc = readFileSync(
      new URL("../mods/arbor-sidebar/overlays.js", import.meta.url),
      "utf8",
    );

    // Sidebar root attaches window-level drag listeners, Escape, right-click cancel, and >=5px threshold
    assert.match(mainSrc, /sidebarDrag\.attachSidebarDragListeners\(/);
    assert.match(mainSrc, /sidebarDrag\.initSidebarDrag\(/);
    assert.match(mainSrc, /sidebarDrag\.closeSidebarDrag\(/);
    // Threshold, Escape / right-click cancel, and the handoff are Drag Runtime behaviour
    // (arbor-drag-runtime.test.js); the adapter only arms the runtime with the row's item.
    assert.match(dragHelperSrc, /createDragRuntime\(\{ region: "sidebar", herdr, canopy: view\.controller\?\.canopy \?\? null \}\)/);
    assert.match(dragHelperSrc, /\.on_mouse_down\("right",\s*\(e,\s*rightCx\)\s*=>\s*\{\s*rightCx\.stop_propagation\(\);/);
    assert.match(dragHelperSrc, /\.on_click\(\(e,\s*clickCx\)\s*=>\s*\{\s*clickCx\.stop_propagation\(\);/);

    // Draggable row types wired via attachSidebarRowDrag (Session/Split Pane/Child Terminal in session-rows.js; Workspaces in sidebar-tree.js)
    assert.match(sessionRowsSrc, /attachSidebarRowDrag\([\s\S]*?`child-terminal:\$\{child\.address\}`/);
    assert.match(sessionRowsSrc, /attachSidebarRowDrag\([\s\S]*?sessionRowKey/);
    assert.match(sessionRowsSrc, /attachSidebarRowDrag\([\s\S]*?`split:\$\{paneKey\}`/);
    assert.match(treeSrc, /attachSidebarRowDrag\([\s\S]*?dormantRow[\s\S]*?rowKey[\s\S]*?onRightDown:\s*onWsRightDown/);
    assert.match(treeSrc, /attachSidebarRowDrag\([\s\S]*?wsRowBase[\s\S]*?rowKey[\s\S]*?onRightDown:\s*onWsRightDown/);

    // No synthetic debug commands left in sidebar or dock
    assert.equal(mainSrc.includes("toggle-splits"), false);
    const dockMainSrc = readFileSync(new URL("../mods/arbor-dock/main.js", import.meta.url), "utf8");
    const dropPreviewSrc = readFileSync(new URL("../mods/arbor-dock/drop-preview.js", import.meta.url), "utf8");
    assert.equal(dockMainSrc.includes("startDockCommandLoop"), false);
    assert.equal(dropPreviewSrc.includes("buildDragPreviewPayload"), false);
    assert.match(
      dockMainSrc,
      /startLiveRuntime\(cx\)[\s\S]*?if\s*\(!this\.dragFocus\s*&&\s*cx\?\.focus_handle\)\s*\{\s*this\.dragFocus\s*=\s*cx\.focus_handle\(\);/,
    );

    // Inbox rows and Session History overlay do NOT wire sidebar drag initiation
    assert.equal(inboxSrc.includes("attachSidebarRowDrag"), false);
    assert.equal(inboxSrc.includes("armSidebarDrag"), false);
    const menuViewSrc = readFileSync(new URL("../mods/arbor-sidebar/workspace-menu-view.js", import.meta.url), "utf8");
    assert.equal(overlaysSrc.includes("attachSidebarRowDrag"), false);
    assert.equal(overlaysSrc.includes("armSidebarDrag"), false);
    assert.equal(menuViewSrc.includes("attachSidebarRowDrag"), false);
    assert.equal(menuViewSrc.includes("armSidebarDrag"), false);
  });
});

// Regression (fix/arbor-drag-regression): GPUI exposes `viewport_size()` on the ambient
// `window` global, not on the callback `cx` (gpui-kit.d.ts `Window` vs `Context`). Every Arbor
// drag host read `cx?.viewport_size?.()`, which is always undefined live, so the coordinator's
// main work area resolved to null and every central-pane drop (4-way split, center switch,
// re-split, swap) silently did nothing while Focus Dock drops kept working.
describe("drag viewport source — ambient window, not cx", () => {
  const SAME_WS_SESSION = {
    kind: "session",
    tabId: "tab-other",
    paneId: "p-other",
    terminal: "term-other",
    spaceId: "sp-api",
    workspaceKey: "local:/Users/alice/Projects/api",
    machine: null,
    folder: "/Users/alice/Projects/api",
    title: "Side Agent",
    paneCount: 1,
  };

  it("resolves a central-pane split target when the host has no cached viewport but the ambient window has one", () => {
    const env = makeDragTestEnv({
      viewportSize: () => null,
      root: { window: { viewport_size: () => ({ width: 1280, height: 800 }) } },
    });
    assert.ok(env.coord.beginDrag(buildSidebarDragSource(SAME_WS_SESSION), { x: 120, y: 180 }));
    const hover = env.coord.updatePointer({ x: 1240, y: 400 });
    assert.equal(hover.targetRegion, "main");
    assert.equal(hover.zone, "right");
    assert.equal(hover.action, "split-right");
  });

  it("keeps central-pane targets dead (no throw) when no viewport source exists at all", () => {
    const env = makeDragTestEnv({ viewportSize: () => null, root: {} });
    assert.ok(env.coord.beginDrag(buildSidebarDragSource(SAME_WS_SESSION), { x: 120, y: 180 }));
    assert.equal(env.coord.updatePointer({ x: 1240, y: 400 }).targetRegion, "none");
  });

  it("readViewportSize reads the ambient window and survives an ambient throw or empty size", () => {
    const win = { viewport_size: () => ({ width: 1508, height: 820 }) };
    assert.deepEqual(readViewportSize({ window: win }), { width: 1508, height: 820 });
    const throwing = { viewport_size: () => { throw new Error("outside a host call"); } };
    assert.equal(readViewportSize({ window: throwing }), null);
    assert.equal(readViewportSize({}), null);
    assert.equal(readViewportSize({ window: { viewport_size: () => ({ width: 0, height: 0 }) } }), null);
  });

  it("no Arbor drag adapter samples the viewport: the Drag Runtime reads the ambient window", () => {
    const files = [
      "arbor-sidebar/main.js",
      "arbor-sidebar/sidebar-drag.js",
      "arbor-dock/main.js",
      "arbor-dock/drop-preview.js",
      "arbor-pane/main.js",
    ];
    for (const f of files) {
      const src = readFileSync(new URL(`../mods/${f}`, import.meta.url), "utf8");
      assert.doesNotMatch(src, /viewport_size|readViewportSize|lastViewportSize/, `${f} samples the viewport`);
    }
  });
});

describe("sidebar-drag — Session rows receive the sidebar view", () => {
  it("passes `view: this` into the session-rows context and threads it into every row's drag wiring", () => {
    const mainSrc = readFileSync(new URL("../mods/arbor-sidebar/main.js", import.meta.url), "utf8");
    const rowsSrc = readSessionRowViews();
    assert.match(mainSrc, /renderSession\(t, session, depth, baseIndent[^)]*\)\s*\{\s*return renderSessionRows\(t, session, depth, baseIndent, \{\s*view: this,/);
    // Each draggable row kind passes the same view into attachSidebarRowDrag.
    assert.equal((rowsSrc.match(/attachSidebarRowDrag\(/g) ?? []).length, 3);
    assert.equal((rowsSrc.match(/attachSidebarRowDrag\(\s*rowEl,\s*view,/g) ?? []).length, 2);
    assert.match(rowsSrc, /\),\s*view,\s*sessionRowKey,\s*session,/);
    for (const fn of ["renderChildTerminal", "renderSplitPane", "renderSession"]) {
      const body = rowsSrc.slice(rowsSrc.indexOf(`function ${fn}(`));
      assert.match(body.slice(0, 400), /const \{[^}]*\bview\b[^}]*\} = ctx;/, `${fn} destructures view from ctx`);
    }
  });
});

describe("sidebar-drag — in-sidebar Split Pane tear-off drag geometry, hit-testing & focus-preserving detach", () => {
  it("tracks zoom-normalized sidebarBounds in DragGeometryRegistry and publishes diff-guarded shared herdr-works.arbor.sidebarGeometry", () => {
    const registry = createDragGeometryRegistry();
    assert.equal(registry.getSidebarBounds(), null);

    // 1.5x zoom window pixels -> logical pixels
    const recorded = registry.recordSidebarBounds({ x: 0, y: 60, width: 408, height: 1050 }, 1.5);
    assert.deepEqual(recorded, { x: 0, y: 40, width: 272, height: 700 });
    assert.deepEqual(registry.getSidebarBounds(), { x: 0, y: 40, width: 272, height: 700 });

    const sharedMap = new Map();
    let writes = 0;
    const host = {
      shared: (k) => sharedMap.get(k),
      setShared: (k, v) => {
        writes += 1;
        sharedMap.set(k, v);
      },
    };

    const r1 = publishSidebarGeometryShared(host, registry.getSidebarBounds());
    assert.equal(r1.changed, true);
    assert.equal(writes, 1);
    assert.deepEqual(sharedMap.get(SIDEBAR_GEOMETRY_KEY), {
      sidebarBounds: { x: 0, y: 40, width: 272, height: 700 },
    });

    // Identical bounds -> zero redundant setShared writes
    const r2 = publishSidebarGeometryShared(host, { x: 0.2, y: 40.1, width: 271.9, height: 700.1 }, r1.json);
    assert.equal(r2.changed, false);
    assert.equal(writes, 1);

    // Clearing bounds (e.g., collapsing to Narrow Rail) clears registry and shared payload
    assert.equal(registry.recordSidebarBounds(null), null);
    assert.equal(registry.getSidebarBounds(), null);
    const r3 = publishSidebarGeometryShared(host, null, r2.json);
    assert.equal(r3.changed, true);
    assert.equal(sharedMap.get(SIDEBAR_GEOMETRY_KEY), null);
  });

  it("resolves detach-sidebar when dragging a detachable Split Pane outside its own row, cancels on self-row or non-detachable sources, and exposes resolveSidebarDropIndicator", () => {
    const env = makeDragTestEnv({
      activeTabId: "tab-multi",
      panes: [
        { pane: "p-m1", tab: "tab-multi", terminal: "term-m1", cwd: "/Users/alice/Projects/api", title: "Claude", focused: true, zoomed: false },
        { pane: "p-m2", tab: "tab-multi", terminal: "term-m2", cwd: "/Users/alice/Projects/api", title: "zsh", focused: false, zoomed: false },
      ],
    });
    env.getSpaces()[0].tabs.push({
      id: "tab-multi",
      name: "3",
      named: false,
      active: true,
      panes: 2,
      zoomed: false,
    });
    env.registry.recordSidebarBounds({ x: 0, y: 40, width: 272, height: 700 }, 1);

    const ownRowBounds = { x: 24, y: 200, width: 240, height: 25 };
    const splitPaneSource = buildSidebarDragSource({
      kind: "split-pane",
      paneId: "p-m2",
      tabId: "tab-multi",
      spaceId: "sp-api",
      terminal: "term-m2",
      address: "term-m2",
      workspaceKey: "local:/Users/alice/Projects/api",
      machine: null,
      cwd: "/Users/alice/Projects/api",
      title: "zsh",
      paneCount: 2,
    });

    // Pure hitTestSidebarZone sanity check
    assert.equal(
      hitTestSidebarZone({
        sidebarBounds: { x: 0, y: 40, width: 272, height: 700 },
        sourceBounds: ownRowBounds,
        pointer: { x: 100, y: 212 },
        source: splitPaneSource,
      }),
      null,
      "pointer inside dragged Split Pane's own row must return null",
    );
    assert.deepEqual(
      hitTestSidebarZone({
        sidebarBounds: { x: 0, y: 40, width: 272, height: 700 },
        sourceBounds: ownRowBounds,
        pointer: { x: 100, y: 260 },
        source: splitPaneSource,
      }),
      { targetRegion: "sidebar", action: "detach-sidebar", label: "Detach to Session" },
    );

    assert.ok(env.coord.beginDrag(splitPaneSource, { x: 100, y: 212 }, { sourceBounds: ownRowBounds }));

    // Dragging horizontally inside its own row stays targetRegion "none" (no-op)
    const onOwnRow = env.coord.updatePointer({ x: 140, y: 212 });
    assert.equal(onOwnRow.targetRegion, "none");
    assert.equal(onOwnRow.action, null);
    assert.equal(resolveSidebarDropIndicator(onOwnRow, "tab-multi"), null);

    // Dragging onto sibling Session / Workspace / tree area outside own row resolves detach-sidebar
    const outsideOwnRow = env.coord.updatePointer({ x: 120, y: 260 });
    assert.equal(outsideOwnRow.targetRegion, "sidebar");
    assert.equal(outsideOwnRow.action, "detach-sidebar");
    assert.equal(outsideOwnRow.label, "Detach to Session");
    assert.equal(outsideOwnRow.disabled, false);

    const sharedDrag = env.sharedMap.get(DRAG_SHARED_KEY);
    assert.equal(sharedDrag?.targetRegion, "sidebar");
    assert.equal(sharedDrag?.action, "detach-sidebar");
    assert.deepEqual(resolveSidebarDropIndicator(sharedDrag, "tab-multi"), {
      action: "detach-sidebar",
      label: "Detach to Session",
      sourceTabId: "tab-multi",
      sourcePaneId: "p-m2",
      sourceLabel: "zsh",
    });
    assert.equal(resolveSidebarDropIndicator(sharedDrag, "tab-other"), null);

    // Returning pointer back to own row clears shared drag state and cancels cleanly
    const backOnOwnRow = env.coord.updatePointer({ x: 100, y: 212 });
    assert.equal(backOnOwnRow.targetRegion, "none");
    assert.equal(backOnOwnRow.action, null);
    assert.equal(env.sharedMap.get(DRAG_SHARED_KEY), null);

    // Escape cancel clears state and emits zero commands
    env.coord.updatePointer({ x: 120, y: 260 });
    assert.ok(env.sharedMap.get(DRAG_SHARED_KEY)?.active);
    const cancelled = env.coord.cancelDrag("escape");
    assert.equal(cancelled.outcome, "cancelled");
    assert.equal(env.sharedMap.get(DRAG_SHARED_KEY), null);
    assert.equal(env.runCalls.length, 0);

    // Non-detachable sources (session, workspace, Child Terminal, single-pane) must NOT trigger detach-sidebar
    for (const nonDetachable of [
      buildSidebarDragSource({
        kind: "session",
        tabId: "tab-other",
        paneId: "p-other",
        terminal: "term-other",
        spaceId: "sp-api",
        workspaceKey: "local:/Users/alice/Projects/api",
        paneCount: 1,
      }),
      buildSidebarDragSource({
        kind: "workspace",
        key: "local:/Users/alice/Projects/api",
        name: "api",
        folder: "/Users/alice/Projects/api",
      }),
      buildSidebarDragSource({
        kind: "child-terminal",
        address: "term-sub1",
        terminal: "term-sub1",
        spaceId: "sp-api",
        workspaceKey: "local:/Users/alice/Projects/api",
      }),
      { ...splitPaneSource, paneCount: 1 },
    ]) {
      assert.equal(
        hitTestSidebarZone({
          sidebarBounds: { x: 0, y: 40, width: 272, height: 700 },
          sourceBounds: null,
          pointer: { x: 120, y: 260 },
          source: nonDetachable,
        }),
        null,
      );
    }
  });

  it("commits in-sidebar Split Pane tear-off for local and remote machines while preserving focus for unfocused vs focused panes", async () => {
    const env = makeDragTestEnv({
      activeSpaceId: "sp-api",
      activeTabId: "tab-multi",
      extraSpaces: [
        {
          id: "vps/sp-ops",
          name: "ops",
          folder: "/srv/ops",
          machine: "vps",
          active: false,
          tabs: [
            { id: "vps/tab-9", name: "1", named: false, active: true, panes: 2, zoomed: false },
          ],
        },
      ],
      panes: [
        { pane: "p-m1", tab: "tab-multi", terminal: "term-m1", cwd: "/Users/alice/Projects/api", title: "Claude", focused: true, zoomed: false },
        { pane: "p-m2", tab: "tab-multi", terminal: "term-m2", cwd: "/Users/alice/Projects/api", title: "zsh", focused: false, zoomed: false },
        { pane: "vps/p-1", tab: "vps/tab-9", terminal: "vps/t-1", cwd: "/srv/ops", title: "Remote Claude", focused: false, zoomed: false },
        { pane: "vps/p-2", tab: "vps/tab-9", terminal: "vps/t-2", cwd: "/srv/ops", title: "Remote Logs", focused: false, zoomed: false },
      ],
    });
    env.getSpaces()[0].tabs.push({
      id: "tab-multi",
      name: "3",
      named: false,
      active: true,
      panes: 2,
      zoomed: false,
    });
    env.registry.recordSidebarBounds({ x: 0, y: 40, width: 272, height: 700 }, 1);

    // 1. Unfocused remote Split Pane dragged onto sidebar -> detaches into vps/sp-ops AND restores focus to local sp-api / tab-multi / p-m1
    const remotePaneSrc = buildSidebarDragSource({
      kind: "split-pane",
      paneId: "vps/p-2",
      tabId: "vps/tab-9",
      spaceId: "vps/sp-ops",
      terminal: "vps/t-2",
      address: "vps/t-2",
      workspaceKey: "vps:/srv/ops",
      machine: "vps",
      cwd: "/srv/ops",
      title: "Remote Logs",
      paneCount: 2,
    });
    assert.ok(
      env.coord.beginDrag(remotePaneSrc, { x: 100, y: 420 }, {
        sourceBounds: { x: 24, y: 408, width: 240, height: 25 },
      }),
    );
    const remoteHover = env.coord.updatePointer({ x: 110, y: 460 });
    assert.equal(remoteHover.targetRegion, "sidebar");
    assert.equal(remoteHover.action, "detach-sidebar");

    const remoteRes = await env.coord.commitDrop();
    assert.equal(remoteRes.outcome, "detach-sidebar");
    assert.equal(remoteRes.wasDraggedPaneFocused, false);
    assert.deepEqual(
      env.runCalls.map((c) => c.cmd),
      ["terminal.park", "space.select", "terminal.keep", "tab.rename", "space.select", "tab.select", "pane.focus"],
    );
    assert.deepEqual(env.runCalls[0].args, { terminal: "vps/t-2" });
    assert.deepEqual(env.runCalls[1].args, { id: "vps/sp-ops" });
    assert.deepEqual(env.runCalls[2].args, { terminal: "vps/t-2", place: "tab" });
    assert.deepEqual(env.runCalls[3].args, { id: remoteRes.newTabId, name: "" });
    assert.deepEqual(env.runCalls[4].args, { id: "sp-api" });
    assert.deepEqual(env.runCalls[5].args, { id: "tab-multi" });
    assert.deepEqual(env.runCalls[6].args, { pane: "p-m1" });
    assert.ok(
      env.getSpaces().find((s) => s.id === "vps/sp-ops").tabs.some((t) => t.id === remoteRes.newTabId),
      "detached remote Split Pane must land in its own remote Workspace space",
    );

    // 2. Focused local Split Pane (p-m1) dragged onto sidebar -> follows focus into new standalone Session
    env.runCalls.length = 0;
    const focusedLocalSrc = buildSidebarDragSource({
      kind: "split-pane",
      paneId: "p-m1",
      tabId: "tab-multi",
      spaceId: "sp-api",
      terminal: "term-m1",
      address: "term-m1",
      workspaceKey: "local:/Users/alice/Projects/api",
      machine: null,
      cwd: "/Users/alice/Projects/api",
      title: "Claude",
      paneCount: 2,
    });
    assert.ok(
      env.coord.beginDrag(focusedLocalSrc, { x: 100, y: 180 }, {
        sourceBounds: { x: 24, y: 168, width: 240, height: 25 },
      }),
    );
    env.coord.updatePointer({ x: 100, y: 240 });
    const focusedRes = await env.coord.commitDrop();
    assert.equal(focusedRes.outcome, "detach-sidebar");
    assert.equal(focusedRes.wasDraggedPaneFocused, true);
    assert.deepEqual(
      env.runCalls.map((c) => c.cmd),
      ["terminal.park", "terminal.keep", "tab.rename", "tab.select", "pane.focus"],
    );
    assert.deepEqual(env.runCalls[3].args, { id: focusedRes.newTabId });
    assert.deepEqual(env.runCalls[4].args, { pane: focusedRes.newPaneId });
  });

  it("wires sidebar tree bounds recording, self-row sourceBounds, in-sidebar drop banner, and Narrow Rail bounds clear in arbor-sidebar views", () => {
    const mainSrc = readFileSync(new URL("../mods/arbor-sidebar/main.js", import.meta.url), "utf8");
    const dragHelperSrc = readFileSync(
      new URL("../mods/arbor-sidebar/sidebar-drag.js", import.meta.url),
      "utf8",
    );
    const sessionRowsSrc = readSessionRowViews();

    assert.match(dragHelperSrc, /export function recordSidebarTreeBounds\(/);
    assert.match(dragHelperSrc, /export function clearSidebarTreeBounds\(/);
    assert.match(mainSrc, /recordSidebarTreeBounds\(/);
    assert.match(mainSrc, /\.on_mouse_move\(\(e\) => sidebarDrag\.recordSidebarTreeBounds\(this, e\?\.bounds\)\)/);
    assert.match(mainSrc, /clearSidebarTreeBounds\(/);
    assert.match(mainSrc, /renderSidebarDetachDropBanner\(/);
    assert.match(sessionRowsSrc, /dragRuntime\?\.preview\(\{ tabId: session\.tabId, locale \}\)/);
    assert.match(sessionRowsSrc, /export function renderSidebarDetachDropBanner\(/);
    assert.match(sessionRowsSrc, /arbor-sidebar-detach-drop-/);
  });

  it("stamps paneCount and folder on every splitPanes entry from controller projection so drag-out detach always sees true paneCount", () => {
    const { host } = makeSidebarHost();
    const controller = createArborController(host, { storageOptions: { readOnly: true } });
    const snap = {
      home: "/Users/alice",
      now: 1700000000000,
      layout: makeLayout(),
      window: { platform: "macos", visible: true },
      machines: [{ name: null, layout: "ready" }],
      spaces: [
        {
          id: "sp-api",
          name: "api",
          folder: "/Users/alice/Projects/api",
          machine: null,
          active: true,
          tabs: [{ id: "tab-multi", index: 1, name: "Multi", named: true, active: true, panes: 3, status: "working" }],
        },
      ],
      panes: [
        { pane: "p-1", tab: "tab-multi", terminal: "t-1", cwd: "/Users/alice/Projects/api", title: "Claude", focused: true },
        { pane: "p-2", tab: "tab-multi", terminal: "t-2", cwd: "/Users/alice/Projects/api", title: "cargo test", focused: false },
        { pane: "p-3", tab: "tab-multi", terminal: "t-3", cwd: "/Users/alice/Projects/api", title: "zsh", focused: false },
      ],
      agents: [],
      terminals: [],
      focused: { space: "sp-api", tab: "tab-multi", pane: "p-1", terminal: "t-1" },
    };
    const vm = controller.sync(snap);
    const apiWs = findWorkspaces(vm.machines[0].nodes)[0];
    const multiSession = apiWs.sessions.find((s) => s.tabId === "tab-multi");
    assert.ok(multiSession);
    assert.equal(multiSession.splitPanes.length, 3);
    for (const entry of multiSession.splitPanes) {
      assert.equal(entry.paneCount, 3);
      assert.equal(entry.workspaceKey, apiWs.key);
      assert.equal(entry.folder, "/Users/alice/Projects/api");
      const dragSource = buildSidebarDragSource(entry);
      assert.ok(dragSource);
      assert.equal(dragSource.kind, "pane");
      assert.equal(dragSource.paneCount, 3);
    }
  });

  it("upgrades stale pre-sidebarBounds drag geometry singletons across hot-reloads while preserving dock/pane state", () => {
    const fakeRoot = {};
    const dockBounds = { x: 272, y: 0, width: 1000, height: 42 };
    const staleRegistry = {
      getDockBounds: () => dockBounds,
      getDockLayout: () => ({ dockMode: "single-row", pinnedBounds: [], pinnedCount: 0, recentCount: 0 }),
      getDockActions: () => ({ pinAtSlot: () => {} }),
      getPaneHeaders: () => new Map([["p-1", { paneId: "p-1", tabId: "tab-1", x: 280, y: 50, width: 400, height: 30, headerPosition: "top" }]]),
    };
    fakeRoot[Symbol.for("herdr-works.arbor.dragGeometry")] = staleRegistry;

    const upgraded = acquireDragGeometryRegistry(fakeRoot);
    assert.notEqual(upgraded, staleRegistry);
    assert.equal(typeof upgraded.recordSidebarBounds, "function");
    assert.equal(typeof upgraded.getSidebarBounds, "function");
    assert.deepEqual(upgraded.getDockBounds(), dockBounds);
    assert.equal(upgraded.getPaneHeaders("tab-1").get("p-1")?.width, 400);

    const sb = upgraded.recordSidebarBounds({ x: 0, y: 0, width: 272, height: 820 }, 1);
    assert.deepEqual(sb, { x: 0, y: 0, width: 272, height: 820 });
    assert.deepEqual(upgraded.getSidebarBounds(), { x: 0, y: 0, width: 272, height: 820 });
  });

  it("does not chain a second on_window_mouse_up on the same root element (prevents clobbering left mouse-up commit)", () => {
    const sidebarDragSrc = readFileSync(
      new URL("../mods/arbor-sidebar/sidebar-drag.js", import.meta.url),
      "utf8",
    );
    const dockMainSrc = readFileSync(
      new URL("../mods/arbor-dock/main.js", import.meta.url),
      "utf8",
    );
    assert.equal((sidebarDragSrc.match(/\.on_window_mouse_up\(/g) ?? []).length, 1);
    assert.match(sidebarDragSrc, /\.on_window_mouse_up\("left"/);
    assert.match(dockMainSrc, /\.on_window_mouse_up\("left"/);
    assert.doesNotMatch(
      dockMainSrc,
      /\.on_window_mouse_up\("left"[\s\S]{0,120}\)\s*\.on_window_mouse_up\("right"/,
    );
  });
});
