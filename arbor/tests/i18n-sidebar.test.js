import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { LOCALE_CATALOGS } from "../mods/arbor-sidebar/core/i18n.js";
import { ACCENT_PALETTE_KEYS } from "../mods/arbor-sidebar/core/accent.js";
import {
  createArborController,
  describeMachineIndicator,
  formatSessionTooltip,
} from "../mods/arbor-sidebar/core/controller.js";
import {
  buildInbox,
  describeAttentionStatus,
  formatBlockedKind,
  formatInboxBlockedTooltip,
  formatInboxDoneTooltip,
} from "../mods/arbor-sidebar/core/attention.js";
import { buildQuickLaunchMenu } from "../mods/arbor-sidebar/core/quick-launch.js";
import { buildResumeCommand } from "../mods/arbor-sidebar/core/session-history.js";
import { buildRailProjection, railDormantButton } from "../mods/arbor-sidebar/core/rail.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const arborDir = path.resolve(__dirname, "..");
const sidebarDir = path.join(arborDir, "mods", "arbor-sidebar");

function makeHost() {
  const sharedMap = new Map();
  const storageMap = new Map();
  const files = new Map();
  const host = {
    appHome: () => "/fake/herdr-home",
    home: () => "/Users/alice",
    async mkdir() {},
    async readTextFile(p) {
      return files.has(p) ? files.get(p) : null;
    },
    async writeTextFile(p, text, expected) {
      const cur = files.has(p) ? files.get(p) : null;
      if (cur !== expected) throw new Error(`CAS mismatch for ${p}`);
      files.set(p, text);
      return null;
    },
    async exec() {
      return { code: 128, stdout: "", stderr: "" };
    },
    run() {},
    setAgentOrder() {},
    shared: (k) => sharedMap.get(k),
    setShared: (k, v) => sharedMap.set(k, v),
    readStorage: (k) => storageMap.get(k),
    writeStorage: (k, v) => storageMap.set(k, v),
  };
  return { host, sharedMap, files };
}

function makeSidebarSnapshot(now = 1_000_000) {
  return {
    home: "/Users/alice",
    now,
    window: { platform: "macos", visible: true, fullscreen: false },
    layout: { id: "root", children: [{ id: "sidebar", size: { px: 272 } }] },
    machines: [
      { name: null, layout: "ready" },
      { name: "vps-dev", layout: "loading" },
    ],
    remoteMachines: [
      { name: "vps-dev", state: "connecting", temporary: false },
      { name: "vps-auth", state: "needs_login", temporary: false },
      { name: "vps-down", state: "unreachable", temporary: false },
    ],
    spaces: [
      {
        id: "sp-1",
        index: 1,
        name: "api-server",
        named: false,
        folder: "/Users/alice/Projects/api-server",
        machine: null,
        branch: "feat/oauth",
        active: true,
        status: "blocked",
        tabs: [
          {
            id: "tab-blocked",
            index: 0,
            name: "Claude Code",
            named: false,
            status: "blocked",
            active: true,
            changed_at: now - 2 * 60_000,
          },
          {
            id: "tab-working",
            index: 1,
            name: "Codex",
            named: false,
            status: "working",
            active: false,
            working_since: now - 65_000,
            changed_at: now - 65_000,
          },
          {
            id: "tab-done",
            index: 2,
            name: "Claude Code",
            named: false,
            status: "done",
            active: false,
            working_since: now - 5 * 60_000,
            changed_at: now - 3 * 60_000,
          },
          {
            id: "tab-idle",
            index: 3,
            name: "zsh",
            named: false,
            status: "idle",
            active: false,
            changed_at: now - 15_000,
          },
        ],
      },
    ],
    panes: [
      {
        pane: "p-b",
        tab: "tab-blocked",
        terminal: "t-b",
        cwd: "/Users/alice/Projects/api-server",
        branch: "feat/oauth",
        title: "Approve migration",
        status: "blocked",
        focused: true,
        program: { key: "claude", name: "Claude Code", agent: true, icon: "icons/claude.svg" },
      },
      {
        pane: "p-w",
        tab: "tab-working",
        terminal: "t-w",
        cwd: "/Users/alice/Projects/api-server",
        branch: "feat/oauth",
        title: "Refactor middleware",
        status: "working",
        focused: false,
        program: { key: "codex", name: "Codex", agent: true, icon: "icons/codex.svg" },
      },
      {
        pane: "p-d",
        tab: "tab-done",
        terminal: "t-d",
        cwd: "/Users/alice/Projects/api-server",
        branch: "feat/oauth",
        title: "Write release notes",
        status: "done",
        focused: false,
        program: { key: "claude", name: "Claude Code", agent: true, icon: "icons/claude.svg" },
      },
      {
        pane: "p-i",
        tab: "tab-idle",
        terminal: "t-i",
        cwd: "/Users/alice/Projects/api-server",
        branch: "feat/oauth",
        title: "",
        status: "idle",
        focused: false,
        program: { key: "zsh", name: "zsh", shell: true },
      },
    ],
    agents: [
      {
        address: "t-b",
        pane: "p-b",
        tab: "tab-blocked",
        space: "sp-1",
        title: "Approve migration",
        status: "blocked",
        focused: true,
        seq: 10,
        since: now - 2 * 60_000,
        program: { key: "claude", name: "Claude Code", agent: true, icon: "icons/claude.svg" },
      },
      {
        address: "t-w",
        pane: "p-w",
        tab: "tab-working",
        space: "sp-1",
        title: "Refactor middleware",
        status: "working",
        focused: false,
        seq: 9,
        since: now - 65_000,
        program: { key: "codex", name: "Codex", agent: true, icon: "icons/codex.svg" },
      },
      {
        address: "t-d",
        pane: "p-d",
        tab: "tab-done",
        space: "sp-1",
        title: "Write release notes",
        status: "done",
        focused: false,
        seq: 8,
        since: now - 3 * 60_000,
        program: { key: "claude", name: "Claude Code", agent: true, icon: "icons/claude.svg" },
      },
    ],
    terminals: [
      {
        address: "t-b",
        status: "blocked",
        report: { kind: "permission", msg: "Allow prisma migrate deploy?" },
      },
      {
        address: "t-w",
        status: "working",
        report: { state: "working", msg: "Running integration tests" },
      },
      {
        address: "t-w-sub1",
        parent: "t-w",
        name: "Explorer",
        status: "working",
      },
      {
        address: "t-w-sub2",
        parent: "t-w",
        name: "Verifier",
        status: "idle",
      },
      { address: "t-d", status: "done" },
      { address: "t-i", status: "idle" },
    ],
  };
}

