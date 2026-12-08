import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  buildPillHoverCardModel,
  buildSplitPanePips,
  createDockController,
  resolveDockPillVisuals,
  resolveNextSplitPane,
  resolvePillDisplayTitle,
  resolveTabTrailingActionIcon,
} from "../mods/arbor-dock/core/dock-controller.js";
import { createDragRuntime } from "../mods/arbor-dock/core/pane-drag.js";
import { createArborController } from "../mods/arbor-sidebar/core/controller.js";
import { sessionTrailingSlots } from "../mods/arbor-sidebar/core/session-row.js";
import { readSessionRowViews, readSessionRowViewFiles } from "./support/session-row-views.js";

function makeFakeFs() {
  const files = new Map();
  return {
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
}

function makeBridge() {
  const fs = makeFakeFs();
  const shared = new Map();
  const storage = new Map();
  const runs = { sidebar: [], dock: [] };
  const sidebarHost = {
    ...fs,
    run: (cmd, args) => runs.sidebar.push({ cmd, args }),
    setAgentOrder() {},
    openOverlay() {},
    shared: (k) => shared.get(k),
    setShared: (k, v) => shared.set(k, v),
    readStorage: (k) => storage.get(`sidebar:${k}`),
    writeStorage: (k, v) => storage.set(`sidebar:${k}`, v),
  };
  const dockHost = {
    run: (cmd, args) => runs.dock.push({ cmd, args }),
    openOverlay() {},
    shared: (k) => shared.get(k),
    setShared: (k, v) => shared.set(k, v),
    readStorage: (k) => storage.get(`dock:${k}`),
    writeStorage: (k, v) => storage.set(`dock:${k}`, v),
  };
  return { sidebarHost, dockHost, runs };
}

function makeLayout() {
  return {
    id: "root",
    type: "row",
    titlebar: "none",
    traffic_lights: [12, 16],
    children: [
      { id: "sidebar", hidden: false, size: { px: 272 } },
      {
        id: "work",
        children: [
          { id: "tabs", size: { px: 38 } },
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

const PROJECTS = [
  { name: "api", tab: "t-api", pane: "p-api", title: "API work" },
  { name: "web", tab: "t-web", pane: "p-web", title: "Web build" },
];

// One Space per project, one Claude Code Session per Space; `statuses` maps tab id -> status.
function makeSnap({ focusedTab, statuses = {}, now = 10_000 }) {
  const statusOf = (tab) => statuses[tab] ?? "idle";
  return {
    home: "/Users/alice",
    now,
    layout: makeLayout(),
    window: { platform: "macos", titlebar: "none", fullscreen: false, buttons: false },
    settings: { zoom: 1 },
    spaces: PROJECTS.map((p, i) => ({
      id: `sp-${p.name}`,
      index: i + 1,
      name: p.name,
      named: false,
      folder: `/Users/alice/Projects/${p.name}`,
      machine: null,
      branch: null,
      active: focusedTab === p.tab,
      status: statusOf(p.tab),
      tabs: [
        {
          id: p.tab,
          index: 1,
          name: "Claude Code",
          named: false,
          active: focusedTab === p.tab,
          status: statusOf(p.tab),
          panes: 1,
          zoomed: false,
          settled: false,
          settled_at: null,
          changed_at: now,
          working_since: null,
        },
      ],
    })),
    panes: PROJECTS.map((p) => ({
      pane: p.pane,
      terminal: `term-${p.name}`,
      tab: p.tab,
      title: p.title,
      name: null,
      cwd: `/Users/alice/Projects/${p.name}`,
      branch: null,
      status: statusOf(p.tab),
      app: "claude-code",
      program: { key: "claude", name: "Claude Code", icon: "icons/claude.svg", tint: true, agent: true, shell: false },
      focused: focusedTab === p.tab,
      zoomed: false,
      movable: true,
    })),
    agents: [],
    machines: [{ name: null, layout: "ready" }],
  };
}

describe("Focus Dock v2 — Pin/Unpin toggle (dock menu Pin row)", () => {
  it("pins an unpinned Recent Session on right-click and unpins it again on the next right-click", async () => {
    const bridge = makeBridge();
    const sidebar = createArborController(bridge.sidebarHost);
    const dock = createDockController(bridge.dockHost);
    await sidebar.loadPersistence();

    const snap = makeSnap({ focusedTab: "t-web" });
    sidebar.sync(snap);
    const before = dock.sync(snap);
    assert.deepEqual(before.pinnedItems, []);
    const recentWeb = before.recentItems.find((r) => r.key === "t-web");
    assert.ok(recentWeb, "visited Session t-web should surface as a Recent Session");

    // Right-click the Recent Session pill: promoted into Pinned Items, removed from Recent Sessions.
    assert.equal(dock.pins.apply({ type: "toggle", item: recentWeb }).pinned, true);
    sidebar.sync(snap);
    const pinned = dock.sync(snap);
    assert.deepEqual(
      pinned.pinnedItems.map((p) => ({ kind: p.kind, key: p.key, label: p.label })),
      [{ kind: "session", key: "t-web", label: "Web build" }],
    );
    assert.equal(pinned.recentItems.some((r) => r.key === "t-web"), false);

    // The sidebar sees the same pin (shared Pinned Items store).
    const sbVm = sidebar.sync(snap);
    const webSession = sbVm.machines[0].nodes
      .flatMap((n) => n.children ?? [n])
      .flatMap((ws) => ws.sessions ?? [])
      .find((s) => s.tabId === "t-web");
    assert.equal(webSession.pinned, true);

    // Right-click the now-pinned pill: unpinned, gone from Pinned Items, no terminal command issued.
    assert.equal(dock.pins.apply({ type: "toggle", item: pinned.pinnedItems[0] }).pinned, false);
    sidebar.sync(snap);
    const unpinned = dock.sync(snap);
    assert.deepEqual(unpinned.pinnedItems, []);
    assert.deepEqual(bridge.runs.dock, []);
  });

  it("appends right-click promotions after existing Pinned Items and unpins Workspace pins symmetrically", async () => {
    const bridge = makeBridge();
    const sidebar = createArborController(bridge.sidebarHost);
    const dock = createDockController(bridge.dockHost);
    await sidebar.loadPersistence();

    const snap = makeSnap({ focusedTab: "t-web", statuses: { "t-web": "working" } });
    sidebar.sync(snap);
    sidebar.pins.apply({ type: "toggle", item: { kind: "workspace", key: "local:/Users/alice/Projects/api" } }).pinned;
    sidebar.sync(snap);
    const vm = dock.sync(snap);
    const recentWeb = vm.recentItems.find((r) => r.key === "t-web");

    dock.pins.apply({ type: "toggle", item: recentWeb });
    sidebar.sync(snap);
    const afterPin = dock.sync(snap);
    assert.deepEqual(
      afterPin.pinnedItems.map((p) => ({ kind: p.kind, key: p.key })),
      [
        { kind: "workspace", key: "local:/Users/alice/Projects/api" },
        { kind: "session", key: "t-web" },
      ],
    );

    const unpinned = dock.pins.apply({ type: "toggle", item: afterPin.pinnedItems[0] });
    assert.deepEqual([unpinned.changed, unpinned.pinned], [true, false]);
    sidebar.sync(snap);
    assert.deepEqual(
      dock.sync(snap).pinnedItems.map((p) => p.key),
      ["t-web"],
    );
  });

  it("ignores right-click on a missing pill", () => {
    const bridge = makeBridge();
    const dock = createDockController(bridge.dockHost);
    assert.equal(dock.pins.apply({ type: "toggle", item: null }).changed, false);
    assert.deepEqual(dock.pins.read(), []);
  });

  it("opens the pill menu on right-click in both Focus Dock zones, cancelling active drags first", () => {
    const dockMain = readFileSync(new URL("../mods/arbor-dock/main.js", import.meta.url), "utf8");
    const pillView = readFileSync(new URL("../mods/arbor-dock/pill-view.js", import.meta.url), "utf8");
    assert.match(dockMain, /openPillMenuFromRightClick\(pill, e, cx\)\s*\{[\s\S]*if \(this\.drag\?\.active\)\s*\{\s*this\.cancelDrag\(cx, "right-click"\);\s*return;\s*\}/);
    assert.equal(
      (dockMain.match(/onMouseDownRight:\s*\(item, e, downCx\)\s*=>\s*this\.openPillMenuFromRightClick\(item, e, downCx\)/g) ?? []).length,
      2,
      "both renderPinnedPill and renderRecentPill open the pill menu on right-click",
    );
    assert.match(pillView, /\.on_mouse_down\("right",\s*\(e, cx\)\s*=>\s*onMouseDownRight\(pill, e, cx\)\)/);
  });
});

function findSession(vm, tabId) {
  return vm.machines[0].nodes
    .flatMap((n) => n.children ?? [n])
    .flatMap((ws) => ws.sessions ?? [])
    .find((s) => s.tabId === tabId);
}

describe("Sidebar v2 — two-slot Session row trailing chrome", () => {
  async function projectedSessions({ statuses, pinApi = false }) {
    const bridge = makeBridge();
    const sidebar = createArborController(bridge.sidebarHost);
    await sidebar.loadPersistence();
    const snap = makeSnap({ focusedTab: "t-api", statuses });
    sidebar.sync(snap);
    if (pinApi) {
      const api = findSession(sidebar.sync(snap), "t-api");
      sidebar.pins.apply({ type: "toggle", item: { ...api, kind: "session" } }).pinned;
    }
    const vm = sidebar.sync(snap);
    return { api: findSession(vm, "t-api"), web: findSession(vm, "t-web") };
  }

  it("renders [pin] [status] at rest for a pinned Session and [status] alone for an unpinned one", async () => {
    const { api, web } = await projectedSessions({
      statuses: { "t-api": "working", "t-web": "blocked" },
      pinApi: true,
    });
    assert.equal(api.pinned, true);
    assert.deepEqual(sessionTrailingSlots(api, { hovered: false }), {
      pin: { kind: "glyph" },
      status: { kind: "status", status: "working" },
    });
    assert.deepEqual(sessionTrailingSlots(web, { hovered: false }), {
      pin: null,
      status: { kind: "status", status: "blocked" },
    });
  });

  it("keeps the rightmost slot reserved when a pinned Session is idle so the pin glyph never moves", async () => {
    const { api, web } = await projectedSessions({ statuses: {}, pinApi: true });
    assert.deepEqual(sessionTrailingSlots(api, { hovered: false }), {
      pin: { kind: "glyph" },
      status: { kind: "empty" },
    });
    // Unpinned idle rows give the title the full width until hovered.
    assert.deepEqual(sessionTrailingSlots(web, { hovered: false }), { pin: null, status: null });
  });

  it("renders bare [pin/unpin] [x] on idle/done hover and preserves live status alongside guarded [x] on working rows", async () => {
    const { api, web } = await projectedSessions({
      statuses: { "t-api": "done", "t-web": "working" },
      pinApi: true,
    });
    assert.deepEqual(sessionTrailingSlots(api, { hovered: true }), {
      pin: { kind: "button", action: "unpin" },
      status: { kind: "close" },
    });
    assert.deepEqual(sessionTrailingSlots(web, { hovered: true }), {
      pin: { kind: "button", action: "pin" },
      status: { kind: "status", status: "working" },
      close: { kind: "close", guarded: true },
    });
  });

  it("gives split-agent rows status at rest and preserves live status with guarded x on hover, and Child Terminal rows status only", () => {
    const splitAgent = { status: "working", paneId: "p-2" };
    const rowKinds = { pinnable: false };
    assert.deepEqual(sessionTrailingSlots(splitAgent, { hovered: false, ...rowKinds }), {
      pin: null,
      status: { kind: "status", status: "working" },
    });
    assert.deepEqual(sessionTrailingSlots(splitAgent, { hovered: true, ...rowKinds }), {
      pin: null,
      status: { kind: "status", status: "working" },
      close: { kind: "close", guarded: true },
    });

    const childTerminal = { status: "blocked" };
    const subKinds = { pinnable: false, closable: false };
    assert.deepEqual(sessionTrailingSlots(childTerminal, { hovered: true, ...subKinds }), {
      pin: null,
      status: { kind: "status", status: "blocked" },
    });
    assert.deepEqual(sessionTrailingSlots({ status: "idle" }, { hovered: false, ...subKinds }), {
      pin: null,
      status: null,
    });
  });
});

describe("Sidebar v2 — Session row sub-view module", () => {
  const read = (rel) => readFileSync(new URL(`../mods/arbor-sidebar/${rel}`, import.meta.url), "utf8");

  it("renders Session, split-agent, and Child Terminal rows from session-rows.js through the two-slot projection", () => {
    const rowsJs = readSessionRowViews();
    const mainJs = read("main.js");
    for (const [name, src] of readSessionRowViewFiles()) {
      assert.ok(src.split("\n").length <= 800, `${name} must stay within the 800-line view cap`);
    }
    assert.equal((rowsJs.match(/(?:sessionTrailingSlots|childTerminalTrailingSlots)\(/g) ?? []).length, 3);
    assert.match(rowsJs, /\.size\(SLOT_PX\)/);
    assert.match(rowsJs, /const SLOT_PX = 20;/);
    assert.match(rowsJs, /h_flex\(\)\.flex_none\(\)\.gap\(TRAILING_SLOT_GAP\)/);
    // main.js delegates instead of carrying its own row chrome.
    assert.match(mainJs, /renderSessionRows\(t, session, depth, baseIndent,/);
    assert.equal(/toggleSessionPin|closeSplitAgent|renderChildTerminal\(/.test(mainJs), false);
  });

  it("keeps Child Terminal rows and the child-count toggle in child-terminal-rows.js, imported by session-rows.js", () => {
    const rowsJs = read("session-rows.js");
    const childJs = read("child-terminal-rows.js");
    const chromeJs = read("row-chrome.js");
    assert.match(childJs, /export function renderChildTerminal\(/);
    assert.match(childJs, /export function childTerminalToggle\(/);
    assert.match(childJs, /export function paneChildToggle\(/);
    assert.match(
      rowsJs,
      /import \{ paneChildToggle, renderChildTerminal, childTerminalToggle \} from "\.\/child-terminal-rows\.js";/,
    );
    assert.equal(/function (renderChildTerminal|childTerminalToggle|paneChildToggle)\(/.test(rowsJs), false);
    // Shared chrome sits below both row views, so neither imports the other's helpers.
    assert.match(childJs, /from "\.\/row-chrome\.js"/);
    assert.equal(/from "\.\/(session-rows|child-terminal-rows)\.js"/.test(chromeJs), false);
    assert.equal(/from "\.\/session-rows\.js"/.test(childJs), false);
  });
});

describe("Focus Dock v2 — multi-pane split pips ([● ●]) and click-when-focused pane cycling", () => {
  const THEME = {
    working: "#f0ae4f",
    blocked: "#ff8588",
    done: "#56c2d6",
    dim: "#8c95a8",
  };

  function makeSplitSnap({ focusedPaneId = "p-1", paneStatuses = ["working", "idle"] } = {}) {
    const panes = paneStatuses.map((status, idx) => ({
      pane: `p-${idx + 1}`,
      terminal: `term-${idx + 1}`,
      tab: "t-split",
      title: idx === 0 ? "Claude · dock-controller" : `zsh · pane ${idx + 1}`,
      name: null,
      cwd: "/Users/alice/Projects/api",
      branch: "arbor-v2",
      status,
      app: idx === 0 ? "claude-code" : "zsh",
      program:
        idx === 0
          ? { key: "claude", name: "Claude Code", icon: "icons/claude.svg", tint: true, agent: true, shell: false }
          : { key: "zsh", name: "zsh", icon: null, tint: false, agent: false, shell: true },
      focused: focusedPaneId === `p-${idx + 1}`,
      zoomed: false,
      movable: true,
    }));
    const otherPane = {
      pane: "p-other",
      terminal: "term-other",
      tab: "t-other",
      title: "Other session",
      name: null,
      cwd: "/Users/alice/Projects/web",
      branch: "main",
      status: "done",
      app: "claude-code",
      program: { key: "claude", name: "Claude Code", icon: "icons/claude.svg", tint: true, agent: true, shell: false },
      focused: focusedPaneId === "p-other",
      zoomed: false,
      movable: true,
    };
    return {
      home: "/Users/alice",
      now: 20_000,
      layout: makeLayout(),
      window: { platform: "macos", titlebar: "none", fullscreen: false, buttons: false },
      settings: { zoom: 1 },
      spaces: [
        {
          id: "sp-api",
          index: 1,
          name: "api",
          named: false,
          folder: "/Users/alice/Projects/api",
          machine: null,
          branch: "arbor-v2",
          active: focusedPaneId !== "p-other",
          status: "working",
          tabs: [
            {
              id: "t-split",
              index: 1,
              name: "Refactor Focus Dock",
              named: true,
              active: focusedPaneId !== "p-other",
              status: "working",
              panes: panes.length,
              zoomed: false,
              settled: false,
              settled_at: null,
              changed_at: 20_000,
              working_since: 19_000,
            },
          ],
        },
        {
          id: "sp-web",
          index: 2,
          name: "web",
          named: false,
          folder: "/Users/alice/Projects/web",
          machine: null,
          branch: "main",
          active: focusedPaneId === "p-other",
          status: "done",
          tabs: [
            {
              id: "t-other",
              index: 1,
              name: "Web build",
              named: true,
              active: focusedPaneId === "p-other",
              status: "done",
              panes: 1,
              zoomed: false,
              settled: false,
              settled_at: null,
              changed_at: 18_000,
              working_since: null,
            },
          ],
        },
      ],
      panes: [...panes, otherPane],
      agents: [],
      machines: [{ name: null, layout: "ready" }],
    };
  }

  it("projects per-pane live status pips (working, blocked, done, dim idle) up to 6 pips plus +N overflow only for multi-pane Sessions", () => {
    // Single-pane Session returns null (uses regular single status glyph)
    assert.equal(buildSplitPanePips([{ paneId: "p-1", status: "working" }], 1, THEME), null);

    // 2-pane split -> 2 colored pips, 0 overflow
    const two = buildSplitPanePips(
      [
        { paneId: "p-1", status: "working", focused: true },
        { paneId: "p-2", status: "idle", focused: false },
      ],
      2,
      THEME,
    );
    assert.deepEqual(two, {
      pips: [
        { paneId: "p-1", status: "working", color: THEME.working, focused: true },
        { paneId: "p-2", status: "idle", color: THEME.dim, focused: false },
      ],
      overflowCount: 0,
      totalCount: 2,
    });

    // 8-pane split -> first 6 pips mapped to semantic tokens + overflowCount: 2 (+2)
    const eight = buildSplitPanePips(
      [
        { paneId: "p-1", status: "working", focused: false },
        { paneId: "p-2", status: "blocked", focused: true },
        { paneId: "p-3", status: "done", focused: false },
        { paneId: "p-4", status: "idle", focused: false },
        { paneId: "p-5", status: "working", focused: false },
        { paneId: "p-6", status: "idle", focused: false },
        { paneId: "p-7", status: "done", focused: false },
        { paneId: "p-8", status: "idle", focused: false },
      ],
      8,
      THEME,
    );
    assert.equal(eight.pips.length, 6);
    assert.deepEqual(
      eight.pips.map((p) => p.color),
      [THEME.working, THEME.blocked, THEME.done, THEME.dim, THEME.working, THEME.dim],
    );
    assert.equal(eight.overflowCount, 2);
    assert.equal(eight.totalCount, 8);
  });

  it("projects splitPanes onto multi-pane Session pills, focuses when unfocused, and cycles deterministically across Split Panes when already focused", async () => {
    const bridge = makeBridge();
    const sidebar = createArborController(bridge.sidebarHost);
    const dock = createDockController(bridge.dockHost);
    await sidebar.loadPersistence();

    bridge.sidebarHost.setShared("herdr-works.arbor.pins", [{ kind: "session", key: "t-split" }]);

    // 1. Unfocused 3-pane Session: clicking focuses the Session without cycling past lead pane
    const snapUnfocused = makeSplitSnap({
      focusedPaneId: "p-other",
      paneStatuses: ["working", "blocked", "idle"],
    });
    sidebar.sync(snapUnfocused);
    const vmUnfocused = dock.sync(snapUnfocused);
    const splitUnfocused = vmUnfocused.pinnedItems.find((p) => p.tabId === "t-split");
    assert.equal(splitUnfocused.paneCount, 3);
    assert.equal(splitUnfocused.focused, false);
    assert.deepEqual(
      splitUnfocused.splitPanes.map((p) => ({
        paneId: p.paneId,
        terminal: p.terminal,
        status: p.status,
        focused: p.focused,
      })),
      [
        { paneId: "p-1", terminal: "term-1", status: "working", focused: false },
        { paneId: "p-2", terminal: "term-2", status: "blocked", focused: false },
        { paneId: "p-3", terminal: "term-3", status: "idle", focused: false },
      ],
    );

    dock.activatePill(splitUnfocused);
    assert.deepEqual(bridge.runs.dock.at(-1), { cmd: "pane.focus", args: { pane: "p-1" } });

    // 2. Focused on p-1: clicking the already-focused multi-pane pill cycles to p-2
    const snapFocused1 = makeSplitSnap({
      focusedPaneId: "p-1",
      paneStatuses: ["working", "blocked", "idle"],
    });
    sidebar.sync(snapFocused1);
    const vm1 = dock.sync(snapFocused1);
    const pill1 = vm1.pinnedItems.find((p) => p.tabId === "t-split");
    assert.equal(pill1.focused, true);
    assert.equal(resolveNextSplitPane(pill1)?.paneId, "p-2");
    dock.activatePill(pill1);
    assert.deepEqual(bridge.runs.dock.at(-1), { cmd: "pane.focus", args: { pane: "p-2" } });

    // 3. Focused on p-2: next click cycles to p-3
    const snapFocused2 = makeSplitSnap({
      focusedPaneId: "p-2",
      paneStatuses: ["working", "blocked", "idle"],
    });
    sidebar.sync(snapFocused2);
    const vm2 = dock.sync(snapFocused2);
    dock.activatePill(vm2.pinnedItems.find((p) => p.tabId === "t-split"));
    assert.deepEqual(bridge.runs.dock.at(-1), { cmd: "pane.focus", args: { pane: "p-3" } });

    // 4. Focused on p-3 (last pane): wraps cleanly back to p-1
    const snapFocused3 = makeSplitSnap({
      focusedPaneId: "p-3",
      paneStatuses: ["working", "blocked", "idle"],
    });
    sidebar.sync(snapFocused3);
    const vm3 = dock.sync(snapFocused3);
    dock.activatePill(vm3.pinnedItems.find((p) => p.tabId === "t-split"));
    assert.deepEqual(bridge.runs.dock.at(-1), { cmd: "pane.focus", args: { pane: "p-1" } });
  });

  it("builds a split-aware hover card model with per-pane metadata and dispatches 1-click pane focus and focus-preserving [↗ Detach]", async () => {
    // Stateful fake Herdr runtime to verify full park -> keep -> focus preservation on detach
    let stateSpaces = [
      {
        id: "sp-api",
        index: 1,
        name: "api",
        named: false,
        folder: "/Users/alice/Projects/api",
        machine: null,
        branch: "arbor-v2",
        active: true,
        status: "working",
        tabs: [
          {
            id: "t-split",
            index: 1,
            name: "Refactor Focus Dock",
            named: true,
            active: true,
            status: "working",
            panes: 2,
            zoomed: false,
            settled: false,
            settled_at: null,
            changed_at: 20_000,
            working_since: 19_000,
          },
        ],
      },
    ];
    let statePanes = [
      {
        pane: "p-1",
        terminal: "term-1",
        tab: "t-split",
        title: "Claude · dock-controller",
        name: null,
        cwd: "/Users/alice/Projects/api",
        branch: "arbor-v2",
        status: "working",
        app: "claude-code",
        program: { key: "claude", name: "Claude Code", icon: "icons/claude.svg", tint: true, agent: true, shell: false },
        focused: true,
        zoomed: false,
        movable: true,
      },
      {
        pane: "p-2",
        terminal: "term-2",
        tab: "t-split",
        title: "zsh · node --test watch",
        name: null,
        cwd: "/Users/alice/Projects/api",
        branch: "arbor-v2",
        status: "idle",
        app: "zsh",
        program: { key: "zsh", name: "zsh", icon: null, tint: false, agent: false, shell: true },
        focused: false,
        zoomed: false,
        movable: true,
      },
    ];
    let nextTabSeq = 1;
    const parked = new Map();
    const calls = [];
    const shared = new Map([["herdr-works.arbor.pins", [{ kind: "session", key: "t-split" }]]]);
    const storage = new Map();

    const setFocusedPane = (paneId) => {
      const target = statePanes.find((p) => p.pane === paneId);
      if (!target) return;
      for (const p of statePanes) p.focused = p.pane === paneId;
      for (const sp of stateSpaces) {
        const hasTab = sp.tabs.some((t) => t.id === target.tab);
        sp.active = hasTab;
        for (const t of sp.tabs) t.active = t.id === target.tab;
      }
    };

    const dockHost = {
      spaces: () => stateSpaces,
      panes: () => statePanes,
      focused: () => {
        const fp = statePanes.find((p) => p.focused) ?? null;
        const fsp = stateSpaces.find((s) => s.active) ?? null;
        return fp ? { space: fsp?.id ?? null, tab: fp.tab, pane: fp.pane, terminal: fp.terminal } : null;
      },
      shared: (k) => shared.get(k),
      setShared: (k, v) => shared.set(k, v),
      readStorage: (k) => storage.get(k),
      writeStorage: (k, v) => storage.set(k, v),
      run(cmd, args) {
        calls.push({ cmd, args });
        if (cmd === "pane.focus" && args?.pane) {
          setFocusedPane(args.pane);
        } else if (cmd === "tab.select" && args?.id) {
          for (const sp of stateSpaces) {
            for (const t of sp.tabs) t.active = t.id === args.id;
          }
        } else if (cmd === "terminal.park" && args?.terminal) {
          const idx = statePanes.findIndex((p) => p.terminal === args.terminal);
          if (idx >= 0) {
            const [removed] = statePanes.splice(idx, 1);
            parked.set(args.terminal, removed);
            if (removed.focused && statePanes.length > 0) {
              setFocusedPane(statePanes[0].pane);
            }
          }
        } else if (cmd === "terminal.keep" && args?.terminal && args.place === "tab") {
          const restored = parked.get(args.terminal);
          if (restored) {
            parked.delete(args.terminal);
            const newTabId = `t-detached-${nextTabSeq++}`;
            const newPaneId = `p-detached-${nextTabSeq}`;
            stateSpaces[0].tabs.push({
              id: newTabId,
              index: stateSpaces[0].tabs.length + 1,
              name: "",
              named: false,
              active: true,
              status: restored.status,
              panes: 1,
            });
            statePanes.push({
              ...restored,
              pane: newPaneId,
              tab: newTabId,
              focused: true,
            });
            setFocusedPane(newPaneId);
          }
        }
      },
    };

    const dock = createDockController(dockHost);
    // The dock view's Drag Runtime is the Drop Executor that runs every detach.
    const runtime = createDragRuntime({ region: "dock", herdr: dockHost, root: {} });
    const vm = dock.project({
      home: "/Users/alice",
      layout: makeLayout(),
      window: { platform: "macos", titlebar: "none" },
      spaces: stateSpaces,
      panes: statePanes,
      agents: [],
    });

    const splitPill = vm.pinnedItems[0];
    const card = buildPillHoverCardModel(splitPill);
    assert.equal(card.isSplit, true);
    assert.equal(card.paneCount, 2);
    assert.deepEqual(
      card.splitPanes.map((p) => ({
        paneId: p.paneId,
        terminal: p.terminal,
        title: p.title,
        status: p.status,
        focused: p.focused,
        canDetach: p.canDetach,
      })),
      [
        {
          paneId: "p-1",
          terminal: "term-1",
          title: "Claude · dock-controller",
          status: "working",
          focused: true,
          canDetach: true,
        },
        {
          paneId: "p-2",
          terminal: "term-2",
          title: "zsh · node --test watch",
          status: "idle",
          focused: false,
          canDetach: true,
        },
      ],
    );

    // 1. Clicking a pane row in the hover card focuses that exact Split Pane
    dock.focusSplitPane(card.splitPanes[1]);
    assert.deepEqual(calls.at(-1), { cmd: "pane.focus", args: { pane: "p-2" } });
    // Restore focus to p-1 before testing unfocused detach
    setFocusedPane("p-1");
    calls.length = 0;

    // 2. Detaching an UNFOCUSED Split Pane (p-2 while p-1 is focused) breaks it into its own Session
    //    and preserves focus on p-1!
    const resUnfocused = await dock.detachSplitPane(splitPill, card.splitPanes[1], {
      runtime,
      sleep: async () => {},
    });
    assert.equal(resUnfocused.outcome, "detach-recent");
    assert.equal(resUnfocused.wasDraggedPaneFocused, false);
    assert.ok(calls.some((c) => c.cmd === "terminal.park" && c.args.terminal === "term-2"));
    assert.ok(calls.some((c) => c.cmd === "terminal.keep" && c.args.terminal === "term-2" && c.args.place === "tab"));
    assert.equal(dockHost.focused().pane, "p-1", "detaching unfocused Split Pane must preserve original focus");

    // 3. Single-pane Session refuses detach cleanly
    const singlePill = { ...splitPill, paneCount: 1, splitPanes: [card.splitPanes[0]] };
    const cancelled = await dock.detachSplitPane(singlePill, card.splitPanes[0], {
      runtime,
      sleep: async () => {},
    });
    assert.equal(cancelled.outcome, "cancelled");

    // Without the Drag Runtime there is nothing to run the drop.
    const orphan = await dock.detachSplitPane(splitPill, card.splitPanes[1], { sleep: async () => {} });
    assert.deepEqual(orphan, { outcome: "cancelled", reason: "no-drag-runtime" });

    // 4. Re-add a second pane and detach the FOCUSED Split Pane (p-1): focus follows the new standalone Session!
    statePanes.push({
      pane: "p-3",
      terminal: "term-3",
      tab: "t-split",
      title: "psql",
      name: null,
      cwd: "/Users/alice/Projects/api",
      branch: "arbor-v2",
      status: "idle",
      app: "zsh",
      program: null,
      focused: false,
      zoomed: false,
      movable: true,
    });
    setFocusedPane("p-1");
    const vmTwo = dock.project({
      home: "/Users/alice",
      layout: makeLayout(),
      window: { platform: "macos", titlebar: "none" },
      spaces: stateSpaces,
      panes: statePanes,
      agents: [],
    });
    const focusedPane = vmTwo.pinnedItems[0].hoverCard.splitPanes.find((p) => p.paneId === "p-1");
    const resFocused = await dock.detachSplitPane(vmTwo.pinnedItems[0], focusedPane, {
      runtime,
      sleep: async () => {},
    });
    assert.equal(resFocused.outcome, "detach-recent");
    assert.equal(resFocused.wasDraggedPaneFocused, true);
    assert.equal(dockHost.focused().pane, resFocused.newPaneId, "detaching focused Split Pane must focus the new Session");
  });

  it("wires pure Variant A Bottom-Rail borderless flush tabs with zero leading dot (untinted chrome + inset/full-width bottom rail), reserved 22px trailing slot, bare multi-pane pips, split-aware hover card focus/[↗ Detach] controls, and hover-bridge grace in arbor-dock views within the 800-line cap", () => {
    const mainSrc = readFileSync(new URL("../mods/arbor-dock/main.js", import.meta.url), "utf8");
    const pillViewSrc = readFileSync(new URL("../mods/arbor-dock/pill-view.js", import.meta.url), "utf8");

    assert.ok(mainSrc.split("\n").length <= 800, "arbor-dock/main.js must stay <= 800 lines");
    assert.ok(pillViewSrc.split("\n").length <= 800, "arbor-dock/pill-view.js must stay <= 800 lines");

    // Pure Variant A borderless flush tab: ZERO leading 6x6 dot on Focus Dock tabs, unboxed leading icon, inset/full-width bottom rail, bare multi-pane pips
    assert.doesNotMatch(pillViewSrc, /pillIconTile/);
    assert.doesNotMatch(pillViewSrc, /shadow_/);
    assert.doesNotMatch(pillViewSrc, /\.child\(pillAccentSwatch\(t,\s*effectivePill\.accentKey,\s*dormant\)\)/);
    assert.match(pillViewSrc, /\.child\(renderPillLeadingIcon\(effectivePill,\s*visuals\)\)/);
    assert.match(pillViewSrc, /\.id\(`arbor-pill-bar-\$\{pill\.id\}`\)\s*\.absolute\(\)\s*\.left\(visuals\.barInsetPx\)\s*\.right\(visuals\.barInsetPx\)\s*\.bottom\(0\)\s*\.h\(visuals\.barHeightPx\)\s*\.when\(visuals\.barTopRadiusPx > 0,\s*\(bar\)\s*=>\s*bar\.rounded_t\(visuals\.barTopRadiusPx\)\)\s*\.bg\(visuals\.barColor\)/);
    assert.match(pillViewSrc, /renderSplitPanePips\(t,\s*pill\)/);
    assert.match(pillViewSrc, /renderTabTrailingSlot\(/);
    assert.match(pillViewSrc, /mods\/workspace-chrome\/pin-off\.svg/);
    assert.doesNotMatch(pillViewSrc, /split-right|split-down/, "bare multi-pane pips must not prepend a split icon");

    // Split-aware hover card lists Split Panes with 1-click focus, [↗ Detach], and instant mouse-down dismiss
    assert.match(pillViewSrc, /card\.isSplit/);
    assert.match(pillViewSrc, /arbor-hover-pane-\$\{pill\.id\}-/);
    assert.match(pillViewSrc, /arbor-hover-detach-\$\{pill\.id\}-/);
    assert.match(pillViewSrc, /onFocusSplitPane\?\.\(/);
    assert.match(pillViewSrc, /onDetachSplitPane\?\.\(/);
    assert.match(pillViewSrc, /onHoverCardHover\?\.\(/);
    assert.match(mainSrc, /handleHoverCardHover\(/);
    assert.match(mainSrc, /focusSplitPane\(/);
    assert.match(mainSrc, /detachSplitPane\(/);
  });

  it("softens Dormant Workspace Variant A borderless tabs (clean untinted surface, softer inset bottom rail, dimmed text, softened folder icons) in both dark and light themes", () => {
    const darkTheme = {
      background: "#12141a",
      chrome: "#16181e",
      surface: "#1c2029",
      popover: "#1c2029",
      raised: "#1d2026",
      hover: "#ffffff12",
      border: "#2f3545",
      foreground: "#edf1f7",
      muted: "#a8b2c4",
      dim: "#7c8699",
    };
    const lightTheme = {
      background: "#ffffff",
      chrome: "#f1f3f7",
      surface: "#e4e8f0",
      popover: "#ffffff",
      raised: "#ffffff",
      hover: "#0000000d",
      border: "#d0d6e2",
      foreground: "#171a21",
      muted: "#545d6e",
      dim: "#576074",
    };

    for (const theme of [darkTheme, lightTheme]) {
      const activePill = { kind: "workspace", zone: "pinned", accentKey: "emerald", dormant: false, focused: false };
      const dormantPill = { kind: "workspace", zone: "pinned", accentKey: "emerald", dormant: true, focused: false };

      const activeVisuals = resolveDockPillVisuals(activePill, theme);
      const dormantVisuals = resolveDockPillVisuals(dormantPill, theme);

      assert.equal(activeVisuals.dormant, false);
      assert.equal(dormantVisuals.dormant, true);
      assert.equal(activeVisuals.borderWidthPx, 0);
      assert.equal(dormantVisuals.borderWidthPx, 0);
      assert.equal(activeVisuals.bg, null, "active inactive tab must stay untinted over chrome");
      assert.equal(dormantVisuals.bg, null, "dormant tab must stay untinted over chrome");
      assert.ok(activeVisuals.barColor && dormantVisuals.barColor);
      assert.equal(activeVisuals.barInsetPx, 4);
      assert.equal(dormantVisuals.barInsetPx, 4);
      assert.notEqual(dormantVisuals.barColor, activeVisuals.barColor, "dormant rail must be softer than active inactive rail");
      assert.notEqual(
        dormantVisuals.folderIconColor,
        activeVisuals.folderIconColor,
        "dormant folder icon color must be softened toward dim",
      );
    }
  });

  it("resolves Focus Dock split-pane titles cleanly without leaking raw terminal addresses", async () => {
    const snap = makeSplitSnap({ focusedPaneId: "p-2", paneStatuses: ["working", "idle"] });
    // Simulate a shell pane whose live title echoes its own terminal address (`term-2`)
    snap.panes[1].title = "term-2";
    snap.panes[1].name = null;
    // Simulate an explicitly renamed pane (`pane.rename`) winning over live title
    snap.panes[0].name = "Token validator";

    const bridge = makeBridge();
    const sidebar = createArborController(bridge.sidebarHost);
    const ctrl = createDockController(bridge.dockHost);
    await sidebar.loadPersistence();
    sidebar.sync(snap);
    const vm = ctrl.project(snap);
    const pill = [...(vm.pinnedItems ?? []), ...(vm.recentItems ?? [])].find((p) => p.tabId === "t-split");
    assert.ok(pill, "split session pill must exist");
    assert.equal(pill.splitPanes[0].title, "Token validator");
    assert.equal(pill.splitPanes[1].title, "zsh");
    assert.equal(pill.hoverCard.splitPanes[1].title, "zsh");
  });

  it("projects workspaceName on generic shell Session and Branch Group pills for prefix disambiguation and selects pin-off vs close icons by zone", async () => {
    const bridge = makeBridge();
    const dock = createDockController(bridge.dockHost);
    bridge.dockHost.setShared("herdr-works.arbor.pins", [
      { kind: "branch-group", key: "local:/Users/alice/Projects/api", workspaceKey: "local:/Users/alice/Projects/api", branch: "main", folder: "/Users/alice/Projects/api" },
      { kind: "session", key: "t-api" },
    ]);
    const snap = makeSnap({ focusedTab: "t-web" });
    snap.panes[0].title = "zsh";
    snap.panes[0].program = { key: "zsh", name: "zsh", icon: null, tint: false, agent: false, shell: true };
    snap.spaces[0].tabs[0].name = "zsh";

    const vm = dock.project(snap);
    const branchPill = vm.pinnedItems.find((p) => p.kind === "branch-group");
    const pinnedShellPill = vm.pinnedItems.find((p) => p.tabId === "t-api");
    const unpinnedTaskPill = vm.recentItems.find((p) => p.tabId === "t-web");

    assert.deepEqual(resolvePillDisplayTitle(branchPill), { prefix: "api", title: "main", ambiguous: true });
    assert.deepEqual(resolvePillDisplayTitle(pinnedShellPill), { prefix: "api", title: "zsh", ambiguous: true });
    assert.deepEqual(resolvePillDisplayTitle(unpinnedTaskPill), { prefix: null, title: "Web build", ambiguous: false });

    assert.equal(resolveTabTrailingActionIcon(branchPill).icon, "mods/workspace-chrome/pin-off.svg");
    assert.equal(resolveTabTrailingActionIcon(pinnedShellPill).icon, "mods/workspace-chrome/pin-off.svg");
    assert.equal(resolveTabTrailingActionIcon(unpinnedTaskPill).icon, "mods/pane/close.svg");
  });
});
