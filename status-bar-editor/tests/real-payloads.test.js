import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { spawnSync } from "node:child_process";

import {
  SEGMENT_CATALOG,
  TARGET_DEFINITIONS,
  isSegmentSupported,
} from "../mods/status-bar-editor/core/capabilities.js";
import {
  SPLIT_DIVIDERS,
  createDefaultSpec,
  createPresetProfile,
  createSegment,
  normalizeProfile,
  normalizeSpec,
} from "../mods/status-bar-editor/core/schema.js";
import {
  DEFAULT_MOCK_SCENARIO_ID,
  PREVIEW_MODES,
  buildTargetPreviewProjection,
  getDefaultPaletteMockState,
  getMockNormalizedStateForTarget,
  getMockPayloadForTarget,
  getMockPiContext,
  getMockScenarioForTarget,
  getMockScenariosForTarget,
  getTargetRealTestMeta,
  renderSegmentPalettePreview,
} from "../mods/status-bar-editor/core/mocks.js";
import { describePreviewChrome } from "../mods/status-bar-editor/core/preview-projection.js";
import {
  buildRealTestErrorEnvelope,
  buildRealTestResultEnvelope,
  runRealTestForTarget,
  runTimedRealTest,
} from "../mods/status-bar-editor/core/real-test.js";
import { resolveRuntimeTestPaths } from "../mods/status-bar-editor/core/host-scripts.js";
import {
  buildSplitDividerSpan,
  computeRowBudget,
  displayWidth,
  formatSegment,
  normalizeAntigravityPayload,
  normalizeClaudePayload,
  normalizePayload,
  normalizePiState,
  renderStatusBar,
  rowPlainText,
  spansToAnsi,
  stripAnsi,
} from "../mods/status-bar-editor/core/renderer.js";
import { buildManagedRunnerSource } from "../mods/status-bar-editor/core/runtime-bundle.js";
import { buildPiExtensionSource } from "../mods/status-bar-editor/core/pi-extension-bundle.js";
import { renderCodexPreview } from "../mods/status-bar-editor/core/codex-items.js";
import { antigravityAdapter } from "../mods/status-bar-editor/core/adapters/antigravity.js";
import { createTempHostPorts } from "./helpers/temp-host-ports.js";
import { createTranslator } from "../mods/status-bar-editor/core/i18n.js";

const en = createTranslator("en").msg;

test("capabilities, schema defaults, Antigravity usageIndicators omission, and Codex v0.173.0 version", async (t) => {
  // Antigravity supports 5h/7d rate limits & prompt_cache; Pi supports agent_state
  assert.equal(isSegmentSupported("rate_limit_5h", "antigravity"), true);
  assert.equal(isSegmentSupported("rate_limit_7d", "antigravity"), true);
  assert.equal(isSegmentSupported("prompt_cache", "antigravity"), true);
  assert.equal(isSegmentSupported("agent_state", "pi"), true);

  // Split divider schema exports and normalization
  assert.deepEqual(SPLIT_DIVIDERS, ["space", "rule", "dotted", "dashed", "bar", "custom"]);
  const defSpec = createDefaultSpec("2026-12-11T00:00:00.000Z");
  assert.equal(defSpec.shared.splitDivider, "space");
  assert.equal(defSpec.shared.splitDividerChar, "─");
  assert.deepEqual(defSpec.targets.antigravity.native.usageIndicators, []);

  const normProfile = normalizeProfile({
    separator: "pipe",
    barStyle: "blocks",
    colorMode: "ansi",
    splitDivider: "custom",
    splitDividerChar: " \x1b[31m═·extra\x07 ",
    rows: defSpec.shared.rows,
  });
  assert.equal(normProfile.splitDivider, "custom");
  assert.equal(normProfile.splitDividerChar, "═·");

  const fallbackProfile = normalizeProfile({
    splitDivider: "invalid-divider",
    splitDividerChar: "\x1b[0m\x00   ",
    rows: defSpec.shared.rows,
  });
  assert.equal(fallbackProfile.splitDivider, "space");
  assert.equal(fallbackProfile.splitDividerChar, "─");

  const normSpec = normalizeSpec({
    shared: { ...defSpec.shared, splitDivider: "dashed", splitDividerChar: "==" },
  });
  assert.equal(normSpec.shared.splitDivider, "dashed");
  assert.equal(normSpec.shared.splitDividerChar, "==");
  assert.deepEqual(normSpec.targets.antigravity.native.usageIndicators, []);

  // Clean Antigravity settings.json is NOT polluted with empty usageIndicators: []
  const ports = await createTempHostPorts(t);
  const agyCfg = antigravityAdapter.configPath(ports);
  await fs.mkdir(path.dirname(agyCfg), { recursive: true });
  await fs.writeFile(agyCfg, JSON.stringify({ theme: "dark" }, null, 2), "utf8");

  const cleanPlan = await antigravityAdapter.planApply(ports, defSpec);
  const cleanDoc = JSON.parse(cleanPlan.nextRawText);
  assert.equal("usageIndicators" in cleanDoc, false);

  // Non-empty usageIndicators IS written
  defSpec.targets.antigravity.native.usageIndicators = ["quota", "reset"];
  const nonEmptyPlan = await antigravityAdapter.planApply(ports, defSpec);
  const nonEmptyDoc = JSON.parse(nonEmptyPlan.nextRawText);
  assert.deepEqual(nonEmptyDoc.usageIndicators, ["quota", "reset"]);
  await antigravityAdapter.apply(ports, defSpec, nonEmptyPlan);

  // Clearing an existing usageIndicators key writes [] explicitly
  defSpec.targets.antigravity.native.usageIndicators = [];
  const clearPlan = await antigravityAdapter.planApply(ports, defSpec);
  const clearDoc = JSON.parse(clearPlan.nextRawText);
  assert.deepEqual(clearDoc.usageIndicators, []);

  // Codex preview uses v0.173.0
  const codexRows = renderCodexPreview({ items: ["codex-version"], useColors: true }, {}, { columns: 80 });
  assert.equal(rowPlainText(codexRows[0]), "codex v0.173.0");
});

