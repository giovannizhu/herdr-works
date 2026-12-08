import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {
  formatPaletteShortcut,
  projectPaneHeaderRow,
  projectStatusBarRow,
} from "../mods/arbor-pane/core/telemetry-row.js";
import { AGENT_PROGRAM_KEYS } from "../mods/arbor-pane/core/agent-transcripts.js";
import { DRAG_SHARED_KEY, dragInternals } from "../mods/arbor-pane/core/pane-drag.js";
import { CANOPY_PRESETS, DEFAULT_CANOPY_SETTINGS } from "../mods/arbor-pane/core/canopy-schema.js";
import {
  PANE_ACCOUNT_USAGE_HEIGHT,
  PANE_ACCOUNT_USAGE_WIDTH,
  PANE_MACHINE_SUMMARY_HEIGHT,
  PANE_MACHINE_SUMMARY_WIDTH,
  computePanePopupAnchor,
  readViewportSize,
} from "../mods/arbor-pane/core/pane-launch.js";

const {
  PANE_DRAG_THRESHOLD_PX,
  isPaneClickFocus,
  resolvePaneDropIndicator,
  shouldStartPaneDrag,
} = dragInternals;

describe("Canopy Telemetry Chip projection — Tier-1 rendering, 0px null collapse, and narrow-pane truncation", () => {
  it("projects Tier-1 pane chips for an agent pane, collapses unavailable Tier-2 chips cleanly, and preserves dirty marker", () => {
    const row = projectPaneHeaderRow({
      pane: {
        pane: "p1",
        terminal: "t1",
        tab: "tab-1",
        title: "Implement PKCE",
        name: null,
        cwd: "/Users/alice/Projects/herdr-cloud",
        branch: "feat/oauth",
        status: "working",
        program: { key: "claude", name: "Claude Code", icon: "icons/claude.svg", tint: true, agent: true, shell: false },
      },
      tab: { id: "tab-1", working_since: 1_000_000 },
      terminal: { address: "t1", report: { turn: 9 } },
      space: { id: "sp-1", machine: null, folder: "/Users/alice/Projects/herdr-cloud", branch: "feat/oauth" },
      home: "/Users/alice",
      canopy: DEFAULT_CANOPY_SETTINGS,
      telemetry: {
        machines: {},
        agents: {}, // Tier-2 model & context unavailable -> must collapse to 0px!
        git: {
          '["local","/Users/alice/Projects/herdr-cloud"]': { branch: "feat/oauth", dirty: true, ahead: 3, behind: 0 },
        },
      },
      widthPx: 640,
      now: 1_252_000,
    });

    assert.deepEqual(
      row.left.map((c) => ({ id: c.id, text: c.text, shrinkPriority: c.shrinkPriority })),
      [
        { id: "pane.identity", text: "Claude Code · Implement PKCE", shrinkPriority: 2 },
        { id: "pane.branch", text: "⎇ feat/oauth*", shrinkPriority: 3 },
      ],
    );
    // pane.model & pane.context collapsed out; only pane.status remains
    assert.deepEqual(
      row.right.map((c) => ({ id: c.id, status: c.status })),
      [{ id: "pane.status", status: "working" }],
    );
  });

  it("collapses agent-only chips on plain shells and auto-falls back pane.branch to abbreviated ~ folder outside Git", () => {
    const row = projectPaneHeaderRow({
      pane: {
        pane: "p2",
        terminal: "t2",
        tab: "tab-2",
        title: "zsh",
        name: null,
        cwd: "/Users/alice/Notes/scratch",
        branch: null,
        status: null,
        program: { key: "shell", name: "zsh", icon: null, tint: false, agent: false, shell: true },
      },
      space: { id: "sp-2", machine: null, folder: "/Users/alice/Notes/scratch", branch: null },
      home: "/Users/alice",
      canopy: DEFAULT_CANOPY_SETTINGS,
      telemetry: { machines: {}, agents: {}, git: {} },
      widthPx: 500,
      now: 1_000_000,
    });

    assert.deepEqual(
      row.left.map((c) => ({ id: c.id, kind: c.kind, text: c.text })),
      [
        { id: "pane.identity", kind: "identity", text: "zsh" },
        { id: "pane.branch", kind: "folder", text: "~/Notes/scratch" },
      ],
    );
    assert.deepEqual(row.right, [], "plain shell must collapse all agent-only right chips to 0px");

    // When pane.folder is already enabled, non-Git pane.branch collapses instead of duplicating the folder
    const rowWithFolder = projectPaneHeaderRow({
      pane: {
        pane: "p2",
        terminal: "t2",
        tab: "tab-2",
        title: "zsh",
        cwd: "/Users/alice/Notes/scratch",
        branch: null,
        status: null,
        program: { key: "shell", name: "zsh", shell: true, agent: false },
      },
      home: "/Users/alice",
      canopy: {
        ...DEFAULT_CANOPY_SETTINGS,
        paneHeader: {
          ...DEFAULT_CANOPY_SETTINGS.paneHeader,
          left: ["pane.identity", "pane.branch", "pane.folder"],
        },
      },
      telemetry: { machines: {}, agents: {}, git: {} },
      widthPx: 500,
    });
    assert.deepEqual(
      rowWithFolder.left.map((c) => c.id),
      ["pane.identity", "pane.folder"],
    );
    assert.equal(rowWithFolder.left[1].shrinkPriority, 1);
  });

  it("formats Tier-2 chips when Hub telemetry is populated, flags critical context >= 85%, and trims low-priority chips in narrow panes (<260px)", () => {
    const canopyAll = {
      ...DEFAULT_CANOPY_SETTINGS,
      paneHeader: {
        position: "top",
        reveal: "always",
        left: ["pane.identity", "pane.folder", "pane.branch"],
        right: ["pane.model", "pane.context", "pane.turn_time", "pane.cost", "pane.proc", "pane.status"],
      },
    };
    const commonArgs = {
      pane: {
        pane: "p3",
        terminal: "t3",
        tab: "tab-3",
        title: "Refactor auth",
        cwd: "/Users/alice/Projects/api",
        branch: "feat/auth",
        status: "blocked",
        program: { key: "claude", name: "Claude Code", agent: true, shell: false },
      },
      tab: { id: "tab-3", working_since: 1_000_000 },
      terminal: { address: "t3", report: { turn: 9 } },
      home: "/Users/alice",
      canopy: canopyAll,
      telemetry: {
        machines: {},
        agents: {
          t3: {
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
      now: 1_252_000,
    };

    const wide = projectPaneHeaderRow({ ...commonArgs, widthPx: 720 });
    assert.equal(wide.narrow, false);
    assert.deepEqual(
      wide.right.map((c) => ({ id: c.id, text: c.text })),
      [
        { id: "pane.model", text: "Opus 4.6 · high" },
        { id: "pane.context", text: "ctx 88%" },
        { id: "pane.turn_time", text: "t9" },
        { id: "pane.cost", text: "148k · ~$0.48" },
        { id: "pane.proc", text: "3.2% · 410M" },
        { id: "pane.status", text: "Needs you" },
      ],
    );
    assert.equal(wide.right.find((c) => c.id === "pane.context").critical, true);
    assert.equal(wide.left.find((c) => c.id === "pane.folder").shrinkPriority, 1);

    // Narrow pane (<260px): drops lower-priority right chips while keeping Context Meter & Agent Status
    const narrow = projectPaneHeaderRow({ ...commonArgs, widthPx: 220 });
    assert.equal(narrow.narrow, true);
    assert.deepEqual(
      narrow.right.map((c) => c.id),
      ["pane.context", "pane.status"],
    );
  });

  it("projects arbor-status Tier-1 global chips (host health, git sync, agents with blocked focus action, palette shortcut) and collapses unavailable hardware chips", () => {
    assert.equal(
      formatPaletteShortcut(
        [{ section: "global", keys: "cmd-p", action: "app.palette" }],
        "macos",
      ),
      "⌘P commands",
    );
    assert.equal(
      formatPaletteShortcut(
        [{ section: "global", keys: "ctrl-shift-p", action: "app.palette" }],
        "linux",
      ),
      "Ctrl ⇧ P commands",
    );
    assert.equal(formatPaletteShortcut([], "macos"), "commands");

    const status = projectStatusBarRow({
      activeSpace: {
        id: "sp-1",
        name: "herdr-cloud",
        folder: "/srv/herdr-cloud",
        machine: "build-box",
        branch: "feat/oauth",
      },
      focusedPane: {
        pane: "p1",
        terminal: "build-box/t1",
        cwd: "/srv/herdr-cloud",
        branch: "feat/oauth",
        status: "working",
      },
      agents: [
        { address: "t1", pane: "p1", status: "working", seq: 10 },
        { address: "t2", pane: "p2", status: "blocked", seq: 15 },
        { address: "t3", pane: "p3", status: "blocked", seq: 22 },
        { address: "t4", pane: "p4", status: "idle", seq: 5 },
      ],
      machines: [
        { name: null, layout: "ready" },
        { name: "build-box", layout: "unavailable" },
      ],
      keys: [{ section: "global", keys: "cmd-p", action: "app.palette" }],
      platform: "macos",
      home: "/Users/alice",
      canopy: DEFAULT_CANOPY_SETTINGS,
      telemetry: {
        machines: {}, // global.cpu_ram unavailable -> collapses to 0px
        agents: {},
        git: {
          '["build-box","/srv/herdr-cloud"]': { branch: "feat/oauth", dirty: false, ahead: 3, behind: 0 },
        },
      },
    });

    assert.equal(status.visible, true);
    assert.deepEqual(
      status.left.map((c) => ({ id: c.id, text: c.text })),
      [
        { id: "global.host", text: "build-box" },
        { id: "global.git_sync", text: "⎇ feat/oauth ↑3 ↓0" },
      ],
    );
    assert.equal(status.left[0].health, "unavailable");
    assert.equal(status.left[0].badge, "offline");
    assert.equal(status.left[0].icon, "server");

    assert.deepEqual(
      status.right.map((c) => c.id),
      ["global.agents", "global.palette"],
    );
    const agentChip = status.right[0];
    assert.equal(agentChip.total, 4);
    assert.equal(agentChip.working, 1);
    assert.equal(agentChip.blocked, 2);
    assert.equal(agentChip.blockedText, "2 need you");
    assert.deepEqual(agentChip.action, {
      kind: "focus-blocked",
      pane: "p3",
      terminal: "t3",
    });

    const paletteChip = status.right[1];
    assert.equal(paletteChip.text, "⌘P commands");
    assert.deepEqual(paletteChip.action, { kind: "palette" });
  });

  it("projects independent global.disk and global.net chips with isolated 0px null collapse and legacy global.disk_net migration", () => {
    const canopySplit = {
      statusBar: {
        visible: true,
        left: ["global.host", "global.disk", "global.net", "global.git_sync"],
        right: [],
      },
    };

    // Both metrics available -> two distinct atomic chips
    const both = projectStatusBarRow({
      activeSpace: { id: "sp-1", machine: null, folder: "/repo", branch: "main" },
      machines: [{ name: null, layout: "ready" }],
      canopy: canopySplit,
      telemetry: {
        machines: {
          local: {
            diskFreeBytes: 142 * 1024 ** 3,
            netUpBps: 18 * 1024,
            netDownBps: 94 * 1024,
          },
        },
        agents: {},
        git: {},
      },
    });
    assert.deepEqual(
      both.left.map((c) => ({ id: c.id, kind: c.kind, text: c.text })),
      [
        { id: "global.host", kind: "host", text: "This computer" },
        { id: "global.disk", kind: "text", text: "Disk 142G free" },
        { id: "global.net", kind: "text", text: "↑18 ↓94 KB/s" },
        { id: "global.git_sync", kind: "git_sync", text: "⎇ main" },
      ],
    );

    // Disk available, net unavailable -> only global.net collapses to 0px
    const diskOnly = projectStatusBarRow({
      activeSpace: { id: "sp-1", machine: null },
      machines: [{ name: null, layout: "ready" }],
      canopy: canopySplit,
      telemetry: {
        machines: {
          local: {
            diskFreeBytes: 184 * 1024 ** 3,
            netUpBps: null,
            netDownBps: null,
          },
        },
        agents: {},
        git: {},
      },
    });
    assert.deepEqual(
      diskOnly.left.map((c) => ({ id: c.id, text: c.text })),
      [
        { id: "global.host", text: "This computer" },
        { id: "global.disk", text: "Disk 184G free" },
      ],
    );

    // Net available (mixed units), disk unavailable -> only global.disk collapses to 0px
    const netOnly = projectStatusBarRow({
      activeSpace: { id: "sp-1", machine: null },
      machines: [{ name: null, layout: "ready" }],
      canopy: canopySplit,
      telemetry: {
        machines: {
          local: {
            diskFreeBytes: null,
            netUpBps: 12 * 1024,
            netDownBps: 2.4 * 1024 ** 2,
          },
        },
        agents: {},
        git: {},
      },
    });
    assert.deepEqual(
      netOnly.left.map((c) => ({ id: c.id, text: c.text })),
      [
        { id: "global.host", text: "This computer" },
        { id: "global.net", text: "↑12 KB/s ↓2.4 MB/s" },
      ],
    );

    // Negative / partial net values collapse global.net; negative disk collapses global.disk
    const invalidMetrics = projectStatusBarRow({
      activeSpace: { id: "sp-1", machine: null },
      machines: [{ name: null, layout: "ready" }],
      canopy: canopySplit,
      telemetry: {
        machines: {
          local: {
            diskFreeBytes: -10,
            netUpBps: 1024,
            netDownBps: null,
          },
        },
        agents: {},
        git: {},
      },
    });
    assert.deepEqual(
      invalidMetrics.left.map((c) => c.id),
      ["global.host"],
    );

    // Legacy config with global.disk_net migrates in-place and projects separate chips
    const legacy = projectStatusBarRow({
      activeSpace: { id: "sp-1", machine: "vps-prod" },
      machines: [{ name: "vps-prod", layout: "ready" }],
      canopy: {
        statusBar: {
          visible: true,
          left: ["global.host"],
          right: ["global.disk_net", "global.palette"],
        },
      },
      keys: [{ section: "global", keys: "cmd-k", action: "app.palette" }],
      telemetry: {
        machines: {
          "vps-prod": {
            diskFreeBytes: 64 * 1024 ** 3,
            netUpBps: 5 * 1024,
            netDownBps: 20 * 1024,
          },
        },
        agents: {},
        git: {},
      },
    });
    assert.deepEqual(
      legacy.right.map((c) => ({ id: c.id, text: c.text })),
      [
        { id: "global.disk", text: "Disk 64G free" },
        { id: "global.net", text: "↑5 ↓20 KB/s" },
        { id: "global.palette", text: "⌘K commands" },
      ],
    );
  });

  it("projects pane.quota for supported agents (including Antigravity model-aware groups), shows muted dash when unavailable, and collapses to 0px on shells", () => {
    const canopyWithQuota = {
      ...DEFAULT_CANOPY_SETTINGS,
      paneHeader: {
        position: "top",
        reveal: "always",
        left: ["pane.identity"],
        right: ["pane.quota", "pane.context", "pane.status"],
      },
    };

    const quotasTelemetry = {
      local: {
        updatedAt: 1_000,
        refreshing: false,
        providers: {
          claude: {
            provider: "claude",
            status: "ok",
            plan: "Max",
            windows: [
              { id: "5h", label: "5h", usedPct: 4, resetsAt: null },
              { id: "7d", label: "7d", usedPct: 20, resetsAt: null },
            ],
            groups: null,
            error: null,
            fetchedAt: 1_000,
          },
          antigravity: {
            provider: "antigravity",
            status: "ok",
            plan: "Pro",
            windows: [
              { id: "5h", label: "5h", usedPct: 10, resetsAt: null },
              { id: "7d", label: "7d", usedPct: 30, resetsAt: null },
            ],
            groups: [
              {
                id: "gemini",
                name: "Gemini",
                windows: [
                  { id: "5h", label: "5h", usedPct: 10, resetsAt: null },
                  { id: "7d", label: "7d", usedPct: 30, resetsAt: null },
                ],
              },
              {
                id: "3p",
                name: "Claude & GPT",
                windows: [
                  { id: "5h", label: "5h", usedPct: 88, resetsAt: null },
                  { id: "7d", label: "7d", usedPct: 42, resetsAt: null },
                ],
              },
            ],
            error: null,
            fetchedAt: 1_000,
          },
          codex: {
            provider: "codex",
            status: "unavailable",
            plan: null,
            windows: [],
            groups: null,
            error: null,
            fetchedAt: 1_000,
          },
        },
      },
    };

    // Claude Code connected -> formatted 5h/7d windows
    const claudeRow = projectPaneHeaderRow({
      pane: {
        pane: "p-claude",
        terminal: "t-claude",
        tab: "tab-1",
        status: "working",
        program: { key: "claude", name: "Claude Code", shell: false },
      },
      space: { id: "sp-1", machine: null },
      canopy: canopyWithQuota,
      telemetry: { machines: {}, agents: {}, git: {}, quotas: quotasTelemetry },
      widthPx: 640,
    });
    const claudeChip = claudeRow.right.find((c) => c.id === "pane.quota");
    assert.equal(claudeChip.kind, "quota");
    assert.equal(claudeChip.provider, "claude");
    assert.equal(claudeChip.text, "5h 4% · 7d 20%");
    assert.equal(claudeChip.critical, false);
    assert.equal(claudeChip.empty, false);
    assert.equal(claudeChip.flexNone, true);

    // Antigravity with Gemini model -> selects "gemini" group
    const agyGeminiRow = projectPaneHeaderRow({
      pane: {
        pane: "p-agy",
        terminal: "t-agy",
        tab: "tab-2",
        program: { key: "antigravity", name: "Antigravity", shell: false },
      },
      space: { id: "sp-1", machine: null },
      canopy: canopyWithQuota,
      telemetry: {
        machines: {},
        agents: { "t-agy": { model: "Gemini 2.5 Pro" } },
        git: {},
        quotas: quotasTelemetry,
      },
      widthPx: 640,
    });
    const agyGeminiChip = agyGeminiRow.right.find((c) => c.id === "pane.quota");
    assert.equal(agyGeminiChip.text, "5h 10% · 7d 30%");
    assert.equal(agyGeminiChip.critical, false);

    // Antigravity with non-Gemini (3P) model -> selects "3p" group and flags critical >= 85%
    const agy3pRow = projectPaneHeaderRow({
      pane: {
        pane: "p-agy",
        terminal: "t-agy",
        tab: "tab-2",
        program: { key: "antigravity", name: "Antigravity", shell: false },
      },
      space: { id: "sp-1", machine: null },
      canopy: canopyWithQuota,
      telemetry: {
        machines: {},
        agents: { "t-agy": { model: "Opus 4.6", contextPct: 50 } },
        git: {},
        quotas: quotasTelemetry,
      },
      widthPx: 640,
    });
    const agy3pChip = agy3pRow.right.find((c) => c.id === "pane.quota");
    assert.equal(agy3pChip.text, "5h 88% · 7d 42%");
    assert.equal(agy3pChip.critical, true);
    assert.equal(agy3pChip.empty, false);

    // Narrow pane (<260px) drops pane.quota while keeping pane.context
    const narrowAgy = projectPaneHeaderRow({
      pane: {
        pane: "p-agy",
        terminal: "t-agy",
        tab: "tab-2",
        program: { key: "antigravity", name: "Antigravity", shell: false },
      },
      space: { id: "sp-1", machine: null },
      canopy: canopyWithQuota,
      telemetry: {
        machines: {},
        agents: { "t-agy": { model: "Opus 4.6", contextPct: 50 } },
        git: {},
        quotas: quotasTelemetry,
      },
      widthPx: 220,
    });
    assert.deepEqual(
      narrowAgy.right.map((c) => c.id),
      ["pane.context"],
    );

    // Supported agent unavailable / API key -> muted dash placeholder
    const codexRow = projectPaneHeaderRow({
      pane: {
        pane: "p-codex",
        terminal: "t-codex",
        tab: "tab-3",
        program: { key: "codex", name: "Codex", shell: false },
      },
      space: { id: "sp-1", machine: null },
      canopy: canopyWithQuota,
      telemetry: { machines: {}, agents: {}, git: {}, quotas: quotasTelemetry },
      widthPx: 640,
    });
    const codexChip = codexRow.right.find((c) => c.id === "pane.quota");
    assert.equal(codexChip.kind, "quota");
    assert.equal(codexChip.provider, "codex");
    assert.equal(codexChip.text, "—");
    assert.equal(codexChip.empty, true);
    assert.equal(codexChip.critical, false);

    // Plain shell and unsupported program -> 0px collapse (null)
    const shellRow = projectPaneHeaderRow({
      pane: {
        pane: "p-shell",
        terminal: "t-shell",
        tab: "tab-4",
        program: { key: "claude", name: "zsh", shell: true },
      },
      space: { id: "sp-1", machine: null },
      canopy: canopyWithQuota,
      telemetry: { machines: {}, agents: {}, git: {}, quotas: quotasTelemetry },
      widthPx: 640,
    });
    assert.equal(shellRow.right.some((c) => c.id === "pane.quota"), false);

    const vimRow = projectPaneHeaderRow({
      pane: {
        pane: "p-vim",
        terminal: "t-vim",
        tab: "tab-5",
        program: { key: "vim", name: "vim", shell: false },
      },
      space: { id: "sp-1", machine: null },
      canopy: canopyWithQuota,
      telemetry: { machines: {}, agents: {}, git: {}, quotas: quotasTelemetry },
      widthPx: 640,
    });
    assert.equal(vimRow.right.some((c) => c.id === "pane.quota"), false);
  });

  it("projects global.quota in status bar for 0, 1, and multiple active providers with canonical order and critical flag", () => {
    const canopyQuotaStatus = {
      ...DEFAULT_CANOPY_SETTINGS,
      statusBar: {
        visible: true,
        left: ["global.host"],
        right: ["global.quota", "pane.quota", "global.palette"],
      },
    };

    // 0 active providers -> localized empty label
    const emptyStatus = projectStatusBarRow({
      activeSpace: { id: "sp-1", machine: null },
      machines: [{ name: null, layout: "ready" }],
      canopy: canopyQuotaStatus,
      telemetry: { machines: {}, agents: {}, git: {}, quotas: {} },
    });
    const emptyChip = emptyStatus.right.find((c) => c.id === "global.quota");
    assert.equal(emptyChip.kind, "global_quota");
    assert.equal(emptyChip.text, "Quota —");
    assert.equal(emptyChip.empty, true);
    assert.equal(emptyChip.activeCount, 0);
    assert.equal(emptyChip.critical, false);
    assert.deepEqual(emptyChip.action, { kind: "account-usage" });

    // 1 active provider -> labelled windows
    const oneActive = projectStatusBarRow({
      activeSpace: { id: "sp-1", machine: null },
      machines: [{ name: null, layout: "ready" }],
      canopy: canopyQuotaStatus,
      telemetry: {
        machines: {},
        agents: {},
        git: {},
        quotas: {
          local: {
            updatedAt: 1000,
            refreshing: false,
            providers: {
              claude: {
                provider: "claude",
                status: "ok",
                windows: [
                  { id: "5h", label: "5h", usedPct: 0 },
                  { id: "7d", label: "7d", usedPct: 6 },
                ],
                groups: null,
              },
            },
          },
        },
      },
    });
    const oneChip = oneActive.right.find((c) => c.id === "global.quota");
    assert.equal(oneChip.text, "Claude 5h 0% · 7d 6%");
    assert.equal(oneChip.empty, false);
    assert.equal(oneChip.activeCount, 1);
    assert.equal(oneChip.critical, false);

    // 2-3 active providers -> compact format in canonical claude -> antigravity -> codex order
    const multiActive = projectStatusBarRow({
      activeSpace: { id: "sp-2", machine: "vps-prod" },
      focusedPane: {
        pane: "p1",
        terminal: "vps-prod/t1",
        program: { key: "codex", name: "Codex", shell: false },
      },
      machines: [{ name: "vps-prod", layout: "ready" }],
      canopy: canopyQuotaStatus,
      telemetry: {
        machines: {},
        agents: {},
        git: {},
        quotas: {
          "vps-prod": {
            updatedAt: 2000,
            refreshing: false,
            providers: {
              codex: {
                provider: "codex",
                status: "ok",
                windows: [
                  { id: "5h", label: "5h", usedPct: 91 },
                  { id: "7d", label: "7d", usedPct: 45 },
                ],
                groups: null,
              },
              antigravity: {
                provider: "antigravity",
                status: "ok",
                windows: [
                  { id: "5h", label: "5h", usedPct: 4 },
                  { id: "7d", label: "7d", usedPct: 20 },
                ],
                groups: null,
              },
              claude: {
                provider: "claude",
                status: "ok",
                windows: [
                  { id: "5h", label: "5h", usedPct: 0 },
                  { id: "7d", label: "7d", usedPct: 6 },
                ],
                groups: null,
              },
            },
          },
        },
      },
    });
    const multiChip = multiActive.right.find((c) => c.id === "global.quota");
    assert.equal(multiChip.text, "Claude 0%·6% · Agy 4%·20% · Codex 91%·45%");
    assert.equal(multiChip.empty, false);
    assert.equal(multiChip.activeCount, 3);
    assert.equal(multiChip.critical, true);

    const focusedPaneQuota = multiActive.right.find((c) => c.id === "pane.quota");
    assert.equal(focusedPaneQuota.text, "5h 91% · 7d 45%");
    assert.equal(focusedPaneQuota.critical, true);
  });

  it("projects global.* chips inside projectPaneHeaderRow (resolving host from space ?? activeSpace) and defaults safely", () => {
    const canopyWithGlobalsInPane = {
      ...DEFAULT_CANOPY_SETTINGS,
      paneHeader: {
        position: "top",
        reveal: "always",
        left: ["global.host", "pane.identity", "global.git_sync", "global.cpu_ram"],
        right: ["global.disk", "global.net", "global.agents", "global.quota", "global.palette"],
      },
    };

    const row = projectPaneHeaderRow({
      pane: {
        pane: "p1",
        terminal: "vps-prod/t1",
        tab: "tab-1",
        title: "Deploy release",
        cwd: "/srv/app",
        branch: "release/v2",
        status: "working",
        program: { key: "claude", name: "Claude Code", shell: false },
      },
      space: null,
      activeSpace: { id: "sp-remote", machine: "vps-prod", folder: "/srv/app", branch: "release/v2" },
      agents: [
        { address: "vps-prod/t1", pane: "p1", status: "working", seq: 4 },
        { address: "vps-prod/t2", pane: "p2", status: "blocked", seq: 11 },
      ],
      machines: [
        { name: null, layout: "ready" },
        { name: "vps-prod", layout: "ready" },
      ],
      keys: [{ section: "global", keys: "cmd-p", action: "app.palette" }],
      platform: "macos",
      canopy: canopyWithGlobalsInPane,
      telemetry: {
        machines: {
          "vps-prod": {
            cpuPct: 42,
            memUsedBytes: 16 * 1024 ** 3,
            memTotalBytes: 32 * 1024 ** 3,
            diskFreeBytes: 90 * 1024 ** 3,
            netUpBps: 10 * 1024,
            netDownBps: 50 * 1024,
          },
        },
        agents: {},
        git: {
          '["vps-prod","/srv/app"]': { branch: "release/v2", dirty: true, ahead: 2, behind: 1 },
        },
        quotas: {
          "vps-prod": {
            updatedAt: 1000,
            refreshing: false,
            providers: {
              claude: {
                provider: "claude",
                status: "ok",
                windows: [{ id: "5h", label: "5h", usedPct: 12 }],
                groups: null,
              },
            },
          },
        },
      },
      widthPx: 900,
    });

    assert.deepEqual(
      row.left.map((c) => ({ id: c.id, kind: c.kind, text: c.text })),
      [
        { id: "global.host", kind: "host", text: "vps-prod" },
        { id: "pane.identity", kind: "identity", text: "Claude Code · Deploy release" },
        { id: "global.git_sync", kind: "git_sync", text: "⎇ release/v2* ↑2 ↓1" },
        { id: "global.cpu_ram", kind: "cpu_ram", text: "CPU 42% · RAM 16/32G" },
      ],
    );
    assert.equal(row.left[1].programIcon, "icons/claude.svg");
    assert.equal(row.left[1].programTint, true);
    assert.equal(row.left[0].icon, "server");

    assert.deepEqual(
      row.right.map((c) => ({ id: c.id, kind: c.kind, text: c.text })),
      [
        { id: "global.disk", kind: "text", text: "Disk 90G free" },
        { id: "global.net", kind: "text", text: "↑10 ↓50 KB/s" },
        { id: "global.agents", kind: "agents", text: "2 agents · 1 working" },
        { id: "global.quota", kind: "global_quota", text: "Claude 5h 12%" },
        { id: "global.palette", kind: "palette", text: "⌘P commands" },
      ],
    );
    assert.deepEqual(row.right.find((c) => c.id === "global.agents").action, {
      kind: "focus-blocked",
      pane: "p2",
      terminal: "vps-prod/t2",
    });

    // Safe defaults when agents/machines/keys/activeSpace are omitted
    const minimal = projectPaneHeaderRow({
      pane: { pane: "p1", title: "zsh", program: { key: "shell", name: "zsh", shell: true } },
      canopy: {
        paneHeader: {
          left: ["global.host", "pane.identity"],
          right: ["global.agents", "global.palette"],
        },
      },
      widthPx: 600,
    });
    assert.equal(minimal.left[0].id, "global.host");
    assert.equal(minimal.left[0].text, "This computer");
    assert.equal(minimal.left[1].programIcon, null);
    assert.equal(minimal.right[0].total, 0);
    assert.equal(minimal.right[1].text, "commands");
  });

  it("projects pane.identity (with real programIcon) and pane.status inside projectStatusBarRow including Single Bottom Bar preset", () => {
    const status = projectStatusBarRow({
      activeSpace: { id: "sp-1", machine: null, folder: "/repo", branch: "feat/unified" },
      focusedPane: {
        pane: "p-claude",
        terminal: "t-claude",
        cwd: "/repo",
        branch: "feat/unified",
        title: "Unified detectors",
        status: "blocked",
        program: { key: "claude", name: "Claude Code", shell: false },
      },
      agents: [{ address: "t-claude", pane: "p-claude", status: "blocked", seq: 7 }],
      machines: [{ name: null, layout: "ready" }],
      keys: [{ section: "global", keys: "cmd-p", action: "app.palette" }],
      platform: "macos",
      canopy: {
        ...CANOPY_PRESETS.singleBar,
        statusBar: {
          ...CANOPY_PRESETS.singleBar.statusBar,
          right: ["pane.model", "pane.context", "pane.status", "global.agents", "global.palette"],
        },
      },
      telemetry: {
        machines: {},
        agents: {
          "t-claude": { model: "Opus 4.6", effort: "high", contextPct: 64 },
        },
        git: {
          '["local","/repo"]': { branch: "feat/unified", dirty: false, ahead: 1, behind: 0 },
        },
      },
    });

    assert.deepEqual(
      status.left.map((c) => c.id),
      ["global.host", "pane.identity", "global.git_sync"],
    );
    const idChip = status.left[1];
    assert.equal(idChip.kind, "identity");
    assert.equal(idChip.programName, "Claude Code");
    assert.equal(idChip.detail, "Unified detectors");
    assert.equal(idChip.programKey, "claude");
    assert.equal(idChip.programIcon, "icons/claude.svg");
    assert.equal(idChip.programTint, true);

    assert.deepEqual(
      status.right.map((c) => c.id),
      ["pane.model", "pane.context", "pane.status", "global.agents", "global.palette"],
    );
    const statusChip = status.right.find((c) => c.id === "pane.status");
    assert.equal(statusChip.kind, "status");
    assert.equal(statusChip.status, "blocked");
    assert.equal(statusChip.text, "Needs you");

    // Collapses pane.identity and pane.status cleanly when no pane is focused
    const noPane = projectStatusBarRow({
      activeSpace: { id: "sp-1", machine: null },
      focusedPane: null,
      canopy: {
        statusBar: {
          visible: true,
          left: ["global.host", "pane.identity"],
          right: ["pane.status", "global.palette"],
        },
      },
    });
    assert.deepEqual(noPane.left.map((c) => c.id), ["global.host"]);
    assert.deepEqual(noPane.right.map((c) => c.id), ["global.palette"]);
  });
});

describe("Canopy chips cover every Agent Transcript Adapter program", () => {
  it("gives every program in AGENT_PROGRAM_KEYS a fallback icon, a pane.quota chip and a global.quota slot", () => {
    const canopy = {
      ...DEFAULT_CANOPY_SETTINGS,
      paneHeader: { position: "top", reveal: "always", left: ["pane.identity"], right: ["pane.quota"] },
      statusBar: { visible: true, left: [], right: ["global.quota"] },
    };
    const providers = Object.fromEntries(
      AGENT_PROGRAM_KEYS.map((key) => [key, { provider: key, status: "ok", windows: [{ id: "5h", label: "5h", usedPct: 10 }], groups: null }]),
    );
    const telemetry = { machines: {}, agents: {}, git: {}, quotas: { local: { providers } } };
    for (const key of AGENT_PROGRAM_KEYS) {
      const pane = { pane: `p-${key}`, terminal: `t-${key}`, tab: "tab", title: "task", cwd: "/w", status: "idle", program: { key, name: key, agent: true, shell: false } };
      const row = projectPaneHeaderRow({ pane, tab: { id: "tab" }, terminal: { address: pane.terminal }, space: { id: "sp", machine: null, folder: "/w" }, canopy, telemetry, widthPx: 900, now: 0 });
      const identity = row.left.find((c) => c.id === "pane.identity");
      assert.equal(identity.programIcon, `icons/${key}.svg`, `${key} has no fallback icon`);
      assert.equal(row.right.find((c) => c.id === "pane.quota")?.provider, key, `${key} has no pane.quota chip`);
    }
    const bar = projectStatusBarRow({ activeSpace: { id: "sp", machine: null }, focusedPane: null, machines: [], canopy, telemetry });
    assert.equal(bar.right.find((c) => c.id === "global.quota").activeCount, AGENT_PROGRAM_KEYS.length);
  });
});

describe("arbor-pane split-drag coexistence seam (pane-drag.js)", () => {
  it("separates <5px pane focus clicks from >=5px drag gestures and resolves Split Right / Split Down drop indicators", () => {
    assert.equal(DRAG_SHARED_KEY, "herdr-works.arbor.drag");
    assert.equal(PANE_DRAG_THRESHOLD_PX, 5);

    assert.equal(shouldStartPaneDrag({ x: 100, y: 20 }, { x: 103, y: 23 }), false);
    assert.equal(isPaneClickFocus({ x: 100, y: 20 }, { x: 103, y: 23 }), true);

    assert.equal(shouldStartPaneDrag({ x: 100, y: 20 }, { x: 105, y: 20 }), true);
    assert.equal(isPaneClickFocus({ x: 100, y: 20 }, { x: 105, y: 20 }), false);

    assert.deepEqual(
      resolvePaneDropIndicator({ targetPane: "p1", zone: "right" }, "p1"),
      { zone: "right", label: "Split Right" },
    );
    assert.deepEqual(
      resolvePaneDropIndicator({ targetPane: "p1", zone: "down" }, "p1"),
      { zone: "down", label: "Split Down" },
    );
    assert.equal(resolvePaneDropIndicator({ targetPane: "p2", zone: "right" }, "p1"), null);
    assert.equal(resolvePaneDropIndicator(null, "p1"), null);
  });
});

describe("arbor-pane global popup anchor helper (global.host & global.quota)", () => {
  it("anchors below top pane bar, above bottom pane bar, and clamps horizontally & vertically with zoom", () => {
    assert.equal(PANE_MACHINE_SUMMARY_WIDTH, 380);
    assert.equal(PANE_MACHINE_SUMMARY_HEIGHT, 420);
    assert.equal(PANE_ACCOUNT_USAGE_WIDTH, 380);
    assert.equal(PANE_ACCOUNT_USAGE_HEIGHT, 460);

    // Top pane bar (position === "top"): anchors cleanly 6px below trigger bounds
    const topAnchor = computePanePopupAnchor(
      { bounds: { x: 300, y: 44, width: 96, height: 20 } },
      {
        bottom: false,
        popupWidth: PANE_ACCOUNT_USAGE_WIDTH,
        popupHeight: PANE_ACCOUNT_USAGE_HEIGHT,
        zoom: 1,
        viewport: { width: 1440, height: 900 },
      },
    );
    assert.deepEqual(topAnchor, { x: 300, y: 70 });

    // Bottom pane bar (position === "bottom"): anchors cleanly 6px above trigger bounds
    const bottomAnchor = computePanePopupAnchor(
      { bounds: { x: 300, y: 850, width: 96, height: 20 } },
      {
        bottom: true,
        popupWidth: PANE_MACHINE_SUMMARY_WIDTH,
        popupHeight: PANE_MACHINE_SUMMARY_HEIGHT,
        zoom: 1,
        viewport: { width: 1440, height: 900 },
      },
    );
    assert.deepEqual(bottomAnchor, { x: 300, y: 850 - 6 - 420 });
    assert.equal(bottomAnchor.y + 420, 850 - 6);

    // Horizontal clamp near right viewport edge
    const rightClamped = computePanePopupAnchor(
      { bounds: { x: 1320, y: 44, width: 80, height: 20 } },
      {
        bottom: false,
        popupWidth: PANE_ACCOUNT_USAGE_WIDTH,
        popupHeight: PANE_ACCOUNT_USAGE_HEIGHT,
        zoom: 1,
        viewport: { width: 1440, height: 900 },
      },
    );
    assert.equal(rightClamped.x, 1440 - 380 - 12);
    assert.equal(rightClamped.y, 70);

    // Vertical clamp for lower split pane when top bar is near bottom of window
    const lowerSplitClamped = computePanePopupAnchor(
      { bounds: { x: 300, y: 650, width: 90, height: 20 } },
      {
        bottom: false,
        popupWidth: PANE_ACCOUNT_USAGE_WIDTH,
        popupHeight: PANE_ACCOUNT_USAGE_HEIGHT,
        zoom: 1,
        viewport: { width: 1440, height: 900 },
      },
    );
    assert.equal(lowerSplitClamped.y, 900 - 460 - 12);

    // Vertical clamp for upper split pane when bottom bar is too high for popup above it
    const upperSplitClamped = computePanePopupAnchor(
      { bounds: { x: 300, y: 200, width: 90, height: 20 } },
      {
        bottom: true,
        popupWidth: PANE_ACCOUNT_USAGE_WIDTH,
        popupHeight: PANE_ACCOUNT_USAGE_HEIGHT,
        zoom: 1,
        viewport: { width: 1440, height: 900 },
      },
    );
    assert.equal(upperSplitClamped.y, 12);

    // Zoom scaling (1.25x): window-pixel viewport & popup dimensions stay aligned
    const zoomed = computePanePopupAnchor(
      { position: { x: 1650, y: 1060 } },
      {
        bottom: true,
        popupWidth: PANE_ACCOUNT_USAGE_WIDTH,
        popupHeight: PANE_ACCOUNT_USAGE_HEIGHT,
        zoom: 1.25,
        viewport: { width: 1800, height: 1125 },
      },
    );
    const expectedZoomMaxX = Math.round(1800 - Math.round(380 * 1.25) - Math.round(12 * 1.25));
    assert.equal(zoomed.x, expectedZoomMaxX);
    assert.ok(zoomed.y >= Math.round(12 * 1.25));
    assert.ok(zoomed.y + Math.round(460 * 1.25) <= 1125 - Math.round(12 * 1.25));

    // Safe viewport reader handles valid ambient window and throwing access cleanly
    assert.deepEqual(
      readViewportSize({ window: { viewport_size: () => ({ width: 1280, height: 800 }) } }),
      { width: 1280, height: 800 },
    );
    assert.equal(
      readViewportSize({
        window: {
          viewport_size() {
            throw new Error("outside host call");
          },
        },
      }),
      null,
    );

    // Verify arbor-pane/main.js wires computePanePopupAnchor & PANE_ACCOUNT_USAGE_HEIGHT (460)
    const paneMainSrc = fs.readFileSync(
      new URL("../mods/arbor-pane/main.js", import.meta.url),
      "utf8",
    );
    assert.match(paneMainSrc, /height:\s*PANE_ACCOUNT_USAGE_HEIGHT/);
    assert.match(paneMainSrc, /height:\s*PANE_MACHINE_SUMMARY_HEIGHT/);
    assert.match(paneMainSrc, /computePanePopupAnchor/);
  });
});
