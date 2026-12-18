import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { LOCALE_CATALOGS } from "../mods/arbor-dock/core/i18n.js";
import {
  SHARED_KEYS,
  buildPillHoverCardModel,
  createDockController,
  formatPillTooltip,
} from "../mods/arbor-dock/core/dock-controller.js";
import { dragInternals } from "../mods/arbor-pane/core/pane-drag.js";
import { createDragDriver } from "./support/drag-driver.js";
import { DEFAULT_CANOPY_SETTINGS } from "../mods/arbor-pane/core/canopy-schema.js";
import {
  formatCompactDuration,
  formatPaletteShortcut,
  projectPaneHeaderRow,
  projectStatusBarRow,
} from "../mods/arbor-pane/core/telemetry-row.js";
import {
  MACHINE_SUMMARY_MAX_HEIGHT,
  MACHINE_SUMMARY_MIN_HEIGHT,
  estimateMachineSummaryHeight,
  projectMachineSummary,
} from "../mods/arbor-status/core/machine-summary.js";
import {
  ACCOUNT_USAGE_MAX_HEIGHT,
  ACCOUNT_USAGE_MIN_HEIGHT,
  estimateAccountUsagePopupHeight,
  projectAccountUsageSummary,
} from "../mods/arbor-status/core/account-usage-summary.js";

const {
  createDragGeometryRegistry,
  hitTestDockZone,
  resolveDockDropIndicator,
  resolveFallbackDropPreview,
  resolvePaneDropIndicator,
  resolvePaneZoneGuide,
} = dragInternals;

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const arborDir = path.resolve(__dirname, "..");

function makeDockHost(initialShared = {}) {
  const sharedMap = new Map(Object.entries(initialShared));
  return {
    sharedMap,
    host: {
      run() {},
      openOverlay() {},
      shared: (key) => sharedMap.get(key),
      setShared: (key, val) => sharedMap.set(key, val),
      readStorage: () => undefined,
      writeStorage() {},
    },
  };
}

