// GPUI-free mock telemetry scenarios, canonical scenario metadata, unified Target Preview
// projection, and Segment Palette preview helper.

import { getSegmentDefinition, getTargetDefinition } from "./capabilities.js";
import { createDefaultSpec, createSegment, resolveEffectiveProfile } from "./schema.js";
import {
  computeRowBudget,
  formatSegment,
  normalizePayload,
  normalizePiState,
  renderStatusBar,
} from "./renderer.js";
import { renderCodexPreview } from "./codex-items.js";
import { msg } from "./i18n.js";

export const DEFAULT_MOCK_SCENARIO_ID = "working";

export const PREVIEW_MODES = Object.freeze({
  ANSI_LINES: "ansi-lines",
  DECLARATIVE_ITEMS: "declarative-items",
});

const TIER_REAL_TEST_META = Object.freeze({
  1: Object.freeze({
    supported: true,
    buttonLabel: msg("preview.realTest.button"),
    tooltip: msg("preview.realTest.tooltip"),
    unsupportedReason: null,
  }),
  2: Object.freeze({
    supported: false,
    buttonLabel: null,
    tooltip: null,
    unsupportedReason: msg("preview.realTest.unsupportedCodex"),
  }),
});

const DEFAULT_PALETTE_PROFILE = Object.freeze({
  separator: "pipe",
  barStyle: "blocks",
  colorMode: "ansi",
});

