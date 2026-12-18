// Last State Change ordering (ADR 0018): unpinned Sessions sort by the largest herdr-core
// `agents().since` across the Session's agents, identical on every client; Sessions without
// one follow in tab order, and no client-local time ever fills the gap.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createArborController, formatSessionTooltip } from "../mods/arbor-sidebar/core/controller.js";
import { buildSwitcherItems, rankSwitcherItems } from "../mods/arbor-sidebar/core/navigator-model.js";

const MIN = 60_000;
const T = 1_800_000_000_000;

function makeHost() {
  const calls = { run: [], shared: new Map() };
  const host = {
    run(cmd, args) {
      calls.run.push({ cmd, args });
    },
    setAgentOrder() {},
    shared: (key) => calls.shared.get(key),
    setShared: (key, value) => calls.shared.set(key, value),
  };
  return { host, calls };
}

const claude = { key: "claude", name: "Claude Code", icon: "icons/claude.svg", tint: true, tile: null, color: null, shell: false, agent: true };
const zsh = { key: "zsh", name: "zsh", icon: "icons/shell.svg", tint: true, tile: null, color: null, shell: true, agent: false };
const FOLDER = "/Users/alice/Projects/api";

// One Workspace; each entry is a tab holding either a plain shell or one or more agents.
// `tabs`: [{ id, index, changedAt?, shell?: { title }, agents?: [{ status, since, title, seq }] }]
function snapshot({ now, tabs }) {
  const panes = [];
  const agents = [];
  for (const tab of tabs) {
    if (tab.shell) {
      panes.push({ pane: `${tab.id}-p0`, terminal: `${tab.id}-t0`, tab: tab.id, title: tab.shell.title, cwd: FOLDER, status: null, program: zsh, focused: false });
      continue;
    }
    tab.agents.forEach((ag, i) => {
      const pane = `${tab.id}-p${i}`;
      const terminal = `${tab.id}-t${i}`;
      panes.push({ pane, terminal, tab: tab.id, title: ag.title, cwd: FOLDER, status: ag.status, program: claude, focused: false });
      agents.push({ address: terminal, pane, space: "sp-1", tab: tab.id, status: ag.status, since: ag.since ?? null, program: claude, title: ag.title, seq: ag.seq ?? 1, focused: false });
    });
  }
  return {
    home: "/Users/alice",
    now,
    spaces: [
      {
        id: "sp-1",
        index: 1,
        name: "api",
        named: false,
        folder: FOLDER,
        machine: null,
        branch: null,
        active: true,
        status: null,
        tabs: tabs.map((tab) => ({
          id: tab.id,
          index: tab.index,
          name: tab.id,
          named: false,
          active: false,
          status: tab.shell ? null : tab.agents[0].status,
          panes: tab.shell ? 1 : tab.agents.length,
          changed_at: tab.changedAt ?? null,
        })),
      },
    ],
    panes,
    agents,
    machines: [{ name: null, layout: "ready" }],
  };
}

const sessionsOf = (vm) => vm.machines[0].nodes[0].children[0].sessions;
const order = (vm) => sessionsOf(vm).map((s) => s.tabId);

