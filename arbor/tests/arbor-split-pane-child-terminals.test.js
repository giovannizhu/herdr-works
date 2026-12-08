// Child Terminals nest under the Split Pane that spawned them. Tested at the
// controller view-model seam with a fake host whose terminals carry `parent` lineage.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createArborController } from "../mods/arbor-sidebar/core/controller.js";
import { sessionChildRows, sessionTrailingSlots } from "../mods/arbor-sidebar/core/session-row.js";
import { readSessionRowViewFiles, readSessionRowViews } from "./support/session-row-views.js";

function makeHost({ layoutOptions = {} } = {}) {
  const calls = { run: [], agentOrders: [], shared: new Map(), storage: new Map() };
  const host = {
    run(cmd, args) {
      calls.run.push({ cmd, args });
    },
    setAgentOrder(order) {
      calls.agentOrders.push(order);
    },
    shared: (key) => calls.shared.get(key),
    setShared: (key, value) => calls.shared.set(key, value),
    readStorage: (key) => calls.storage.get(key),
    writeStorage: (key, value) => calls.storage.set(key, value),
    layoutOptions: () => layoutOptions,
  };
  return { host, calls };
}

function makeProgram(key, name, agent = false) {
  return { key, name, icon: `icons/${key}.svg`, tint: true, tile: null, color: null, shell: !agent, agent };
}

const claude = makeProgram("claude", "Claude Code", true);
const codex = makeProgram("codex", "Codex", true);
const zsh = makeProgram("zsh", "zsh", false);

// A 3-pane Session: lead Claude pane p-a (t-a), shells p-b (t-b) and p-c (t-c).
// t-a spawned c1; t-b spawned c2 (which spawned grandchild c2g) and c3; t-c spawned nothing.
function splitSnapshot({ machine = null, terminalOverrides = {}, extraTerminals = [] } = {}) {
  const term = (address, parent, status, name, program = zsh) => ({
    address,
    parent,
    state: "running",
    status,
    name,
    title: name,
    program,
    ...(terminalOverrides[address] ?? {}),
  });
  return {
    home: "/Users/alice",
    now: 200_000,
    spaces: [
      {
        id: "sp-1",
        index: 1,
        name: "api",
        named: false,
        folder: "/Users/alice/Projects/api",
        machine,
        branch: null,
        active: true,
        status: null,
        tabs: [{ id: "tab-1", index: 1, name: "Claude Code", named: false, active: true, status: "working", panes: 3, changed_at: 199_000 }],
      },
    ],
    panes: [
      { pane: "p-a", terminal: "t-a", tab: "tab-1", title: "Lead", cwd: "/Users/alice/Projects/api", status: "working", program: claude, focused: true },
      { pane: "p-b", terminal: "t-b", tab: "tab-1", title: "~/Projects/api", cwd: "/Users/alice/Projects/api", status: null, program: zsh, focused: false },
      { pane: "p-c", terminal: "t-c", tab: "tab-1", title: "~/Projects/api", cwd: "/Users/alice/Projects/api", status: null, program: zsh, focused: false },
    ],
    agents: [
      { address: "t-a", pane: "p-a", space: "sp-1", tab: "tab-1", status: "working", program: claude, title: "Lead", seq: 3, focused: true },
    ],
    terminals: [
      term("t-a", null, "working", null, claude),
      term("t-b", null, null, null),
      term("t-c", null, null, null),
      term("c1", "t-a", "working", "lead-helper", codex),
      term("c2", "t-b", "working", "b-helper", claude),
      term("c2g", "c2", "working", "b-grandchild", codex),
      term("c3", "t-b", "idle", "b-shell"),
      ...extraTerminals,
    ],
    machines: [{ name: machine, layout: "ready" }],
  };
}

// The same Session on remote machine `m`: every Herdr id carries the `m/` prefix.
function remoteSplitSnapshot(m) {
  const snap = splitSnapshot({ machine: m });
  const pre = (id) => (id ? `${m}/${id}` : id);
  snap.spaces = snap.spaces.map((sp) => ({
    ...sp,
    id: pre(sp.id),
    folder: "/srv/api",
    tabs: sp.tabs.map((tab) => ({ ...tab, id: pre(tab.id) })),
  }));
  snap.panes = snap.panes.map((p) => ({ ...p, pane: pre(p.pane), terminal: pre(p.terminal), tab: pre(p.tab), cwd: "/srv/api" }));
  snap.agents = snap.agents.map((a) => ({ ...a, address: pre(a.address), pane: pre(a.pane), space: pre(a.space), tab: pre(a.tab) }));
  snap.terminals = snap.terminals.map((t) => ({ ...t, address: pre(t.address), parent: pre(t.parent) }));
  snap.machines = [{ name: null, layout: "ready" }, { name: m, layout: "ready" }];
  snap.remoteMachines = [{ name: m, state: "connected", temporary: false }];
  return snap;
}

