// Cross-surface To-Do & Session context menu tests across Inbox, Focus Dock,
// and Narrow Rail via createArborController + createDockController seams.
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { createArborController } from "../mods/arbor-sidebar/core/controller.js";
import { DOCK_COMMAND_KEY, dockSessionMenuHeight } from "../mods/arbor-sidebar/core/dock-menu.js";
import { DRAG_SHARED_KEY } from "../mods/arbor-sidebar/core/pane-drag.js";
import {
  sessionCopyText,
  sessionMenuHeight,
  sessionMenuRows,
  sessionMenuShowsRenameHint,
  sessionMenuTarget,
} from "../mods/arbor-sidebar/core/session-menu.js";
import { resolveTodoStateStamp } from "../mods/arbor-sidebar/core/session-todo.js";
import { createDockController } from "../mods/arbor-dock/core/dock-controller.js";

const HOME = "/Users/alice";
const API = `${HOME}/Projects/api`;

const DARK_THEME = {
  foreground: "#e6e6e6",
  muted: "#9aa0a8",
  dim: "#6b6f76",
  accent: "#5b8def",
  popover: "#1f2023",
  chrome: "#1b1c1f",
  background: "#151618",
  raised: "#26272b",
  hover: "#2c2d31",
  selected: "#283040",
  border: "#33353a",
  blocked: "#e5534b",
  working: "#d4a72c",
  done: "#3fb950",
};

// Strict GPUI element stub: throws on .child(null) / .child(undefined) just like real GPUI.
function makeStrictEl(tag = "div") {
  const node = { tag, id: null, children: [], handlers: {} };
  const el = new Proxy(
    {},
    {
      get(_target, prop) {
        if (prop === "__node") return node;
        if (prop === "id") {
          return (val) => {
            node.id = val;
            return el;
          };
        }
        if (prop === "child") {
          return (val) => {
            if (val === null || val === undefined) {
              throw new TypeError("child(value) expects an element, a string, or an entity from cx.new(...)");
            }
            node.children.push(val?.__node ?? val);
            return el;
          };
        }
        if (prop === "children") {
          return (arr) => {
            for (const item of arr ?? []) {
              if (item === null || item === undefined) {
                throw new TypeError("children() received null/undefined element");
              }
              node.children.push(item?.__node ?? item);
            }
            return el;
          };
        }
        if (prop === "when") {
          return (cond, fn) => {
            if (cond) fn(el);
            return el;
          };
        }
        if (prop === "on_mouse_down") {
          return (btn, fn) => {
            node.handlers[`mouse_down:${btn}`] = fn;
            return el;
          };
        }
        if (prop === "on_click") {
          return (fn) => {
            node.handlers.click = fn;
            return el;
          };
        }
        return () => el;
      },
    },
  );
  return el;
}

function findNodeById(root, id) {
  const n = root?.__node ?? root;
  if (!n || typeof n !== "object") return null;
  if (n.id === id) return n;
  for (const ch of n.children ?? []) {
    const found = findNodeById(ch, id);
    if (found) return found;
  }
  return null;
}

let viewHook;
let renderSidebarTodo;
let renderSidebarInbox;
let createTodoHoverState;
let createInboxHoverState;
let attachPinDropTarget;

