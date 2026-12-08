import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  createArborController,
  describeMachineIndicator,
} from "../mods/arbor-sidebar/core/controller.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const sidebarDir = path.resolve(here, "..", "mods", "arbor-sidebar");
const readSidebar = (rel) => fs.readFileSync(path.join(sidebarDir, rel), "utf8");

function makeFakeFs(initialFiles = {}) {
  const files = new Map(Object.entries(initialFiles));
  const port = {
    appHome: () => "/fake/herdr-home",
    async mkdir() {},
    async readTextFile(p) {
      return files.has(p) ? files.get(p) : null;
    },
    async writeTextFile(p, text, expected) {
      const current = files.has(p) ? files.get(p) : null;
      if (current !== expected) throw new Error(`CAS mismatch for ${p}`);
      files.set(p, text);
      return null;
    },
  };
  return { port, files };
}

function makeHost(fakeFs = makeFakeFs()) {
  const calls = { run: [], shared: new Map(), storage: new Map(), dirty: 0 };
  const host = {
    appHome: fakeFs.port.appHome,
    mkdir: fakeFs.port.mkdir,
    readTextFile: fakeFs.port.readTextFile,
    writeTextFile: fakeFs.port.writeTextFile,
    onDirty() {
      calls.dirty += 1;
    },
    run(cmd, args) {
      calls.run.push({ cmd, args });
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
    async exec() {
      return { code: 128, stdout: "", stderr: "not a git repo" };
    },
  };
  return { host, calls, fakeFs };
}

function extractBlock(source, marker, nextMarker) {
  const start = source.indexOf(marker);
  assert.notEqual(start, -1, `Expected marker "${marker}"`);
  const end = nextMarker ? source.indexOf(nextMarker, start + marker.length) : source.length;
  assert.notEqual(end, -1, `Expected end marker "${nextMarker}"`);
  return source.slice(start, end);
}

describe("Arbor v1.2 — Quiet Machine Eyebrow & Indicators", () => {
  it("maps connected -> tone:'connected' and unreachable -> tone:'offline' in describeMachineIndicator", () => {
    assert.deepEqual(describeMachineIndicator("connected"), {
      state: "connected",
      tone: "connected",
      text: null,
      spin: false,
      muted: false,
    });
    assert.deepEqual(describeMachineIndicator("connecting"), {
      state: "connecting",
      tone: "working",
      text: "connecting",
      spin: true,
      muted: false,
    });
    assert.deepEqual(describeMachineIndicator("loading"), {
      state: "connecting",
      tone: "working",
      text: "connecting",
      spin: true,
      muted: false,
    });
    assert.deepEqual(describeMachineIndicator("needs_login"), {
      state: "needs_login",
      tone: "blocked",
      text: "needs login",
      spin: false,
      muted: false,
    });
    assert.deepEqual(describeMachineIndicator("unreachable"), {
      state: "unreachable",
      tone: "offline",
      text: "offline",
      spin: false,
      muted: true,
    });
  });

  it("renders unboxed Machine eyebrows with emerald connected icon, hairline separator, and degraded-only status badges", () => {
    const treeJs = readSidebar("sidebar-tree.js");
    const block = extractBlock(treeJs, "export function renderMachineHeader(", "export function renderBranchGroup(");

    // No raised card box or circular status dot on the Machine header row
    assert.equal(/\.bg\(t\.raised\)/.test(block.split("if (!machine.loginCommand")[0]), false);
    assert.equal(/\.border\(1\)/.test(block.split("if (!machine.loginCommand")[0]), false);
    assert.equal(/\.size\(7\)\s*\.rounded\(3\.5\)/.test(block), false);

    // Subtle top hairline separator for subsequent machines
    assert.match(block, /!isFirst/);
    assert.match(block, /\.mt\(SPACE\.s4\)/);
    assert.match(block, /\.pt\(SPACE\.s3\)/);
    assert.match(block, /\.border_t\(1\)/);

    // Emerald connected tint (light/dark, ADR-0003) and theme-token offline color (no hardcoded red hex)
    assert.match(block, /readyInk\(t\)/);
    assert.match(block, /t\.ansi1 \?\? t\.blocked/);
    assert.equal(/#c43838|#e05d5d/.test(block), false);

    // Eyebrow sizing & collapsed count vs hover '+' swap on connected machines
    assert.match(block, /\.h\(24\)/);
    assert.match(block, /\.text_size\(TYPE\.sm\)/);
    assert.match(block, /collapsedRowTrailingSlot\(/);
    assert.match(block, /count:\s*machine\.totalWorkspaces/);
  });
});

describe("Arbor v1.2 — Scrollable Overlays & Wrapped Rounded Swatches", () => {
  it("tracks overlayScroll in main.js and releases both scroll handles safely on close()", () => {
    const mainJs = readSidebar("main.js");
    assert.match(mainJs, /this\.overlayScroll\s*=\s*ScrollHandle\.new\(\)/);
    assert.match(mainJs, /scrollHandle:\s*this\.overlayScroll/);
    assert.match(mainJs, /this\.scroll\?\.release\?\.\(\)/);
    assert.match(mainJs, /this\.overlayScroll\?\.release\?\.\(\)/);
  });

  it("gives workspace-menu, quick-launch, and settings unified scrollable bodies without nested scroll traps and wraps rounded-square swatches", () => {
    const overlaysJs = readSidebar("overlays.js");
    const menuViewJs = readSidebar("workspace-menu-view.js");

    // accentSwatch export with rounded square geometry (dead accentBar removed)
    assert.match(overlaysJs, /export function accentSwatch\(/);
    assert.match(overlaysJs, /import \{ ACCENT_SWATCH_RADIUS, resolveAccentHex \} from \"\.\/core\/accent\.js\"[\s\S]*?\.rounded\(ACCENT_SWATCH_RADIUS\)/);
    assert.equal(/export function accentBar/.test(overlaysJs), false);

    // Shared popup shell owns explicit w_full + min_h(0) + h(height) + unified scrollable body with track_scroll
    const shellBlock = extractBlock(menuViewJs, "function renderPopupShell(", "export function renderQuickLaunchMenu(");
    assert.match(shellBlock, /\.w_full\(\)[\s\S]*?\.min_h\(0\)[\s\S]*?\.h\(height\)[\s\S]*?\.bg\(t\.popover\)/);
    assert.match(shellBlock, /\.flex_1\(\)[\s\S]*?\.min_h\(0\)[\s\S]*?\.overflow_y_scrollbar\(\)/);
    assert.match(shellBlock, /\.track_scroll\(overlayState\.scrollHandle\)/);

    // Quick launch delegates to shared scrollable popup shell
    const qlBlock = extractBlock(menuViewJs, "export function renderQuickLaunchMenu(", "export function renderWorkspaceMenu(");
    assert.match(qlBlock, /return renderPopupShell\(/);
    assert.match(qlBlock, /arbor-quick-launch-body/);

    // Workspace menu delegates to shared scrollable popup shell (no nested max_h(192) scrollbar) + wrapped square swatches
    const wsBlock = extractBlock(menuViewJs, "export function renderWorkspaceMenu(", null);
    assert.match(wsBlock, /return renderPopupShell\(/);
    assert.match(wsBlock, /arbor-workspace-menu-body/);
    assert.equal(/\.max_h\(192\)/.test(wsBlock), false, "workspace menu must not trap wheel scrolling inside a nested max_h(192) list");
    assert.equal(
      (wsBlock.match(/\.overflow_y_scrollbar\(\)/g) ?? []).length,
      0,
      "workspace menu must rely on the single unified scrollable shell body",
    );
    assert.match(wsBlock, /accentSwatch\(t,\s*effectiveAccentKey,\s*\{\s*dormant:\s*Boolean\(dormant\),\s*size:\s*8\s*\}\)/);
    assert.match(wsBlock, /\.flex_wrap\(\)[\s\S]*?\.gap_x\(SPACE\.s2\)[\s\S]*?\.gap_y\(SPACE\.s2\)/);
    assert.match(wsBlock, /\.size\(18\)[\s\S]*?\.rounded\(RADIUS\.sm\)/);
    assert.match(wsBlock, /\.size\(12\)\.rounded\(RADIUS\.sm\)/);

    // Settings dialog body tracks scrollHandle (extracted into settings-dialog.js)
    const settingsDialogJs = readSidebar("settings-dialog.js");
    assert.match(settingsDialogJs, /arbor-settings-body[\s\S]*?\.track_scroll\(overlayState\.scrollHandle\)/);
  });
});

describe("Arbor v1.2 — Workspace trailing slots", () => {
  it("keeps `+` in the last slot, shows collapsed status there until hover, and moves Archive to the menu", () => {
    const treeJs = readSidebar("sidebar-tree.js");
    const wsBlock = extractBlock(treeJs, "export function renderWorkspace(", "export function renderTreeNodes(");

    // Archive is reached only through the right-click Workspace menu, never a hover button.
    assert.doesNotMatch(wsBlock, /archive\.svg|archiveWorkspace|arbor-ws-archive-/);
    assert.match(readSidebar("workspace-menu-view.js"), /arbor-menu-archive-ws/);

    // Hover pin toggle in slot -2 writes through the Pin Store.
    assert.match(wsBlock, /arbor-ws-pin-\$\{ws\.key\}/);
    assert.match(wsBlock, /controller\.pins\?\.apply\(\{ type: "toggle", item: \{ kind: "workspace", key: ws\.key \} \}\)/);

    // Slot -1: status only when collapsed and not hovered, otherwise the always-present `+`.
    assert.match(wsBlock, /status && !hovered\s*\?\s*trailingCell\(statusPill\(/);
    assert.match(wsBlock, /:\s*renderPlusSlot\(t, target, ctx, \{ rowHovered: hovered \}\)/);
    assert.match(wsBlock, /status: ws\.collapsed && ws\.status && ws\.status !== "idle" \? ws\.status : null/);

    // Both dormant and active rows go through the same trailing composer.
    const dormantPart = wsBlock.split("const titleContent")[0];
    const activePart = wsBlock.split("const titleContent")[1];
    assert.match(dormantPart, /withTrailing\(h_flex\(\)/);
    assert.match(activePart, /withTrailing\(wsRowBase/);
  });
});

describe("Arbor v1.2 — 4-Archetype Tree, Rounded Color Squares, Colored Spine & Featherlight Git Chip", () => {
  it("formats Directory Groups with trailing '/', 22px height, small dim label, and 9px chevron", () => {
    const treeJs = readSidebar("sidebar-tree.js");
    const treeBlock = extractBlock(treeJs, "export function renderTreeNodes(", "export function renderEmptyTree(");
    assert.match(treeBlock, /endsWith\("\/"\)/);
    assert.match(treeBlock, /\.h\(22\)/);
    assert.match(treeBlock, /\.text_size\(TYPE\.sm\)/);
    assert.match(treeBlock, /\.size\(9\)/);
  });

  it("renders Workspace 8x8 rounded squares, semibold 13px title, and a 1.5px Colored Vertical Spine aligned under the swatch center", () => {
    const treeJs = readSidebar("sidebar-tree.js");
    const wsBlock = extractBlock(treeJs, "export function renderWorkspace(", "export function renderTreeNodes(");

    assert.match(wsBlock, /accentSwatch\(t,\s*ws\.accentKey,\s*\{\s*dormant:\s*true,\s*size:\s*8\s*\}\)/);
    assert.match(wsBlock, /accentSwatch\(t,\s*ws\.accentKey,\s*\{\s*size:\s*8\s*\}\)/);
    assert.equal((wsBlock.match(/\.font_semibold\(\)/g) ?? []).length >= 2, true);
    assert.match(wsBlock, /arbor-ws-children-\$\{ws\.key\}/);
    assert.match(wsBlock, /\.ml\(indent \+ WORKSPACE_CHILDREN_INDENT_PX\)/);
    assert.match(wsBlock, /\.pl\(0\)/);
    assert.match(wsBlock, /\.border_l\(1\.5\)/);
    assert.match(wsBlock, /resolveAccentSpineHex\(ws\.accentKey,\s*t\)/);
    assert.equal(/hexAlpha\(\s*resolveAccentHex\(/.test(wsBlock), false);
    assert.match(wsBlock, /view\.renderSession\(t,\s*s,\s*0,\s*10/);
  });

  it("renders Branch Group as a spine-mounted Git subtitle without folder chevrons or boxes and indents its sessions cleanly", () => {
    const treeJs = readSidebar("sidebar-tree.js");
    const bgBlock = extractBlock(treeJs, "export function renderBranchGroup(", "export function renderWorkspace(");

    // Clean signature with spineColor & isFirst, no folder chevron triangle, and no hard border box
    assert.match(bgBlock, /^export function renderBranchGroup\(t, bg, workspaceName = "", spineColor = null, isFirst = false, ctx\)/);
    assert.equal(/chevron-/.test(bgBlock), false, "Branch Group must drop folder-style chevron");
    assert.equal(/\.border\(1\)/.test(bgBlock), false, "Branch Group subtitle must stay borderless");

    // Spine-mounted subtitle tick + muted branch label + worktree mount tag + indented sessions
    assert.match(bgBlock, /\.h\(20\)/);
    assert.match(bgBlock, /div\(\)\.w\(BRANCH_SESSION_INDENT_PX - SPACE\.s2\)\.h\(1\.5\)\.flex_none\(\)\.bg\(/);
    assert.match(bgBlock, /\.flex_shrink_1\(\)\s*\.min_w\(0\)/);
    assert.match(bgBlock, /\.rounded\(RADIUS\.sm\)/);
    assert.match(bgBlock, /git-branch\.svg/);
    assert.match(bgBlock, /"· worktree"/);
    assert.match(bgBlock, /collapsedRowTrailingSlot\(/);
    assert.match(bgBlock, /count:\s*bg\.sessions\.length/);
    assert.equal(/\(\$\{bg\.sessions\.length\}\)/.test(bgBlock), false);
    assert.match(bgBlock, /view\.renderSession\(t,\s*s,\s*0,\s*BRANCH_SESSION_INDENT_PX/);
  });

  it("uses translucent Workspace Accent left-border on Inbox blocked snippets (no capsule background, no tree snippet) and 6x6 accentSwatch in Inbox, with no letter avatars in the Narrow Rail", () => {
    const mainJs = readSidebar("main.js");
    const inboxBlock = readSidebar("sidebar-inbox.js");
    const rowsJs = readSidebar("session-rows.js");

    // Inbox uses 6x6 accentSwatch and translucent Workspace Accent spine border on blocked snippet
    assert.equal((inboxBlock.match(/accentSwatch\(t,\s*item\.accentKey,\s*\{\s*size:\s*INBOX_SWATCH_PX\s*\}\)/g) ?? []).length, 2);
    assert.match(inboxBlock, /const INBOX_SWATCH_PX = 6;/);
    assert.match(inboxBlock, /\.border_l\(SNIPPET_RULE_PX\)\s*\.border_color\(resolveAccentSpineHex\(item\.accentKey,\s*t\)\)/);
    assert.equal(/\.border_color\(t\.blocked\)/.test(inboxBlock), false);

    // Tree Session rows never render blocked snippets
    assert.equal(/renderBlockedSnippet|arbor-snippet-/.test(rowsJs), false);

    // The legacy letter-avatar rail left main.js; the Narrow Rail view (narrow-rail.js) draws
    // identity only from the 2.5px Workspace Accent bracket, program icons and status cues.
    assert.equal(/renderNarrowRail\(t, vm, win\)\s*\{/.test(mainJs), false);
    const railJs = readSidebar("narrow-rail.js");
    assert.equal(/\binitial\b/.test(railJs), false);
    assert.match(extractBlock(railJs, "function workspaceBracket(", "function inboxPuck("), /\.w\(2\.5\)/);
  });
});
