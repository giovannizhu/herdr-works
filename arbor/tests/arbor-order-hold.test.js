// Order Hold: while the pointer rests on the Expanded Sidebar, Sessions and Inbox items keep their
// on-screen order; Last State Change re-sorts them once the hold lifts. Status, titles, and ages
// stay live, and Pin changes apply at once.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createArborController } from "../mods/arbor-sidebar/core/controller.js";
import { MENU_HOLD_MAX_MS, orderHoldActive } from "../mods/arbor-sidebar/core/order-hold.js";

const MIN = 60_000;
const T = 1_800_000_000_000;
const FOLDER = "/Users/alice/Projects/api";
const WS_KEY = `local:${FOLDER}`;

function makeHost() {
  const calls = { agentOrders: [], shared: new Map() };
  const host = {
    run() {},
    setAgentOrder(order) {
      calls.agentOrders.push(order);
    },
    shared: (key) => calls.shared.get(key),
    setShared: (key, value) => calls.shared.set(key, value),
  };
  return { host, calls };
}

const claude = { key: "claude", name: "Claude Code", icon: "icons/claude.svg", tint: true, tile: null, color: null, shell: false, agent: true };

// One Workspace; each tab holds one agent: [{ id, index, status, since, title? }].
function snapshot({ now = T, tabs }) {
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
        tabs: tabs.map((tab) => ({ id: tab.id, index: tab.index, name: tab.id, named: false, active: false, status: tab.status, panes: 1, changed_at: null })),
      },
    ],
    panes: tabs.map((tab) => ({ pane: `${tab.id}-p`, terminal: `${tab.id}-t`, tab: tab.id, title: tab.title ?? tab.id, cwd: FOLDER, status: tab.status, program: claude, focused: false })),
    agents: tabs.map((tab, i) => ({ address: `${tab.id}-t`, pane: `${tab.id}-p`, space: "sp-1", tab: tab.id, status: tab.status, since: tab.since, program: claude, title: tab.title ?? tab.id, seq: i + 1, focused: false })),
    machines: [{ name: null, layout: "ready" }],
  };
}

const sessionsOf = (vm) => vm.machines[0].nodes[0].sessions ?? vm.machines[0].nodes[0].children[0].sessions;
const order = (vm) => sessionsOf(vm).map((s) => s.tabId);

