import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  ACCOUNT_USAGE_BACKOFF_MS,
  ACCOUNT_USAGE_EXEC_TIMEOUT_MS,
  ACCOUNT_USAGE_POLL_MS,
  collectQuotaTargetMachines,
  formatWindowLabel,
  parseAntigravityUsagePayload,
  parseClaudeUsagePayload,
  parseCodexRolloutRateLimits,
  parseCodexWhamUsagePayload,
} from "../mods/arbor-status/core/account-usage-collector.js";
import {
  ACCOUNT_USAGE_MAX_HEIGHT,
  ACCOUNT_USAGE_MIN_HEIGHT,
  ACCOUNT_USAGE_POPUP_HEIGHT,
  ACCOUNT_USAGE_POPUP_WIDTH,
  estimateAccountUsagePopupHeight,
  formatResetCountdown,
  projectAccountUsageSummary,
  selectAntigravityWindows,
} from "../mods/arbor-status/core/account-usage-summary.js";
import { TELEMETRY_HUB_SYMBOL, acquireTelemetryHub } from "../mods/arbor-status/core/telemetry-hub.js";
import {
  DEFAULT_CANOPY_SETTINGS,
  chipIdsFedBy,
  isAnyChipPlaced,
} from "../mods/arbor-status/core/canopy-schema.js";
import { attachProbes } from "./support/canopy-probes.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ARBOR_DIR = path.resolve(__dirname, "..");

/** The Telemetry Hub's demand gate for the Account Usage probe adapter. */
const isQuotaChipEnabled = (canopy) => isAnyChipPlaced(canopy, chipIdsFedBy("account-usage"));

function makeScheduler() {
  const timers = [];
  return {
    timers,
    scheduler: {
      scheduleEvery(ms, fn) {
        const entry = { ms, fn, cancelled: false };
        timers.push(entry);
        return {
          cancel() {
            entry.cancelled = true;
          },
          isDone() {
            return entry.cancelled;
          },
        };
      },
    },
  };
}

