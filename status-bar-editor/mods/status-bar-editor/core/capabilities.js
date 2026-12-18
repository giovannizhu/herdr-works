// GPUI-free Segment capability catalog, Target definitions, and declarative option schemas (ADR 0001, ADR 0005).

export const SEGMENT_CATEGORIES = Object.freeze([
  "Model",
  "Workspace",
  "Context & Cost",
  "Quota & Cache",
  "Runtime",
  "Custom",
]);

export const TARGET_DEFINITIONS = Object.freeze([
  Object.freeze({
    id: "claude",
    label: "Claude",
    fullName: "Claude Code",
    tier: 1,
    configRelPath: ".claude/settings.json",
  }),
  Object.freeze({
    id: "antigravity",
    label: "Antigravity",
    fullName: "Antigravity CLI",
    tier: 1,
    configRelPath: ".gemini/antigravity-cli/settings.json",
  }),
  Object.freeze({
    id: "codex",
    label: "Codex",
    fullName: "Codex CLI",
    tier: 2,
    configRelPath: ".codex/config.toml",
  }),
  Object.freeze({
    id: "pi",
    label: "Pi",
    fullName: "Pi Coding Agent",
    tier: 1,
    configRelPath: ".pi/agent/extensions/herdr-status-bar.js",
  }),
]);

function defineSegment(def) {
  const rawConstraints = def.optionConstraints || {};
  const frozenConstraints = {};
  const defaults = {};
  for (const [key, spec] of Object.entries(rawConstraints)) {
    const frozenSpec = Object.freeze({
      ...spec,
      ...(Array.isArray(spec.choices) ? { choices: Object.freeze([...spec.choices]) } : {}),
    });
    frozenConstraints[key] = frozenSpec;
    defaults[key] = frozenSpec.default;
  }
  return Object.freeze({
    ...def,
    targets: Object.freeze({ ...def.targets }),
    ...(def.codexByOption
      ? { codexByOption: Object.freeze(def.codexByOption.map((r) => Object.freeze({ ...r }))) }
      : {}),
    ...(def.defaultThresholds ? { defaultThresholds: Object.freeze({ ...def.defaultThresholds }) } : {}),
    defaultOptions: Object.freeze(defaults),
    optionConstraints: Object.freeze(frozenConstraints),
  });
}