test("real Antigravity CLI v1.5.28 payloads (gemini & 3p buckets, cache, sandbox, subagents, vertical padding) match GPUI preview and Node runner", async (t) => {
  // Antigravity padding is vertical blank lines, NEVER subtracted from horizontal row budget
  assert.equal(computeRowBudget(100, { target: "antigravity", padding: 0 }), 100);
  assert.equal(computeRowBudget(100, { target: "antigravity", padding: 4 }), 100);

  const realQuotaMap = {
    "gemini-5h": {
      remaining_fraction: 0.62,
      reset_time: "2026-12-11T15:30:00Z",
      reset_in_seconds: 9000,
      disabled: false,
    },
    "gemini-weekly": {
      remaining_fraction: 0.81,
      reset_time: "2026-12-16T00:00:00Z",
      reset_in_seconds: 388800,
      disabled: false,
    },
    "3p-5h": {
      remaining_fraction: 0.25,
      reset_time: "2026-12-11T14:00:00Z",
      reset_in_seconds: 3600,
      disabled: false,
    },
    "3p-weekly": {
      remaining_fraction: 0.4,
      reset_time: "2026-12-15T00:00:00Z",
      reset_in_seconds: 302400,
      disabled: false,
    },
  };

  const geminiPayload = {
    cwd: "/Users/dev/my-app/packages/api",
    session_id: "agy-real-1",
    conversation_id: "conv-real-1",
    conversation_title: "Calibrate agy 1.5.28",
    model: { id: "gemini-4-neon-high", display_name: "Gemini 4 Neon (High)", effort: "high" },
    workspace: { current_dir: "/Users/dev/my-app/packages/api", project_dir: "/Users/dev/my-app" },
    version: "1.5.28",
    context_window: {
      total_input_tokens: 48000,
      total_output_tokens: 9500,
      context_window_size: 200000,
      used_percentage: 31,
      remaining_percentage: 69,
      current_usage: {
        input_tokens: 15000,
        output_tokens: 4000,
        cache_creation_input_tokens: 5000,
        cache_read_input_tokens: 80000,
      },
    },
    quota: realQuotaMap,
    agent_state: "tool_use",
    vcs: { type: "git", branch: "feat/agy-real", dirty: true },
    cycle_mode: "accept-edits",
    sandbox: { enabled: true, allow_network: false },
    subagents: [
      { name: "worker-a", role: "impl", model: "gemini-4-neon-high", status: "running" },
      { name: "worker-b", role: "verify", model: "gemini-4-neon-medium", status: "completed" },
    ],
    task_count: 3,
    artifact_count: 1,
    terminal_width: 140,
    cost: { total_usd: 0.54, subagent_usd: 0.12, estimated: true },
  };

  const geminiState = normalizeAntigravityPayload(geminiPayload);
  assert.deepEqual(geminiState.rate5h, {
    usedPct: 38,
    resetsAt: "2026-12-11T15:30:00Z",
    resetInSeconds: 9000,
  });
  assert.deepEqual(geminiState.rate7d, {
    usedPct: 19,
    resetsAt: "2026-12-16T00:00:00Z",
    resetInSeconds: 388800,
  });
  assert.equal(geminiState.quotaUsedPct, 38);
  assert.equal(geminiState.quotaRemainingPct, 62);
  assert.equal(geminiState.quotaReset, "2h30m");
  assert.equal(geminiState.promptCacheHitPct, 80);
  assert.equal(geminiState.sandboxEnabled, true);
  assert.equal(geminiState.sandboxAllowNetwork, false);
  assert.equal(geminiState.subagentsTotal, 2);
  assert.equal(geminiState.subagentsActive, 1);

  // 3P model selects 3p-* quota buckets instead of gemini-*
  const thirdPartyPayload = {
    ...geminiPayload,
    model: { id: "claude-sonnet-4-6", display_name: "Claude Sonnet 4.6", effort: "medium" },
    sandbox: { enabled: true, allow_network: true },
  };
  const thirdPartyState = normalizeAntigravityPayload(thirdPartyPayload);
  assert.equal(thirdPartyState.rate5h.usedPct, 75);
  assert.equal(thirdPartyState.rate7d.usedPct, 60);
  assert.equal(thirdPartyState.quotaUsedPct, 75);
  assert.equal(thirdPartyState.quotaReset, "1h");
  assert.equal(thirdPartyState.sandboxAllowNetwork, true);

  // Disabled gemini-5h bucket falls back to non-disabled matching bucket
  const disabledFallbackState = normalizeAntigravityPayload({
    ...geminiPayload,
    quota: {
      "gemini-5h": { remaining_fraction: 0.1, reset_in_seconds: 3600, disabled: true },
      "3p-5h": { remaining_fraction: 0.5, reset_in_seconds: 3600, disabled: false },
    },
  });
  assert.equal(disabledFallbackState.rate5h.usedPct, 50);

  // Full render + real Node runner parity
  const spec = createDefaultSpec();
  spec.targets.antigravity.native.padding = 3;
  spec.targets.antigravity.inheritShared = false;
  spec.targets.antigravity.override = normalizeProfile({
    separator: "pipe",
    barStyle: "blocks",
    colorMode: "ansi",
    splitDivider: "rule",
    rows: [
      {
        id: "r1",
        left: [
          createSegment("model"),
          createSegment("agent_state"),
          createSegment("cycle_mode"),
          createSegment("sandbox"),
          createSegment("subagents"),
        ],
        right: [
          createSegment("prompt_cache"),
          createSegment("rate_limit_5h"),
          createSegment("rate_limit_7d"),
          createSegment("quota"),
        ],
      },
    ],
  });

  const expectedRows = renderStatusBar(spec, geminiState, {
    target: "antigravity",
    columns: 140,
    padding: 3,
  });
  const plain = rowPlainText(expectedRows[0]);
  assert.equal(displayWidth(plain), 140, "expected full 140-col width despite vertical padding=3");
  assert.ok(plain.includes("Gemini 4 Neon (high)"));
  assert.ok(!plain.includes("(High) (high)"));
  assert.ok(plain.includes("tool_use"));
  assert.ok(plain.includes("accept-edits"));
  assert.ok(plain.includes("sandbox:isolated"));
  assert.ok(plain.includes("sub:1/2"));
  assert.ok(plain.includes("cache 80%"));
  assert.ok(plain.includes("5h 38%"));
  assert.ok(plain.includes("7d 19%"));
  assert.ok(plain.includes("quota 38% (2h30m)"));
  assert.ok(plain.includes("─"));

  // Check sandbox:net rendering for allow_network: true
  const netRows = renderStatusBar(spec, thirdPartyState, { target: "antigravity", columns: 140 });
  assert.ok(rowPlainText(netRows[0]).includes("sandbox:net"));

  // Execute actual generated runtime-bundle.js runner via child_process
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "sbe-real-agy-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const runtimeDir = path.join(dir, "runtime");
  await fs.mkdir(runtimeDir, { recursive: true });
  await fs.writeFile(path.join(dir, "spec.json"), JSON.stringify(spec, null, 2), "utf8");
  const runnerPath = path.join(runtimeDir, "runner.mjs");
  await fs.writeFile(runnerPath, buildManagedRunnerSource(), "utf8");

  const runRes = spawnSync(process.execPath, [runnerPath, "--agent=antigravity"], {
    input: JSON.stringify(geminiPayload),
    encoding: "utf8",
    timeout: 4500,
  });
  assert.equal(runRes.status, 0, runRes.stderr);
  assert.equal(runRes.stdout.trimEnd(), spansToAnsi(expectedRows, { hyperlinks: false }));
});

