// Isomorphic GPUI-free Status Bar Renderer (ADR 0002).
// Zero imports so buildEmbeddedRendererSource() can embed these exact constants and functions
// into the Managed Runner and Pi extension with a single source of truth.

const ANSI_ESCAPE_RE = /\x1b\]8;;[^\x07\x1b]*(?:\x07|\x1b\\)|\x1b\[[0-9;]*[A-Za-z]/g;

const EFFORT_LABEL_ALIASES = Object.freeze({
  xhigh: Object.freeze(["xhigh", "extra", "extrahigh"]),
  extra: Object.freeze(["extra", "xhigh", "extrahigh"]),
});

function normalizeEffortToken(value) {
  return String(value ?? "")
    .trim()
    .toLowerCase()
    .replace(/[-_\s]+/g, "");
}

function effortMatchesToken(candidate, effort) {
  const normEffort = normalizeEffortToken(effort);
  const normCandidate = normalizeEffortToken(candidate);
  if (!normEffort || !normCandidate) return false;
  if (normCandidate === normEffort) return true;
  const aliases = EFFORT_LABEL_ALIASES[normEffort];
  return Array.isArray(aliases) ? aliases.includes(normCandidate) : false;
}

function stripTrailingModelEffort(label, effort) {
  const raw = String(label ?? "").trim();
  if (!raw || !effort) return raw;
  const match = raw.match(/^(.*?)\s*\(([^()]+)\)\s*$/);
  if (!match) return raw;
  const prefix = match[1].trim();
  const inner = match[2];
  if (!prefix || !effortMatchesToken(inner, effort)) return raw;
  return prefix;
}

function hasTrailingModelEffort(label, effort) {
  const raw = String(label ?? "").trim();
  if (!raw || !effort) return false;
  const parenMatch = raw.match(/\(([^()]+)\)\s*$/);
  if (parenMatch && effortMatchesToken(parenMatch[1], effort)) return true;
  const slugMatch = raw.match(/[-_]([^-_]+)$/);
  if (slugMatch && effortMatchesToken(slugMatch[1], effort)) return true;
  return false;
}

export function stripAnsi(text) {
  return String(text ?? "").replace(ANSI_ESCAPE_RE, "");
}

function isCombiningCodePoint(cp) {
  return (
    (cp >= 0x0300 && cp <= 0x036f) ||
    (cp >= 0x1ab0 && cp <= 0x1aff) ||
    (cp >= 0x1dc0 && cp <= 0x1dff) ||
    (cp >= 0x20d0 && cp <= 0x20ff) ||
    (cp >= 0xfe00 && cp <= 0xfe0f) ||
    (cp >= 0xfe20 && cp <= 0xfe2f) ||
    (cp >= 0xe0100 && cp <= 0xe01ef) ||
    cp === 0x200b ||
    cp === 0x200c ||
    cp === 0x200d ||
    cp === 0xfeff
  );
}

function isSkinToneModifier(cp) {
  return cp >= 0x1f3fb && cp <= 0x1f3ff;
}

function isRegionalIndicator(cp) {
  return cp >= 0x1f1e6 && cp <= 0x1f1ff;
}

function isFullwidthCodePoint(cp) {
  if (cp < 0x1100) return false;
  return (
    cp <= 0x115f ||
    cp === 0x2329 ||
    cp === 0x232a ||
    (cp >= 0x231a && cp <= 0x231b) ||
    (cp >= 0x23e9 && cp <= 0x23f3) ||
    (cp >= 0x23f8 && cp <= 0x23fa) ||
    (cp >= 0x25fd && cp <= 0x25fe) ||
    (cp >= 0x2614 && cp <= 0x2615) ||
    (cp >= 0x2648 && cp <= 0x2653) ||
    cp === 0x267f ||
    cp === 0x2693 ||
    cp === 0x26a1 ||
    (cp >= 0x26aa && cp <= 0x26ab) ||
    (cp >= 0x26bd && cp <= 0x26be) ||
    (cp >= 0x26c4 && cp <= 0x26c5) ||
    cp === 0x26ce ||
    cp === 0x26d4 ||
    cp === 0x26ea ||
    (cp >= 0x26f2 && cp <= 0x26f3) ||
    cp === 0x26f5 ||
    cp === 0x26fa ||
    cp === 0x26fd ||
    cp === 0x2705 ||
    (cp >= 0x270a && cp <= 0x270b) ||
    cp === 0x2728 ||
    cp === 0x274c ||
    cp === 0x274e ||
    (cp >= 0x2753 && cp <= 0x2755) ||
    cp === 0x2757 ||
    (cp >= 0x2795 && cp <= 0x2797) ||
    cp === 0x27b0 ||
    cp === 0x27bf ||
    (cp >= 0x2b1b && cp <= 0x2b1c) ||
    cp === 0x2b50 ||
    cp === 0x2b55 ||
    (cp >= 0x2e80 && cp <= 0x303e) ||
    (cp >= 0x3041 && cp <= 0x33ff) ||
    (cp >= 0x3400 && cp <= 0x4dbf) ||
    (cp >= 0x4e00 && cp <= 0xa4cf) ||
    (cp >= 0xa960 && cp <= 0xa97f) ||
    (cp >= 0xac00 && cp <= 0xd7a3) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0xfe10 && cp <= 0xfe19) ||
    (cp >= 0xfe30 && cp <= 0xfe6b) ||
    (cp >= 0xff01 && cp <= 0xff60) ||
    (cp >= 0xffe0 && cp <= 0xffe6) ||
    (cp >= 0x1f004 && cp <= 0x1f0cf) ||
    (cp >= 0x1f170 && cp <= 0x1f251) ||
    (cp >= 0x1f300 && cp <= 0x1f9ff) ||
    (cp >= 0x1fa00 && cp <= 0x1faff) ||
    (cp >= 0x20000 && cp <= 0x3fffd)
  );
}

function splitClusters(str) {
  const chars = Array.from(str);
  const clusters = [];
  let i = 0;
  while (i < chars.length) {
    let cluster = chars[i];
    const firstCp = chars[i].codePointAt(0);
    i += 1;

    // Pair regional indicators (flag emojis)
    if (isRegionalIndicator(firstCp) && i < chars.length && isRegionalIndicator(chars[i].codePointAt(0))) {
      cluster += chars[i];
      i += 1;
    }

    while (i < chars.length) {
      const cp = chars[i].codePointAt(0);
      if (cp === 0x200d) {
        cluster += chars[i];
        i += 1;
        if (i < chars.length) {
          cluster += chars[i];
          i += 1;
        }
        continue;
      }
      if (isCombiningCodePoint(cp) || isSkinToneModifier(cp)) {
        cluster += chars[i];
        i += 1;
        continue;
      }
      break;
    }
    clusters.push(cluster);
  }
  return clusters;
}

function clusterWidth(cluster) {
  if (!cluster) return 0;
  const chars = Array.from(cluster);
  const firstCp = chars[0].codePointAt(0);
  if (firstCp < 0x20 || (firstCp >= 0x7f && firstCp < 0xa0)) return 0;
  if (isCombiningCodePoint(firstCp)) return 0;
  if (chars.length >= 2 && isRegionalIndicator(firstCp) && isRegionalIndicator(chars[1].codePointAt(0))) {
    return 2;
  }
  for (let i = 0; i < chars.length; i += 1) {
    const cp = chars[i].codePointAt(0);
    if (cp === 0xfe0f) return 2;
    if (isFullwidthCodePoint(cp)) return 2;
  }
  return 1;
}

export function displayWidth(text) {
  const clean = stripAnsi(text);
  let total = 0;
  for (const cluster of splitClusters(clean)) {
    total += clusterWidth(cluster);
  }
  return total;
}

export function truncateToWidth(text, maxWidth) {
  const clean = String(text ?? "");
  if (maxWidth <= 0) return "";
  if (displayWidth(clean) <= maxWidth) return clean;
  if (maxWidth === 1) return "…";
  const target = maxWidth - 1;
  let out = "";
  let used = 0;
  for (const cluster of splitClusters(clean)) {
    const w = clusterWidth(cluster);
    if (used + w > target) break;
    out += cluster;
    used += w;
  }
  return `${out}…`;
}

export function computeRowBudget(columns, options = {}) {
  const cols = Number.isFinite(Number(columns)) && Number(columns) > 0 ? Math.floor(Number(columns)) : 120;
  const padding = Math.max(0, Math.floor(Number(options.padding) || 0));
  const target = options.target || "claude";
  if (target === "claude") {
    return Math.max(10, cols - 4 - 2 * padding);
  }
  if (target === "antigravity") {
    return Math.max(10, cols);
  }
  if (target === "pi") {
    return Math.max(1, cols - 2 * padding);
  }
  return Math.max(10, cols - 2 * padding);
}