const SCENARIO_DATA = Object.freeze([
  Object.freeze({
    id: "idle",
    label: "Idle",
    shortLabel: "Idle",
    description: "Fresh session with low context usage and clean branch.",
    payload: {
      hook_event_name: "Status",
      session_id: "sess-idle-01",
      cwd: "/Users/dev/my-app",
      model: { id: "claude-sonnet-4-6", display_name: "Sonnet 4.6" },
      workspace: { current_dir: "/Users/dev/my-app", project_dir: "/Users/dev/my-app" },
      version: "2.1.330",
      effort: { level: "medium" },
      fast_mode: false,
      prompt_cache: { warm: true, hit_ratio: 0.33 },
      cost: {
        total_cost_usd: 0.04,
        total_duration_ms: 42000,
        total_api_duration_ms: 9200,
        total_lines_added: 12,
        total_lines_removed: 3,
      },
      context_window: {
        total_input_tokens: 14200,
        total_output_tokens: 2800,
        context_window_size: 200000,
        used_percentage: 8.5,
        remaining_percentage: 91.5,
        current_usage: {
          input_tokens: 11000,
          output_tokens: 2200,
          cache_creation_input_tokens: 1200,
          cache_read_input_tokens: 6000,
        },
      },
      rate_limits: {
        five_hour: { used_percentage: 12, resets_at: "2026-12-11T16:00:00Z" },
        seven_day: { used_percentage: 8, resets_at: "2026-12-16T00:00:00Z" },
      },
      git: { branch: "main", dirty: false },
    },
  }),
  Object.freeze({
    id: "working",
    label: "Working",
    shortLabel: "Working",
    description: "Active coding session with dirty branch, moderate context, and cache hits.",
    payload: {
      hook_event_name: "Status",
      session_id: "sess-work-02",
      session_name: "Implement status bar renderer",
      cwd: "/Users/dev/my-app/packages/cli",
      model: { id: "claude-opus-4-6", display_name: "Opus 4.6" },
      workspace: { current_dir: "/Users/dev/my-app/packages/cli", project_dir: "/Users/dev/my-app" },
      version: "2.1.330",
      effort: { level: "high" },
      fast_mode: true,
      prompt_cache: { warm: true, hit_ratio: 0.84 },
      vim: { mode: "INSERT" },
      cost: {
        total_cost_usd: 0.42,
        total_duration_ms: 318000,
        total_api_duration_ms: 84000,
        total_lines_added: 184,
        total_lines_removed: 47,
      },
      context_window: {
        total_input_tokens: 68400,
        total_output_tokens: 16200,
        context_window_size: 200000,
        used_percentage: 42.3,
        remaining_percentage: 57.7,
        current_usage: {
          input_tokens: 24000,
          output_tokens: 6000,
          cache_creation_input_tokens: 8000,
          cache_read_input_tokens: 52000,
        },
      },
      rate_limits: {
        five_hour: { used_percentage: 38, resets_at: "2026-12-11T15:30:00Z" },
        seven_day: { used_percentage: 21, resets_at: "2026-12-16T00:00:00Z" },
      },
      git: { branch: "feat/status-bar", dirty: true },
    },
  }),
  Object.freeze({
    id: "context_critical",
    label: "Context Critical 92%",
    shortLabel: "Critical 92%",
    description: "Near-full context window triggering critical threshold styling.",
    payload: {
      hook_event_name: "Status",
      session_id: "sess-crit-03",
      session_name: "Debug production memory leak",
      cwd: "/Users/dev/my-app/services/worker",
      model: { id: "claude-opus-4-6", display_name: "Opus 4.6" },
      workspace: { current_dir: "/Users/dev/my-app/services/worker", project_dir: "/Users/dev/my-app" },
      version: "2.1.330",
      effort: { level: "high" },
      fast_mode: false,
      prompt_cache: { warm: true, hit_ratio: 0.75 },
      vim: { mode: "NORMAL" },
      cost: {
        total_cost_usd: 2.18,
        total_duration_ms: 1940000,
        total_api_duration_ms: 412000,
        total_lines_added: 428,
        total_lines_removed: 195,
      },
      context_window: {
        total_input_tokens: 158000,
        total_output_tokens: 26000,
        context_window_size: 200000,
        used_percentage: 92,
        remaining_percentage: 8,
        current_usage: {
          input_tokens: 34000,
          output_tokens: 8000,
          cache_creation_input_tokens: 12000,
          cache_read_input_tokens: 138000,
        },
      },
      exceeds_200k_tokens: false,
      rate_limits: {
        five_hour: { used_percentage: 78, resets_at: "2026-12-11T14:15:00Z" },
        seven_day: { used_percentage: 44, resets_at: "2026-12-15T12:00:00Z" },
      },
      git: { branch: "fix/heap-leak", dirty: true },
    },
  }),
  Object.freeze({
    id: "rate_limit",
    label: "Rate Limit Pressure",
    shortLabel: "Rate Limit",
    description: "High 5h and 7d quota utilization with warning/critical thresholds.",
    payload: {
      hook_event_name: "Status",
      session_id: "sess-limit-04",
      session_name: "Batch migration suite",
      cwd: "/Users/dev/my-app/db",
      model: { id: "claude-opus-4-6", display_name: "Opus 4.6" },
      workspace: { current_dir: "/Users/dev/my-app/db", project_dir: "/Users/dev/my-app" },
      version: "2.1.330",
      effort: { level: "max" },
      fast_mode: true,
      prompt_cache: { warm: true, hit_ratio: 0.79 },
      cost: {
        total_cost_usd: 3.75,
        total_duration_ms: 2760000,
        total_api_duration_ms: 690000,
        total_lines_added: 612,
        total_lines_removed: 280,
      },
      context_window: {
        total_input_tokens: 128000,
        total_output_tokens: 24000,
        context_window_size: 200000,
        used_percentage: 76,
        remaining_percentage: 24,
        current_usage: {
          input_tokens: 22000,
          output_tokens: 5400,
          cache_creation_input_tokens: 10000,
          cache_read_input_tokens: 118000,
        },
      },
      rate_limits: {
        five_hour: { used_percentage: 94, resets_at: "2026-12-11T13:10:00Z" },
        seven_day: { used_percentage: 82, resets_at: "2026-12-14T00:00:00Z" },
      },
      git: { branch: "chore/schema-v4", dirty: false },
    },
  }),
  Object.freeze({
    id: "worktree_pr",
    label: "Worktree / PR",
    shortLabel: "Worktree/PR",
    description: "Linked Git worktree with active pull request hyperlink and Vim mode.",
    payload: {
      hook_event_name: "Status",
      session_id: "sess-wt-05",
      session_name: "PR 180 tracer bullet review",
      cwd: "/Users/dev/my-app-wt-180",
      model: { id: "claude-opus-4-6", display_name: "Opus 4.6" },
      workspace: {
        current_dir: "/Users/dev/my-app-wt-180",
        project_dir: "/Users/dev/my-app",
        git_worktree: "/Users/dev/my-app-wt-180",
      },
      version: "2.1.330",
      effort: { level: "high" },
      fast_mode: false,
      prompt_cache: { warm: true, hit_ratio: 0.77 },
      vim: { mode: "NORMAL" },
      worktree: {
        name: "wt-180",
        path: "/Users/dev/my-app-wt-180",
        branch: "feat/180-tracer-bullet",
        original_cwd: "/Users/dev/my-app",
      },
      pr: {
        number: 180,
        kind: "pr",
        review_state: "approved",
        url: "https://github.com/example/my-app/pull/180",
        title: "Tracer bullet workbench",
      },
      cost: {
        total_cost_usd: 0.89,
        total_duration_ms: 825000,
        total_api_duration_ms: 194000,
        total_lines_added: 310,
        total_lines_removed: 24,
      },
      context_window: {
        total_input_tokens: 92000,
        total_output_tokens: 18000,
        context_window_size: 200000,
        used_percentage: 55,
        remaining_percentage: 45,
        current_usage: {
          input_tokens: 19000,
          output_tokens: 4500,
          cache_creation_input_tokens: 6000,
          cache_read_input_tokens: 84000,
        },
      },
      rate_limits: {
        five_hour: { used_percentage: 47, resets_at: "2026-12-11T15:00:00Z" },
        seven_day: { used_percentage: 29, resets_at: "2026-12-16T00:00:00Z" },
      },
      git: { branch: "feat/180-tracer-bullet", dirty: true },
    },
  }),
]);