export const SEGMENT_CATALOG = Object.freeze([
  // Model
  defineSegment({
    type: "model",
    label: "Model (+ Effort)",
    shortLabel: "Model",
    category: "Model",
    description: "Active model display name with optional effort level.",
    targets: { claude: true, antigravity: true, pi: true, codex: "model-with-reasoning" },
    codexByOption: [{ option: "showEffort", equals: false, codexId: "model" }],
    defaultColor: "ansi4",
    defaultBold: true,
    optionConstraints: {
      showEffort: { kind: "bool", default: true, labelKey: "inspector.opt.showEffort" },
      format: {
        kind: "enum",
        choices: ["display", "id", "short"],
        default: "display",
        labelKey: "inspector.opt.formatMode",
      },
    },
    supportsThresholds: false,
  }),
  defineSegment({
    type: "effort",
    label: "Effort / Thinking",
    shortLabel: "Effort",
    category: "Model",
    description: "Reasoning or thinking effort level.",
    targets: { claude: true, antigravity: true, pi: true, codex: "reasoning" },
    defaultColor: "ansi5",
    optionConstraints: {
      format: {
        kind: "enum",
        choices: ["label", "badge"],
        default: "label",
        labelKey: "inspector.opt.formatMode",
      },
    },
    supportsThresholds: false,
  }),
  defineSegment({
    type: "fast_mode",
    label: "Fast Mode",
    shortLabel: "Fast",
    category: "Model",
    description: "Shows a badge when fast mode is active.",
    targets: { claude: true, antigravity: false, pi: false, codex: "fast-mode" },
    defaultColor: "ansi3",
    optionConstraints: {
      label: {
        kind: "text",
        default: "FAST",
        labelKey: "inspector.opt.fastLabel",
        inputKey: "fastLabel",
        placeholderKey: "input.fastLabel.placeholder",
      },
    },
    supportsThresholds: false,
  }),

  // Workspace
  defineSegment({
    type: "cwd",
    label: "Directory",
    shortLabel: "Dir",
    category: "Workspace",
    description: "Current working directory (basename, shortened, or full).",
    targets: { claude: true, antigravity: true, pi: true, codex: "current-dir" },
    defaultColor: "ansi6",
    optionConstraints: {
      mode: {
        kind: "enum",
        choices: ["basename", "short", "full"],
        default: "basename",
        labelKey: "inspector.opt.formatMode",
      },
    },
    supportsThresholds: false,
  }),
  defineSegment({
    type: "git_branch",
    label: "Git Branch",
    shortLabel: "Branch",
    category: "Workspace",
    description: "Active Git branch with optional dirty indicator.",
    targets: { claude: true, antigravity: true, pi: true, codex: "git-branch" },
    defaultColor: "ansi5",
    optionConstraints: {
      showDirty: { kind: "bool", default: true, labelKey: "inspector.opt.showDirty" },
    },
    supportsThresholds: false,
  }),
  defineSegment({
    type: "worktree",
    label: "Git Worktree",
    shortLabel: "Worktree",
    category: "Workspace",
    description: "Linked Git worktree name when inside a worktree.",
    targets: { claude: true, antigravity: false, pi: false, codex: null },
    defaultColor: "ansi6",
    supportsThresholds: false,
  }),
  defineSegment({
    type: "pr",
    label: "Pull Request",
    shortLabel: "PR",
    category: "Workspace",
    description: "Linked pull request number with optional OSC 8 hyperlink.",
    targets: { claude: true, antigravity: false, pi: false, codex: "pull-request-number" },
    defaultColor: "ansi4",
    optionConstraints: {
      hyperlink: { kind: "bool", default: true, labelKey: "inspector.opt.hyperlink" },
    },
    supportsThresholds: false,
  }),

  // Context & Cost
  defineSegment({
    type: "context_bar",
    label: "Context Bar / %",
    shortLabel: "Context",
    category: "Context & Cost",
    description: "Context window usage meter with dynamic warning/critical thresholds.",
    targets: { claude: true, antigravity: true, pi: true, codex: "context-used" },
    codexByOption: [{ option: "mode", equals: "remaining", codexId: "context-remaining" }],
    defaultColor: "ansi2",
    optionConstraints: {
      showPercent: { kind: "bool", default: true, labelKey: "inspector.opt.showPercent" },
      width: {
        kind: "int",
        min: 4,
        max: 24,
        step: 2,
        default: 10,
        unit: "ch",
        labelKey: "inspector.opt.barWidth",
      },
      mode: {
        kind: "enum",
        choices: ["used", "remaining"],
        default: "used",
        labelKey: "inspector.opt.formatMode",
      },
    },
    defaultThresholds: { warn: 70, crit: 90 },
    supportsThresholds: true,
  }),
  defineSegment({
    type: "tokens",
    label: "Token Totals",
    shortLabel: "Tokens",
    category: "Context & Cost",
    description: "Session input/output or total token count.",
    targets: { claude: true, antigravity: true, pi: true, codex: "used-tokens" },
    defaultColor: "muted",
    optionConstraints: {
      mode: {
        kind: "enum",
        choices: ["total", "io"],
        default: "total",
        labelKey: "inspector.opt.formatMode",
      },
    },
    supportsThresholds: false,
  }),
  defineSegment({
    type: "cost",
    label: "Session Cost",
    shortLabel: "Cost",
    category: "Context & Cost",
    description: "Estimated session spend in USD.",
    targets: { claude: true, antigravity: true, pi: true, codex: "estimated-thread-cost" },
    defaultColor: "ansi3",
    optionConstraints: {
      decimals: {
        kind: "int",
        min: 0,
        max: 4,
        step: 1,
        default: 2,
        labelKey: "inspector.opt.decimals",
      },
    },
    supportsThresholds: false,
  }),
  defineSegment({
    type: "lines_changed",
    label: "Lines +/-",
    shortLabel: "Lines",
    category: "Context & Cost",
    description: "Session added and removed line totals.",
    targets: { claude: true, antigravity: false, pi: false, codex: "branch-changes" },
    defaultColor: "ansi2",
    supportsThresholds: false,
  }),
  defineSegment({
    type: "duration",
    label: "Session Duration",
    shortLabel: "Duration",
    category: "Context & Cost",
    description: "Elapsed session wall-clock or API duration.",
    targets: { claude: true, antigravity: false, pi: false, codex: null },
    defaultColor: "muted",
    optionConstraints: {
      mode: {
        kind: "enum",
        choices: ["wall", "api"],
        default: "wall",
        labelKey: "inspector.opt.formatMode",
      },
    },
    supportsThresholds: false,
  }),

  // Quota & Cache
  defineSegment({
    type: "rate_limit_5h",
    label: "5h Rate Limit",
    shortLabel: "5h Limit",
    category: "Quota & Cache",
    description: "Five-hour rolling rate limit utilization.",
    targets: { claude: true, antigravity: true, pi: false, codex: "five-hour-limit" },
    defaultColor: "ansi2",
    defaultThresholds: { warn: 75, crit: 90 },
    supportsThresholds: true,
  }),
  defineSegment({
    type: "rate_limit_7d",
    label: "7d Rate Limit",
    shortLabel: "7d Limit",
    category: "Quota & Cache",
    description: "Seven-day rolling rate limit utilization.",
    targets: { claude: true, antigravity: true, pi: false, codex: "weekly-limit" },
    defaultColor: "ansi2",
    defaultThresholds: { warn: 75, crit: 90 },
    supportsThresholds: true,
  }),
  defineSegment({
    type: "quota",
    label: "Model Quota",
    shortLabel: "Quota",
    category: "Quota & Cache",
    description: "Antigravity model quota meter.",
    targets: { claude: false, antigravity: true, pi: false, codex: null },
    defaultColor: "ansi6",
    defaultThresholds: { warn: 75, crit: 90 },
    supportsThresholds: true,
  }),
  defineSegment({
    type: "prompt_cache",
    label: "Prompt Cache",
    shortLabel: "Cache",
    category: "Quota & Cache",
    description: "Prompt cache hit rate percentage.",
    targets: { claude: true, antigravity: true, pi: true, codex: null },
    defaultColor: "ansi6",
    supportsThresholds: false,
  }),

  // Runtime
  defineSegment({
    type: "agent_state",
    label: "Agent State",
    shortLabel: "State",
    category: "Runtime",
    description: "Current runtime activity state.",
    targets: { claude: false, antigravity: true, pi: true, codex: "run-state" },
    defaultColor: "ansi2",
    supportsThresholds: false,
  }),
  defineSegment({
    type: "cycle_mode",
    label: "Cycle Mode",
    shortLabel: "Mode",
    category: "Runtime",
    description: "Active approval or cycle mode.",
    targets: { claude: false, antigravity: true, pi: false, codex: "approval-mode" },
    defaultColor: "ansi4",
    supportsThresholds: false,
  }),
  defineSegment({
    type: "subagents",
    label: "Subagents",
    shortLabel: "Subagents",
    category: "Runtime",
    description: "Active subagent count.",
    targets: { claude: false, antigravity: true, pi: false, codex: null },
    defaultColor: "ansi5",
    supportsThresholds: false,
  }),
  defineSegment({
    type: "tasks_artifacts",
    label: "Tasks & Artifacts",
    shortLabel: "Tasks",
    category: "Runtime",
    description: "Open task and artifact progress counter.",
    targets: { claude: false, antigravity: true, pi: false, codex: "task-progress" },
    defaultColor: "ansi6",
    supportsThresholds: false,
  }),
  defineSegment({
    type: "sandbox",
    label: "Sandbox Badge",
    shortLabel: "Sandbox",
    category: "Runtime",
    description: "Execution sandbox and permissions badge.",
    targets: { claude: false, antigravity: true, pi: false, codex: "permissions" },
    defaultColor: "ansi3",
    supportsThresholds: false,
  }),
  defineSegment({
    type: "vim_mode",
    label: "Vim Mode",
    shortLabel: "Vim",
    category: "Runtime",
    description: "Current Vim input mode (NORMAL / INSERT).",
    targets: { claude: true, antigravity: true, pi: false, codex: null },
    defaultColor: "ansi3",
    supportsThresholds: false,
  }),
  defineSegment({
    type: "session_name",
    label: "Session Title",
    shortLabel: "Session",
    category: "Runtime",
    description: "Session or thread title.",
    targets: { claude: true, antigravity: true, pi: true, codex: "thread-name" },
    defaultColor: "foreground",
    optionConstraints: {
      maxLength: {
        kind: "int",
        min: 8,
        max: 80,
        step: 4,
        default: 28,
        unit: "ch",
        labelKey: "inspector.opt.maxLength",
      },
    },
    supportsThresholds: false,
  }),
  defineSegment({
    type: "extension_statuses",
    label: "Extension Statuses",
    shortLabel: "Extensions",
    category: "Runtime",
    description: "Status strings contributed by Pi extensions.",
    targets: { claude: false, antigravity: false, pi: true, codex: null },
    defaultColor: "muted",
    supportsThresholds: false,
  }),
  defineSegment({
    type: "version",
    label: "CLI Version",
    shortLabel: "Version",
    category: "Runtime",
    description: "Running agent CLI version string.",
    targets: { claude: true, antigravity: true, pi: false, codex: "codex-version" },
    defaultColor: "dim",
    supportsThresholds: false,
  }),

  // Custom
  defineSegment({
    type: "clock",
    label: "Clock",
    shortLabel: "Clock",
    category: "Custom",
    description: "Local wall-clock time.",
    targets: { claude: true, antigravity: true, pi: true, codex: null },
    defaultColor: "muted",
    optionConstraints: {
      format: {
        kind: "enum",
        choices: ["24h", "12h"],
        default: "24h",
        labelKey: "inspector.opt.formatMode",
      },
    },
    supportsThresholds: false,
  }),
  defineSegment({
    type: "text",
    label: "Static Label",
    shortLabel: "Label",
    category: "Custom",
    description: "Custom static text badge or divider label.",
    targets: { claude: true, antigravity: true, pi: true, codex: null },
    defaultColor: "foreground",
    optionConstraints: {
      text: {
        kind: "text",
        default: "DEV",
        labelKey: "inspector.opt.staticText",
        inputKey: "staticText",
        placeholderKey: "input.staticText.placeholder",
      },
    },
    supportsThresholds: false,
  }),
]);