describe("Focus Dock localization (en / zh-CN) & warm shared hydration", () => {
  it("hydrates zh-CN synchronously on frame 1 from shared('herdr-works.arbor.settings') and live-switches tooltips, hover cards, and panel labels", () => {
    const { host, sharedMap } = makeDockHost({
      [SHARED_KEYS.SETTINGS]: { locale: "zh-CN", dockMode: "single-row", dockRecentLimit: 3 },
      [SHARED_KEYS.PINS]: [
        { kind: "workspace", key: "local:/Users/alice/Projects/app" },
        { kind: "session", key: "tab-1" },
      ],
      [SHARED_KEYS.DOCK_CONTEXT]: {
        workspaces: [
          {
            key: "local:/Users/alice/Projects/app",
            name: "app",
            folder: "/Users/alice/Projects/app",
            displayPath: "~/Projects/app",
            machine: null,
            dormant: true,
            active: false,
            status: null,
            accentKey: "indigo",
          },
        ],
        sessions: [
          {
            key: "tab-1",
            tabId: "tab-1",
            spaceId: "sp-1",
            paneId: "p1",
            workspaceKey: "local:/Users/alice/Projects/app",
            workspaceName: "app",
            folder: "/Users/alice/Projects/app",
            displayPath: "~/Projects/app",
            machine: null,
            title: "Build i18n",
            status: "blocked",
            focused: true,
            accentKey: "indigo",
          },
          {
            key: "tab-2",
            tabId: "tab-2",
            spaceId: "sp-1",
            paneId: "p2",
            workspaceKey: "local:/Users/alice/Projects/app",
            workspaceName: "app",
            folder: "/Users/alice/Projects/app",
            displayPath: "~/Projects/app",
            machine: null,
            title: "Tests",
            status: "working",
            focused: false,
            accentKey: "indigo",
          },
        ],
      },
    });

    const ctrl = createDockController(host);
    // Warm frame-1 projection with zh-CN already in shared("herdr-works.arbor.settings")
    const zhVm = ctrl.project({ home: "/Users/alice" });
    assert.equal(zhVm.locale, "zh-CN");
    assert.deepEqual(
      zhVm.panelButtons.map((b) => ({ id: b.id, label: b.label })),
      [
        { id: "files", label: "文件" },
        { id: "changes", label: "更改" },
      ],
    );

    const wsPill = zhVm.pinnedItems.find((p) => p.kind === "workspace");
    assert.equal(wsPill.hoverCard.machineLabel, "本机");
    assert.deepEqual(wsPill.hoverCard.statusBadge, { label: "休眠", tone: "dormant" });
    assert.equal(wsPill.hoverCard.hints, undefined);
    assert.match(wsPill.tooltip, /休眠/);
    assert.match(wsPill.tooltip, /本机/);
    assert.match(wsPill.tooltip, /点击打开，右键取消固定/);

    const sessPill = zhVm.pinnedItems.find((p) => p.kind === "session");
    assert.deepEqual(sessPill.hoverCard.statusBadge, { label: "待处理", tone: "blocked" });
    assert.equal(sessPill.hoverCard.hints, undefined);
    assert.match(sessPill.tooltip, /待处理/);
    assert.match(sessPill.tooltip, /右键取消固定/);

    // Direct helper calls support explicit locale and default cleanly to en
    const recentSample = {
      id: "session:tab-2",
      zone: "recent",
      kind: "session",
      label: "Tests",
      status: "working",
      dormant: false,
      machine: null,
      displayPath: "~/Projects/app",
    };
    const zhRecentCard = buildPillHoverCardModel(recentSample, "zh-CN");
    assert.equal(zhRecentCard.machineLabel, "本机");
    assert.deepEqual(zhRecentCard.statusBadge, { label: "运行中", tone: "working" });
    assert.equal(zhRecentCard.hints, undefined);
    assert.match(formatPillTooltip(recentSample, "zh-CN"), /右键或向左拖动以固定/);

    const enRecentCard = buildPillHoverCardModel(recentSample);
    assert.equal(enRecentCard.machineLabel, "This computer");
    assert.deepEqual(enRecentCard.statusBadge, { label: "Working", tone: "working" });

    // Live switch back to en via shared("herdr-works.arbor.settings") updates immediately
    sharedMap.set(SHARED_KEYS.SETTINGS, { locale: "en", dockMode: "single-row", dockRecentLimit: 3 });
    const enVm = ctrl.project({ home: "/Users/alice" });
    assert.equal(enVm.locale, "en");
    assert.deepEqual(
      enVm.panelButtons.map((b) => ({ id: b.id, label: b.label })),
      [
        { id: "files", label: "Files" },
        { id: "changes", label: "Changes" },
      ],
    );
    assert.equal(enVm.pinnedItems[0].hoverCard.machineLabel, "This computer");
    assert.equal(enVm.pinnedItems[1].hoverCard.statusBadge.label, "Needs you");
  });
});