export function normalizeClaudePayload(raw, gitExtra = null) {
  const data = raw && typeof raw === "object" ? raw : {};

  let modelId = "";
  let modelDisplay = "";
  if (typeof data.model === "string") {
    modelId = data.model;
    modelDisplay = data.model;
  } else if (data.model && typeof data.model === "object") {
    modelId = String(data.model.id ?? "");
    modelDisplay = String(data.model.display_name ?? data.model.name ?? modelId);
  }

  const cwd = String(data.workspace?.current_dir ?? data.cwd ?? "");
  const projectDir = String(data.workspace?.project_dir ?? "");

  const costObj = data.cost && typeof data.cost === "object" ? data.cost : {};
  const costUsd = typeof costObj.total_cost_usd === "number" && Number.isFinite(costObj.total_cost_usd)
    ? costObj.total_cost_usd
    : null;
  const durationMs = typeof costObj.total_duration_ms === "number" && Number.isFinite(costObj.total_duration_ms)
    ? costObj.total_duration_ms
    : null;
  const apiDurationMs = typeof costObj.total_api_duration_ms === "number" && Number.isFinite(costObj.total_api_duration_ms)
    ? costObj.total_api_duration_ms
    : null;
  const linesAdded = typeof costObj.total_lines_added === "number" && Number.isFinite(costObj.total_lines_added)
    ? costObj.total_lines_added
    : null;
  const linesRemoved = typeof costObj.total_lines_removed === "number" && Number.isFinite(costObj.total_lines_removed)
    ? costObj.total_lines_removed
    : null;

  const cw = data.context_window && typeof data.context_window === "object" ? data.context_window : {};
  const cur = cw.current_usage && typeof cw.current_usage === "object" ? cw.current_usage : {};
  const contextWindowSize = typeof cw.context_window_size === "number" && cw.context_window_size > 0
    ? cw.context_window_size
    : null;

  let contextUsedPct = typeof cw.used_percentage === "number" && Number.isFinite(cw.used_percentage)
    ? cw.used_percentage
    : null;
  if (contextUsedPct === null && contextWindowSize) {
    const curTotal =
      (Number(cur.input_tokens) || 0) +
      (Number(cur.cache_creation_input_tokens) || 0) +
      (Number(cur.cache_read_input_tokens) || 0);
    if (curTotal > 0) {
      contextUsedPct = Math.min(100, Math.max(0, (curTotal / contextWindowSize) * 100));
    }
  }
  const contextRemainingPct = typeof cw.remaining_percentage === "number" && Number.isFinite(cw.remaining_percentage)
    ? cw.remaining_percentage
    : (contextUsedPct !== null ? Math.max(0, 100 - contextUsedPct) : null);

  const inputTokens = typeof cw.total_input_tokens === "number" && Number.isFinite(cw.total_input_tokens)
    ? cw.total_input_tokens
    : (typeof cur.input_tokens === "number" ? cur.input_tokens : null);
  const outputTokens = typeof cw.total_output_tokens === "number" && Number.isFinite(cw.total_output_tokens)
    ? cw.total_output_tokens
    : (typeof cur.output_tokens === "number" ? cur.output_tokens : null);

  let promptCacheHitPct = null;
  if (typeof data.prompt_cache?.hit_ratio === "number" && Number.isFinite(data.prompt_cache.hit_ratio)) {
    const ratio = data.prompt_cache.hit_ratio;
    const pct = ratio <= 1 ? ratio * 100 : ratio;
    promptCacheHitPct = Math.round(Math.min(100, Math.max(0, pct)));
  } else {
    const cacheRead = Number(cur.cache_read_input_tokens) || 0;
    const cacheCreate = Number(cur.cache_creation_input_tokens) || 0;
    const curInput = Number(cur.input_tokens) || 0;
    const cacheDenom = cacheRead + cacheCreate + curInput;
    promptCacheHitPct = cacheDenom > 0 && cacheRead > 0 ? Math.round((cacheRead / cacheDenom) * 100) : null;
  }

  const rateLimits = data.rate_limits && typeof data.rate_limits === "object" ? data.rate_limits : {};
  const rate5hUsed = typeof rateLimits.five_hour?.used_percentage === "number" && Number.isFinite(rateLimits.five_hour.used_percentage)
    ? Math.min(100, Math.max(0, rateLimits.five_hour.used_percentage))
    : null;
  const rate5h = rate5hUsed !== null
    ? {
        usedPct: rate5hUsed,
        resetsAt: rateLimits.five_hour?.resets_at ?? null,
        resetInSeconds: typeof rateLimits.five_hour?.reset_in_seconds === "number" ? rateLimits.five_hour.reset_in_seconds : null,
      }
    : null;
  const rate7dUsed = typeof rateLimits.seven_day?.used_percentage === "number" && Number.isFinite(rateLimits.seven_day.used_percentage)
    ? Math.min(100, Math.max(0, rateLimits.seven_day.used_percentage))
    : null;
  const rate7d = rate7dUsed !== null
    ? {
        usedPct: rate7dUsed,
        resetsAt: rateLimits.seven_day?.resets_at ?? null,
        resetInSeconds: typeof rateLimits.seven_day?.reset_in_seconds === "number" ? rateLimits.seven_day.reset_in_seconds : null,
      }
    : null;

  const gitSource = gitExtra || (data.git && typeof data.git === "object" ? data.git : null);
  const gitBranch = String(gitSource?.branch ?? data.worktree?.branch ?? "");
  const gitDirty = Boolean(gitSource?.dirty);

  let worktreeName = String(data.worktree?.name ?? "").trim();
  if (!worktreeName && typeof data.workspace?.git_worktree === "string" && data.workspace.git_worktree.trim()) {
    const rawWt = data.workspace.git_worktree.trim().replace(/[\\/]+$/, "");
    const wtParts = rawWt.split(/[\\/]/).filter(Boolean);
    worktreeName = wtParts.length > 0 ? wtParts[wtParts.length - 1] : rawWt;
  }
  const prNumber = data.pr?.number != null ? String(data.pr.number) : "";
  const prUrl = typeof data.pr?.url === "string" ? data.pr.url : "";
  const prKind = typeof data.pr?.kind === "string" ? data.pr.kind.trim().toLowerCase() : "";
  const prReviewState = typeof data.pr?.review_state === "string" ? data.pr.review_state.trim() : "";

  const vimMode = String(data.vim?.mode ?? "");
  let effort = "";
  if (data.effort && typeof data.effort === "object") {
    effort = String(data.effort.level ?? "");
  } else if (data.effort !== null && data.effort !== undefined) {
    effort = String(data.effort);
  } else if (data.reasoning_effort !== null && data.reasoning_effort !== undefined) {
    effort = String(data.reasoning_effort);
  }
  const fastMode = Boolean(data.fast_mode);
  const sessionName = String(data.session_name ?? data.session_title ?? "");
  const version = String(data.version ?? "");

  return {
    modelId,
    modelDisplay,
    effort,
    fastMode,
    cwd,
    projectDir,
    gitBranch,
    gitDirty,
    worktreeName,
    prNumber,
    prUrl,
    prKind,
    prReviewState,
    contextUsedPct,
    contextRemainingPct,
    inputTokens,
    outputTokens,
    costUsd,
    linesAdded,
    linesRemoved,
    durationMs,
    apiDurationMs,
    rate5h,
    rate7d,
    promptCacheHitPct,
    vimMode,
    sessionName,
    version,
    extensionStatuses: [],
  };
}

