import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createArborController } from "../mods/arbor-sidebar/core/controller.js";

function makeHost(overrides = {}) {
  const calls = {
    run: [],
    agentOrders: [],
    shared: new Map(),
    pickFolderResult: null,
  };
  const host = {
    run(cmd, args) {
      calls.run.push({ cmd, args });
    },
    setAgentOrder(ids) {
      calls.agentOrders.push([...ids]);
    },
    shared(key) {
      return calls.shared.get(key);
    },
    setShared(key, value) {
      calls.shared.set(key, value);
    },
    async pickFolder(opts) {
      calls.pickFolderOpts = opts;
      return calls.pickFolderResult;
    },
    ...overrides,
  };
  return { host, calls };
}

function makeSpace({
  id,
  name,
  folder,
  machine = null,
  active = false,
  tabs = [],
}) {
  return {
    id,
    index: 1,
    name,
    named: false,
    folder,
    machine,
    branch: null,
    active,
    status: null,
    tabs,
  };
}

describe("ArborController — path compaction and Directory Groups", () => {
  it("abbreviates $HOME to ~ and compacts single-child intermediate directories into one Directory Group", () => {
    const { host } = makeHost();
    const controller = createArborController(host);

    const vm = controller.project({
      home: "/Users/alice",
      now: 1_700_000_000_000,
      spaces: [
        makeSpace({ id: "sp-1", name: "api", folder: "/Users/alice/Projects/work/enterprise/api" }),
        makeSpace({ id: "sp-2", name: "web", folder: "/Users/alice/Projects/work/enterprise/web" }),
      ],
      panes: [],
      agents: [],
      machines: [{ name: null, layout: "ready" }],
      layout: { id: "root", children: [{ id: "sidebar", size: { px: 272 } }] },
      window: { platform: "macos", visible: true },
    });

    assert.equal(vm.showMachineHeaders, false);
    assert.equal(vm.machines.length, 1);
    const rootNodes = vm.machines[0].nodes;
    assert.equal(rootNodes.length, 1);
    assert.equal(rootNodes[0].kind, "directory-group");
    assert.equal(rootNodes[0].label, "~/Projects/work/enterprise");
    assert.equal(rootNodes[0].depth, 0);
    assert.deepEqual(
      rootNodes[0].children.map((n) => ({ kind: n.kind, name: n.name, depth: n.depth })),
      [
        { kind: "workspace", name: "api", depth: 1 },
        { kind: "workspace", name: "web", depth: 1 },
      ],
    );
  });

  it("splits a compacted Directory Group dynamically when a sibling Workspace is added under an intermediate folder", () => {
    const { host } = makeHost();
    const controller = createArborController(host);

    const vm = controller.project({
      home: "/Users/alice",
      now: 1_700_000_000_000,
      spaces: [
        makeSpace({ id: "sp-1", name: "api", folder: "/Users/alice/Projects/work/enterprise/api" }),
        makeSpace({ id: "sp-2", name: "web", folder: "/Users/alice/Projects/work/enterprise/web" }),
        makeSpace({ id: "sp-3", name: "blog", folder: "/Users/alice/Projects/personal/blog" }),
      ],
      panes: [],
      agents: [],
      machines: [{ name: null, layout: "ready" }],
      layout: { id: "root", children: [{ id: "sidebar", size: { px: 272 } }] },
      window: { platform: "macos", visible: true },
    });

    const rootNodes = vm.machines[0].nodes;
    assert.equal(rootNodes.length, 1);
    const projectsGroup = rootNodes[0];
    assert.equal(projectsGroup.kind, "directory-group");
    assert.equal(projectsGroup.label, "~/Projects");
    assert.equal(projectsGroup.depth, 0);
    assert.equal(projectsGroup.children.length, 2);

    const [personalGroup, workGroup] = projectsGroup.children;
    assert.equal(personalGroup.kind, "directory-group");
    assert.equal(personalGroup.label, "personal");
    assert.equal(personalGroup.depth, 1);
    assert.deepEqual(personalGroup.children.map((n) => n.name), ["blog"]);

    assert.equal(workGroup.kind, "directory-group");
    assert.equal(workGroup.label, "work/enterprise");
    assert.equal(workGroup.depth, 1);
    assert.deepEqual(workGroup.children.map((n) => n.name), ["api", "web"]);
  });

  it("handles home root (~), non-home absolute paths, and partial home prefix non-collisions", () => {
    const { host } = makeHost();
    const controller = createArborController(host);

    const vm = controller.project({
      home: "/Users/alice",
      now: 1_700_000_000_000,
      spaces: [
        makeSpace({ id: "sp-home", name: "~", folder: "/Users/alice" }),
        makeSpace({ id: "sp-etc", name: "nginx", folder: "/etc/nginx" }),
        makeSpace({ id: "sp-other", name: "notes", folder: "/Users/alice2/notes" }),
      ],
      panes: [],
      agents: [],
      machines: [{ name: null, layout: "ready" }],
      layout: { id: "root", children: [{ id: "sidebar", size: { px: 272 } }] },
      window: { platform: "macos", visible: true },
    });

    const rootNodes = vm.machines[0].nodes;
    // Direct root Workspace (~) + compacted absolute Directory Groups (/etc and /Users/alice2)
    assert.equal(rootNodes[0].kind, "workspace");
    assert.equal(rootNodes[0].name, "~");
    assert.equal(rootNodes[0].displayPath, "~");

    const dirGroups = rootNodes.filter((n) => n.kind === "directory-group");
    assert.deepEqual(
      dirGroups.map((g) => ({ label: g.label, children: g.children.map((c) => c.name) })),
      [
        { label: "/etc", children: ["nginx"] },
        { label: "/Users/alice2", children: ["notes"] },
      ],
    );
  });

  it("folds and unfolds a Directory Group when toggled", () => {
    const { host } = makeHost();
    const controller = createArborController(host);
    const snapshot = {
      home: "/Users/alice",
      now: 1_700_000_000_000,
      spaces: [
        makeSpace({ id: "sp-1", name: "api", folder: "/Users/alice/Projects/api" }),
      ],
      panes: [],
      agents: [],
      machines: [{ name: null, layout: "ready" }],
      layout: { id: "root", children: [{ id: "sidebar", size: { px: 272 } }] },
      window: { platform: "macos", visible: true },
    };

    const openVm = controller.project(snapshot);
    const groupKey = openVm.machines[0].nodes[0].key;
    assert.equal(openVm.machines[0].nodes[0].collapsed, false);
    assert.equal(openVm.machines[0].nodes[0].children.length, 1);

    controller.toggleDirectoryGroup(groupKey);
    const closedVm = controller.project(snapshot);
    assert.equal(closedVm.machines[0].nodes[0].collapsed, true);
    assert.equal(closedVm.machines[0].nodes[0].children.length, 0);
    assert.equal(closedVm.machines[0].nodes[0].totalWorkspaces, 1);

    controller.toggleDirectoryGroup(groupKey);
    const reopenedVm = controller.project(snapshot);
    assert.equal(reopenedVm.machines[0].nodes[0].collapsed, false);
    assert.equal(reopenedVm.machines[0].nodes[0].children.length, 1);
  });
});

