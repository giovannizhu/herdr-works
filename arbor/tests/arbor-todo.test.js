import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createArborController } from "../mods/arbor-sidebar/core/controller.js";
import { t } from "../mods/arbor-sidebar/core/i18n.js";
import { SESSION_MENU_LAYOUT } from "../mods/arbor-sidebar/core/session-rename.js";
import {
  SEPARATOR,
  SESSION_COPY_ROWS,
  sessionMenuHeight,
  sessionMenuRows,
  sessionMenuRowsHeight,
} from "../mods/arbor-sidebar/core/session-menu.js";
import { sessionTrailingSlots } from "../mods/arbor-sidebar/core/session-row.js";
import {
  formatTodoCountTooltip,
  formatTodoTooltip,
  todoTrailingSlot,
} from "../mods/arbor-sidebar/core/session-todo.js";
import { formatDockBadge, resolveSystemChromeInput } from "../mods/arbor-sidebar/core/system-chrome.js";

const SIDEBAR_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "../mods/arbor-sidebar");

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

const zsh = {
  key: "zsh",
  name: "zsh",
  icon: null,
  tint: false,
  tile: null,
  color: null,
  shell: true,
  agent: false,
};

function makeHost({ shared = new Map(), files = new Map(), storage = new Map() } = {}) {
  const calls = { run: [], overlays: [], sidecarWrites: [] };
  const host = {
    appHome: () => "/Users/alice/.herdr",
    home: () => "/Users/alice",
    async mkdir() {},
    async readTextFile(p) {
      return files.has(p) ? files.get(p) : null;
    },
    async writeTextFile(p, text, expected) {
      if (p.includes("herdr-works-arbor.json")) {
        calls.sidecarWrites.push({ path: p, text });
      }
      const cur = files.has(p) ? files.get(p) : null;
      if (cur !== expected) throw new Error(`CAS mismatch for ${p}`);
      files.set(p, text);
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
      return "ov";
    },
    setAgentOrder() {},
    shared: (key) => shared.get(key),
    setShared: (key, value) => shared.set(key, value),
    readStorage: (key) => storage.get(key),
    writeStorage: (key, value) => storage.set(key, value),
  };
  return { host, shared, files, storage, calls };
}

function makeSnapshot({
  now = 200_000,
  tabs = [
    {
      id: "tab-1",
      title: "Fix auth flow",
      status: "idle",
      isAgent: true,
      changed_at: 190_000,
      working_since: null,
      seq: 2,
      focused: false,
    },
    {
      id: "tab-2",
      title: "Refactor billing",
      status: "done",
      isAgent: true,
      changed_at: 195_000,
      working_since: 180_000,
      seq: 3,
      focused: false,
    },
  ],
  machines = [{ name: null, layout: "ready" }],
  remoteMachines = [],
} = {}) {
  const spaces = [];
  const panes = [];
  const agents = [];
  const terminals = [];

  const bySpace = new Map();
  for (const spec of tabs) {
    const spaceId = spec.spaceId ?? (spec.machine ? `${spec.machine}/sp-1` : "sp-1");
    if (!bySpace.has(spaceId)) {
      bySpace.set(spaceId, {
        id: spaceId,
        index: bySpace.size + 1,
        name: spec.workspaceName ?? "api",
        named: false,
        folder: spec.folder ?? (spec.machine ? "/root/srv" : "/Users/alice/Projects/api"),
        machine: spec.machine ?? null,
        branch: spec.branch ?? null,
        active: spec.spaceActive ?? true,
        status: null,
        tabs: [],
      });
    }
    const sp = bySpace.get(spaceId);
    const paneSpecs = spec.panes ?? [
      {
        pane: `${spec.id}:p1`,
        terminal: `${spec.id}:t1`,
        title: spec.title ?? "Session",
        status: spec.status ?? "idle",
        isAgent: spec.isAgent !== false,
        focused: Boolean(spec.focused),
        seq: spec.seq ?? 2,
      },
    ];
    sp.tabs.push({
      id: spec.id,
      index: sp.tabs.length + 1,
      name: spec.name ?? (spec.isAgent === false ? "zsh" : "Claude Code"),
      named: Boolean(spec.named),
      status: spec.status ?? "idle",
      panes: paneSpecs.length,
      changed_at: spec.changed_at,
      settled_at: spec.settled_at,
      working_since: spec.working_since ?? null,
      active: Boolean(spec.focused),
    });
    for (const ps of paneSpecs) {
      const program = ps.isAgent ? claude : zsh;
      panes.push({
        pane: ps.pane,
        terminal: ps.terminal,
        tab: spec.id,
        title: ps.title,
        cwd: sp.folder,
        status: ps.status,
        program,
        focused: Boolean(ps.focused),
      });
      if (ps.isAgent) {
        agents.push({
          address: ps.terminal,
          pane: ps.pane,
          space: spaceId,
          tab: spec.id,
          status: ps.status,
          program,
          title: ps.title,
          seq: ps.seq ?? 2,
          focused: Boolean(ps.focused),
        });
      }
      terminals.push({
        address: ps.terminal,
        state: "live",
        status: ps.status,
        status_ms: spec.changed_at ?? now,
        ...(ps.status === "blocked"
          ? { report: { state: "blocked", kind: "permission", msg: "Allow edit?" } }
          : {}),
      });
    }
  }

  for (const sp of bySpace.values()) spaces.push(sp);

  return {
    home: "/Users/alice",
    now,
    spaces,
    panes,
    agents,
    terminals,
    machines,
    remoteMachines,
    layout: { id: "root", children: [{ id: "sidebar", size: { px: 272 } }] },
    window: { platform: "macos", visible: true },
  };
}

