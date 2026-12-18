// GPUI-free Canonical Status Spec v1 schema, normalization, and read-only Presets (ADR 0001).

import {
  THRESHOLD_CONSTRAINTS,
  getSegmentDefinition,
  normalizeSegmentOptions,
  normalizeTargetNative,
} from "./capabilities.js";
import { normalizeCodexItemList } from "./codex-items.js";

export const SPEC_VERSION = 1;
export const MAX_ROWS = 3;
export const MIN_ROWS = 1;

export const SEPARATOR_STYLES = Object.freeze([
  "pipe",
  "dot",
  "slash",
  "powerline",
  "pill",
  "space",
  "none",
]);

export const BAR_STYLES = Object.freeze([
  "blocks",
  "bars",
  "dots",
  "ascii",
  "slim",
  "percent",
]);

export const COLOR_MODES = Object.freeze([
  "ansi",
  "muted",
  "mono",
]);

export const SPLIT_DIVIDERS = Object.freeze([
  "space",
  "rule",
  "dotted",
  "dashed",
  "bar",
  "custom",
]);

const SEPARATOR_ALIASES = Object.freeze({ plain: "space" });
const COLOR_MODE_ALIASES = Object.freeze({ monochrome: "mono" });

export const COLOR_TOKENS = Object.freeze([
  "foreground",
  "muted",
  "dim",
  "ansi0",
  "ansi1",
  "ansi2",
  "ansi3",
  "ansi4",
  "ansi5",
  "ansi6",
  "ansi7",
  "ansi8",
  "ansi9",
  "ansi10",
  "ansi11",
  "ansi12",
  "ansi13",
  "ansi14",
  "ansi15",
]);

let nextIdCounter = 1;

export function makeId(prefix = "seg") {
  nextIdCounter += 1;
  return `${prefix}-${Date.now().toString(36)}-${nextIdCounter}`;
}

export function cloneSpec(value) {
  return JSON.parse(JSON.stringify(value));
}

export function createSegment(type, overrides = {}) {
  const def = getSegmentDefinition(type);
  const baseThresholds = def?.defaultThresholds ? { ...def.defaultThresholds } : null;
  return {
    id: overrides.id || makeId("seg"),
    type,
    enabled: overrides.enabled !== undefined ? Boolean(overrides.enabled) : true,
    options: normalizeSegmentOptions(type, overrides.options),
    color: overrides.color !== undefined ? overrides.color : (def?.defaultColor ?? "foreground"),
    bg: overrides.bg !== undefined ? overrides.bg : null,
    bold: overrides.bold !== undefined ? Boolean(overrides.bold) : Boolean(def?.defaultBold),
    dim: Boolean(overrides.dim),
    prefix: typeof overrides.prefix === "string" ? overrides.prefix : "",
    thresholds: overrides.thresholds !== undefined
      ? (overrides.thresholds ? { ...overrides.thresholds } : null)
      : baseThresholds,
    hideWhenEmpty: overrides.hideWhenEmpty !== undefined ? Boolean(overrides.hideWhenEmpty) : false,
  };
}