const sessionOf = (vm) => vm.machines[0].nodes[0].children[0].sessions[0];
const paneByTerminal = (session, terminal) => session.splitPanes.find((p) => p.terminal === terminal);
const shape = (subs) => subs.map((s) => [s.address, s.lines.join("")]);

describe("Arbor Split Pane Child Terminals — nest under the spawning Split Pane", () => {
  it("nests each Child Terminal under the Split Pane that started it, grandchildren included, with per-pane counts", () => {
    const { host } = makeHost();
    const controller = createArborController(host);
    const session = sessionOf(controller.sync(splitSnapshot()));

    assert.equal(session.splitExpanded, true);
    assert.deepEqual(session.splitPanes.map((p) => p.terminal), ["t-a", "t-b", "t-c"]);

    const lead = paneByTerminal(session, "t-a");
    assert.deepEqual(shape(lead.childTerminals.list), [["c1", "└"]]);
    assert.equal(lead.childTerminals.count, 1);

    const b = paneByTerminal(session, "t-b");
    assert.deepEqual(shape(b.childTerminals.list), [
      ["c2", "├"],
      ["c2g", "│└"],
      ["c3", "└"],
    ]);
    assert.equal(b.childTerminals.count, 3);
    assert.equal(b.childTerminals.topStatus, "working");
    assert.equal(b.childTerminals.list[0].workspaceKey, session.workspaceKey);
    assert.equal(b.childTerminals.list[0].tabId, "tab-1");
    assert.equal(b.childTerminals.list[0].terminal, "c2");

    const c = paneByTerminal(session, "t-c");
    assert.equal(c.childTerminals.count, 0);
    assert.deepEqual(c.childTerminals.list, []);

    // The Session row carries no child count while its split is expanded.
    assert.equal(session.childTerminals.count, 0);
    assert.deepEqual(session.childTerminals.list, []);
  });

  it("lists every Child Terminal flat under the Session row with the total when the split is folded", () => {
    const { host } = makeHost();
    const controller = createArborController(host);
    controller.toggleSplitExpand("tab-1");
    const session = sessionOf(controller.sync(splitSnapshot()));

    assert.equal(session.splitExpanded, false);
    assert.equal(session.childTerminals.count, 4);
    assert.deepEqual(session.childTerminals.list.map((s) => s.address), ["c1", "c2", "c2g", "c3"]);
    assert.equal(session.childTerminals.folded, false);
    for (const pane of session.splitPanes) assert.equal(pane.childTerminals?.count ?? 0, 0);
  });

  it("keeps a single-pane Session's Child Terminals nested directly under the Session", () => {
    const { host } = makeHost();
    const controller = createArborController(host);
    const snap = splitSnapshot();
    snap.spaces[0].tabs[0].panes = 1;
    snap.panes = snap.panes.slice(0, 1);
    const session = sessionOf(controller.sync(snap));

    assert.equal(session.expandableSplit, false);
    assert.equal(session.childTerminals.count, 1);
    assert.deepEqual(shape(session.childTerminals.list), [["c1", "└"]]);
  });

  it("never lists a sibling Split Pane as another pane's Child Terminal", () => {
    const { host } = makeHost();
    const controller = createArborController(host);
    // t-c was spawned by t-a and then placed in this Session's layout as a Split Pane.
    const session = sessionOf(controller.sync(splitSnapshot({ terminalOverrides: { "t-c": { parent: "t-a" } } })));

    assert.deepEqual(shape(paneByTerminal(session, "t-a").childTerminals.list), [["c1", "└"]]);
  });

  it("folds each Split Pane's Child Terminals independently and remembers the choice", () => {
    const { host } = makeHost();
    const controller = createArborController(host);
    controller.sync(splitSnapshot());

    controller.togglePaneChildTerminals("t-b");
    let session = sessionOf(controller.sync(splitSnapshot()));
    assert.equal(paneByTerminal(session, "t-b").childTerminals.folded, true);
    assert.equal(paneByTerminal(session, "t-a").childTerminals.folded, false);
    assert.equal(session.childTerminals.folded, false);

    // A fresh controller on the same storage restores the pane fold.
    const reborn = createArborController(host);
    session = sessionOf(reborn.sync(splitSnapshot()));
    assert.equal(paneByTerminal(session, "t-b").childTerminals.folded, true);
    assert.equal(paneByTerminal(session, "t-a").childTerminals.folded, false);

    reborn.togglePaneChildTerminals("t-b");
    session = sessionOf(reborn.sync(splitSnapshot()));
    assert.equal(paneByTerminal(session, "t-b").childTerminals.folded, false);
  });

  it("never drops a Child Terminal when the split expands: every one lists under a pane or the Session", () => {
    // Invariant across lineage shapes: the expanded split places exactly the Child Terminals the
    // folded split lists, so none vanishes when its root terminal has no Split Pane row of its own.
    const variants = {
      base: () => splitSnapshot(),
      siblingPaneSpawnedByLead: () => splitSnapshot({ terminalOverrides: { "t-c": { parent: "t-a" } } }),
      childOfAgentAddress: () => {
        const snap = splitSnapshot({ extraTerminals: [{ address: "c4", parent: "agent-a", state: "running", status: "idle", name: "agent-child", title: "agent-child", program: zsh }] });
        snap.agents[0] = { ...snap.agents[0], address: "agent-a" };
        return snap;
      },
    };
    for (const [name, make] of Object.entries(variants)) {
      const expandedCtl = createArborController(makeHost().host);
      const expanded = sessionOf(expandedCtl.sync(make()));
      const foldedCtl = createArborController(makeHost().host);
      foldedCtl.toggleSplitExpand("tab-1");
      const folded = sessionOf(foldedCtl.sync(make()));
      const placed = [...expanded.childTerminals.list, ...expanded.splitPanes.flatMap((p) => p.childTerminals?.list ?? [])].map((s) => s.address);
      assert.deepEqual(placed.sort(), folded.childTerminals.list.map((s) => s.address).sort(), name);
    }
  });

  it("forgets the fold of a Split Pane whose terminal is gone, once the snapshot is loaded", () => {
    const { host, calls } = makeHost();
    const controller = createArborController(host);
    controller.togglePaneChildTerminals("t-b");
    controller.togglePaneChildTerminals("t-c");
    controller.togglePaneChildTerminals("t-c");
    const stored = () => [
      ...(calls.storage.get("arbor.collapsedPaneChildTerminals") ?? []),
      ...(calls.storage.get("arbor.expandedPaneChildTerminals") ?? []),
    ];
    assert.deepEqual(stored().sort(), ["t-b", "t-c"]);

    // Cold start: no terminals yet, or the local layout still loading, prunes nothing.
    controller.sync({ ...splitSnapshot(), terminals: [] });
    const loading = splitSnapshot();
    loading.terminals = loading.terminals.filter((t) => t.address !== "t-b");
    loading.machines = [{ name: null, layout: "loading" }];
    controller.sync(loading);
    assert.deepEqual(stored().sort(), ["t-b", "t-c"]);

    const closed = splitSnapshot();
    closed.terminals = closed.terminals.filter((t) => t.address !== "t-b" && t.address !== "t-c");
    controller.sync(closed);
    assert.deepEqual(stored(), []);
  });

  it("keeps a remote Split Pane's fold while its machine is not ready", () => {
    const { host, calls } = makeHost();
    const controller = createArborController(host);
    controller.togglePaneChildTerminals("vps/t-b");
    const snap = splitSnapshot();
    snap.machines = [{ name: null, layout: "ready" }, { name: "vps", layout: "loading" }];
    controller.sync(snap);
    assert.deepEqual(calls.storage.get("arbor.collapsedPaneChildTerminals"), ["vps/t-b"]);
  });

  it("follows the childTerminalsDefault setting until the user toggles a pane", () => {
    const { host } = makeHost({ layoutOptions: { child_terminals: "folded" } });
    const controller = createArborController(host);
    let session = sessionOf(controller.sync(splitSnapshot()));
    assert.equal(paneByTerminal(session, "t-a").childTerminals.folded, true);
    assert.equal(paneByTerminal(session, "t-b").childTerminals.folded, true);

    controller.togglePaneChildTerminals("t-a");
    session = sessionOf(controller.sync(splitSnapshot()));
    assert.equal(paneByTerminal(session, "t-a").childTerminals.folded, false);
    assert.equal(paneByTerminal(session, "t-b").childTerminals.folded, true);
  });

  it("forces open only the pane whose descendant is blocked", () => {
    const { host } = makeHost();
    const controller = createArborController(host);
    controller.togglePaneChildTerminals("t-a");
    controller.togglePaneChildTerminals("t-b");
    const session = sessionOf(
      controller.sync(splitSnapshot({ terminalOverrides: { c2g: { status: "blocked" } } })),
    );
    const b = paneByTerminal(session, "t-b");
    assert.equal(b.childTerminals.folded, false);
    assert.equal(b.childTerminals.topStatus, "blocked");
    assert.equal(paneByTerminal(session, "t-a").childTerminals.folded, true);
  });

  it("keeps a detached Split Pane's Child Terminals beneath it in its own Session", () => {
    const { host } = makeHost();
    const controller = createArborController(host);
    const snap = splitSnapshot();
    // p-b detached into its own tab tab-2; tab-1 keeps p-a and p-c.
    snap.spaces[0].tabs[0].panes = 2;
    snap.spaces[0].tabs.push({ id: "tab-2", index: 2, name: "zsh", named: false, active: false, status: null, panes: 1, changed_at: 199_500 });
    snap.panes[1] = { ...snap.panes[1], tab: "tab-2" };
    const sessions = controller.sync(snap).machines[0].nodes[0].children[0].sessions;
    const detached = sessions.find((s) => s.tabId === "tab-2");
    assert.equal(detached.expandableSplit, false);
    assert.deepEqual(shape(detached.childTerminals.list), [
      ["c2", "├"],
      ["c2g", "│└"],
      ["c3", "└"],
    ]);
    const source = sessions.find((s) => s.tabId === "tab-1");
    assert.deepEqual(shape(paneByTerminal(source, "t-a").childTerminals.list), [["c1", "└"]]);
    assert.equal(paneByTerminal(source, "t-c").childTerminals.count, 0);
  });

  it("keeps a detached Split Pane's fold in its own Session until that Session is toggled", () => {
    const { host } = makeHost();
    const controller = createArborController(host);
    controller.togglePaneChildTerminals("t-b");
    const detachedSnap = () => {
      const snap = splitSnapshot();
      snap.spaces[0].tabs[0].panes = 2;
      snap.spaces[0].tabs.push({ id: "tab-2", index: 2, name: "zsh", named: false, active: false, status: null, panes: 1, changed_at: 199_500 });
      snap.panes[1] = { ...snap.panes[1], tab: "tab-2" };
      return snap;
    };
    const detached = () => controller.sync(detachedSnap()).machines[0].nodes[0].children[0].sessions.find((s) => s.tabId === "tab-2");
    assert.equal(detached().childTerminals.folded, true);
    controller.toggleChildTerminals(detached());
    assert.equal(detached().childTerminals.folded, false);
  });

  it("orders agent navigation the way the rows render, skipping paneless Child Terminals", () => {
    const { host, calls } = makeHost();
    const controller = createArborController(host);
    // c1 and c2g run headless (no pane: Herdr's next/previous agent cannot land on them); c2 was
    // promoted into a pane elsewhere.
    const withChildAgents = () => {
      const snap = splitSnapshot();
      snap.panes.push({ pane: "p-x", terminal: "c2", tab: "tab-9", title: "b-helper", cwd: "/Users/alice/Projects/api", status: "working", program: claude, focused: false });
      snap.agents.push(
        { address: "c1", pane: null, space: "sp-1", tab: null, status: "working", program: codex, title: "lead-helper", seq: 4, focused: false },
        { address: "c2", pane: "p-x", space: "sp-1", tab: "tab-9", status: "working", program: claude, title: "b-helper", seq: 6, focused: false },
        { address: "c2g", pane: null, space: "sp-1", tab: null, status: "working", program: codex, title: "b-grandchild", seq: 5, focused: false },
      );
      return snap;
    };

    assert.deepEqual(controller.sync(withChildAgents()).agentOrder, ["t-a", "c2"]);
    assert.deepEqual(calls.agentOrders.at(-1), ["t-a", "c2"]);

    controller.togglePaneChildTerminals("t-b");
    assert.deepEqual(controller.sync(withChildAgents()).agentOrder, ["t-a"]);

    // A folded split lists the Session's Child Terminals flat after its lead agent.
    controller.toggleSplitExpand("tab-1");
    assert.deepEqual(controller.sync(withChildAgents()).agentOrder, ["t-a", "c2"]);
  });

  it("nests the Child Terminals of remote-machine Split Panes the same way", () => {
    const { host } = makeHost();
    const controller = createArborController(host);
    const vm = controller.sync(remoteSplitSnapshot("vps"));
    const remote = vm.machines.find((m) => m.id === "vps");
    const ws = remote.nodes[0].kind === "directory-group" ? remote.nodes[0].children[0] : remote.nodes[0];
    const session = ws.sessions[0];
    const b = paneByTerminal(session, "vps/t-b");
    assert.deepEqual(shape(b.childTerminals.list), [
      ["vps/c2", "├"],
      ["vps/c2g", "│└"],
      ["vps/c3", "└"],
    ]);
    assert.equal(b.childTerminals.list[0].machine, "vps");
    assert.equal(session.childTerminals.count, 0);
  });

  it("gives a Split Pane with Child Terminals its own fixed-slot toggle, and none to a pane without", () => {
    const { host } = makeHost();
    const controller = createArborController(host);
    const session = sessionOf(controller.sync(splitSnapshot()));
    const b = paneByTerminal(session, "t-b");
    const c = paneByTerminal(session, "t-c");
    // The pane's toggle rides the shared trailing column, so hover chrome never moves it.
    for (const hovered of [false, true]) {
      assert.equal(sessionTrailingSlots(b, { hovered, pinnable: false, detachable: true }).toggle?.kind, "child-toggle");
      assert.equal(sessionTrailingSlots(c, { hovered, pinnable: false, detachable: true }).toggle, undefined);
    }
    // An expanded split's Session row shows no count of its own.
    assert.equal(sessionTrailingSlots(session, {}).toggle, undefined);
  });

  it("folds exactly the row whose toggle is clicked, Split Pane or Session", () => {
    const { host } = makeHost();
    const controller = createArborController(host);
    let session = sessionOf(controller.sync(splitSnapshot()));
    controller.toggleChildTerminals(paneByTerminal(session, "t-b"));
    session = sessionOf(controller.sync(splitSnapshot()));
    assert.equal(paneByTerminal(session, "t-b").childTerminals.folded, true);
    assert.equal(paneByTerminal(session, "t-a").childTerminals.folded, false);

    controller.toggleSplitExpand("tab-1");
    session = sessionOf(controller.sync(splitSnapshot()));
    assert.equal(session.childTerminals.folded, false);
    controller.toggleChildTerminals(session);
    session = sessionOf(controller.sync(splitSnapshot()));
    assert.equal(session.childTerminals.folded, true);
  });

  it("lays out rows below the Session with each pane's spine running through its children", () => {
    const { host } = makeHost();
    const controller = createArborController(host);
    const plan = (session) =>
      sessionChildRows(session).map((r) => (r.kind === "split-pane" ? `pane ${r.pane.terminal}` : `${r.child.address} ${r.spine}`));

    // A non-last pane's spine runs through its children; the last pane's children hang clear.
    let session = sessionOf(controller.sync(splitSnapshot()));
    assert.deepEqual(plan(session), ["pane t-a", "c1 │", "pane t-b", "c2 │", "c2g │", "c3 │", "pane t-c"]);
    const lastHasKids = splitSnapshot({ extraTerminals: [{ address: "c5", parent: "t-c", state: "running", status: "idle", name: "c-shell", title: "c-shell", program: zsh }] });
    session = sessionOf(controller.sync(lastHasKids));
    assert.deepEqual(plan(session).slice(-2), ["pane t-c", "c5 "]);

    // A folded pane hides its children; a folded split lists them flat with no pane spine.
    controller.togglePaneChildTerminals("t-b");
    session = sessionOf(controller.sync(splitSnapshot()));
    assert.deepEqual(plan(session), ["pane t-a", "c1 │", "pane t-b", "pane t-c"]);
    controller.toggleSplitExpand("tab-1");
    session = sessionOf(controller.sync(splitSnapshot()));
    assert.deepEqual(plan(session), ["c1 null", "c2 null", "c2g null", "c3 null"]);
  });

  it("renders the detach drop banner after every pane and Child Terminal row, within the view line cap", () => {
    const rowsJs = readSessionRowViews();
    // The detach drop banner follows every pane and Child Terminal row.
    const session = rowsJs.slice(rowsJs.indexOf("export function renderSession"));
    assert.ok(session.indexOf("renderChildTerminal(") < session.indexOf("renderSidebarDetachDropBanner("));
    for (const [name, src] of readSessionRowViewFiles()) {
      assert.ok(src.split("\n").length <= 800, `${name} stays within the 800-line view cap`);
    }
  });
});