export function normalizePiState(ctx, footerData = null, pi = null, runtimeState = null) {
  const safeCtx = ctx && typeof ctx === "object" ? ctx : {};
  const safeFooter = footerData && typeof footerData === "object" ? footerData : {};
  const safeRuntime = runtimeState && typeof runtimeState === "object" ? runtimeState : null;

  let modelId = "";
  let modelDisplay = "";
  if (typeof safeCtx.model === "string") {
    modelId = safeCtx.model;
    modelDisplay = safeCtx.model;
  } else if (safeCtx.model && typeof safeCtx.model === "object") {
    modelId = String(safeCtx.model.id ?? "");
    modelDisplay = String(safeCtx.model.displayName ?? safeCtx.model.display_name ?? safeCtx.model.name ?? modelId);
  }

  let rawThinking = "";
  try {
    if (typeof pi?.getThinkingLevel === "function") rawThinking = String(pi.getThinkingLevel() ?? "");
    else if (typeof safeCtx.getThinkingLevel === "function") rawThinking = String(safeCtx.getThinkingLevel() ?? "");
    else if (typeof safeCtx.thinkingLevel === "string") rawThinking = safeCtx.thinkingLevel;
  } catch {
    rawThinking = "";
  }
  const effortLower = rawThinking.trim().toLowerCase();
  const modelSupportsReasoning = !(safeCtx.model && typeof safeCtx.model === "object" && safeCtx.model.reasoning === false);
  const effort = !modelSupportsReasoning || effortLower === "off" || effortLower === "none" ? "" : rawThinking.trim();

  let isIdle = true;
  try {
    if (safeRuntime && typeof safeRuntime.isIdle === "boolean") {
      isIdle = safeRuntime.isIdle;
    } else if (typeof safeCtx.isIdle === "function") {
      isIdle = Boolean(safeCtx.isIdle());
    } else if (typeof safeCtx.isIdle === "boolean") {
      isIdle = safeCtx.isIdle;
    }
  } catch {
    isIdle = true;
  }

  let hasPendingMessages = false;
  try {
    if (safeRuntime && typeof safeRuntime.hasPendingMessages === "boolean") {
      hasPendingMessages = safeRuntime.hasPendingMessages;
    } else if (typeof safeCtx.hasPendingMessages === "function") {
      hasPendingMessages = Boolean(safeCtx.hasPendingMessages());
    } else if (typeof safeCtx.hasPendingMessages === "boolean") {
      hasPendingMessages = safeCtx.hasPendingMessages;
    }
  } catch {
    hasPendingMessages = false;
  }
  const agentState = !isIdle ? "working" : (hasPendingMessages ? "queued" : "idle");

  let cwd = "";
  try {
    cwd = String(safeCtx.cwd ?? safeCtx.sessionManager?.getCwd?.() ?? "");
  } catch {
    cwd = String(safeCtx.cwd ?? "");
  }

  let rawBranch = null;
  try {
    rawBranch = typeof safeFooter.getGitBranch === "function" ? safeFooter.getGitBranch() : null;
  } catch {
    rawBranch = null;
  }
  let gitBranch = "";
  let gitDirty = false;
  if (typeof rawBranch === "string") {
    const trimmed = rawBranch.trim();
    if (trimmed.endsWith("*")) {
      gitBranch = trimmed.slice(0, -1).trim();
      gitDirty = true;
    } else {
      gitBranch = trimmed;
    }
  } else if (rawBranch && typeof rawBranch === "object") {
    gitBranch = String(rawBranch.branch ?? "");
    gitDirty = Boolean(rawBranch.dirty);
  } else if (safeCtx.git && typeof safeCtx.git === "object") {
    gitBranch = String(safeCtx.git.branch ?? "");
    gitDirty = Boolean(safeCtx.git.dirty);
  }

  let entries = [];
  try {
    if (typeof safeCtx.sessionManager?.getEntries === "function") {
      const res = safeCtx.sessionManager.getEntries();
      if (Array.isArray(res)) entries = res;
    } else if (typeof safeCtx.sessionManager?.getBranch === "function") {
      const res = safeCtx.sessionManager.getBranch();
      if (Array.isArray(res)) entries = res;
    }
  } catch {
    entries = [];
  }

  let hasUsage = false;
  let totalInput = 0;
  let totalOutput = 0;
  let totalCacheRead = 0;
  let totalCacheWrite = 0;
  let totalCost = 0;
  let hasCost = false;

  for (const entry of entries) {
    if (!entry || typeof entry !== "object") continue;
    let u = null;
    if (entry.type === "usage") {
      u = entry.usage && typeof entry.usage === "object" ? entry.usage : entry;
    } else if (entry.type === "branch_summary" || entry.type === "compaction") {
      u = entry.usage && typeof entry.usage === "object" ? entry.usage : null;
    } else {
      const msg = entry.type === "message" ? entry.message : entry;
      if (msg && (msg.role === "assistant" || msg.role === "toolResult") && msg.usage && typeof msg.usage === "object") {
        u = msg.usage;
      }
    }
    if (!u || typeof u !== "object") continue;
    hasUsage = true;
    totalInput += Number(u.input ?? u.inputTokens ?? u.input_tokens) || 0;
    totalOutput += Number(u.output ?? u.outputTokens ?? u.output_tokens) || 0;
    totalCacheRead += Number(u.cacheRead ?? u.cache_read ?? u.cacheReadTokens ?? u.cache_read_input_tokens) || 0;
    totalCacheWrite += Number(u.cacheWrite ?? u.cache_write ?? u.cacheWriteTokens ?? u.cache_creation_input_tokens) || 0;
    if (typeof u.cost === "number" && Number.isFinite(u.cost)) {
      totalCost += u.cost;
      hasCost = true;
    } else if (u.cost && typeof u.cost.total === "number" && Number.isFinite(u.cost.total)) {
      totalCost += u.cost.total;
      hasCost = true;
    }
  }

  const inputTokens = hasUsage ? totalInput : null;
  const outputTokens = hasUsage ? totalOutput : null;
  const costUsd = hasCost ? totalCost : null;
  const cacheDenom = totalInput + totalCacheRead + totalCacheWrite;
  const promptCacheHitPct = hasUsage && cacheDenom > 0 && totalCacheRead > 0
    ? Math.round((totalCacheRead / cacheDenom) * 100)
    : null;

  let contextUsedPct = null;
  try {
    const ctxUsage = typeof safeCtx.getContextUsage === "function" ? safeCtx.getContextUsage() : null;
    if (ctxUsage && typeof ctxUsage === "object") {
      if (typeof ctxUsage.percent === "number" && Number.isFinite(ctxUsage.percent)) {
        contextUsedPct = Math.min(100, Math.max(0, ctxUsage.percent));
      } else if (
        typeof ctxUsage.tokens === "number" &&
        Number.isFinite(ctxUsage.tokens) &&
        typeof ctxUsage.contextWindow === "number" &&
        ctxUsage.contextWindow > 0
      ) {
        contextUsedPct = Math.min(100, Math.max(0, (ctxUsage.tokens / ctxUsage.contextWindow) * 100));
      }
    }
  } catch {
    contextUsedPct = null;
  }
  const contextRemainingPct = contextUsedPct !== null ? Math.max(0, 100 - contextUsedPct) : null;

  let sessionName = "";
  try {
    sessionName = String(
      safeCtx.sessionManager?.getSessionName?.() ??
      safeCtx.sessionName ??
      safeCtx.session_name ??
      ""
    );
  } catch {
    sessionName = "";
  }

  const extensionStatuses = [];
  try {
    const rawExt = typeof safeFooter.getExtensionStatuses === "function"
      ? safeFooter.getExtensionStatuses()
      : null;
    let rawEntries = [];
    if (
      rawExt instanceof Map ||
      (rawExt && typeof rawExt.entries === "function" && typeof rawExt.get === "function")
    ) {
      rawEntries = Array.from(rawExt.entries()).sort(([a], [b]) => String(a).localeCompare(String(b)));
    } else if (Array.isArray(rawExt)) {
      rawEntries = rawExt.map((val, idx) => [String(idx), val]);
    } else if (rawExt && typeof rawExt === "object") {
      rawEntries = Object.entries(rawExt).sort(([a], [b]) => String(a).localeCompare(String(b)));
    }
    for (const [, val] of rawEntries) {
      const cleaned = stripAnsi(String(val ?? "")).replace(/[\r\n]+/g, " ").trim();
      if (cleaned) extensionStatuses.push(cleaned);
    }
  } catch {
    // Ignore malformed extension statuses map
  }

  return {
    modelId,
    modelDisplay,
    effort,
    fastMode: false,
    cwd,
    projectDir: "",
    gitBranch,
    gitDirty,
    worktreeName: "",
    prNumber: "",
    prUrl: "",
    prKind: "",
    prReviewState: "",
    contextUsedPct,
    contextRemainingPct,
    inputTokens,
    outputTokens,
    costUsd,
    linesAdded: null,
    linesRemoved: null,
    durationMs: null,
    apiDurationMs: null,
    rate5h: null,
    rate7d: null,
    promptCacheHitPct,
    agentState,
    vimMode: "",
    sessionName,
    version: "",
    extensionStatuses,
  };
}

function formatResetSeconds(seconds) {
  if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds < 0) return "";
  const total = Math.floor(seconds);
  if (total >= 86400) {
    const d = Math.floor(total / 86400);
    const h = Math.floor((total % 86400) / 3600);
    return h > 0 ? `${d}d${h}h` : `${d}d`;
  }
  if (total >= 3600) {
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    return m > 0 ? `${h}h${m}m` : `${h}h`;
  }
  if (total >= 60) {
    return `${Math.floor(total / 60)}m`;
  }
  return `${total}s`;
}