test("real Claude Code v2.1.330 payloads (effort object, prompt_cache.hit_ratio, workspace.git_worktree, GitLab MR, resets_at) match GPUI preview and Node runner", async (t) => {
  const claudePayload = {
    hook_event_name: "Status",
    session_id: "sess-claude-21330",
    session_name: "Calibrate claude 2.1.330",
    cwd: "/Users/dev/repos/my-app-wt-42",
    model: { id: "claude-opus-4-6", display_name: "Opus 4.6" },
    workspace: {
      current_dir: "/Users/dev/repos/my-app-wt-42",
      project_dir: "/Users/dev/repos/my-app",
      git_worktree: "/Users/dev/repos/my-app-wt-42",
    },
    version: "2.1.330",
    effort: { level: "high" },
    fast_mode: true,
    prompt_cache: { warm: true, hit_ratio: 0.84 },
    pr: {
      number: 77,
      kind: "mr",
      review_state: "changes_requested",
      url: "https://gitlab.example/group/my-app/-/merge_requests/77",
    },
    cost: { total_cost_usd: 0.91, total_duration_ms: 420000 },
    context_window: {
      total_input_tokens: 72000,
      total_output_tokens: 14000,
      context_window_size: 200000,
      used_percentage: 43,
      remaining_percentage: 57,
      current_usage: {
        input_tokens: 50000,
        output_tokens: 4000,
        cache_creation_input_tokens: 10000,
        cache_read_input_tokens: 10000, // 14% if used directly, but prompt_cache.hit_ratio (84%) must win!
      },
    },
    rate_limits: {
      five_hour: { used_percentage: 42, resets_at: "2026-12-11T16:00:00Z" },
      seven_day: { used_percentage: 19, resets_at: "2026-12-17T00:00:00Z" },
    },
    git: { branch: "feat/mr-77", dirty: true },
  };

  const state = normalizeClaudePayload(claudePayload);
  assert.equal(state.effort, "high");
  assert.equal(state.promptCacheHitPct, 84);
  assert.equal(state.worktreeName, "my-app-wt-42");
  assert.equal(state.prNumber, "77");
  assert.equal(state.prKind, "mr");
  assert.equal(state.prReviewState, "changes_requested");
  assert.equal(state.rate5h.usedPct, 42);
  assert.equal(state.rate5h.resetsAt, "2026-12-11T16:00:00Z");
  assert.equal(state.rate7d.usedPct, 19);
  assert.equal(state.rate7d.resetsAt, "2026-12-17T00:00:00Z");

  // Empty effort object never renders "[object Object]"
  const emptyEffortState = normalizeClaudePayload({ ...claudePayload, effort: {} });
  assert.equal(emptyEffortState.effort, "");

  // Absent prompt_cache falls back cleanly to context_window.current_usage
  const fallbackCachePayload = { ...claudePayload };
  delete fallbackCachePayload.prompt_cache;
  const fallbackCacheState = normalizeClaudePayload(fallbackCachePayload);
  assert.equal(fallbackCacheState.promptCacheHitPct, Math.round((10000 / 70000) * 100));

  const spec = createDefaultSpec();
  spec.shared = normalizeProfile({
    separator: "pipe",
    barStyle: "blocks",
    colorMode: "ansi",
    splitDivider: "dotted",
    rows: [
      {
        id: "r1",
        left: [
          createSegment("model"),
          createSegment("effort"),
          createSegment("worktree"),
          createSegment("pr"),
        ],
        right: [
          createSegment("prompt_cache"),
          createSegment("rate_limit_5h"),
          createSegment("rate_limit_7d"),
        ],
      },
    ],
  });

  const expectedRows = renderStatusBar(spec, state, { target: "claude", columns: 130, padding: 0 });
  const plain = rowPlainText(expectedRows[0]);
  assert.equal(plain.includes("[object Object]"), false, `found [object Object] in "${plain}"`);
  assert.ok(plain.includes("Opus 4.6 (high)"));
  assert.ok(plain.includes("wt:my-app-wt-42"));
  assert.ok(plain.includes("MR #77"));
  assert.ok(plain.includes("cache 84%"));
  assert.ok(plain.includes("5h 42%"));
  assert.ok(plain.includes("7d 19%"));
  assert.ok(plain.includes("·"));

  // Real Node runner execution parity
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "sbe-real-claude-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const runtimeDir = path.join(dir, "runtime");
  await fs.mkdir(runtimeDir, { recursive: true });
  await fs.writeFile(path.join(dir, "spec.json"), JSON.stringify(spec, null, 2), "utf8");
  const runnerPath = path.join(runtimeDir, "runner.mjs");
  await fs.writeFile(runnerPath, buildManagedRunnerSource(), "utf8");

  const runRes = spawnSync(process.execPath, [runnerPath, "--agent=claude"], {
    input: JSON.stringify(claudePayload),
    encoding: "utf8",
    timeout: 4500,
    env: { ...process.env, COLUMNS: "130" },
  });
  assert.equal(runRes.status, 0, runRes.stderr);
  assert.equal(runRes.stdout.includes("[object Object]"), false);
  assert.equal(runRes.stdout.trimEnd(), spansToAnsi(expectedRows, { hyperlinks: true }));
});