const MOCK_SCENARIOS = Object.freeze(
  SCENARIO_DATA.map(({ id, label, shortLabel, description }) =>
    Object.freeze({ id, label, shortLabel, description })
  )
);

const SCENARIO_MAP = new Map(SCENARIO_DATA.map((item) => [item.id, item]));

function getMockScenario(id) {
  return SCENARIO_MAP.get(id) ?? SCENARIO_DATA[1];
}

function getMockClaudePayload(id) {
  const scenario = getMockScenario(id);
  return JSON.parse(JSON.stringify(scenario.payload));
}

const ANTIGRAVITY_SCENARIO_DATA = Object.freeze([
  Object.freeze({
    id: "idle",
    label: "Idle",
    shortLabel: "Idle",
    description: "Fresh Antigravity session waiting for prompt with low context and quota.",
    payload: {
      cwd: "/Users/dev/my-app",
      session_id: "agy-sess-idle-01",
      conversation_id: "agy-conv-idle-01",
      conversation_title: "Workspace readiness check",
      model: { id: "gemini-4-neon-medium", display_name: "Gemini 4 Neon (Medium)", effort: "medium" },
      workspace: { current_dir: "/Users/dev/my-app", project_dir: "/Users/dev/my-app" },
      version: "1.5.28",
      context_window: {
        total_input_tokens: 9400,
        total_output_tokens: 1800,
        context_window_size: 200000,
        used_percentage: 6,
        remaining_percentage: 94,
        current_usage: {
          input_tokens: 7200,
          output_tokens: 1200,
          cache_creation_input_tokens: 800,
          cache_read_input_tokens: 4000,
        },
      },
      exceeds_200k_tokens: false,
      agent: { name: "antigravity" },
      quota: {
        "gemini-5h": { remaining_fraction: 0.86, reset_time: "2026-12-11T15:00:00Z", reset_in_seconds: 10800, disabled: false },
        "gemini-weekly": { remaining_fraction: 0.92, reset_time: "2026-12-16T00:00:00Z", reset_in_seconds: 432000, disabled: false },
        "3p-5h": { remaining_fraction: 0.95, reset_time: "2026-12-11T15:00:00Z", reset_in_seconds: 10800, disabled: false },
        "3p-weekly": { remaining_fraction: 0.97, reset_time: "2026-12-16T00:00:00Z", reset_in_seconds: 432000, disabled: false },
      },
      agent_state: "idle",
      vcs: { type: "git", branch: "main", dirty: false },
      cycle_mode: "accept-edits",
      sandbox: { enabled: false, allow_network: true },
      subagents: [],
      artifact_count: 0,
      plan_tier: "pro",
      pending_input_count: 0,
      tool_confirmation_pending: false,
      task_count: 0,
      terminal_width: 120,
      vim: null,
      cost: { total_usd: 0.03, subagent_usd: 0, estimated: true },
    },
  }),
  Object.freeze({
    id: "working",
    label: "Working",
    shortLabel: "Working",
    description: "Active Antigravity run with subagents, tasks, artifacts, and dirty branch.",
    payload: {
      cwd: "/Users/dev/my-app/packages/cli",
      session_id: "agy-sess-work-02",
      conversation_id: "agy-conv-work-02",
      conversation_title: "Implement Antigravity status bar",
      model: { id: "gemini-4-neon-high", display_name: "Gemini 4 Neon (High)", effort: "high" },
      workspace: { current_dir: "/Users/dev/my-app/packages/cli", project_dir: "/Users/dev/my-app" },
      version: "1.5.28",
      context_window: {
        total_input_tokens: 58200,
        total_output_tokens: 14600,
        context_window_size: 200000,
        used_percentage: 38,
        remaining_percentage: 62,
        current_usage: {
          input_tokens: 18000,
          output_tokens: 6400,
          cache_creation_input_tokens: 6000,
          cache_read_input_tokens: 46000,
        },
      },
      exceeds_200k_tokens: false,
      agent: { name: "antigravity" },
      quota: {
        "gemini-5h": { remaining_fraction: 0.59, reset_time: "2026-12-11T14:15:00Z", reset_in_seconds: 8100, disabled: false },
        "gemini-weekly": { remaining_fraction: 0.78, reset_time: "2026-12-15T18:00:00Z", reset_in_seconds: 388800, disabled: false },
        "3p-5h": { remaining_fraction: 0.85, reset_time: "2026-12-11T14:15:00Z", reset_in_seconds: 8100, disabled: false },
        "3p-weekly": { remaining_fraction: 0.91, reset_time: "2026-12-15T18:00:00Z", reset_in_seconds: 388800, disabled: false },
      },
      agent_state: "working",
      vcs: { type: "git", branch: "feat/181-antigravity", dirty: true },
      cycle_mode: "accept-edits",
      sandbox: { enabled: false, allow_network: true },
      subagents: [
        { name: "verifier", role: "verify", model: "gemini-4-neon-medium", status: "running" },
        { name: "researcher", role: "research", model: "gemini-4-neon-medium", status: "running" },
      ],
      artifact_count: 3,
      plan_tier: "pro",
      pending_input_count: 0,
      tool_confirmation_pending: false,
      task_count: 4,
      terminal_width: 120,
      vim: { mode: "INSERT" },
      cost: { total_usd: 0.48, subagent_usd: 0.14, estimated: true },
    },
  }),
  Object.freeze({
    id: "quota_warning",
    label: "Quota Warning",
    shortLabel: "Quota Warn",
    description: "High Antigravity model quota utilization with tool confirmation pending.",
    payload: {
      cwd: "/Users/dev/my-app/services/worker",
      session_id: "agy-sess-quota-03",
      conversation_id: "agy-conv-quota-03",
      conversation_title: "Batch migration verification",
      model: { id: "gemini-4-neon-high", display_name: "Gemini 4 Neon (High)", effort: "high" },
      workspace: { current_dir: "/Users/dev/my-app/services/worker", project_dir: "/Users/dev/my-app" },
      version: "1.5.28",
      context_window: {
        total_input_tokens: 132000,
        total_output_tokens: 24000,
        context_window_size: 200000,
        used_percentage: 78,
        remaining_percentage: 22,
        current_usage: {
          input_tokens: 24000,
          output_tokens: 9200,
          cache_creation_input_tokens: 10000,
          cache_read_input_tokens: 102000,
        },
      },
      exceeds_200k_tokens: false,
      agent: { name: "antigravity" },
      quota: {
        "gemini-5h": { remaining_fraction: 0.14, reset_time: "2026-12-11T12:42:00Z", reset_in_seconds: 2520, disabled: false },
        "gemini-weekly": { remaining_fraction: 0.32, reset_time: "2026-12-14T12:00:00Z", reset_in_seconds: 259200, disabled: false },
        "3p-5h": { remaining_fraction: 0.68, reset_time: "2026-12-11T12:42:00Z", reset_in_seconds: 2520, disabled: false },
        "3p-weekly": { remaining_fraction: 0.80, reset_time: "2026-12-14T12:00:00Z", reset_in_seconds: 259200, disabled: false },
      },
      agent_state: "working",
      vcs: { type: "git", branch: "fix/worker-pool", dirty: true },
      cycle_mode: "accept-edits",
      sandbox: { enabled: false, allow_network: true },
      subagents: [{ name: "runner", role: "test", model: "gemini-4-neon-medium", status: "running" }],
      artifact_count: 1,
      plan_tier: "pro",
      pending_input_count: 0,
      tool_confirmation_pending: true,
      task_count: 2,
      terminal_width: 120,
      vim: null,
      cost: { total_usd: 1.62, subagent_usd: 0.31, estimated: true },
    },
  }),
  Object.freeze({
    id: "sandbox",
    label: "Sandbox",
    shortLabel: "Sandbox",
    description: "Sandboxed execution without network access, Vim NORMAL mode, and active subagent.",
    payload: {
      cwd: "/Users/dev/my-app/sandbox-demo",
      session_id: "agy-sess-sbx-04",
      conversation_id: "agy-conv-sbx-04",
      conversation_title: "Audit untrusted dependency",
      model: { id: "gemini-4-neon-medium", display_name: "Gemini 4 Neon (Medium)", effort: "medium" },
      workspace: { current_dir: "/Users/dev/my-app/sandbox-demo", project_dir: "/Users/dev/my-app" },
      version: "1.5.28",
      context_window: {
        total_input_tokens: 41000,
        total_output_tokens: 8200,
        context_window_size: 200000,
        used_percentage: 24,
        remaining_percentage: 76,
        current_usage: {
          input_tokens: 14000,
          output_tokens: 4100,
          cache_creation_input_tokens: 4000,
          cache_read_input_tokens: 24000,
        },
      },
      exceeds_200k_tokens: false,
      agent: { name: "antigravity" },
      quota: {
        "gemini-5h": { remaining_fraction: 0.72, reset_time: "2026-12-11T14:40:00Z", reset_in_seconds: 9600, disabled: false },
        "gemini-weekly": { remaining_fraction: 0.84, reset_time: "2026-12-15T12:00:00Z", reset_in_seconds: 345600, disabled: false },
        "3p-5h": { remaining_fraction: 0.90, reset_time: "2026-12-11T14:40:00Z", reset_in_seconds: 9600, disabled: false },
        "3p-weekly": { remaining_fraction: 0.95, reset_time: "2026-12-15T12:00:00Z", reset_in_seconds: 345600, disabled: false },
      },
      agent_state: "working",
      vcs: { type: "git", branch: "sec/audit", dirty: false },
      cycle_mode: "auto",
      sandbox: { enabled: true, allow_network: false },
      subagents: [{ name: "scanner", role: "security", model: "gemini-4-neon-medium", status: "running" }],
      artifact_count: 1,
      plan_tier: "enterprise",
      pending_input_count: 0,
      tool_confirmation_pending: false,
      task_count: 2,
      terminal_width: 120,
      vim: { mode: "NORMAL" },
      cost: { total_usd: 0.27, subagent_usd: 0.05, estimated: true },
    },
  }),
  Object.freeze({
    id: "plan_mode",
    label: "Plan Mode",
    shortLabel: "Plan Mode",
    description: "Planning cycle mode with queued input, tasks, and artifacts.",
    payload: {
      cwd: "/Users/dev/my-app/docs",
      session_id: "agy-sess-plan-05",
      conversation_id: "agy-conv-plan-05",
      conversation_title: "Architecture RFC for v2",
      model: { id: "gemini-4-neon-high", display_name: "Gemini 4 Neon (High)", effort: "high" },
      workspace: { current_dir: "/Users/dev/my-app/docs", project_dir: "/Users/dev/my-app" },
      version: "1.5.28",
      context_window: {
        total_input_tokens: 164000,
        total_output_tokens: 42000,
        context_window_size: 200000,
        used_percentage: 91,
        remaining_percentage: 9,
        current_usage: {
          input_tokens: 32000,
          output_tokens: 11000,
          cache_creation_input_tokens: 12000,
          cache_read_input_tokens: 126000,
        },
      },
      exceeds_200k_tokens: true,
      agent: { name: "antigravity" },
      quota: {
        "gemini-5h": { remaining_fraction: 0.37, reset_time: "2026-12-11T13:20:00Z", reset_in_seconds: 4800, disabled: false },
        "gemini-weekly": { remaining_fraction: 0.55, reset_time: "2026-12-14T00:00:00Z", reset_in_seconds: 216000, disabled: false },
        "3p-5h": { remaining_fraction: 0.75, reset_time: "2026-12-11T13:20:00Z", reset_in_seconds: 4800, disabled: false },
        "3p-weekly": { remaining_fraction: 0.88, reset_time: "2026-12-14T00:00:00Z", reset_in_seconds: 216000, disabled: false },
      },
      agent_state: "tool_use",
      vcs: { type: "git", branch: "rfc/v2-plan", dirty: true },
      cycle_mode: "plan",
      sandbox: { enabled: false, allow_network: true },
      subagents: [],
      artifact_count: 2,
      plan_tier: "pro",
      pending_input_count: 1,
      tool_confirmation_pending: false,
      task_count: 5,
      terminal_width: 120,
      vim: null,
      cost: { total_usd: 1.15, subagent_usd: 0, estimated: true },
    },
  }),
]);