before(async () => {
  globalThis.__arborTodoSurfacesMakeEl = makeStrictEl;
  viewHook = registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === "gpui-kit") return { shortCircuit: true, url: "virtual:todo-surfaces-gpui-kit" };
      if (specifier === "gpui-base") return { shortCircuit: true, url: "virtual:todo-surfaces-gpui-base" };
      if (specifier === "herdr") return { shortCircuit: true, url: "virtual:todo-surfaces-herdr" };
      return nextResolve(specifier, context);
    },
    load(url, context, nextLoad) {
      const mk = "const mk = (tag) => () => globalThis.__arborTodoSurfacesMakeEl(tag);";
      if (url === "virtual:todo-surfaces-gpui-kit") {
        return {
          shortCircuit: true,
          format: "module",
          source: `${mk} export class View {} export const div = mk("div"); export const svg = mk("svg"); export const image = mk("image"); export const bind_keys = () => {};`,
        };
      }
      if (url === "virtual:todo-surfaces-gpui-base") {
        return {
          shortCircuit: true,
          format: "module",
          source: `${mk} export const h_flex = mk("h_flex"); export const v_flex = mk("v_flex");
            export const Popup = { new: mk("popup") }; export const Popover = { new: mk("popover") };
            export const HoverCard = { new: mk("hover-card") }; export const Scrollbar = { vertical: mk("scrollbar") };
            export const Switch = { new: mk("switch") }; export const TextView = { markdown: mk("text-view") };
            export const Input = { new: mk("input") }; export const InputState = { new: () => ({}) };
            export const ScrollHandle = { new: () => ({}) };`,
        };
      }
      if (url === "virtual:todo-surfaces-herdr") {
        return {
          shortCircuit: true,
          format: "module",
          source: "export const checking = () => false; export const window = () => ({ visible: true }); export const shared = () => null; export const setShared = () => {};",
        };
      }
      return nextLoad(url, context);
    },
  });
  ({ renderSidebarTodo, createTodoHoverState } = await import("../mods/arbor-sidebar/sidebar-todo.js"));
  ({ renderSidebarInbox, createInboxHoverState } = await import("../mods/arbor-sidebar/sidebar-inbox.js"));
  ({ attachPinDropTarget } = await import("../mods/arbor-sidebar/sidebar-pin-drag.js"));
});

after(() => {
  viewHook?.deregister();
  delete globalThis.__arborTodoSurfacesMakeEl;
});

const claude = {
  key: "claude",
  name: "Claude Code",
  icon: "icons/claude.svg",
  tint: true,
  tile: null,
  color: null,
  shell: false,
  agent: true,
};

function makeHost({ shared = new Map(), storage = new Map() } = {}) {
  const calls = { run: [], overlays: [] };
  const host = {
    appHome: () => `${HOME}/.herdr`,
    home: () => HOME,
    async mkdir() {},
    async readTextFile() {
      return null;
    },
    async writeTextFile() {
      return null;
    },
    async exec() {
      return { code: 128, stdout: "", stderr: "" };
    },
    async hc() {
      return { code: 0, stdout: "", stderr: "" };
    },
    run(cmd, args) {
      calls.run.push({ cmd, args });
    },
    openOverlay(spec) {
      calls.overlays.push(spec);
      return `ov-${calls.overlays.length}`;
    },
    setAgentOrder() {},
    shared: (key) => shared.get(key),
    setShared: (key, value) => shared.set(key, value),
    readStorage: (key) => storage.get(key),
    writeStorage: (key, value) => storage.set(key, value),
  };
  return { host, shared, storage, calls };
}

