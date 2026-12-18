import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createArborController } from "../mods/arbor-sidebar/core/controller.js";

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

function makeHost(overrides = {}) {
  const calls = {
    run: [],
    overlays: [],
    hc: [],
    agentOrders: [],
    shared: new Map(),
    storage: new Map(),
  };
  const host = {
    run(cmd, args) {
      calls.run.push({ cmd, args });
    },
    openOverlay(spec) {
      calls.overlays.push(spec);
      return `ov-${calls.overlays.length}`;
    },
    async hc(args) {
      calls.hc.push([...args]);
      return { code: 0, stdout: "", stderr: "" };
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
    readStorage(key) {
      return calls.storage.get(key);
    },
    writeStorage(key, value) {
      calls.storage.set(key, value);
    },
    ...overrides,
  };
  return { host, calls };
}

describe("ArborController — 4-tier session attention and OSC 7501 Needs-you snippets", () => {
  it("projects 4-tier attention salience and extracts OSC 7501 Permission/Question/Auth snippets without calling hc read", async () => {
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
            { id: "tab-blocked-perm", index: 1, name: "Claude Code", named: false, status: "blocked", panes: 1, changed_at: 99_000 },
            { id: "tab-blocked-q", index: 2, name: "Codex", named: false, status: "blocked", panes: 1, changed_at: 98_000 },
            { id: "tab-blocked-auth", index: 3, name: "Claude Code", named: false, status: "error", panes: 1, changed_at: 97_000 },
            { id: "tab-working", index: 4, name: "Claude Code", named: false, status: "working", panes: 1, changed_at: 96_000 },
            { id: "tab-done", index: 5, name: "Claude Code", named: false, status: "done", panes: 1, changed_at: 95_000 },
            { id: "tab-idle", index: 6, name: "zsh", named: false, status: null, panes: 1, changed_at: 94_000 },
          ],
        }),
      ],
      panes: [
        { pane: "p-1", terminal: "t1", tab: "tab-blocked-perm", title: "Deploy script", cwd: "/Users/alice/Projects/api", status: "blocked", program: claude, focused: false },
        { pane: "p-2", terminal: "t2", tab: "tab-blocked-q", title: "Schema design", cwd: "/Users/alice/Projects/api", status: "blocked", program: codex, focused: false },
        { pane: "p-3", terminal: "t3", tab: "tab-blocked-auth", title: "Push branch", cwd: "/Users/alice/Projects/api", status: "blocked", program: claude, focused: false },
        { pane: "p-4", terminal: "t4", tab: "tab-working", title: "Run test suite", cwd: "/Users/alice/Projects/api", status: "working", program: claude, focused: false },
        { pane: "p-5", terminal: "t5", tab: "tab-done", title: "Update docs", cwd: "/Users/alice/Projects/api", status: "done", program: claude, focused: false },
        { pane: "p-6", terminal: "t6", tab: "tab-idle", title: "~/Projects/api", cwd: "/Users/alice/Projects/api", status: null, program: zsh, focused: false },
      ],
      agents: [
        { address: "t1", pane: "p-1", space: "sp-1", tab: "tab-blocked-perm", status: "blocked", program: claude, title: "Deploy script", seq: 6, focused: false },
        { address: "t2", pane: "p-2", space: "sp-1", tab: "tab-blocked-q", status: "blocked", program: codex, title: "Schema design", seq: 5, focused: false },
        { address: "t3", pane: "p-3", space: "sp-1", tab: "tab-blocked-auth", status: "blocked", program: claude, title: "Push branch", seq: 4, focused: false },
        { address: "t4", pane: "p-4", space: "sp-1", tab: "tab-working", status: "working", program: claude, title: "Run test suite", seq: 3, focused: false },
        { address: "t5", pane: "p-5", space: "sp-1", tab: "tab-done", status: "done", since: 95_000, program: claude, title: "Update docs", seq: 2, focused: false },
      ],
      terminals: [
        {
          address: "t1",
          state: "live",
          status: "blocked",
          status_ms: 99_000,
          report: { state: "blocked", app: "claude-code", kind: "permission", msg: "Allow bash: npm run deploy?" },
        },
        {
          address: "t2",
          state: "live",
          status: "blocked",
          status_ms: 98_000,
          report: { state: "blocked", app: "codex", kind: "question", msg: "Use PostgreSQL or SQLite for local dev?" },
        },
        {
          address: "t3",
          state: "live",
          status: "error",
          status_ms: 97_000,
          report: null,
          records: {
            gh: { state: "blocked", kind: "auth", msg: "Authenticate with GitHub CLI" },
          },
        },
        { address: "t4", state: "live", status: "working", status_ms: 96_000 },
        { address: "t5", state: "live", status: "done", status_ms: 95_000 },
        { address: "t6", state: "live", status: "idle", status_ms: 94_000 },
      ],
      machines: [{ name: null, layout: "ready" }],
      window: { platform: "macos", visible: true },
    };

    const vm = controller.sync(snapshot);
    const sessions = vm.machines[0].nodes[0].children[0].sessions;
    const byTab = new Map(sessions.map((s) => [s.tabId, s]));

    assert.equal(byTab.get("tab-blocked-perm").attention.tier, "blocked");
    assert.equal(byTab.get("tab-blocked-perm").attention.label, "Needs you");
    assert.equal(byTab.get("tab-blocked-perm").attention.showSnippet, true);
    assert.equal(byTab.get("tab-blocked-perm").blockedKind, "Permission");
    assert.equal(byTab.get("tab-blocked-perm").blockedSnippet, "Permission: Allow bash: npm run deploy?");
    assert.equal(byTab.get("tab-blocked-perm").blockedSnippetSource, "osc");

    assert.equal(byTab.get("tab-blocked-q").blockedKind, "Question");
    assert.equal(byTab.get("tab-blocked-q").blockedSnippet, "Question: Use PostgreSQL or SQLite for local dev?");
    assert.equal(byTab.get("tab-blocked-q").blockedSnippetSource, "osc");

    assert.equal(byTab.get("tab-blocked-auth").blockedKind, "Auth");
    assert.equal(byTab.get("tab-blocked-auth").blockedSnippet, "Auth: Authenticate with GitHub CLI");
    assert.equal(byTab.get("tab-blocked-auth").blockedSnippetSource, "osc");

    assert.deepEqual(byTab.get("tab-working").attention, {
      tier: "working",
      label: "working",
      hasBadge: true,
      showSnippet: false,
      usesNativeSpin: true,
    });
    assert.equal(byTab.get("tab-working").blockedSnippet, null);

    assert.deepEqual(byTab.get("tab-done").attention, {
      tier: "done",
      label: "done",
      hasBadge: true,
      showSnippet: false,
      usesNativeSpin: false,
    });

    assert.deepEqual(byTab.get("tab-idle").attention, {
      tier: "idle",
      label: "idle",
      hasBadge: false,
      showSnippet: false,
      usesNativeSpin: false,
    });

    // Because all blocked sessions already resolved from OSC 7501, hc read must NOT be invoked!
    assert.equal(controller.needsBlockedSnippetRefresh(snapshot), false);
    await controller.refreshBlockedSnippets(snapshot);
    assert.equal(calls.hc.length, 0);

    // Viewing tab-done transitions it to idle; herdr-core leaves `since`, so its Last State Change holds
    const viewedSnap = {
      ...snapshot,
      now: 120_000,
      spaces: [
        makeSpace({
          ...snapshot.spaces[0],
          tabs: snapshot.spaces[0].tabs.map((t) =>
            t.id === "tab-done" ? { ...t, status: "idle", active: true } : t,
          ),
        }),
      ],
      panes: snapshot.panes.map((p) =>
        p.tab === "tab-done" ? { ...p, status: "idle", focused: true } : p,
      ),
      agents: snapshot.agents.map((a) =>
        a.tab === "tab-done" ? { ...a, status: "idle", focused: true } : a,
      ),
    };
    const vmViewed = controller.sync(viewedSnap);
    const doneNowIdle = vmViewed.machines[0].nodes[0].children[0].sessions.find(
      (s) => s.tabId === "tab-done",
    );
    assert.equal(doneNowIdle.status, "idle");
    assert.equal(doneNowIdle.attention.tier, "idle");
    assert.equal(doneNowIdle.lastStateChangeAt, 95_000);
  });

  it("falls back asynchronously to hc read --lines 6 when OSC report.msg is absent, caches per terminal + blocked transition, invalidates on re-block, and respects check-safe / hidden guards", async () => {
    let readCount = 0;
    const { host, calls } = makeHost({
      async hc(args) {
        calls.hc.push([...args]);
        readCount += 1;
        if (args[1] === "t1") {
          if (readCount === 1) {
            return {
              code: 0,
              stdout:
                "\x1b[32mRunning checks...\x1b[0m\n" +
                "──────────────────────────\n" +
                "\x1b[1mRun `git push --force` to origin?\x1b[0m\n" +
                "  [y/N] \n\n",
              stderr: "",
            };
          }
          return {
            code: 0,
            stdout: "Approve database migration drop column?\nPress Enter to continue\n",
            stderr: "",
          };
        }
        if (args[1] === "vps/t9") {
          return {
            code: 0,
            stdout: JSON.stringify({
              text: "=== Confirm ===\nAllow SSH deploy to staging?\n",
            }),
            stderr: "",
          };
        }
        return { code: 1, stdout: "", stderr: "not found" };
      },
    });
    const controller = createArborController(host);
    const claude = makeProgram("claude", "Claude Code", true);

    const makeBlockedSnap = ({ t1Status = "blocked", t1StatusMs = 10_000, visible = true, win = { platform: "macos", visible } } = {}) => ({
      home: "/Users/alice",
      now: 50_000,
      spaces: [
        makeSpace({
          id: "sp-1",
          name: "api",
          folder: "/Users/alice/Projects/api",
          active: true,
          tabs: [{ id: "tab-1", index: 1, name: "Claude Code", named: false, status: t1Status, panes: 1, changed_at: 40_000 }],
        }),
        makeSpace({
          id: "sp-r",
          name: "ops",
          folder: "/srv/ops",
          machine: "vps",
          tabs: [{ id: "tab-r", index: 1, name: "Claude Code", named: false, status: "blocked", panes: 1, changed_at: 41_000 }],
        }),
      ],
      panes: [
        { pane: "p-1", terminal: "t1", tab: "tab-1", title: "Release", cwd: "/Users/alice/Projects/api", status: t1Status, program: claude, focused: false },
        { pane: "p-r", terminal: "vps/t9", tab: "tab-r", title: "Staging", cwd: "/srv/ops", status: "blocked", program: claude, focused: false },
      ],
      agents: [
        { address: "t1", pane: "p-1", space: "sp-1", tab: "tab-1", status: t1Status, program: claude, title: "Release", seq: 1, focused: false },
        { address: "vps/t9", pane: "p-r", space: "sp-r", tab: "tab-r", status: "blocked", program: claude, title: "Staging", seq: 2, focused: false },
      ],
      terminals: [
        {
          address: "t1",
          state: "live",
          status: t1Status,
          status_ms: t1StatusMs,
          report: t1Status === "blocked" ? { state: "blocked", kind: "permission", msg: "" } : null,
        },
        {
          address: "vps/t9",
          state: "live",
          status: "blocked",
          status_ms: 11_000,
          report: null,
        },
      ],
      machines: [
        { name: null, layout: "ready" },
        { name: "vps", layout: "ready" },
      ],
      window: win,
    });

    // Guard 1: window === null (herdr-app check) -> zero hc calls
    const checkSnap = makeBlockedSnap({ win: null });
    assert.equal(controller.needsBlockedSnippetRefresh(checkSnap), false);
    assert.equal(await controller.refreshBlockedSnippets(checkSnap), false);
    assert.equal(calls.hc.length, 0);

    // Guard 2: window.visible === false -> zero hc calls
    const hiddenSnap = makeBlockedSnap({ visible: false });
    assert.equal(controller.needsBlockedSnippetRefresh(hiddenSnap), false);
    assert.equal(await controller.refreshBlockedSnippets(hiddenSnap), false);
    assert.equal(calls.hc.length, 0);

    // Visible window: before fetch, t1 shows kind fallback ("Permission") and needs refresh
    const snap1 = makeBlockedSnap();
    const vmBefore = controller.sync(snap1);
    const s1Before = vmBefore.machines[0].nodes[0].children[0].sessions[0];
    assert.equal(s1Before.blockedKind, "Permission");
    assert.equal(s1Before.blockedSnippet, "Permission");
    assert.equal(s1Before.blockedSnippetSource, "kind");
    assert.equal(controller.needsBlockedSnippetRefresh(snap1), true);

    // Refresh fetches hc(["read", addr, "--lines", "6"]) for both t1 and vps/t9
    const changed = await controller.refreshBlockedSnippets(snap1);
    assert.equal(changed, true);
    assert.deepEqual(calls.hc, [
      ["read", "t1", "--lines", "6"],
      ["read", "vps/t9", "--lines", "6"],
    ]);

    const vmAfter = controller.sync(snap1);
    const s1After = vmAfter.machines[0].nodes[0].children[0].sessions[0];
    assert.equal(s1After.blockedSnippet, "Permission: Run `git push --force` to origin?\n[y/N]");
    assert.equal(s1After.blockedSnippetSource, "hc-read");

    const srAfter = vmAfter.machines[1].nodes[0].children[0].sessions[0];
    assert.equal(srAfter.blockedSnippet, "Allow SSH deploy to staging?");
    assert.equal(srAfter.blockedSnippetSource, "hc-read");

    // Same blocked transition -> cached, zero additional hc calls
    assert.equal(controller.needsBlockedSnippetRefresh(snap1), false);
    assert.equal(await controller.refreshBlockedSnippets(snap1), false);
    assert.equal(calls.hc.length, 2);

    // Unblock t1 -> working, then block again with a new transition -> invalidates cache and re-reads t1 only
    controller.sync(makeBlockedSnap({ t1Status: "working", t1StatusMs: 12_000 }));
    const snapReblocked = makeBlockedSnap({ t1Status: "blocked", t1StatusMs: 15_000 });
    assert.equal(controller.needsBlockedSnippetRefresh(snapReblocked), true);
    const changedAgain = await controller.refreshBlockedSnippets(snapReblocked);
    assert.equal(changedAgain, true);
    assert.equal(calls.hc.length, 3);
    assert.deepEqual(calls.hc[2], ["read", "t1", "--lines", "6"]);

    const vmReblocked = controller.sync(snapReblocked);
    const s1Reblocked = vmReblocked.machines[0].nodes[0].children[0].sessions[0];
    assert.equal(
      s1Reblocked.blockedSnippet,
      "Permission: Approve database migration drop column?\nPress Enter to continue",
    );

    // readOnly controller (check mode) never invokes hc even with a window object
    const { host: roHost, calls: roCalls } = makeHost();
    const roController = createArborController(roHost, { storageOptions: { readOnly: true } });
    assert.equal(roController.needsBlockedSnippetRefresh(snap1), false);
    assert.equal(await roController.refreshBlockedSnippets(snap1), false);
    assert.equal(roCalls.hc.length, 0);
  });
});

