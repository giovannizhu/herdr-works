// GPUI-free Codex CLI Tier 2 StatusLineItem catalog (all 33 upstream IDs from status_line_setup.rs),
// legacy alias normalization, deterministic Shared -> Codex Sync mapper, and Codex single-row preview.

import { displayWidth, formatCompactNumber, truncateToWidth } from "./renderer.js";
import { getSegmentDefinition, getTargetOptionConstraint } from "./capabilities.js";
import { msg } from "./i18n.js";

export const CODEX_ITEM_CATEGORIES = Object.freeze([
  "Model & Provider",
  "Workspace & Git",
  "Context & Tokens",
  "Limits & Cost",
  "Session & Runtime",
]);

export const CODEX_DEFAULT_ITEMS = getTargetOptionConstraint("codex", "items").default;

export const CODEX_STATUS_LINE_ITEMS = Object.freeze([
  // Model & Provider (6)
  Object.freeze({
    id: "model",
    label: "Model",
    category: "Model & Provider",
    description: "Current model name",
    aliases: Object.freeze(["model-name"]),
    colorToken: "ansi4",
    bold: true,
  }),
  Object.freeze({
    id: "model-with-reasoning",
    label: "Model + Reasoning",
    category: "Model & Provider",
    description: "Current model name with reasoning level",
    aliases: Object.freeze([]),
    colorToken: "ansi4",
    bold: true,
  }),
  Object.freeze({
    id: "reasoning",
    label: "Reasoning Level",
    category: "Model & Provider",
    description: "Current reasoning level",
    aliases: Object.freeze([]),
    colorToken: "ansi5",
  }),
  Object.freeze({
    id: "fast-mode",
    label: "Fast Mode",
    category: "Model & Provider",
    description: "Effective processing tier for the current model",
    aliases: Object.freeze([]),
    colorToken: "ansi3",
    bold: true,
  }),
  Object.freeze({
    id: "provider",
    label: "Model Provider",
    category: "Model & Provider",
    description: "Model provider for the active thread",
    aliases: Object.freeze(["model-provider"]),
    colorToken: "muted",
  }),
  Object.freeze({
    id: "profile",
    label: "Config Profile",
    category: "Model & Provider",
    description: "Config profile selected with --profile (omitted when unset)",
    aliases: Object.freeze([]),
    colorToken: "ansi6",
  }),

  // Workspace & Git (7)
  Object.freeze({
    id: "current-dir",
    label: "Current Directory",
    category: "Workspace & Git",
    description: "Current working directory",
    aliases: Object.freeze([]),
    colorToken: "ansi6",
  }),
  Object.freeze({
    id: "project-name",
    label: "Project Name",
    category: "Workspace & Git",
    description: "Project name (omitted when unavailable)",
    aliases: Object.freeze(["project", "project-root"]),
    colorToken: "ansi6",
  }),
  Object.freeze({
    id: "git-branch",
    label: "Git Branch",
    category: "Workspace & Git",
    description: "Current Git branch (omitted when unavailable)",
    aliases: Object.freeze([]),
    colorToken: "ansi5",
  }),
  Object.freeze({
    id: "pull-request-number",
    label: "Pull Request #",
    category: "Workspace & Git",
    description: "Open pull request number for the current branch (omitted when unavailable)",
    aliases: Object.freeze([]),
    colorToken: "ansi4",
  }),
  Object.freeze({
    id: "branch-changes",
    label: "Branch Changes",
    category: "Workspace & Git",
    description: "Committed branch changes against the default branch (omitted when unavailable)",
    aliases: Object.freeze([]),
    colorToken: "ansi2",
  }),
  Object.freeze({
    id: "hostname",
    label: "Hostname",
    category: "Workspace & Git",
    description: "Current machine hostname (omitted when unavailable)",
    aliases: Object.freeze([]),
    colorToken: "muted",
  }),
  Object.freeze({
    id: "workspace-headline",
    label: "Workspace Headline",
    category: "Workspace & Git",
    description: "Workspace notification headline (Enterprise workspaces only; omitted when unavailable)",
    aliases: Object.freeze([]),
    colorToken: "ansi3",
  }),

  // Context & Tokens (6)
  Object.freeze({
    id: "context-remaining",
    label: "Context Remaining %",
    category: "Context & Tokens",
    description: "Percentage of context window remaining (omitted when unknown)",
    aliases: Object.freeze([]),
    colorToken: "ansi2",
  }),
  Object.freeze({
    id: "context-used",
    label: "Context Used %",
    category: "Context & Tokens",
    description: "Percentage of context window used (omitted when unknown)",
    aliases: Object.freeze(["context-usage"]),
    colorToken: "ansi2",
  }),
  Object.freeze({
    id: "context-window-size",
    label: "Context Window Size",
    category: "Context & Tokens",
    description: "Total context window size in tokens (omitted when unknown)",
    aliases: Object.freeze([]),
    colorToken: "muted",
  }),
  Object.freeze({
    id: "used-tokens",
    label: "Used Tokens",
    category: "Context & Tokens",
    description: "Total tokens used in session (omitted when zero)",
    aliases: Object.freeze([]),
    colorToken: "muted",
  }),
  Object.freeze({
    id: "total-input-tokens",
    label: "Total Input Tokens",
    category: "Context & Tokens",
    description: "Total input tokens used in session",
    aliases: Object.freeze([]),
    colorToken: "muted",
  }),
  Object.freeze({
    id: "total-output-tokens",
    label: "Total Output Tokens",
    category: "Context & Tokens",
    description: "Total output tokens used in session",
    aliases: Object.freeze([]),
    colorToken: "muted",
  }),

  // Limits & Cost (4)
  Object.freeze({
    id: "five-hour-limit",
    label: "5h Limit",
    category: "Limits & Cost",
    description: "Remaining usage on the primary usage limit (omitted when unavailable)",
    aliases: Object.freeze([]),
    colorToken: "ansi2",
  }),
  Object.freeze({
    id: "weekly-limit",
    label: "Weekly Limit",
    category: "Limits & Cost",
    description: "Remaining usage on the secondary usage limit (omitted when unavailable)",
    aliases: Object.freeze([]),
    colorToken: "ansi2",
  }),
  Object.freeze({
    id: "estimated-thread-cost",
    label: "Estimated Thread Cost",
    category: "Limits & Cost",
    description: "Estimated current-thread cost in USD (Enterprise workspaces only; omitted when unavailable)",
    aliases: Object.freeze([]),
    colorToken: "ansi3",
  }),
  Object.freeze({
    id: "thread-credits",
    label: "Thread Credits",
    category: "Limits & Cost",
    description: "Estimated current-thread credits (Enterprise workspaces only; omitted when unavailable)",
    aliases: Object.freeze([]),
    colorToken: "ansi3",
  }),

  // Session & Runtime (10)
  Object.freeze({
    id: "run-state",
    label: "Run State",
    category: "Session & Runtime",
    description: "Compact session run-state text (Ready, Working, Thinking)",
    aliases: Object.freeze(["status"]),
    colorToken: "ansi2",
  }),
  Object.freeze({
    id: "permissions",
    label: "Permissions",
    category: "Session & Runtime",
    description: "Active permission profile or sandbox mode",
    aliases: Object.freeze([]),
    colorToken: "ansi3",
  }),
  Object.freeze({
    id: "approval-mode",
    label: "Approval Mode",
    category: "Session & Runtime",
    description: "Active command approval mode",
    aliases: Object.freeze(["approval"]),
    colorToken: "ansi4",
  }),
  Object.freeze({
    id: "task-progress",
    label: "Task Progress",
    category: "Session & Runtime",
    description: "Latest task progress from update_plan (omitted until available)",
    aliases: Object.freeze([]),
    colorToken: "ansi6",
  }),
  Object.freeze({
    id: "thread-name",
    label: "Thread Name",
    category: "Session & Runtime",
    description: "Current thread name (omitted when unnamed)",
    aliases: Object.freeze([]),
    colorToken: "foreground",
  }),
  Object.freeze({
    id: "thread-title",
    label: "Thread Title",
    category: "Session & Runtime",
    description: "Current thread title, or thread identifier when unnamed",
    aliases: Object.freeze([]),
    colorToken: "foreground",
  }),
  Object.freeze({
    id: "thread-id",
    label: "Thread ID",
    category: "Session & Runtime",
    description: "Current thread identifier (omitted until thread starts)",
    aliases: Object.freeze(["session-id"]),
    colorToken: "dim",
  }),
  Object.freeze({
    id: "daybreak",
    label: "Daybreak",
    category: "Session & Runtime",
    description: "Whether Daybreak is enabled for this thread",
    aliases: Object.freeze([]),
    colorToken: "ansi5",
  }),
  Object.freeze({
    id: "raw-output",
    label: "Raw Output",
    category: "Session & Runtime",
    description: "Whether raw scrollback mode is active",
    aliases: Object.freeze([]),
    colorToken: "muted",
  }),
  Object.freeze({
    id: "codex-version",
    label: "Codex Version",
    category: "Session & Runtime",
    description: "Codex application version",
    aliases: Object.freeze([]),
    colorToken: "dim",
  }),
]);