describe("Arbor Sidebar live locale switching across tree, Inbox, Rail, Quick Launch & Session History", () => {
  it("localizes machine headers, indicators, Inbox, tooltips, and conversational relative ages live when switching en <-> zh-CN", () => {
    const { host } = makeHost();
    const ctrl = createArborController(host);
    const snap = makeSidebarSnapshot();

    // Canonical English default
    const enVm = ctrl.sync(snap);
    assert.equal(enVm.locale, "en");
    assert.equal(enVm.machines[0].label, "This computer");
    assert.equal(enVm.machines.find((m) => m.id === "vps-dev").indicator.text, "connecting");
    assert.equal(enVm.machines.find((m) => m.id === "vps-auth").indicator.text, "needs login");
    assert.equal(enVm.machines.find((m) => m.id === "vps-down").indicator.text, "offline");
    assert.equal(enVm.inbox.emptyLabel, "Inbox · All clear");
    assert.equal(enVm.inbox.blockedItems[0].snippet, "Permission: Allow prisma migrate deploy?");

    // Live switch to zh-CN without restart
    ctrl.registry.updateSettings({ locale: "zh-CN" });
    const zhVm = ctrl.sync(snap);
    assert.equal(zhVm.locale, "zh-CN");
    assert.equal(zhVm.machines[0].label, "本机");
    assert.equal(zhVm.machines.find((m) => m.id === "vps-dev").indicator.text, "连接中");
    assert.equal(zhVm.machines.find((m) => m.id === "vps-auth").indicator.text, "需要登录");
    assert.equal(zhVm.machines.find((m) => m.id === "vps-down").indicator.text, "离线");
    assert.equal(zhVm.inbox.emptyLabel, "收件箱 · 全部已处理");

    // Blocked kind prefix localizes while raw OSC 7501 prompt text, workspace name, branch, and title stay untouched
    const zhBlocked = zhVm.inbox.blockedItems[0];
    assert.equal(zhBlocked.title, "Approve migration");
    assert.equal(zhBlocked.workspaceName, "api-server");
    assert.equal(zhBlocked.branch, "feat/oauth");
    assert.equal(zhBlocked.snippet, "权限确认: Allow prisma migrate deploy?");

    assert.equal(
      formatInboxBlockedTooltip(zhBlocked, "zh-CN"),
      "Approve migration · 待处理 · api-server · ⎇ feat/oauth · 本机",
    );
    const zhDone = zhVm.inbox.doneItems[0];
    assert.equal(
      formatInboxDoneTooltip(zhDone, "zh-CN"),
      "Write release notes · api-server · ⎇ feat/oauth · 本机 · 已完成 · 活跃于 3 分钟前",
    );
    assert.equal(
      formatInboxDoneTooltip(zhDone, "en"),
      "Write release notes · api-server · ⎇ feat/oauth · This computer · Done · Active 3m ago",
    );

    // Session tooltips format conversational relative ages in both en and zh-CN
    const ws = zhVm.machines[0].nodes[0].children[0];
    assert.equal(ws.name, "api-server");
    assert.equal(ws.inlineBranch, "feat/oauth");
    const idleSess = ws.sessions.find((s) => s.tabId === "tab-idle");
    const workingSess = ws.sessions.find((s) => s.tabId === "tab-working");
    // A plain terminal has no Last State Change, so its tooltip carries no age (ADR 0018).
    assert.equal(idleSess.relativeAge, null);
    assert.equal(formatSessionTooltip(idleSess, "zh-CN"), "zsh · 空闲 · ⎇ feat/oauth");
    assert.equal(formatSessionTooltip(idleSess, "en"), "zsh · Idle · ⎇ feat/oauth");
    assert.match(formatSessionTooltip(workingSess, "zh-CN"), /Refactor middleware · 运行中 · ⎇ feat\/oauth · 活跃于 1 分钟前/);

    // Narrow Rail projects in zh-CN
    assert.equal(zhVm.rail.machines[0].label, "本机");

    // Quick Launch & Session History commands localize labels live
    const ql = ctrl.getQuickLaunchMenu(
      { kind: "workspace", workspaceKey: ws.key, folder: ws.folder, name: ws.name },
      [{ key: "claude", name: "Claude Code", run: ["claude"], installed: true }],
    );
    assert.equal(ql.items.find((i) => i.kind === "agent").label, "Claude Code");
    assert.equal(ql.items.find((i) => i.kind === "terminal").label, "终端");
    assert.equal(ql.items.find((i) => i.kind === "worktree").label, "新建 Worktree…");

    // Switch back to en -> updates immediately in the same frame
    ctrl.registry.updateSettings({ locale: "en" });
    const restoredVm = ctrl.sync(snap);
    assert.equal(restoredVm.locale, "en");
    assert.equal(restoredVm.machines[0].label, "This computer");
  });

  it("localizes pure sidebar helpers with backward-compatible en defaults", () => {
    assert.equal(describeMachineIndicator("connecting", "zh-CN").text, "连接中");
    assert.equal(describeMachineIndicator("needs_login", "zh-CN").text, "需要登录");
    assert.equal(describeMachineIndicator("unreachable", "zh-CN").text, "离线");

    assert.equal(formatBlockedKind("permission", "zh-CN"), "权限确认");
    assert.equal(formatBlockedKind("question", "zh-CN"), "提问");
    assert.equal(formatBlockedKind("auth", "zh-CN"), "身份验证");
    assert.equal(describeAttentionStatus("blocked", "zh-CN").label, "待处理");
    assert.equal(describeAttentionStatus("working", "zh-CN").label, "运行中");
    assert.equal(describeAttentionStatus("done", "zh-CN").label, "已完成");
    assert.equal(describeAttentionStatus("idle", "zh-CN").label, "空闲");

    const zhInbox = buildInbox([], { showInbox: true, locale: "zh-CN" });
    assert.equal(zhInbox.emptyLabel, "收件箱 · 全部已处理");

    const zhMenu = buildQuickLaunchMenu({ locale: "zh-CN" });
    assert.equal(zhMenu.items.find((i) => i.kind === "terminal").label, "终端");
    assert.equal(zhMenu.items.find((i) => i.kind === "worktree").label, "新建 Worktree…");

    const zhResume = buildResumeCommand({
      entry: { program: "claude", resumeSessionId: "abc-123", title: "Fix auth" },
      locale: "zh-CN",
    });
    assert.equal(zhResume.actionLabel, "恢复");
    const zhFresh = buildResumeCommand({
      entry: { program: "pi", title: "Scratch" },
      locale: "zh-CN",
    });
    assert.equal(zhFresh.actionLabel, "在此新建 Pi 会话");

    assert.deepEqual(railDormantButton(3, false, "zh-CN"), { text: "3 休眠", chevron: true });
    assert.deepEqual(railDormantButton(10, false, "zh-CN"), { text: "10 休眠", chevron: false });
    assert.deepEqual(railDormantButton(12, true, "zh-CN"), { text: "12", chevron: false });

    const zhRail = buildRailProjection({
      machines: [{ id: null, state: "connected", activeWorkspaces: [], dormantWorkspaces: [] }],
      locale: "zh-CN",
    });
    assert.equal(zhRail.machines[0].label, "本机");


  });
});

