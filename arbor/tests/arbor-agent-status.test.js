import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  AGENT_STATUSES,
  PEEK_FEED_STATUS_KEY,
  compareUrgency,
  isAttentionStatus,
  moreUrgentStatus,
  normalizeStatus,
  peekCorrectionFor,
  resolveAgentStatus,
  statusRank,
  statusToken,
} from "../mods/arbor-sidebar/core/agent-status.js";
import { projectSession } from "../mods/arbor-sidebar/core/session-projection.js";
import { buildSwitcherItems } from "../mods/arbor-sidebar/core/navigator-model.js";
import {
  applyPeekStatusOverride,
  resolvePeekHeaderViewModel,
} from "../mods/arbor-toast/core/peek-window.js";
import { resolveToastViewModel } from "../mods/arbor-toast/core/toast-model.js";
import { projectPaneHeaderRow as projectPaneHeaderRowPane } from "../mods/arbor-pane/core/telemetry-row.js";
import { projectStatusBarRow } from "../mods/arbor-status/core/telemetry-row.js";
import { projectMachineSummary, resolveMachineBlockedTarget } from "../mods/arbor-status/core/machine-summary.js";
import { unreadBlockedAgents } from "../mods/arbor-status/core/session-read.js";

// Every raw value a Herdr surface can hand Arbor, including ones Herdr does not define.
const RAW_STATUSES = ["blocked", "error", "working", "done", "idle", "ended", "unknown", "", null, undefined, 42];

describe("Agent Status — normalize, rank, token", () => {
  it("maps error to Needs you and anything unrecognized to idle", () => {
    assert.equal(normalizeStatus("error"), "blocked");
    for (const raw of ["unknown", "", null, undefined, 42, "Done", "finished"]) {
      assert.equal(normalizeStatus(raw), "idle", `raw ${String(raw)}`);
    }
    for (const s of AGENT_STATUSES) assert.equal(normalizeStatus(s), s);
  });

  it("ranks Needs you > Done > Working > idle > ended", () => {
    const sorted = ["idle", "ended", "working", "blocked", "done"].sort(compareUrgency);
    assert.deepEqual(sorted, ["blocked", "done", "working", "idle", "ended"]);
    assert.deepEqual([...AGENT_STATUSES].sort(compareUrgency), [...AGENT_STATUSES]);
    assert.equal(moreUrgentStatus("working", "done"), "done");
    assert.equal(moreUrgentStatus("idle", "error"), "blocked");
    assert.equal(moreUrgentStatus("unknown", "ended"), "idle");
    assert.ok(statusRank("error") === statusRank("blocked"));
  });

  it("names a theme token for every status, never the done colour for an unknown status", () => {
    assert.deepEqual(
      Object.fromEntries(AGENT_STATUSES.map((s) => [s, statusToken(s)])),
      { blocked: "blocked", done: "done", working: "working", idle: "muted", ended: "dim" },
    );
    assert.equal(statusToken("unknown"), "muted");
    assert.equal(statusToken("error"), "blocked");
    assert.deepEqual(AGENT_STATUSES.filter(isAttentionStatus), ["blocked", "done", "working"]);
  });

  it("applies the Peek correction for exactly its own terminal, only while the entry exists", () => {
    assert.equal(PEEK_FEED_STATUS_KEY, "herdr-works.arbor.peekFeedStatus");
    const map = { t7: "working", "vps/t9": "blocked", t8: "bogus" };
    assert.equal(peekCorrectionFor(map, "t7"), "working");
    assert.equal(peekCorrectionFor(map, "t8"), null);
    assert.equal(peekCorrectionFor(map, "t1"), null);
    assert.equal(peekCorrectionFor(null, "t7"), null);
    assert.deepEqual(resolveAgentStatus("idle", { correction: "working" }), { status: "working", rank: 2, token: "working" });
    assert.deepEqual(resolveAgentStatus("error"), { status: "blocked", rank: 4, token: "blocked" });
    assert.deepEqual(resolveAgentStatus("idle", { correction: null }), { status: "idle", rank: 1, token: "muted" });
  });

  it("lets the Peek correction only raise idle or working toward working or blocked", () => {
    // Peek's own rule (reconcileFeedStatus): Herdr's blocked, done and ended always win.
    const cases = [
      ["idle", "working", "working"],
      ["idle", "blocked", "blocked"],
      ["working", "blocked", "blocked"],
      ["working", "working", "working"],
      ["unknown", "working", "working"],
      ["working", "idle", "working"],
      ["working", "done", "working"],
      ["idle", "done", "idle"],
      ["idle", "ended", "idle"],
      ["blocked", "working", "blocked"],
      ["blocked", "idle", "blocked"],
      ["error", "working", "blocked"],
      ["done", "working", "done"],
      ["done", "blocked", "done"],
      ["ended", "working", "ended"],
      ["ended", "blocked", "ended"],
    ];
    for (const [raw, correction, want] of cases) {
      assert.equal(resolveAgentStatus(raw, { correction }).status, want, `raw ${raw} corrected ${correction}`);
    }
  });
});