const CODEX_ITEM_MAP = new Map(CODEX_STATUS_LINE_ITEMS.map((item) => [item.id, item]));

const aliasPairs = {};
for (const item of CODEX_STATUS_LINE_ITEMS) {
  for (const alias of item.aliases) {
    aliasPairs[alias] = item.id;
  }
}
export const CODEX_ITEM_ALIASES = Object.freeze(aliasPairs);

export function getCodexItemDefinition(id) {
  const canonical = resolveCodexItemId(id);
  return canonical ? (CODEX_ITEM_MAP.get(canonical) ?? null) : null;
}

export function getCodexItemsByCategory() {
  return CODEX_ITEM_CATEGORIES.map((category) => ({
    category,
    items: CODEX_STATUS_LINE_ITEMS.filter((item) => item.category === category),
  }));
}

export function resolveCodexItemId(rawId) {
  if (typeof rawId !== "string") return null;
  const trimmed = rawId.trim();
  if (!trimmed) return null;
  if (CODEX_ITEM_MAP.has(trimmed)) return trimmed;
  if (Object.prototype.hasOwnProperty.call(CODEX_ITEM_ALIASES, trimmed)) {
    return CODEX_ITEM_ALIASES[trimmed];
  }
  return null;
}

export function normalizeCodexItemList(rawItems) {
  const items = [];
  const seen = new Set();
  const normalizedAliases = [];
  const unknownItems = [];
  let duplicatesRemoved = 0;

  for (const raw of Array.isArray(rawItems) ? rawItems : []) {
    if (typeof raw !== "string") continue;
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const canonical = resolveCodexItemId(trimmed);
    if (!canonical) {
      unknownItems.push(trimmed);
      continue;
    }
    if (canonical !== trimmed) {
      normalizedAliases.push({ from: trimmed, to: canonical });
    }
    if (seen.has(canonical)) {
      duplicatesRemoved += 1;
      continue;
    }
    seen.add(canonical);
    items.push(canonical);
  }

  return { items, normalizedAliases, unknownItems, duplicatesRemoved };
}