test("real Pi Coding Agent v1.5.0 dynamic import: hasUI/mode guards, isIdle/hasPendingMessages agentState, all 4 usage entry types, reasoning=false, sorted extensionStatuses", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "sbe-real-pi-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  const specPath = path.join(dir, "spec.json");
  const extPath = path.join(dir, "herdr-status-bar.js");

  const spec = createDefaultSpec();
  spec.shared = normalizeProfile({
    separator: "pipe",
    barStyle: "blocks",
    colorMode: "ansi",
    splitDivider: "bar",
    rows: [
      {
        id: "r1",
        left: [
          createSegment("model"),
          createSegment("agent_state"),
          createSegment("git_branch"),
        ],
        right: [
          createSegment("tokens"),
          createSegment("cost"),
          createSegment("extension_statuses"),
        ],
      },
    ],
  });
  await fs.writeFile(specPath, JSON.stringify(spec, null, 2), "utf8");

  const extSource = buildPiExtensionSource({ specPath, liveWatch: false });
  await fs.writeFile(extPath, extSource, "utf8");
  const mod = await import(`${pathToFileURL(extPath).href}?v=real-pi-1`);

  // 1. Guard: hasUI: false and non-tui mode MUST NOT call setFooter
  for (const blocked of [
    { hasUI: false, mode: "tui" },
    { hasUI: true, mode: "print" },
    { hasUI: false, mode: "rpc" },
  ]) {
    let startHandler = null;
    let setFooterCalls = 0;
    mod.default({
      on(ev, fn) {
        if (ev === "session_start") startHandler = fn;
      },
      registerCommand() {},
      getThinkingLevel: () => "high",
    });
    startHandler({}, {
      ...blocked,
      ui: {
        setFooter() {
          setFooterCalls += 1;
        },
      },
    });
    assert.equal(setFooterCalls, 0, `expected setFooter NOT called for ${JSON.stringify(blocked)}`);
  }

  // 2. Full TUI run with all 4 session usage entry types, dynamic isIdle/hasPendingMessages, and unsorted extensionStatuses
  let isIdleVal = false;
  let pendingVal = false;
  let activeFooter = null;
  let onStart = null;
  let onShutdown = null;

  const entries = [
    { type: "usage", usage: { input: 1000, output: 200, cacheRead: 400, cacheWrite: 100, cost: { total: 0.05 } } },
    { type: "message", message: { role: "assistant", usage: { input: 2000, output: 500, cacheRead: 1600, cacheWrite: 200, cost: { total: 0.12 } } } },
    { type: "message", message: { role: "toolResult", usage: { input: 500, output: 100, cost: { total: 0.03 } } } },
    { type: "branch_summary", usage: { input: 300, output: 100, cost: { total: 0.02 } } },
    { type: "compaction", usage: { input: 200, output: 100, cost: { total: 0.03 } } },
    { type: "message", message: { role: "user", content: "ignored" } },
  ];

  const unsortedStatuses = new Map([
    ["z-sync", "z:synced"],
    ["a-build", "a:green"],
    ["m-lint", "m:0 err"],
  ]);

  const pi = {
    on(ev, fn) {
      if (ev === "session_start") onStart = fn;
      if (ev === "session_shutdown") onShutdown = fn;
    },
    registerCommand() {},
    getThinkingLevel: () => "high",
  };
  const footerData = {
    getGitBranch: () => "main",
    getExtensionStatuses: () => unsortedStatuses,
    onBranchChange: () => () => {},
  };
  const ctx = {
    hasUI: true,
    mode: "tui",
    isIdle: () => isIdleVal,
    hasPendingMessages: () => pendingVal,
    cwd: "/Users/dev/my-app",
    model: { id: "claude-opus-4-6", name: "Opus 4.6", reasoning: true, contextWindow: 200000 },
    getContextUsage: () => ({ percent: 25 }),
    sessionManager: { getEntries: () => entries, getSessionName: () => "pi-real" },
    ui: {
      setFooter(factory) {
        activeFooter = typeof factory === "function" ? factory({ requestRender() {} }, {}, footerData) : null;
      },
    },
  };

  mod.default(pi);
  onStart({}, ctx);
  assert.ok(activeFooter, "expected footer installed for hasUI=true, mode=tui");

  // Summed totals across all 4 entry types: input=4000, output=1000 => 5.0k tok; cost=0.25 => $0.25
  const normWorking = normalizePiState(ctx, footerData, pi);
  assert.equal(normWorking.inputTokens, 4000);
  assert.equal(normWorking.outputTokens, 1000);
  assert.ok(Math.abs(normWorking.costUsd - 0.25) < 1e-9);
  assert.equal(normWorking.agentState, "working");
  assert.deepEqual(normWorking.extensionStatuses, ["a:green", "m:0 err", "z:synced"]);

  const renderedWorking = activeFooter.render(120);
  const expectedWorking = renderStatusBar(spec, normWorking, { target: "pi", columns: 120, padding: 0 }).map((r) =>
    spansToAnsi([r], { hyperlinks: false })
  );
  assert.deepEqual(renderedWorking, expectedWorking);
  const plainWorking = stripAnsi(renderedWorking[0]);
  assert.ok(plainWorking.includes("working"));
  assert.ok(plainWorking.includes("5.0k tok"));
  assert.ok(plainWorking.includes("$0.25"));
  assert.ok(plainWorking.includes("a:green · m:0 err · z:synced"));
  assert.ok(plainWorking.includes("│"));

  // Queued state (isIdle=true, hasPendingMessages=true)
  isIdleVal = true;
  pendingVal = true;
  assert.ok(stripAnsi(activeFooter.render(120)[0]).includes("queued"));

  // Idle state (isIdle=true, hasPendingMessages=false)
  pendingVal = false;
  assert.ok(stripAnsi(activeFooter.render(120)[0]).includes("idle"));

  // Non-reasoning model suppresses thinkingLevel as effort
  const nonReasoningState = normalizePiState(
    { ...ctx, model: { id: "gpt-4o-mini", name: "GPT-4o mini", reasoning: false } },
    footerData,
    pi
  );
  assert.equal(nonReasoningState.effort, "");

  onShutdown({}, ctx);
});