const ANTIGRAVITY_MOCK_SCENARIOS = Object.freeze(
  ANTIGRAVITY_SCENARIO_DATA.map(({ id, label, shortLabel, description }) =>
    Object.freeze({ id, label, shortLabel, description })
  )
);

const ANTIGRAVITY_SCENARIO_MAP = new Map(ANTIGRAVITY_SCENARIO_DATA.map((item) => [item.id, item]));

function getMockAntigravityScenario(id) {
  return ANTIGRAVITY_SCENARIO_MAP.get(id) ?? ANTIGRAVITY_SCENARIO_DATA[1];
}

function getMockAntigravityPayload(id, { columns } = {}) {
  const scenario = getMockAntigravityScenario(id);
  const copy = JSON.parse(JSON.stringify(scenario.payload));
  if (Number.isFinite(Number(columns)) && Number(columns) > 0) {
    copy.terminal_width = Math.floor(Number(columns));
  }
  return copy;
}

export function getMockScenariosForTarget(targetId) {
  if (targetId === "antigravity") return ANTIGRAVITY_MOCK_SCENARIOS;
  return MOCK_SCENARIOS;
}

export function getMockScenarioForTarget(targetId, id) {
  if (targetId === "antigravity") return getMockAntigravityScenario(id);
  return getMockScenario(id);
}