describe("Unified 4-way cross-region drag-and-drop preview localization (en / zh-CN)", () => {
  it("localizes 4-way split, switch, swap, Child Terminal peek, detach, pin, and disabled labels in zh-CN while preserving en defaults", () => {
    const dockLayout = {
      dockMode: "single-row",
      pillAreaBounds: { x: 280, y: 0, width: 600, height: 42 },
      pinnedBounds: [{ left: 290, right: 390, top: 6, bottom: 34, pinIndex: 0 }],
      dividerX: 404,
      dividerBounds: { left: 403, right: 405, top: 11, bottom: 31 },
      pinnedCount: 1,
      recentCount: 1,
    };

    const splitPaneSource = {
      kind: "pane",
      origin: "pane",
      tabId: "tab-1",
      paneId: "p2",
      terminal: "t2",
      paneCount: 2,
    };
    assert.equal(
      hitTestDockZone({ dockLayout, pointer: { x: 310, y: 20 }, source: splitPaneSource, locale: "zh-CN" }).label,
      "拆分并固定",
    );
    assert.equal(
      hitTestDockZone({ dockLayout, pointer: { x: 460, y: 20 }, source: splitPaneSource, locale: "zh-CN" }).label,
      "拆分为独立会话",
    );
    assert.equal(
      hitTestDockZone({
        dockLayout,
        pointer: { x: 310, y: 20 },
        source: { kind: "session", origin: "sidebar", tabId: "tab-9", paneCount: 1 },
        locale: "zh-CN",
      }).label,
      "固定会话",
    );
    assert.equal(
      hitTestDockZone({
        dockLayout,
        pointer: { x: 310, y: 20 },
        source: { kind: "workspace", origin: "sidebar", workspaceKey: "local:/tmp/a" },
        locale: "zh-CN",
      }).label,
      "固定工作区",
    );
    assert.equal(
      hitTestDockZone({
        dockLayout,
        pointer: { x: 310, y: 20 },
        source: { kind: "child-terminal", origin: "sidebar", terminal: "t9" },
        locale: "zh-CN",
      }).label,
      "提升并固定",
    );
    assert.equal(
      hitTestDockZone({
        dockLayout,
        pointer: { x: 460, y: 20 },
        source: { kind: "child-terminal", origin: "sidebar", terminal: "t9" },
        locale: "zh-CN",
      }).label,
      "提升为独立会话",
    );

    // Live locale re-projection in drop indicators & zone guide
    assert.deepEqual(
      resolvePaneDropIndicator({ targetPane: "p1", zone: "down", action: "split-bottom" }, "p1", "zh-CN"),
      { zone: "down", label: "向下分屏" },
    );
    assert.deepEqual(
      resolveDockDropIndicator(
        { active: true, origin: "pane", targetRegion: "dock", dockZone: "recent", action: "detach-recent", label: "Detach to Session" },
        "zh-CN",
      ),
      { zone: "recent", dropSlot: null, action: "detach-recent", label: "拆分为独立会话" },
    );

    // Full coordinator flow with warm shared("herdr-works.arbor.settings").locale = "zh-CN"
    const sharedMap = new Map([["herdr-works.arbor.settings", { locale: "zh-CN" }]]);
    const registry = createDragGeometryRegistry();
    registry.recordDockBounds({ x: 273, y: 0, width: 927, height: 42 }, 1);
    registry.recordPaneHeader("p1", { x: 281, y: 50, width: 911, height: 30 }, { tabId: "tab-1", zoom: 1 });

    const coordinator = createDragDriver(
      {
        spaces: () => [
          {
            id: "sp-1",
            active: true,
            machine: null,
            folder: "/Users/alice/app",
            tabs: [{ id: "tab-1", active: true }],
          },
        ],
        panes: () => [
          { pane: "p1", tab: "tab-1", terminal: "t1", focused: true, cwd: "/Users/alice/app" },
          { pane: "p2", tab: "tab-1", terminal: "t2", focused: false, cwd: "/Users/alice/app" },
        ],
        focused: () => ({ space: "sp-1", tab: "tab-1", pane: "p1" }),
        layout: () => ({
          id: "root",
          children: [
            { id: "work-body", padding: 8, gap: 8, children: [{ id: "main", content: { pane: { gap: 8, header: { position: "top", reveal: "always" } } } }] },
            { id: "status", size: { px: 28 }, hidden: false },
          ],
        }),
        settings: () => ({ zoom: 1 }),
        viewportSize: () => ({ width: 1200, height: 800 }),
        shared: (k) => sharedMap.get(k),
        setShared: (k, v) => sharedMap.set(k, v),
        run() {},
      },
      { geometryRegistry: registry },
    );

    // 1. Same-workspace Session dragged over left/right/top/bottom/center zones
    coordinator.beginDrag({
      kind: "session",
      origin: "sidebar",
      tabId: "tab-2",
      terminal: "t9",
      spaceId: "sp-1",
      workspaceKey: "local:/Users/alice/app",
      machine: null,
      folder: "/Users/alice/app",
      paneCount: 1,
    }, { x: 0, y: 0 });
    const leftHit = coordinator.updatePointer({ x: 300, y: 400 });
    assert.equal(leftHit.label, "向左分屏");
    assert.equal(leftHit.centerLabel, "切换到会话");

    const guide = resolvePaneZoneGuide(leftHit, "p1", { excludeHeader: true, headerHeight: 30 });
    const byZone = Object.fromEntries(guide.zones.map((z) => [z.zone, z.label]));
    assert.deepEqual(byZone, {
      top: "向上分屏",
      left: "向左分屏",
      center: "切换到会话",
      right: "向右分屏",
      bottom: "向下分屏",
    });

    // Live switch to en while drag state exists re-localizes immediately
    const enGuide = resolvePaneZoneGuide(leftHit, "p1", { excludeHeader: true, headerHeight: 30, locale: "en" });
    const enByZone = Object.fromEntries(enGuide.zones.map((z) => [z.zone, z.label]));
    assert.deepEqual(enByZone, {
      top: "Split Top",
      left: "Split Left",
      center: "Switch to Session",
      right: "Split Right",
      bottom: "Split Bottom",
    });
    coordinator.cancelDrag();

    // 2. Same-tab Split Pane center action -> 交换窗格
    coordinator.beginDrag({
      kind: "pane",
      origin: "pane",
      tabId: "tab-1",
      paneId: "p2",
      terminal: "t2",
      spaceId: "sp-1",
      workspaceKey: "local:/Users/alice/app",
      machine: null,
      folder: "/Users/alice/app",
      paneCount: 2,
    }, { x: 0, y: 0 });
    const swapHit = coordinator.updatePointer({ x: 700, y: 400 });
    assert.equal(swapHit.action, "swap-pane");
    assert.equal(swapHit.label, "交换窗格");
    coordinator.cancelDrag();

    // 3. Child Terminal center action -> 速览小窗, plus cross-machine disabled reason -> 仅支持同一主机
    coordinator.beginDrag({
      kind: "child-terminal",
      origin: "sidebar",
      terminal: "vps/t9",
      machine: "vps",
      folder: "/srv/other",
      workspaceKey: "vps:/srv/other",
    }, { x: 0, y: 0 });
    const peekHit = coordinator.updatePointer({ x: 700, y: 400 });
    assert.equal(peekHit.action, "peek-window");
    assert.equal(peekHit.label, "速览小窗");
    const crossMachineEdge = coordinator.updatePointer({ x: 300, y: 400 });
    assert.equal(crossMachineEdge.disabled, true);
    assert.equal(crossMachineEdge.disabledReason, "仅支持同一主机");
    coordinator.cancelDrag();

    // 4. Cross-workspace disabled reason -> 仅支持同一工作区 & fallback preview localization
    coordinator.beginDrag({
      kind: "session",
      origin: "sidebar",
      tabId: "tab-3",
      terminal: "t3",
      spaceId: "sp-other",
      workspaceKey: "local:/Users/alice/other",
      machine: null,
      folder: "/Users/alice/other",
      paneCount: 1,
    }, { x: 0, y: 0 });
    const crossWsEdge = coordinator.updatePointer({ x: 300, y: 400 });
    assert.equal(crossWsEdge.disabled, true);
    assert.equal(crossWsEdge.disabledReason, "仅支持同一工作区");
    const fallbackPreview = resolveFallbackDropPreview({ ...crossWsEdge, fallbackMode: true }, "zh-CN");
    assert.equal(fallbackPreview.disabledReason, "仅支持同一工作区");
    assert.equal(fallbackPreview.centerLabel, "切换到会话");
    coordinator.cancelDrag();
  });
});