export function mapSegmentToCodexId(segment) {
  const def = getSegmentDefinition(segment?.type);
  if (!def || !def.targets?.codex) return null;
  const opts = segment?.options || {};
  if (Array.isArray(def.codexByOption)) {
    for (const rule of def.codexByOption) {
      if (opts[rule.option] === rule.equals) {
        return rule.codexId;
      }
    }
  }
  return def.targets.codex;
}

export function mapSharedProfileToCodex(sharedProfile) {
  const rows = Array.isArray(sharedProfile?.rows) ? sharedProfile.rows : [];
  const items = [];
  const seen = new Set();
  const mapped = [];
  const skippedSegments = [];
  const skippedVisualOptions = [];

  for (const row of rows) {
    const ordered = [...(row.left || []), ...(row.right || [])];
    for (const seg of ordered) {
      if (!seg || seg.enabled === false) continue;
      const segLabel = getSegmentDefinition(seg.type)?.label || seg.type;
      const codexId = mapSegmentToCodexId(seg);
      if (!codexId) {
        skippedSegments.push({
          segmentType: seg.type,
          segmentLabel: segLabel,
          reason: msg("codexSync.reason.noEquivalent"),
        });
        continue;
      }
      if (seen.has(codexId)) {
        skippedSegments.push({
          segmentType: seg.type,
          segmentLabel: segLabel,
          reason: msg("codexSync.reason.deduplicated", { item: codexId }),
        });
        continue;
      }
      seen.add(codexId);
      items.push(codexId);
      mapped.push({
        segmentType: seg.type,
        segmentLabel: segLabel,
        codexId,
      });
    }
  }

  if (rows.length > 1) {
    skippedVisualOptions.push(msg("codexSync.visual.multiRow", { count: rows.length }));
  }
  if (sharedProfile?.separator && sharedProfile.separator !== "dot") {
    skippedVisualOptions.push(msg("codexSync.visual.separator", { style: sharedProfile.separator }));
  }
  if (sharedProfile?.barStyle && sharedProfile.barStyle !== "percent") {
    skippedVisualOptions.push(msg("codexSync.visual.barStyle", { style: sharedProfile.barStyle }));
  }
  const hasCustomVisuals = rows.some((r) =>
    [...(r.left || []), ...(r.right || [])].some(
      (s) => s.enabled !== false && (s.bg || s.prefix || s.thresholds)
    )
  );
  if (hasCustomVisuals) {
    skippedVisualOptions.push(msg("codexSync.visual.customStyling"));
  }

  return {
    items,
    mapped,
    skippedSegments,
    skippedVisualOptions,
  };
}