export function getMockPayloadForTarget(targetId, id, options = {}) {
  if (targetId === "antigravity") return getMockAntigravityPayload(id, options);
  return getMockClaudePayload(id);
}

const PI_EXTENSION_STATUSES = Object.freeze({
  idle: [],
  working: [
    ["lsp", "lsp: ts-ls ready"],
    ["tests", "tests: 18/18 pass"],
  ],
  context_critical: [
    ["profiler", "heap: 1.8 GB"],
    ["watcher", "watch: paused"],
  ],
  rate_limit: [
    ["queue", "bg-jobs: 3 queued"],
  ],
  worktree_pr: [
    ["pr-sync", "PR 180 checks ok"],
  ],
});

const PI_RUNTIME_FLAGS = Object.freeze({
  idle: { isIdle: true, hasPendingMessages: false },
  working: { isIdle: false, hasPendingMessages: false },
  context_critical: { isIdle: false, hasPendingMessages: true },
  rate_limit: { isIdle: true, hasPendingMessages: true },
  worktree_pr: { isIdle: false, hasPendingMessages: false },
});

export function getMockPiContext(id) {
  const scenario = getMockScenario(id);
  const p = scenario.payload;
  const cw = p.context_window || {};
  const cur = cw.current_usage || {};
  const extEntries = PI_EXTENSION_STATUSES[scenario.id] || [];
  const extMap = new Map(extEntries);
  const gitBranch = p.git?.branch || null;
  const effortLevel = typeof p.effort === "object" && p.effort !== null
    ? (p.effort.level || "off")
    : (p.effort || "off");
  const flags = PI_RUNTIME_FLAGS[scenario.id] || PI_RUNTIME_FLAGS.working;

  const totalInput = cw.total_input_tokens ?? cur.input_tokens ?? 0;
  const totalOutput = cw.total_output_tokens ?? cur.output_tokens ?? 0;
  const totalCost = p.cost?.total_cost_usd ?? 0;
  const toolInput = Math.round(totalInput * 0.15);
  const toolOutput = Math.round(totalOutput * 0.1);
  const toolCost = Math.round(totalCost * 0.1 * 1000) / 1000;

  const entries = [
    {
      type: "message",
      message: {
        role: "assistant",
        usage: {
          input: Math.max(0, totalInput - toolInput),
          output: Math.max(0, totalOutput - toolOutput),
          cacheRead: cur.cache_read_input_tokens ?? 0,
          cacheWrite: cur.cache_creation_input_tokens ?? 0,
          cost: { total: Math.max(0, Math.round((totalCost - toolCost) * 1000) / 1000) },
        },
      },
    },
    {
      type: "message",
      message: {
        role: "toolResult",
        usage: {
          input: toolInput,
          output: toolOutput,
          cacheRead: 0,
          cacheWrite: 0,
          cost: { total: toolCost },
        },
      },
    },
  ];

  return {
    pi: {
      getThinkingLevel: () => effortLevel,
    },
    ctx: {
      hasUI: true,
      mode: "tui",
      isIdle: () => flags.isIdle,
      hasPendingMessages: () => flags.hasPendingMessages,
      cwd: p.workspace?.current_dir || p.cwd || "",
      model: {
        id: p.model?.id || "",
        name: p.model?.display_name || p.model?.id || "",
        provider: "anthropic",
        reasoning: true,
        contextWindow: cw.context_window_size || 200000,
      },
      getContextUsage: () => ({
        tokens: Math.round(((cw.used_percentage ?? 0) / 100) * (cw.context_window_size || 200000)),
        contextWindow: cw.context_window_size || 200000,
        percent: cw.used_percentage ?? 0,
      }),
      sessionManager: {
        getEntries: () => entries,
        getSessionName: () => p.session_name || "",
      },
    },
    footerData: {
      getGitBranch: () => gitBranch,
      getExtensionStatuses: () => extMap,
      onBranchChange: () => () => {},
    },
  };
}