describe("Canopy bars & Machine Summary localization (en / zh-CN) with invariant compact telemetry", () => {
  it("localizes pane header status chips in zh-CN while keeping ctx, turn duration (4m12s / 1h05m), tokens, and proc metrics invariant", () => {
    const canopyAll = {
      ...DEFAULT_CANOPY_SETTINGS,
      paneHeader: {
        position: "top",
        reveal: "always",
        left: ["pane.identity", "pane.branch"],
        right: ["pane.model", "pane.context", "pane.turn_time", "pane.cost", "pane.proc", "pane.status"],
      },
    };
    const baseInput = {
      pane: {
        pane: "p1",
        terminal: "t1",
        tab: "tab-1",
        title: "Implement PKCE",
        cwd: "/Users/alice/app",
        branch: "feat/i18n",
        status: "working",
        program: { key: "claude", name: "Claude Code", agent: true, shell: false },
      },
      tab: { id: "tab-1", working_since: 1_000_000 },
      terminal: { address: "t1", report: { turn: 9 } },
      space: { id: "sp-1", machine: null, folder: "/Users/alice/app", branch: "feat/i18n" },
      home: "/Users/alice",
      canopy: canopyAll,
      telemetry: {
        machines: {},
        agents: {
          t1: {
            model: "Opus 4.6",
            effort: "high",
            contextPct: 88,
            totalTokens: 148_200,
            costUsd: 0.48,
            procCpuPct: 3.2,
            procRssKb: 419_840,
          },
        },
        git: {},
      },
      widthPx: 720,
      now: 1_000_000 + (4 * 60 + 12) * 1000,
    };

    const zhWorking = projectPaneHeaderRow({ ...baseInput, locale: "zh-CN" });
    assert.deepEqual(
      zhWorking.right.map((c) => ({ id: c.id, text: c.text })),
      [
        { id: "pane.model", text: "Opus 4.6 · high" },
        { id: "pane.context", text: "ctx 88%" },
        { id: "pane.turn_time", text: "t9 · 4m12s" },
        { id: "pane.cost", text: "148k · ~$0.48" },
        { id: "pane.proc", text: "3.2% · 410M" },
        { id: "pane.status", text: "运行中" },
      ],
    );
    assert.equal(formatCompactDuration((65 * 60) * 1000), "1h05m");

    const zhBlocked = projectPaneHeaderRow({
      ...baseInput,
      pane: { ...baseInput.pane, status: "blocked" },
      locale: "zh-CN",
    });
    assert.equal(zhBlocked.right.find((c) => c.id === "pane.status").text, "待处理");

    const zhDone = projectPaneHeaderRow({
      ...baseInput,
      pane: { ...baseInput.pane, status: "done" },
      locale: "zh-CN",
    });
    assert.equal(zhDone.right.find((c) => c.id === "pane.status").text, "已完成");
  });

  it("localizes Canopy status bar host, disk free, agent summary, and palette shortcut in zh-CN while preserving CPU/RAM/Net notation", () => {
    assert.equal(
      formatPaletteShortcut([{ section: "global", keys: "cmd-p", action: "app.palette" }], "macos", "zh-CN"),
      "⌘P 命令",
    );
    assert.equal(formatPaletteShortcut([], "macos", "zh-CN"), "命令");

    const canopyFull = {
      ...DEFAULT_CANOPY_SETTINGS,
      statusBar: {
        visible: true,
        left: ["global.host", "global.cpu_ram", "global.disk", "global.net", "global.git_sync"],
        right: ["global.agents", "global.palette"],
      },
    };
    const GIB = 1024 ** 3;
    const KIB = 1024;
    const zhLocal = projectStatusBarRow({
      activeSpace: { id: "sp-1", name: "app", folder: "/Users/alice/app", machine: null, branch: "main" },
      focusedPane: { pane: "p1", terminal: "t1", cwd: "/Users/alice/app", branch: "main", status: "working" },
      agents: [
        { address: "t1", pane: "p1", status: "working", seq: 10 },
        { address: "t2", pane: "p2", status: "blocked", seq: 15 },
        { address: "t3", pane: "p3", status: "blocked", seq: 22 },
        { address: "t4", pane: "p4", status: "idle", seq: 5 },
      ],
      machines: [{ name: null, layout: "ready" }],
      keys: [{ section: "global", keys: "cmd-p", action: "app.palette" }],
      platform: "macos",
      home: "/Users/alice",
      canopy: canopyFull,
      telemetry: {
        machines: {
          local: {
            cpuPct: 18,
            memUsedBytes: 14.2 * GIB,
            memTotalBytes: 32 * GIB,
            diskFreeBytes: 184 * GIB,
            netUpBps: 12 * KIB,
            netDownBps: 140 * KIB,
          },
        },
        agents: {},
        git: {},
      },
      locale: "zh-CN",
    });

    assert.equal(zhLocal.left.find((c) => c.id === "global.host").text, "本机");
    assert.equal(zhLocal.left.find((c) => c.id === "global.cpu_ram").text, "CPU 18% · RAM 14.2/32G");
    assert.equal(zhLocal.left.find((c) => c.id === "global.disk").text, "磁盘可用 184G");
    assert.equal(zhLocal.left.find((c) => c.id === "global.net").text, "↑12 ↓140 KB/s");
    const agentsChip = zhLocal.right.find((c) => c.id === "global.agents");
    assert.equal(agentsChip.text, "4 个 Agent · 1 运行中");
    assert.equal(agentsChip.blockedText, "2 待处理");
    assert.equal(zhLocal.right.find((c) => c.id === "global.palette").text, "⌘P 命令");

    // Remote host loading / offline badges localize cleanly
    const zhRemoteLoading = projectStatusBarRow({
      activeSpace: { id: "sp-2", name: "srv", folder: "/srv/app", machine: "vps" },
      machines: [{ name: "vps", layout: "loading" }],
      canopy: canopyFull,
      locale: "zh-CN",
    });
    assert.equal(zhRemoteLoading.left[0].text, "vps");
    assert.equal(zhRemoteLoading.left[0].badge, "连接中");

    const zhRemoteOffline = projectStatusBarRow({
      activeSpace: { id: "sp-2", name: "srv", folder: "/srv/app", machine: "vps" },
      machines: [{ name: "vps", layout: "unavailable" }],
      canopy: canopyFull,
      locale: "zh-CN",
    });
    assert.equal(zhRemoteOffline.left[0].badge, "离线");
  });

  it("localizes Machine Summary model in zh-CN while preserving compact metrics and bounded popup height", () => {
    const GIB = 1024 ** 3;
    const summaryZh = projectMachineSummary({
      machines: [
        { name: null, layout: "ready" },
        { name: "alpha-box", layout: "loading" },
        { name: "zeta-box", layout: "unavailable" },
      ],
      spaces: [
        { id: "sp-1", machine: null },
        { id: "sp-2", machine: "alpha-box" },
      ],
      agents: [{ address: "t1", space: "sp-1", status: "working" }],
      telemetry: {
        machines: {
          local: {
            osLabel: "macOS arm64",
            cpuPct: 24,
            memUsedBytes: 16 * GIB,
            memTotalBytes: 32 * GIB,
            diskFreeBytes: 184 * GIB,
          },
        },
      },
      activeMachine: null,
      locale: "zh-CN",
    });

    assert.equal(summaryZh.cards[0].name, "本机");
    assert.equal(summaryZh.cards[0].healthLabel, "就绪");
    assert.equal(summaryZh.cards[0].cpuText, "24%");
    assert.equal(summaryZh.cards[0].memText, "16/32G");
    assert.equal(summaryZh.cards[0].diskText, "184G 可用");

    assert.equal(summaryZh.cards[1].name, "alpha-box");
    assert.equal(summaryZh.cards[1].healthLabel, "连接中…");
    assert.equal(summaryZh.cards[2].name, "zeta-box");
    assert.equal(summaryZh.cards[2].healthLabel, "离线");

    const enHeight = estimateMachineSummaryHeight({
      cards: projectMachineSummary({
        machines: [
          { name: null, layout: "ready" },
          { name: "zeta-box", layout: "unavailable" },
        ],
        locale: "en",
      }).cards,
    });
    const zhHeight = estimateMachineSummaryHeight({
      cards: projectMachineSummary({
        machines: [
          { name: null, layout: "ready" },
          { name: "zeta-box", layout: "unavailable" },
        ],
        locale: "zh-CN",
      }).cards,
    });
    assert.equal(zhHeight, enHeight);
    assert.ok(zhHeight >= MACHINE_SUMMARY_MIN_HEIGHT && zhHeight <= MACHINE_SUMMARY_MAX_HEIGHT);
  });

  it("localizes Account Usage chip empty state and popup summary in zh-CN with bounded height parity", () => {
    const zhEmptyQuota = projectStatusBarRow({
      activeSpace: { id: "sp-1", machine: null },
      machines: [{ name: null, layout: "ready" }],
      canopy: {
        ...DEFAULT_CANOPY_SETTINGS,
        statusBar: {
          visible: true,
          left: ["global.host"],
          right: ["global.quota"],
        },
      },
      telemetry: { machines: {}, agents: {}, git: {}, quotas: {} },
      locale: "zh-CN",
    });
    assert.equal(zhEmptyQuota.right[0].id, "global.quota");
    assert.equal(zhEmptyQuota.right[0].text, LOCALE_CATALOGS["zh-CN"]["telemetry.quota.empty"]);

    const now = 1_700_000_000_000;
    const sampleTelemetry = {
      quotas: {
        local: {
          updatedAt: now - 30_000,
          refreshing: false,
          providers: {
            claude: {
              provider: "claude",
              status: "ok",
              plan: "Max",
              windows: [
                { id: "5h", label: "5h", usedPct: 12, resetsAt: now + 90 * 60_000 },
                { id: "7d", label: "7d", usedPct: 88, resetsAt: now + 3 * 24 * 3600_000 },
              ],
              groups: null,
            },
            antigravity: {
              provider: "antigravity",
              status: "ok",
              plan: "Pro",
              windows: [{ id: "5h", label: "5h", usedPct: 4, resetsAt: now - 1000 }],
              groups: [
                { id: "gemini", name: "Gemini", windows: [{ id: "5h", label: "5h", usedPct: 4, resetsAt: now - 1000 }] },
                { id: "3p", name: "Claude & GPT", windows: [{ id: "5h", label: "5h", usedPct: 35, resetsAt: now + 60 * 60_000 }] },
              ],
            },
            codex: {
              provider: "codex",
              status: "unavailable",
              plan: null,
              windows: [],
              groups: null,
            },
          },
        },
      },
    };

    const enSummary = projectAccountUsageSummary({
      activeMachine: null,
      telemetry: sampleTelemetry,
      now,
      locale: "en",
    });
    const zhSummary = projectAccountUsageSummary({
      activeMachine: null,
      telemetry: sampleTelemetry,
      now,
      locale: "zh-CN",
    });

    assert.equal(zhSummary.activeCount, 2);
    assert.equal(zhSummary.totalCount, 3);
    assert.equal(zhSummary.machineLabel, "本机");
    assert.equal(zhSummary.cards[0].statusLabel, LOCALE_CATALOGS["zh-CN"]["quota.status.connected"]);
    assert.equal(zhSummary.cards[2].statusLabel, LOCALE_CATALOGS["zh-CN"]["quota.status.unavailable"]);
    assert.equal(zhSummary.cards[2].emptyDetail, LOCALE_CATALOGS["zh-CN"]["quota.empty.detail"]);

    const enH = estimateAccountUsagePopupHeight({ cards: enSummary.cards });
    const zhH = estimateAccountUsagePopupHeight({ cards: zhSummary.cards });
    assert.equal(zhH, enH);
    assert.ok(zhH >= ACCOUNT_USAGE_MIN_HEIGHT && zhH <= ACCOUNT_USAGE_MAX_HEIGHT);
  });

  it("verifies live shared locale wiring, static key coverage, explicit popup height, <=800L caps, and cross-mod mirror parity", () => {
    const readMod = (mod, ...rel) => fs.readFileSync(path.join(arborDir, "mods", mod, ...rel), "utf8");
    const enKeys = new Set(Object.keys(LOCALE_CATALOGS.en));
    const zhKeys = new Set(Object.keys(LOCALE_CATALOGS["zh-CN"]));

    const ownedFiles = [
      ["arbor-dock", "main.js"],
      ["arbor-dock", "pill-view.js"],
      ["arbor-dock", "drop-preview.js"],
      ["arbor-dock", "core", "dock-controller.js"],
      ["arbor-pane", "main.js"],
      ["arbor-pane", "pane-runtime.js"],
      ["arbor-pane", "core", "pane-drag.js"],
      ["arbor-pane", "core", "telemetry-row.js"],
      ["arbor-status", "main.js"],
      ["arbor-status", "composer-view.js"],
      ["arbor-status", "machine-summary-popup.js"],
      ["arbor-status", "account-usage-popup.js"],
      ["arbor-status", "core", "machine-summary.js"],
      ["arbor-status", "core", "account-usage-summary.js"],
    ];

    const missing = [];
    let checked = 0;
    for (const [mod, ...rel] of ownedFiles) {
      const src = readMod(mod, ...rel);
      const label = `${mod}/${rel.join("/")}`;
      for (const m of src.matchAll(/\b(?:tr(?:\.t)?\s*\(\s*|t\s*\([^,]+,\s*)["']([a-z][a-z0-9_.-]+)["']/g)) {
        checked += 1;
        if (!enKeys.has(m[1]) || !zhKeys.has(m[1])) missing.push(`${label}: ${m[1]}`);
      }
      for (const m of src.matchAll(/\b(?:tr\.count\s*\(\s*|formatCount\s*\([^,]+,\s*)["']([a-z][a-z0-9_.-]+)["']/g)) {
        checked += 1;
        if (
          !enKeys.has(`${m[1]}.one`) ||
          !enKeys.has(`${m[1]}.other`) ||
          !zhKeys.has(`${m[1]}.one`) ||
          !zhKeys.has(`${m[1]}.other`)
        ) {
          missing.push(`${label}: ${m[1]}.one/.other`);
        }
      }
      if (rel[0] !== "core") {
        const lineCount = src.split("\n").length;
        assert.equal(lineCount <= 800, true, `${label} is ${lineCount} lines (must be <= 800)`);
      }
    }
    assert.ok(checked >= 30, `expected >= 30 translation references across ${ownedFiles.length} files, got ${checked}`);
    assert.deepEqual(missing, [], `missing translation keys:\n${missing.join("\n")}`);

    // Warm frame-1 + live readSharedLocale wiring across all 3 mods
    assert.match(readMod("arbor-dock", "main.js"), /readSharedLocale\(herdr\)/);
    assert.match(readMod("arbor-pane", "main.js"), /readSharedLocale\(herdr\)/);
    assert.match(readMod("arbor-status", "main.js"), /readSharedLocale\(herdr\)/);

    // Pane header hover action tooltips & no hardcoded "Needs you" in renderStaticChip
    const paneMain = readMod("arbor-pane", "main.js");
    assert.match(paneMain, /pane\.action\.splitRight/);
    assert.match(paneMain, /pane\.action\.splitDown/);
    assert.match(paneMain, /pane\.action\.zoom/);
    assert.match(paneMain, /pane\.action\.unzoom/);
    assert.match(paneMain, /pane\.action\.close/);
    assert.equal(paneMain.includes('.child("Needs you")'), false);

    // Machine Summary popup explicit bounded pixel height preserved & localized
    const popupSrc = readMod("arbor-status", "machine-summary-popup.js");
    assert.match(popupSrc, /\.w_full\(\)\s*\.min_h\(0\)\s*\.h\(computedHeight\)/);
    assert.equal(popupSrc.includes('"Machines"'), false);
    assert.equal(popupSrc.includes('"No active agents"'), false);
    assert.equal(popupSrc.includes('"Active"'), false);

    // Account Usage popup explicit bounded pixel height preserved & localized
    const quotaPopupSrc = readMod("arbor-status", "account-usage-popup.js");
    assert.match(quotaPopupSrc, /\.w_full\(\)\s*\.min_h\(0\)\s*\.h\(computedHeight\)/);
    assert.equal(quotaPopupSrc.includes('"Account Usage"'), false);
    assert.equal(quotaPopupSrc.includes('"Not checked yet"'), false);
    assert.equal(quotaPopupSrc.includes('"Refreshing"'), false);

    // Cross-mod byte-for-byte mirror parity
    assert.equal(readMod("arbor-pane", "core", "telemetry-row.js"), readMod("arbor-status", "core", "telemetry-row.js"));
    const paneDrag = readMod("arbor-pane", "core", "pane-drag.js");
    assert.equal(readMod("arbor-dock", "core", "pane-drag.js"), paneDrag);
    assert.equal(readMod("arbor-sidebar", "core", "pane-drag.js"), paneDrag);
  });
});