test("all 6 splitDivider modes enforce exact widths, graceful narrow degradation, mono styling, and runner parity", async (t) => {
  // Direct unit checks for all 6 modes
  const gap = 12;
  const sSpace = buildSplitDividerSpan(gap, { splitDivider: "space" }, false);
  assert.equal(sSpace.text, " ".repeat(12));
  assert.equal(sSpace.fg, null);
  assert.equal(sSpace.dim, false);

  const sRule = buildSplitDividerSpan(gap, { splitDivider: "rule" }, false);
  assert.equal(sRule.text, ` ${"─".repeat(10)} `);
  assert.equal(displayWidth(sRule.text), 12);
  assert.equal(sRule.fg, "dim");
  assert.equal(sRule.dim, true);

  const sDotted = buildSplitDividerSpan(gap, { splitDivider: "dotted" }, false);
  assert.equal(sDotted.text, ` ${"·".repeat(10)} `);
  assert.equal(displayWidth(sDotted.text), 12);

  const sDashed = buildSplitDividerSpan(gap, { splitDivider: "dashed" }, false);
  assert.equal(sDashed.text, ` ${"┄".repeat(10)} `);
  assert.equal(displayWidth(sDashed.text), 12);

  const sBar = buildSplitDividerSpan(gap, { splitDivider: "bar" }, false);
  assert.equal(displayWidth(sBar.text), 12);
  assert.equal(sBar.text, `${" ".repeat(5)}│${" ".repeat(6)}`);

  const sCustom1 = buildSplitDividerSpan(gap, { splitDivider: "custom", splitDividerChar: "═" }, false);
  assert.equal(sCustom1.text, ` ${"═".repeat(10)} `);
  assert.equal(displayWidth(sCustom1.text), 12);

  // 2-char custom pattern on odd inner width pads cleanly to exact gap without overflowing
  const sCustomOdd = buildSplitDividerSpan(11, { splitDivider: "custom", splitDividerChar: "·-" }, false);
  assert.equal(displayWidth(sCustomOdd.text), 11);
  assert.ok(sCustomOdd.text.startsWith(" ") && sCustomOdd.text.endsWith(" "));

  // Wide emoji custom char (width 2) never exceeds gap columns
  const sEmoji = buildSplitDividerSpan(7, { splitDivider: "custom", splitDividerChar: "🚀" }, false);
  assert.equal(displayWidth(sEmoji.text), 7);
  const sEmojiTight = buildSplitDividerSpan(3, { splitDivider: "custom", splitDividerChar: "🚀" }, false);
  assert.equal(displayWidth(sEmojiTight.text), 3);
  assert.equal(sEmojiTight.text, "   ");

  // ANSI / control chars in splitDividerChar are stripped and fall back cleanly
  const sInject = buildSplitDividerSpan(6, { splitDivider: "custom", splitDividerChar: "\x1b[31m\x07" }, false);
  assert.equal(sInject.text, " ──── ");

  // Mono mode omits fg while preserving dim
  const sMono = buildSplitDividerSpan(8, { splitDivider: "rule" }, true);
  assert.equal(sMono.fg, null);
  assert.equal(sMono.dim, true);

  // Narrow gap < 3 gracefully degrades to plain spaces for every non-space mode
  for (const mode of SPLIT_DIVIDERS) {
    for (const narrowGap of [1, 2]) {
      const sp = buildSplitDividerSpan(narrowGap, { splitDivider: mode, splitDividerChar: "═" }, false);
      assert.equal(sp.text, " ".repeat(narrowGap), `mode=${mode} gap=${narrowGap}`);
      assert.equal(sp.fg, null);
      assert.equal(sp.dim, false);
    }
  }

  // Full renderStatusBar & runner parity across all 6 modes
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "sbe-split-divider-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const runtimeDir = path.join(dir, "runtime");
  await fs.mkdir(runtimeDir, { recursive: true });
  const runnerPath = path.join(runtimeDir, "runner.mjs");
  await fs.writeFile(runnerPath, buildManagedRunnerSource(), "utf8");

  const payload = {
    cwd: "/Users/dev/app",
    model: { id: "claude-opus-4-6", display_name: "Opus" },
    cost: { total_cost_usd: 0.5 },
  };
  const state = normalizeClaudePayload(payload);

  for (const mode of SPLIT_DIVIDERS) {
    const spec = createDefaultSpec();
    spec.shared = normalizeProfile({
      separator: "pipe",
      barStyle: "blocks",
      colorMode: "ansi",
      splitDivider: mode,
      splitDividerChar: "═",
      rows: [
        {
          id: "r1",
          left: [createSegment("model", { options: { showEffort: false } })],
          right: [createSegment("cost")],
        },
        {
          id: "r2-right-only",
          left: [],
          right: [createSegment("cost")],
        },
      ],
    });
    const specPath = path.join(dir, `spec-${mode}.json`);
    await fs.writeFile(specPath, JSON.stringify(spec, null, 2), "utf8");

    const rows = renderStatusBar(spec, state, { target: "claude", columns: 60, padding: 0 });
    const budget = computeRowBudget(60, { target: "claude", padding: 0 });
    assert.equal(displayWidth(rowPlainText(rows[0])), budget, `row 0 width mismatch for ${mode}`);
    // Right-only row MUST NOT draw divider glyphs in leading space
    assert.equal(rowPlainText(rows[1]).trimStart(), "$0.50");

    const res = spawnSync(process.execPath, [runnerPath, "--agent=claude", `--spec=${specPath}`], {
      input: JSON.stringify(payload),
      encoding: "utf8",
      timeout: 4500,
      env: { ...process.env, COLUMNS: "60" },
    });
    assert.equal(res.status, 0, res.stderr);
    assert.equal(res.stdout.trimEnd(), spansToAnsi(rows, { hyperlinks: true }), `runner mismatch for ${mode}`);
  }
});