export function getTargetRealTestMeta(targetId) {
  const targetDef = getTargetDefinition(targetId) || getTargetDefinition("claude");
  const tier = targetDef?.tier === 2 ? 2 : 1;
  return TIER_REAL_TEST_META[tier];
}

export function getMockNormalizedStateForTarget(
  targetId,
  scenarioId = DEFAULT_MOCK_SCENARIO_ID,
  options = {}
) {
  const targetDef = getTargetDefinition(targetId) || getTargetDefinition("claude");
  const resolvedTargetId = targetDef.id;
  const scenario = getMockScenarioForTarget(resolvedTargetId, scenarioId);

  if (resolvedTargetId === "pi") {
    const mockPi = getMockPiContext(scenario.id);
    return normalizePiState(mockPi.ctx, mockPi.footerData, mockPi.pi);
  }

  const payload = getMockPayloadForTarget(resolvedTargetId, scenario.id, options);
  return normalizePayload(resolvedTargetId, payload);
}

function countEnabledProfileSegments(profile) {
  const rows = Array.isArray(profile?.rows) ? profile.rows : [];
  let total = 0;
  for (const row of rows) {
    for (const seg of [...(row?.left || []), ...(row?.right || [])]) {
      if (seg && seg.enabled !== false) total += 1;
    }
  }
  return total;
}