function makeSnapshot({
  now = 200_000,
  tabs = [
    {
      id: "tab-blocked",
      title: "Approve deploy",
      status: "blocked",
      changed_at: 198_000,
      working_since: 180_000,
      seq: 4,
      blockedMsg: "Allow bash: npm run deploy?",
    },
    {
      id: "tab-done",
      title: "Refactor billing",
      status: "done",
      changed_at: 195_000,
      working_since: 170_000,
      seq: 3,
    },
    {
      id: "tab-idle",
      title: "Explore repo",
      status: "idle",
      changed_at: 190_000,
      working_since: null,
      seq: 2,
      focused: true,
    },
  ],
  sidebarPx = 272,
} = {}) {
  const spaceTabs = [];
  const panes = [];
  const agents = [];
  const terminals = [];
  for (let i = 0; i < tabs.length; i += 1) {
    const spec = tabs[i];
    const paneId = `p-${spec.id}`;
    const termAddr = `t-${spec.id}`;
    spaceTabs.push({
      id: spec.id,
      index: i + 1,
      name: "Claude Code",
      named: false,
      status: spec.status,
      panes: 1,
      changed_at: spec.changed_at,
      settled_at: spec.settled_at,
      working_since: spec.working_since ?? null,
      active: Boolean(spec.focused),
    });
    panes.push({
      pane: paneId,
      terminal: termAddr,
      tab: spec.id,
      title: spec.title,
      cwd: API,
      status: spec.status,
      program: claude,
      focused: Boolean(spec.focused),
    });
    agents.push({
      address: termAddr,
      pane: paneId,
      space: "sp-api",
      tab: spec.id,
      status: spec.status,
      program: claude,
      title: spec.title,
      seq: spec.seq ?? 2,
      focused: Boolean(spec.focused),
    });
    terminals.push({
      address: termAddr,
      state: "live",
      status: spec.status,
      status_ms: spec.changed_at ?? now,
      ...(spec.status === "blocked"
        ? { report: { state: "blocked", kind: "permission", msg: spec.blockedMsg ?? "Allow action?" } }
        : {}),
    });
  }
  return {
    home: HOME,
    now,
    spaces: [
      {
        id: "sp-api",
        index: 1,
        name: "api",
        named: false,
        folder: API,
        machine: null,
        branch: "main",
        active: true,
        status: null,
        tabs: spaceTabs,
      },
    ],
    panes,
    agents,
    terminals,
    machines: [{ name: null, layout: "ready" }],
    remoteMachines: [],
    layout: { id: "root", children: [{ id: "sidebar", size: { px: sidebarPx } }] },
    window: { platform: "macos", fullscreen: false, visible: true },
  };
}