test("palette preview helper matches renderer.js output on default mock state for every Segment in SEGMENT_CATALOG", () => {
  const fixedNow = new Date(2026, 11, 13, 14, 30, 0);
  const profile = createPresetProfile("balanced");
  const defaultFallbackState = getDefaultPaletteMockState();

  const targetStates = {
    claude: normalizeClaudePayload(getMockPayloadForTarget("claude", DEFAULT_MOCK_SCENARIO_ID)),
    antigravity: normalizeAntigravityPayload(getMockPayloadForTarget("antigravity", DEFAULT_MOCK_SCENARIO_ID)),
    pi: (() => {
      const piCtx = getMockPiContext(DEFAULT_MOCK_SCENARIO_ID);
      return normalizePiState(piCtx.ctx, piCtx.footerData, piCtx.pi);
    })(),
  };

  for (const def of SEGMENT_CATALOG) {
    const templateSeg = createSegment(def.type, { id: `palette-${def.type}`, hideWhenEmpty: false });

    // Without active state, palette preview derives directly from renderer.js on the canonical default palette state
    const expectedDefault = formatSegment(templateSeg, defaultFallbackState, profile, {
      target: "claude",
      showExtensionStatuses: true,
      now: fixedNow,
    });
    assert.ok(expectedDefault && expectedDefault.text.trim(), `expected renderer output for ${def.type} on default palette state`);

    const previewDefault = renderSegmentPalettePreview(def.type, {
      state: null,
      profile,
      targetId: "claude",
      now: fixedNow,
    });
    assert.equal(previewDefault.plain, expectedDefault.text.trim(), `palette default mismatch for ${def.type}`);
    assert.deepEqual(previewDefault.spans, [expectedDefault]);

    // With each Tier 1 target's default ("working") scenario state, palette preview agrees with renderer.js
    for (const [targetId, state] of Object.entries(targetStates)) {
      const expectedLive = formatSegment(templateSeg, state, profile, {
        target: targetId,
        showExtensionStatuses: true,
        now: fixedNow,
      });
      const preview = renderSegmentPalettePreview(def.type, {
        state,
        profile,
        targetId,
        now: fixedNow,
      });
      assert.ok(preview.plain.length > 0, `empty palette preview for ${def.type} on ${targetId}`);
      assert.ok(preview.spans.length > 0);
      if (expectedLive && expectedLive.text.trim()) {
        assert.equal(preview.fallback, false, `${def.type} on ${targetId} should render live, not fallback`);
        assert.equal(preview.plain, expectedLive.text.trim(), `live mismatch for ${def.type} on ${targetId}`);
        assert.deepEqual(preview.spans, [expectedLive]);
      } else {
        assert.equal(preview.fallback, true);
        assert.equal(preview.plain, expectedDefault.text.trim(), `fallback mismatch for ${def.type} on ${targetId}`);
      }
    }
  }

  // Regression guard against previously drifted hardcoded FALLBACK_SAMPLES strings
  assert.equal(
    renderSegmentPalettePreview("lines_changed", { state: null, profile, now: fixedNow }).plain,
    "+184/-47"
  );
  assert.equal(
    renderSegmentPalettePreview("subagents", { state: null, profile, now: fixedNow }).plain,
    "sub:2"
  );
  assert.equal(
    renderSegmentPalettePreview("tasks_artifacts", { state: null, profile, now: fixedNow }).plain,
    "tasks:4 art:3"
  );
});

test("canonical mock scenario metadata resolves cleanly for every Target, omits subagents_busy, and exposes sandbox & plan_mode", () => {
  const spec = createDefaultSpec();

  for (const target of TARGET_DEFINITIONS) {
    const scenarios = getMockScenariosForTarget(target.id);
    assert.ok(scenarios.length > 0, `no scenarios declared for ${target.id}`);

    const ids = scenarios.map((sc) => sc.id);
    assert.equal(new Set(ids).size, ids.length, `duplicate scenario IDs for ${target.id}`);
    assert.equal(ids.includes("subagents_busy"), false, `nonexistent subagents_busy must not appear for ${target.id}`);

    for (const sc of scenarios) {
      assert.ok(sc.label && sc.label.trim().length > 0, `empty label for ${target.id}:${sc.id}`);
      assert.ok(sc.shortLabel && sc.shortLabel.trim().length > 0, `empty shortLabel for ${target.id}:${sc.id}`);
      assert.ok(sc.description && sc.description.trim().length > 0, `empty description for ${target.id}:${sc.id}`);

      // Every listed scenario must resolve to itself (no silent fallback)
      const resolved = getMockScenarioForTarget(target.id, sc.id);
      assert.equal(resolved.id, sc.id, `${target.id}:${sc.id} fell back to ${resolved.id}`);
      assert.equal(resolved.shortLabel, sc.shortLabel);

      if (target.id === "codex") {
        const state = normalizePayload("codex", getMockPayloadForTarget("codex", sc.id));
        const rows = renderCodexPreview(spec.targets.codex, state, { columns: 120, scenarioId: sc.id });
        assert.equal(rows.length, 1);
        assert.ok(rowPlainText(rows[0]).trim().length > 0, `empty codex render for ${sc.id}`);
      } else if (target.id === "pi") {
        const piCtx = getMockPiContext(sc.id);
        const state = normalizePiState(piCtx.ctx, piCtx.footerData, piCtx.pi);
        const rows = renderStatusBar(spec, state, { target: "pi", columns: 120 });
        assert.ok(rowPlainText(rows[0]).trim().length > 0, `empty pi render for ${sc.id}`);
      } else {
        const payload = getMockPayloadForTarget(target.id, sc.id, { columns: 120 });
        const state = normalizePayload(target.id, payload);
        const rows = renderStatusBar(spec, state, { target: target.id, columns: 120 });
        assert.ok(rowPlainText(rows[0]).trim().length > 0, `empty ${target.id} render for ${sc.id}`);
      }
    }
  }

  // Antigravity scenarios expose real sandbox and plan_mode fixtures
  const agyIds = getMockScenariosForTarget("antigravity").map((sc) => sc.id);
  assert.ok(agyIds.includes("sandbox"), "Antigravity scenarios must expose sandbox");
  assert.ok(agyIds.includes("plan_mode"), "Antigravity scenarios must expose plan_mode");

  const sandboxState = normalizeAntigravityPayload(getMockPayloadForTarget("antigravity", "sandbox"));
  const sandboxSpan = formatSegment(createSegment("sandbox"), sandboxState, createPresetProfile("balanced"));
  assert.equal(sandboxSpan?.text, "sandbox:isolated");

  const planState = normalizeAntigravityPayload(getMockPayloadForTarget("antigravity", "plan_mode"));
  const planSpan = formatSegment(createSegment("cycle_mode"), planState, createPresetProfile("balanced"));
  assert.equal(planSpan?.text, "plan");
});

