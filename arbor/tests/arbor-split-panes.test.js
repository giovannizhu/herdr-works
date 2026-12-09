import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createArborController } from "../mods/arbor-sidebar/core/controller.js";
import { sessionTrailingSlots } from "../mods/arbor-sidebar/core/session-row.js";
import { DRAG_COMMIT_KEY, createDragRuntime } from "../mods/arbor-sidebar/core/pane-drag.js";
import { readSessionRowViews, readSessionRowViewFiles } from "./support/session-row-views.js";

function makeHost() {
  const calls = {
    run: [],
    agentOrders: [],
    shared: new Map(),
  };

  const host = {
    run(cmd, args) {
      calls.run.push({ cmd, args });
    },
    setAgentOrder(order) {
      calls.agentOrders.push(order);
    },
    shared(key) {
      return calls.shared.get(key);
    },
    setShared(key, value) {
      calls.shared.set(key, value);
    },
  };

  return { host, calls };
}

function makeSpace({
  id,
  name,
  folder,
  machine = null,
  branch = null,
  active = false,
  tabs = [],
}) {
  return { id, index: 1, name, named: false, folder, machine, branch, active, status: null, tabs };
}

function makeProgram(key, name, agent = false) {
  return {
    key,
    name,
    icon: agent ? `icons/${key}.svg` : "icons/shell.svg",
    tint: true,
    tile: null,
    color: null,
    shell: !agent,
    agent,
  };
}