describe("Last State Change ordering (ADR 0018)", () => {
  it("a freshly started client puts an agent that finished 10 minutes ago above an idle plain terminal", () => {
    const { host } = makeHost();
    const vm = createArborController(host).sync(
      snapshot({
        now: T,
        tabs: [
          { id: "tab-shell", index: 1, shell: { title: "zsh" } },
          { id: "tab-agent", index: 2, agents: [{ status: "done", since: T - 10 * MIN, title: "Fix login" }] },
        ],
      }),
    );
    assert.deepEqual(order(vm), ["tab-agent", "tab-shell"]);
  });

  it("ages a Session from its Last State Change and shows no age when it has none", () => {
    const { host } = makeHost();
    const vm = createArborController(host).sync(
      snapshot({
        now: T,
        tabs: [
          { id: "tab-shell", index: 1, changedAt: T - 2 * MIN, shell: { title: "zsh" } },
          { id: "tab-agent", index: 2, agents: [{ status: "done", since: T - 10 * MIN, title: "Fix login" }] },
        ],
      }),
    );
    const [agent, shell] = sessionsOf(vm);
    assert.equal(agent.elapsedMs, 10 * MIN);
    assert.equal(agent.elapsedLabel, "10m");
    assert.match(formatSessionTooltip(agent), /Active/);

    assert.equal(shell.lastStateChangeAt, null);
    assert.equal(shell.elapsedMs, null);
    assert.equal(shell.relativeAge, null);
    assert.equal(shell.elapsedLabel, null);
    assert.doesNotMatch(formatSessionTooltip(shell), /Active/);
  });

  it("orders the Inbox by Last State Change, so a title change on one client does not reorder it", () => {
    const { host } = makeHost();
    const controller = createArborController(host);
    const snap = (now, olderTitle) =>
      snapshot({
        now,
        tabs: [
          { id: "tab-older", index: 1, agents: [{ status: "blocked", since: T - 20 * MIN, title: olderTitle }] },
          { id: "tab-newer", index: 2, agents: [{ status: "blocked", since: T - 5 * MIN, title: "Approve deploy" }] },
        ],
      });
    const inboxTitles = (vm) => vm.inbox.blockedItems.map((item) => item.title);

    assert.deepEqual(inboxTitles(controller.sync(snap(T, "Approve migration"))), ["Approve deploy", "Approve migration"]);
    const vm = controller.sync(snap(T + MIN, "Approve migration (retry)"));
    assert.deepEqual(inboxTitles(vm), ["Approve deploy", "Approve migration (retry)"]);
    assert.deepEqual(order(vm), ["tab-newer", "tab-older"]);
  });

  it("clicking a Workspace focuses the Session with the newest Last State Change, not the one retitled locally", () => {
    const { host, calls } = makeHost();
    const controller = createArborController(host);
    const snap = (now, olderTitle) =>
      snapshot({
        now,
        tabs: [
          { id: "tab-older", index: 1, agents: [{ status: "idle", since: T - 20 * MIN, title: olderTitle }] },
          { id: "tab-newer", index: 2, agents: [{ status: "done", since: T - 5 * MIN, title: "Write notes" }] },
          { id: "tab-shell", index: 3, shell: { title: "zsh" } },
        ],
      });
    controller.sync(snap(T, "Fix login"));
    const vm = controller.sync(snap(T + MIN, "Fix login (part 2)"));
    const ws = vm.machines[0].nodes[0].children[0];

    controller.focusWorkspace(ws);
    assert.deepEqual(calls.run.at(-1), { cmd: "pane.focus", args: { pane: "tab-newer-p0" } });
  });

  it("ranks Quick Switcher Sessions by Last State Change and sinks those without one", () => {
    const ws = { key: "local:/Users/alice/Projects/api", name: "api", folder: FOLDER, machine: null, status: "idle", dormant: false };
    const session = (tabId, title, lastStateChangeAt) => ({
      key: tabId, tabId, workspaceKey: ws.key, workspaceName: "api", folder: FOLDER, title, status: "idle", lastStateChangeAt,
    });
    const items = buildSwitcherItems({
      dockContext: {
        workspaces: [ws],
        sessions: [session("tab-shell", "Aardvark shell", null), session("tab-old", "Beta", T - 20 * MIN), session("tab-new", "Gamma", T - 5 * MIN)],
      },
    });
    const sessionLabels = rankSwitcherItems(items, "")
      .filter((item) => item.kind === "session")
      .map((item) => item.label);
    assert.deepEqual(sessionLabels, ["Gamma", "Beta", "Aardvark shell"]);
  });

  it("a split Session takes the newest state change of any of its agents, and the same order shows on every client", () => {
    const tabs = [
      // Lead agent (most urgent) has been blocked for an hour; its sibling finished a minute ago.
      { id: "tab-split", index: 1, agents: [
        { status: "blocked", since: T - 60 * MIN, title: "Review migration", seq: 1 },
        { status: "done", since: T - 1 * MIN, title: "Run tests", seq: 2 },
      ] },
      { id: "tab-solo", index: 2, agents: [{ status: "done", since: T - 10 * MIN, title: "Fix login", seq: 3 }] },
      { id: "tab-shell-b", index: 4, changedAt: T - 1_000, shell: { title: "zsh" } },
      { id: "tab-shell-a", index: 3, shell: { title: "zsh" } },
    ];
    // Client A has been running for hours and saw titles churn; client B just started.
    const clientA = createArborController(makeHost().host);
    clientA.sync(snapshot({ now: T - 90 * MIN, tabs: tabs.map((tab) => ({ ...tab, changedAt: T - 90 * MIN })) }));
    const orderA = order(clientA.sync(snapshot({ now: T, tabs })));
    const orderB = order(createArborController(makeHost().host).sync(snapshot({ now: T + 5 * MIN, tabs })));

    assert.deepEqual(orderA, ["tab-split", "tab-solo", "tab-shell-a", "tab-shell-b"]);
    assert.deepEqual(orderB, orderA);
  });
});