export const THRESHOLD_CONSTRAINTS = Object.freeze({
  warn: Object.freeze({ kind: "int", min: 0, max: 100, step: 5 }),
  crit: Object.freeze({ kind: "int", min: 0, max: 100, step: 5 }),
});

export const TARGET_OPTION_CONSTRAINTS = Object.freeze({
  claude: Object.freeze({
    padding: Object.freeze({ kind: "int", min: 0, max: 16, step: 1, default: 0 }),
    refreshInterval: Object.freeze({ kind: "int", min: 0, max: 3600, step: 1, default: 0 }),
    hideVimModeIndicator: Object.freeze({ kind: "bool", default: false }),
  }),
  antigravity: Object.freeze({
    enabled: Object.freeze({ kind: "bool", default: true }),
    padding: Object.freeze({ kind: "int", min: 0, max: 16, step: 1, default: 0 }),
    stackWithDefault: Object.freeze({
      kind: "bool",
      default: false,
      aliases: Object.freeze(["stack_with_default"]),
    }),
    usageIndicators: Object.freeze({
      kind: "enum_list",
      choices: Object.freeze(["context", "quota", "reset"]),
      default: Object.freeze([]),
    }),
  }),
  pi: Object.freeze({
    showExtensionStatuses: Object.freeze({ kind: "bool", default: true }),
    liveWatch: Object.freeze({ kind: "bool", default: true }),
  }),
  codex: Object.freeze({
    useColors: Object.freeze({ kind: "bool", default: true }),
    items: Object.freeze({
      kind: "string_list",
      default: Object.freeze(["model-with-reasoning", "current-dir", "thread-name"]),
    }),
  }),
});

