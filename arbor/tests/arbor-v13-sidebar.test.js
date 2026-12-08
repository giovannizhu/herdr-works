import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  estimateQuickLaunchHeight,
  estimateWorkspaceMenuHeight,
} from "../mods/arbor-sidebar/core/quick-launch.js";
import * as attention from "../mods/arbor-sidebar/core/attention.js";
import {
  ACCENT_PALETTE_KEYS,
  isLightTheme,
  resolveAccentHex,
  resolveAccentSpineHex,
} from "../mods/arbor-sidebar/core/accent.js";
import { hexAlpha } from "../mods/arbor-sidebar/core/color.js";
import { readSessionRowViews } from "./support/session-row-views.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const sidebarDir = path.resolve(here, "..", "mods", "arbor-sidebar");
const readSidebar = (rel) => fs.readFileSync(path.join(sidebarDir, rel), "utf8");

function extractBlock(source, marker, nextMarker) {
  const start = source.indexOf(marker);
  assert.notEqual(start, -1, `Expected marker "${marker}"`);
  const end = nextMarker ? source.indexOf(nextMarker, start + marker.length) : source.length;
  assert.notEqual(end, -1, `Expected end marker "${nextMarker}"`);
  return source.slice(start, end);
}

describe("Arbor v1.3 — Popup Height Sizing Fix", () => {
  it("computes bounded explicit pixel heights for short, loading, and tall quick-launch popups", () => {
    // Minimal empty menu clamps to floor 132px
    assert.equal(
      estimateQuickLaunchHeight({
        agentCount: 0,
        agentsLoading: false,
        hasTerminal: false,
        hasWorktree: false,
      }),
      132,
    );

    // 0 agents + Terminal + Worktree = 50 + 12 + 0 + 0 + 9 + 32 + 32 + 4 = 139px
    assert.equal(
      estimateQuickLaunchHeight({
        agentCount: 0,
        agentsLoading: false,
        hasTerminal: true,
        hasWorktree: true,
      }),
      139,
    );

    // 0 agents loading + Terminal + Worktree = 139 + 30 = 169px
    assert.equal(
      estimateQuickLaunchHeight({
        agentCount: 0,
        agentsLoading: true,
        hasTerminal: true,
        hasWorktree: true,
      }),
      169,
    );

    // 3 agents + Terminal + Worktree = 139 + 96 = 235px
    assert.equal(
      estimateQuickLaunchHeight({
        agentCount: 3,
        agentsLoading: false,
        hasTerminal: true,
        hasWorktree: true,
      }),
      235,
    );

    // Tall list clamps cleanly at 352px (fits inside 360px popup cap)
    assert.equal(
      estimateQuickLaunchHeight({
        agentCount: 12,
        agentsLoading: false,
        hasTerminal: true,
        hasWorktree: true,
      }),
      352,
    );
  });

  it("computes bounded explicit pixel heights for active, dormant, and tall workspace-menu popups", () => {
    // Active workspace with folder and 0 recent sessions:
    // 50 + 12 + 0 + 25 + 32 + 9 + 78 + 9 + 32 + 32 + 32 + 8 = 319px
    assert.equal(
      estimateWorkspaceMenuHeight({
        dormant: false,
        hasFolder: true,
        hasPrimaryAgent: false,
        recentSessionCount: 0,
      }),
      319,
    );

    // Active workspace without folder and 0 recent sessions: 319 - 32 = 287px (>= 240px floor)
    assert.equal(
      estimateWorkspaceMenuHeight({
        dormant: false,
        hasFolder: false,
        hasPrimaryAgent: false,
        recentSessionCount: 0,
      }),
      287,
    );

    // Dormant workspace with folder, primary agent, and 0 recent sessions:
    // 319 + (32 + 32 + 9) = 392px
    assert.equal(
      estimateWorkspaceMenuHeight({
        dormant: true,
        hasFolder: true,
        hasPrimaryAgent: true,
        recentSessionCount: 0,
      }),
      392,
    );

    // Dormant workspace with folder, no primary agent, and 1 recent session:
    // 50 + 12 + (0 + 32 + 9) + 25 + 44 + 9 + 78 + 9 + 32 + 32 + 32 + 8 = 372px
    assert.equal(
      estimateWorkspaceMenuHeight({
        dormant: true,
        hasFolder: true,
        hasPrimaryAgent: false,
        recentSessionCount: 1,
      }),
      372,
    );

    // Tall history clamps cleanly at 432px (fits inside 440px popup cap)
    assert.equal(
      estimateWorkspaceMenuHeight({
        dormant: false,
        hasFolder: true,
        hasPrimaryAgent: true,
        recentSessionCount: 8,
      }),
      432,
    );
  });

  it("uses explicit .w_full().min_h(0).h(height) on renderPopupShell (never .size_full()) and passes computed heights", () => {
    const overlaysJs = readSidebar("overlays.js");
    const menuViewJs = readSidebar("workspace-menu-view.js");
    const shellBlock = extractBlock(
      menuViewJs,
      "function renderPopupShell(",
      "export function renderQuickLaunchMenu(",
    );

    assert.equal(/\.size_full\(\)/.test(shellBlock), false, "renderPopupShell must never use .size_full() on indefinite popup host");
    assert.match(shellBlock, /\.w_full\(\)\s*\.min_h\(0\)\s*\.h\(height\)/);
    assert.match(shellBlock, /\.flex_1\(\)\s*\.min_h\(0\)[\s\S]*?\.overflow_y_scrollbar\(\)/);

    const qlBlock = extractBlock(
      menuViewJs,
      "export function renderQuickLaunchMenu(",
      "export function renderWorkspaceMenu(",
    );
    assert.match(qlBlock, /estimateQuickLaunchHeight\(/);
    assert.match(qlBlock, /height:\s*popupHeight/);

    const wsBlock = extractBlock(
      menuViewJs,
      "export function renderWorkspaceMenu(",
      null,
    );
    assert.match(wsBlock, /estimateWorkspaceMenuHeight\(/);
    assert.match(wsBlock, /height:\s*popupHeight/);

    // Pure helpers live in core/quick-launch.js without redundant pass-through re-export in overlays.js
    assert.equal(
      /export\s*\{[\s\S]*estimateQuickLaunchHeight[\s\S]*\}/.test(overlaysJs),
      false,
      "overlays.js must not carry an unused re-export of height estimators",
    );
  });
});

describe("Arbor v1.3 — Spine-Mounted Git Subtitle", () => {
  it("attaches Workspace children directly to the 1.5px colored spine (.pl(0)) and passes spineColor + isFirst to Branch Groups", () => {
    const treeJs = readSidebar("sidebar-tree.js");
    const wsBlock = extractBlock(treeJs, "export function renderWorkspace(", "export function renderTreeNodes(");

    assert.match(wsBlock, /\.ml\(indent \+ WORKSPACE_CHILDREN_INDENT_PX\)/);
    assert.match(wsBlock, /\.pl\(0\)/);
    assert.equal(/\.pl\(8\)/.test(wsBlock), false, "childrenContainer must attach directly to the colored spine without pl(8)");
    assert.match(wsBlock, /view\.renderSession\(t,\s*s,\s*0,\s*10/);
    assert.match(
      wsBlock,
      /ws\.branchGroups\.flatMap\(\(bg,\s*idx\)\s*=>\s*[\s\S]*?renderBranchGroup\(t,\s*bg,\s*ws\.name,\s*spineColor,\s*idx === 0,\s*ctx\)/,
    );
  });

  it("renders Branch Group as a spine-mounted subtitle with horizontal tick, no chip box, worktree mount tag, and 12px aligned sessions", () => {
    const treeJs = readSidebar("sidebar-tree.js");
    const bgBlock = extractBlock(treeJs, "export function renderBranchGroup(", "export function renderWorkspace(");

    // Signature accepts spineColor and isFirst; zero boxed chip / chipBg / folder chevron
    assert.match(bgBlock, /^export function renderBranchGroup\(t, bg, workspaceName = "", spineColor = null, isFirst = false, ctx\)/);
    assert.equal(/chipBg/.test(bgBlock), false, "Branch Group must remove boxed chipBg completely");
    assert.equal(/\.max_w\(168\)/.test(bgBlock), false, "Branch Group must remove boxed chip max_w(168)");
    assert.equal(/chevron-/.test(bgBlock), false, "Branch Group must not render folder chevron");

    // Mount subtitle geometry & spine T-junction tick
    assert.match(bgBlock, /\.h\(20\)/);
    assert.match(bgBlock, /\.mt\(isFirst \? SPACE\.s1 : SPACE\.s3\)/);
    assert.match(bgBlock, /\.mb\(SPACE\.s1\)/);
    assert.match(bgBlock, /\.pl\(0\)/);
    assert.match(bgBlock, /\.pr\(ROW_TRAILING_PAD_PX\)/);
    assert.match(bgBlock, /\.gap\(SPACE\.s2\)/);
    assert.match(bgBlock, /\.rounded\(RADIUS\.sm\)/);
    assert.match(bgBlock, /div\(\)\.w\(BRANCH_SESSION_INDENT_PX - SPACE\.s2\)\.h\(1\.5\)\.flex_none\(\)\.bg\(/);

    // Subtitle icon, muted 11px branch label, worktree mount tag, unparenthesized trailing count <-> hover '+'
    assert.match(bgBlock, /git-branch\.svg"\)[\s\S]*?\.size\(10\)[\s\S]*?\.text_color\(t\.dim\)/);
    assert.match(bgBlock, /\.text_size\(TYPE\.sm\)[\s\S]*?\.font_medium\(\)[\s\S]*?\.text_color\(bg\.collapsed \? t\.dim : t\.muted\)/);
    assert.match(bgBlock, /"· worktree"/);
    assert.match(bgBlock, /collapsedRowTrailingSlot\(/);
    assert.match(bgBlock, /count:\s*bg\.sessions\.length/);
    assert.match(bgBlock, /hovered:\s*rowHovered/);
    assert.equal(/\(\$\{bg\.sessions\.length\}\)/.test(bgBlock), false);

    // Mounted sessions aligned at 12px directly under ⎇ branch icon
    assert.match(bgBlock, /view\.renderSession\(t,\s*s,\s*0,\s*BRANCH_SESSION_INDENT_PX/);
  });
});

describe("Arbor v1.3 — Inbox Needs-You Clean Row & Tooltip", () => {
  it("formats Inbox blocked tooltips as title · Needs you · workspaceName · ⎇ branch · machine", () => {
    assert.equal(typeof attention.formatInboxBlockedTooltip, "function");
    assert.equal(attention.formatInboxBlockedTooltip(null), "");
    assert.equal(
      attention.formatInboxBlockedTooltip({
        title: "Approve migration",
        workspaceName: "api",
        branch: "feat/inbox",
        machine: null,
      }),
      "Approve migration · Needs you · api · ⎇ feat/inbox · This computer",
    );
    assert.equal(
      attention.formatInboxBlockedTooltip({
        title: "Deploy approval",
        workspaceName: "ops",
        branch: null,
        machine: "buildbox",
      }),
      "Deploy approval · Needs you · ops · buildbox",
    );
  });

  it("removes the middle workspace+machine row from Inbox blocked items and attaches formatInboxBlockedTooltip", () => {
    const inboxBlock = readSidebar("sidebar-inbox.js");

    assert.match(inboxBlock, /formatInboxBlockedTooltip/);
    assert.match(inboxBlock, /\.tooltip\(formatInboxBlockedTooltip\(item,\s*locale\)\)/);
    assert.equal(/vm\.showMachineHeaders && item\.machine/.test(inboxBlock), false, "Inbox blocked card must drop middle workspace+machine row");
    assert.equal(/item\.workspaceName/.test(inboxBlock), false, "Inbox blocked card must not render workspaceName inline");
  });
});

describe("Arbor v1.3 — Needs-You Blocked Vertical Line Alignment & Single-Owner Accent Spine", () => {
  it("keeps the 6px spine gap on Sidebar Tree rows and never renders blocked snippets under tree Session rows", () => {
    const rowsJs = readSessionRowViews();
    const splitBlock = extractBlock(rowsJs, "renderSplitPane(", "renderSession(");
    const sessionBlock = extractBlock(rowsJs, "export function renderSession(", null);
    const subBlock = extractBlock(rowsJs, "renderChildTerminal(", "renderSplitPane(");

    // Blocked snippets live only in Inbox cards & Peek Windows, never beneath tree Session rows
    assert.equal(/renderBlockedSnippet/.test(rowsJs), false);
    assert.equal(/arbor-snippet-/.test(rowsJs), false);

    // Session, Split Pane, and Child Terminal rows keep a 6px margin gap from the .pl(0) colored spine
    // while preserving the exact icon/title x-coordinate (SPACE.s3 + insetRowPadLeft(indent) === indent)
    assert.match(sessionBlock, /\.ml\(SPACE\.s3\)\s*\.pl\(insetRowPadLeft\(indent\)\)/);
    assert.match(splitBlock, /\.ml\(SPACE\.s3\)\s*\.pl\(insetRowPadLeft\(nestedIndent\)\)/);
    assert.match(subBlock, /\.ml\(SPACE\.s3\)\s*\.pl\(insetRowPadLeft\(baseIndent\)\)/);
  });

  it("uses 14px programIcon on both Inbox blocked/done rows and aligns Inbox blocked snippet border_l(2) under logo center with translucent Workspace Accent spine color", () => {
    const inboxBlock = readSidebar("sidebar-inbox.js");

    // Both blockedItems and doneItems use 14px programIcon
    assert.equal((inboxBlock.match(/programIcon\(item\.program,\s*INBOX_ICON_PX,/g) ?? []).length, 2);
    assert.match(inboxBlock, /const INBOX_ICON_PX = 14;/);
    assert.equal(/programIcon\(item\.program,\s*13,/.test(inboxBlock), false);

    // Card inner layout: 6px swatch [0..6] + 6px gap + 14px icon [12..26] (center=19) + 6px gap + title at 32
    // Snippet: ml(18) + border_l(2) [18..20] (center=19) + pl(12) -> text at 32
    assert.match(inboxBlock, /\.ml\(SNIPPET_RULE_INSET\)/);
    assert.match(inboxBlock, /\.pl\(SPACE\.s6\)/);
    assert.equal(/\.ml\(31\)/.test(inboxBlock), false);
    assert.match(inboxBlock, /\.border_l\(SNIPPET_RULE_PX\)\s*\.border_color\(resolveAccentSpineHex\(item\.accentKey,\s*t\)\)/);
    assert.equal(/\.border_color\(t\.blocked\)/.test(inboxBlock), false);
  });

  it("derives translucent Workspace Accent spine hex for every palette key in dark/light themes from one mirrored owner", () => {
    const darkTheme = { chrome: "#18181b", background: "#111114" };
    const lightTheme = { chrome: "#f5f5f7", background: "#ffffff" };
    assert.equal(isLightTheme(darkTheme), false);
    assert.equal(isLightTheme(lightTheme), true);

    for (const key of [...ACCENT_PALETTE_KEYS, "unknown-fallback", null]) {
      for (const theme of [darkTheme, lightTheme]) {
        const expected = hexAlpha(resolveAccentHex(key, theme), isLightTheme(theme) ? "66" : "4d");
        const actual = resolveAccentSpineHex(key, theme);
        assert.equal(actual, expected, `spine hex mismatch for key=${String(key)} light=${isLightTheme(theme)}`);
        assert.match(actual, /^#[0-9a-f]{8}$/i);
      }
    }

    // Both sidebar-tree.js and sidebar-inbox.js consume resolveAccentSpineHex (single owner)
    const treeJs = readSidebar("sidebar-tree.js");
    const inboxJs = readSidebar("sidebar-inbox.js");
    assert.match(treeJs, /resolveAccentSpineHex\(ws\.accentKey,\s*t\)/);
    assert.equal(/hexAlpha\(\s*resolveAccentHex\(/.test(treeJs), false);
    assert.match(inboxJs, /resolveAccentSpineHex\(item\.accentKey,\s*t\)/);
    assert.equal(/hexAlpha\(\s*resolveAccentHex\(/.test(inboxJs), false);

    // Byte-for-byte mirror parity of core/accent.js across every mod declared in arbor/mirrors.json
    const arborRoot = path.resolve(here, "..");
    const mirrors = JSON.parse(fs.readFileSync(path.join(arborRoot, "mirrors.json"), "utf8"));
    const accentGroup = mirrors.groups.find((g) => g.file === "core/accent.js");
    assert.ok(accentGroup && accentGroup.mods.length >= 3, "expected core/accent.js mirror group");
    const canonical = fs.readFileSync(path.join(arborRoot, "mods", accentGroup.mods[0], accentGroup.file), "utf8");
    for (const mod of accentGroup.mods.slice(1)) {
      const copy = fs.readFileSync(path.join(arborRoot, "mods", mod, accentGroup.file), "utf8");
      assert.equal(copy, canonical, `core/accent.js mirror drift in ${mod}`);
    }
  });
});