function extractAntigravityQuota(quotaObj, modelId, modelDisplay) {
  const empty = {
    rate5h: null,
    rate7d: null,
    quota: null,
    quotaUsedPct: null,
    quotaRemainingPct: null,
    quotaReset: "",
  };
  if (!quotaObj || typeof quotaObj !== "object" || Array.isArray(quotaObj)) return empty;

  // Legacy flat quota object (backward compatibility for custom payloads/tests)
  const hasFlatFields =
    typeof quotaObj.used_percentage === "number" ||
    typeof quotaObj.used_fraction === "number" ||
    typeof quotaObj.remaining_percentage === "number" ||
    typeof quotaObj.remaining_fraction === "number";
  if (hasFlatFields) {
    let quotaUsedPct = null;
    let quotaRemainingPct = null;
    if (typeof quotaObj.used_percentage === "number" && Number.isFinite(quotaObj.used_percentage)) {
      quotaUsedPct = Math.min(100, Math.max(0, quotaObj.used_percentage));
    } else if (typeof quotaObj.used_fraction === "number" && Number.isFinite(quotaObj.used_fraction)) {
      quotaUsedPct = Math.round(Math.min(1, Math.max(0, quotaObj.used_fraction)) * 1000) / 10;
    }
    if (typeof quotaObj.remaining_percentage === "number" && Number.isFinite(quotaObj.remaining_percentage)) {
      quotaRemainingPct = Math.min(100, Math.max(0, quotaObj.remaining_percentage));
      if (quotaUsedPct === null) quotaUsedPct = Math.round(Math.max(0, 100 - quotaRemainingPct) * 10) / 10;
    } else if (typeof quotaObj.remaining_fraction === "number" && Number.isFinite(quotaObj.remaining_fraction)) {
      const remFrac = Math.min(1, Math.max(0, quotaObj.remaining_fraction));
      quotaRemainingPct = Math.round(remFrac * 1000) / 10;
      if (quotaUsedPct === null) quotaUsedPct = Math.round((1 - remFrac) * 1000) / 10;
    } else if (quotaUsedPct !== null) {
      quotaRemainingPct = Math.round(Math.max(0, 100 - quotaUsedPct) * 10) / 10;
    }
    const resetInSeconds = typeof quotaObj.reset_in_seconds === "number" && Number.isFinite(quotaObj.reset_in_seconds)
      ? Math.max(0, Math.floor(quotaObj.reset_in_seconds))
      : null;
    const resetsAt = String(quotaObj.reset_time ?? quotaObj.reset_at ?? quotaObj.resets_at ?? quotaObj.reset_in ?? "");
    const quotaReset = resetsAt || (resetInSeconds !== null ? formatResetSeconds(resetInSeconds) : "");
    return {
      rate5h: null,
      rate7d: null,
      quota: quotaUsedPct !== null
        ? { usedPct: quotaUsedPct, remainingPct: quotaRemainingPct, resetsAt: resetsAt || null, resetInSeconds, bucketId: null }
        : null,
      quotaUsedPct,
      quotaRemainingPct,
      quotaReset,
    };
  }

  // Real Antigravity CLI v1.5.28 map[string]StatusLineQuotaBucket
  const parsedBuckets = [];
  for (const [key, bucket] of Object.entries(quotaObj)) {
    if (!bucket || typeof bucket !== "object" || Array.isArray(bucket)) continue;
    if (bucket.disabled === true) continue;
    let usedPct = null;
    let remainingPct = null;
    if (typeof bucket.remaining_fraction === "number" && Number.isFinite(bucket.remaining_fraction)) {
      const remFrac = Math.min(1, Math.max(0, bucket.remaining_fraction));
      remainingPct = Math.round(remFrac * 1000) / 10;
      usedPct = Math.round((1 - remFrac) * 1000) / 10;
    } else if (typeof bucket.remaining_percentage === "number" && Number.isFinite(bucket.remaining_percentage)) {
      remainingPct = Math.min(100, Math.max(0, bucket.remaining_percentage));
      usedPct = Math.round(Math.max(0, 100 - remainingPct) * 10) / 10;
    } else if (typeof bucket.used_percentage === "number" && Number.isFinite(bucket.used_percentage)) {
      usedPct = Math.min(100, Math.max(0, bucket.used_percentage));
      remainingPct = Math.round(Math.max(0, 100 - usedPct) * 10) / 10;
    } else if (typeof bucket.used_fraction === "number" && Number.isFinite(bucket.used_fraction)) {
      const usedFrac = Math.min(1, Math.max(0, bucket.used_fraction));
      usedPct = Math.round(usedFrac * 1000) / 10;
      remainingPct = Math.round((1 - usedFrac) * 1000) / 10;
    }
    if (usedPct === null) continue;
    const resetInSeconds = typeof bucket.reset_in_seconds === "number" && Number.isFinite(bucket.reset_in_seconds) && bucket.reset_in_seconds >= 0
      ? Math.floor(bucket.reset_in_seconds)
      : null;
    const resetsAt = String(bucket.reset_time ?? bucket.reset_at ?? bucket.resets_at ?? bucket.reset_in ?? "");
    const resetLabel = resetInSeconds !== null ? formatResetSeconds(resetInSeconds) : resetsAt;
    parsedBuckets.push({
      key,
      usedPct,
      remainingPct,
      resetsAt: resetsAt || null,
      resetInSeconds,
      resetLabel,
    });
  }

  if (parsedBuckets.length === 0) return empty;

  const modelHint = `${modelId || ""} ${modelDisplay || ""}`.trim();
  const preferGemini = !modelHint || /gemini/i.test(modelHint);
  const familyRe = preferGemini ? /^gemini(?:[-_]|$)/i : /^3p(?:[-_]|$)/i;

  const is5h = (b) =>
    /-5h$/i.test(b.key) ||
    /5h/i.test(b.key) ||
    (!/-weekly$/i.test(b.key) && !/7d|week/i.test(b.key) && b.resetInSeconds !== null && b.resetInSeconds <= 86400);
  const is7d = (b) =>
    /-weekly$/i.test(b.key) ||
    /7d|week/i.test(b.key) ||
    (!/-5h$/i.test(b.key) && !/5h/i.test(b.key) && b.resetInSeconds !== null && b.resetInSeconds > 86400);

  const pickPreferred = (list) => list.find((b) => familyRe.test(b.key)) || list[0] || null;
  const bucket5h = pickPreferred(parsedBuckets.filter(is5h));
  const bucket7d = pickPreferred(parsedBuckets.filter(is7d));

  const familyBuckets = parsedBuckets.filter((b) => familyRe.test(b.key));
  const pool = familyBuckets.length > 0 ? familyBuckets : parsedBuckets;
  const lowestRemaining = pool.reduce((best, cur) => (cur.remainingPct < best.remainingPct ? cur : best), pool[0]);
  const primary = bucket5h || lowestRemaining;

  return {
    rate5h: bucket5h
      ? { usedPct: bucket5h.usedPct, resetsAt: bucket5h.resetsAt, resetInSeconds: bucket5h.resetInSeconds }
      : null,
    rate7d: bucket7d
      ? { usedPct: bucket7d.usedPct, resetsAt: bucket7d.resetsAt, resetInSeconds: bucket7d.resetInSeconds }
      : null,
    quota: primary
      ? {
          usedPct: primary.usedPct,
          remainingPct: primary.remainingPct,
          resetsAt: primary.resetsAt,
          resetInSeconds: primary.resetInSeconds,
          bucketId: primary.key,
        }
      : null,
    quotaUsedPct: primary ? primary.usedPct : null,
    quotaRemainingPct: primary ? primary.remainingPct : null,
    quotaReset: primary ? primary.resetLabel : "",
  };
}