function allTreeSessions(vm) {
  const out = [];
  const walk = (nodes) => {
    for (const n of nodes ?? []) {
      if (n.kind === "directory-group") walk(n.children);
      else if (n.kind === "workspace") {
        if (n.branchGroups?.length) {
          for (const bg of n.branchGroups) out.push(...(bg.sessions ?? []));
        } else {
          out.push(...(n.sessions ?? []));
        }
      }
    }
  };
  for (const m of vm.machines ?? []) walk(m.nodes);
  return out;
}

describe("To-Do queue — lifecycle, ordering, deduplication, Split Pane normalization, and visibility", () => {
  it("hides completely when empty, orders newest-added first, deduplicates, and renders independently of Show Inbox", () => {
    const { host } = makeHost();
    const controller = createArborController(host);
    const snap = makeSnapshot();

    const empty = controller.sync(snap);
    assert.equal(empty.todo.visible, false);
    assert.equal(empty.todo.count, 0);
    assert.deepEqual(empty.todo.items, []);

    const sessions = allTreeSessions(empty);
    const s1 = sessions.find((s) => s.tabId === "tab-1");
    const s2 = sessions.find((s) => s.tabId === "tab-2");

    assert.equal(controller.addToTodo(s1, { now: 1_000 }), true);
    assert.equal(controller.addToTodo(s2, { now: 2_000 }), true);
    // Duplicate add is a no-op and does not reorder or duplicate entries.
    assert.equal(controller.addToTodo(s1, { now: 3_000 }), false);

    const vm = controller.sync(snap);
    assert.equal(vm.todo.visible, true);
    assert.equal(vm.todo.count, 2);
    assert.deepEqual(
      vm.todo.items.map((item) => item.tabId),
      ["tab-2", "tab-1"],
      "newest-added Session appears first",
    );
    assert.equal(controller.isInTodo(s1), true);
    assert.equal(controller.isInTodo(s2), true);

    // Turning off Show Inbox keeps To-Do visible and functional.
    controller.registry.updateSettings({ showInbox: false });
    const withoutInbox = controller.sync(snap);
    assert.equal(withoutInbox.inbox.visible, false);
    assert.equal(withoutInbox.todo.visible, true);
    assert.equal(withoutInbox.todo.count, 2);

    // Toggle removes an existing entry; removing the last hides To-Do again.
    assert.equal(controller.toggleTodo(s2), false);
    assert.equal(controller.isInTodo(s2), false);
    assert.equal(controller.removeFromTodo(s1), true);
    assert.equal(controller.removeFromTodo(s1), false);

    const cleared = controller.sync(snap);
    assert.equal(cleared.todo.visible, false);
    assert.equal(cleared.todo.count, 0);
  });

  it("normalizes Split Pane targets to their enclosing Session tab id", () => {
    const { host } = makeHost();
    const controller = createArborController(host);
    const snap = makeSnapshot({
      tabs: [
        {
          id: "tab-split",
          status: "done",
          changed_at: 190_000,
          panes: [
            { pane: "p1", terminal: "t1", title: "Claude", status: "done", isAgent: true, seq: 3 },
            { pane: "p2", terminal: "t2", title: "zsh", status: "idle", isAgent: false, seq: 0 },
          ],
        },
      ],
    });

    const vm = controller.sync(snap);
    const session = allTreeSessions(vm).find((s) => s.tabId === "tab-split");
    assert.equal(session.splitPanes.length, 2);
    const shellSplit = session.splitPanes.find((p) => !p.isAgent);

    // Adding via the plain-shell Split Pane acts on the enclosing agent Session.
    assert.equal(controller.toggleTodo(shellSplit, { now: 5_000 }), true);
    assert.equal(controller.isInTodo(session), true);
    assert.equal(controller.isInTodo(shellSplit), true);

    const afterAdd = controller.sync(snap);
    assert.equal(afterAdd.todo.count, 1);
    assert.equal(afterAdd.todo.items[0].tabId, "tab-split");
    assert.equal(afterAdd.todo.items[0].isAgent, true);

    // Removing via the other Split Pane clears the same enclosing Session.
    const agentSplit = session.splitPanes.find((p) => p.isAgent);
    assert.equal(controller.toggleTodo(agentSplit), false);
    assert.equal(controller.sync(snap).todo.count, 0);
  });
});