const EMPTY_LIST = Object.freeze([]);
const SEGMENT_MAP = new Map(SEGMENT_CATALOG.map((def) => [def.type, def]));
const TARGET_MAP = new Map(TARGET_DEFINITIONS.map((def) => [def.id, def]));

const SEGMENT_OPTION_SCHEMA_MAP = new Map(
  SEGMENT_CATALOG.map((def) => [
    def.type,
    Object.freeze(
      Object.entries(def.optionConstraints || {}).map(([key, constraint]) =>
        Object.freeze({ key, ...constraint })
      )
    ),
  ])
);

export const SEGMENT_TEXT_OPTION_SPECS = Object.freeze(
  SEGMENT_CATALOG.flatMap((def) =>
    Object.entries(def.optionConstraints || {})
      .filter(([, constraint]) => constraint.kind === "text")
      .map(([optionKey, constraint]) =>
        Object.freeze({
          segmentType: def.type,
          optionKey,
          inputKey: constraint.inputKey,
          labelKey: constraint.labelKey,
          placeholderKey: constraint.placeholderKey,
          default: constraint.default,
        })
      )
  )
);

export function getSegmentDefinition(type) {
  return SEGMENT_MAP.get(type) ?? null;
}

export function getTargetDefinition(targetId) {
  return TARGET_MAP.get(targetId) ?? null;
}

export function getSegmentOptionConstraint(type, optionKey) {
  return SEGMENT_MAP.get(type)?.optionConstraints?.[optionKey] ?? null;
}

export function getSegmentOptionSchemas(type) {
  return SEGMENT_OPTION_SCHEMA_MAP.get(type) ?? EMPTY_LIST;
}