describe("Order Hold", () => {
  it("keeps the on-screen Session order while held and re-sorts by Last State Change once released", () => {
    const { host, calls } = makeHost();
    const controller = createArborController(host);
    const tabs = (aStatus, aSince) => [
      { id: "a", index: 1, status: aStatus, since: aSince },
      { id: "b", index: 2, status: "done", since: T - 5 * MIN },
    ];
    assert.deepEqual(order(controller.sync(snapshot({ tabs: tabs("idle", T - 20 * MIN) }))), ["b", "a"]);

    controller.setOrderHold(true);
    const held = controller.sync(snapshot({ now: T + MIN, tabs: tabs("blocked", T + MIN) }));
    assert.deepEqual(order(held), ["b", "a"]);
    assert.equal(sessionsOf(held)[1].status, "blocked");
    assert.deepEqual(calls.agentOrders.at(-1), ["b-t", "a-t"]);

    controller.setOrderHold(false);
    const released = controller.sync(snapshot({ now: T + 2 * MIN, tabs: tabs("blocked", T + MIN) }));
    assert.deepEqual(order(released), ["a", "b"]);
    assert.deepEqual(calls.agentOrders.at(-1), ["a-t", "b-t"]);
  });

  it("puts Sessions that appear during a hold after the held ones, and drops closed ones at once", () => {
    const controller = createArborController(makeHost().host);
    controller.sync(snapshot({ tabs: [
      { id: "a", index: 1, status: "done", since: T - 5 * MIN },
      { id: "b", index: 2, status: "idle", since: T - 20 * MIN },
      { id: "c", index: 3, status: "idle", since: T - 30 * MIN },
    ] }));

    controller.setOrderHold(true);
    const vm = controller.sync(snapshot({ now: T + MIN, tabs: [
      { id: "a", index: 1, status: "done", since: T - 5 * MIN },
      { id: "c", index: 3, status: "idle", since: T - 30 * MIN },
      { id: "new-old", index: 4, status: "idle", since: T - 60 * MIN },
      { id: "new-fresh", index: 5, status: "working", since: T + MIN },
    ] }));
    assert.deepEqual(order(vm), ["a", "c", "new-fresh", "new-old"]);

    const later = controller.sync(snapshot({ now: T + 2 * MIN, tabs: [
      { id: "a", index: 1, status: "done", since: T - 5 * MIN },
      { id: "c", index: 3, status: "blocked", since: T + 2 * MIN },
      { id: "new-old", index: 4, status: "idle", since: T - 60 * MIN },
      { id: "new-fresh", index: 5, status: "working", since: T + MIN },
    ] }));
    assert.deepEqual(order(later), ["a", "c", "new-fresh", "new-old"]);
  });

  it("applies a Pin or Unpin at once during a hold; an unpinned Session joins after the held ones", () => {
    const controller = createArborController(makeHost().host);
    const tabs = [
      { id: "a", index: 1, status: "done", since: T - 5 * MIN },
      { id: "b", index: 2, status: "idle", since: T - 20 * MIN },
      { id: "c", index: 3, status: "idle", since: T - 30 * MIN },
    ];
    controller.sync(snapshot({ tabs }));
    controller.setOrderHold(true);

    controller.pins.apply({ type: "toggle", item: { kind: "session", tabId: "c", workspaceKey: WS_KEY } });
    assert.deepEqual(order(controller.sync(snapshot({ tabs }))), ["c", "a", "b"]);

    controller.pins.apply({ type: "toggle", item: { kind: "session", tabId: "a", workspaceKey: WS_KEY } });
    controller.pins.apply({ type: "toggle", item: { kind: "session", tabId: "c", workspaceKey: WS_KEY } });
    assert.deepEqual(order(controller.sync(snapshot({ tabs }))), ["a", "b", "c"]);
  });

  it("holds the Inbox order too: new items join at the end, and the release re-sorts", () => {
    const controller = createArborController(makeHost().host);
    const blocked = (vm) => vm.inbox.blockedItems.map((item) => item.tabId);
    const done = (vm) => vm.inbox.doneItems.map((item) => item.tabId);
    controller.sync(snapshot({ tabs: [
      { id: "a", index: 1, status: "blocked", since: T - 20 * MIN },
      { id: "b", index: 2, status: "blocked", since: T - 5 * MIN },
      { id: "d1", index: 3, status: "done", since: T - 9 * MIN },
      { id: "d2", index: 4, status: "done", since: T - 8 * MIN },
    ] }));

    controller.setOrderHold(true);
    const tabs = [
      { id: "a", index: 1, status: "blocked", since: T + MIN },
      { id: "b", index: 2, status: "blocked", since: T - 5 * MIN },
      { id: "c", index: 5, status: "blocked", since: T + MIN },
      { id: "d1", index: 3, status: "done", since: T + MIN },
      { id: "d2", index: 4, status: "done", since: T - 8 * MIN },
    ];
    const held = controller.sync(snapshot({ now: T + MIN, tabs }));
    assert.deepEqual(blocked(held), ["b", "a", "c"]);
    assert.deepEqual(done(held), ["d2", "d1"]);

    controller.setOrderHold(false);
    const released = controller.sync(snapshot({ now: T + 2 * MIN, tabs }));
    assert.deepEqual(blocked(released), ["c", "a", "b"]);
    assert.deepEqual(done(released), ["d1", "d2"]);
  });
});

describe("when the Order Hold is on", () => {
  const base = { pointerInside: false, dragging: false, menuOpenedAt: null, renaming: false, windowActive: true, visible: true, now: T };

  it("holds while the pointer is on the sidebar, or a sidebar drag, menu, or inline rename has taken it away", () => {
    assert.equal(orderHoldActive(base), false);
    for (const cause of ["pointerInside", "dragging", "renaming"]) {
      assert.equal(orderHoldActive({ ...base, [cause]: true }), true, cause);
    }
    assert.equal(orderHoldActive({ ...base, menuOpenedAt: T - 5_000 }), true);
  });

  it("stops counting a menu that has been open longer than the bound, so a record left behind never holds for good", () => {
    assert.equal(orderHoldActive({ ...base, menuOpenedAt: T - MENU_HOLD_MAX_MS }), false);
    assert.equal(orderHoldActive({ ...base, menuOpenedAt: T - 3 * 86_400_000 }), false);
  });

  it("lifts whenever the window is inactive or hidden, whatever the pointer is doing", () => {
    const busy = { ...base, pointerInside: true, dragging: true, menuOpenedAt: T, renaming: true };
    assert.equal(orderHoldActive({ ...busy, windowActive: false }), false);
    assert.equal(orderHoldActive({ ...busy, visible: false }), false);
  });
});