describe("Account Usage helpers & parsers", () => {
  it("formats window labels accurately from window minutes", () => {
    assert.equal(formatWindowLabel(300), "5h");
    assert.equal(formatWindowLabel(10080), "7d");
    assert.equal(formatWindowLabel(43200), "30d");
    assert.equal(formatWindowLabel(1440), "1d");
    assert.equal(formatWindowLabel(60), "1h");
    assert.equal(formatWindowLabel(90), "90m");
    assert.equal(formatWindowLabel(0), "");
    assert.equal(formatWindowLabel(null), "");
  });

  it("demands Account Usage only while pane.quota or global.quota sits on a visible bar", () => {
    assert.equal(isQuotaChipEnabled(null), false);
    assert.equal(isQuotaChipEnabled(DEFAULT_CANOPY_SETTINGS), false);

    // pane.quota enabled in visible paneHeader
    assert.equal(
      isQuotaChipEnabled({
        ...DEFAULT_CANOPY_SETTINGS,
        paneHeader: { ...DEFAULT_CANOPY_SETTINGS.paneHeader, reveal: "always", right: ["pane.model", "pane.quota"] },
      }),
      true,
    );

    // pane.quota in hidden paneHeader must remain disabled
    assert.equal(
      isQuotaChipEnabled({
        ...DEFAULT_CANOPY_SETTINGS,
        paneHeader: { ...DEFAULT_CANOPY_SETTINGS.paneHeader, reveal: "hidden", right: ["pane.quota"] },
      }),
      false,
    );

    // global.quota in visible statusBar
    assert.equal(
      isQuotaChipEnabled({
        ...DEFAULT_CANOPY_SETTINGS,
        statusBar: { ...DEFAULT_CANOPY_SETTINGS.statusBar, visible: true, right: ["global.quota"] },
      }),
      true,
    );

    // pane.quota in visible statusBar
    assert.equal(
      isQuotaChipEnabled({
        ...DEFAULT_CANOPY_SETTINGS,
        statusBar: { ...DEFAULT_CANOPY_SETTINGS.statusBar, visible: true, left: ["pane.quota"] },
      }),
      true,
    );

    // global.quota in hidden statusBar must remain disabled when not on paneHeader
    assert.equal(
      isQuotaChipEnabled({
        ...DEFAULT_CANOPY_SETTINGS,
        statusBar: { ...DEFAULT_CANOPY_SETTINGS.statusBar, visible: false, right: ["global.quota", "pane.quota"] },
      }),
      false,
    );

    // global.quota in visible paneHeader (left or right) MUST be enabled even when statusBar is hidden
    assert.equal(
      isQuotaChipEnabled({
        ...DEFAULT_CANOPY_SETTINGS,
        paneHeader: { ...DEFAULT_CANOPY_SETTINGS.paneHeader, reveal: "always", right: ["global.quota"] },
        statusBar: { ...DEFAULT_CANOPY_SETTINGS.statusBar, visible: false, left: [], right: [] },
      }),
      true,
    );
    assert.equal(
      isQuotaChipEnabled({
        ...DEFAULT_CANOPY_SETTINGS,
        paneHeader: { ...DEFAULT_CANOPY_SETTINGS.paneHeader, reveal: "hover", left: ["global.quota"], right: [] },
        statusBar: { ...DEFAULT_CANOPY_SETTINGS.statusBar, visible: true, left: [], right: [] },
      }),
      true,
    );

    // global.quota in hidden paneHeader (with statusBar hidden) must remain disabled
    assert.equal(
      isQuotaChipEnabled({
        ...DEFAULT_CANOPY_SETTINGS,
        paneHeader: { ...DEFAULT_CANOPY_SETTINGS.paneHeader, reveal: "hidden", right: ["global.quota"] },
        statusBar: { ...DEFAULT_CANOPY_SETTINGS.statusBar, visible: false, left: [], right: [] },
      }),
      false,
    );
  });

  it("collects multi-machine pane targets when global.quota is placed on paneHeader (with statusBar hidden or visible)", async () => {
    const baseState = {
      visible: true,
      platform: "macos",
      machines: [
        { name: null, layout: "ready" },
        { name: "vps-dev", layout: "ready" },
        { name: "offline-box", layout: "unavailable" },
      ],
      spaces: [
        { id: "sp-local", active: true, machine: null, tabs: [{ id: "tab-local", active: true }] },
        { id: "sp-vps", active: false, machine: "vps-dev", tabs: [{ id: "vps-dev/tab-2", active: true }] },
        { id: "sp-off", active: false, machine: "offline-box", tabs: [{ id: "offline-box/tab-3", active: true }] },
      ],
      panes: [
        { pane: "p1", tab: "tab-local", terminal: "t1" },
        { pane: "vps-dev/p2", tab: "vps-dev/tab-2", terminal: "vps-dev/t2" },
        { pane: "offline-box/p3", tab: "offline-box/tab-3", terminal: "offline-box/t3" },
      ],
    };

    const hiddenStatusCanopy = {
      ...DEFAULT_CANOPY_SETTINGS,
      paneHeader: { ...DEFAULT_CANOPY_SETTINGS.paneHeader, reveal: "always", right: ["global.quota"] },
      statusBar: { ...DEFAULT_CANOPY_SETTINGS.statusBar, visible: false, left: [], right: [] },
    };
    assert.deepEqual(
      collectQuotaTargetMachines({ ...baseState, canopy: hiddenStatusCanopy }),
      [null, "vps-dev"],
    );

    const visibleStatusCanopy = {
      ...DEFAULT_CANOPY_SETTINGS,
      paneHeader: { ...DEFAULT_CANOPY_SETTINGS.paneHeader, reveal: "always", left: ["global.quota"], right: [] },
      statusBar: { ...DEFAULT_CANOPY_SETTINGS.statusBar, visible: true, left: [], right: [] },
    };
    assert.deepEqual(
      collectQuotaTargetMachines({ ...baseState, canopy: visibleStatusCanopy }),
      [null, "vps-dev"],
    );

    // End-to-end reconcile with global.quota ONLY on paneHeader and statusBar.visible = false
    const fakeRoot = {};
    const hub = acquireTelemetryHub(fakeRoot);
    const probedMachines = new Set();
    const { timers, scheduler } = makeScheduler();
    const liveState = { ...baseState, canopy: hiddenStatusCanopy };
    const collector = attachProbes(hub, {
      getRuntimeState: () => liveState,
      async exec(_cmd, args, opts) {
        probedMachines.add(opts?.on ?? "local");
        if (args[2] === "arbor-quota-claude") {
          return {
            code: 0,
            stdout: `ARBOR_PLAN:max\nARBOR_HTTP:200\n${JSON.stringify({
              five_hour: { utilization: 21, resets_at: "2026-12-05T21:00:00Z" },
            })}\n`,
            stderr: "",
          };
        }
        return { code: 42, stdout: "", stderr: "" };
      },
    }, ["account-usage"]);
    const unsub = hub.subscribe(() => {});
    collector.reconcile(liveState, scheduler);
    await collector.flush();

    assert.equal(timers.length, 1);
    assert.equal(probedMachines.has("local"), true);
    assert.equal(probedMachines.has("vps-dev"), true);
    assert.equal(probedMachines.has("offline-box"), false);
    assert.equal(hub.getSnapshot().quotas.local.providers.claude.windows[0].usedPct, 21);
    assert.equal(hub.getSnapshot().quotas["vps-dev"].providers.claude.windows[0].usedPct, 21);
    unsub();
  });

  it("parses Claude OAuth usage payload (five_hour + seven_day) and limits[] fallback", () => {
    const nowMs = 1_765_000_000_000;
    const payload = JSON.stringify({
      five_hour: { utilization: 12.4, resets_at: "2026-12-05T21:00:00.000000+00:00" },
      seven_day: { utilization: 87.6, resets_at: "2026-12-10T04:00:00Z" },
    });

    const parsed = parseClaudeUsagePayload(payload, "max", nowMs);
    assert.equal(parsed.provider, "claude");
    assert.equal(parsed.status, "ok");
    assert.equal(parsed.plan, "Max");
    assert.equal(parsed.groups, null);
    assert.equal(parsed.error, null);
    assert.equal(parsed.fetchedAt, nowMs);
    assert.equal(parsed.windows.length, 2);
    assert.equal(parsed.windows[0].id, "5h");
    assert.equal(parsed.windows[0].label, "5h");
    assert.equal(parsed.windows[0].usedPct, 12);
    assert.equal(parsed.windows[0].resetsAt, Date.parse("2026-12-05T21:00:00.000+00:00"));
    assert.equal(parsed.windows[1].id, "7d");
    assert.equal(parsed.windows[1].usedPct, 88);

    // Fallback to limits[] when five_hour / seven_day are absent
    const limitsPayload = JSON.stringify({
      limits: [
        { id: "weekly", window_minutes: 10080, utilization: 40.2, resets_at: "2026-12-10T00:00:00Z" },
        { id: "session", window_minutes: 300, utilization: 3.7, resets_at: "1970-01-01T00:00:00Z" },
      ],
    });
    const fallback = parseClaudeUsagePayload(limitsPayload, "pro", nowMs);
    assert.equal(fallback.status, "ok");
    assert.equal(fallback.plan, "Pro");
    assert.deepEqual(
      fallback.windows.map((w) => ({ id: w.id, label: w.label, usedPct: w.usedPct, resetsAt: w.resetsAt })),
      [
        { id: "5h", label: "5h", usedPct: 4, resetsAt: null },
        { id: "7d", label: "7d", usedPct: 40, resetsAt: Date.parse("2026-12-10T00:00:00Z") },
      ],
    );

    // Invalid or empty JSON -> unavailable
    const empty = parseClaudeUsagePayload("not json", null, nowMs);
    assert.equal(empty.status, "unavailable");
    assert.deepEqual(empty.windows, []);
  });

  it("parses Antigravity agy usage --json, converts remaining_fraction to used %, normalizes 1970 reset_time, and maps gemini/3p groups", () => {
    const nowMs = 1_765_000_000_000;
    const payload = JSON.stringify({
      command: {
        status: "ok",
        data: {
          groups: [
            {
              name: "Claude & GPT",
              buckets: [
                { id: "3p-weekly", window: "weekly", remaining_fraction: 0.35, reset_time: "2026-12-12T00:00:00Z" },
                { id: "3p-5h", window: "5h", remaining_fraction: 0.75, reset_time: "2026-12-05T19:00:00Z" },
              ],
            },
            {
              name: "Gemini",
              buckets: [
                { id: "gemini-weekly", window: "weekly", remaining_fraction: 0.8, reset_time: "1970-01-01T00:00:00Z" },
                { id: "gemini-5h", window: "5h", remaining_fraction: 0.96, reset_time: "2026-12-05T20:30:00Z" },
              ],
            },
          ],
        },
      },
    });

    const parsed = parseAntigravityUsagePayload(payload, nowMs);
    assert.equal(parsed.provider, "antigravity");
    assert.equal(parsed.status, "ok");
    assert.equal(parsed.groups.length, 2);
    assert.equal(parsed.groups[0].id, "gemini");
    assert.equal(parsed.groups[1].id, "3p");

    // 5h sorted before 7d (weekly -> 7d), remaining_fraction converted to usedPct, 1970 -> null
    assert.deepEqual(parsed.groups[0].windows, [
      { id: "5h", label: "5h", usedPct: 4, resetsAt: Date.parse("2026-12-05T20:30:00Z") },
      { id: "7d", label: "7d", usedPct: 20, resetsAt: null },
    ]);
    assert.deepEqual(parsed.groups[1].windows, [
      { id: "5h", label: "5h", usedPct: 25, resetsAt: Date.parse("2026-12-05T19:00:00Z") },
      { id: "7d", label: "7d", usedPct: 65, resetsAt: Date.parse("2026-12-12T00:00:00Z") },
    ]);

    // Top-level windows come from gemini group
    assert.deepEqual(parsed.windows, parsed.groups[0].windows);

    // Empty groups -> unavailable
    const noGroups = parseAntigravityUsagePayload(JSON.stringify({ command: { data: { groups: [] } } }), nowMs);
    assert.equal(noGroups.status, "unavailable");
    assert.equal(noGroups.groups, null);
  });

  it("parses Codex WHAM API usage payload", () => {
    const nowMs = 1_765_000_000_000;
    const payload = JSON.stringify({
      plan_type: "plus",
      rate_limit: {
        primary_window: { used_percent: 14.6, limit_window_seconds: 18000, reset_at: 1_765_010_000 },
        secondary_window: { used_percent: 51, limit_window_seconds: 604800, reset_at: 1_765_500_000 },
      },
    });

    const parsed = parseCodexWhamUsagePayload(payload, nowMs);
    assert.equal(parsed.provider, "codex");
    assert.equal(parsed.status, "ok");
    assert.equal(parsed.source, "api");
    assert.equal(parsed.plan, "Plus");
    assert.deepEqual(parsed.windows, [
      { id: "5h", label: "5h", usedPct: 15, resetsAt: 1_765_010_000_000 },
      { id: "7d", label: "7d", usedPct: 51, resetsAt: 1_765_500_000_000 },
    ]);
  });

  it("parses Codex rollout JSONL from bottom, skipping null API-key rate_limits", () => {
    const nowMs = 1_765_000_000_000;
    const jsonl = [
      "{truncated first line",
      JSON.stringify({
        type: "event_msg",
        payload: {
          type: "token_count",
          rate_limits: {
            primary: { used_percent: 9, window_minutes: 300, resets_at: 1_765_005_000 },
            secondary: { used_percent: 33, window_minutes: 10080, resets_at: 1_765_400_000 },
          },
        },
      }),
      JSON.stringify({
        type: "event_msg",
        payload: {
          type: "token_count",
          rate_limits: {
            primary: { used_percent: 22, window_minutes: 300, resets_at: 1_765_009_000 },
            secondary: { used_percent: 44, window_minutes: 10080, resets_at: 1_765_400_000 },
          },
        },
      }),
      // Trailing record with null primary & secondary (API-key / custom provider) should be ignored!
      JSON.stringify({
        type: "event_msg",
        payload: {
          type: "token_count",
          rate_limits: { primary: null, secondary: null },
        },
      }),
    ].join("\n");

    const parsed = parseCodexRolloutRateLimits(jsonl, nowMs);
    assert.equal(parsed.provider, "codex");
    assert.equal(parsed.status, "ok");
    assert.equal(parsed.source, "rollout");
    assert.deepEqual(parsed.windows, [
      { id: "5h", label: "5h", usedPct: 22, resetsAt: 1_765_009_000_000 },
      { id: "7d", label: "7d", usedPct: 44, resetsAt: 1_765_400_000_000 },
    ]);

    // All-null rollout -> unavailable
    const apiKeyOnly = JSON.stringify({
      type: "event_msg",
      payload: { type: "token_count", rate_limits: { primary: null, secondary: null } },
    });
    const unavailable = parseCodexRolloutRateLimits(apiKeyOnly, nowMs);
    assert.equal(unavailable.status, "unavailable");
    assert.equal(unavailable.source, "rollout");
  });
});