describe("ArborController — single- vs. multi-machine headers", () => {
  it("hides machine headers when only the local machine exists", () => {
    const { host } = makeHost();
    const controller = createArborController(host);

    const vm = controller.project({
      home: "/Users/alice",
      spaces: [makeSpace({ id: "sp-1", name: "app", folder: "/Users/alice/app" })],
      panes: [],
      agents: [],
      machines: [{ name: null, layout: "ready" }],
      remoteMachines: [],
    });

    assert.equal(vm.showMachineHeaders, false);
    assert.equal(vm.machines.length, 1);
    assert.equal(vm.machines[0].id, null);
    assert.equal(vm.machines[0].label, "This computer");
  });

  it("shows collapsible This computer + remote machine headers with connection/login/offline states", () => {
    const { host } = makeHost();
    const controller = createArborController(host);

    const snapshot = {
      home: "/Users/alice",
      spaces: [
        makeSpace({ id: "sp-local", name: "kit", folder: "/Users/alice/Projects/kit", machine: null }),
        makeSpace({ id: "sp-remote", name: "api", folder: "/srv/apps/api", machine: "build-box" }),
      ],
      panes: [],
      agents: [],
      machines: [
        { name: null, layout: "ready" },
        { name: "build-box", layout: "ready" },
        { name: "gpu-node", layout: "unavailable" },
      ],
      remoteMachines: [
        { name: "build-box", state: "connected", temporary: false },
        { name: "gpu-node", state: "needs_login", temporary: false },
        { name: "staging-box", state: "connecting", temporary: false },
        { name: "sleepy-box", state: "unreachable", temporary: false },
        { name: "ephemeral-1", state: "connected", temporary: true },
      ],
    };

    const vm = controller.project(snapshot);
    assert.equal(vm.showMachineHeaders, true);
    assert.deepEqual(
      vm.machines.map((m) => ({
        id: m.id,
        label: m.label,
        state: m.state,
        loginCommand: m.loginCommand,
      })),
      [
        { id: null, label: "This computer", state: "connected", loginCommand: null },
        { id: "build-box", label: "build-box", state: "connected", loginCommand: null },
        { id: "gpu-node", label: "gpu-node", state: "needs_login", loginCommand: "hc machine login gpu-node" },
        { id: "sleepy-box", label: "sleepy-box", state: "unreachable", loginCommand: null },
        { id: "staging-box", label: "staging-box", state: "connecting", loginCommand: null },
      ],
    );

    // Local and remote directory trees stay isolated per machine
    assert.equal(vm.machines[0].nodes[0].label, "~/Projects");
    assert.equal(vm.machines[1].nodes[0].label, "/srv/apps");

    // Collapsing a machine hides its tree nodes
    controller.toggleMachine("build-box");
    const collapsedVm = controller.project(snapshot);
    const buildBox = collapsedVm.machines.find((m) => m.id === "build-box");
    assert.equal(buildBox.collapsed, true);
    assert.equal(buildBox.nodes.length, 0);
  });
});