describe("To-Do queue — status-progression auto-clear rules (ADR 0016)", () => {
  it("keeps a Session added while done across done -> idle view settlement, then clears once it enters working", () => {
    const { host } = makeHost();
    const controller = createArborController(host);

    const doneSnap = makeSnapshot({
      tabs: [{ id: "tab-1", status: "done", isAgent: true, changed_at: 190_000, working_since: 150_000, seq: 4 }],
    });
    const session = allTreeSessions(controller.sync(doneSnap))[0];
    controller.addToTodo(session, { now: 191_000 });

    // Stays while still done on the same turn.
    assert.equal(controller.sync(doneSnap).todo.count, 1);

    // User clicks Session -> Herdr settles done -> idle (even with a newer changed_at/settled_at).
    const settledIdleSnap = makeSnapshot({
      now: 205_000,
      tabs: [
        {
          id: "tab-1",
          status: "idle",
          isAgent: true,
          changed_at: 204_000,
          settled_at: 204_000,
          working_since: 150_000,
          seq: 4,
          focused: true,
        },
      ],
    });
    const afterSettle = controller.sync(settledIdleSnap);
    assert.equal(afterSettle.todo.count, 1, "done -> idle view settlement must never clear To-Do");
    assert.equal(afterSettle.todo.items[0].status, "idle");

    // User replies -> agent enters working -> auto-clears!
    const workingSnap = makeSnapshot({
      now: 210_000,
      tabs: [{ id: "tab-1", status: "working", isAgent: true, changed_at: 209_000, working_since: 209_000, seq: 5 }],
    });
    assert.equal(controller.sync(workingSnap).todo.count, 0);
    assert.equal(controller.isInTodo("tab-1"), false);
  });

  it("clears a Session added while idle or done when advancing directly to a newer blocked or done turn", () => {
    const { host } = makeHost();
    const controller = createArborController(host);

    const initial = makeSnapshot({
      tabs: [
        { id: "tab-idle", status: "idle", isAgent: true, changed_at: 100_000, working_since: null, seq: 2 },
        { id: "tab-done", status: "done", isAgent: true, changed_at: 100_000, working_since: 90_000, seq: 3 },
      ],
    });
    const sessions = allTreeSessions(controller.sync(initial));
    controller.addToTodo(sessions.find((s) => s.tabId === "tab-idle"), { now: 101_000 });
    controller.addToTodo(sessions.find((s) => s.tabId === "tab-done"), { now: 102_000 });
    assert.equal(controller.sync(initial).todo.count, 2);

    // tab-idle jumps to a newer blocked turn (newer changed_at); tab-done jumps to a newer done turn (newer working_since).
    const next = makeSnapshot({
      now: 120_000,
      tabs: [
        { id: "tab-idle", status: "blocked", isAgent: true, changed_at: 115_000, working_since: 110_000, seq: 3 },
        { id: "tab-done", status: "done", isAgent: true, changed_at: 118_000, working_since: 112_000, seq: 4 },
      ],
    });
    assert.equal(controller.sync(next).todo.count, 0);
  });

  it("keeps a Session added while blocked while still blocked, and clears as soon as it leaves blocked", () => {
    const { host } = makeHost();
    const controller = createArborController(host);

    const blockedSnap = makeSnapshot({
      tabs: [{ id: "tab-b", status: "blocked", isAgent: true, changed_at: 100_000, seq: 2 }],
    });
    controller.addToTodo(allTreeSessions(controller.sync(blockedSnap))[0], { now: 101_000 });
    assert.equal(controller.sync(blockedSnap).todo.count, 1);

    // User approves/answers -> transitions to working -> auto-clears.
    const workingSnap = makeSnapshot({
      now: 110_000,
      tabs: [{ id: "tab-b", status: "working", isAgent: true, changed_at: 109_000, working_since: 109_000, seq: 3 }],
    });
    assert.equal(controller.sync(workingSnap).todo.count, 0);

    // Also clears if blocked transitions directly to idle or done.
    controller.addToTodo(allTreeSessions(controller.sync(blockedSnap))[0], { now: 120_000 });
    const idleSnap = makeSnapshot({
      now: 125_000,
      tabs: [{ id: "tab-b", status: "idle", isAgent: true, changed_at: 124_000, seq: 3 }],
    });
    assert.equal(controller.sync(idleSnap).todo.count, 0);
  });

  it("keeps a Session added while working during that turn, and clears when the turn ends or a newer working turn starts", () => {
    const { host } = makeHost();
    const controller = createArborController(host);

    const workingSnap = makeSnapshot({
      tabs: [{ id: "tab-w", status: "working", isAgent: true, changed_at: 100_000, working_since: 100_000, seq: 2 }],
    });
    controller.addToTodo(allTreeSessions(controller.sync(workingSnap))[0], { now: 101_000 });
    assert.equal(controller.sync(workingSnap).todo.count, 1);

    // Same working turn continues -> stays in To-Do.
    const stillWorking = makeSnapshot({
      now: 105_000,
      tabs: [{ id: "tab-w", status: "working", isAgent: true, changed_at: 100_000, working_since: 100_000, seq: 2 }],
    });
    assert.equal(controller.sync(stillWorking).todo.count, 1);

    // Turn finishes into done -> auto-clears (Inbox naturally takes over).
    const doneSnap = makeSnapshot({
      now: 110_000,
      tabs: [{ id: "tab-w", status: "done", isAgent: true, changed_at: 109_000, working_since: 100_000, seq: 3 }],
    });
    assert.equal(controller.sync(doneSnap).todo.count, 0);

    // Re-add while working, then a newer working_since turn starts -> auto-clears.
    controller.addToTodo(allTreeSessions(controller.sync(workingSnap))[0], { now: 120_000 });
    const newerWorking = makeSnapshot({
      now: 130_000,
      tabs: [{ id: "tab-w", status: "working", isAgent: true, changed_at: 128_000, working_since: 128_000, seq: 4 }],
    });
    assert.equal(controller.sync(newerWorking).todo.count, 0);
  });

  it("never auto-clears a plain terminal Session (no agent) until manually removed or closed", () => {
    const { host } = makeHost();
    const controller = createArborController(host);

    const termSnap = makeSnapshot({
      tabs: [{ id: "tab-shell", title: "zsh", status: "idle", isAgent: false, changed_at: 100_000, seq: 0 }],
    });
    const session = allTreeSessions(controller.sync(termSnap))[0];
    assert.equal(session.isAgent, false);
    controller.addToTodo(session, { now: 101_000 });

    // Stays across subsequent syncs and timestamp advances.
    const laterSnap = makeSnapshot({
      now: 250_000,
      tabs: [{ id: "tab-shell", title: "npm run dev", status: "idle", isAgent: false, changed_at: 240_000, seq: 0 }],
    });
    assert.equal(controller.sync(laterSnap).todo.count, 1);

    // Manually removing clears it.
    assert.equal(controller.removeFromTodo("tab-shell"), true);
    assert.equal(controller.sync(laterSnap).todo.count, 0);
  });
});