describe("ArborController — top Inbox projection, All clear zero state, click focus, and showInbox toggle", () => {
  it("surfaces blocked Sessions across all machines even when folded in tree, focuses on click, collapses to 'Inbox · All clear' when 0, and respects showInbox toggle", () => {
    const { host, calls } = makeHost();
    const controller = createArborController(host);
    const claude = makeProgram("claude", "Claude Code", true);
    const codex = makeProgram("codex", "Codex", true);

    const blockedSnap = {
      home: "/Users/alice",
      now: 200_000,
      spaces: [
        makeSpace({
          id: "sp-local",
          name: "api",
          folder: "/Users/alice/Projects/api",
          active: true,
          tabs: [
            { id: "tab-local-1", index: 1, name: "Claude Code", named: false, status: "blocked", panes: 1, changed_at: 190_000 },
            { id: "tab-local-2", index: 2, name: "Claude Code", named: false, status: "working", panes: 1, changed_at: 195_000 },
          ],
        }),
        makeSpace({
          id: "sp-remote",
          name: "deploy-worker",
          folder: "/srv/deploy-worker",
          machine: "vps",
          tabs: [
            { id: "tab-remote-1", index: 1, name: "Codex", named: false, status: "blocked", panes: 1, changed_at: 198_000 },
          ],
        }),
      ],
      panes: [
        { pane: "p-l1", terminal: "t1", tab: "tab-local-1", title: "Run migration", cwd: "/Users/alice/Projects/api", status: "blocked", program: claude, focused: false },
        { pane: "p-l2", terminal: "t2", tab: "tab-local-2", title: "Build assets", cwd: "/Users/alice/Projects/api", status: "working", program: claude, focused: true },
        { pane: "p-r1", terminal: "vps/t5", tab: "tab-remote-1", title: "Restart nginx", cwd: "/srv/deploy-worker", status: "blocked", program: codex, focused: false },
      ],
      agents: [
        { address: "t1", pane: "p-l1", space: "sp-local", tab: "tab-local-1", status: "blocked", program: claude, title: "Run migration", seq: 2, focused: false },
        { address: "t2", pane: "p-l2", space: "sp-local", tab: "tab-local-2", status: "working", program: claude, title: "Build assets", seq: 3, focused: true },
        { address: "vps/t5", pane: "p-r1", space: "sp-remote", tab: "tab-remote-1", status: "blocked", program: codex, title: "Restart nginx", seq: 4, focused: false },
      ],
      terminals: [
        {
          address: "t1",
          state: "live",
          status: "blocked",
          status_ms: 190_000,
          report: { state: "blocked", kind: "permission", msg: "Allow SQL ALTER TABLE?" },
        },
        {
          address: "vps/t5",
          state: "live",
          status: "blocked",
          status_ms: 198_000,
          report: { state: "blocked", kind: "question", msg: "Reload nginx in production?" },
        },
      ],
      machines: [
        { name: null, layout: "ready" },
        { name: "vps", layout: "ready" },
      ],
      layout: { id: "root", children: [{ id: "sidebar", size: { px: 272 } }] },
      window: { platform: "macos", visible: true },
    };

    // Collapse the remote machine in the tree -> Inbox MUST still include its blocked session!
    controller.toggleMachine("vps");
    const vmBlocked = controller.sync(blockedSnap);

    assert.equal(vmBlocked.blockedCount, 2);
    assert.equal(vmBlocked.inbox.visible, true);
    assert.equal(vmBlocked.inbox.allClear, false);
    assert.equal(vmBlocked.inbox.count, 2);
    assert.deepEqual(
      vmBlocked.inbox.items.map((item) => ({
        workspaceName: item.workspaceName,
        machine: item.machine,
        title: item.title,
        paneId: item.paneId,
        snippet: item.snippet,
        status: item.status,
      })),
      [
        {
          workspaceName: "deploy-worker",
          machine: "vps",
          title: "Restart nginx",
          paneId: "p-r1",
          snippet: "Question: Reload nginx in production?",
          status: "blocked",
        },
        {
          workspaceName: "api",
          machine: null,
          title: "Run migration",
          paneId: "p-l1",
          snippet: "Permission: Allow SQL ALTER TABLE?",
          status: "blocked",
        },
      ],
    );

    // Clicking an Inbox item immediately focuses its terminal pane
    controller.focusInboxItem(vmBlocked.inbox.items[0]);
    assert.deepEqual(calls.run.at(-1), { cmd: "pane.focus", args: { pane: "p-r1" } });

    // Toggling showInbox -> false hides the Inbox section while preserving blockedCount (for narrow rail) and inline tree snippets
    controller.registry.updateSettings({ showInbox: false });
    const vmHiddenInbox = controller.sync(blockedSnap);
    assert.equal(vmHiddenInbox.settings.showInbox, false);
    assert.equal(vmHiddenInbox.inbox.visible, false);
    assert.equal(vmHiddenInbox.blockedCount, 2);
    const localBlockedSession = vmHiddenInbox.machines[0].nodes[0].children[0].sessions.find(
      (s) => s.tabId === "tab-local-1",
    );
    assert.equal(localBlockedSession.blockedSnippet, "Permission: Allow SQL ALTER TABLE?");

    // Narrow sidebar rail (<160px) still receives blockedCount === 2 even when showInbox is toggled
    const vmNarrow = controller.project({
      ...blockedSnap,
      layout: { id: "root", children: [{ id: "sidebar", size: { px: 76 } }] },
    });
    assert.equal(vmNarrow.narrow, true);
    assert.equal(vmNarrow.blockedCount, 2);

    // Re-enable showInbox and clear all blocked sessions -> collapses to "Inbox · All clear" zero state
    controller.registry.updateSettings({ showInbox: true });
    const clearSnap = {
      ...blockedSnap,
      spaces: [
        makeSpace({
          id: "sp-local",
          name: "api",
          folder: "/Users/alice/Projects/api",
          active: true,
          tabs: [{ id: "tab-local-2", index: 2, name: "Claude Code", named: false, status: "working", panes: 1, changed_at: 195_000 }],
        }),
      ],
      panes: [blockedSnap.panes[1]],
      agents: [blockedSnap.agents[1]],
      terminals: [],
    };
    const vmClear = controller.sync(clearSnap);
    assert.equal(vmClear.blockedCount, 0);
    assert.deepEqual(vmClear.inbox, {
      visible: true,
      allClear: true,
      count: 0,
      blockedCount: 0,
      doneCount: 0,
      emptyLabel: "Inbox · All clear",
      blockedItems: [],
      doneItems: [],
      items: [],
    });
  });
});