function makeProgram(key, name, agent = true) {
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

describe("ArborController — Sessions, splits, stable sorting, and setAgentOrder", () => {
  it("projects tab-scoped Sessions with cleaned live titles, plain terminals, and expandable ◫N multi-agent splits", () => {
    const { host, calls } = makeHost();
    const controller = createArborController(host);

    const claude = makeProgram("claude", "Claude Code", true);
    const codex = makeProgram("codex", "Codex", true);
    const zsh = makeProgram("zsh", "zsh", false);

    const snapshot = {
      home: "/Users/alice",
      now: 100_000,
      spaces: [
        makeSpace({
          id: "sp-1",
          name: "api",
          folder: "/Users/alice/Projects/api",
          active: true,
          tabs: [
            { id: "tab-1", index: 1, name: "Claude Code", named: false, active: true, status: "working", panes: 2, changed_at: 95_000 },
            { id: "tab-2", index: 2, name: "zsh", named: false, active: false, status: null, panes: 1, changed_at: 90_000 },
          ],
        }),
      ],
      panes: [
        { pane: "p-1", terminal: "t1", tab: "tab-1", title: "⠋ - Refactor auth middleware", cwd: "/Users/alice/Projects/api", status: "working", program: claude, focused: true },
        { pane: "p-2", terminal: "t2", tab: "tab-1", title: "[ ! ] Review SQL migration", cwd: "/Users/alice/Projects/api", status: "blocked", program: codex, focused: false },
        { pane: "p-3", terminal: "t3", tab: "tab-2", title: "~/Projects/api", cwd: "/Users/alice/Projects/api", status: null, program: zsh, focused: false },
      ],
      agents: [
        { address: "t1", pane: "p-1", space: "sp-1", tab: "tab-1", status: "working", program: claude, title: "⠋ - Refactor auth middleware", seq: 2, focused: true },
        { address: "t2", pane: "p-2", space: "sp-1", tab: "tab-1", status: "blocked", program: codex, title: "[ ! ] Review SQL migration", seq: 3, focused: false },
      ],
      machines: [{ name: null, layout: "ready" }],
    };

    const vm = controller.sync(snapshot);
    const ws = vm.machines[0].nodes[0].children[0];
    assert.equal(ws.sessions.length, 2);

    const splitSession = ws.sessions[0];
    assert.equal(splitSession.tabId, "tab-1");
    // Most urgent agent in split (blocked t2) leads, cleaned of "[ ! ] " prefix
    assert.equal(splitSession.title, "Review SQL migration");
    assert.equal(splitSession.status, "blocked");
    assert.equal(splitSession.paneCount, 2);
    assert.equal(splitSession.splitLabel, "◫2");
    assert.equal(splitSession.expandableSplit, true);
    assert.equal(splitSession.splitExpanded, true);
    assert.equal(splitSession.splitAgents.length, 2);

    const shellSession = ws.sessions[1];
    assert.equal(shellSession.tabId, "tab-2");
    assert.equal(shellSession.isAgent, false);
    assert.equal(shellSession.title, "zsh");
    assert.equal(shellSession.status, "idle");
    assert.equal(shellSession.splitLabel, null);

    // Default-expanded multi-agent split surfaces each agent in order in setAgentOrder
    assert.deepEqual(
      splitSession.splitAgents.map((a) => ({ address: a.address, title: a.title, status: a.status })),
      [
        { address: "t2", title: "Review SQL migration", status: "blocked" },
        { address: "t1", title: "Refactor auth middleware", status: "working" },
      ],
    );
    assert.deepEqual(vm.agentOrder, ["t2", "t1"]);
    assert.deepEqual(calls.agentOrders.at(-1), ["t2", "t1"]);

    // Manually folding multi-agent split collapses it and reduces setAgentOrder to the lead agent
    controller.toggleSplitExpand("tab-1");
    const foldedVm = controller.sync(snapshot);
    const foldedSplit = foldedVm.machines[0].nodes[0].children[0].sessions[0];
    assert.equal(foldedSplit.splitExpanded, false);
    assert.deepEqual(foldedVm.agentOrder, ["t2"]);
    assert.deepEqual(calls.agentOrders.at(-1), ["t2"]);

    // Focusing a split agent or session dispatches pane.focus
    controller.focusSession(splitSession.splitAgents[1]);
    assert.deepEqual(calls.run.at(-1), { cmd: "pane.focus", args: { pane: "p-1" } });

    // Focusing a workspace focuses its most recent session's pane
    controller.focusWorkspace(ws);
    assert.deepEqual(calls.run.at(-1), { cmd: "pane.focus", args: { pane: "p-2" } });
  });

  it("sorts Sessions by Last State Change and does NOT reshuffle when viewing transitions done -> idle (ADR 0018)", () => {
    const { host } = makeHost();
    const controller = createArborController(host);
    const claude = makeProgram("claude", "Claude Code", true);

    // herdr-core leaves `since` alone when a done agent is looked at (done -> idle).
    const makeSnap = ({ now, s1Status, s1Since, s2Status, s2Since, s1Focused = false }) => ({
      home: "/Users/alice",
      now,
      spaces: [
        makeSpace({
          id: "sp-1",
          name: "api",
          folder: "/Users/alice/Projects/api",
          active: true,
          tabs: [
            { id: "tab-older", index: 1, name: "Claude Code", named: false, active: s1Focused, status: s1Status, panes: 1, changed_at: null },
            { id: "tab-newer", index: 2, name: "Claude Code", named: false, active: false, status: s2Status, panes: 1, changed_at: null },
          ],
        }),
      ],
      panes: [
        { pane: "p-1", terminal: "t1", tab: "tab-older", title: "Older task", cwd: "/Users/alice/Projects/api", status: s1Status, program: claude, focused: s1Focused },
        { pane: "p-2", terminal: "t2", tab: "tab-newer", title: "Newer task", cwd: "/Users/alice/Projects/api", status: s2Status, program: claude, focused: false },
      ],
      agents: [
        { address: "t1", pane: "p-1", space: "sp-1", tab: "tab-older", status: s1Status, since: s1Since, program: claude, title: "Older task", seq: 1, focused: s1Focused },
        { address: "t2", pane: "p-2", space: "sp-1", tab: "tab-newer", status: s2Status, since: s2Since, program: claude, title: "Newer task", seq: 2, focused: false },
      ],
      machines: [{ name: null, layout: "ready" }],
    });

    // tab-older finished at t=1000, tab-newer started working at t=2000 -> newer first
    const vm1 = controller.sync(makeSnap({ now: 3_000, s1Status: "done", s1Since: 1_000, s2Status: "working", s2Since: 2_000 }));
    assert.deepEqual(
      vm1.machines[0].nodes[0].children[0].sessions.map((s) => s.tabId),
      ["tab-newer", "tab-older"],
    );

    // Viewing tab-older settles it done -> idle; its Last State Change stays 1000.
    const vm2 = controller.sync(makeSnap({ now: 10_000, s1Status: "idle", s1Since: 1_000, s2Status: "working", s2Since: 2_000, s1Focused: true }));
    const sessions2 = vm2.machines[0].nodes[0].children[0].sessions;
    assert.deepEqual(sessions2.map((s) => s.tabId), ["tab-newer", "tab-older"]);
    assert.equal(sessions2[1].lastStateChangeAt, 1_000);

    // tab-older starts working again at t=20_000 -> it rises to the top.
    const vm3 = controller.sync(makeSnap({ now: 20_000, s1Status: "working", s1Since: 20_000, s2Status: "working", s2Since: 2_000, s1Focused: true }));
    const sessions3 = vm3.machines[0].nodes[0].children[0].sessions;
    assert.deepEqual(sessions3.map((s) => s.tabId), ["tab-older", "tab-newer"]);
    assert.equal(sessions3[0].lastStateChangeAt, 20_000);
  });

  it("keeps a pinned Session at the top of its Workspace whatever the activity, and reorders, pins, and unpins by drop (ADR 0009)", () => {
    const { host, calls } = makeHost();
    const controller = createArborController(host);
    const claude = makeProgram("claude", "Claude Code", true);
    const tabs = ["a", "b", "c"];
    const snap = (now, working) => ({
      home: "/Users/alice",
      now,
      spaces: [
        makeSpace({
          id: "sp-1",
          name: "api",
          folder: "/Users/alice/Projects/api",
          active: true,
          tabs: tabs.map((id, i) => ({ id, index: i + 1, name: id, named: true, active: false, status: id === working ? "working" : "idle", panes: 1, changed_at: 1_000 + i })),
        }),
      ],
      panes: tabs.map((id) => ({ pane: `p-${id}`, terminal: `t-${id}`, tab: id, title: id, cwd: "/Users/alice/Projects/api", status: id === working ? "working" : "idle", program: claude, focused: false })),
      agents: tabs.map((id, i) => ({ address: `t-${id}`, pane: `p-${id}`, space: "sp-1", tab: id, status: id === working ? "working" : "idle", since: id === working ? now : 1_000 + i, program: claude, title: id, seq: i + 1, focused: false })),
      machines: [{ name: null, layout: "ready" }],
    });
    const order = (vm) => vm.machines[0].nodes[0].children[0].sessions.map((s) => s.tabId);
    const zones = (vm) => vm.machines[0].nodes[0].children[0].sessions.map((s) => s.pinZone);

    controller.sync(snap(2_000, "c"));
    controller.pins.apply({ type: "toggle", item: { ...{ tabId: "a", workspaceKey: "local:/Users/alice/Projects/api" }, kind: "session" } }).pinned;
    // c keeps working and gets the newest activity, yet pinned a stays first
    let vm = controller.sync(snap(5_000, "c"));
    assert.deepEqual(order(vm), ["a", "c", "b"]);
    assert.deepEqual(zones(vm).map((z) => [z.pinned, z.firstUnpinned]), [[true, false], [false, true], [false, false]]);

    // Drop b before the first unpinned row -> pinned after a
    const wsKey = "local:/Users/alice/Projects/api";
    assert.equal(controller.pins.apply({ type: "dropInParent", item: { kind: "session", key: "b", workspaceKey: wsKey }, itemParentKey: wsKey, target: zones(vm)[1], place: "before" }).changed, true);
    vm = controller.sync(snap(6_000, "c"));
    assert.deepEqual(order(vm), ["a", "b", "c"]);
    assert.deepEqual(calls.shared.get("herdr-works.arbor.pins").map((p) => p.key), ["a", "b"]);

    // Drop b before a -> reordered; drop a below c -> unpinned
    assert.equal(controller.pins.apply({ type: "dropInParent", item: { kind: "session", key: "b" }, itemParentKey: wsKey, target: zones(vm)[0], place: "before" }).changed, true);
    vm = controller.sync(snap(7_000, "c"));
    assert.deepEqual(order(vm), ["b", "a", "c"]);
    assert.equal(controller.pins.apply({ type: "dropInParent", item: { kind: "session", key: "a" }, itemParentKey: wsKey, target: zones(vm)[2], place: "after" }).changed, true);
    vm = controller.sync(snap(8_000, "c"));
    assert.deepEqual(order(vm), ["b", "c", "a"]);
    // A drag into another parent is refused
    assert.equal(controller.pins.apply({ type: "dropInParent", item: { kind: "session", key: "c" }, itemParentKey: "local:/elsewhere", target: zones(vm)[0], place: "before" }).changed, false);
  });

  it("publishes top-to-bottom visible agent order to setAgentOrder and excludes folded subtrees", () => {
    const { host, calls } = makeHost();
    const controller = createArborController(host);
    const claude = makeProgram("claude", "Claude Code", true);

    const snapshot = {
      home: "/Users/alice",
      now: 50_000,
      spaces: [
        makeSpace({
          id: "sp-a",
          name: "alpha",
          folder: "/Users/alice/Projects/alpha",
          tabs: [{ id: "tab-a", index: 1, name: "Claude Code", named: false, status: "working", panes: 1, changed_at: 40_000 }],
        }),
        makeSpace({
          id: "sp-b",
          name: "beta",
          folder: "/Users/alice/Projects/beta",
          tabs: [{ id: "tab-b", index: 1, name: "Claude Code", named: false, status: "idle", panes: 1, changed_at: 45_000 }],
        }),
      ],
      panes: [
        { pane: "p-a", terminal: "ta", tab: "tab-a", title: "Alpha work", cwd: "/Users/alice/Projects/alpha", status: "working", program: claude, focused: false },
        { pane: "p-b", terminal: "tb", tab: "tab-b", title: "Beta work", cwd: "/Users/alice/Projects/beta", status: "idle", program: claude, focused: false },
      ],
      agents: [
        { address: "tb", pane: "p-b", space: "sp-b", tab: "tab-b", status: "idle", program: claude, title: "Beta work", seq: 2, focused: false },
        { address: "ta", pane: "p-a", space: "sp-a", tab: "tab-a", status: "working", program: claude, title: "Alpha work", seq: 1, focused: false },
      ],
      machines: [{ name: null, layout: "ready" }],
    };

    // Tree order is alpha then beta (alphabetical Workspace order), regardless of agents() input order
    const vm1 = controller.sync(snapshot);
    assert.deepEqual(vm1.agentOrder, ["ta", "tb"]);
    assert.deepEqual(calls.agentOrders.at(-1), ["ta", "tb"]);

    // Folding alpha workspace hides ta from visible agent order without switching focus
    const alphaKey = vm1.machines[0].nodes[0].children[0].key;
    controller.toggleWorkspace(alphaKey);
    const vm2 = controller.sync(snapshot);
    assert.deepEqual(vm2.agentOrder, ["tb"]);
    assert.deepEqual(calls.agentOrders.at(-1), ["tb"]);
    assert.equal(calls.run.length, 0);
  });
});

describe("ArborController — header actions and narrow rail collapse/restore", () => {
  it("routes top-bar Search and Open / Add Project to Arbor's dialog instead of Herdr's picker or the OS folder dialog", () => {
    const overlays = [];
    const { host, calls } = makeHost({ openOverlay: (spec) => overlays.push(spec) });
    const controller = createArborController(host);

    controller.openSearch();
    controller.openNavigator({ machine: "build-box" });
    assert.deepEqual(calls.run, []);
    assert.equal(calls.pickFolderOpts, undefined);
    assert.deepEqual(
      overlays.map((o) => [o.kind, o.props.switcherMode, o.props.machine]),
      [["dialog", "switcher", null], ["dialog", "navigator", "build-box"]],
    );
  });

  it("collapses into narrow rail (76px macOS / 48px Linux) and restores saved expanded width", () => {
    const { host, calls } = makeHost();
    const controller = createArborController(host);

    // Dragging below 160px puts view-model into narrow rail mode
    const draggedVm = controller.project({
      spaces: [],
      layout: { id: "root", children: [{ id: "sidebar", size: { px: 140 } }] },
      window: { platform: "macos", visible: true },
    });
    assert.equal(draggedVm.narrow, true);
    assert.equal(draggedVm.railWidth, 76);

    // Toggle from expanded 310px on macOS -> collapses to 76px and saves 310px
    controller.toggleSidebar({
      layout: { id: "root", children: [{ id: "sidebar", size: { px: 310 } }] },
      window: { platform: "macos", visible: true },
    });
    assert.deepEqual(calls.run.at(-1), { cmd: "layout.resize", args: { id: "sidebar", px: 76 } });
    assert.equal(calls.shared.get("herdr-works.arbor.sidebarWidth"), 310);

    // Toggle from collapsed 76px -> restores 310px
    controller.toggleSidebar({
      layout: { id: "root", children: [{ id: "sidebar", size: { px: 76 } }] },
      window: { platform: "macos", visible: true },
    });
    assert.deepEqual(calls.run.at(-1), { cmd: "layout.resize", args: { id: "sidebar", px: 310 } });

    // On Linux, collapses to 48px
    controller.toggleSidebar({
      layout: { id: "root", children: [{ id: "sidebar", size: { px: 272 } }] },
      window: { platform: "linux", visible: true },
    });
    assert.deepEqual(calls.run.at(-1), { cmd: "layout.resize", args: { id: "sidebar", px: 48 } });
  });
});