describe("Inbox & To-Do Session menu target normalization & view surfaces", () => {
  it("normalizes sessionMenuTarget without null->0 numeric coercion, preserves blockedSnippet/isAgent, and gates Double-click rename hint by origin", () => {
    const nullish = sessionMenuTarget({
      kind: "session",
      tabId: "tab-1",
      doneStamp: null,
      leadSeq: undefined,
      workingSince: "",
      paneCount: null,
      isAgent: true,
    });
    assert.equal(nullish.doneStamp, null, "null doneStamp must not coerce to 0");
    assert.equal(nullish.leadSeq, null, "undefined leadSeq must not coerce to 0");
    assert.equal(nullish.workingSince, null, "empty workingSince must not coerce to 0");
    assert.equal(nullish.paneCount, null, "null paneCount must not coerce to 0");
    assert.equal(resolveTodoStateStamp(nullish), 1, "missing stamp falls back instead of treating null as 0");

    const inboxTarget = sessionMenuTarget(
      {
        kind: "inbox-blocked",
        key: "inbox:tab-blocked",
        sessionKey: "tab-blocked",
        tabId: "tab-blocked",
        snippet: "Allow bash: npm run deploy?",
        isAgent: true,
        doneStamp: 198_000,
      },
      { origin: "inbox" },
    );
    assert.equal(inboxTarget.key, "tab-blocked");
    assert.equal(inboxTarget.blockedSnippet, "Allow bash: npm run deploy?");
    assert.equal(inboxTarget.isAgent, true);
    assert.equal(inboxTarget.origin, "inbox");

    // Rename "Double-click" hint appears ONLY on Sidebar tree rows (default / "sidebar").
    assert.equal(sessionMenuShowsRenameHint({}), true);
    assert.equal(sessionMenuShowsRenameHint({ origin: "sidebar" }), true);
    assert.equal(sessionMenuShowsRenameHint({ origin: "inbox" }), false);
    assert.equal(sessionMenuShowsRenameHint({ origin: "todo" }), false);
    assert.equal(sessionMenuShowsRenameHint({ origin: "rail" }), false);
    assert.equal(sessionMenuShowsRenameHint({ origin: "dock" }), false);
  });

  it("renders Inbox and To-Do rows cleanly (including idle/shell To-Do rows without null .child()), passes explicit menu origin, and suppresses hover ✓ during Focus Dock drags", () => {
    const { host, shared, calls } = makeHost();
    const ctrl = createArborController(host);
    const zsh = { key: "zsh", name: "zsh", icon: null, tint: false, tile: null, color: null, shell: true, agent: false };
    const snap = makeSnapshot({
      tabs: [
        { id: "tab-blocked", title: "Approve deploy", status: "blocked", changed_at: 198_000, working_since: 180_000, seq: 4, blockedMsg: "Allow deploy?" },
        { id: "tab-done", title: "Refactor billing", status: "done", changed_at: 195_000, working_since: 170_000, seq: 3 },
        { id: "tab-idle", title: "Idle agent", status: "idle", changed_at: 190_000, working_since: null, seq: 2 },
      ],
    });
    // Add a plain shell Session (no agent, status idle) to exercise both idle agent and shell rows.
    snap.spaces[0].tabs.push({ id: "tab-shell", index: 4, name: "zsh", named: false, status: "idle", panes: 1, changed_at: 185_000, active: false });
    snap.panes.push({ pane: "p-shell", terminal: "t-shell", tab: "tab-shell", title: "scratch notes", cwd: API, status: "idle", program: zsh, focused: false });
    snap.terminals.push({ address: "t-shell", state: "live", status: "idle", status_ms: 185_000 });

    const vm0 = ctrl.sync(snap);
    assert.equal(vm0.inbox.blockedItems[0].isAgent, true, "buildInboxBaseItem includes isAgent");
    assert.equal(vm0.inbox.doneItems[0].isAgent, true, "buildInboxBaseItem includes isAgent on done items");

    // Add both the idle agent and the plain shell Session to To-Do.
    ctrl.addToTodo({ tabId: "tab-idle" }, { snapshot: snap, now: 1_000 });
    ctrl.addToTodo({ tabId: "tab-shell" }, { snapshot: snap, now: 2_000 });
    const vm = ctrl.sync(snap);
    assert.deepEqual(vm.todo.items.map((i) => i.tabId), ["tab-shell", "tab-idle"]);

    // Regression for P0 GPUI crash: rendering idle/plain-terminal To-Do rows must NEVER pass null/undefined to .child().
    const todoHover = createTodoHoverState();
    const renderedIdle = renderSidebarTodo(DARK_THEME, vm, {
      controller: ctrl,
      herdr: host,
      hoverState: todoHover,
      locale: "en",
    });
    assert.ok(findNodeById(renderedIdle, "arbor-todo-tab-shell"), "plain shell To-Do row renders");
    assert.ok(findNodeById(renderedIdle, "arbor-todo-tab-idle"), "idle agent To-Do row renders");
    assert.equal(findNodeById(renderedIdle, "arbor-todo-remove-tab-shell"), null, "no hover ✓ at rest");

    // Hovering a To-Do row shows ✓ at rest, but an active Focus Dock drag via DRAG_SHARED_KEY suppresses hover ✓.
    todoHover.hoveredKey = "todo:tab-shell";
    const renderedHovered = renderSidebarTodo(DARK_THEME, vm, {
      controller: ctrl,
      herdr: host,
      hoverState: todoHover,
      locale: "en",
    });
    assert.ok(findNodeById(renderedHovered, "arbor-todo-remove-tab-shell"), "hover ✓ renders when no drag is active");

    shared.set(DRAG_SHARED_KEY, { active: true, origin: "dock", source: { kind: "session", tabId: "tab-done" } });
    const renderedDockDrag = renderSidebarTodo(DARK_THEME, vm, {
      controller: ctrl,
      herdr: host,
      hoverState: todoHover,
      locale: "en",
    });
    assert.equal(
      findNodeById(renderedDockDrag, "arbor-todo-remove-tab-shell"),
      null,
      "Focus Dock cross-region drag suppresses To-Do hover ✓",
    );
    shared.delete(DRAG_SHARED_KEY);

    // Right-click on To-Do row passes origin: "todo" and clears hover state.
    const fakeCx = { stopped: false, notified: 0, stop_propagation() { this.stopped = true; }, notify() { this.notified += 1; } };
    const todoRow = findNodeById(renderedHovered, "arbor-todo-tab-shell");
    todoRow.handlers["mouse_down:right"]({ position: { x: 10, y: 20 } }, fakeCx);
    assert.equal(todoHover.hoveredKey, null);
    assert.equal(calls.overlays.at(-1).props.sessionTarget.origin, "todo");

    // Right-click on both Inbox blocked card and Inbox done row passes origin: "inbox" and normalized key.
    const inboxHover = createInboxHoverState();
    inboxHover.hoveredKey = vm.inbox.blockedItems[0].key;
    const renderedInbox = renderSidebarInbox(DARK_THEME, vm, {
      controller: ctrl,
      herdr: host,
      hoverState: inboxHover,
      locale: "en",
    });
    findNodeById(renderedInbox, "arbor-inbox-tab-blocked").handlers["mouse_down:right"]({ position: { x: 12, y: 34 } }, fakeCx);
    const blockedTarget = calls.overlays.at(-1).props.sessionTarget;
    assert.equal(inboxHover.hoveredKey, null);
    assert.equal(blockedTarget.origin, "inbox");
    assert.equal(blockedTarget.key, "tab-blocked");
    assert.equal(blockedTarget.isAgent, true);
    assert.equal(blockedTarget.blockedSnippet, "Permission: Allow deploy?");

    findNodeById(renderedInbox, "arbor-inbox-done-tab-done").handlers["mouse_down:right"]({ position: { x: 14, y: 56 } }, fakeCx);
    const doneTarget = calls.overlays.at(-1).props.sessionTarget;
    assert.equal(doneTarget.origin, "inbox");
    assert.equal(doneTarget.key, "tab-done");
    assert.equal(doneTarget.isAgent, true);
  });

  it("suppresses workspace Pin Slot and pin-drop indicator while todoPreview.addTarget is armed", () => {
    const zone = {
      parentKey: "ws:api",
      pinned: false,
      firstUnpinned: true,
      last: false,
      pinnedSiblingIds: [],
    };
    const dragState = {
      active: true,
      meta: {
        rowKey: "session:tab-2",
        pin: { parentKey: "ws:api", entry: { kind: "session", key: "tab-2" } },
      },
    };
    const baseView = {
      dragRuntime: { getState: () => dragState },
      pinDropTarget: { rowKey: "session:tab-1", zone, place: "before", bounds: { x: 0, y: 0, width: 200, height: 24 } },
      todoPreview: { addTarget: { visible: true, armed: false } },
    };

    const unarmedTree = attachPinDropTarget(makeStrictEl("row").id("row-1"), DARK_THEME, baseView, "session:tab-1", zone);
    assert.ok(findNodeById(unarmedTree, "arbor-pin-slot-ws:api"), "Pin Slot renders when To-Do add target is not armed");

    const armedView = { ...baseView, todoPreview: { addTarget: { visible: true, armed: true } } };
    const armedTree = attachPinDropTarget(makeStrictEl("row").id("row-1"), DARK_THEME, armedView, "session:tab-1", zone);
    assert.equal(
      findNodeById(armedTree, "arbor-pin-slot-ws:api"),
      null,
      "Pin Slot is hidden when To-Do add target is armed during upward drag",
    );
  });

  it("supports Add/Remove To-Do, Mark as read, Peek, and Copy on both blocked and done Inbox items", () => {
    const shared = new Map();
    const mainEnv = makeHost({ shared });
    const overlayEnv = makeHost({ shared });
    const main = createArborController(mainEnv.host);
    const overlay = createArborController(overlayEnv.host);
    const snap = makeSnapshot();

    const vm = main.sync(snap);
    assert.equal(vm.inbox.blockedItems.length, 1);
    assert.equal(vm.inbox.doneItems.length, 1);

    const blockedRaw = vm.inbox.blockedItems[0];
    const doneRaw = vm.inbox.doneItems[0];
    assert.equal(blockedRaw.key, "inbox:tab-blocked");
    assert.equal(doneRaw.key, "inbox-done:tab-done");

    const blockedTarget = { ...blockedRaw, key: blockedRaw.sessionKey, blockedSnippet: blockedRaw.snippet };
    const doneTarget = { ...doneRaw, key: doneRaw.sessionKey, blockedSnippet: doneRaw.snippet };

    // Standard Session menu rows include mark-read and todo.
    const rows = sessionMenuRows(blockedTarget);
    assert.ok(rows.includes("mark-read"));
    assert.ok(rows.includes("todo"));
    assert.equal(sessionMenuHeight(blockedTarget), sessionMenuHeight({ kind: "session" }));

    // Overlay toggles To-Do for both blocked and done Inbox items without disturbing Inbox.
    assert.equal(overlay.isInTodo(blockedTarget), false);
    assert.equal(overlay.toggleTodo(blockedTarget, snap), true);
    assert.equal(overlay.toggleTodo(doneTarget, snap), true);

    const afterAdd = main.sync(snap);
    assert.deepEqual(
      afterAdd.todo.items.map((item) => item.tabId).sort(),
      ["tab-blocked", "tab-done"],
    );
    assert.equal(afterAdd.inbox.blockedCount, 1);
    assert.equal(afterAdd.inbox.doneCount, 1);

    // Copy and Peek work on normalized Inbox targets (including blocked snippet).
    assert.equal(sessionCopyText("copy-path", blockedTarget), API);
    assert.equal(sessionCopyText("copy-title", blockedTarget), "Approve deploy");
    assert.equal(overlay.peekSession(blockedTarget, snap), true);
    assert.equal(overlayEnv.calls.overlays.length, 1);
    assert.equal(
      overlayEnv.calls.overlays[0].layout.children[1].content.props.blockedMessage,
      "Permission: Allow bash: npm run deploy?",
    );

    // Mark as read on blocked and done targets removes them from Inbox while keeping To-Do intact.
    assert.equal(overlay.isSessionUnread(blockedTarget), true);
    assert.equal(overlay.markSessionRead(blockedTarget), true);
    assert.equal(overlay.isSessionUnread(doneTarget), true);
    assert.equal(overlay.markSessionRead(doneTarget), true);

    const afterRead = main.sync(snap);
    assert.equal(afterRead.inbox.blockedCount, 0);
    assert.equal(afterRead.inbox.doneCount, 0);
    assert.equal(afterRead.todo.count, 2, "Mark as read never clears To-Do");

    // Removing from To-Do via overlay clears them cleanly.
    assert.equal(overlay.toggleTodo(blockedTarget, snap), false);
    assert.equal(overlay.toggleTodo(doneTarget, snap), false);
    assert.equal(main.sync(snap).todo.count, 0);
  });
});