describe("To-Do queue — closing, remote-machine preservation, persistence, and shared sync", () => {
  it("prunes closed local Sessions while preserving remote-machine entries when the remote host is loading or unreachable", () => {
    const { host } = makeHost();
    const controller = createArborController(host);

    const bothConnected = makeSnapshot({
      tabs: [
        { id: "tab-local", title: "Local work", status: "idle", isAgent: true, machine: null },
        { id: "vps/tab-remote", title: "Remote work", status: "idle", isAgent: true, machine: "vps" },
      ],
      machines: [
        { name: null, layout: "ready" },
        { name: "vps", layout: "ready" },
      ],
    });
    const sessions = allTreeSessions(controller.sync(bothConnected));
    controller.addToTodo(sessions.find((s) => s.tabId === "tab-local"), { now: 1_000 });
    controller.addToTodo(sessions.find((s) => s.tabId === "vps/tab-remote"), { now: 2_000 });
    assert.equal(controller.sync(bothConnected).todo.count, 2);

    // Local tab closes AND remote host drops into loading/unreachable (remote spaces absent).
    const remoteLoading = makeSnapshot({
      tabs: [],
      machines: [
        { name: null, layout: "ready" },
        { name: "vps", layout: "loading" },
      ],
      remoteMachines: [{ name: "vps", state: "connecting", temporary: false }],
    });
    const duringLoading = controller.sync(remoteLoading);
    assert.equal(duringLoading.todo.count, 0);
    assert.equal(controller.isInTodo("tab-local"), false, "closed local Session is pruned");
    assert.equal(controller.isInTodo("vps/tab-remote"), true, "remote Session preserved while host is loading");

    // Remote host reconnects with the tab still alive -> To-Do item returns!
    const remoteBack = makeSnapshot({
      tabs: [{ id: "vps/tab-remote", title: "Remote work", status: "idle", isAgent: true, machine: "vps" }],
      machines: [
        { name: null, layout: "ready" },
        { name: "vps", layout: "ready" },
      ],
    });
    const afterReconnect = controller.sync(remoteBack);
    assert.equal(afterReconnect.todo.count, 1);
    assert.equal(afterReconnect.todo.items[0].tabId, "vps/tab-remote");

    // Once remote host is ready and the tab is actually closed, it is pruned.
    const remoteClosed = makeSnapshot({
      tabs: [],
      machines: [
        { name: null, layout: "ready" },
        { name: "vps", layout: "ready" },
      ],
    });
    controller.sync(remoteClosed);
    assert.equal(controller.isInTodo("vps/tab-remote"), false);
  });

  it("persists locally in registry.json across restarts without writing to the Host Sidecar, and survives pre-load renders", async () => {
    const files = new Map();
    const { host, calls } = makeHost({ files });
    const controller = createArborController(host);
    await controller.loadPersistence();

    const snap = makeSnapshot({
      tabs: [
        { id: "tab-1", title: "First", status: "idle", isAgent: true, changed_at: 100_000 },
        { id: "tab-2", title: "Second", status: "done", isAgent: true, changed_at: 105_000, working_since: 95_000 },
      ],
    });
    const sessions = allTreeSessions(controller.sync(snap));
    controller.addToTodo(sessions.find((s) => s.tabId === "tab-1"), { now: 1_000 });
    controller.addToTodo(sessions.find((s) => s.tabId === "tab-2"), { now: 2_000 });
    await controller.flushPersistence();

    assert.equal(calls.sidecarWrites.length, 0, "To-Do must never write to the Host Sidecar");
    const regPath = "/Users/alice/.herdr/data/herdr-works/arbor/registry.json";
    assert.ok(files.has(regPath), "registry.json was written");
    const diskDoc = JSON.parse(files.get(regPath));
    assert.deepEqual(Object.keys(diskDoc.todo).sort(), ["tab-1", "tab-2"]);

    // Simulate restart with a fresh controller and empty shared state.
    const restart = makeHost({ files });
    const nextController = createArborController(restart.host);
    // Pre-load render before loadPersistence() completes must not clobber disk To-Do entries.
    nextController.sync(snap);
    await nextController.loadPersistence();

    const restored = nextController.sync(snap);
    assert.equal(restored.todo.visible, true);
    assert.deepEqual(
      restored.todo.items.map((item) => item.tabId),
      ["tab-2", "tab-1"],
      "persisted To-Do order survives restart",
    );
  });

  it("synchronizes immediately between a session-menu overlay controller and the main sidebar via shared registry", () => {
    const shared = new Map();
    const main = createArborController(makeHost({ shared }).host);
    const overlay = createArborController(makeHost({ shared }).host);

    const snap = makeSnapshot({
      tabs: [
        {
          id: "tab-split",
          status: "done",
          changed_at: 190_000,
          working_since: 160_000,
          panes: [
            { pane: "p1", terminal: "t1", title: "Claude", status: "done", isAgent: true, seq: 3 },
            { pane: "p2", terminal: "t2", title: "zsh", status: "idle", isAgent: false, seq: 0 },
          ],
        },
      ],
    });

    const vmBefore = main.sync(snap);
    const shellSplit = allTreeSessions(vmBefore)[0].splitPanes.find((p) => !p.isAgent);

    // Overlay never called sync(), yet toggleTodo resolves the enclosing Session from snapshot and updates shared state.
    assert.equal(overlay.isInTodo(shellSplit), false);
    assert.equal(overlay.toggleTodo(shellSplit, snap), true);
    assert.equal(overlay.isInTodo(shellSplit), true);

    const vmAfter = main.sync(snap);
    assert.equal(vmAfter.todo.count, 1);
    assert.equal(vmAfter.todo.items[0].tabId, "tab-split");

    // Verify auto-clear still works properly on the entry added by the overlay (recorded as done + isAgent: true).
    const workingSnap = makeSnapshot({
      now: 220_000,
      tabs: [
        {
          id: "tab-split",
          status: "working",
          changed_at: 215_000,
          working_since: 215_000,
          panes: [
            { pane: "p1", terminal: "t1", title: "Claude", status: "working", isAgent: true, seq: 4 },
            { pane: "p2", terminal: "t2", title: "zsh", status: "idle", isAgent: false, seq: 0 },
          ],
        },
      ],
    });
    assert.equal(main.sync(workingSnap).todo.count, 0);
  });
});