export function getTargetOptionConstraint(targetId, optionKey) {
  return TARGET_OPTION_CONSTRAINTS[targetId]?.[optionKey] ?? null;
}

export function clampIntConstraint(value, constraint) {
  if (!constraint) return Math.floor(Number(value) || 0);
  const fallback = constraint.default !== undefined ? constraint.default : constraint.min;
  if (value === null || value === undefined || value === "") return fallback;
  const n = Math.floor(Number(value));
  if (!Number.isFinite(n)) return fallback;
  return Math.max(constraint.min, Math.min(constraint.max, n));
}

export function stepIntConstraint(currentValue, deltaSteps, constraint) {
  const base = clampIntConstraint(currentValue, constraint);
  const step = constraint?.step || 1;
  return clampIntConstraint(base + deltaSteps * step, constraint);
}

function readAliasedValue(raw, base, key, aliases) {
  if (raw[key] !== undefined) return raw[key];
  if (Array.isArray(aliases)) {
    for (const alias of aliases) {
      if (raw[alias] !== undefined) return raw[alias];
    }
  }
  if (base[key] !== undefined) return base[key];
  if (Array.isArray(aliases)) {
    for (const alias of aliases) {
      if (base[alias] !== undefined) return base[alias];
    }
  }
  return undefined;
}

function normalizeUniqueStringList(rawList, validChoices = null) {
  const validSet = validChoices ? new Set(validChoices) : null;
  const seen = new Set();
  const out = [];
  for (const item of rawList) {
    if (typeof item !== "string") continue;
    const value = validSet ? item : item.trim();
    if (!value) continue;
    if (validSet && !validSet.has(value)) continue;
    if (seen.has(value)) continue;
    seen.add(value);
    out.push(value);
  }
  return out;
}

function normalizeConstraintValue(rawVal, constraint, customNormalizer = null) {
  if (constraint.kind === "int") {
    return clampIntConstraint(rawVal, constraint);
  }
  if (constraint.kind === "bool") {
    return rawVal !== undefined ? Boolean(rawVal) : Boolean(constraint.default);
  }
  if (constraint.kind === "enum") {
    return constraint.choices.includes(rawVal) ? rawVal : constraint.default;
  }
  if (constraint.kind === "enum_list") {
    return Array.isArray(rawVal)
      ? normalizeUniqueStringList(rawVal, constraint.choices)
      : [...(constraint.default || [])];
  }
  if (constraint.kind === "string_list") {
    if (Array.isArray(rawVal)) {
      return typeof customNormalizer === "function"
        ? customNormalizer(rawVal)
        : normalizeUniqueStringList(rawVal);
    }
    return [...(constraint.default || [])];
  }
  if (constraint.kind === "text") {
    if (typeof rawVal === "string") return rawVal;
    if (rawVal !== undefined && rawVal !== null) return String(rawVal);
    return String(constraint.default ?? "");
  }
  return rawVal;
}

export function normalizeTargetNative(targetId, raw = {}, base = null, options = {}) {
  const schema = TARGET_OPTION_CONSTRAINTS[targetId];
  if (!schema) return {};
  const r = raw && typeof raw === "object" ? raw : {};
  const b = base && typeof base === "object" ? base : {};
  const fieldNormalizers = options?.normalizeField && typeof options.normalizeField === "object"
    ? options.normalizeField
    : null;
  const out = {};

  for (const [key, constraint] of Object.entries(schema)) {
    const rawVal = readAliasedValue(r, b, key, constraint.aliases);
    out[key] = normalizeConstraintValue(rawVal, constraint, fieldNormalizers?.[key]);
  }
  return out;
}

export function normalizeSegmentOptions(type, rawOptions = {}) {
  const def = getSegmentDefinition(type);
  const raw = rawOptions && typeof rawOptions === "object" ? rawOptions : {};
  const merged = {
    ...(def?.defaultOptions || {}),
    ...raw,
  };
  const constraints = def?.optionConstraints;
  if (!constraints) return merged;

  for (const [key, constraint] of Object.entries(constraints)) {
    merged[key] = normalizeConstraintValue(raw[key], constraint);
  }
  return merged;
}

export function getSegmentsByCategory() {
  return SEGMENT_CATEGORIES.map((category) => ({
    category,
    segments: SEGMENT_CATALOG.filter((seg) => seg.category === category),
  }));
}

export function isSegmentSupported(type, targetId) {
  const def = getSegmentDefinition(type);
  if (!def) return false;
  if (!targetId || targetId === "shared") return true;
  if (targetId === "codex") return Boolean(def.targets.codex);
  return Boolean(def.targets[targetId]);
}