describe("Arbor Sidebar catalog, key-reference, modularity & popup guardrails", () => {
  it("provides localized Workspace Accent keys for every ACCENT_PALETTE_KEYS entry without editing core/accent.js", () => {
    for (const id of ACCENT_PALETTE_KEYS) {
      const key = `sidebar.accent.${id}`;
      assert.equal(typeof LOCALE_CATALOGS.en[key], "string", `missing en key ${key}`);
      assert.equal(typeof LOCALE_CATALOGS["zh-CN"][key], "string", `missing zh-CN key ${key}`);
      assert.ok(LOCALE_CATALOGS["zh-CN"][key].trim().length > 0);
    }
  });

  it("keeps every owned Sidebar view module <= 800 lines and resolves every referenced translation key", () => {
    const viewFiles = [
      "main.js",
      "sidebar-inbox.js",
      "sidebar-tree.js",
      "sidebar-widgets.js",
      "session-rows.js",
      "child-terminal-rows.js",
      "row-chrome.js",
      "narrow-rail.js",
      "overlays.js",
      "workspace-menu-view.js",
      "session-rename-view.js",
      "archive-confirm-popup.js",
    ];
    const coreFiles = [
      "core/agent-transcripts.js",
      "core/attention.js",
      "core/controller.js",
      "core/quick-launch.js",
      "core/rail.js",
      "core/session-row.js",
      "core/session-history.js",
      "core/session-rename.js",
      "core/sessions.js",
      "core/session-projection.js",
    ];

    const enKeys = new Set(Object.keys(LOCALE_CATALOGS.en));
    const missing = [];
    let checked = 0;

    for (const rel of viewFiles) {
      const file = path.join(sidebarDir, rel);
      const src = fs.readFileSync(file, "utf8");
      const lines = src.split("\n").length;
      assert.ok(lines <= 800, `${rel} has ${lines} lines (cap 800)`);
    }

    for (const rel of [...viewFiles, ...coreFiles]) {
      const file = path.join(sidebarDir, rel);
      const src = fs.readFileSync(file, "utf8");
      for (const m of src.matchAll(
        /\b(?:tr(?:\.t)?\s*\(\s*|(?:t|translate)\s*\([^,]+,\s*)["']([a-z][a-z0-9_.-]+)["']/g,
      )) {
        checked += 1;
        if (!enKeys.has(m[1])) missing.push(`${rel}: ${m[1]}`);
      }
      for (const m of src.matchAll(/\b(?:tr\.count\s*\(\s*|formatCount\s*\([^,]+,\s*)["']([a-z][a-z0-9_.-]+)["']/g)) {
        checked += 1;
        if (!enKeys.has(`${m[1]}.one`) || !enKeys.has(`${m[1]}.other`)) {
          missing.push(`${rel}: ${m[1]}.one/.other`);
        }
      }
      for (const m of src.matchAll(/\blabelKey:\s*["']([a-z][a-z0-9_.-]+)["']/g)) {
        checked += 1;
        if (!enKeys.has(m[1])) missing.push(`${rel}: ${m[1]}`);
      }
      for (const m of src.matchAll(/["'](sidebar\.accent\.[a-z0-9_.-]+)["']/g)) {
        checked += 1;
        if (!enKeys.has(m[1])) missing.push(`${rel}: ${m[1]}`);
      }
    }

    assert.ok(checked >= 50, `expected >= 50 translation key references across sidebar files, found ${checked}`);
    assert.deepEqual(missing, [], `missing translation keys:\n${missing.join("\n")}`);
  });

  it("preserves active-locale InputState placeholder, untranslated inline · worktree badge, and explicit popup heights", () => {
    const renameView = fs.readFileSync(path.join(sidebarDir, "session-rename-view.js"), "utf8");
    const treeView = fs.readFileSync(path.join(sidebarDir, "sidebar-tree.js"), "utf8");
    const menuView = fs.readFileSync(path.join(sidebarDir, "workspace-menu-view.js"), "utf8");
    const archiveView = fs.readFileSync(path.join(sidebarDir, "archive-confirm-popup.js"), "utf8");

    // InputState placeholder uses active locale at creation time; history ages use formatRelativeAge
    assert.match(renameView, /InputState\.new\(\{\s*value:\s*original,\s*placeholder\b/);
    assert.match(renameView, /menu\.session\.renamePlaceholder/);
    assert.match(renameView, /formatRelativeAge\(/);

    // Inline · worktree suffix stays untranslated
    assert.match(treeView, /\.child\("· worktree"\)/);

    // Explicit bounded pixel height on all kind: "popup" surfaces
    assert.match(menuView, /\.w_full\(\)\s*\.min_h\(0\)\s*\.h\(height\)/);
    assert.match(archiveView, /\.w_full\(\)\s*\.min_h\(0\)\s*\.h\(popupHeight\)/);
    const sessionMenuView = fs.readFileSync(path.join(sidebarDir, "session-menu-view.js"), "utf8");
    assert.match(sessionMenuView, /\.w_full\(\)\s*\.min_h\(0\)\s*\.h\(height\)/);
  });
});
