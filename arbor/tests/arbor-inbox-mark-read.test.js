import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createArborController } from "../mods/arbor-sidebar/core/controller.js";
import { inboxTrailingSlot } from "../mods/arbor-sidebar/core/attention.js";
import { t } from "../mods/arbor-sidebar/core/i18n.js";
import { formatDockBadge, resolveSystemChromeInput } from "../mods/arbor-sidebar/core/system-chrome.js";
import { projectPaneHeaderRow, projectStatusBarRow } from "../mods/arbor-pane/core/telemetry-row.js";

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

function makeHost() {
  const shared = new Map();
  const storage = new Map();
  return {
    run() {},
    openOverlay() {
      return "ov";
    },
    async hc() {
      return { code: 0, stdout: "", stderr: "" };
    },
    setAgentOrder() {},
    shared: (key) => shared.get(key),
    setShared: (key, value) => shared.set(key, value),
    readStorage: (key) => storage.get(key),
    writeStorage: (key, value) => storage.set(key, value),
  };
}

/** One local Workspace with one agent Session in the given status. */
function snapshotWith(status, changedAt) {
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
        machine: null,
        branch: null,
        active: true,
        status: null,
        tabs: [{ id: "tab-1", index: 1, name: "Claude Code", named: false, status, panes: 1, changed_at: changedAt }],
      },
    ],
    panes: [
      { pane: "p-1", terminal: "t1", tab: "tab-1", title: "Run migration", cwd: "/Users/alice/Projects/api", status, program: claude, focused: false },
    ],
    agents: [
      { address: "t1", pane: "p-1", space: "sp-1", tab: "tab-1", status, program: claude, title: "Run migration", seq: 2, focused: false },
    ],
    terminals: [
      {
        address: "t1",
        state: "live",
        status,
        status_ms: changedAt,
        report: { state: status, kind: "permission", msg: "Allow SQL ALTER TABLE?" },
      },
    ],
    machines: [{ name: null, layout: "ready" }],
    layout: { id: "root", children: [{ id: "sidebar", size: { px: 272 } }] },
    window: { platform: "macos", visible: true },
  };
}

function treeSession(vm) {
  return vm.machines[0].nodes[0].children[0].sessions.find((s) => s.tabId === "tab-1");
}

describe("Inbox mark as read — acknowledging a blocked Session", () => {
  it("removes the blocked Session from the Inbox only, keeps it out across syncs, and brings it back on a new state change", () => {
    const controller = createArborController(makeHost());
    const blocked = snapshotWith("blocked", 190_000);

    const before = controller.sync(blocked);
    assert.equal(before.inbox.blockedCount, 1);
    assert.equal(controller.markSessionRead(before.inbox.blockedItems[0]), true);

    const after = controller.sync(blocked);
    assert.equal(after.inbox.blockedCount, 0);
    assert.equal(after.inbox.allClear, true);
    // Every other state is untouched: the tree still shows its blocked status and the Session
    // model keeps blockedSnippet populated for Inbox & Peek Window (while session-rows.js never
    // renders a blocked snippet row in the Sidebar tree).
    assert.equal(after.blockedCount, 1);
    assert.equal(treeSession(after).status, "blocked");
    assert.equal(treeSession(after).blockedSnippet, "Permission: Allow SQL ALTER TABLE?");
    const rowsJs = fs.readFileSync(path.join(SIDEBAR_DIR, "session-rows.js"), "utf8");
    assert.equal(/renderBlockedSnippet|arbor-snippet-/.test(rowsJs), false);

    // A later sync must not prune the acknowledgement.
    assert.equal(controller.sync(blocked).inbox.blockedCount, 0);

    // A new blocked episode (changed_at advances) returns it to the Inbox.
    const again = controller.sync(snapshotWith("blocked", 250_000));
    assert.equal(again.inbox.blockedCount, 1);
  });
});

describe("Session menu — Mark as read for a blocked Session", () => {
  it("is enabled for an unacknowledged blocked Session and disabled once it is marked as read", () => {
    const controller = createArborController(makeHost());
    const blocked = snapshotWith("blocked", 190_000);

    const session = treeSession(controller.sync(blocked));
    assert.equal(controller.isSessionUnread(session), true);
    assert.equal(controller.markSessionRead(session), true);

    const after = controller.sync(blocked);
    assert.equal(controller.isSessionUnread(treeSession(after)), false);
    assert.equal(after.inbox.blockedCount, 0);
  });

  it("stays disabled for a working Session", () => {
    const controller = createArborController(makeHost());
    const session = treeSession(controller.sync(snapshotWith("working", 190_000)));
    assert.equal(controller.isSessionUnread(session), false);
    assert.equal(controller.markSessionRead(session), false);
  });
});