describe("To-Do queue — Sidebar Session context menu & explicit popup height", () => {
  it("exposes todo alongside mark-read for Session, Split Pane, and To-Do rows with exact explicit popup height", () => {
    const L = SESSION_MENU_LAYOUT;
    const sessionRows = sessionMenuRows({ kind: "session" });
    assert.deepEqual(sessionRows, [
      "peek",
      "copy",
      "rename",
      SEPARATOR,
      "split-right",
      "split-down",
      SEPARATOR,
      "mark-read",
      "todo",
      "restart",
      "pin",
      SEPARATOR,
      "close",
    ]);

    const splitRows = sessionMenuRows({ kind: "split-pane" });
    assert.deepEqual(splitRows, [
      "peek",
      "copy",
      "rename",
      SEPARATOR,
      "split-right",
      "split-down",
      SEPARATOR,
      "mark-read",
      "todo",
      "restart",
      SEPARATOR,
      "close",
    ]);

    // To-Do rows open the standard Session context menu.
    assert.deepEqual(sessionMenuRows({ kind: "todo-item" }), sessionRows);

    assert.equal(
      sessionMenuHeight({ kind: "session" }),
      2 * L.PADDING + 10 * L.ROW_HEIGHT + 3 * L.SEPARATOR_HEIGHT + 12 * L.ROW_GAP,
    );
    assert.equal(
      sessionMenuHeight({ kind: "split-pane" }),
      2 * L.PADDING + 9 * L.ROW_HEIGHT + 3 * L.SEPARATOR_HEIGHT + 11 * L.ROW_GAP,
    );
    assert.ok(sessionMenuRowsHeight(SESSION_COPY_ROWS) <= sessionMenuHeight({ kind: "split-pane" }));
  });
});