export function buildTargetPreviewProjection(
  spec,
  targetId = "claude",
  scenarioId = DEFAULT_MOCK_SCENARIO_ID,
  options = {}
) {
  const activeSpec = spec && typeof spec === "object" ? spec : createDefaultSpec();
  const targetDef = getTargetDefinition(targetId) || getTargetDefinition("claude");
  const resolvedTargetId = targetDef.id;
  const tier = targetDef.tier === 2 ? 2 : 1;
  const rawCols = Number(options.columns);
  const columns = Number.isFinite(rawCols) && rawCols > 0 ? Math.floor(rawCols) : 120;

  const scenarios = getMockScenariosForTarget(resolvedTargetId);
  const scenario = getMockScenarioForTarget(resolvedTargetId, scenarioId);
  const state = getMockNormalizedStateForTarget(resolvedTargetId, scenario.id, { columns });
  const realTest = getTargetRealTestMeta(resolvedTargetId);

  if (tier === 2) {
    const codexTarget = activeSpec.targets?.codex || { items: [], useColors: true };
    const items = Array.isArray(codexTarget.items) ? [...codexTarget.items] : [];
    const useColors = codexTarget.useColors !== false;
    const itemCount = items.length;
    const rows = renderCodexPreview(codexTarget, state, {
      columns,
      scenarioId: scenario.id,
    });
    return {
      targetId: resolvedTargetId,
      targetLabel: targetDef.label,
      tier,
      mode: PREVIEW_MODES.DECLARATIVE_ITEMS,
      scenarios,
      scenario,
      columns,
      padding: 0,
      budget: columns,
      effectiveProfile: null,
      useColors,
      items,
      itemCount,
      state,
      rows,
      hasContent: rows.some((r) => r.length > 0),
      supportsRealTest: realTest.supported,
      realTest,
    };
  }

  const padding = Number(activeSpec.targets?.[resolvedTargetId]?.native?.padding || 0);
  const showExtensionStatuses = activeSpec.targets?.pi?.native?.showExtensionStatuses !== false;
  const budget = computeRowBudget(columns, { target: resolvedTargetId, padding });
  const effectiveProfile = resolveEffectiveProfile(activeSpec, resolvedTargetId);
  const rows = renderStatusBar(activeSpec, state, {
    target: resolvedTargetId,
    columns,
    padding,
    showExtensionStatuses,
    ...(options.now !== undefined ? { now: options.now } : {}),
  });
  return {
    targetId: resolvedTargetId,
    targetLabel: targetDef.label,
    tier,
    mode: PREVIEW_MODES.ANSI_LINES,
    scenarios,
    scenario,
    columns,
    padding,
    budget,
    effectiveProfile,
    useColors: effectiveProfile?.colorMode !== "mono",
    items: null,
    itemCount: countEnabledProfileSegments(effectiveProfile),
    state,
    rows,
    hasContent: rows.some((r) => r.length > 0),
    supportsRealTest: realTest.supported,
    realTest,
  };
}