describe("Agent Status — every surface agrees", () => {
  const now = 1_800_000_000_000;

  function sessionProjectionFor(raw) {
    const tab = { id: "tab1", status: "idle" };
    const s = projectSession(tab, {
      panes: [{ pane: "p7", terminal: "t7", tab: "tab1", status: raw, program: { name: "Claude Code", agent: true } }],
      agents: [{ address: "t7", pane: "p7", tab: "tab1", status: raw, program: { name: "Claude Code" } }],
    });
    return s.splits[0].status;
  }

  function peekHeaderFor(raw, overrides = null) {
    const vm = resolvePeekHeaderViewModel(
      { role: "peek-header", overlay: "ov-1", terminal: "t7", workspaceName: "kit" },
      {
        now,
        spaces: [{ id: "s1", name: "kit", folder: "/w/kit", machine: null, tabs: [{ id: "tab1" }] }],
        panes: [{ pane: "p7", terminal: "t7", tab: "tab1" }],
        terminals: [{ address: "t7", status: raw }],
      },
      "en",
    );
    return overrides ? applyPeekStatusOverride(vm, overrides, "en") : vm;
  }

  function toastFor(raw) {
    return resolveToastViewModel(
      { previewSession: { status: raw, workspaceName: "kit", sessionTitle: "Fix", terminal: "t7" } },
      { now },
      "en",
    );
  }

  it("resolves the same status and token for every raw status", () => {
    for (const raw of RAW_STATUSES) {
      const want = resolveAgentStatus(raw);
      const label = `raw ${String(raw)}`;
      assert.equal(sessionProjectionFor(raw), want.status, `Session Projection, ${label}`);

      const peek = peekHeaderFor(raw);
      assert.equal(peek.status, want.status, `Peek header, ${label}`);
      assert.equal(peek.statusToken, want.token, `Peek header token, ${label}`);

      if (raw === null || raw === undefined) continue; // a preview without a status is a Needs you demo
      const toast = toastFor(raw);
      assert.equal(toast.status, want.status, `toast, ${label}`);
      assert.equal(toast.statusToken, want.token, `toast token, ${label}`);
    }
  });

  it("applies the Peek correction the same way Agent Status does", () => {
    for (const raw of RAW_STATUSES) {
      for (const correction of ["blocked", "working", "done", "idle", "ended", "bogus"]) {
        const want = resolveAgentStatus(raw, { correction: peekCorrectionFor({ t7: correction }, "t7") });
        const peek = peekHeaderFor(raw, { t7: correction });
        assert.equal(peek.status, want.status, `raw ${String(raw)} corrected ${correction}`);
        assert.equal(peek.statusToken, want.token, `raw ${String(raw)} corrected ${correction}`);
      }
    }
  });

  it("orders Session lists by the same urgency in the Quick Switcher", () => {
    for (const [a, b] of [["working", "done"], ["done", "blocked"], ["idle", "working"]]) {
      const sessions = [
        { key: "a", tabId: "a", workspaceKey: "w", folder: "/w/a", branch: "main", status: a },
        { key: "b", tabId: "b", workspaceKey: "w", folder: "/w/b", branch: "dev", status: b },
        { key: "c", tabId: "c", workspaceKey: "w", folder: "/w/b", branch: "dev", status: a },
      ];
      const items = buildSwitcherItems({
        dockContext: { workspaces: [{ key: "w", name: "w", folder: "/w" }], sessions },
      });
      const group = items.find((i) => i.kind === "branch-group" && i.branch === "dev");
      assert.equal(group.status, moreUrgentStatus(a, b), `${a} vs ${b}`);
    }
  });

  // The Canopy telemetry row: `pane.status` in the pane header (arbor-pane) and the status bar
  // (arbor-status). It shows a chip only for the live attention states, painted with the Agent
  // Status token; idle and ended show nothing.
  const CHANGED_AT = 500;
  const STATUS_CANOPY = {
    paneHeader: { position: "top", reveal: "always", left: [], right: ["pane.status"] },
    statusBar: { visible: true, left: [], right: ["pane.status"] },
  };

  function canopyRowsFor(raw, { peekFeedStatus = null, readStamps = null } = {}) {
    const pane = { pane: "p7", terminal: "t7", tab: "tab1", status: raw, program: { name: "Claude Code", agent: true } };
    const tab = { id: "tab1", changed_at: CHANGED_AT };
    const spaces = [{ id: "s1", machine: null, folder: "/w/kit", tabs: [tab] }];
    const agents = [{ address: "t7", pane: "p7", tab: "tab1", status: raw, seq: 3 }];
    const common = { spaces, agents, readStamps, peekFeedStatus, canopy: STATUS_CANOPY, now };
    const header = projectPaneHeaderRowPane({ ...common, pane, tab, terminal: { address: "t7" }, space: spaces[0] });
    const bar = projectStatusBarRow({ ...common, focusedPane: pane, focusedTab: tab, focusedTerminal: { address: "t7" }, activeSpace: spaces[0] });
    return { header: header.right.find((c) => c.id === "pane.status") ?? null, bar: bar.right.find((c) => c.id === "pane.status") ?? null };
  }

  function assertChipShows(chip, want, label) {
    if (!isAttentionStatus(want.status)) {
      assert.equal(chip, null, `${label}: ${want.status} shows no chip`);
      return;
    }
    assert.ok(chip, `${label}: expected a ${want.status} chip`);
    assert.equal(chip.status, want.status, label);
    assert.equal(chip.token, want.token, `${label} token`);
  }

  it("shows the same status and token in the pane header and status bar for every raw status", () => {
    for (const raw of RAW_STATUSES) {
      const want = resolveAgentStatus(raw);
      const { header, bar } = canopyRowsFor(raw);
      assertChipShows(header, want, `pane header, raw ${String(raw)}`);
      assertChipShows(bar, want, `status bar, raw ${String(raw)}`);
    }
    assert.equal(canopyRowsFor("error").header.status, "blocked", "a raw error is Needs you in the pane header");
  });

  it("applies the Peek correction in the pane header and status bar, only for its own terminal", () => {
    for (const raw of RAW_STATUSES) {
      for (const correction of ["blocked", "working", "done", "idle", "ended", "bogus"]) {
        const peekFeedStatus = { t7: correction };
        const want = resolveAgentStatus(raw, { correction: peekCorrectionFor(peekFeedStatus, "t7") });
        const { header, bar } = canopyRowsFor(raw, { peekFeedStatus });
        const label = `raw ${String(raw)} corrected ${correction}`;
        assertChipShows(header, want, `pane header, ${label}`);
        assertChipShows(bar, want, `status bar, ${label}`);
      }
      const other = canopyRowsFor(raw, { peekFeedStatus: { t9: "working" } });
      assertChipShows(other.header, resolveAgentStatus(raw), `pane header, raw ${String(raw)}, other terminal corrected`);
    }
    assert.equal(canopyRowsFor("idle", { peekFeedStatus: { t7: "working" } }).header.status, "working");
  });

  it("clears the done dot once the Session is marked read, and brings it back on a newer turn", () => {
    const read = { tab1: CHANGED_AT };
    const stale = { tab1: CHANGED_AT - 1 };
    for (const rows of [canopyRowsFor("done", { readStamps: read }), canopyRowsFor("idle", { readStamps: read, peekFeedStatus: { t7: "done" } })]) {
      assert.equal(rows.header, null, "pane header done dot clears after Mark as read");
      assert.equal(rows.bar, null, "status bar done chip clears after Mark as read");
    }
    const unread = canopyRowsFor("done", { readStamps: stale });
    assert.equal(unread.header.status, "done", "a newer turn brings the done dot back");
    assert.equal(unread.bar.status, "done");
    // Needs you keeps today's Mark-as-read semantics in the pane header: it stays shown.
    assert.equal(canopyRowsFor("blocked", { readStamps: read }).header.status, "blocked");
    assert.equal(canopyRowsFor("working", { readStamps: read }).header.status, "working");
  });

  it("resolves a done status marked read to idle", () => {
    assert.deepEqual(resolveAgentStatus("done", { markedRead: true }), { status: "idle", rank: 1, token: "muted" });
    assert.equal(resolveAgentStatus("blocked", { markedRead: true }).status, "blocked");
    assert.equal(resolveAgentStatus("error", { markedRead: true }).status, "blocked");
    assert.equal(resolveAgentStatus("done", { markedRead: false }).status, "done");
  });
});