describe("Focus Dock Session menu direct To-Do integration", () => {
  it("toggles To-Do directly from openPillMenu targets without a dock command, preserves dock state, and records live auto-clear metadata", () => {
    const shared = new Map();
    const mainEnv = makeHost({ shared });
    const dockEnv = makeHost({ shared });
    const overlayEnv = makeHost({ shared });
    const main = createArborController(mainEnv.host);
    const dock = createDockController(dockEnv.host);
    const overlay = createArborController(overlayEnv.host);

    const snap = makeSnapshot();
    const vm0 = main.sync(snap);

    const dockSnap = (s, ctx) => ({
      home: HOME,
      window: s.window,
      spaces: s.spaces,
      panes: s.panes,
      arborSettings: { dockRightZone: "tabs" },
      dockContext: ctx,
    });

    // Pin tab-idle so we exercise both Pinned and Dock Tab right-click menus.
    dock.pins.apply({
      type: "toggle",
      item: { kind: "session", tabId: "tab-idle", key: "tab-idle", spaceId: "sp-api", title: "Explore repo" },
    });
    // Visit tab-done so it appears in the right-zone Dock Tabs.
    const visitDone = makeSnapshot({
      tabs: [
        { id: "tab-blocked", title: "Approve deploy", status: "blocked", changed_at: 198_000, working_since: 180_000, seq: 4 },
        { id: "tab-done", title: "Refactor billing", status: "done", changed_at: 195_000, working_since: 170_000, seq: 3, focused: true },
        { id: "tab-idle", title: "Explore repo", status: "idle", changed_at: 190_000, working_since: null, seq: 2 },
      ],
    });
    const vmVisit = main.sync(visitDone);
    const dockVmBefore = dock.project(dockSnap(visitDone, vmVisit.dockContext));

    const pinnedPill = dockVmBefore.pinnedItems.find((p) => p.tabId === "tab-idle");
    const recentPill = dockVmBefore.recentItems.find((p) => p.tabId === "tab-done");
    assert.ok(pinnedPill, "pinned pill exists");
    assert.ok(recentPill, "dock tab pill exists");

    dock.openPillMenu(recentPill, { at: { x: 20, y: 10 }, recentTabIds: dockVmBefore.recentItems.map((p) => p.tabId) });
    dock.openPillMenu(pinnedPill, { at: { x: 10, y: 10 }, recentTabIds: dockVmBefore.recentItems.map((p) => p.tabId) });

    const recentSpec = dockEnv.calls.overlays[0];
    const pinnedSpec = dockEnv.calls.overlays[1];
    // Claude pills reserve Restart with account (the sidebar shrinks it away without Accounts).
    const withAccounts = { accounts: true };
    assert.equal(recentSpec.height, dockSessionMenuHeight({ zone: "recent" }, withAccounts));
    assert.equal(recentSpec.height, sessionMenuHeight(recentSpec.props.sessionTarget, withAccounts));
    assert.equal(pinnedSpec.height, dockSessionMenuHeight({ zone: "pinned" }, withAccounts));
    assert.equal(pinnedSpec.height, sessionMenuHeight(pinnedSpec.props.sessionTarget, withAccounts));

    // Toggle To-Do directly on the overlay sidebar controller with live snapshot.
    const recentTarget = recentSpec.props.sessionTarget;
    const pinnedTarget = pinnedSpec.props.sessionTarget;
    assert.equal(overlay.toggleTodo(recentTarget, { snapshot: visitDone, now: 201_000 }), true);
    assert.equal(overlay.toggleTodo(pinnedTarget, { snapshot: visitDone, now: 202_000 }), true);

    // No dock command was emitted.
    assert.equal(shared.has(DOCK_COMMAND_KEY), false);

    // Main sidebar reflects both To-Do items newest-first while Focus Dock projection is unchanged.
    const vmAfter = main.sync(visitDone);
    assert.deepEqual(
      vmAfter.todo.items.map((item) => item.tabId),
      ["tab-idle", "tab-done"],
    );
    const dockVmAfter = dock.project(dockSnap(visitDone, vmAfter.dockContext));
    assert.deepEqual(
      dockVmAfter.pinnedItems.map((p) => [p.tabId, p.status]),
      dockVmBefore.pinnedItems.map((p) => [p.tabId, p.status]),
    );
    assert.deepEqual(
      dockVmAfter.recentItems.map((p) => [p.tabId, p.status]),
      dockVmBefore.recentItems.map((p) => [p.tabId, p.status]),
    );

    // Verify accurate status-progression auto-clear baseline was captured from snapshot for dock-queued done Session:
    // 1) done -> idle view settlement keeps tab-done in To-Do.
    const settledSnap = makeSnapshot({
      now: 210_000,
      tabs: [
        { id: "tab-blocked", title: "Approve deploy", status: "blocked", changed_at: 198_000, working_since: 180_000, seq: 4 },
        { id: "tab-done", title: "Refactor billing", status: "idle", changed_at: 209_000, settled_at: 209_000, working_since: 170_000, seq: 3, focused: true },
        { id: "tab-idle", title: "Explore repo", status: "idle", changed_at: 190_000, working_since: null, seq: 2 },
      ],
    });
    assert.equal(main.sync(settledSnap).todo.count, 2, "done -> idle view settlement keeps dock-queued To-Do item");

    // 2) Agent starts working -> auto-clears tab-done while keeping tab-idle.
    const workingSnap = makeSnapshot({
      now: 220_000,
      tabs: [
        { id: "tab-blocked", title: "Approve deploy", status: "blocked", changed_at: 198_000, working_since: 180_000, seq: 4 },
        { id: "tab-done", title: "Refactor billing", status: "working", changed_at: 218_000, working_since: 218_000, seq: 4, focused: true },
        { id: "tab-idle", title: "Explore repo", status: "idle", changed_at: 190_000, working_since: null, seq: 2 },
      ],
    });
    assert.deepEqual(
      main.sync(workingSnap).todo.items.map((item) => item.tabId),
      ["tab-idle"],
    );

    // Toggling from the Focus Dock menu again removes tab-idle.
    assert.equal(overlay.toggleTodo(pinnedTarget, workingSnap), false);
    assert.equal(main.sync(workingSnap).todo.count, 0);
  });
});