export function normalizeAntigravityPayload(raw, gitExtra = null) {
  const data = raw && typeof raw === "object" ? raw : {};

  let modelId = "";
  let modelDisplay = "";
  let modelEffort = "";
  if (typeof data.model === "string") {
    modelId = data.model;
    modelDisplay = data.model;
  } else if (data.model && typeof data.model === "object") {
    modelId = String(data.model.id ?? "");
    modelDisplay = String(data.model.display_name ?? data.model.name ?? modelId);
    modelEffort = String(data.model.effort ?? "");
  }

  const cwd = String(data.workspace?.current_dir ?? data.cwd ?? "");
  const projectDir = String(data.workspace?.project_dir ?? "");

  const costObj = data.cost && typeof data.cost === "object" ? data.cost : {};
  const costUsd = typeof costObj.total_usd === "number" && Number.isFinite(costObj.total_usd)
    ? costObj.total_usd
    : (typeof costObj.total_cost_usd === "number" && Number.isFinite(costObj.total_cost_usd)
        ? costObj.total_cost_usd
        : null);
  const subagentCostUsd = typeof costObj.subagent_usd === "number" && Number.isFinite(costObj.subagent_usd)
    ? costObj.subagent_usd
    : null;
  const costEstimated = Boolean(costObj.estimated);

  const cw = data.context_window && typeof data.context_window === "object" ? data.context_window : {};
  const cur = cw.current_usage && typeof cw.current_usage === "object" ? cw.current_usage : {};
  const contextWindowSize = typeof cw.context_window_size === "number" && cw.context_window_size > 0
    ? cw.context_window_size
    : null;

  let contextUsedPct = typeof cw.used_percentage === "number" && Number.isFinite(cw.used_percentage)
    ? cw.used_percentage
    : null;
  if (contextUsedPct === null && contextWindowSize) {
    const curTotal =
      (Number(cur.input_tokens) || 0) +
      (Number(cur.cache_creation_input_tokens) || 0) +
      (Number(cur.cache_read_input_tokens) || 0);
    if (curTotal > 0) {
      contextUsedPct = Math.min(100, Math.max(0, (curTotal / contextWindowSize) * 100));
    }
  }
  const contextRemainingPct = typeof cw.remaining_percentage === "number" && Number.isFinite(cw.remaining_percentage)
    ? cw.remaining_percentage
    : (contextUsedPct !== null ? Math.max(0, 100 - contextUsedPct) : null);

  const inputTokens = typeof cw.total_input_tokens === "number" && Number.isFinite(cw.total_input_tokens)
    ? cw.total_input_tokens
    : (typeof cur.input_tokens === "number" ? cur.input_tokens : null);
  const outputTokens = typeof cw.total_output_tokens === "number" && Number.isFinite(cw.total_output_tokens)
    ? cw.total_output_tokens
    : (typeof cur.output_tokens === "number" ? cur.output_tokens : null);

  const cacheRead = Number(cur.cache_read_input_tokens) || 0;
  const cacheCreate = Number(cur.cache_creation_input_tokens) || 0;
  const curInput = Number(cur.input_tokens) || 0;
  const cacheDenom = cacheRead + cacheCreate + curInput;
  const promptCacheHitPct = cacheDenom > 0 && cacheRead > 0 ? Math.round((cacheRead / cacheDenom) * 100) : null;

  const quotaInfo = extractAntigravityQuota(data.quota, modelId, modelDisplay);

  const vcsObj = data.vcs && typeof data.vcs === "object" ? data.vcs : null;
  const gitSource = gitExtra || (data.git && typeof data.git === "object" ? data.git : vcsObj);
  const gitBranch = String(gitSource?.branch ?? "");
  const gitDirty = Boolean(gitSource?.dirty);
  const vcsType = String(vcsObj?.type ?? "");

  const subagentsList = Array.isArray(data.subagents) ? data.subagents : [];
  const terminalStatuses = new Set(["done", "completed", "stopped", "killed", "failed", "idle"]);
  let subagentsActive = 0;
  for (const item of subagentsList) {
    if (!item || typeof item !== "object") {
      subagentsActive += 1;
      continue;
    }
    const st = String(item.status ?? item.state ?? "").toLowerCase();
    if (!st || !terminalStatuses.has(st)) subagentsActive += 1;
  }

  const taskCount = typeof data.task_count === "number" && Number.isFinite(data.task_count)
    ? Math.max(0, Math.floor(data.task_count))
    : null;
  const artifactCount = typeof data.artifact_count === "number" && Number.isFinite(data.artifact_count)
    ? Math.max(0, Math.floor(data.artifact_count))
    : null;
  const pendingInputCount = typeof data.pending_input_count === "number" && Number.isFinite(data.pending_input_count)
    ? Math.max(0, Math.floor(data.pending_input_count))
    : 0;
  const terminalWidth = typeof data.terminal_width === "number" && Number.isFinite(data.terminal_width) && data.terminal_width > 0
    ? Math.floor(data.terminal_width)
    : null;

  const sandboxObj = data.sandbox && typeof data.sandbox === "object" ? data.sandbox : null;
  const sandboxEnabled = typeof data.sandbox === "boolean"
    ? data.sandbox
    : Boolean(sandboxObj && sandboxObj.enabled);
  const sandboxAllowNetwork = sandboxObj && typeof sandboxObj.allow_network === "boolean"
    ? sandboxObj.allow_network
    : null;
  const sandboxMode = sandboxObj && typeof sandboxObj.mode === "string"
    ? sandboxObj.mode
    : "";

  let effort = "";
  if (data.effort && typeof data.effort === "object") {
    effort = String(data.effort.level ?? "");
  } else if (data.effort !== null && data.effort !== undefined) {
    effort = String(data.effort);
  } else if (data.reasoning_effort !== null && data.reasoning_effort !== undefined) {
    effort = String(data.reasoning_effort);
  } else {
    effort = modelEffort;
  }

  modelDisplay = stripTrailingModelEffort(modelDisplay, effort);

  return {
    modelId,
    modelDisplay,
    effort,
    fastMode: false,
    cwd,
    projectDir,
    gitBranch,
    gitDirty,
    vcsType,
    worktreeName: "",
    prNumber: "",
    prUrl: "",
    prKind: "",
    prReviewState: "",
    contextUsedPct,
    contextRemainingPct,
    inputTokens,
    outputTokens,
    exceeds200k: Boolean(data.exceeds_200k_tokens),
    costUsd,
    subagentCostUsd,
    costEstimated,
    linesAdded: null,
    linesRemoved: null,
    durationMs: null,
    apiDurationMs: null,
    rate5h: quotaInfo.rate5h,
    rate7d: quotaInfo.rate7d,
    promptCacheHitPct,
    quota: quotaInfo.quota,
    quotaUsedPct: quotaInfo.quotaUsedPct,
    quotaRemainingPct: quotaInfo.quotaRemainingPct,
    quotaReset: quotaInfo.quotaReset,
    agentName: String(data.agent?.name ?? ""),
    agentState: String(data.agent_state ?? ""),
    cycleMode: String(data.cycle_mode ?? ""),
    sandboxEnabled,
    sandboxAllowNetwork,
    sandboxMode,
    subagentsTotal: subagentsList.length,
    subagentsActive,
    taskCount,
    artifactCount,
    planTier: String(data.plan_tier ?? ""),
    pendingInputCount,
    toolConfirmationPending: Boolean(data.tool_confirmation_pending),
    terminalWidth,
    vimMode: String(data.vim?.mode ?? ""),
    sessionName: String(data.conversation_title ?? data.session_name ?? data.session_title ?? ""),
    conversationId: String(data.conversation_id ?? data.session_id ?? ""),
    version: String(data.version ?? ""),
  };
}

export function normalizePayload(target, raw, gitExtra = null) {
  if (target === "antigravity") {
    return normalizeAntigravityPayload(raw, gitExtra);
  }
  return normalizeClaudePayload(raw, gitExtra);
}