describe("Agent Status — counts and targets agree on every raw status", () => {
  const spaces = [{ id: "sp1", machine: null, tabs: [{ id: "tab1", changed_at: 100 }] }];
  const agentFor = (raw) => ({ address: "t1", pane: "p1", tab: "tab1", space: "sp1", seq: 5, status: raw });
  const agentsChip = (row) => row.right.find((c) => c.id === "global.agents");

  function surfacesFor(raw, readStamps = null) {
    const agents = [agentFor(raw)];
    const card = projectMachineSummary({ machines: [{ name: null, layout: "ready" }], spaces, agents, readStamps }).cards[0];
    const pane = agentsChip(projectPaneHeaderRowPane({
      pane: { pane: "p9" },
      agents,
      spaces,
      readStamps,
      canopy: { paneHeader: { left: [], right: ["global.agents"] } },
      widthPx: 600,
    }));
    const bar = agentsChip(projectStatusBarRow({
      agents,
      spaces,
      readStamps,
      canopy: { statusBar: { left: [], right: ["global.agents"] } },
    }));
    return {
      card,
      pane,
      bar,
      target: resolveMachineBlockedTarget({ machine: null, agents, spaces, readStamps }),
      unread: unreadBlockedAgents({ agents, spaces, readStamps }).length,
    };
  }

  it("counts working, Needs you and done the way normalizeStatus names them", () => {
    for (const raw of RAW_STATUSES) {
      const status = normalizeStatus(raw);
      const label = `raw ${String(raw)}`;
      const blocked = status === "blocked" ? 1 : 0;
      const working = status === "working" ? 1 : 0;
      const { card, pane, bar, target, unread } = surfacesFor(raw);
      assert.equal(unread, blocked, `session-read, ${label}`);
      assert.equal(card.agentBlocked, blocked, `machine card Needs you, ${label}`);
      assert.equal(card.agentWorking, working, `machine card working, ${label}`);
      assert.equal(card.agentDone, status === "done" ? 1 : 0, `machine card done, ${label}`);
      assert.equal(target !== null, blocked === 1, `machine blocked target, ${label}`);
      assert.equal(card.blockedTarget !== null, blocked === 1, `machine card blocked target, ${label}`);
      for (const [name, chip] of [["pane header", pane], ["status bar", bar]]) {
        assert.equal(chip.blocked, blocked, `${name} global.agents Needs you, ${label}`);
        assert.equal(chip.working, working, `${name} global.agents working, ${label}`);
      }
    }
  });

  it("drops a Needs you Session marked as read from the machine card, its target and global.agents alike", () => {
    for (const raw of ["blocked", "error"]) {
      const { card, pane, bar, target, unread } = surfacesFor(raw, { tab1: 100 });
      assert.equal(unread, 0, raw);
      assert.equal(card.agentBlocked, 0, raw);
      assert.equal(target, null, raw);
      assert.equal(pane.blocked, 0, raw);
      assert.equal(bar.blocked, 0, raw);
    }
  });
});