const PRESET_PROFILES = Object.freeze({
  minimal: Object.freeze({
    id: "minimal",
    label: "Minimal",
    description: "Single crisp row with model, directory, branch, and compact context.",
    profile: {
      separator: "dot",
      barStyle: "percent",
      colorMode: "ansi",
      rows: [
        {
          id: "row-1",
          left: [
            { id: "min-1", type: "model", enabled: true, options: { showEffort: false, format: "display" }, color: "ansi4", bold: true },
            { id: "min-2", type: "cwd", enabled: true, options: { mode: "basename" }, color: "ansi6" },
            { id: "min-3", type: "git_branch", enabled: true, options: { showDirty: true }, color: "ansi5", hideWhenEmpty: true },
          ],
          right: [
            { id: "min-4", type: "context_bar", enabled: true, options: { width: 8, showPercent: true, mode: "used" }, color: "ansi2", thresholds: { warn: 70, crit: 90 } },
            { id: "min-5", type: "cost", enabled: true, options: { decimals: 2 }, color: "ansi3" },
          ],
        },
      ],
    },
  }),

  balanced: Object.freeze({
    id: "balanced",
    label: "Balanced",
    description: "Default 1-row console bar with model+effort, workspace, context meter, and spend.",
    profile: {
      separator: "pipe",
      barStyle: "blocks",
      colorMode: "ansi",
      rows: [
        {
          id: "row-1",
          left: [
            { id: "bal-1", type: "model", enabled: true, options: { showEffort: true, format: "display" }, color: "ansi4", bold: true },
            { id: "bal-2", type: "cwd", enabled: true, options: { mode: "basename" }, color: "ansi6" },
            { id: "bal-3", type: "git_branch", enabled: true, options: { showDirty: true }, color: "ansi5", hideWhenEmpty: true },
          ],
          right: [
            { id: "bal-4", type: "context_bar", enabled: true, options: { width: 10, showPercent: true, mode: "used" }, color: "ansi2", thresholds: { warn: 70, crit: 90 } },
            { id: "bal-5", type: "cost", enabled: true, options: { decimals: 2 }, color: "ansi3" },
            { id: "bal-6", type: "rate_limit_5h", enabled: true, options: {}, color: "ansi2", thresholds: { warn: 75, crit: 90 }, hideWhenEmpty: true },
          ],
        },
      ],
    },
  }),

  powerline: Object.freeze({
    id: "powerline",
    label: "Powerline",
    description: "High-contrast pill blocks with worktree, diff stats, and slim context bar.",
    profile: {
      separator: "powerline",
      barStyle: "slim",
      colorMode: "ansi",
      rows: [
        {
          id: "row-1",
          left: [
            { id: "pwl-1", type: "model", enabled: true, options: { showEffort: true, format: "display" }, color: "ansi0", bg: "ansi4", bold: true },
            { id: "pwl-2", type: "cwd", enabled: true, options: { mode: "basename" }, color: "ansi0", bg: "ansi6" },
            { id: "pwl-3", type: "git_branch", enabled: true, options: { showDirty: true }, color: "ansi0", bg: "ansi5", hideWhenEmpty: true },
            { id: "pwl-4", type: "worktree", enabled: true, options: {}, color: "ansi6", hideWhenEmpty: true },
          ],
          right: [
            { id: "pwl-5", type: "lines_changed", enabled: true, options: {}, color: "ansi2", hideWhenEmpty: true },
            { id: "pwl-6", type: "context_bar", enabled: true, options: { width: 10, showPercent: true, mode: "used" }, color: "ansi2", thresholds: { warn: 70, crit: 90 } },
            { id: "pwl-7", type: "cost", enabled: true, options: { decimals: 2 }, color: "ansi3", bold: true },
          ],
        },
      ],
    },
  }),

  telemetry_dense: Object.freeze({
    id: "telemetry_dense",
    label: "Telemetry Dense",
    description: "Two-row full telemetry strip covering context, tokens, cache, rate limits, PR, and duration.",
    profile: {
      separator: "pipe",
      barStyle: "blocks",
      colorMode: "ansi",
      rows: [
        {
          id: "row-1",
          left: [
            { id: "den-1", type: "model", enabled: true, options: { showEffort: true, format: "display" }, color: "ansi4", bold: true },
            { id: "den-2", type: "fast_mode", enabled: true, options: { label: "FAST" }, color: "ansi3", bold: true, hideWhenEmpty: true },
            { id: "den-3", type: "cwd", enabled: true, options: { mode: "short" }, color: "ansi6" },
            { id: "den-4", type: "git_branch", enabled: true, options: { showDirty: true }, color: "ansi5", hideWhenEmpty: true },
            { id: "den-5", type: "pr", enabled: true, options: { hyperlink: true }, color: "ansi4", hideWhenEmpty: true },
          ],
          right: [
            { id: "den-6", type: "context_bar", enabled: true, options: { width: 10, showPercent: true, mode: "used" }, color: "ansi2", thresholds: { warn: 70, crit: 90 } },
            { id: "den-7", type: "tokens", enabled: true, options: { mode: "io" }, color: "muted" },
            { id: "den-8", type: "cost", enabled: true, options: { decimals: 2 }, color: "ansi3" },
            { id: "den-9", type: "duration", enabled: true, options: { mode: "wall" }, color: "muted" },
          ],
        },
        {
          id: "row-2",
          left: [
            { id: "den-10", type: "session_name", enabled: true, options: { maxLength: 32 }, color: "foreground", hideWhenEmpty: true },
            { id: "den-11", type: "worktree", enabled: true, options: {}, color: "ansi6", hideWhenEmpty: true },
            { id: "den-12", type: "vim_mode", enabled: true, options: {}, color: "ansi3", hideWhenEmpty: true },
          ],
          right: [
            { id: "den-13", type: "rate_limit_5h", enabled: true, options: {}, color: "ansi2", thresholds: { warn: 75, crit: 90 }, hideWhenEmpty: true },
            { id: "den-14", type: "rate_limit_7d", enabled: true, options: {}, color: "ansi2", thresholds: { warn: 75, crit: 90 }, hideWhenEmpty: true },
            { id: "den-15", type: "prompt_cache", enabled: true, options: {}, color: "ansi6", hideWhenEmpty: true },
            { id: "den-16", type: "lines_changed", enabled: true, options: {}, color: "ansi2", hideWhenEmpty: true },
            { id: "den-17", type: "version", enabled: true, options: {}, color: "dim", hideWhenEmpty: true },
          ],
        },
      ],
    },
  }),
});