export function formatCompactNumber(n) {
  if (n === null || n === undefined || !Number.isFinite(n)) return "";
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(n >= 100_000 ? 0 : 1)}k`;
  return String(Math.round(n));
}

function formatDuration(ms) {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return "";
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  if (h > 0) return `${h}h${m}m`;
  if (m > 0) return `${m}m${s}s`;
  return `${s}s`;
}

function formatPath(cwd, mode) {
  if (!cwd) return "";
  const raw = String(cwd);
  let clean;
  if (/^[A-Za-z]:[\\/]+$/.test(raw)) {
    clean = raw.slice(0, 3);
  } else if (/^\/+$/.test(raw)) {
    clean = "/";
  } else {
    clean = raw.replace(/[\\/]+$/, "") || "/";
  }
  if (mode === "full") return clean;
  const parts = clean.split(/[\\/]/).filter(Boolean);
  if (parts.length === 0) return "/";
  if (mode === "short") {
    if (parts.length <= 2) return parts.join("/");
    return `…/${parts.slice(-2).join("/")}`;
  }
  return parts[parts.length - 1];
}

function renderProgressBar(pct, width, barStyle) {
  const clamped = Math.max(0, Math.min(100, Number(pct) || 0));
  if (barStyle === "percent") return "";
  const w = Math.max(4, Math.min(24, Math.floor(Number(width) || 10)));
  const filled = Math.round((clamped / 100) * w);
  const empty = w - filled;
  switch (barStyle) {
    case "dots":
      return `${"●".repeat(filled)}${"○".repeat(empty)}`;
    case "bars":
      return `${"▮".repeat(filled)}${"▯".repeat(empty)}`;
    case "ascii":
      return `[${"#".repeat(filled)}${"-".repeat(empty)}]`;
    case "slim":
      return `${"━".repeat(filled)}${"─".repeat(empty)}`;
    case "blocks":
    default:
      return `${"█".repeat(filled)}${"░".repeat(empty)}`;
  }
}

function formatClock(now, format) {
  const d =
    now instanceof Date ||
    (now && typeof now.getHours === "function" && typeof now.getMinutes === "function")
      ? now
      : new Date();
  const h24 = d.getHours();
  const m = String(d.getMinutes()).padStart(2, "0");
  if (format === "12h") {
    const suffix = h24 >= 12 ? "PM" : "AM";
    const h12 = h24 % 12 || 12;
    return `${h12}:${m} ${suffix}`;
  }
  return `${String(h24).padStart(2, "0")}:${m}`;
}

function resolveThresholdColor(value, thresholds, baseColor) {
  if (value === null || value === undefined || !Number.isFinite(value) || !thresholds) {
    return { fg: baseColor, boldOverride: false, triggered: false };
  }
  if (typeof thresholds.crit === "number" && value >= thresholds.crit) {
    return { fg: "ansi1", boldOverride: true, triggered: true };
  }
  if (typeof thresholds.warn === "number" && value >= thresholds.warn) {
    return { fg: "ansi3", boldOverride: false, triggered: true };
  }
  return { fg: baseColor, boldOverride: false, triggered: false };
}

function rateUsedPct(rate) {
  if (typeof rate === "number" && Number.isFinite(rate)) return rate;
  if (rate && typeof rate === "object" && typeof rate.usedPct === "number" && Number.isFinite(rate.usedPct)) {
    return rate.usedPct;
  }
  return null;
}

export function formatSegment(segment, state, profile, context = {}) {
  if (!segment || segment.enabled === false) return null;
  const opts = segment.options || {};
  const barStyle = profile?.barStyle || "blocks";
  let text = "";
  let metricValue = null;
  let link = null;

  switch (segment.type) {
    case "model": {
      let base = state.modelDisplay || state.modelId || "";
      if (opts.format === "id" && state.modelId) {
        base = state.modelId;
      } else {
        base = stripTrailingModelEffort(base, state.effort);
        if (opts.format === "short" && base) base = base.split(" ")[0];
      }
      if (base && opts.showEffort !== false && state.effort && !hasTrailingModelEffort(base, state.effort)) {
        text = `${base} (${state.effort})`;
      } else {
        text = base;
      }
      break;
    }
    case "effort": {
      if (state.effort) {
        text = opts.format === "badge" ? `[${state.effort}]` : state.effort;
      }
      break;
    }
    case "fast_mode": {
      if (state.fastMode) text = opts.label || "FAST";
      break;
    }
    case "cwd": {
      text = formatPath(state.cwd, opts.mode || "basename");
      break;
    }
    case "git_branch": {
      if (state.gitBranch) {
        const dirty = opts.showDirty !== false && state.gitDirty ? "*" : "";
        text = `${state.gitBranch}${dirty}`;
      }
      break;
    }
    case "worktree": {
      if (state.worktreeName) text = `wt:${state.worktreeName}`;
      break;
    }
    case "pr": {
      if (state.prNumber) {
        const prefix = state.prKind === "mr" ? "MR" : "PR";
        text = `${prefix} #${state.prNumber}`;
        if (opts.hyperlink !== false && state.prUrl) link = state.prUrl;
      }
      break;
    }
    case "context_bar": {
      const mode = opts.mode || "used";
      const pct = mode === "remaining" ? state.contextRemainingPct : state.contextUsedPct;
      if (pct !== null && pct !== undefined) {
        metricValue = state.contextUsedPct;
        const bar = renderProgressBar(pct, opts.width || 10, barStyle);
        const pctLabel = `${Math.round(pct)}%`;
        if (bar && opts.showPercent !== false) {
          text = `${bar} ${pctLabel}`;
        } else if (bar) {
          text = bar;
        } else {
          text = `ctx ${pctLabel}`;
        }
      }
      break;
    }
    case "tokens": {
      if (state.inputTokens !== null || state.outputTokens !== null) {
        const inp = state.inputTokens || 0;
        const out = state.outputTokens || 0;
        text = opts.mode === "io"
          ? `${formatCompactNumber(inp)}↓/${formatCompactNumber(out)}↑`
          : `${formatCompactNumber(inp + out)} tok`;
      }
      break;
    }
    case "cost": {
      if (state.costUsd !== null && state.costUsd !== undefined) {
        const decimals = Math.max(0, Math.min(4, Number.isFinite(Number(opts.decimals)) ? Number(opts.decimals) : 2));
        text = `${state.costEstimated ? "~" : ""}$${state.costUsd.toFixed(decimals)}`;
      }
      break;
    }
    case "lines_changed": {
      if (state.linesAdded !== null || state.linesRemoved !== null) {
        const add = state.linesAdded || 0;
        const rem = state.linesRemoved || 0;
        if (add > 0 || rem > 0 || !segment.hideWhenEmpty) {
          text = `+${add}/-${rem}`;
        }
      }
      break;
    }
    case "duration": {
      const ms = opts.mode === "api" ? state.apiDurationMs : state.durationMs;
      if (ms !== null && ms !== undefined) text = formatDuration(ms);
      break;
    }
    case "rate_limit_5h": {
      const pct = rateUsedPct(state.rate5h);
      if (pct !== null) {
        metricValue = pct;
        text = `5h ${Math.round(pct)}%`;
      }
      break;
    }
    case "rate_limit_7d": {
      const pct = rateUsedPct(state.rate7d);
      if (pct !== null) {
        metricValue = pct;
        text = `7d ${Math.round(pct)}%`;
      }
      break;
    }
    case "prompt_cache": {
      if (state.promptCacheHitPct !== null && state.promptCacheHitPct !== undefined) {
        text = `cache ${Math.round(state.promptCacheHitPct)}%`;
      }
      break;
    }
    case "quota": {
      if (state.quotaUsedPct !== null && state.quotaUsedPct !== undefined) {
        metricValue = state.quotaUsedPct;
        const resetPart = state.quotaReset ? ` (${state.quotaReset})` : "";
        text = `quota ${Math.round(state.quotaUsedPct)}%${resetPart}`;
      }
      break;
    }
    case "agent_state": {
      const base = state.agentState || (state.toolConfirmationPending ? "confirm" : "");
      if (base) {
        const parts = [base];
        if (state.toolConfirmationPending && !base.toLowerCase().includes("confirm")) {
          parts.push("[confirm]");
        }
        if (state.pendingInputCount > 0) {
          parts.push(`(+${state.pendingInputCount})`);
        }
        text = parts.join(" ");
      }
      break;
    }
    case "cycle_mode": {
      if (state.cycleMode) text = state.cycleMode;
      break;
    }
    case "subagents": {
      if (state.subagentsTotal > 0) {
        text = state.subagentsActive > 0 && state.subagentsActive !== state.subagentsTotal
          ? `sub:${state.subagentsActive}/${state.subagentsTotal}`
          : `sub:${state.subagentsTotal}`;
      }
      break;
    }
    case "tasks_artifacts": {
      const parts = [];
      const hasTask = state.taskCount !== null && state.taskCount !== undefined;
      const hasArt = state.artifactCount !== null && state.artifactCount !== undefined;
      if (hasTask && (state.taskCount > 0 || !segment.hideWhenEmpty)) {
        parts.push(`tasks:${state.taskCount}`);
      }
      if (hasArt && state.artifactCount > 0) {
        parts.push(`art:${state.artifactCount}`);
      }
      if (parts.length > 0) text = parts.join(" ");
      break;
    }
    case "sandbox": {
      if (state.sandboxEnabled) {
        if (state.sandboxMode) {
          text = `sandbox:${state.sandboxMode}`;
        } else if (state.sandboxAllowNetwork === true) {
          text = "sandbox:net";
        } else if (state.sandboxAllowNetwork === false) {
          text = "sandbox:isolated";
        } else {
          text = "sandbox";
        }
      }
      break;
    }
    case "vim_mode": {
      if (state.vimMode) text = state.vimMode;
      break;
    }
    case "session_name": {
      if (state.sessionName) {
        const maxLen = Math.max(8, Math.min(80, Number(opts.maxLength) || 28));
        text = truncateToWidth(state.sessionName, maxLen);
      }
      break;
    }
    case "version": {
      if (state.version) text = `v${state.version}`;
      break;
    }
    case "extension_statuses": {
      if (
        context.showExtensionStatuses !== false &&
        Array.isArray(state.extensionStatuses) &&
        state.extensionStatuses.length > 0
      ) {
        text = state.extensionStatuses.join(" · ");
      }
      break;
    }
    case "clock": {
      text = formatClock(context.now, opts.format || "24h");
      break;
    }
    case "text": {
      text = String(opts.text ?? "");
      break;
    }
    default:
      // Target-specific segments for Antigravity / Pi stay empty on Claude
      text = "";
      break;
  }

  if (!text) {
    return null;
  }

  const fullText = `${segment.prefix || ""}${text}`;
  const threshold = resolveThresholdColor(metricValue, segment.thresholds, segment.color || "foreground");

  let fg = threshold.fg;
  let bg = segment.bg || null;
  const bold = Boolean(segment.bold || threshold.boldOverride);
  const dim = Boolean(segment.dim);

  const colorMode = profile?.colorMode === "monochrome" ? "mono" : (profile?.colorMode || "ansi");
  if (colorMode === "mono") {
    fg = null;
    bg = null;
  } else if (colorMode === "muted" && !threshold.triggered) {
    fg = dim ? "dim" : "muted";
    bg = null;
  } else if (profile?.separator === "pill" && !bg) {
    bg = "ansi0";
  }

  const paddedText = bg ? ` ${fullText} ` : fullText;

  return {
    text: paddedText,
    fg,
    bg,
    bold,
    dim,
    link,
    segmentId: segment.id || null,
    segmentType: segment.type,
  };
}