export function getDefaultPaletteMockState() {
  const claudeWorking = getMockNormalizedStateForTarget("claude", DEFAULT_MOCK_SCENARIO_ID);
  const claudeWorktree = getMockNormalizedStateForTarget("claude", "worktree_pr");
  const agyWorking = getMockNormalizedStateForTarget("antigravity", DEFAULT_MOCK_SCENARIO_ID);
  const agySandbox = getMockNormalizedStateForTarget("antigravity", "sandbox");
  const piWorking = getMockNormalizedStateForTarget("pi", DEFAULT_MOCK_SCENARIO_ID);

  return {
    ...claudeWorking,
    worktreeName: claudeWorktree.worktreeName,
    prNumber: claudeWorktree.prNumber,
    prUrl: claudeWorktree.prUrl,
    prKind: claudeWorktree.prKind,
    prReviewState: claudeWorktree.prReviewState,
    quota: agyWorking.quota,
    quotaUsedPct: agyWorking.quotaUsedPct,
    quotaRemainingPct: agyWorking.quotaRemainingPct,
    quotaReset: agyWorking.quotaReset,
    agentState: agyWorking.agentState,
    cycleMode: agyWorking.cycleMode,
    subagentsTotal: agyWorking.subagentsTotal,
    subagentsActive: agyWorking.subagentsActive,
    taskCount: agyWorking.taskCount,
    artifactCount: agyWorking.artifactCount,
    pendingInputCount: agyWorking.pendingInputCount,
    toolConfirmationPending: agyWorking.toolConfirmationPending,
    sandboxEnabled: agySandbox.sandboxEnabled,
    sandboxAllowNetwork: agySandbox.sandboxAllowNetwork,
    sandboxMode: agySandbox.sandboxMode,
    extensionStatuses: piWorking.extensionStatuses,
  };
}

let cachedDefaultPaletteState = null;

function defaultPaletteState() {
  if (!cachedDefaultPaletteState) {
    cachedDefaultPaletteState = Object.freeze(getDefaultPaletteMockState());
  }
  return cachedDefaultPaletteState;
}

export function renderSegmentPalettePreview(
  segmentType,
  { state = null, profile = null, targetId = "claude", now = undefined } = {}
) {
  const def = getSegmentDefinition(segmentType);
  const templateSeg = createSegment(segmentType, { id: `palette-${segmentType}`, hideWhenEmpty: false });
  const effectiveProfile = profile || DEFAULT_PALETTE_PROFILE;
  const renderCtx = {
    target: targetId || "claude",
    showExtensionStatuses: true,
    ...(now !== undefined ? { now } : {}),
  };

  if (state) {
    const rendered = formatSegment(templateSeg, state, effectiveProfile, renderCtx);
    if (rendered && typeof rendered.text === "string" && rendered.text.trim()) {
      return { spans: [rendered], plain: rendered.text.trim(), fallback: false };
    }
  }

  const fallbackRendered = formatSegment(templateSeg, defaultPaletteState(), effectiveProfile, renderCtx);
  if (fallbackRendered && typeof fallbackRendered.text === "string" && fallbackRendered.text.trim()) {
    return { spans: [fallbackRendered], plain: fallbackRendered.text.trim(), fallback: true };
  }

  const fallbackText = def?.shortLabel || segmentType;
  return {
    spans: [
      {
        text: fallbackText,
        fg: def?.defaultColor || "muted",
        bg: null,
        bold: Boolean(def?.defaultBold),
        dim: false,
      },
    ],
    plain: fallbackText,
    fallback: true,
  };
}