export const PRESETS = Object.freeze(
  Object.values(PRESET_PROFILES).map(({ id, label, description }) =>
    Object.freeze({ id, label, description })
  )
);

function normalizeSegment(raw, fallbackIndex) {
  if (!raw || typeof raw !== "object" || typeof raw.type !== "string") return null;
  const def = getSegmentDefinition(raw.type);
  const base = createSegment(raw.type, {
    id: typeof raw.id === "string" && raw.id.trim() ? raw.id : `seg-${fallbackIndex + 1}`,
    enabled: raw.enabled !== undefined ? Boolean(raw.enabled) : true,
    options: raw.options && typeof raw.options === "object" ? raw.options : {},
    color: raw.color === null || typeof raw.color === "string" ? raw.color : (def?.defaultColor ?? "foreground"),
    bg: raw.bg === null || typeof raw.bg === "string" ? raw.bg : null,
    bold: raw.bold !== undefined ? Boolean(raw.bold) : Boolean(def?.defaultBold),
    dim: Boolean(raw.dim),
    prefix: typeof raw.prefix === "string" ? raw.prefix : "",
    thresholds: normalizeThresholds(raw.thresholds, def?.defaultThresholds ?? null),
    hideWhenEmpty: Boolean(raw.hideWhenEmpty),
  });
  return base;
}

function normalizeThresholds(raw, fallback) {
  if (raw === null) return null;
  if (!raw || typeof raw !== "object") return fallback ? { ...fallback } : null;
  const warn = Number(raw.warn);
  const crit = Number(raw.crit);
  const warnBounds = THRESHOLD_CONSTRAINTS.warn;
  const critBounds = THRESHOLD_CONSTRAINTS.crit;
  const out = {};
  if (Number.isFinite(warn) && warn >= warnBounds.min && warn <= warnBounds.max) out.warn = warn;
  if (Number.isFinite(crit) && crit >= critBounds.min && crit <= critBounds.max) out.crit = crit;
  if (typeof out.warn === "number" && typeof out.crit === "number" && out.warn > out.crit) {
    out.warn = out.crit;
  }
  return Object.keys(out).length ? out : null;
}

function normalizeRow(raw, index) {
  const id = typeof raw?.id === "string" && raw.id.trim() ? raw.id : `row-${index + 1}`;
  const left = Array.isArray(raw?.left)
    ? raw.left.map((s, i) => normalizeSegment(s, i)).filter(Boolean)
    : [];
  const right = Array.isArray(raw?.right)
    ? raw.right.map((s, i) => normalizeSegment(s, i + 100)).filter(Boolean)
    : [];
  return { id, left, right };
}

export function normalizeSplitDividerChar(raw, fallback = "─") {
  if (typeof raw !== "string") return fallback;
  const cleaned = raw
    .replace(/\x1b\]8;;[^\x07\x1b]*(?:\x07|\x1b\\)|\x1b\[[0-9;]*[A-Za-z]/g, "")
    .replace(/[\x00-\x1f\x7f-\x9f]/g, "")
    .trim();
  const trimmed = Array.from(cleaned).slice(0, 2).join("");
  return trimmed || fallback;
}