function separatorText(style) {
  switch (style) {
    case "dot":
      return " · ";
    case "slash":
      return " / ";
    case "powerline":
      return " ▸ ";
    case "pill":
      return " ";
    case "plain":
    case "space":
      return "  ";
    case "none":
      return " ";
    case "pipe":
    default:
      return " │ ";
  }
}

function buildGroupSpans(segments, state, profile, context) {
  const rendered = [];
  for (const seg of segments || []) {
    const span = formatSegment(seg, state, profile, context);
    if (span) rendered.push(span);
  }
  if (rendered.length === 0) return [];

  const sep = separatorText(profile?.separator || "pipe");
  const isMono = profile?.colorMode === "mono" || profile?.colorMode === "monochrome";
  const sepFg = isMono ? null : "dim";
  const out = [];
  for (let i = 0; i < rendered.length; i += 1) {
    if (i > 0) {
      const prevHasBg = Boolean(rendered[i - 1].bg);
      const currHasBg = Boolean(rendered[i].bg);
      const joiner = prevHasBg && currHasBg && profile?.separator === "powerline" ? " " : sep;
      out.push({
        text: joiner,
        fg: sepFg,
        bg: null,
        bold: false,
        dim: true,
        link: null,
        segmentId: null,
        segmentType: null,
      });
    }
    out.push(rendered[i]);
  }
  return out;
}

function spansWidth(spans) {
  let total = 0;
  for (const s of spans) total += displayWidth(s.text);
  return total;
}

function truncateSpanList(spans, maxWidth) {
  if (maxWidth <= 0) return [];
  if (spansWidth(spans) <= maxWidth) return spans;
  const out = [];
  let used = 0;
  for (const span of spans) {
    const w = displayWidth(span.text);
    if (used + w <= maxWidth) {
      out.push(span);
      used += w;
    } else {
      const remaining = maxWidth - used;
      if (remaining > 0) {
        const clipped = truncateToWidth(span.text, remaining);
        if (clipped) out.push({ ...span, text: clipped });
      }
      break;
    }
  }
  return out;
}

export function buildSplitDividerSpan(gap, profile, isMono) {
  const safeGap = Math.max(0, Math.floor(Number(gap) || 0));
  const style = profile?.splitDivider || "space";
  if (safeGap < 3 || style === "space") {
    return { text: " ".repeat(safeGap), fg: null, bg: null, bold: false, dim: false, link: null };
  }

  let text = null;
  if (style === "rule") {
    text = ` ${"─".repeat(safeGap - 2)} `;
  } else if (style === "dotted") {
    text = ` ${"·".repeat(safeGap - 2)} `;
  } else if (style === "dashed") {
    text = ` ${"┄".repeat(safeGap - 2)} `;
  } else if (style === "bar") {
    const leftPad = Math.floor((safeGap - 1) / 2);
    const rightPad = safeGap - 1 - leftPad;
    text = `${" ".repeat(leftPad)}│${" ".repeat(rightPad)}`;
  } else if (style === "custom") {
    const rawChar = typeof profile?.splitDividerChar === "string" ? profile.splitDividerChar : "";
    const cleaned = stripAnsi(rawChar).replace(/[\x00-\x1f\x7f-\x9f]/g, "").trim();
    let pattern = Array.from(cleaned).slice(0, 2).join("") || "─";
    let patternWidth = displayWidth(pattern);
    if (patternWidth <= 0) {
      pattern = "─";
      patternWidth = 1;
    }
    const innerWidth = safeGap - 2;
    const repeats = Math.floor(innerWidth / patternWidth);
    if (repeats <= 0) {
      return { text: " ".repeat(safeGap), fg: null, bg: null, bold: false, dim: false, link: null };
    }
    const filled = pattern.repeat(repeats);
    const rem = innerWidth - repeats * patternWidth;
    const extraLeft = Math.floor(rem / 2);
    const extraRight = rem - extraLeft;
    text = `${" ".repeat(1 + extraLeft)}${filled}${" ".repeat(1 + extraRight)}`;
  } else {
    return { text: " ".repeat(safeGap), fg: null, bg: null, bold: false, dim: false, link: null };
  }

  return {
    text,
    fg: isMono ? null : "dim",
    bg: null,
    bold: false,
    dim: true,
    link: null,
  };
}

function resolveProfileForTarget(spec, targetId) {
  if (!spec || typeof spec !== "object") {
    return { separator: "pipe", barStyle: "blocks", colorMode: "ansi", splitDivider: "space", splitDividerChar: "─", rows: [] };
  }
  if (!targetId || targetId === "shared" || targetId === "codex") return spec.shared;
  const target = spec.targets?.[targetId];
  if (!target || target.inheritShared !== false || !target.override) return spec.shared;
  return target.override;
}

export function renderStatusBar(spec, state, options = {}) {
  const target = options.target || "claude";
  const profile = resolveProfileForTarget(spec, target);
  const padding = options.padding !== undefined
    ? Number(options.padding)
    : Number(spec?.targets?.[target]?.native?.padding || 0);
  const budget = computeRowBudget(options.columns || 120, { target, padding });
  const showExtensionStatuses = options.showExtensionStatuses !== undefined
    ? Boolean(options.showExtensionStatuses)
    : spec?.targets?.pi?.native?.showExtensionStatuses !== false;
  const isMono = profile?.colorMode === "mono" || profile?.colorMode === "monochrome";
  const context = { now: options.now || new Date(), target, showExtensionStatuses };

  const rows = [];
  for (const row of profile?.rows || []) {
    let leftSpans = buildGroupSpans(row.left, state, profile, context);
    let rightSpans = buildGroupSpans(row.right, state, profile, context);

    const leftW = spansWidth(leftSpans);
    const rightW = spansWidth(rightSpans);

    if (leftW === 0 && rightW === 0) {
      rows.push([]);
      continue;
    }

    if (rightW === 0) {
      rows.push(truncateSpanList(leftSpans, budget));
      continue;
    }

    if (leftW === 0) {
      rightSpans = truncateSpanList(rightSpans, budget);
      const rw = spansWidth(rightSpans);
      const lead = Math.max(0, budget - rw);
      rows.push(
        lead > 0
          ? [{ text: " ".repeat(lead), fg: null, bg: null, bold: false, dim: false, link: null }, ...rightSpans]
          : rightSpans
      );
      continue;
    }

    if (leftW + rightW + 1 <= budget) {
      const gap = budget - leftW - rightW;
      rows.push([
        ...leftSpans,
        buildSplitDividerSpan(gap, profile, isMono),
        ...rightSpans,
      ]);
      continue;
    }

    // Fit within budget: give right side up to 45% (or its full width if smaller), rest to left
    const maxRight = Math.min(rightW, Math.max(8, Math.floor(budget * 0.45)));
    const maxLeft = Math.max(0, budget - maxRight - 1);
    leftSpans = truncateSpanList(leftSpans, maxLeft);
    const finalLeftW = spansWidth(leftSpans);
    const remainingForRight = Math.max(0, budget - finalLeftW - (finalLeftW > 0 ? 1 : 0));
    rightSpans = truncateSpanList(rightSpans, remainingForRight);
    const finalRightW = spansWidth(rightSpans);
    const gap = Math.max(finalLeftW > 0 && finalRightW > 0 ? 1 : 0, budget - finalLeftW - finalRightW);

    const combined = [...leftSpans];
    if (finalLeftW > 0 && finalRightW > 0) {
      combined.push(buildSplitDividerSpan(gap, profile, isMono));
    }
    combined.push(...rightSpans);
    rows.push(truncateSpanList(combined, budget));
  }

  if (
    target === "pi" &&
    showExtensionStatuses &&
    Array.isArray(state?.extensionStatuses) &&
    state.extensionStatuses.length > 0
  ) {
    const hasExplicitExt = (profile?.rows || []).some((row) =>
      [...(row.left || []), ...(row.right || [])].some(
        (seg) => seg && seg.enabled !== false && seg.type === "extension_statuses"
      )
    );
    if (!hasExplicitExt) {
      const extSpan = {
        text: state.extensionStatuses.join(" · "),
        fg: profile?.colorMode === "mono" ? null : "muted",
        bg: null,
        bold: false,
        dim: true,
        link: null,
        segmentId: null,
        segmentType: "extension_statuses",
      };
      rows.push(truncateSpanList([extSpan], budget));
    }
  }

  return rows;
}