describe("Account Usage probe adapter: demand gate, caching, 429 backoff & multi-machine", () => {
  it("performs ZERO exec calls when both quota chips are disabled, and pauses timers when hidden", async () => {
    const fakeRoot = {};
    const hub = acquireTelemetryHub(fakeRoot);
    const execCalls = [];
    const { timers, scheduler } = makeScheduler();

    const state = {
      visible: true,
      platform: "macos",
      canopy: DEFAULT_CANOPY_SETTINGS,
      machines: [{ name: null, layout: "ready" }],
      spaces: [{ id: "sp1", active: true, machine: null, tabs: [{ id: "t1", active: true }] }],
      panes: [{ pane: "p1", tab: "t1", terminal: "t1" }],
    };

    const collector = attachProbes(hub, {
      getRuntimeState: () => state,
      async exec(cmd, args, opts) {
        execCalls.push({ cmd, args, opts });
        return { code: 42, stdout: "", stderr: "" };
      },
    }, ["account-usage"]);

    const unsub = hub.subscribe(() => {});
    collector.reconcile(state, scheduler);
    await collector.flush();

    assert.equal(execCalls.length, 0, "must perform zero exec calls when quota chips are disabled");
    assert.equal(timers.length, 0, "must not start poll timer when quota chips are disabled");

    // Enable global.quota -> probes run and timer starts
    state.canopy = {
      ...DEFAULT_CANOPY_SETTINGS,
      statusBar: { ...DEFAULT_CANOPY_SETTINGS.statusBar, visible: true, right: ["global.quota"] },
    };
    collector.reconcile(state, scheduler);
    await collector.flush();

    assert.ok(execCalls.length > 0, "probes should execute once global.quota is enabled");
    assert.equal(timers.length, 1);
    assert.equal(timers[0].ms, ACCOUNT_USAGE_POLL_MS);

    // Visibility hidden -> pauses timer
    hub.setVisible(false);
    assert.equal(timers[0].cancelled, true);

    unsub();
  });

  it("probes Claude, Antigravity, and Codex (with rollout fallback), respects 4m TTL cache, and forces refresh via refresh()", async () => {
    let clock = 1_765_000_000_000;
    const fakeRoot = {};
    const hub = acquireTelemetryHub(fakeRoot);
    const calls = [];
    const { timers, scheduler } = makeScheduler();

    let claudePct = 10;
    const state = {
      visible: true,
      platform: "macos",
      canopy: {
        ...DEFAULT_CANOPY_SETTINGS,
        statusBar: { ...DEFAULT_CANOPY_SETTINGS.statusBar, visible: true, right: ["global.quota"] },
      },
      machines: [{ name: null, layout: "ready" }],
      spaces: [{ id: "sp1", active: true, machine: null, tabs: [{ id: "t1", active: true }] }],
      panes: [],
    };

    const collector = attachProbes(hub, {
      now: () => clock,
      getRuntimeState: () => state,
      async exec(cmd, args, opts) {
        const tag = args[2];
        calls.push({ cmd, tag, opts });
        if (tag === "arbor-quota-claude") {
          return {
            code: 0,
            stdout: `ARBOR_PLAN:max\nARBOR_HTTP:200\n${JSON.stringify({
              five_hour: { utilization: claudePct, resets_at: "2026-12-05T21:00:00Z" },
              seven_day: { utilization: 25, resets_at: "2026-12-10T00:00:00Z" },
            })}\n`,
            stderr: "",
          };
        }
        if (tag === "arbor-quota-antigravity") {
          return {
            code: 0,
            stdout: JSON.stringify({
              command: {
                data: {
                  groups: [
                    {
                      name: "Gemini",
                      buckets: [{ id: "gemini-5h", window: "5h", remaining_fraction: 0.9, reset_time: "2026-12-05T20:00:00Z" }],
                    },
                  ],
                },
              },
            }),
            stderr: "",
          };
        }
        if (tag === "arbor-quota-codex") {
          // Simulate no ChatGPT OAuth token -> falls back to rollout
          return { code: 42, stdout: "", stderr: "" };
        }
        if (tag === "arbor-codex-newest-tail") {
          // The Codex adapter tails the newest rollout's last 128 KiB.
          assert.equal(args[3], "131072");
          return {
            code: 0,
            stdout: JSON.stringify({
              type: "event_msg",
              payload: {
                type: "token_count",
                rate_limits: {
                  primary: { used_percent: 30, window_minutes: 300, resets_at: 1_765_010_000 },
                },
              },
            }),
            stderr: "",
          };
        }
        return { code: 42, stdout: "", stderr: "" };
      },
    }, ["account-usage"]);

    const unsub = hub.subscribe(() => {});
    collector.reconcile(state, scheduler);
    await collector.flush();

    const snap1 = hub.getSnapshot().quotas.local;
    assert.equal(snap1.refreshing, false);
    assert.equal(snap1.providers.claude.status, "ok");
    assert.equal(snap1.providers.claude.windows[0].usedPct, 10);
    assert.equal(snap1.providers.antigravity.status, "ok");
    assert.equal(snap1.providers.antigravity.windows[0].usedPct, 10);
    assert.equal(snap1.providers.codex.status, "ok");
    assert.equal(snap1.providers.codex.source, "rollout");
    assert.equal(snap1.providers.codex.windows[0].usedPct, 30);
    assert.equal(calls.every((c) => c.opts.timeout === ACCOUNT_USAGE_EXEC_TIMEOUT_MS), true);

    const initialCallCount = calls.length;

    // Reconcile within 4-minute TTL -> cache hit, zero extra exec calls
    clock += 60_000;
    claudePct = 55;
    collector.reconcile(state, scheduler);
    await collector.flush();
    assert.equal(calls.length, initialCallCount, "TTL cache must suppress redundant probes within 4m");

    // Manual refresh() bypasses TTL cache immediately
    await collector.refresh(null, state);
    assert.ok(calls.length > initialCallCount, "refresh() must bypass TTL cache");
    assert.equal(hub.getSnapshot().quotas.local.providers.claude.windows[0].usedPct, 55);

    // Timer tick after 4m TTL triggers fresh poll
    const beforeTick = calls.length;
    clock += ACCOUNT_USAGE_POLL_MS + 1_000;
    claudePct = 70;
    timers[0].fn();
    await collector.flush();
    assert.ok(calls.length > beforeTick);
    assert.equal(hub.getSnapshot().quotas.local.providers.claude.windows[0].usedPct, 70);

    unsub();
  });

  it("applies 10-minute HTTP 429 backoff and preserves last good Claude data", async () => {
    let clock = 1_765_000_000_000;
    const fakeRoot = {};
    const hub = acquireTelemetryHub(fakeRoot);
    let claudeExecCount = 0;
    let claudeStatus = 200;

    const state = {
      visible: true,
      platform: "linux",
      canopy: {
        ...DEFAULT_CANOPY_SETTINGS,
        statusBar: { ...DEFAULT_CANOPY_SETTINGS.statusBar, visible: true, right: ["global.quota"] },
      },
      machines: [{ name: null, layout: "ready" }],
      spaces: [{ id: "sp1", active: true, machine: null, tabs: [] }],
      panes: [],
    };

    const { scheduler } = makeScheduler();
    const collector = attachProbes(hub, {
      now: () => clock,
      getRuntimeState: () => state,
      async exec(_cmd, args) {
        const tag = args[2];
        if (tag === "arbor-quota-claude") {
          claudeExecCount += 1;
          if (claudeStatus === 200) {
            return {
              code: 0,
              stdout: `ARBOR_PLAN:pro\nARBOR_HTTP:200\n${JSON.stringify({
                five_hour: { utilization: 18, resets_at: "2026-12-05T21:00:00Z" },
              })}\n`,
              stderr: "",
            };
          }
          return {
            code: 0,
            stdout: "ARBOR_PLAN:pro\nARBOR_HTTP:429\n{\"error\":\"rate_limited\"}\n",
            stderr: "",
          };
        }
        return { code: 42, stdout: "", stderr: "" };
      },
    }, ["account-usage"]);

    const unsub = hub.subscribe(() => {});
    collector.reconcile(state, scheduler);
    await collector.flush();
    assert.equal(claudeExecCount, 1);
    assert.equal(hub.getSnapshot().quotas.local.providers.claude.status, "ok");
    assert.equal(hub.getSnapshot().quotas.local.providers.claude.windows[0].usedPct, 18);

    // Next poll after 4m hits 429 -> preserves last good data and starts 10m backoff
    clock += ACCOUNT_USAGE_POLL_MS + 1_000;
    claudeStatus = 429;
    collector.reconcile(state, scheduler);
    await collector.flush();
    assert.equal(claudeExecCount, 2);
    const after429 = hub.getSnapshot().quotas.local.providers.claude;
    assert.equal(after429.status, "ok", "429 must preserve last good data when available");
    assert.equal(after429.windows[0].usedPct, 18);
    assert.equal(after429.error, "rate_limited");

    // Another poll 4m later (still inside 10m backoff) must NOT exec Claude again
    clock += ACCOUNT_USAGE_POLL_MS + 1_000;
    collector.reconcile(state, scheduler);
    await collector.flush();
    assert.equal(claudeExecCount, 2, "must honor 10-minute backoff before re-probing Claude");

    // Once 10m backoff expires, Claude is probed again
    clock += ACCOUNT_USAGE_BACKOFF_MS;
    claudeStatus = 200;
    collector.reconcile(state, scheduler);
    await collector.flush();
    assert.equal(claudeExecCount, 3);
    assert.equal(hub.getSnapshot().quotas.local.providers.claude.error, null);

    unsub();
  });

  it("marks status 'error' on HTTP 429 when no prior good sample exists", async () => {
    const fakeRoot = {};
    const hub = acquireTelemetryHub(fakeRoot);
    const state = {
      visible: true,
      platform: "linux",
      canopy: {
        ...DEFAULT_CANOPY_SETTINGS,
        statusBar: { ...DEFAULT_CANOPY_SETTINGS.statusBar, visible: true, right: ["global.quota"] },
      },
      machines: [{ name: null, layout: "ready" }],
      spaces: [{ id: "sp1", active: true, machine: null, tabs: [] }],
      panes: [],
    };
    const collector = attachProbes(hub, {
      getRuntimeState: () => state,
      async exec(_cmd, args) {
        if (args[2] === "arbor-quota-claude") {
          return { code: 0, stdout: "ARBOR_PLAN:max\nARBOR_HTTP:429\n{}\n", stderr: "" };
        }
        return { code: 42, stdout: "", stderr: "" };
      },
    }, ["account-usage"]);
    const unsub = hub.subscribe(() => {});
    await collector.refresh(null, state);
    assert.equal(hub.getSnapshot().quotas.local.providers.claude.status, "error");
    assert.equal(hub.getSnapshot().quotas.local.providers.claude.error, "rate_limited");
    unsub();
  });

  it("threads { on: machine } for remote machines, skips unavailable remotes, and handles native Windows gracefully", async () => {
    const fakeRoot = {};
    const hub = acquireTelemetryHub(fakeRoot);
    const seenMachines = [];

    const remoteState = {
      visible: true,
      platform: "macos",
      canopy: {
        ...DEFAULT_CANOPY_SETTINGS,
        paneHeader: { ...DEFAULT_CANOPY_SETTINGS.paneHeader, reveal: "always", right: ["pane.quota"] },
      },
      machines: [
        { name: null, layout: "ready" },
        { name: "vps-dev", layout: "ready" },
        { name: "offline-box", layout: "unavailable" },
      ],
      spaces: [
        { id: "sp1", active: true, machine: "vps-dev", tabs: [{ id: "vps-dev/tab1", active: true }] },
        { id: "sp2", active: false, machine: "offline-box", tabs: [{ id: "offline-box/tab2", active: true }] },
      ],
      panes: [
        { pane: "vps-dev/p1", tab: "vps-dev/tab1", terminal: "vps-dev/t1" },
        { pane: "offline-box/p2", tab: "offline-box/tab2", terminal: "offline-box/t2" },
      ],
    };

    assert.deepEqual(collectQuotaTargetMachines(remoteState), ["vps-dev"]);

    const collector = attachProbes(hub, {
      getRuntimeState: () => remoteState,
      async exec(_cmd, args, opts) {
        seenMachines.push({ tag: args[2], on: opts?.on ?? null });
        if (args[2] === "arbor-quota-codex") {
          return {
            code: 0,
            stdout: `ARBOR_HTTP:200\n${JSON.stringify({
              plan_type: "pro",
              rate_limit: { primary_window: { used_percent: 8, limit_window_seconds: 18000 } },
            })}\n`,
            stderr: "",
          };
        }
        return { code: 42, stdout: "", stderr: "" };
      },
    }, ["account-usage"]);

    const unsub = hub.subscribe(() => {});
    const { scheduler } = makeScheduler();
    collector.reconcile(remoteState, scheduler);
    await collector.flush();

    assert.ok(seenMachines.length > 0);
    assert.equal(seenMachines.every((m) => m.on === "vps-dev"), true);
    assert.equal(hub.getSnapshot().quotas["vps-dev"].providers.codex.status, "ok");
    assert.equal(hub.getSnapshot().quotas["offline-box"], undefined);

    // Native Windows local host marks unavailable gracefully with zero shell execs
    const winExecCalls = [];
    const winHub = acquireTelemetryHub({});
    const winCollector = attachProbes(winHub, {
      exec: async (...args) => {
        winExecCalls.push(args);
        return { code: 1, stdout: "", stderr: "" };
      },
    }, ["account-usage"]);
    const unsubWin = winHub.subscribe(() => {});
    await winCollector.refresh(null, { platform: "windows", wsl: false });
    assert.equal(winExecCalls.length, 0, "native Windows must not spawn sh probes");
    assert.equal(winHub.getSnapshot().quotas.local.providers.claude.status, "unavailable");
    assert.equal(winHub.getSnapshot().quotas.local.providers.antigravity.status, "unavailable");
    assert.equal(winHub.getSnapshot().quotas.local.providers.codex.status, "unavailable");

    unsubWin();
    unsub();
  });

  it("replaces a stale pre-probe-adapter Telemetry Hub during hot-reload, stopping its collectors and keeping its snapshot", async () => {
    const legacyState = { machines: { local: { health: "ready", cpuPct: 12 } }, agents: {}, git: {}, updatedAt: 0 };
    const listeners = new Set();
    const collectors = new Map();
    let running = false;

    const legacyHub = {
      subscribe(fn) {
        listeners.add(fn);
        if (!running) {
          running = true;
          for (const c of collectors.values()) {
            // Legacy collectorContext intentionally omits updateQuota
            c.start?.({
              hub: legacyHub,
              isRunning: () => running,
              isVisible: () => true,
              notify: () => legacyHub.notify(),
            });
          }
        }
        return () => {
          listeners.delete(fn);
          if (listeners.size === 0) {
            running = false;
            for (const c of collectors.values()) c.stop?.();
          }
        };
      },
      registerCollector(name, c) {
        if (collectors.has(name)) return false;
        collectors.set(name, c);
        if (running) {
          c.start?.({
            hub: legacyHub,
            isRunning: () => running,
            isVisible: () => true,
            notify: () => legacyHub.notify(),
          });
        }
        return true;
      },
      unregisterCollector(name) {
        const prev = collectors.get(name);
        if (!prev) return false;
        collectors.delete(name);
        if (running) prev.stop?.();
        return true;
      },
      hasCollector(name) {
        return collectors.has(name);
      },
      getSnapshot() {
        return legacyState;
      },
      notify() {
        for (const fn of [...listeners]) fn(legacyState);
      },
    };

    // Simulate a pre-existing v2 collector still attached on the hot-reloaded hub
    const fakeRoot = { [TELEMETRY_HUB_SYMBOL]: legacyHub };
    let staleStopped = 0;
    legacyHub.registerCollector("account-usage", {
      version: 2,
      start() {},
      stop() {
        staleStopped += 1;
      },
    });

    const unsubLegacy = legacyHub.subscribe(() => {});

    const upgraded = acquireTelemetryHub(fakeRoot);
    assert.notEqual(upgraded, legacyHub, "a hub without the current version must be replaced");
    assert.equal(fakeRoot[TELEMETRY_HUB_SYMBOL], upgraded);
    assert.equal(acquireTelemetryHub(fakeRoot), upgraded, "the replacement is the new singleton");
    assert.equal(staleStopped, 1, "replacing the hub must stop its stale collectors");
    assert.equal(upgraded.getSnapshot().machines.local.cpuPct, 12, "published values survive the upgrade");
    assert.deepEqual(upgraded.getSnapshot().quotas, {});
    unsubLegacy();

    let notifications = 0;
    const unsub = upgraded.subscribe(() => {
      notifications += 1;
    });

    const collector = attachProbes(upgraded, {
      async exec(_cmd, args) {
        if (args[2] === "arbor-quota-claude") {
          return {
            code: 0,
            stdout: `ARBOR_PLAN:max\nARBOR_HTTP:200\n${JSON.stringify({
              five_hour: { utilization: 14, resets_at: "2026-12-05T21:00:00Z" },
            })}\n`,
            stderr: "",
          };
        }
        return { code: 42, stdout: "", stderr: "" };
      },
    }, ["account-usage"]);
    assert.equal(staleStopped, 1, "the stale collector is stopped exactly once");

    await collector.refresh(null, { platform: "macos" });
    assert.ok(notifications >= 1);
    assert.equal(upgraded.getSnapshot().quotas.local.refreshing, false);
    assert.equal(upgraded.getSnapshot().quotas.local.providers.claude.status, "ok");
    assert.equal(upgraded.getSnapshot().quotas.local.providers.claude.windows[0].usedPct, 14);

    unsub();
  });
});