function compactNum(n) {
  return formatCompactNumber(n) || "0";
}

function shortDirName(cwd) {
  if (!cwd) return "~/my-app";
  const parts = String(cwd).replace(/[\\/]+$/, "").split(/[\\/]/).filter(Boolean);
  if (parts.length === 0) return "/";
  if (parts.length <= 2) return `~/${parts.join("/")}`;
  return `~/${parts.slice(-2).join("/")}`;
}

export function formatCodexPreviewItem(id, state, scenarioId) {
  const modelName = "gpt-5.4";
  const effort = state.effort || "high";
  const usedPct = state.contextUsedPct !== null && state.contextUsedPct !== undefined ? Math.round(state.contextUsedPct) : 42;
  const remPct = state.contextRemainingPct !== null && state.contextRemainingPct !== undefined ? Math.round(state.contextRemainingPct) : Math.max(0, 100 - usedPct);
  const rate5hPct = typeof state.rate5h === "number" ? state.rate5h : state.rate5h?.usedPct;
  const rate7dPct = typeof state.rate7d === "number" ? state.rate7d : state.rate7d?.usedPct;
  const fiveHRem = typeof rate5hPct === "number" && Number.isFinite(rate5hPct) ? Math.max(0, Math.round(100 - rate5hPct)) : 62;
  const weeklyRem = typeof rate7dPct === "number" && Number.isFinite(rate7dPct) ? Math.max(0, Math.round(100 - rate7dPct)) : 79;
  const inp = state.inputTokens ?? 68400;
  const out = state.outputTokens ?? 16200;
  const runState =
    scenarioId === "idle" ? "Ready"
    : scenarioId === "context_critical" ? "Thinking"
    : "Working";

  switch (id) {
    case "model":
      return { text: modelName, fg: "ansi4", bold: true };
    case "model-with-reasoning":
      return { text: `${modelName} ${effort}`, fg: "ansi4", bold: true };
    case "reasoning":
      return { text: effort, fg: "ansi5" };
    case "fast-mode":
      return { text: state.fastMode ? "fast" : "standard", fg: "ansi3", bold: Boolean(state.fastMode) };
    case "provider":
      return { text: "openai", fg: "muted" };
    case "profile":
      return { text: "profile:default", fg: "ansi6" };
    case "current-dir":
      return { text: shortDirName(state.cwd), fg: "ansi6" };
    case "project-name": {
      const proj = state.projectDir
        ? String(state.projectDir).replace(/[\\/]+$/, "").split(/[\\/]/).filter(Boolean).pop()
        : "my-app";
      return { text: proj || "my-app", fg: "ansi6" };
    }
    case "git-branch":
      return { text: state.gitBranch || "main", fg: "ansi5" };
    case "pull-request-number":
      return { text: `#${state.prNumber || "182"}`, fg: "ansi4" };
    case "branch-changes":
      return { text: `+${state.linesAdded ?? 184} -${state.linesRemoved ?? 47}`, fg: "ansi2" };
    case "hostname":
      return { text: "devbox", fg: "muted" };
    case "workspace-headline":
      return { text: "Enterprise", fg: "ansi3" };
    case "context-remaining":
      return { text: `${remPct}% left`, fg: remPct <= 15 ? "ansi1" : remPct <= 30 ? "ansi3" : "ansi2" };
    case "context-used":
      return { text: `${usedPct}% used`, fg: usedPct >= 90 ? "ansi1" : usedPct >= 70 ? "ansi3" : "ansi2" };
    case "context-window-size":
      return { text: "200k window", fg: "muted" };
    case "used-tokens":
      return { text: `${compactNum(inp + out)} used`, fg: "muted" };
    case "total-input-tokens":
      return { text: `${compactNum(inp)} in`, fg: "muted" };
    case "total-output-tokens":
      return { text: `${compactNum(out)} out`, fg: "muted" };
    case "five-hour-limit":
      return { text: `5h ${fiveHRem}% left`, fg: fiveHRem <= 10 ? "ansi1" : fiveHRem <= 25 ? "ansi3" : "ansi2" };
    case "weekly-limit":
      return { text: `weekly ${weeklyRem}% left`, fg: weeklyRem <= 10 ? "ansi1" : weeklyRem <= 25 ? "ansi3" : "ansi2" };
    case "estimated-thread-cost":
      return { text: `$${(state.costUsd ?? 0.42).toFixed(2)}`, fg: "ansi3" };
    case "thread-credits":
      return { text: "14 cr", fg: "ansi3" };
    case "run-state":
      return { text: runState, fg: runState === "Ready" ? "ansi2" : "ansi3" };
    case "permissions":
      return { text: "workspace-write", fg: "ansi3" };
    case "approval-mode":
      return { text: "on-request", fg: "ansi4" };
    case "task-progress":
      return { text: "3/5 tasks", fg: "ansi6" };
    case "thread-name":
      return { text: truncateToWidth(state.sessionName || "Status bar workbench", 28), fg: "foreground" };
    case "thread-title":
      return { text: truncateToWidth(state.sessionName || "thread-019a", 28), fg: "foreground" };
    case "thread-id":
      return { text: "019a7c2e-4f10", fg: "dim" };
    case "daybreak":
      return { text: "daybreak", fg: "ansi5" };
    case "raw-output":
      return { text: "raw", fg: "muted" };
    case "codex-version":
      return { text: "codex v0.173.0", fg: "dim" };
    default:
      return { text: id, fg: "muted" };
  }
}