export function rowPlainText(row) {
  return (row || []).map((span) => span.text).join("");
}

const FG_SGR = {
  ansi0: 30,
  ansi1: 31,
  ansi2: 32,
  ansi3: 33,
  ansi4: 34,
  ansi5: 35,
  ansi6: 36,
  ansi7: 37,
  ansi8: 90,
  ansi9: 91,
  ansi10: 92,
  ansi11: 93,
  ansi12: 94,
  ansi13: 95,
  ansi14: 96,
  ansi15: 97,
  muted: 90,
  dim: 90,
};

const BG_SGR = {
  ansi0: 40,
  ansi1: 41,
  ansi2: 42,
  ansi3: 43,
  ansi4: 44,
  ansi5: 45,
  ansi6: 46,
  ansi7: 47,
  ansi8: 100,
  ansi9: 101,
  ansi10: 102,
  ansi11: 103,
  ansi12: 104,
  ansi13: 105,
  ansi14: 106,
  ansi15: 107,
};

export function spansToAnsi(rows, options = {}) {
  const hyperlinks = options.hyperlinks !== false;
  return (rows || [])
    .map((row) =>
      (row || [])
        .map((span) => {
          const codes = [];
          if (span.bold) codes.push(1);
          if (span.dim) codes.push(2);
          if (span.fg && FG_SGR[span.fg] !== undefined) codes.push(FG_SGR[span.fg]);
          if (span.bg && BG_SGR[span.bg] !== undefined) codes.push(BG_SGR[span.bg]);
          let out = codes.length ? `\x1b[${codes.join(";")}m${span.text}\x1b[0m` : span.text;
          if (hyperlinks && span.link) {
            out = `\x1b]8;;${span.link}\x07${out}\x1b]8;;\x07`;
          }
          return out;
        })
        .join("")
    )
    .join("\n");
}

const SGR_TO_FG = Object.fromEntries(
  Object.entries(FG_SGR)
    .filter(([token]) => token.startsWith("ansi"))
    .map(([token, code]) => [code, token])
);

const SGR_TO_BG = Object.fromEntries(
  Object.entries(BG_SGR).map(([token, code]) => [code, token])
);

export function parseAnsiToSpans(ansiText) {
  const lines = String(ansiText ?? "").replace(/\r\n/g, "\n").split("\n");
  return lines.map((line) => {
    const spans = [];
    let fg = null;
    let bg = null;
    let bold = false;
    let dim = false;
    let link = null;
    let i = 0;
    let buf = "";

    const flush = () => {
      if (buf) {
        spans.push({ text: buf, fg, bg, bold, dim, link });
        buf = "";
      }
    };

    while (i < line.length) {
      if (line[i] === "\x1b" && line[i + 1] === "[") {
        const end = line.indexOf("m", i + 2);
        if (end !== -1) {
          flush();
          const params = line.slice(i + 2, end).split(";").map((n) => (n === "" ? 0 : Number(n)));
          for (const code of params) {
            if (code === 0) {
              fg = null;
              bg = null;
              bold = false;
              dim = false;
            } else if (code === 1) {
              bold = true;
            } else if (code === 2) {
              dim = true;
            } else if (code === 22) {
              bold = false;
              dim = false;
            } else if (code === 39) {
              fg = null;
            } else if (code === 49) {
              bg = null;
            } else if (SGR_TO_FG[code]) {
              fg = SGR_TO_FG[code];
            } else if (SGR_TO_BG[code]) {
              bg = SGR_TO_BG[code];
            }
          }
          i = end + 1;
          continue;
        }
      } else if (line[i] === "\x1b" && line.slice(i + 1, i + 4) === "]8;") {
        const bel = line.indexOf("\x07", i + 4);
        const st = line.indexOf("\x1b\\", i + 4);
        const end = bel !== -1 && (st === -1 || bel < st) ? bel : st;
        if (end !== -1) {
          flush();
          const payload = line.slice(i + 4, end);
          const sep = payload.indexOf(";");
          const url = sep !== -1 ? payload.slice(sep + 1) : "";
          link = url || null;
          i = end + (end === bel ? 1 : 2);
          continue;
        }
      }
      buf += line[i];
      i += 1;
    }
    flush();
    return spans;
  });
}

// Sealed embedded Renderer assembly (ADR 0002).
// Owns all embedded ANSI/SGR constants, the shared renderer core, and minimal profile-specific extras.
const EMBEDDED_CONSTANTS = Object.freeze([
  ["ANSI_ESCAPE_RE", ANSI_ESCAPE_RE],
  ["EFFORT_LABEL_ALIASES", EFFORT_LABEL_ALIASES],
  ["FG_SGR", FG_SGR],
  ["BG_SGR", BG_SGR],
]);

const EMBEDDED_CORE_FUNCTIONS = Object.freeze([
  normalizeEffortToken,
  effortMatchesToken,
  stripTrailingModelEffort,
  hasTrailingModelEffort,
  isCombiningCodePoint,
  isSkinToneModifier,
  isRegionalIndicator,
  isFullwidthCodePoint,
  splitClusters,
  clusterWidth,
  stripAnsi,
  displayWidth,
  truncateToWidth,
  computeRowBudget,
  formatCompactNumber,
  formatDuration,
  formatPath,
  renderProgressBar,
  formatClock,
  resolveThresholdColor,
  rateUsedPct,
  formatSegment,
  separatorText,
  buildGroupSpans,
  spansWidth,
  truncateSpanList,
  buildSplitDividerSpan,
  resolveProfileForTarget,
  renderStatusBar,
  spansToAnsi,
]);

const EMBEDDED_PROFILE_EXTRAS = Object.freeze({
  runner: Object.freeze([
    formatResetSeconds,
    extractAntigravityQuota,
    normalizeClaudePayload,
    normalizeAntigravityPayload,
    normalizePayload,
  ]),
  pi: Object.freeze([
    normalizePiState,
  ]),
});

export const EMBEDDED_RENDERER_PROFILES = Object.freeze(Object.keys(EMBEDDED_PROFILE_EXTRAS));

function serializeEmbeddedConstantValue(value) {
  if (value instanceof RegExp) {
    return value.toString();
  }
  return JSON.stringify(value);
}

export function buildEmbeddedRendererSource(profile) {
  const extras = Object.prototype.hasOwnProperty.call(EMBEDDED_PROFILE_EXTRAS, profile)
    ? EMBEDDED_PROFILE_EXTRAS[profile]
    : null;
  if (!extras) {
    throw new RangeError(
      `Unknown embedded renderer profile "${String(profile)}". Expected one of: ${EMBEDDED_RENDERER_PROFILES.join(", ")}.`
    );
  }

  const constBlock = EMBEDDED_CONSTANTS.map(
    ([name, value]) => `const ${name} = ${serializeEmbeddedConstantValue(value)};`
  ).join("\n");

  const fnBlock = [...EMBEDDED_CORE_FUNCTIONS, ...extras]
    .map((fn) => fn.toString())
    .join("\n\n");

  return `${constBlock}\n\n${fnBlock}`;
}