describe("Narrow Rail puck right-click Session menu To-Do integration", () => {
  it("exposes working Add/Remove To-Do from Inbox, To-Do, and Workspace Session pucks", () => {
    const shared = new Map();
    const main = createArborController(makeHost({ shared }).host);
    const overlay = createArborController(makeHost({ shared }).host);
    const snap = makeSnapshot({ sidebarPx: 76 });

    const vm0 = main.sync(snap);
    assert.equal(vm0.narrow, true);
    assert.equal(vm0.rail.todo, null);

    // 1. Right-click Workspace Session puck (tab-idle) -> Add to To-Do.
    const wsSessionPuck = vm0.rail.machines[0].workspaces[0].sessions.find((s) => s.sessionKey === "tab-idle");
    const wsTarget = { ...wsSessionPuck.session, origin: "rail" };
    assert.ok(sessionMenuRows(wsTarget).includes("todo"));
    assert.equal(overlay.toggleTodo(wsTarget, { snapshot: snap, now: 1_000 }), true);

    // 2. Right-click Inbox puck (tab-done) -> Add to To-Do.
    const inboxPuck = vm0.rail.inbox.pucks.find((p) => p.sessionKey === "tab-done");
    const inboxTarget = { ...inboxPuck.item, key: inboxPuck.sessionKey, origin: "rail" };
    assert.equal(overlay.toggleTodo(inboxTarget, { snapshot: snap, now: 2_000 }), true);

    const vm1 = main.sync(snap);
    assert.deepEqual(
      vm1.rail.todo.pucks.map((p) => p.sessionKey),
      ["tab-done", "tab-idle"],
    );

    // 3. Right-click To-Do puck (tab-done) -> Remove from To-Do.
    const todoPuck = vm1.rail.todo.pucks[0];
    const todoTarget = { ...todoPuck.item, key: todoPuck.sessionKey, origin: "rail" };
    assert.equal(overlay.isInTodo(todoTarget), true);
    assert.equal(overlay.toggleTodo(todoTarget, snap), false);

    const vm2 = main.sync(snap);
    assert.deepEqual(
      vm2.rail.todo.pucks.map((p) => p.sessionKey),
      ["tab-idle"],
    );
  });
});