test("unified Preview projection invariants across all Targets, every scenario, width budgets, and renderer/codex parity", () => {
  const fixedNow = new Date(2026, 11, 13, 14, 30, 0);
  const spec = createDefaultSpec();
  spec.targets.claude.native.padding = 2;
  spec.targets.antigravity.native.padding = 3;
  spec.targets.pi.native.showExtensionStatuses = true;
  spec.targets.codex.useColors = false;

  for (const target of TARGET_DEFINITIONS) {
    const scenarios = getMockScenariosForTarget(target.id);
    const expectedRealTest = getTargetRealTestMeta(target.id);

    for (const sc of scenarios) {
      const projection = buildTargetPreviewProjection(spec, target.id, sc.id, {
        columns: 104,
        now: fixedNow,
      });

      assert.equal(projection.targetId, target.id);
      assert.equal(projection.targetLabel, target.label);
      assert.equal(projection.tier, target.tier);
      assert.equal(
        projection.mode,
        target.tier === 2 ? PREVIEW_MODES.DECLARATIVE_ITEMS : PREVIEW_MODES.ANSI_LINES
      );
      assert.deepEqual(projection.scenarios, scenarios);
      assert.equal(projection.scenario.id, sc.id);
      assert.equal(projection.columns, 104);
      assert.equal(projection.supportsRealTest, target.tier === 1);
      assert.deepEqual(projection.realTest, expectedRealTest);
      assert.equal(Object.prototype.hasOwnProperty.call(projection, "headerCaption"), false);
      const chrome = describePreviewChrome(projection);
      assert.ok(typeof chrome.headerCaption === "string" && chrome.headerCaption.includes(target.id));
      assert.ok(typeof chrome.liveHeaderCaption === "string" && chrome.liveHeaderCaption.length > 0);
      assert.ok(typeof chrome.emptyMessage === "string" && chrome.emptyMessage.length > 0);
      assert.equal(projection.hasContent, projection.rows.some((r) => r.length > 0));
      assert.equal(projection.hasContent, true, `expected non-empty preview for ${target.id}:${sc.id}`);

      const expectedState = getMockNormalizedStateForTarget(target.id, sc.id, { columns: 104 });
      assert.deepEqual(projection.state, expectedState);

      if (target.tier === 2) {
        assert.equal(projection.effectiveProfile, null);
        assert.equal(projection.padding, 0);
        assert.equal(projection.budget, 104);
        assert.equal(projection.useColors, false);
        assert.deepEqual(projection.items, spec.targets.codex.items);
        assert.equal(projection.itemCount, spec.targets.codex.items.length);
        assert.equal(chrome.liveHeaderCaption, chrome.headerCaption);
        assert.ok(chrome.headerCaption.includes("mono"));
        assert.ok(chrome.headerCaption.includes(`${spec.targets.codex.items.length} items`));
        assert.equal(projection.realTest.buttonLabel, null);
        assert.ok(projection.realTest.unsupportedReason && en(projection.realTest.unsupportedReason).length > 0);

        const expectedRows = renderCodexPreview(spec.targets.codex, expectedState, {
          columns: 104,
          scenarioId: sc.id,
        });
        assert.deepEqual(projection.rows, expectedRows);
      } else {
        const expectedPadding = Number(spec.targets[target.id]?.native?.padding || 0);
        const expectedBudget = computeRowBudget(104, { target: target.id, padding: expectedPadding });
        assert.equal(projection.padding, expectedPadding);
        assert.equal(projection.budget, expectedBudget);
        assert.ok(projection.effectiveProfile && Array.isArray(projection.effectiveProfile.rows));
        assert.equal(projection.items, null);
        assert.ok(projection.itemCount > 0);
        assert.ok(chrome.liveHeaderCaption.includes("live stdout"));
        assert.ok(projection.realTest.buttonLabel && projection.realTest.tooltip);
        assert.equal(projection.realTest.unsupportedReason, null);

        const expectedRows = renderStatusBar(spec, expectedState, {
          target: target.id,
          columns: 104,
          padding: expectedPadding,
          showExtensionStatuses: true,
          now: fixedNow,
        });
        assert.deepEqual(projection.rows, expectedRows);
      }
    }

    // Invalid width / unknown scenario / empty spec fall back cleanly for every Target
    const emptySpec = createDefaultSpec();
    emptySpec.shared.rows = [{ id: "r1", left: [], right: [] }];
    emptySpec.targets.pi.native.showExtensionStatuses = false;
    emptySpec.targets.codex.items = [];
    const fallbackProj = buildTargetPreviewProjection(emptySpec, target.id, "nonexistent_scenario", {
      columns: -5,
    });
    assert.equal(fallbackProj.columns, 120);
    assert.equal(fallbackProj.scenario.id, DEFAULT_MOCK_SCENARIO_ID);
    assert.equal(fallbackProj.hasContent, false);
    assert.equal(fallbackProj.itemCount, 0);
    assert.ok(describePreviewChrome(fallbackProj).emptyMessage.length > 0);
  }
});