export function normalizeProfile(raw, fallbackProfile = null) {
  const fallback = fallbackProfile || PRESET_PROFILES.balanced.profile;
  if (!raw || typeof raw !== "object") {
    return normalizeProfile(cloneSpec(fallback));
  }
  const rawSep = SEPARATOR_ALIASES[raw.separator] || raw.separator;
  const rawColorMode = COLOR_MODE_ALIASES[raw.colorMode] || raw.colorMode;
  const separator = SEPARATOR_STYLES.includes(rawSep) ? rawSep : fallback.separator;
  const barStyle = BAR_STYLES.includes(raw.barStyle) ? raw.barStyle : fallback.barStyle;
  const colorMode = COLOR_MODES.includes(rawColorMode) ? rawColorMode : fallback.colorMode;
  const fallbackSplitDivider = SPLIT_DIVIDERS.includes(fallback.splitDivider) ? fallback.splitDivider : "space";
  const splitDivider = SPLIT_DIVIDERS.includes(raw.splitDivider) ? raw.splitDivider : fallbackSplitDivider;
  const fallbackSplitChar = normalizeSplitDividerChar(fallback.splitDividerChar, "─");
  const splitDividerChar = raw.splitDividerChar !== undefined
    ? normalizeSplitDividerChar(raw.splitDividerChar, fallbackSplitChar)
    : fallbackSplitChar;
  const rawRows = Array.isArray(raw.rows) && raw.rows.length > 0 ? raw.rows : fallback.rows;
  const rows = rawRows.slice(0, MAX_ROWS).map((row, idx) => normalizeRow(row, idx));
  return { separator, barStyle, colorMode, splitDivider, splitDividerChar, rows };
}

export function createPresetProfile(presetId) {
  const entry = PRESET_PROFILES[presetId] || PRESET_PROFILES.balanced;
  return normalizeProfile(cloneSpec(entry.profile));
}

export function createDefaultSpec(updatedAt = new Date().toISOString()) {
  return {
    version: SPEC_VERSION,
    updatedAt,
    shared: createPresetProfile("balanced"),
    targets: {
      claude: {
        inheritShared: true,
        override: null,
        native: normalizeTargetNative("claude"),
      },
      antigravity: {
        inheritShared: true,
        override: null,
        native: normalizeTargetNative("antigravity"),
      },
      pi: {
        inheritShared: true,
        override: null,
        native: normalizeTargetNative("pi"),
      },
      codex: normalizeTargetNative("codex"),
    },
  };
}

export function normalizeSpec(raw, fallbackTimestamp = new Date().toISOString()) {
  const defaults = createDefaultSpec(fallbackTimestamp);
  if (!raw || typeof raw !== "object") return defaults;

  const shared = normalizeProfile(raw.shared, defaults.shared);
  const rawTargets = raw.targets && typeof raw.targets === "object" ? raw.targets : {};

  const rawClaude = rawTargets.claude && typeof rawTargets.claude === "object" ? rawTargets.claude : {};
  const claude = {
    inheritShared: rawClaude.inheritShared !== undefined ? Boolean(rawClaude.inheritShared) : true,
    override: rawClaude.override ? normalizeProfile(rawClaude.override, shared) : null,
    native: normalizeTargetNative("claude", rawClaude.native),
  };

  const rawAgy = rawTargets.antigravity && typeof rawTargets.antigravity === "object" ? rawTargets.antigravity : {};
  const antigravity = {
    inheritShared: rawAgy.inheritShared !== undefined ? Boolean(rawAgy.inheritShared) : true,
    override: rawAgy.override ? normalizeProfile(rawAgy.override, shared) : null,
    native: normalizeTargetNative("antigravity", rawAgy.native),
  };

  const rawPi = rawTargets.pi && typeof rawTargets.pi === "object" ? rawTargets.pi : {};
  const pi = {
    inheritShared: rawPi.inheritShared !== undefined ? Boolean(rawPi.inheritShared) : true,
    override: rawPi.override ? normalizeProfile(rawPi.override, shared) : null,
    native: normalizeTargetNative("pi", rawPi.native),
  };

  const rawCodex = rawTargets.codex && typeof rawTargets.codex === "object" ? rawTargets.codex : {};
  const codex = normalizeTargetNative("codex", rawCodex, null, {
    normalizeField: { items: (list) => normalizeCodexItemList(list).items },
  });

  return {
    version: SPEC_VERSION,
    updatedAt: typeof raw.updatedAt === "string" && raw.updatedAt ? raw.updatedAt : fallbackTimestamp,
    shared,
    targets: { claude, antigravity, pi, codex },
  };
}

export function resolveEffectiveProfile(spec, targetId = "shared") {
  if (!spec || typeof spec !== "object") return createPresetProfile("balanced");
  if (!targetId || targetId === "shared" || targetId === "codex") return spec.shared;
  const target = spec.targets?.[targetId];
  if (!target || target.inheritShared !== false || !target.override) {
    return spec.shared;
  }
  return target.override;
}

export function serializeSpecForComparison(spec) {
  const copy = cloneSpec(spec);
  delete copy.updatedAt;
  return JSON.stringify(copy);
}