describe("Arbor Split Panes — generalized ◫N expansion for agents + plain terminals", () => {
  it("marks mixed coding-agent + plain-shell ◫2 Session as expandable and exposes all Split Panes with drag metadata", () => {
    const { host, calls } = makeHost();
    const controller = createArborController(host);

    const claude = makeProgram("claude", "Claude Code", true);
    const zsh = makeProgram("zsh", "zsh", false);

    const snapshot = {
      home: "/Users/alice",
      now: 120_000,
      spaces: [
        makeSpace({
          id: "sp-1",
          name: "api",
          folder: "/Users/alice/Projects/api",
          branch: "main",
          active: true,
          tabs: [
            {
              id: "tab-mixed",
              index: 1,
              name: "Claude Code",
              named: false,
              active: true,
              status: "working",
              panes: 2,
              zoomed: false,
              changed_at: 115_000,
            },
          ],
        }),
      ],
      panes: [
        {
          pane: "p-agent",
          terminal: "t-agent",
          tab: "tab-mixed",
          title: "⠋ - Implement split pane expansion",
          name: null,
          cwd: "/Users/alice/Projects/api",
          branch: "feat/split",
          status: "working",
          program: claude,
          focused: false,
          zoomed: false,
          movable: true,
        },
        {
          pane: "p-shell",
          terminal: "t-shell",
          tab: "tab-mixed",
          title: "~/Projects/api",
          name: null,
          cwd: "/Users/alice/Projects/api",
          branch: "feat/split",
          status: null,
          program: zsh,
          focused: true,
          zoomed: false,
          movable: true,
        },
      ],
      agents: [
        {
          address: "t-agent",
          pane: "p-agent",
          space: "sp-1",
          tab: "tab-mixed",
          status: "working",
          program: claude,
          title: "⠋ - Implement split pane expansion",
          seq: 4,
          focused: false,
        },
      ],
      machines: [{ name: null, layout: "ready" }],
    };

    const vm = controller.sync(snapshot);
    const ws = vm.machines[0].nodes[0].children[0];
    const session = ws.sessions[0];

    assert.equal(session.paneCount, 2);
    assert.equal(session.splitLabel, "◫2");
    assert.equal(session.expandableSplit, true);
    assert.equal(session.splitExpanded, true);
    assert.equal(session.isAgent, true);
    assert.equal(session.focused, true);
    assert.equal(session.splitPanes.length, 2);
    assert.equal(session.splitAgents.length, 1);

    // Agent row leads (working > idle), followed by focused plain shell row
    const [agentPane, shellPane] = session.splitPanes;
    assert.equal(agentPane.kind, "split-pane");
    assert.equal(agentPane.paneId, "p-agent");
    assert.equal(agentPane.terminal, "t-agent");
    assert.equal(agentPane.address, "t-agent");
    assert.equal(agentPane.tabId, "tab-mixed");
    assert.equal(agentPane.spaceId, "sp-1");
    assert.equal(agentPane.workspaceKey, ws.key);
    assert.equal(agentPane.machine, null);
    assert.equal(agentPane.cwd, "/Users/alice/Projects/api");
    assert.equal(agentPane.branch, "feat/split");
    assert.equal(agentPane.title, "Implement split pane expansion");
    assert.equal(agentPane.program.key, "claude");
    assert.equal(agentPane.status, "working");
    assert.equal(agentPane.attention.tier, "working");
    assert.equal(agentPane.focused, false);
    assert.equal(agentPane.isAgent, true);
    assert.equal(agentPane.movable, true);
    assert.equal(agentPane.paneCount, 2);

    assert.equal(shellPane.kind, "split-pane");
    assert.equal(shellPane.paneId, "p-shell");
    assert.equal(shellPane.terminal, "t-shell");
    assert.equal(shellPane.address, "t-shell");
    assert.equal(shellPane.tabId, "tab-mixed");
    assert.equal(shellPane.spaceId, "sp-1");
    assert.equal(shellPane.workspaceKey, ws.key);
    assert.equal(shellPane.machine, null);
    assert.equal(shellPane.cwd, "/Users/alice/Projects/api");
    assert.equal(shellPane.branch, "feat/split");
    assert.equal(shellPane.title, "zsh");
    assert.equal(shellPane.program.key, "zsh");
    assert.equal(shellPane.status, "idle");
    assert.equal(shellPane.attention.hasBadge, false);
    assert.equal(shellPane.focused, true);
    assert.equal(shellPane.isAgent, false);
    assert.equal(shellPane.movable, true);
    assert.equal(shellPane.paneCount, 2);

    // setAgentOrder only lists actual coding agents, never plain shells
    assert.deepEqual(vm.agentOrder, ["t-agent"]);
    assert.deepEqual(calls.agentOrders.at(-1), ["t-agent"]);

    // Folding and unfolding via toggleSplitExpand mutates collapsedSplits without changing terminal focus
    const runCountBeforeFold = calls.run.length;
    controller.toggleSplitExpand("tab-mixed");
    const folded = controller.sync(snapshot).machines[0].nodes[0].children[0].sessions[0];
    assert.equal(folded.splitExpanded, false);
    assert.equal(folded.splitLabel, "◫2");
    assert.equal(calls.run.length, runCountBeforeFold);

    controller.toggleSplitExpand("tab-mixed");
    const unfolded = controller.sync(snapshot).machines[0].nodes[0].children[0].sessions[0];
    assert.equal(unfolded.splitExpanded, true);
    assert.equal(calls.run.length, runCountBeforeFold);
  });

  it("expands multi-shell ◫3 Sessions with cleaned live titles, fallbacks, program icons, and focus highlight", () => {
    const { host } = makeHost();
    const controller = createArborController(host);

    const zsh = makeProgram("zsh", "zsh", false);
    const nvim = {
      key: "nvim",
      name: "Neovim",
      icon: "icons/nvim.svg",
      tint: true,
      tile: null,
      color: null,
      shell: false,
      agent: false,
    };

    const snapshot = {
      home: "/Users/alice",
      now: 140_000,
      spaces: [
        makeSpace({
          id: "sp-1",
          name: "web",
          folder: "/Users/alice/Projects/web",
          active: true,
          tabs: [
            {
              id: "tab-shells",
              index: 1,
              name: "zsh",
              named: false,
              active: true,
              status: null,
              panes: 3,
              zoomed: false,
              changed_at: 135_000,
            },
          ],
        }),
      ],
      panes: [
        {
          pane: "p-1",
          terminal: "t-1",
          tab: "tab-shells",
          title: "⏳ vite dev",
          name: null,
          cwd: "/Users/alice/Projects/web",
          branch: "main",
          status: null,
          program: zsh,
          focused: false,
          movable: true,
        },
        {
          pane: "p-2",
          terminal: "t-2",
          tab: "tab-shells",
          title: "~/Projects/web",
          name: "API Logs",
          cwd: "/Users/alice/Projects/web",
          branch: "main",
          status: null,
          program: zsh,
          focused: false,
          movable: true,
        },
        {
          pane: "p-3",
          terminal: "t-3",
          tab: "tab-shells",
          title: "alice@macbook:~/Projects/web",
          name: null,
          cwd: "/Users/alice/Projects/web",
          branch: "main",
          status: null,
          program: nvim,
          focused: true,
          movable: true,
        },
      ],
      agents: [],
      machines: [{ name: null, layout: "ready" }],
    };

    const vm = controller.sync(snapshot);
    const session = vm.machines[0].nodes[0].children[0].sessions[0];
    assert.equal(session.isAgent, false);
    assert.equal(session.paneCount, 3);
    assert.equal(session.splitLabel, "◫3");
    assert.equal(session.expandableSplit, true);
    assert.equal(session.splitExpanded, true);
    assert.equal(session.splitAgents.length, 0);
    assert.deepEqual(
      session.splitPanes.map((p) => ({
        paneId: p.paneId,
        terminal: p.terminal,
        title: p.title,
        programKey: p.program?.key,
        status: p.status,
        focused: p.focused,
        isAgent: p.isAgent,
      })),
      [
        {
          paneId: "p-3",
          terminal: "t-3",
          title: "Neovim",
          programKey: "nvim",
          status: "idle",
          focused: true,
          isAgent: false,
        },
        {
          paneId: "p-1",
          terminal: "t-1",
          title: "vite dev",
          programKey: "zsh",
          status: "idle",
          focused: false,
          isAgent: false,
        },
        {
          paneId: "p-2",
          terminal: "t-2",
          title: "API Logs",
          programKey: "zsh",
          status: "idle",
          focused: false,
          isAgent: false,
        },
      ],
    );
    assert.deepEqual(vm.agentOrder, []);

    controller.toggleSplitExpand("tab-shells");
    const folded = controller.sync(snapshot).machines[0].nodes[0].children[0].sessions[0];
    assert.equal(folded.splitExpanded, false);
  });

  it("keeps single-pane Sessions non-expandable, excludes mod panes, collapses when shrunk to 1 pane, and preserves Child Terminal trees", () => {
    const { host } = makeHost();
    const controller = createArborController(host);

    const claude = makeProgram("claude", "Claude Code", true);
    const zsh = makeProgram("zsh", "zsh", false);

    const snapshot = {
      home: "/Users/alice",
      now: 160_000,
      spaces: [
        makeSpace({
          id: "sp-1",
          name: "api",
          folder: "/Users/alice/Projects/api",
          active: true,
          tabs: [
            { id: "tab-single-agent", index: 1, name: "Claude Code", named: false, active: true, status: "working", panes: 1, changed_at: 159_000 },
            { id: "tab-single-shell", index: 2, name: "zsh", named: false, active: false, status: null, panes: 1, changed_at: 158_000 },
            { id: "tab-with-mod", index: 3, name: "zsh", named: false, active: false, status: null, panes: 2, changed_at: 157_000 },
            { id: "tab-mixed-sub", index: 4, name: "Claude Code", named: false, active: false, status: "working", panes: 2, changed_at: 156_000 },
          ],
        }),
      ],
      panes: [
        { pane: "p-s1", terminal: "t-s1", tab: "tab-single-agent", title: "Lead agent", cwd: "/Users/alice/Projects/api", status: "working", program: claude, focused: true },
        { pane: "p-s2", terminal: "t-s2", tab: "tab-single-shell", title: "~/Projects/api", cwd: "/Users/alice/Projects/api", status: null, program: zsh, focused: false },
        { pane: "p-m1", terminal: "t-m1", tab: "tab-with-mod", title: "~/Projects/api", cwd: "/Users/alice/Projects/api", status: null, program: zsh, focused: false },
        { pane: "p-m2", terminal: null, mod: "notes", tab: "tab-with-mod", title: "Notes", name: null, cwd: null, status: null, program: null, focused: false },
        { pane: "p-x1", terminal: "t-x1", tab: "tab-mixed-sub", title: "Parent agent", cwd: "/Users/alice/Projects/api", status: "working", program: claude, focused: false },
        { pane: "p-x2", terminal: "t-x2", tab: "tab-mixed-sub", title: "npm test", cwd: "/Users/alice/Projects/api", status: null, program: zsh, focused: false },
      ],
      agents: [
        { address: "t-s1", pane: "p-s1", space: "sp-1", tab: "tab-single-agent", status: "working", program: claude, title: "Lead agent", seq: 2, focused: true },
        { address: "t-x1", pane: "p-x1", space: "sp-1", tab: "tab-mixed-sub", status: "working", program: claude, title: "Parent agent", seq: 1, focused: false },
      ],
      terminals: [
        { address: "t-s1", parent: null, state: "running", status: "working", title: "Lead agent", program: claude },
        { address: "t-sub-1", parent: "t-s1", state: "running", status: "working", name: "Review helper", title: "Review helper", program: claude },
        { address: "t-x1", parent: null, state: "running", status: "working", title: "Parent agent", program: claude },
        { address: "t-sub-2", parent: "t-x1", state: "running", status: "blocked", name: "Migration helper", title: "Migration helper", program: claude },
      ],
      machines: [{ name: null, layout: "ready" }],
    };

    controller.toggleSplitExpand("tab-single-agent");
    controller.toggleSplitExpand("tab-with-mod");

    const vm = controller.sync(snapshot);
    const ws = vm.machines[0].nodes[0].children[0];
    const byTab = new Map(ws.sessions.map((s) => [s.tabId, s]));

    const singleAgent = byTab.get("tab-single-agent");
    assert.equal(singleAgent.expandableSplit, false);
    assert.equal(singleAgent.splitExpanded, false);
    assert.equal(singleAgent.splitLabel, null);
    assert.equal(singleAgent.childTerminals.list.length, 1);
    assert.equal(singleAgent.childTerminals.list[0].title, "Review helper");
    assert.equal(singleAgent.childTerminals.list[0].workspaceKey, ws.key);
    assert.equal(singleAgent.childTerminals.list[0].tabId, "tab-single-agent");
    assert.equal(singleAgent.childTerminals.list[0].terminal, "t-sub-1");

    const singleShell = byTab.get("tab-single-shell");
    assert.equal(singleShell.expandableSplit, false);
    assert.equal(singleShell.splitLabel, null);

    // 1 terminal + 1 mod pane -> only 1 live terminal Split Pane, not expandable
    const withMod = byTab.get("tab-with-mod");
    assert.equal(withMod.splitPanes.length, 1);
    assert.equal(withMod.expandableSplit, false);
    assert.equal(withMod.splitExpanded, false);

    // Mixed multi-pane session expands both Split Panes AND keeps its Child Terminal tree, nested
    // under the Split Pane that spawned it rather than on the Session row.
    const mixedSub = byTab.get("tab-mixed-sub");
    assert.equal(mixedSub.expandableSplit, true);
    assert.equal(mixedSub.splitExpanded, true);
    assert.equal(mixedSub.splitPanes.length, 2);
    assert.equal(mixedSub.childTerminals.count, 0);
    const parentPane = mixedSub.splitPanes.find((p) => p.terminal === "t-x1");
    assert.equal(parentPane.childTerminals.list.length, 1);
    assert.equal(parentPane.childTerminals.list[0].title, "Migration helper");
    assert.equal(parentPane.childTerminals.list[0].workspaceKey, ws.key);

    // Shrinking tab-mixed-sub down to 1 pane collapses it cleanly
    const shrunk = {
      ...snapshot,
      spaces: [
        makeSpace({
          id: "sp-1",
          name: "api",
          folder: "/Users/alice/Projects/api",
          active: true,
          tabs: [
            { id: "tab-mixed-sub", index: 4, name: "Claude Code", named: false, active: true, status: "working", panes: 1, changed_at: 161_000 },
          ],
        }),
      ],
      panes: [snapshot.panes[4]],
      agents: [snapshot.agents[1]],
    };
    const shrunkSession = controller.sync(shrunk).machines[0].nodes[0].children[0].sessions[0];
    assert.equal(shrunkSession.expandableSplit, false);
    assert.equal(shrunkSession.splitExpanded, false);
    assert.equal(shrunkSession.splitLabel, null);
  });

  it("focuses and closes individual agent or plain-shell Split Panes without closing sibling panes or the parent Session", () => {
    const { host, calls } = makeHost();
    const controller = createArborController(host);

    const claude = makeProgram("claude", "Claude Code", true);
    const zsh = makeProgram("zsh", "zsh", false);

    const snapshot = {
      home: "/Users/alice",
      now: 180_000,
      spaces: [
        makeSpace({
          id: "vps/sp-9",
          name: "ops",
          folder: "/srv/ops",
          machine: "vps",
          active: true,
          tabs: [
            {
              id: "vps/tab-9",
              index: 1,
              name: "Claude Code",
              named: false,
              active: true,
              status: "done",
              panes: 2,
              changed_at: 175_000,
            },
          ],
        }),
      ],
      panes: [
        {
          pane: "vps/p-1",
          terminal: "vps/t-1",
          tab: "vps/tab-9",
          title: "Deploy check",
          cwd: "/srv/ops",
          status: "done",
          program: claude,
          focused: true,
        },
        {
          pane: "vps/p-2",
          terminal: "vps/t-2",
          tab: "vps/tab-9",
          title: "tail -f app.log",
          cwd: "/srv/ops",
          status: null,
          program: zsh,
          focused: false,
        },
      ],
      agents: [
        {
          address: "vps/t-1",
          pane: "vps/p-1",
          space: "vps/sp-9",
          tab: "vps/tab-9",
          status: "done",
          program: claude,
          title: "Deploy check",
          seq: 5,
          focused: true,
        },
      ],
      machines: [
        { name: null, layout: "ready" },
        { name: "vps", layout: "ready" },
      ],
      remoteMachines: [{ name: "vps", state: "connected", temporary: false }],
    };

    // Remote multi-pane Session defaults to expanded out of the box
    const vm = controller.sync(snapshot);
    const remoteMachine = vm.machines.find((m) => m.id === "vps");
    const ws = remoteMachine.nodes[0].kind === "directory-group"
      ? remoteMachine.nodes[0].children[0]
      : remoteMachine.nodes[0];
    const session = ws.sessions[0];

    assert.equal(session.expandableSplit, true);
    assert.equal(session.splitExpanded, true);
    assert.equal(session.splitPanes.length, 2);

    const [agentPane, shellPane] = session.splitPanes;
    assert.equal(agentPane.machine, "vps");
    assert.equal(shellPane.machine, "vps");
    assert.equal(shellPane.workspaceKey, ws.key);
    assert.equal(shellPane.title, "tail -f app.log");

    // Click plain-shell Split Pane -> focuses only that pane
    controller.focusSession(shellPane);
    assert.deepEqual(calls.run.at(-1), { cmd: "pane.focus", args: { pane: "vps/p-2" } });

    // Click coding-agent Split Pane -> focuses only that pane
    controller.focusSession(agentPane);
    assert.deepEqual(calls.run.at(-1), { cmd: "pane.focus", args: { pane: "vps/p-1" } });

    // Click hover close on plain-shell Split Pane -> closes only that pane via pane.close
    assert.equal(controller.closeSplitPane(shellPane), true);
    assert.deepEqual(calls.run.at(-1), { cmd: "pane.close", args: { pane: "vps/p-2" } });

    // Legacy alias closeSplitAgent also closes any Split Pane cleanly
    assert.equal(controller.closeSplitAgent(agentPane), true);
    assert.deepEqual(calls.run.at(-1), { cmd: "pane.close", args: { pane: "vps/p-1" } });

    // Missing paneId returns false and dispatches nothing
    const runCountBefore = calls.run.length;
    assert.equal(controller.closeSplitPane({}), false);
    assert.equal(calls.run.length, runCountBefore);
  });

  it("renders expanded Split Pane rows from session.splitPanes in arbor-sidebar/session-rows.js with focus and close wiring", () => {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const mainJs = fs.readFileSync(
      path.resolve(here, "..", "mods", "arbor-sidebar", "main.js"),
      "utf8",
    );
    const sessionRowsJs = fs.readFileSync(
      path.resolve(here, "..", "mods", "arbor-sidebar", "session-rows.js"),
      "utf8",
    );

    assert.match(mainJs, /renderSessionRows\(/);
    assert.match(sessionRowsJs, /session\.splitPanes/);
    assert.match(sessionRowsJs, /arbor-split-pane-/);
    assert.match(sessionRowsJs, /controller\.closeSplitPane\(pane\)/);
    assert.match(sessionRowsJs, /clickOrRename\(ctx,\s*pane,/);
    assert.match(sessionRowsJs, /ctx\.controller\.focusSession\(target\)/);
  });
});

describe("Arbor Split Panes — bare 2-slot hover [↗] Detach + [×] Close and controller.detachSplitPane", () => {
  it("projects bare hover [detach] + guarded [close] while preserving live status, and unguarded [close] on idle", () => {
    const workingPane = { status: "working", paneId: "p-1", terminal: "t-1", paneCount: 2 };
    const idlePane = { status: "idle", paneId: "p-2", terminal: "t-2", paneCount: 2 };
    const opts = { pinnable: false, closable: true, detachable: true };

    assert.deepEqual(sessionTrailingSlots(workingPane, { ...opts, hovered: false }), {
      pin: null,
      status: { kind: "status", status: "working" },
    });
    assert.deepEqual(sessionTrailingSlots(idlePane, { ...opts, hovered: false }), {
      pin: null,
      status: null,
    });
    assert.deepEqual(sessionTrailingSlots(workingPane, { ...opts, hovered: true }), {
      pin: { kind: "detach" },
      status: { kind: "status", status: "working" },
      close: { kind: "close", guarded: true },
    });
    assert.deepEqual(sessionTrailingSlots(idlePane, { ...opts, hovered: true }), {
      pin: { kind: "detach" },
      status: { kind: "close" },
    });
  });

  it("detaches local and remote Split Panes via controller.detachSplitPane through the sidebar Drag Runtime with exact focus preservation", async () => {
    const runCalls = [];
    const sharedMap = new Map();
    let spacesState = [
      {
        id: "sp-local",
        name: "api",
        folder: "/Users/alice/Projects/api",
        machine: null,
        active: true,
        tabs: [{ id: "tab-1", name: "1", named: false, active: true, panes: 2 }],
      },
      {
        id: "vps/sp-ops",
        name: "ops",
        folder: "/srv/ops",
        machine: "vps",
        active: false,
        tabs: [{ id: "vps/tab-9", name: "1", named: false, active: true, panes: 2 }],
      },
    ];
    let panesState = [
      { pane: "p-1", tab: "tab-1", terminal: "t-1", cwd: "/Users/alice/Projects/api", title: "Claude", focused: true },
      { pane: "p-2", tab: "tab-1", terminal: "t-2", cwd: "/Users/alice/Projects/api", title: "zsh", focused: false },
      { pane: "vps/p-1", tab: "vps/tab-9", terminal: "vps/t-1", cwd: "/srv/ops", title: "Remote Claude", focused: false },
      { pane: "vps/p-2", tab: "vps/tab-9", terminal: "vps/t-2", cwd: "/srv/ops", title: "Remote Shell", focused: false },
    ];
    let focusedSpaceId = "sp-local";
    let focusedTabId = "tab-1";
    let focusedPaneId = "p-1";
    let seq = 1;

    const host = {
      spaces: () => spacesState,
      panes: () => panesState,
      focused: () => ({ space: focusedSpaceId, tab: focusedTabId, pane: focusedPaneId }),
      shared: (k) => sharedMap.get(k),
      setShared: (k, v) => sharedMap.set(k, v),
      setAgentOrder: () => {},
      run(cmd, args) {
        runCalls.push({ cmd, args });
        if (cmd === "space.select") {
          focusedSpaceId = args.id;
          spacesState = spacesState.map((sp) => ({ ...sp, active: sp.id === args.id }));
        } else if (cmd === "terminal.park") {
          panesState = panesState.filter((p) => p.terminal !== args.terminal);
        } else if (cmd === "terminal.keep" && args.place === "tab") {
          seq += 1;
          const activeSp = spacesState.find((sp) => sp.active) ?? spacesState[0];
          const prefix = activeSp.machine ? `${activeSp.machine}/` : "";
          const newTabId = `${prefix}tab-new-${seq}`;
          const newPaneId = `${prefix}p-new-${seq}`;
          activeSp.tabs.push({ id: newTabId, name: args.terminal, named: true, active: true, panes: 1 });
          focusedSpaceId = activeSp.id;
          focusedTabId = newTabId;
          focusedPaneId = newPaneId;
          panesState = panesState.map((p) => ({ ...p, focused: false })).concat({
            pane: newPaneId,
            tab: newTabId,
            terminal: args.terminal,
            cwd: activeSp.folder,
            title: "Detached",
            focused: true,
          });
        } else if (cmd === "tab.select") {
          focusedTabId = args.id;
          for (const sp of spacesState) {
            if (sp.tabs.some((tb) => tb.id === args.id)) {
              sp.tabs = sp.tabs.map((tb) => ({ ...tb, active: tb.id === args.id }));
            }
          }
        } else if (cmd === "pane.focus") {
          const hit = panesState.find((p) => p.pane === args.pane);
          if (hit) {
            focusedPaneId = hit.pane;
            focusedTabId = hit.tab;
            panesState = panesState.map((p) => ({ ...p, focused: p.pane === hit.pane }));
          }
        }
      },
    };

    const controller = createArborController(host);
    const runtime = createDragRuntime({ region: "sidebar", herdr: host, root: {} });

    // 1. Unfocused remote Split Pane -> detaches in vps/sp-ops and restores local sp-local / tab-1 / p-1
    const remoteRes = await controller.detachSplitPane(
      {
        kind: "split-pane",
        paneId: "vps/p-2",
        tabId: "vps/tab-9",
        spaceId: "vps/sp-ops",
        terminal: "vps/t-2",
        workspaceKey: "vps:/srv/ops",
        machine: "vps",
        cwd: "/srv/ops",
        title: "Remote Shell",
        paneCount: 2,
      },
      { runtime, sleep: async () => {} },
    );
    assert.equal(remoteRes.outcome, "detach-sidebar");
    assert.equal(remoteRes.wasDraggedPaneFocused, false);
    assert.deepEqual(host.focused(), { space: "sp-local", tab: "tab-1", pane: "p-1" });
    assert.ok(spacesState[1].tabs.some((t) => t.id === remoteRes.newTabId));

    // 2. Focused local Split Pane -> follows focus into new standalone Session
    runCalls.length = 0;
    const focusedRes = await controller.detachSplitPane(
      {
        kind: "split-pane",
        paneId: "p-1",
        tabId: "tab-1",
        spaceId: "sp-local",
        terminal: "t-1",
        workspaceKey: "local:/Users/alice/Projects/api",
        machine: null,
        cwd: "/Users/alice/Projects/api",
        title: "Claude",
        paneCount: 2,
      },
      { runtime, sleep: async () => {} },
    );
    assert.equal(focusedRes.outcome, "detach-sidebar");
    assert.equal(focusedRes.wasDraggedPaneFocused, true);
    assert.deepEqual(host.focused(), {
      space: "sp-local",
      tab: focusedRes.newTabId,
      pane: focusedRes.newPaneId,
    });

    // 3. Single-pane / invalid target cancels cleanly
    runCalls.length = 0;
    const cancelled = await controller.detachSplitPane(
      { kind: "split-pane", paneId: "p-2", tabId: "tab-1", terminal: "t-2", paneCount: 1 },
      { runtime, sleep: async () => {} },
    );
    assert.equal(cancelled.outcome, "cancelled");
    assert.equal(runCalls.length, 0);

    // 4. Without the view's Drag Runtime nothing runs the drop: no commands, no payload.
    runCalls.length = 0;
    const orphan = await controller.detachSplitPane(
      { kind: "split-pane", paneId: "vps/p-1", tabId: "vps/tab-9", spaceId: "vps/sp-ops", terminal: "vps/t-1", paneCount: 2 },
      { sleep: async () => {} },
    );
    assert.deepEqual(orphan, { outcome: "cancelled", reason: "no-drag-runtime" });
    assert.equal(runCalls.length, 0);
    assert.equal(sharedMap.get(DRAG_COMMIT_KEY), undefined, "a button detach never hands off");
  });

  it("wires hover [↗] Detach + [×] Close in session-rows.js and keeps Detach out of the context menu within the 800-line view cap", async () => {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const rowsJs = readSessionRowViews();
    const menuJs = fs.readFileSync(
      path.resolve(here, "..", "mods", "arbor-sidebar", "session-menu-view.js"),
      "utf8",
    );
    const overlaysJs = fs.readFileSync(
      path.resolve(here, "..", "mods", "arbor-sidebar", "overlays.js"),
      "utf8",
    );

    assert.match(rowsJs, /detachable/);
    assert.match(rowsJs, /orderedTrailingSlots\(slots\)/);
    assert.match(rowsJs, /cell\.kind === "detach"/);
    assert.match(rowsJs, /cell\.kind === "close"/);
    assert.match(rowsJs, /renderTreeConnectorCell\(t, isLast \? "└" : "├"\)/);
    assert.match(rowsJs, /arbor-split-detach-/);
    assert.match(rowsJs, /tr\("drag\.action\.detachRecent"\)/);
    assert.match(rowsJs, /controller\.detachSplitPane\(/);
    assert.match(menuJs, /arbor-session-menu-close/);
    assert.equal(/arbor-session-menu-detach/.test(menuJs), false, "the hover slot owns Detach");
    const { sessionMenuTarget } = await import("../mods/arbor-sidebar/core/session-menu.js");
    assert.equal(sessionMenuTarget({ kind: "split-pane", paneCount: 2 }).paneCount, 2);
    assert.match(overlaysJs, /spaces:\s*\(\)\s*=>/);
    assert.match(overlaysJs, /panes:\s*\(\)\s*=>/);
    assert.match(overlaysJs, /focused:\s*\(\)\s*=>/);

    for (const [name, src] of [
      ...readSessionRowViewFiles(),
      ["session-menu-view.js", menuJs],
      ["overlays.js", overlaysJs],
    ]) {
      assert.ok(src.split("\n").length <= 800, `${name} must stay <= 800 lines`);
    }
  });
});