describe("Inbox row — hover ✓ Mark as read", () => {
  it("swaps the status pill for ✓ in the same fixed trailing slot on hover", () => {
    assert.deepEqual(inboxTrailingSlot({ status: "blocked" }, { hovered: false }), { kind: "status", status: "blocked" });
    assert.deepEqual(inboxTrailingSlot({ status: "done" }, { hovered: false }), { kind: "status", status: "done" });
    assert.deepEqual(inboxTrailingSlot({ status: "blocked" }, { hovered: true }), { kind: "mark-read" });
    assert.deepEqual(inboxTrailingSlot({ status: "done" }, { hovered: true }), { kind: "mark-read" });
  });

  it("wires the ✓ to controller.markSessionRead with a localized tooltip on both blocked and done rows", () => {
    const inboxJs = fs.readFileSync(path.join(SIDEBAR_DIR, "sidebar-inbox.js"), "utf8");
    assert.match(inboxJs, /controller\.markSessionRead\(item\)/);
    assert.match(inboxJs, /tr\("inbox\.markReadTooltip"\)/);
    assert.equal((inboxJs.match(/inboxTrailingSlot\(item,/g) ?? []).length, 2);
    assert.equal(t("en", "inbox.markReadTooltip"), "Mark as read — hide from Inbox until it changes");
  });
});

describe("macOS Dock badge — acknowledged blocked Sessions", () => {
  const spaces = [
    {
      id: "sp-1",
      name: "api",
      active: true,
      tabs: [
        { id: "tab-a", status: "blocked", changed_at: 190_000 },
        { id: "tab-b", status: "blocked", changed_at: 195_000 },
      ],
    },
  ];
  const agents = [
    { address: "t1", tab: "tab-a", status: "blocked", seq: 1 },
    { address: "t2", tab: "tab-b", status: "blocked", seq: 2 },
  ];

  it("drops a Session marked as read from the badge and window-title count", () => {
    const input = resolveSystemChromeInput({ spaces, agents, acknowledged: { "tab-a": 190_000 } });
    assert.equal(input.blockedCount, 1);
    assert.equal(formatDockBadge(input.blockedCount), "1");
  });

  it("counts it again once its state changes after the acknowledgement", () => {
    const input = resolveSystemChromeInput({ spaces, agents, acknowledged: { "tab-a": 180_000 } });
    assert.equal(input.blockedCount, 2);
  });

  it("keeps both badge writers in agreement: arbor-sidebar and arbor-status pass the acknowledgements", () => {
    const sidebarJs = fs.readFileSync(path.join(SIDEBAR_DIR, "main.js"), "utf8");
    const statusJs = fs.readFileSync(path.join(SIDEBAR_DIR, "../arbor-status/main.js"), "utf8");
    assert.match(sidebarJs, /resolveSystemChromeInput\(\{[^}]*acknowledged:/s);
    assert.match(statusJs, /resolveSystemChromeInput\(\{[^}]*acknowledged/s);
  });
});

describe("Mark as read — every attention count agrees", () => {
  // Two blocked Sessions on separate tabs; one is marked as read at its current stamp.
  function twoBlocked() {
    const snap = snapshotWith("blocked", 190_000);
    snap.spaces[0].tabs.push({ id: "tab-2", index: 2, name: "Codex", named: false, status: "blocked", panes: 1, changed_at: 195_000 });
    snap.panes.push({ pane: "p-2", terminal: "t2", tab: "tab-2", title: "Deploy", cwd: "/Users/alice/Projects/api", status: "blocked", program: claude, focused: true });
    snap.agents.push({ address: "t2", pane: "p-2", space: "sp-1", tab: "tab-2", status: "blocked", program: claude, title: "Deploy", seq: 3, focused: true });
    snap.terminals.push({ address: "t2", state: "live", status: "blocked", status_ms: 195_000, report: { state: "blocked", kind: "permission", msg: "Allow deploy?" } });
    return snap;
  }
  const agentsChip = (row) => [...row.left, ...row.right].find((c) => c.id === "global.agents");
  const canopy = {
    paneHeader: { reveal: "always", left: ["global.agents"], right: [] },
    statusBar: { visible: true, left: ["global.agents"], right: [] },
  };

  it("Inbox, Dock badge, and the global.agents detector on both bars count the same unread blocked Sessions", () => {
    const controller = createArborController(makeHost());
    const snap = twoBlocked();
    const before = controller.sync(snap);
    controller.markSessionRead(before.inbox.blockedItems.find((i) => i.tabId === "tab-1") ?? before.inbox.blockedItems[0]);
    const readStamps = controller.registry.getDismissedDone();
    const inbox = controller.sync(snap).inbox.blockedCount;

    const badge = resolveSystemChromeInput({ spaces: snap.spaces, agents: snap.agents, acknowledged: readStamps }).blockedCount;
    const common = { agents: snap.agents, spaces: snap.spaces, readStamps, canopy, locale: "en" };
    const status = agentsChip(projectStatusBarRow({ ...common, activeSpace: snap.spaces[0] })).blocked;
    const pane = agentsChip(projectPaneHeaderRow({ ...common, pane: snap.panes[0], activeSpace: snap.spaces[0] })).blocked;

    assert.equal(inbox, 1);
    assert.deepEqual({ badge, status, pane }, { badge: inbox, status: inbox, pane: inbox });
  });

  it("feeds the read stamps to the global.agents detector from both bar mods", () => {
    for (const mod of ["arbor-pane", "arbor-status"]) {
      const src = fs.readFileSync(path.join(SIDEBAR_DIR, `../${mod}/main.js`), "utf8");
      assert.match(src, /project(PaneHeader|StatusBar)Row\(\{[^}]*readStamps:/s, mod);
    }
  });
});