describe("To-Do queue — strict orthogonality (ADR 0016 & ADR 0003)", () => {
  it("never alters Inbox counts/items/Clear, Mark as read, OS Dock badge, window title, tree row slots, or Focus Dock context", () => {
    const { host } = makeHost();
    const controller = createArborController(host);
    const snap = makeSnapshot({
      tabs: [
        { id: "tab-blocked", title: "Approve PR", status: "blocked", isAgent: true, changed_at: 190_000, seq: 2 },
        { id: "tab-done", title: "Build docs", status: "done", isAgent: true, changed_at: 195_000, working_since: 180_000, seq: 3 },
        { id: "tab-idle", title: "Explore repo", status: "idle", isAgent: true, changed_at: 185_000, seq: 1 },
      ],
    });

    const before = controller.sync(snap);
    const chromeBefore = resolveSystemChromeInput({
      spaces: snap.spaces,
      panes: snap.panes,
      agents: snap.agents,
      acknowledged: controller.registry.getDismissedDone(),
    });
    const slotsBefore = allTreeSessions(before).map((s) => sessionTrailingSlots(s, { hovered: false }));
    const dockContextBefore = JSON.stringify(before.dockContext);

    // Add all three Sessions to To-Do.
    for (const s of allTreeSessions(before)) {
      controller.addToTodo(s, { now: 200_000 });
    }

    const after = controller.sync(snap);
    assert.equal(after.todo.count, 3);
    assert.equal(after.inbox.blockedCount, before.inbox.blockedCount);
    assert.equal(after.inbox.doneCount, before.inbox.doneCount);
    assert.deepEqual(
      after.inbox.blockedItems.map((i) => i.tabId),
      before.inbox.blockedItems.map((i) => i.tabId),
    );
    assert.deepEqual(
      after.inbox.doneItems.map((i) => i.tabId),
      before.inbox.doneItems.map((i) => i.tabId),
    );

    const chromeAfter = resolveSystemChromeInput({
      spaces: snap.spaces,
      panes: snap.panes,
      agents: snap.agents,
      acknowledged: controller.registry.getDismissedDone(),
    });
    assert.equal(chromeAfter.blockedCount, chromeBefore.blockedCount);
    assert.equal(formatDockBadge(chromeAfter.blockedCount), formatDockBadge(chromeBefore.blockedCount));
    assert.deepEqual(
      allTreeSessions(after).map((s) => sessionTrailingSlots(s, { hovered: false })),
      slotsBefore,
      "Workspace tree row trailing slots stay untouched",
    );
    assert.equal(JSON.stringify(after.dockContext), dockContextBefore, "Focus Dock context stays untouched");

    // Inbox Clear dismisses Done from Inbox only and leaves To-Do completely untouched.
    controller.dismissInboxDone(after.inbox.doneItems);
    const afterClear = controller.sync(snap);
    assert.equal(afterClear.inbox.doneCount, 0);
    assert.equal(afterClear.todo.count, 3);

    // Mark as read on blocked Session removes it from Inbox only and leaves To-Do untouched.
    controller.markSessionRead(afterClear.inbox.blockedItems[0]);
    const afterMarkRead = controller.sync(snap);
    assert.equal(afterMarkRead.inbox.blockedCount, 0);
    assert.equal(afterMarkRead.todo.count, 3);
  });
});