test("consolidated Real Test harness invariants: uniform envelopes, live-vs-projection parity, deterministic timing, ANSI parsing, error normalization, and cleanup", async (t) => {
  const ports = await createTempHostPorts(t);
  const spec = createDefaultSpec();
  const runtimeDir = resolveRuntimeTestPaths(ports).runtimeDir;

  // 1. Every Target in TARGET_DEFINITIONS returns a uniform envelope and leaves zero ephemeral .test-* files
  for (const target of TARGET_DEFINITIONS) {
    const res = await runRealTestForTarget({
      ports,
      spec,
      targetId: target.id,
      previewScenarioId: DEFAULT_MOCK_SCENARIO_ID,
      previewColumns: 100,
    });

    assert.equal(res.running, false);
    assert.equal(res.capturedColumns, 100);
    assert.equal(typeof res.ok, "boolean");
    assert.equal(typeof res.latencyMs, "number");
    assert.ok(res.latencyMs >= 0);
    assert.equal(typeof res.stdout, "string");
    assert.equal(typeof res.stderr, "string");
    assert.ok(Array.isArray(res.spans));

    const meta = getTargetRealTestMeta(target.id);
    if (!meta.supported) {
      assert.equal(res.ok, false);
      assert.equal(res.exitCode, null);
      assert.equal(res.latencyMs, 0);
      assert.deepEqual(res.spans, []);
      assert.equal(res.error, meta.unsupportedReason);
    } else {
      assert.equal(res.ok, true, `${target.id} failed: ${res.error || res.stderr}`);
      assert.equal(res.exitCode, 0);
      assert.equal(res.error, null);
      assert.ok(res.runtimeName === "node" || res.runtimeName === "bun");
      assert.ok(res.runtimePath && res.runtimePath.length > 0);
      assert.ok(res.spans.length > 0, `expected parsed ANSI spans for ${target.id}`);

      const projection = buildTargetPreviewProjection(spec, target.id, DEFAULT_MOCK_SCENARIO_ID, {
        columns: 100,
      });
      const simLines = projection.rows.map((r) => rowPlainText(r).trimEnd());
      const liveLines = res.spans.map((r) => rowPlainText(r).trimEnd());
      assert.deepEqual(liveLines, simLines, `${target.id} live runner output must match unified Preview projection`);
    }

    const leftover = await fs.readdir(runtimeDir).catch(() => []);
    assert.deepEqual(
      leftover.filter((f) => f.startsWith(".test-")),
      [],
      `${target.id} must clean up all .test-* temp files`
    );
  }

  // 2. Direct envelope builder checks: ANSI parsing, CRLF trimming, non-zero exit fallback, error normalization
  const ansiOk = buildRealTestResultEnvelope({
    execResult: { code: 0, stdout: "\x1b[1;34mOpus 4.6\x1b[0m\r\n", stderr: "  " },
    latencyMs: 37,
    capturedColumns: 88,
    runtime: { runtimeName: "node", runtimePath: "/usr/bin/node" },
    failureLabel: "Managed Runner",
  });
  assert.equal(ansiOk.ok, true);
  assert.equal(ansiOk.exitCode, 0);
  assert.equal(ansiOk.latencyMs, 37);
  assert.equal(ansiOk.error, null);
  assert.equal(ansiOk.spans.length, 1);
  assert.equal(rowPlainText(ansiOk.spans[0]), "Opus 4.6");
  assert.equal(ansiOk.spans[0][0].bold, true);
  assert.equal(ansiOk.spans[0][0].fg, "ansi4");

  const nonZeroEmptyStderr = buildRealTestResultEnvelope({
    execResult: { code: 2, stdout: "", stderr: "" },
    latencyMs: -12,
    capturedColumns: 88,
    runtime: { runtimeName: "node", runtimePath: "/usr/bin/node" },
    failureLabel: "Pi extension test",
  });
  assert.equal(nonZeroEmptyStderr.ok, false);
  assert.equal(nonZeroEmptyStderr.exitCode, 2);
  assert.equal(nonZeroEmptyStderr.latencyMs, 0);
  assert.equal(en(nonZeroEmptyStderr.error), "Pi extension test exited with code 2");

  const nonZeroWithStderr = buildRealTestResultEnvelope({
    execResult: { code: 1, stdout: "", stderr: "  syntax boom  \n" },
    latencyMs: 5,
    capturedColumns: 88,
    runtime: { runtimeName: "bun", runtimePath: "/usr/bin/bun" },
    failureLabel: "Managed Runner",
  });
  assert.equal(nonZeroWithStderr.error, "syntax boom");

  const normalizedErr = buildRealTestErrorEnvelope({
    capturedColumns: 92,
    error: new Error("boom"),
  });
  assert.deepEqual(normalizedErr, {
    running: false,
    ok: false,
    exitCode: null,
    latencyMs: 0,
    stdout: "",
    stderr: "",
    spans: [],
    capturedColumns: 92,
    error: "boom",
  });

  // 3. runTimedRealTest deterministic timing + guaranteed cleanup on both exec throw and mid-staging failure
  const ticks = [1000, 1042];
  let tickIdx = 0;
  const unlinked = [];
  const written = [];
  const fakePorts = {
    now: () => ticks[Math.min(tickIdx++, ticks.length - 1)],
    mkdir: async () => {},
    readTextFile: async () => null,
    writeTextFile: async (p, text) => {
      written.push({ p, text });
    },
    unlink: async (p) => {
      unlinked.push(p);
      if (p.endsWith("a.tmp")) throw new Error("transient unlink error");
    },
    exec: async () => ({ code: 0, stdout: "\x1b[32mok\x1b[0m\n", stderr: "" }),
  };

  const timedRes = await runTimedRealTest(
    "claude",
    {
      ports: fakePorts,
      runtime: { runtimeName: "node", runtimePath: "/usr/bin/node" },
      paths: { runtimeDir: "/tmp/rt" },
      capturedColumns: 80,
      execTimeout: 5000,
    },
    async ({ stageFile }) => {
      await stageFile("/tmp/rt/a.tmp", "A");
      await stageFile("/tmp/rt/b.tmp", "B");
      return { command: "/usr/bin/node", args: ["/tmp/rt/b.tmp"], failureLabel: "Managed Runner" };
    }
  );
  assert.equal(timedRes.ok, true);
  assert.equal(timedRes.latencyMs, 42);
  assert.equal(rowPlainText(timedRes.spans[0]), "ok");
  assert.deepEqual(unlinked, ["/tmp/rt/a.tmp", "/tmp/rt/b.tmp"], "cleanup must continue even if an earlier unlink throws");

  // Mid-staging write failure still cleans up already-staged temp files and returns normalized error envelope
  const stageCleanup = [];
  let writeCount = 0;
  const failStagePorts = {
    mkdir: async () => {},
    readTextFile: async () => null,
    writeTextFile: async () => {
      writeCount += 1;
      if (writeCount === 2) throw new Error("disk full on second temp file");
    },
    unlink: async (p) => {
      stageCleanup.push(p);
    },
    exec: async () => {
      throw new Error("exec must not run when staging fails");
    },
  };
  const stageFailRes = await runTimedRealTest(
    "pi",
    {
      ports: failStagePorts,
      runtime: { runtimeName: "node", runtimePath: "/usr/bin/node" },
      paths: { runtimeDir: "/tmp/rt" },
      capturedColumns: 76,
      execTimeout: 5000,
    },
    async ({ stageFile }) => {
      await stageFile("/tmp/rt/.test-spec.json", "{}");
      await stageFile("/tmp/rt/.test-pi-ext.mjs", "export default () => {};");
      return { command: "/usr/bin/node", args: [], failureLabel: "Pi extension test" };
    }
  );
  assert.equal(stageFailRes.ok, false);
  assert.equal(stageFailRes.exitCode, null);
  assert.equal(stageFailRes.capturedColumns, 76);
  assert.equal(stageFailRes.error, "disk full on second temp file");
  assert.deepEqual(stageCleanup, ["/tmp/rt/.test-spec.json", "/tmp/rt/.test-pi-ext.mjs"]);
});