describe("ArborController — recursive Child Terminals, tree guides, folding, and peek vs pane.focus routing", () => {
  it("nests live herdr-core child terminals recursively beneath their parent Session with ├─/└─ guides, folds cleanly, and routes click to frameless Peek Window vs pane.focus", () => {
    const { host, calls } = makeHost();
    const controller = createArborController(host);
    const claude = makeProgram("claude", "Claude Code", true);
    const codex = makeProgram("codex", "Codex", true);

    const snapshot = {
      home: "/Users/alice",
      now: 300_000,
      spaces: [
        makeSpace({
          id: "sp-1",
          name: "api",
          folder: "/Users/alice/Projects/api",
          active: true,
          tabs: [
            { id: "tab-1", index: 1, name: "Claude Code", named: false, active: true, status: "working", panes: 1, changed_at: 295_000 },
          ],
        }),
      ],
      panes: [
        { pane: "p-root", terminal: "t1", tab: "tab-1", title: "Orchestrate migration", cwd: "/Users/alice/Projects/api", status: "working", program: claude, focused: true },
        // Promoted Child Terminal t3 already occupies a layout pane p-promoted
        { pane: "p-promoted", terminal: "t3", tab: "tab-promoted", title: "Verify SQL", cwd: "/Users/alice/Projects/api", status: "done", program: codex, focused: false },
      ],
      agents: [
        { address: "t1", pane: "p-root", space: "sp-1", tab: "tab-1", status: "working", program: claude, title: "Orchestrate migration", seq: 1, focused: true },
        { address: "t3", pane: "p-promoted", space: "sp-1", tab: "tab-promoted", status: "done", program: codex, title: "Verify SQL", seq: 2, focused: false },
      ],
      terminals: [
        { address: "t1", state: "live", status: "working", parent: null, title: "Orchestrate migration", program: claude },
        // Direct child 1 (non-pane) with a grandchild and a finished sibling
        { address: "t2", state: "live", status: "working", parent: "t1", name: "schema-reviewer", title: "Inspecting schema", program: claude },
        { address: "t2a", state: "live", status: "error", parent: "t2", name: "lint-worker", title: "Failed rule check", program: codex },
        { address: "t2-dead", state: "finished", status: "done", parent: "t2", name: "finished-helper", title: "Done", program: codex },
        // Direct child 2 (promoted to layout pane p-promoted, keeps done status)
        { address: "t3", state: "live", status: "done", parent: "t1", name: "sql-verifier", title: "Verify SQL", program: codex },
        // Direct child 3 (non-pane done -> normalized to idle because parent reports done)
        { address: "t4", state: "live", status: "done", parent: "t1", template: "explorer", title: "Explore codebase", program: claude },
        // Malformed cyclic pair should never infinite-loop
        { address: "cyc-a", state: "live", status: "working", parent: "cyc-b", name: "cyc-a", program: claude },
        { address: "cyc-b", state: "live", status: "working", parent: "cyc-a", name: "cyc-b", program: claude },
      ],
      focused: { space: "sp-1", tab: "tab-1", pane: "p-root", terminal: "t1", agent: "t1" },
      machines: [{ name: null, layout: "ready" }],
      window: { platform: "macos", visible: true },
    };

    const vm = controller.sync(snapshot);
    const session = vm.machines[0].nodes[0].children[0].sessions[0];

    assert.equal(session.childTerminals.count, 4);
    assert.equal(session.childTerminals.folded, false);
    assert.equal(session.childTerminals.topStatus, "blocked");
    assert.deepEqual(
      session.childTerminals.list.map((s) => ({
        address: s.address,
        parent: s.parent,
        title: s.title,
        status: s.status,
        depth: s.depth,
        lines: s.lines,
        connector: s.connector,
        hasPane: s.hasPane,
        paneId: s.paneId,
      })),
      [
        {
          address: "t2",
          parent: "t1",
          title: "schema-reviewer",
          status: "working",
          depth: 1,
          lines: ["├"],
          connector: "├─",
          hasPane: false,
          paneId: null,
        },
        {
          address: "t2a",
          parent: "t2",
          title: "lint-worker",
          status: "blocked",
          depth: 2,
          lines: ["│", "└"],
          connector: "└─",
          hasPane: false,
          paneId: null,
        },
        {
          address: "t3",
          parent: "t1",
          title: "sql-verifier",
          status: "done",
          depth: 1,
          lines: ["├"],
          connector: "├─",
          hasPane: true,
          paneId: "p-promoted",
        },
        {
          address: "t4",
          parent: "t1",
          title: "Explore codebase",
          status: "idle",
          depth: 1,
          lines: ["└"],
          connector: "└─",
          hasPane: false,
          paneId: null,
        },
      ],
    );

    // Clicking a headless (non-pane) Child Terminal opens Arbor's frameless Peek Window (never modal terminal.peek)
    const runCountBefore = calls.run.length;
    controller.focusChildTerminal(session.childTerminals.list[0], snapshot);
    assert.equal(calls.run.length, runCountBefore, "headless Child Terminal must not invoke modal terminal.peek");
    const peekSpec = calls.overlays.at(-1);
    assert.ok(peekSpec, "expected openOverlay spec for headless Child Terminal");
    assert.equal(peekSpec.kind, "window");
    assert.equal(peekSpec.key, "arbor-pip:t2");
    assert.equal(peekSpec.frame, "none");
    assert.equal(peekSpec.layout.children[1].content.props.terminal, "t2");
    assert.equal(peekSpec.layout.children[1].content.props.role, "peek-body");
    assert.equal(peekSpec.layout.children[0].content.props.isChildTerminal, true);
    assert.equal(peekSpec.layout.children[0].content.props.promoteEligible, true);

    // Clicking a promoted Child Terminal (occupying layout pane p-promoted) calls pane.focus
    controller.focusChildTerminal(session.childTerminals.list[2]);
    assert.deepEqual(calls.run.at(-1), {
      cmd: "pane.focus",
      args: { pane: "p-promoted" },
    });

    // Collapsing Child Terminals records the fold, but a blocked Child Terminal (t2a) forces expansion (ADR 0012)
    controller.toggleSessionChildTerminals(session.key);
    const blockedVm = controller.sync(snapshot);
    const blockedSession = blockedVm.machines[0].nodes[0].children[0].sessions[0];
    assert.equal(blockedSession.childTerminals.folded, false);
    assert.equal(blockedSession.childTerminals.count, 4);
    assert.equal(blockedSession.childTerminals.topStatus, "blocked");

    // Once no Child Terminal is blocked, the recorded fold takes effect while preserving count & top status
    const unblockedSnapshot = {
      ...snapshot,
      terminals: snapshot.terminals.map((term) =>
        term.address === "t2a" ? { ...term, status: "working" } : term,
      ),
    };
    const foldedVm = controller.sync(unblockedSnapshot);
    const foldedSession = foldedVm.machines[0].nodes[0].children[0].sessions[0];
    assert.equal(foldedSession.childTerminals.folded, true);
    assert.equal(foldedSession.childTerminals.count, 4);
    assert.equal(foldedSession.childTerminals.topStatus, "done");

    // Re-toggling unfolds them again
    controller.toggleSessionChildTerminals(session.key);
    const unfoldedVm = controller.sync(unblockedSnapshot);
    assert.equal(unfoldedVm.machines[0].nodes[0].children[0].sessions[0].childTerminals.folded, false);
  });

  it("syncs showInbox live across overlay and sidebar instances via shared settings and invalidates hc read cache on unblock->reblock even without status_ms", async () => {
    const sharedMap = new Map();
    let hcCalls = 0;
    const makeSharedHost = () =>
      makeHost({
        shared: (k) => sharedMap.get(k),
        setShared: (k, v) => sharedMap.set(k, v),
        async hc(args) {
          hcCalls += 1;
          return {
            code: 0,
            stdout: hcCalls === 1 ? "First prompt?" : "Second prompt?",
            stderr: "",
          };
        },
      });

    const sidebarCtrl = createArborController(makeSharedHost().host);
    const settingsCtrl = createArborController(makeSharedHost().host);
    const claude = makeProgram("claude", "Claude Code", true);

    const makeSnap = (status) => ({
      home: "/Users/alice",
      now: 400_000,
      spaces: [
        makeSpace({
          id: "sp-1",
          name: "api",
          folder: "/Users/alice/Projects/api",
          active: true,
          tabs: [{ id: "tab-1", index: 1, name: "Claude Code", named: false, status, panes: 1, changed_at: 390_000 }],
        }),
      ],
      panes: [
        { pane: "p-1", terminal: "t1", tab: "tab-1", title: "Task", cwd: "/Users/alice/Projects/api", status, program: claude, focused: false },
      ],
      agents: [
        { address: "t1", pane: "p-1", space: "sp-1", tab: "tab-1", status, program: claude, title: "Task", seq: 1, focused: false },
      ],
      terminals: [{ address: "t1", state: "live", status, report: null }],
      machines: [{ name: null, layout: "ready" }],
      window: { platform: "macos", visible: true },
    });

    // Episode 1 blocked without status_ms
    const snap1 = makeSnap("blocked");
    assert.equal(await sidebarCtrl.refreshBlockedSnippets(snap1), true);
    assert.equal(sidebarCtrl.sync(snap1).inbox.items[0].snippet, "First prompt?");
    assert.equal(hcCalls, 1);

    // Unblock -> working, then re-block WITHOUT status_ms -> episode counter invalidates cache!
    sidebarCtrl.sync(makeSnap("working"));
    assert.equal(sidebarCtrl.needsBlockedSnippetRefresh(snap1), true);
    assert.equal(await sidebarCtrl.refreshBlockedSnippets(snap1), true);
    assert.equal(sidebarCtrl.sync(snap1).inbox.items[0].snippet, "Second prompt?");
    assert.equal(hcCalls, 2);

    // Settings overlay toggles showInbox -> false, sidebar immediately hides Inbox
    settingsCtrl.registry.updateSettings({ showInbox: false });
    assert.equal(sidebarCtrl.sync(snap1).inbox.visible, false);
    settingsCtrl.registry.updateSettings({ showInbox: true });
    assert.equal(sidebarCtrl.sync(snap1).inbox.visible, true);
  });
});
