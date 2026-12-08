// Tests for Default-expanded sidebar Split Panes with left-hand fold chevron,
// collapsed-only read-only ◫N badge, preserved 2-slot [Pin] [Status / ×] trailing chrome,
// zero-overlap hover '+' vs unparenthesized collapsed count swap, and <= 800-line view cap.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createArborController } from "../mods/arbor-sidebar/core/controller.js";
import {
  collapsedRowTrailingSlot,
  sessionSplitFoldView,
  sessionTrailingSlots,
} from "../mods/arbor-sidebar/core/session-row.js";
import { readSessionRowViews } from "./support/session-row-views.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SIDEBAR_DIR = path.resolve(HERE, "..", "mods", "arbor-sidebar");

function makeHost() {
  const calls = { run: [], shared: new Map() };
  const host = {
    run(cmd, args) {
      calls.run.push({ cmd, args });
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

describe("Sidebar Split Pane left fold chevron & collapsed-only ◫N badge", () => {
  it("projects left-hand fold chevron (▾ expanded / ▸ collapsed) and collapsed-only read-only ◫N badge from controller Sessions", () => {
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
          name: "arbor",
          named: false,
          folder: "/Users/alice/Projects/arbor",
          machine: null,
          branch: "feat/arbor-v2",
          active: true,
          status: null,
          tabs: [
            { id: "tab-split", index: 1, name: "Claude Code", named: false, active: true, status: "working", panes: 2, changed_at: 199_000 },
            { id: "tab-solo", index: 2, name: "zsh", named: false, active: false, status: null, panes: 1, changed_at: 198_000 },
            { id: "tab-mod", index: 3, name: "zsh", named: false, active: false, status: null, panes: 2, changed_at: 197_000 },
          ],
        },
      ],
      panes: [
        { pane: "p-1", terminal: "t-1", tab: "tab-split", title: "Refactor Focus Dock", cwd: "/Users/alice/Projects/arbor", status: "working", program: claude, focused: true },
        { pane: "p-2", terminal: "t-2", tab: "tab-split", title: "node --test --watch", cwd: "/Users/alice/Projects/arbor", status: null, program: zsh, focused: false },
        { pane: "p-3", terminal: "t-3", tab: "tab-solo", title: "~/Projects/arbor", cwd: "/Users/alice/Projects/arbor", status: null, program: zsh, focused: false },
        { pane: "p-4", terminal: "t-4", tab: "tab-mod", title: "~/Projects/arbor", cwd: "/Users/alice/Projects/arbor", status: null, program: zsh, focused: false },
        { pane: "p-5", terminal: null, mod: "notes", tab: "tab-mod", title: "Notes", cwd: null, status: null, program: null, focused: false },
      ],
      agents: [
        { address: "t-1", pane: "p-1", space: "sp-1", tab: "tab-split", status: "working", program: claude, title: "Refactor Focus Dock", seq: 5, focused: true },
      ],
      machines: [{ name: null, layout: "ready" }],
    };

    const vm1 = controller.sync(snapshot);
    const sessions1 = vm1.machines[0].nodes[0].children[0].sessions;
    const byTab1 = new Map(sessions1.map((s) => [s.tabId, s]));

    // Multi-pane Session defaults to expanded: S3 leading split glyph (morphs to ▾ on hover), NO right-side ◫N badge
    const splitExpanded = byTab1.get("tab-split");
    assert.deepEqual(sessionSplitFoldView(splitExpanded), {
      showChevron: true,
      chevronIcon: "chevron-down",
      chevronTooltip: "Collapse split panes",
      collapsedBadge: null,
      leadSlot: { kind: "split-glyph", tooltip: "Collapse split panes" },
    });

    // Single-pane and 1-terminal+mod Sessions: program icon only, no chevron, no badge
    assert.deepEqual(sessionSplitFoldView(byTab1.get("tab-solo")), {
      showChevron: false,
      chevronIcon: "chevron-right",
      chevronTooltip: "Expand split panes",
      collapsedBadge: null,
      leadSlot: { kind: "program" },
    });
    assert.deepEqual(sessionSplitFoldView(byTab1.get("tab-mod")), {
      showChevron: false,
      chevronIcon: "chevron-right",
      chevronTooltip: "Expand split panes",
      collapsedBadge: null,
      leadSlot: { kind: "program" },
    });

    // Manually fold multi-pane Session: leading S3 count frame badge ("2") at rest (morphs to ▸ on hover), zero right-side ◫2 badge
    const runCountBefore = calls.run.length;
    controller.toggleSplitExpand("tab-split");
    const splitFolded = controller.sync(snapshot).machines[0].nodes[0].children[0].sessions.find(
      (s) => s.tabId === "tab-split",
    );
    assert.equal(calls.run.length, runCountBefore);
    assert.deepEqual(sessionSplitFoldView(splitFolded), {
      showChevron: true,
      chevronIcon: "chevron-right",
      chevronTooltip: "Expand split panes",
      collapsedBadge: null,
      leadSlot: { kind: "split-count", count: 2, label: "2", tooltip: "Expand split panes" },
    });

    // Trailing chrome on live (`working`) session: preserves live status alongside guarded × on hover
    assert.deepEqual(sessionTrailingSlots({ ...splitExpanded, pinned: true }, { hovered: false }), {
      pin: { kind: "glyph" },
      status: { kind: "status", status: "working" },
    });
    assert.deepEqual(sessionTrailingSlots({ ...splitFolded, pinned: true }, { hovered: true }), {
      pin: { kind: "button", action: "unpin" },
      status: { kind: "status", status: "working" },
      close: { kind: "close", guarded: true },
    });
  });

  it("renders leading 15x15 S3 merged-session slot in session-rows.js without +21px spacer or right-side ◫N badge", () => {
    const rowsJs = readSessionRowViews();

    // Old interactive right-hand splitLabelChip and right-side collapsed badge are gone
    assert.equal(/function splitLabelChip\b/.test(rowsJs), false);
    assert.equal(/function renderCollapsedSplitBadge\b/.test(rowsJs), false);
    assert.equal(/function renderSplitFoldSlot\b/.test(rowsJs), false);

    // Leading 15x15 S3 slot wired to sessionSplitFoldView + controller.toggleSplitExpand
    assert.match(rowsJs, /sessionSplitFoldView\(session,\s*\{\s*hovered:\s*sessionHovered,\s*locale\s*\}\)/);
    assert.match(rowsJs, /arbor-split-fold-\$\{session\.tabId\}/);
    assert.match(rowsJs, /\.size\(15\)/);
    assert.match(rowsJs, /controller\.toggleSplitExpand\(session\.tabId\)/);
    assert.match(rowsJs, /function slotButton\(/);
    assert.equal(/function drawerButton\b/.test(rowsJs), false);
    assert.match(rowsJs, /function renderTreeConnectorCell\(/);

    const renderSessionBody = rowsJs.slice(rowsJs.indexOf("export function renderSession("));
    const leadIdx = renderSessionBody.indexOf("renderLeadingSessionSlot(");
    const titleIdx = renderSessionBody.indexOf("sessionTitleCell(");
    const trailingIdx = renderSessionBody.indexOf(".when(Boolean(trailing)");
    assert.ok(leadIdx > 0 && leadIdx < titleIdx && titleIdx < trailingIdx);
  });

  it("keeps every GPUI view module in arbor-sidebar strictly <= 800 lines", () => {
    const viewFiles = fs
      .readdirSync(SIDEBAR_DIR)
      .filter((name) => name.endsWith(".js"));
    assert.ok(viewFiles.length >= 10);
    for (const file of viewFiles) {
      const lineCount = fs.readFileSync(path.join(SIDEBAR_DIR, file), "utf8").split("\n").length;
      assert.ok(lineCount <= 800, `${file} has ${lineCount} lines (must be <= 800)`);
    }
  });
});

describe("Zero-overlap collapsed count vs hover '+' swap on Machine, Directory Group, and Branch Group", () => {
  it("projects unparenthesized count at rest (!hovered) and swaps in-place to '+' on hover across Machine, Directory Group, and Branch Group rows", () => {
    const { host } = makeHost();
    const controller = createArborController(host);
    const claude = makeProgram("claude", "Claude Code", true);

    const snapshot = {
      home: "/Users/alice",
      now: 300_000,
      spaces: [
        {
          id: "sp-1",
          index: 1,
          name: "alpha",
          named: false,
          folder: "/Users/alice/Projects/alpha",
          machine: null,
          branch: "main",
          active: true,
          status: null,
          tabs: [
            { id: "tab-a1", index: 1, name: "Claude Code", named: false, active: true, status: "working", panes: 1, changed_at: 299_000 },
            { id: "tab-a2", index: 2, name: "Claude Code", named: false, active: false, status: "idle", panes: 1, changed_at: 298_000 },
          ],
        },
        {
          id: "sp-2",
          index: 2,
          name: "beta",
          named: false,
          folder: "/Users/alice/Projects/beta",
          machine: null,
          branch: "main",
          active: false,
          status: null,
          tabs: [],
        },
        {
          id: "vps/sp-3",
          index: 1,
          name: "ops",
          named: false,
          folder: "/srv/ops",
          machine: "vps",
          branch: "main",
          active: false,
          status: null,
          tabs: [],
        },
      ],
      panes: [
        { pane: "p-a1", terminal: "t-a1", tab: "tab-a1", title: "Task 1", cwd: "/Users/alice/Projects/alpha", branch: "feat/one", status: "working", program: claude, focused: true },
        { pane: "p-a2", terminal: "t-a2", tab: "tab-a2", title: "Task 2", cwd: "/Users/alice/Projects/alpha", branch: "feat/one", status: null, program: claude, focused: false },
      ],
      agents: [],
      machines: [
        { name: null, layout: "ready" },
        { name: "vps", layout: "ready" },
      ],
      remoteMachines: [{ name: "vps", state: "connected", temporary: false }],
    };

    // Collapse remote machine, local directory group, and check unparenthesized count vs hover '+'
    const initialVm = controller.sync(snapshot);
    const localMachine = initialVm.machines.find((m) => m.isLocal);
    const dirGroup = localMachine.nodes[0];
    assert.equal(dirGroup.kind, "directory-group");
    assert.equal(dirGroup.totalWorkspaces, 2);

    controller.toggleMachine("vps");
    controller.toggleDirectoryGroup(dirGroup.key);
    const vm = controller.sync(snapshot);
    const collapsedRemote = vm.machines.find((m) => m.id === "vps");
    const collapsedDir = vm.machines.find((m) => m.isLocal).nodes[0];

    assert.equal(collapsedRemote.collapsed, true);
    assert.equal(collapsedRemote.totalWorkspaces, 1);
    assert.equal(collapsedDir.collapsed, true);
    assert.equal(collapsedDir.totalWorkspaces, 2);

    // Collapsed Machine header: unparenthesized count at rest, '+' on hover (zero overlap)
    assert.deepEqual(
      collapsedRowTrailingSlot({
        collapsed: collapsedRemote.collapsed,
        count: collapsedRemote.totalWorkspaces,
        hovered: false,
        canAdd: collapsedRemote.indicator.state === "connected",
      }),
      { kind: "count", label: "1" },
    );
    assert.deepEqual(
      collapsedRowTrailingSlot({
        collapsed: collapsedRemote.collapsed,
        count: collapsedRemote.totalWorkspaces,
        hovered: true,
        canAdd: collapsedRemote.indicator.state === "connected",
      }),
      { kind: "plus" },
    );

    // Expanded Machine header: empty at rest, '+' on hover
    assert.deepEqual(
      collapsedRowTrailingSlot({ collapsed: false, count: 2, hovered: false, canAdd: true }),
      { kind: "empty" },
    );
    assert.deepEqual(
      collapsedRowTrailingSlot({ collapsed: false, count: 2, hovered: true, canAdd: true }),
      { kind: "plus" },
    );

    // Disconnected Machine header (canAdd: false): never shows overlapping count or '+'
    assert.deepEqual(
      collapsedRowTrailingSlot({ collapsed: true, count: 3, hovered: false, canAdd: false }),
      { kind: "empty" },
    );
    assert.deepEqual(
      collapsedRowTrailingSlot({ collapsed: true, count: 3, hovered: true, canAdd: false }),
      { kind: "empty" },
    );

    // Collapsed Directory Group: unparenthesized count at rest, '+' on hover
    assert.deepEqual(
      collapsedRowTrailingSlot({
        collapsed: collapsedDir.collapsed,
        count: collapsedDir.totalWorkspaces,
        hovered: false,
        canAdd: true,
      }),
      { kind: "count", label: "2" },
    );
    assert.deepEqual(
      collapsedRowTrailingSlot({
        collapsed: collapsedDir.collapsed,
        count: collapsedDir.totalWorkspaces,
        hovered: true,
        canAdd: true,
      }),
      { kind: "plus" },
    );

    // Collapsed Branch Group: unparenthesized count (no parens!) at rest, '+' on hover
    assert.deepEqual(
      collapsedRowTrailingSlot({ collapsed: true, count: 2, hovered: false, canAdd: true }),
      { kind: "count", label: "2" },
    );
    assert.deepEqual(
      collapsedRowTrailingSlot({ collapsed: true, count: 2, hovered: true, canAdd: true }),
      { kind: "plus" },
    );

    // Zero count collapsed row renders empty at rest and '+' on hover
    assert.deepEqual(
      collapsedRowTrailingSlot({ collapsed: true, count: 0, hovered: false, canAdd: true }),
      { kind: "empty" },
    );
  });

  it("wires fixed 20x20 trailing slots through collapsedRowTrailingSlot in sidebar-tree.js without absolute '+' overlap or parenthesized branch counts", () => {
    const treeJs = fs.readFileSync(path.join(SIDEBAR_DIR, "sidebar-tree.js"), "utf8");

    // Uses fixed in-flow trailing slot instead of absolute navigatorPlusButton overlay
    assert.equal(/navigatorPlusButton/.test(treeJs), false, "sidebar-tree.js must not overlay absolute navigatorPlusButton on top of counts");
    assert.equal(/\(\$\{bg\.sessions\.length\}\)/.test(treeJs), false, "Branch Group must not render parenthesized inline counts");

    // All three row renderers call collapsedRowTrailingSlot
    assert.equal(
      (treeJs.match(/collapsedRowTrailingSlot\(/g) ?? []).length,
      3,
      "Machine, Directory Group, and Branch Group must each project their trailing slot via collapsedRowTrailingSlot",
    );
    assert.match(treeJs, /function renderMetaTrailingSlot\(/);
    assert.match(treeJs, /\.size\(TRAILING_SLOT_PX\)/);
  });

  it("renders Variant A first-run empty state onboarding guide with localized heading, summary, Open Folder… CTA, and 3 shortcut cues", () => {
    const treeJs = fs.readFileSync(path.join(SIDEBAR_DIR, "sidebar-tree.js"), "utf8");
    const emptyBlock = treeJs.slice(treeJs.indexOf("export function renderEmptyTree("));
    assert.match(emptyBlock, /tr\("sidebar\.empty\.heading"\)/);
    assert.match(emptyBlock, /tr\("sidebar\.empty\.description"\)/);
    assert.match(emptyBlock, /\.line_height\("16px"\)/);
    assert.match(emptyBlock, /\.whitespace_normal\(\)/);
    assert.match(emptyBlock, /mods\/workspace-chrome\/folder-plus\.svg/);
    assert.match(emptyBlock, /tr\("sidebar\.empty\.openFolder"\)/);
    assert.match(emptyBlock, /tr\("sidebar\.empty\.shortcutSwitcher"\)/);
    assert.match(emptyBlock, /mac \? "⌘K" : "Ctrl\+K"/);
    assert.match(emptyBlock, /tr\("sidebar\.empty\.shortcutBrowse"\)/);
    assert.match(emptyBlock, /tr\("sidebar\.empty\.shortcutRename"\)/);
    assert.match(emptyBlock, /tr\("sidebar\.empty\.shortcutRenameKey"\)/);
    assert.ok(treeJs.split("\n").length <= 800, "sidebar-tree.js must stay <= 800 lines");
  });
});