describe("To-Do queue — trailing slot, localization, and Sidebar view wiring", () => {
  it("swaps status pill for hover ✓ in the same fixed trailing slot and formats localized copy in en and zh-CN", () => {
    assert.deepEqual(todoTrailingSlot({ status: "done" }, { hovered: false }), { kind: "status", status: "done" });
    assert.deepEqual(todoTrailingSlot({ status: "idle" }, { hovered: false }), { kind: "status", status: "idle" });
    assert.deepEqual(todoTrailingSlot({ status: "done" }, { hovered: true }), { kind: "complete" });

    assert.equal(t("en", "todo.title"), "To-Do");
    assert.equal(t("en", "menu.session.addTodo"), "Add to To-Do");
    assert.equal(t("en", "menu.session.removeTodo"), "Remove from To-Do");
    assert.equal(t("en", "todo.removeTooltip"), "Remove from To-Do");
    assert.equal(formatTodoCountTooltip(1, "en"), "1 session in To-Do");
    assert.equal(formatTodoCountTooltip(3, "en"), "3 sessions in To-Do");

    assert.equal(t("zh-CN", "todo.title"), "待办");
    assert.equal(t("zh-CN", "menu.session.addTodo"), "加入待办");
    assert.equal(t("zh-CN", "menu.session.removeTodo"), "移出待办");
    assert.equal(t("zh-CN", "todo.removeTooltip"), "移出待办");

    const tip = formatTodoTooltip(
      { title: "Fix auth", status: "idle", workspaceName: "api", branch: "main", machine: null },
      "en",
    );
    assert.equal(tip, "Fix auth · Idle · api · ⎇ main · This computer");
  });

  it("mounts sidebar-todo.js between Inbox and tree with click-to-focus, hover ✓ remove, right-click menu, and no Clear button", () => {
    const todoView = fs.readFileSync(path.join(SIDEBAR_DIR, "sidebar-todo.js"), "utf8");
    const mainJs = fs.readFileSync(path.join(SIDEBAR_DIR, "main.js"), "utf8");
    const menuJs = fs.readFileSync(path.join(SIDEBAR_DIR, "session-menu-view.js"), "utf8");

    assert.ok(todoView.split("\n").length <= 800, "sidebar-todo.js respects <= 800 line cap");
    assert.match(todoView, /controller\.focusSession\(item\)/);
    assert.match(todoView, /controller\.removeFromTodo\(item\)/);
    assert.match(todoView, /openSessionMenuOverlay\(/);
    assert.match(todoView, /todoTrailingSlot\(/);
    assert.equal(/clearTodo|inbox\.clear/.test(todoView), false, "To-Do header has no batch Clear button");

    const inboxPos = mainJs.indexOf("this.renderInbox(t, vm)");
    const todoPos = mainJs.indexOf("this.renderTodo(t, vm)");
    const treePos = mainJs.indexOf('.id("arbor-tree")');
    assert.ok(inboxPos > 0 && todoPos > inboxPos && treePos > todoPos, "To-Do renders between Inbox and Workspace tree");

    assert.match(menuJs, /controller\.isInTodo\?\.\(target\)/);
    assert.match(menuJs, /controller\.toggleTodo\?\.\(target/);
    assert.match(menuJs, /menu\.session\.addTodo/);
    assert.match(menuJs, /menu\.session\.removeTodo/);
  });
});