describe("Account Usage Summary projection, countdown & bounded popup height", () => {
  it("formats reset countdowns accurately and returns null when expired or missing", () => {
    const now = 1_765_000_000_000;
    assert.equal(formatResetCountdown(null, now, "en"), null);
    assert.equal(formatResetCountdown(now - 1_000, now, "en"), null);
    assert.equal(formatResetCountdown(now, now, "en"), null);
    assert.equal(formatResetCountdown(now + 30_000, now, "en"), "<1m");
    assert.equal(formatResetCountdown(now + 45 * 60_000, now, "en"), "45m");
    assert.equal(formatResetCountdown(now + (3 * 60 + 21) * 60_000, now, "en"), "3h 21m");
    assert.equal(formatResetCountdown(now + 4 * 60 * 60_000, now, "en"), "4h");
    assert.equal(formatResetCountdown(now + (5 * 24 + 11) * 60 * 60_000, now, "en"), "5d 11h");
    assert.equal(formatResetCountdown(now + 2 * 24 * 60 * 60_000, now, "en"), "2d");
  });

  it("selects Antigravity 3p vs gemini windows according to modelHint", () => {
    const agyData = {
      windows: [{ id: "5h", label: "5h", usedPct: 4, resetsAt: null }],
      groups: [
        { id: "gemini", name: "Gemini", windows: [{ id: "5h", label: "5h", usedPct: 4, resetsAt: null }] },
        { id: "3p", name: "Claude & GPT", windows: [{ id: "5h", label: "5h", usedPct: 62, resetsAt: null }] },
      ],
    };

    assert.equal(selectAntigravityWindows(agyData, "")[0].usedPct, 4);
    assert.equal(selectAntigravityWindows(agyData, "Gemini 2.5 Pro")[0].usedPct, 4);
    assert.equal(selectAntigravityWindows(agyData, "Claude Opus 4.6")[0].usedPct, 62);
    assert.equal(selectAntigravityWindows(agyData, "GPT-5")[0].usedPct, 62);
    assert.deepEqual(selectAntigravityWindows(null, "Opus"), []);
  });

  it("projects summary cards with localized strings, critical flags, and deterministic bounded popup height", () => {
    assert.equal(ACCOUNT_USAGE_POPUP_WIDTH, 340);
    assert.equal(ACCOUNT_USAGE_POPUP_HEIGHT, 460);

    const now = 1_765_000_000_000;
    const telemetry = {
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
                { id: "5h", label: "5h", usedPct: 12, resetsAt: now + 3 * 3600_000 },
                { id: "7d", label: "7d", usedPct: 88, resetsAt: now - 5_000 },
              ],
              groups: null,
            },
            antigravity: {
              provider: "antigravity",
              status: "ok",
              plan: null,
              windows: [{ id: "5h", label: "5h", usedPct: 4, resetsAt: null }],
              groups: [
                {
                  id: "gemini",
                  name: "Gemini",
                  windows: [
                    { id: "5h", label: "5h", usedPct: 4, resetsAt: now + 2 * 3600_000 },
                    { id: "7d", label: "7d", usedPct: 20, resetsAt: null },
                  ],
                },
                {
                  id: "3p",
                  name: "Claude & GPT",
                  windows: [
                    { id: "5h", label: "5h", usedPct: 15, resetsAt: now + 2 * 3600_000 },
                    { id: "7d", label: "7d", usedPct: 90, resetsAt: now + 4 * 86400_000 },
                  ],
                },
              ],
            },
            codex: {
              provider: "codex",
              status: "unavailable",
              plan: null,
              source: "rollout",
              windows: [],
              groups: null,
            },
          },
        },
      },
    };

    const summary = projectAccountUsageSummary({ activeMachine: null, telemetry, now, locale: "en" });
    assert.equal(summary.machineKey, "local");
    assert.equal(summary.activeCount, 2);
    assert.equal(summary.totalCount, 3);
    assert.equal(summary.refreshing, false);
    assert.equal(summary.cards.length, 3);

    const [claude, agy, codex] = summary.cards;
    assert.equal(claude.id, "claude");
    assert.equal(claude.name, "Claude Code");
    assert.equal(claude.status, "ok");
    assert.equal(claude.plan, "Max");
    assert.equal(claude.groups.length, 1);
    assert.equal(claude.groups[0].label, null);
    assert.equal(claude.groups[0].windows[0].critical, false);
    assert.equal(claude.groups[0].windows[0].resetText, "Resets in 3h");
    assert.equal(claude.groups[0].windows[1].critical, true);
    assert.equal(claude.groups[0].windows[1].resetText, "Ready");

    assert.equal(agy.id, "antigravity");
    assert.equal(agy.groups.length, 2);
    assert.equal(agy.groups[0].label, "Gemini");
    assert.equal(agy.groups[1].label, "Claude & GPT");
    assert.equal(agy.groups[0].windows[1].resetText, null);
    assert.equal(agy.groups[1].windows[1].critical, true);

    assert.equal(codex.id, "codex");
    assert.equal(codex.status, "unavailable");
    assert.equal(codex.sourceLabel, "From recent session");
    assert.equal(codex.groups.length, 0);
    assert.ok(codex.emptyDetail.includes("API key"));

    // Bounded pixel height
    const hEmpty = estimateAccountUsagePopupHeight({ cards: [] });
    assert.equal(hEmpty, ACCOUNT_USAGE_MIN_HEIGHT);

    const hFull = estimateAccountUsagePopupHeight({ cards: summary.cards });
    assert.ok(hFull >= ACCOUNT_USAGE_MIN_HEIGHT && hFull <= ACCOUNT_USAGE_MAX_HEIGHT);

    // zh-CN locale projection check
    const zhSummary = projectAccountUsageSummary({ activeMachine: "vps-1", telemetry: null, now, locale: "zh-CN" });
    assert.equal(zhSummary.machineKey, "vps-1");
    assert.equal(zhSummary.machineLabel, "vps-1");
    assert.equal(zhSummary.activeCount, 0);
    assert.equal(zhSummary.cards[0].statusLabel, "无账号配额");

    // Loading state must not display signed-out / API-key emptyDetail copy
    const loadingSummary = projectAccountUsageSummary({
      activeMachine: null,
      telemetry: { quotas: { local: { updatedAt: 0, refreshing: true, providers: {} } } },
      now,
      locale: "en",
    });
    assert.equal(loadingSummary.refreshing, true);
    for (const card of loadingSummary.cards) {
      assert.equal(card.status, "loading");
      assert.equal(card.statusLabel, "Checking…");
      assert.equal(card.emptyDetail, null);
    }
  });
});
