// Unit tests for Sidebar Session row leading S3 split icon/count badge / hover chevron morph,
// restored 2-slot bare 20x20px hover chrome (× replaces status in place, zero capsule drawer),
// and 0px-gap continuous 1px geometric child vertical tree connectors.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createArborController } from "../mods/arbor-sidebar/core/controller.js";
import * as sessionRowCore from "../mods/arbor-sidebar/core/session-row.js";
import {
  TRAILING_SLOT_GAP,
  TRAILING_SLOT_PX,
  clearRowHover,
  collapsedRowTrailingSlot,
  formatExpandedSplitSummary,
  orderedTrailingSlots,
  sessionSplitFoldView,
  sessionTrailingSlots,
} from "../mods/arbor-sidebar/core/session-row.js";
import { readSessionRowViews } from "./support/session-row-views.js";
import {
  END_PILL_WIDTH_PX,
  agentCloseTarget,
  createConfirmGuard,
} from "../mods/arbor-sidebar/core/confirm-guard.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SIDEBAR_DIR = path.resolve(HERE, "..", "mods", "arbor-sidebar");

function makeHost() {
  const calls = { run: [], shared: new Map() };
  return {
    calls,
    host: {
      run(cmd, args) {
        calls.run.push({ cmd, args });
      },
      shared(key) {
        return calls.shared.get(key);
      },
      setShared(key, value) {
        calls.shared.set(key, value);
      },
    },
  };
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

describe("Leading 15x15 merged-session badge, hover chevron morph, and retired right-side ◫N", () => {
  it("projects single-pane program icon, expanded split-glyph, collapsed S3 count frame badge, and hover chevron morph with collapsedBadge=null", () => {
    const { host, calls } = makeHost();
    const controller = createArborController(host);
    const claude = makeProgram("claude", "Claude Code", true);
    const zsh = makeProgram("zsh", "zsh", false);

    const snapshot = {
      home: "/Users/alice",
      now: 200_000,
      spaces: [
        {
          id: "sp-1",
          index: 1,
          name: "api-gateway",
          named: false,
          folder: "/Users/alice/Projects/api-gateway",
          machine: null,
          branch: "main",
          active: true,
          status: null,
          tabs: [
            { id: "tab-split", index: 1, name: "Refactor token validator", named: true, active: true, status: "working", panes: 4, changed_at: 199_000 },
            { id: "tab-solo", index: 2, name: "Add PKCE verifier", named: true, active: false, status: "blocked", panes: 1, changed_at: 198_000 },
          ],
        },
      ],
      panes: [
        { pane: "p-1", terminal: "t-1", tab: "tab-split", title: "token validator", cwd: "/Users/alice/Projects/api-gateway", status: "working", program: claude, focused: true },
        { pane: "p-2", terminal: "t-2", tab: "tab-split", title: "cargo test", cwd: "/Users/alice/Projects/api-gateway", status: "done", program: zsh, focused: false },
        { pane: "p-3", terminal: "t-3", tab: "tab-split", title: "zsh", cwd: "/Users/alice/Projects/api-gateway", status: null, program: zsh, focused: false },
        { pane: "p-4", terminal: "t-4", tab: "tab-split", title: "gateway logs", cwd: "/Users/alice/Projects/api-gateway", status: null, program: zsh, focused: false },
        { pane: "p-5", terminal: "t-5", tab: "tab-solo", title: "Add PKCE verifier", cwd: "/Users/alice/Projects/api-gateway", status: "blocked", program: claude, focused: false },
      ],
      agents: [
        { address: "t-1", pane: "p-1", space: "sp-1", tab: "tab-split", status: "working", program: claude, title: "token validator", seq: 5, focused: true },
        { address: "t-5", pane: "p-5", space: "sp-1", tab: "tab-solo", status: "blocked", program: claude, title: "Add PKCE verifier", seq: 4, focused: false },
      ],
      machines: [{ name: null, layout: "ready" }],
    };

    const vm1 = controller.sync(snapshot);
    const sessions1 = vm1.machines[0].nodes[0].children[0].sessions;
    const byTab1 = new Map(sessions1.map((s) => [s.tabId, s]));

    // Single-pane Session: program icon at rest AND on hover; never shows chevron or badge
    const solo = byTab1.get("tab-solo");
    assert.deepEqual(sessionSplitFoldView(solo, { hovered: false }).leadSlot, { kind: "program" });
    assert.deepEqual(sessionSplitFoldView(solo, { hovered: true }).leadSlot, { kind: "program" });
    assert.equal(sessionSplitFoldView(solo).collapsedBadge, null);

    // Multi-pane Session expanded at rest: twin-pane split glyph; hovered: chevron-down
    const splitExpanded = byTab1.get("tab-split");
    assert.equal(splitExpanded.paneCount, 4);
    assert.deepEqual(sessionSplitFoldView(splitExpanded, { hovered: false }), {
      showChevron: true,
      chevronIcon: "chevron-down",
      chevronTooltip: "Collapse split panes",
      collapsedBadge: null,
      leadSlot: { kind: "split-glyph", tooltip: "Collapse split panes" },
    });
    assert.deepEqual(sessionSplitFoldView(splitExpanded, { hovered: true }), {
      showChevron: true,
      chevronIcon: "chevron-down",
      chevronTooltip: "Collapse split panes",
      collapsedBadge: null,
      leadSlot: { kind: "chevron", icon: "chevron-down", tooltip: "Collapse split panes" },
    });

    // Multi-pane Session collapsed at rest: S3 split-count frame badge ("4"), ZERO right-side ◫4 badge
    const runsBefore = calls.run.length;
    controller.toggleSplitExpand("tab-split");
    const splitCollapsed = controller.sync(snapshot).machines[0].nodes[0].children[0].sessions.find(
      (s) => s.tabId === "tab-split",
    );
    assert.equal(calls.run.length, runsBefore);
    assert.deepEqual(sessionSplitFoldView(splitCollapsed, { hovered: false }), {
      showChevron: true,
      chevronIcon: "chevron-right",
      chevronTooltip: "Expand split panes",
      collapsedBadge: null,
      leadSlot: { kind: "split-count", count: 4, label: "4", tooltip: "Expand split panes" },
    });
    assert.deepEqual(sessionSplitFoldView(splitCollapsed, { hovered: true }), {
      showChevron: true,
      chevronIcon: "chevron-right",
      chevronTooltip: "Expand split panes",
      collapsedBadge: null,
      leadSlot: { kind: "chevron", icon: "chevron-right", tooltip: "Expand split panes" },
    });
  });

  it("removes +21px shift and right-side ◫N badge from session-rows.js and aligns Session rows directly under ⎇ branch", () => {
    const rowsJs = readSessionRowViews();
    const treeJs = fs.readFileSync(path.join(SIDEBAR_DIR, "sidebar-tree.js"), "utf8");

    assert.equal(/function renderSplitFoldSlot\b/.test(rowsJs), false, "unconditional 16x18 fold column must be removed");
    assert.equal(/function renderCollapsedSplitBadge\b/.test(rowsJs), false, "right-side ◫N badge must be retired");
    assert.match(rowsJs, /function renderLeadingSessionSlot\(/);
    assert.match(rowsJs, /\.size\(15\)/);
    assert.match(rowsJs, /mods\/pane\/split-right\.svg/);
    assert.match(rowsJs, /sessionSplitFoldView\(session,\s*\{\s*hovered:\s*sessionHovered,\s*locale\s*\}\)/);
    assert.match(treeJs, /view\.renderSession\(t, s, 0, BRANCH_SESSION_INDENT_PX, locale\)/);
  });
});

describe("Sidebar Session rows — restored 2-slot bare hover chrome & continuous 1px geometric child spine", () => {
  it("projects 2 fixed 20x20 slots (pin/detach + status/close) with × replacing status on hover and zero drawer capsule", () => {
    // At rest: unpinned idle -> 0 trailing width
    const idleRest = sessionTrailingSlots({ pinned: false, status: "idle" }, { hovered: false });
    assert.deepEqual(idleRest, { pin: null, status: null });
    assert.equal("drawer" in idleRest, false);

    // At rest: pinned idle -> [pin glyph] [20px empty] (0px jump on hover)
    assert.deepEqual(sessionTrailingSlots({ pinned: true, status: "idle" }, { hovered: false }), {
      pin: { kind: "glyph" },
      status: { kind: "empty" },
    });

    // At rest: active status (pinned & unpinned)
    assert.deepEqual(sessionTrailingSlots({ pinned: true, status: "working" }, { hovered: false }), {
      pin: { kind: "glyph" },
      status: { kind: "status", status: "working" },
    });
    assert.deepEqual(sessionTrailingSlots({ pinned: false, status: "blocked" }, { hovered: false }), {
      pin: null,
      status: { kind: "status", status: "blocked" },
    });

    // Hovered live (`working` / `blocked`) Session: NEVER hides/replaces status glyph;
    // renders [pin/unpin] + [live status] + [guarded ×] alongside each other!
    assert.deepEqual(sessionTrailingSlots({ pinned: true, status: "working" }, { hovered: true }), {
      pin: { kind: "button", action: "unpin" },
      status: { kind: "status", status: "working" },
      close: { kind: "close", guarded: true },
    });
    assert.deepEqual(sessionTrailingSlots({ pinned: false, status: "blocked" }, { hovered: true }), {
      pin: { kind: "button", action: "pin" },
      status: { kind: "status", status: "blocked" },
      close: { kind: "close", guarded: true },
    });

    // Armed confirmation (`confirmingClose: true`) on live Session: keeps status visible alongside "End?" pill
    assert.deepEqual(
      sessionTrailingSlots({ pinned: true, status: "blocked" }, { hovered: true, confirmingClose: true }),
      {
        pin: null,
        status: { kind: "status", status: "blocked" },
        close: { kind: "confirm" },
      },
    );

    // Hovered non-live (`done` / `idle`) Session: × replaces status/empty in place (1-click close)
    assert.deepEqual(sessionTrailingSlots({ pinned: false, status: "done" }, { hovered: true }), {
      pin: { kind: "button", action: "pin" },
      status: { kind: "close" },
    });
    assert.deepEqual(sessionTrailingSlots({ pinned: false, status: "idle" }, { hovered: true }), {
      pin: { kind: "button", action: "pin" },
      status: { kind: "close" },
    });

    // Hovered detachable Split Pane: live (`blocked` / `working`) preserves status alongside guarded ×; idle closes on 1 click
    const splitOpts = { pinnable: false, closable: true, detachable: true };
    assert.deepEqual(sessionTrailingSlots({ status: "blocked" }, { ...splitOpts, hovered: true }), {
      pin: { kind: "detach" },
      status: { kind: "status", status: "blocked" },
      close: { kind: "close", guarded: true },
    });
    assert.deepEqual(
      sessionTrailingSlots({ status: "blocked" }, { ...splitOpts, hovered: true, confirmingClose: true }),
      {
        pin: null,
        status: { kind: "status", status: "blocked" },
        close: { kind: "confirm" },
      },
    );
    assert.deepEqual(sessionTrailingSlots({ status: "idle" }, { ...splitOpts, hovered: true }), {
      pin: { kind: "detach" },
      status: { kind: "close" },
    });

    // Hovered non-detachable closable Split Pane: preserves live status alongside guarded ×
    assert.deepEqual(
      sessionTrailingSlots({ status: "working" }, { pinnable: false, closable: true, detachable: false, hovered: true }),
      {
        pin: null,
        status: { kind: "status", status: "working" },
        close: { kind: "close", guarded: true },
      },
    );

    // Expanded split-pane parent (`suppressStatus: true`): omits duplicate spinner at rest & on hover,
    // while keeping close guarded (`End?` confirmation) when live!
    assert.deepEqual(
      sessionTrailingSlots({ pinned: false, status: "working" }, { hovered: false, suppressStatus: true }),
      { pin: null, status: null },
    );
    assert.deepEqual(
      sessionTrailingSlots({ pinned: false, status: "working" }, { hovered: true, suppressStatus: true }),
      { pin: { kind: "button", action: "pin" }, status: { kind: "close", guarded: true } },
    );
    assert.deepEqual(
      sessionTrailingSlots(
        { pinned: false, status: "working" },
        { hovered: true, confirmingClose: true, suppressStatus: true },
      ),
      { pin: null, status: null, close: { kind: "confirm" } },
    );

    // Child Terminal rows: no pin/close, status only
    const subOpts = { pinnable: false, closable: false, detachable: false };
    assert.deepEqual(sessionTrailingSlots({ status: "blocked" }, { ...subOpts, hovered: true }), {
      pin: null,
      status: { kind: "status", status: "blocked" },
    });
    assert.deepEqual(sessionTrailingSlots({ status: "idle" }, { ...subOpts, hovered: true }), {
      pin: null,
      status: null,
    });
  });

  it("orders live-row hover & End? slots per Variant C with 0px pin shift and 0px status shift", () => {
    const rightOffsetOf = (cells, predicate) => {
      const idx = cells.findIndex(predicate);
      assert.ok(idx >= 0, "expected matching cell");
      let right = 0;
      for (let i = cells.length - 1; i > idx; i -= 1) {
        right += cells[i].width + TRAILING_SLOT_GAP;
      }
      return right;
    };

    assert.equal(TRAILING_SLOT_PX, 20);
    assert.equal(TRAILING_SLOT_GAP, 2);
    assert.equal(END_PILL_WIDTH_PX, 42);

    // Pinned + live at rest (Variant C): compact [pin (-2)] [status (-1)]
    const pinnedLiveRest = orderedTrailingSlots(
      sessionTrailingSlots({ pinned: true, status: "working" }, { hovered: false }),
    );
    assert.deepEqual(pinnedLiveRest, [
      { kind: "glyph", width: 20 },
      { kind: "status", status: "working", width: 20 },
    ]);

    // Unpinned + live at rest: right-flush [status (-1)]
    const unpinnedLiveRest = orderedTrailingSlots(
      sessionTrailingSlots({ pinned: false, status: "blocked" }, { hovered: false }),
    );
    assert.deepEqual(unpinnedLiveRest, [{ kind: "status", status: "blocked", width: 20 }]);

    // Hover on live Session: [status (-3)] [pin/unpin (-2)] [× (-1)]
    const pinnedLiveHover = orderedTrailingSlots(
      sessionTrailingSlots({ pinned: true, status: "working" }, { hovered: true }),
    );
    assert.deepEqual(pinnedLiveHover, [
      { kind: "status", status: "working", width: 20 },
      { kind: "button", action: "unpin", width: 20 },
      { kind: "close", guarded: true, width: 20 },
    ]);
    // Pin/unpin stays anchored at exact slot -2 (22px from right edge) between rest & hover!
    assert.equal(
      rightOffsetOf(pinnedLiveHover, (c) => c.kind === "button"),
      rightOffsetOf(pinnedLiveRest, (c) => c.kind === "glyph"),
    );

    // Confirming close (End?) on live Session: [status (-3)] [End? (42px)]
    const pinnedLiveConfirm = orderedTrailingSlots(
      sessionTrailingSlots({ pinned: true, status: "working" }, { hovered: true, confirmingClose: true }),
    );
    assert.deepEqual(pinnedLiveConfirm, [
      { kind: "status", status: "working", width: 20 },
      { kind: "confirm", width: 42 },
    ]);
    // Status has EXACT 0px horizontal shift between hover and End?!
    assert.equal(
      rightOffsetOf(pinnedLiveConfirm, (c) => c.kind === "status"),
      rightOffsetOf(pinnedLiveHover, (c) => c.kind === "status"),
    );

    // Split Pane live row: hover [status (-3)] [↗ detach (-2)] [× (-1)] -> confirm [status (-3)] [End? (42px)]
    const splitOpts = { pinnable: false, closable: true, detachable: true };
    const splitHover = orderedTrailingSlots(
      sessionTrailingSlots({ status: "blocked" }, { ...splitOpts, hovered: true }),
    );
    const splitConfirm = orderedTrailingSlots(
      sessionTrailingSlots({ status: "blocked" }, { ...splitOpts, hovered: true, confirmingClose: true }),
    );
    assert.deepEqual(splitHover, [
      { kind: "status", status: "blocked", width: 20 },
      { kind: "detach", width: 20 },
      { kind: "close", guarded: true, width: 20 },
    ]);
    assert.deepEqual(splitConfirm, [
      { kind: "status", status: "blocked", width: 20 },
      { kind: "confirm", width: 42 },
    ]);
    assert.equal(
      rightOffsetOf(splitConfirm, (c) => c.kind === "status"),
      rightOffsetOf(splitHover, (c) => c.kind === "status"),
    );

    // Non-live rows keep [pin (-2)] [empty/done (-1)] at rest -> [pin/unpin (-2)] [× (-1)] on hover
    assert.deepEqual(
      orderedTrailingSlots(sessionTrailingSlots({ pinned: true, status: "done" }, { hovered: false })),
      [
        { kind: "glyph", width: 20 },
        { kind: "status", status: "done", width: 20 },
      ],
    );
    assert.deepEqual(
      orderedTrailingSlots(sessionTrailingSlots({ pinned: true, status: "done" }, { hovered: true })),
      [
        { kind: "button", action: "unpin", width: 20 },
        { kind: "close", width: 20 },
      ],
    );
  });

  it("renders bare 20x20 slotButton chrome (no capsule drawer) and 0px-gap geometric tree connectors in session-rows.js", () => {
    const rowsJs = readSessionRowViews();
    assert.match(rowsJs, /function slotButton\(/);
    assert.equal(/function drawerButton\b/.test(rowsJs), false, "capsule drawerButton must be removed");
    assert.equal(/slots\.drawer/.test(rowsJs), false, "drawer field must not be read");
    assert.match(rowsJs, /orderedTrailingSlots\(slots\)/);
    assert.match(rowsJs, /\.w\(END_PILL_WIDTH_PX\)/);
    assert.equal(rowsJs.includes('cell.kind === "close"'), true, "rightmost 20x20 slot must render × on hover");

    // Continuous 1px geometric vertical tree connectors for both Split Panes and Child Terminals
    assert.match(rowsJs, /function renderTreeConnectorCell\(/);
    assert.match(rowsJs, /\.absolute\(\)\.left\(0\)\.top\(-2\)\.h\(28\)\.w\(1\)\.bg\(t\.border\)/);
    assert.match(rowsJs, /\.absolute\(\)\.left\(0\)\.top\(12\)\.w\(8\)\.h\(1\)\.bg\(t\.border\)/);
    assert.match(rowsJs, /\.top\(-2\)\s*\.w\(8\)\s*\.h\(15\)\s*\.border_l\(1\)\s*\.border_b\(1\)\s*\.border_color\(t\.border\)\s*\.rounded_bl\(RADIUS\.sm\)/);
    assert.match(rowsJs, /renderTreeConnectorCell\(t, isLast \? "└" : "├"\)/);
    assert.match(rowsJs, /child\.lines\.map\(\(line\) => renderTreeConnectorCell\(t, line, \{ mr: SPACE\.s2 \}\)\)/);
    assert.equal(/\.text_size\(11\)\.text_color\(t\.dim\)\.child\(isLast \? "└" : "├"\)/.test(rowsJs), false, "Unicode ├/└ text child must be replaced by geometric connector");
    assert.match(rowsJs, /const nestedIndent = indent \+ 7;/);
    assert.match(rowsJs, /renderChildTerminal\(t, row\.child, nestedIndent, ctx/);

    assert.deepEqual(collapsedRowTrailingSlot({ collapsed: true, count: 3, hovered: false, canAdd: true }), {
      kind: "count",
      label: "3",
    });
    const st = { hoveredSession: "t-1", hoveredSplitKey: null, closeGuard: createConfirmGuard() };
    const target = agentCloseTarget("session:t-1", "working");
    st.closeGuard.step(target);
    assert.equal(st.closeGuard.isArmed(target), true);
    assert.equal(clearRowHover(st), true);
    assert.equal(st.hoveredSession, null);
    assert.equal(st.closeGuard.isArmed(target), false);
    assert.equal(clearRowHover(st), false);
  });
});

describe("Child-count toggle keeps a fixed trailing slot", () => {
  // Distance from the toggle's right edge to the trailing column's right edge. The toggle stays put
  // only when this is identical in every hover / confirm / pin state of the row.
  const toggleRightOffset = (cells) => {
    assert.equal(cells[0]?.kind, "child-toggle", "the child-count toggle leads the trailing column");
    return cells.slice(1).reduce((sum, cell) => sum + TRAILING_SLOT_GAP + cell.width, 0);
  };
  const cellsOf = (row, opts) => orderedTrailingSlots(sessionTrailingSlots(row, { ...opts, childToggle: true }));
  const hoverCells = (cells) => cells.slice(1).flatMap((cell) => cell.cells ?? []).map((c) => c.kind);

  it("places a Session row's toggle in the same slot hovered or not, confirming or not, pinned or not", () => {
    const offsets = new Set();
    for (const status of ["idle", "working", "blocked", "done"]) {
      for (const pinned of [false, true]) {
        for (const state of [{}, { hovered: true }, { hovered: true, confirmingClose: true }]) {
          offsets.add(toggleRightOffset(cellsOf({ pinned, status }, state)));
        }
      }
    }
    assert.deepEqual([...offsets], [3 * TRAILING_SLOT_PX + 2 * TRAILING_SLOT_GAP + TRAILING_SLOT_GAP]);
  });

  it("places a Split Pane row's toggle in the same slot when detach and close appear", () => {
    const splitOpts = { pinnable: false, closable: true, detachable: true };
    const offsets = new Set();
    for (const status of ["idle", "working", "blocked"]) {
      for (const state of [{}, { hovered: true }, { hovered: true, confirmingClose: true }]) {
        offsets.add(toggleRightOffset(cellsOf({ status }, { ...splitOpts, ...state })));
      }
    }
    assert.equal(offsets.size, 1);
  });

  it("puts the hover buttons to the right of the toggle, never in its place", () => {
    const idleHover = cellsOf({ pinned: false, status: "idle" }, { hovered: true });
    assert.deepEqual(hoverCells(idleHover), ["button", "close"]);
    const liveHover = cellsOf({ pinned: true, status: "working" }, { hovered: true });
    assert.deepEqual(hoverCells(liveHover), ["status", "button", "close"]);
    const liveConfirm = cellsOf({ status: "blocked" }, { hovered: true, confirmingClose: true });
    assert.deepEqual(hoverCells(liveConfirm), ["status", "confirm"]);
    const idleRest = cellsOf({ pinned: false, status: "idle" }, {});
    assert.deepEqual(hoverCells(idleRest), []);
    for (const cells of [idleHover, liveHover, liveConfirm, idleRest]) {
      assert.equal(cells.filter((c) => c.kind === "child-toggle").length, 1);
    }
  });

  it("keeps the current trailing layout for rows without Child Terminals", () => {
    for (const status of ["idle", "working"]) {
      for (const state of [{}, { hovered: true }, { hovered: true, confirmingClose: true }]) {
        const row = { pinned: true, status };
        assert.deepEqual(
          orderedTrailingSlots(sessionTrailingSlots(row, { ...state, childToggle: false })),
          orderedTrailingSlots(sessionTrailingSlots(row, state)),
        );
        assert.equal(
          orderedTrailingSlots(sessionTrailingSlots(row, state)).some((c) => c.kind === "child-toggle"),
          false,
        );
      }
    }
  });

  it("gives a Session row a toggle exactly when it lists Child Terminals", () => {
    assert.equal(sessionTrailingSlots({ status: "idle", childTerminals: { count: 2 } }, {}).toggle?.kind, "child-toggle");
    assert.equal(sessionTrailingSlots({ status: "working", childTerminals: { count: 1 } }, { hovered: true }).toggle?.kind, "child-toggle");
    assert.equal(sessionTrailingSlots({ status: "idle", childTerminals: { count: 0 } }, {}).toggle, undefined);
    assert.equal(sessionTrailingSlots({ status: "idle" }, { hovered: true }).toggle, undefined);
  });

  it("renders the toggle through the shared trailing column on Session rows", () => {
    const rowsJs = readSessionRowViews();
    assert.match(rowsJs, /cell\.kind === "child-toggle"/);
    assert.equal(
      /\.when\(hasChildTerminals, \(el\) => el\.child\(childTerminalToggle/.test(rowsJs),
      false,
      "the toggle must not sit outside the trailing column, where hover chrome pushes it left",
    );
  });
});

describe("P1 Sidebar Safety & Deduplication — live End? guard, Inbox snippet dedup, and expanded split summary", () => {
  it("renders the armed End? pill with blocked styling; Confirm Guard owns the lifecycle (arbor-confirm-guard.test.js)", () => {
    // View wiring: session-rows.js renders confirmClosePill with t.blocked styling and sidebar.action.confirmEnd
    const rowsJs = readSessionRowViews();
    assert.match(rowsJs, /function confirmClosePill\(/);
    assert.match(rowsJs, /tr\("sidebar\.action\.confirmEnd"\)/);
    assert.match(rowsJs, /hexAlpha\(t\.blocked,/);
    assert.match(rowsJs, /rowState\.closeGuard\.step\(closeTarget,/);
  });

  it("never renders blocked snippets under Sidebar tree Session rows regardless of Inbox visibility", () => {
    assert.equal("shouldShowTreeBlockedSnippet" in sessionRowCore, false);

    const mainJs = fs.readFileSync(path.join(SIDEBAR_DIR, "main.js"), "utf8");
    const rowsJs = readSessionRowViews();
    assert.equal(/renderBlockedSnippet/.test(rowsJs), false);
    assert.equal(/arbor-snippet-/.test(rowsJs), false);
    assert.equal(/shouldShowTreeBlockedSnippet/.test(rowsJs), false);
    assert.equal(/\binboxVisible\b|\binboxBlockedKeys\b/.test(mainJs), false);
  });

  it("formats concise non-duplicating expanded split-parent summary and restores lead title + status when collapsed", () => {
    const claude = makeProgram("claude", "Claude Code", true);
    const codex = makeProgram("codex", "Codex", true);
    const gemini = makeProgram("gemini", "Gemini", true);
    const zsh = makeProgram("zsh", "zsh", false);

    assert.equal(
      formatExpandedSplitSummary({
        paneCount: 2,
        splitPanes: [{ program: claude }, { program: zsh }],
      }),
      "2 panes · Claude Code + zsh",
    );
    assert.equal(
      formatExpandedSplitSummary({
        paneCount: 3,
        splitPanes: [{ program: claude }, { program: zsh }, { program: zsh }],
      }),
      "3 panes · Claude Code + zsh",
    );
    assert.equal(
      formatExpandedSplitSummary({
        paneCount: 4,
        splitPanes: [{ program: claude }, { program: codex }, { program: gemini }, { program: zsh }],
      }),
      "4 panes · Claude Code + Codex +2",
    );
    assert.equal(
      formatExpandedSplitSummary({
        paneCount: 3,
        splitPanes: [{ program: null }, { program: null }, { program: null }],
      }),
      "3 panes",
    );
    assert.equal(
      formatExpandedSplitSummary(
        { paneCount: 2, splitPanes: [{ program: claude }, { program: zsh }] },
        "zh-CN",
      ),
      "2 个窗格 · Claude Code + zsh",
    );

    const rowsJs = readSessionRowViews();
    assert.match(rowsJs, /const isExpandedSplit = Boolean\(session\.splitExpanded && splitPanes\.length > 1\)/);
    assert.match(rowsJs, /const expandedSummary = isExpandedSplit \? formatExpandedSplitSummary\(session, locale\) : null/);
    assert.match(rowsJs, /suppressStatus: isExpandedSplit/);
  });
});