export function renderCodexPreview(codexTarget, state, options = {}) {
  const items = Array.isArray(codexTarget?.items) ? codexTarget.items : [];
  const useColors = codexTarget?.useColors !== false;
  const maxWidth = Math.max(10, Math.floor(Number(options.columns) || 120));
  const scenarioId = options.scenarioId || "working";

  if (items.length === 0) {
    return [[]];
  }

  const rawSpans = [];
  for (let i = 0; i < items.length; i += 1) {
    const canonical = resolveCodexItemId(items[i]) || items[i];
    const formatted = formatCodexPreviewItem(canonical, state || {}, scenarioId);
    if (!formatted?.text) continue;
    if (rawSpans.length > 0) {
      rawSpans.push({
        text: " · ",
        fg: useColors ? "dim" : null,
        bg: null,
        bold: false,
        dim: true,
        link: null,
      });
    }
    rawSpans.push({
      text: formatted.text,
      fg: useColors ? formatted.fg : null,
      bg: null,
      bold: useColors ? Boolean(formatted.bold) : false,
      dim: false,
      link: null,
    });
  }

  // Truncate cleanly to terminal column width
  const out = [];
  let used = 0;
  for (const sp of rawSpans) {
    const w = displayWidth(sp.text);
    if (used + w <= maxWidth) {
      out.push(sp);
      used += w;
    } else {
      const remaining = maxWidth - used;
      if (remaining > 0) {
        const clipped = truncateToWidth(sp.text, remaining);
        if (clipped) out.push({ ...sp, text: clipped });
      }
      break;
    }
  }
  return [out];
}
