// Pure GPUI-free Account Usage probe adapter & parsers (ADR 0014).
// Read-only quota polling for Claude Code, Antigravity (agy), and Codex with 4-minute TTL
// caching, 10-minute HTTP 429 backoff, manual Refresh, and multi-machine execution. The Telemetry
// Hub owns its demand gate (a placed quota chip), visibility pause, timer, versioning and flush.
// Mirrored identically in arbor-pane/core/account-usage-collector.js and
// arbor-status/core/account-usage-collector.js.

import { agentTranscriptAdapter } from "./agent-transcripts.js";
import { isNativeWindows, parseTimestampMs } from "./platform-time.js";
import { chipIdsFedBy, isAnyChipPlaced, normalizeCanopySettings } from "./canopy-schema.js";
import { sharedDefaultUsage } from "./account-bridge.js";

export const ACCOUNT_USAGE_PROBE_VERSION = 7;
export const ACCOUNT_USAGE_POLL_MS = 240_000;
export const ACCOUNT_USAGE_BACKOFF_MS = 600_000;
export const ACCOUNT_USAGE_EXEC_TIMEOUT_MS = 8_000;

const UNAVAILABLE_EXIT_CODE = 42;
const MIN_VALID_RESET_MS = 86_400_000; // Filter epoch <= 0 / 1970-01-01 sentinels

const CLAUDE_USAGE_PROBE_SCRIPT = [
  'creds=""',
  'if [ "$(uname -s 2>/dev/null)" = "Darwin" ] && command -v security >/dev/null 2>&1; then',
  '  creds=$(security find-generic-password -s "Claude Code-credentials" -w 2>/dev/null || true)',
  "fi",
  'if [ -z "$creds" ] && [ -f "$HOME/.claude/.credentials.json" ]; then',
  '  creds=$(cat "$HOME/.claude/.credentials.json" 2>/dev/null || true)',
  "fi",
  '[ -n "$creds" ] || exit 42',
  'parsed=""',
  "if command -v python3 >/dev/null 2>&1; then",
  "  parsed=$(printf '%s' \"$creds\" | python3 -c '",
  "import json, sys",
  "raw = sys.stdin.read().strip()",
  "if not raw: sys.exit(42)",
  "try:",
  "    data = json.loads(raw)",
  "except Exception:",
  "    try:",
  '        data = json.loads(bytes.fromhex(raw).decode("utf-8"))',
  "    except Exception:",
  "        sys.exit(42)",
  'o = data.get("claudeAiOauth") if isinstance(data, dict) else None',
  "if not isinstance(o, dict): sys.exit(42)",
  'tok = o.get("accessToken") or ""',
  "if not isinstance(tok, str) or not tok.strip(): sys.exit(42)",
  'plan = o.get("subscriptionType") or o.get("planTier") or o.get("rateLimitTier") or ""',
  'if not isinstance(plan, str): plan = ""',
  'print(tok.strip().replace("\\r", "").replace("\\n", ""))',
  'print(plan.strip().replace("\\r", "").replace("\\n", ""))',
  "' 2>/dev/null) || exit 42",
  "elif command -v node >/dev/null 2>&1; then",
  "  parsed=$(printf '%s' \"$creds\" | node -e '",
  'let s = "";',
  'process.stdin.on("data", (c) => { s += c; });',
  'process.stdin.on("end", () => {',
  "  const raw = s.trim();",
  "  if (!raw) process.exit(42);",
  "  let d;",
  "  try { d = JSON.parse(raw); } catch {",
  '    try { d = JSON.parse(Buffer.from(raw, "hex").toString("utf8")); } catch { process.exit(42); }',
  "  }",
  '  const o = d && typeof d === "object" ? d.claudeAiOauth : null;',
  '  const tok = typeof o?.accessToken === "string" ? o.accessToken.trim() : "";',
  "  if (!tok) process.exit(42);",
  '  const plan = typeof o.subscriptionType === "string" ? o.subscriptionType : typeof o.planTier === "string" ? o.planTier : typeof o.rateLimitTier === "string" ? o.rateLimitTier : "";',
  '  console.log(tok.replace(/[\\r\\n]/g, ""));',
  '  console.log(plan.replace(/[\\r\\n]/g, ""));',
  "});",
  "' 2>/dev/null) || exit 42",
  "else",
  "  tok=$(printf '%s' \"$creds\" | sed -n 's/.*\"claudeAiOauth\".*\"accessToken\"[[:space:]]*:[[:space:]]*\"\\([^\"]*\\)\".*/\\1/p' | head -n 1)",
  "  plan=$(printf '%s' \"$creds\" | sed -n 's/.*\"subscriptionType\"[[:space:]]*:[[:space:]]*\"\\([^\"]*\\)\".*/\\1/p' | head -n 1)",
  '  [ -n "$tok" ] || exit 42',
  "  parsed=$(printf '%s\\n%s\\n' \"$tok\" \"$plan\")",
  "fi",
  "tok=$(printf '%s\\n' \"$parsed\" | sed -n '1p' | tr -d '\\r\\n\"\\\\')",
  "plan=$(printf '%s\\n' \"$parsed\" | sed -n '2p' | tr -d '\\r\\n')",
  '[ -n "$tok" ] || exit 42',
  "command -v curl >/dev/null 2>&1 || exit 1",
  "resp=$(printf 'header = \"Authorization: Bearer %s\"\\n' \"$tok\" | curl -sS -w '\\n%{http_code}' --max-time 6 -K - -H 'anthropic-beta: oauth-2025-04-20' -H 'Accept: application/json' 'https://api.anthropic.com/api/oauth/usage' 2>/dev/null) || exit 1",
  "http_code=$(printf '%s\\n' \"$resp\" | tail -n 1)",
  "body=$(printf '%s\\n' \"$resp\" | sed '$d')",
  "printf 'ARBOR_PLAN:%s\\nARBOR_HTTP:%s\\n%s\\n' \"$plan\" \"$http_code\" \"$body\"",
].join("\n");

const ANTIGRAVITY_USAGE_PROBE_SCRIPT = [
  'PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"',
  "export PATH",
  "command -v agy >/dev/null 2>&1 || exit 42",
  "agy usage --json 2>/dev/null",
].join("\n");

const CODEX_WHAM_PROBE_SCRIPT = [
  'creds=""',
  'if [ "$(uname -s 2>/dev/null)" = "Darwin" ] && command -v security >/dev/null 2>&1; then',
  '  creds=$(security find-generic-password -s "Codex Auth" -w 2>/dev/null || true)',
  "fi",
  'codex_home="${CODEX_HOME:-$HOME/.codex}"',
  'if [ -z "$creds" ] && [ -f "$codex_home/auth.json" ]; then',
  '  creds=$(cat "$codex_home/auth.json" 2>/dev/null || true)',
  "fi",
  '[ -n "$creds" ] || exit 42',
  'parsed=""',
  "if command -v python3 >/dev/null 2>&1; then",
  "  parsed=$(printf '%s' \"$creds\" | python3 -c '",
  "import json, sys",
  "raw = sys.stdin.read().strip()",
  "if not raw: sys.exit(42)",
  "try:",
  "    data = json.loads(raw)",
  "except Exception:",
  "    try:",
  '        data = json.loads(bytes.fromhex(raw).decode("utf-8"))',
  "    except Exception:",
  "        sys.exit(42)",
  't = data.get("tokens") if isinstance(data, dict) else None',
  "if not isinstance(t, dict): sys.exit(42)",
  'tok = t.get("access_token") or ""',
  "if not isinstance(tok, str) or not tok.strip(): sys.exit(42)",
  'acct = t.get("account_id") or ""',
  'if not isinstance(acct, str): acct = ""',
  'print(tok.strip().replace("\\r", "").replace("\\n", ""))',
  'print(acct.strip().replace("\\r", "").replace("\\n", ""))',
  "' 2>/dev/null) || exit 42",
  "elif command -v node >/dev/null 2>&1; then",
  "  parsed=$(printf '%s' \"$creds\" | node -e '",
  'let s = "";',
  'process.stdin.on("data", (c) => { s += c; });',
  'process.stdin.on("end", () => {',
  "  const raw = s.trim();",
  "  if (!raw) process.exit(42);",
  "  let d;",
  "  try { d = JSON.parse(raw); } catch {",
  '    try { d = JSON.parse(Buffer.from(raw, "hex").toString("utf8")); } catch { process.exit(42); }',
  "  }",
  '  const t = d && typeof d === "object" ? d.tokens : null;',
  '  const tok = typeof t?.access_token === "string" ? t.access_token.trim() : "";',
  "  if (!tok) process.exit(42);",
  '  const acct = typeof t?.account_id === "string" ? t.account_id.trim() : "";',
  '  console.log(tok.replace(/[\\r\\n]/g, ""));',
  '  console.log(acct.replace(/[\\r\\n]/g, ""));',
  "});",
  "' 2>/dev/null) || exit 42",
  "else",
  "  tok=$(printf '%s' \"$creds\" | sed -n 's/.*\"tokens\".*\"access_token\"[[:space:]]*:[[:space:]]*\"\\([^\"]*\\)\".*/\\1/p' | head -n 1)",
  "  acct=$(printf '%s' \"$creds\" | sed -n 's/.*\"account_id\"[[:space:]]*:[[:space:]]*\"\\([^\"]*\\)\".*/\\1/p' | head -n 1)",
  '  [ -n "$tok" ] || exit 42',
  "  parsed=$(printf '%s\\n%s\\n' \"$tok\" \"$acct\")",
  "fi",
  "tok=$(printf '%s\\n' \"$parsed\" | sed -n '1p' | tr -d '\\r\\n\"\\\\')",
  "acct=$(printf '%s\\n' \"$parsed\" | sed -n '2p' | tr -d '\\r\\n\"\\\\')",
  '[ -n "$tok" ] || exit 42',
  "command -v curl >/dev/null 2>&1 || exit 1",
  "resp=$( {",
  "  printf 'header = \"Authorization: Bearer %s\"\\n' \"$tok\"",
  "  [ -n \"$acct\" ] && printf 'header = \"ChatGPT-Account-Id: %s\"\\n' \"$acct\"",
  "} | curl -sS -w '\\n%{http_code}' --max-time 6 -K - -H 'Accept: application/json' 'https://chatgpt.com/backend-api/wham/usage' 2>/dev/null ) || exit 1",
  "http_code=$(printf '%s\\n' \"$resp\" | tail -n 1)",
  "body=$(printf '%s\\n' \"$resp\" | sed '$d')",
  "printf 'ARBOR_HTTP:%s\\n%s\\n' \"$http_code\" \"$body\"",
].join("\n");

// The Codex rollout rate-limit fallback reads at most this much of the newest rollout's tail.
const CODEX_ROLLOUT_TAIL_BYTES = 131_072;

const QUOTA_CHIP_IDS = chipIdsFedBy("account-usage");

export function formatWindowLabel(windowMinutes) {
  if (typeof windowMinutes !== "number" || !Number.isFinite(windowMinutes) || windowMinutes <= 0) {
    return "";
  }
  const mins = Math.round(windowMinutes);
  if (mins >= 1440 && mins % 1440 === 0) {
    return `${mins / 1440}d`;
  }
  if (mins >= 60 && mins % 60 === 0) {
    return `${mins / 60}h`;
  }
  return `${mins}m`;
}

function clampUsedPct(raw) {
  if (raw === null || raw === undefined || raw === "") return null;
  const num = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isFinite(num)) return null;
  return Math.max(0, Math.min(100, Math.round(num)));
}

function normalizeResetMs(raw) {
  if (raw === null || raw === undefined || raw === "") return null;
  let ms = 0;
  if (typeof raw === "number") {
    if (!Number.isFinite(raw) || raw <= 0) return null;
    ms = raw < 1e12 ? Math.round(raw * 1000) : Math.round(raw);
  } else if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    if (/^-?\d+(?:\.\d+)?$/.test(trimmed)) {
      const n = Number(trimmed);
      if (!Number.isFinite(n) || n <= 0) return null;
      ms = n < 1e12 ? Math.round(n * 1000) : Math.round(n);
    } else {
      ms = parseTimestampMs(trimmed);
    }
  } else {
    return null;
  }
  if (!Number.isFinite(ms) || ms <= MIN_VALID_RESET_MS) return null;
  return ms;
}

function formatPlanLabel(raw) {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const lower = trimmed.toLowerCase();
  if (lower.includes("max_20x") || lower.includes("max-20x")) return "Max 20x";
  if (lower.includes("max_5x") || lower.includes("max-5x")) return "Max 5x";
  if (lower === "max" || lower === "claude_max") return "Max";
  if (lower === "pro" || lower === "claude_pro") return "Pro";
  if (lower === "plus" || lower === "chatgpt_plus") return "Plus";
  if (lower === "team") return "Team";
  if (lower === "enterprise") return "Enterprise";
  if (lower === "free") return "Free";
  if (/^[a-z0-9_-]+$/.test(trimmed)) {
    return trimmed[0].toUpperCase() + trimmed.slice(1).replace(/[_-]+/g, " ");
  }
  return trimmed;
}

function normalizeWindowDescriptor(rawWindow, fallbackId = "") {
  const token = String(rawWindow ?? fallbackId ?? "").trim().toLowerCase();
  if (!token) return { id: "quota", label: "quota", order: 99 };
  if (token === "5h" || token === "5hr" || token === "five_hour" || token === "5_hour" || token.includes("5h")) {
    return { id: "5h", label: "5h", order: 1 };
  }
  if (
    token === "7d" ||
    token === "weekly" ||
    token === "week" ||
    token === "1w" ||
    token === "seven_day" ||
    token === "7_day" ||
    token.includes("weekly") ||
    token.includes("7d")
  ) {
    return { id: "7d", label: "7d", order: 3 };
  }
  if (token === "1d" || token === "daily" || token === "24h") {
    return { id: "1d", label: "1d", order: 2 };
  }
  if (token === "30d" || token === "monthly") {
    return { id: "30d", label: "30d", order: 4 };
  }
  const hrMatch = token.match(/^(\d+)\s*h(?:ours?|rs?|r)?$/);
  if (hrMatch) {
    const h = Number(hrMatch[1]);
    return { id: `${h}h`, label: `${h}h`, order: h / 24 };
  }
  const dayMatch = token.match(/^(\d+)\s*d(?:ays?)?$/);
  if (dayMatch) {
    const d = Number(dayMatch[1]);
    return { id: `${d}d`, label: `${d}d`, order: d + 1 };
  }
  const minMatch = token.match(/^(\d+)\s*m(?:ins?|inutes?)?$/);
  if (minMatch) {
    const m = Number(minMatch[1]);
    const label = formatWindowLabel(m) || `${m}m`;
    return { id: label, label, order: m / 1440 };
  }
  return { id: token, label: token, order: 50 };
}

function makeUnavailableProvider(provider, nowMs, extra = {}) {
  return {
    provider,
    status: "unavailable",
    plan: null,
    windows: [],
    groups: null,
    error: null,
    fetchedAt: nowMs,
    ...extra,
  };
}

function makeErrorProvider(provider, error, nowMs, plan = null, extra = {}) {
  return {
    provider,
    status: "error",
    plan: formatPlanLabel(plan),
    windows: [],
    groups: null,
    error: error || "probe_failed",
    fetchedAt: nowMs,
    ...extra,
  };
}

export function parseClaudeUsagePayload(jsonText, plan = null, nowMs = Date.now()) {
  const basePlan = formatPlanLabel(plan);
  if (typeof jsonText !== "string" || !jsonText.trim()) {
    return makeUnavailableProvider("claude", nowMs, { plan: basePlan });
  }
  let data;
  try {
    data = JSON.parse(jsonText.trim());
  } catch {
    return makeUnavailableProvider("claude", nowMs, { plan: basePlan });
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    return makeUnavailableProvider("claude", nowMs, { plan: basePlan });
  }

  const resolvedPlan = basePlan ?? formatPlanLabel(data.plan ?? data.subscription_type ?? data.subscriptionType ?? null);
  const windows = [];

  const pushNamedWindow = (entry, id, label) => {
    if (!entry || typeof entry !== "object") return;
    const usedPct = clampUsedPct(entry.utilization ?? entry.used_percent ?? entry.usedPct);
    if (usedPct === null) return;
    windows.push({
      id,
      label,
      usedPct,
      resetsAt: normalizeResetMs(entry.resets_at ?? entry.reset_at ?? entry.resetsAt),
    });
  };

  pushNamedWindow(data.five_hour, "5h", "5h");
  pushNamedWindow(data.seven_day, "7d", "7d");

  if (windows.length === 0 && Array.isArray(data.limits)) {
    const items = [];
    for (const item of data.limits) {
      if (!item || typeof item !== "object") continue;
      const usedPct = clampUsedPct(item.utilization ?? item.used_percent ?? item.usedPct ?? item.percent);
      if (usedPct === null) continue;
      let desc;
      if (Number.isFinite(item.window_minutes) && item.window_minutes > 0) {
        const label = formatWindowLabel(item.window_minutes);
        desc = normalizeWindowDescriptor(label, item.id ?? item.name);
      } else if (Number.isFinite(item.limit_window_seconds) && item.limit_window_seconds > 0) {
        const label = formatWindowLabel(Math.round(item.limit_window_seconds / 60));
        desc = normalizeWindowDescriptor(label, item.id ?? item.name);
      } else {
        desc = normalizeWindowDescriptor(item.window ?? item.type ?? item.id ?? item.name);
      }
      items.push({
        order: desc.order,
        window: {
          id: desc.id,
          label: desc.label,
          usedPct,
          resetsAt: normalizeResetMs(item.resets_at ?? item.reset_at ?? item.resetsAt),
        },
      });
    }
    items.sort((a, b) => a.order - b.order || a.window.label.localeCompare(b.window.label));
    for (const entry of items) {
      if (!windows.some((w) => w.id === entry.window.id)) {
        windows.push(entry.window);
      }
    }
  }

  return {
    provider: "claude",
    status: windows.length > 0 ? "ok" : "unavailable",
    plan: resolvedPlan,
    windows,
    groups: null,
    error: null,
    fetchedAt: nowMs,
  };
}

function classifyAntigravityGroup(groupName, buckets) {
  const rawName = typeof groupName === "string" ? groupName.trim() : "";
  const bucketIds = Array.isArray(buckets) ? buckets.map((b) => String(b?.id ?? "")).join(" ") : "";
  const probe = `${rawName} ${bucketIds}`;
  if (/gemini/i.test(probe)) {
    return { id: "gemini", name: rawName || "Gemini", order: 1 };
  }
  if (/claude|gpt|3p|third|anthropic|openai/i.test(probe)) {
    return { id: "3p", name: rawName || "Claude & GPT", order: 2 };
  }
  const slug = rawName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "other";
  return { id: slug, name: rawName || slug, order: 10 };
}

export function parseAntigravityUsagePayload(jsonText, nowMs = Date.now()) {
  if (typeof jsonText !== "string" || !jsonText.trim()) {
    return makeUnavailableProvider("antigravity", nowMs);
  }
  let parsed;
  try {
    parsed = JSON.parse(jsonText.trim());
  } catch {
    return makeUnavailableProvider("antigravity", nowMs);
  }
  if (!parsed || typeof parsed !== "object") {
    return makeUnavailableProvider("antigravity", nowMs);
  }
  if (parsed?.command?.status === "error" || parsed?.error) {
    return makeUnavailableProvider("antigravity", nowMs);
  }

  const dataNode = parsed?.command?.data ?? parsed?.data ?? parsed;
  const rawGroups = Array.isArray(dataNode?.groups) ? dataNode.groups : [];
  if (rawGroups.length === 0) {
    return makeUnavailableProvider("antigravity", nowMs);
  }

  const groupMap = new Map();
  for (const rawGroup of rawGroups) {
    if (!rawGroup || typeof rawGroup !== "object") continue;
    const rawBuckets = Array.isArray(rawGroup.buckets) ? rawGroup.buckets : [];
    if (rawBuckets.length === 0) continue;

    const meta = classifyAntigravityGroup(rawGroup.name, rawBuckets);
    let target = groupMap.get(meta.id);
    if (!target) {
      target = { id: meta.id, name: meta.name, order: meta.order, entries: [] };
      groupMap.set(meta.id, target);
    }

    for (const bucket of rawBuckets) {
      if (!bucket || typeof bucket !== "object") continue;
      const rem = bucket.remaining_fraction;
      if (typeof rem !== "number" || !Number.isFinite(rem)) continue;
      const usedPct = Math.max(0, Math.min(100, Math.round((1 - rem) * 100)));
      const desc = normalizeWindowDescriptor(bucket.window, bucket.id);
      const resetsAt = normalizeResetMs(bucket.reset_time ?? bucket.resets_at ?? bucket.resetsAt);
      if (!target.entries.some((e) => e.window.id === desc.id)) {
        target.entries.push({
          order: desc.order,
          window: {
            id: desc.id,
            label: desc.label,
            usedPct,
            resetsAt,
          },
        });
      }
    }
  }

  const groups = [...groupMap.values()]
    .filter((g) => g.entries.length > 0)
    .sort((a, b) => a.order - b.order || a.id.localeCompare(b.id))
    .map((g) => {
      g.entries.sort((a, b) => a.order - b.order || a.window.label.localeCompare(b.window.label));
      return {
        id: g.id,
        name: g.name,
        windows: g.entries.map((e) => e.window),
      };
    });

  const geminiGroup = groups.find((g) => g.id === "gemini");
  const topWindows = geminiGroup?.windows ?? groups[0]?.windows ?? [];
  const plan = formatPlanLabel(dataNode?.plan ?? dataNode?.tier ?? null);

  return {
    provider: "antigravity",
    status: topWindows.length > 0 ? "ok" : "unavailable",
    plan,
    windows: topWindows,
    groups: groups.length > 0 ? groups : null,
    error: null,
    fetchedAt: nowMs,
  };
}

function parseCodexWindow(rawWin, fallbackMinutes, nowMs) {
  if (!rawWin || typeof rawWin !== "object") return null;
  const usedPct = clampUsedPct(rawWin.used_percent ?? rawWin.usedPct);
  if (usedPct === null) return null;

  let windowMinutes = fallbackMinutes;
  if (typeof rawWin.window_minutes === "number" && Number.isFinite(rawWin.window_minutes) && rawWin.window_minutes > 0) {
    windowMinutes = Math.round(rawWin.window_minutes);
  } else if (
    typeof rawWin.limit_window_seconds === "number" &&
    Number.isFinite(rawWin.limit_window_seconds) &&
    rawWin.limit_window_seconds > 0
  ) {
    windowMinutes = Math.round(rawWin.limit_window_seconds / 60);
  }

  const label = formatWindowLabel(windowMinutes) || formatWindowLabel(fallbackMinutes);
  let resetsAt = normalizeResetMs(rawWin.reset_at ?? rawWin.resets_at ?? rawWin.resetsAt);
  if (
    resetsAt === null &&
    typeof rawWin.reset_after_seconds === "number" &&
    Number.isFinite(rawWin.reset_after_seconds) &&
    rawWin.reset_after_seconds > 0
  ) {
    resetsAt = nowMs + Math.round(rawWin.reset_after_seconds * 1000);
  }

  return {
    id: label,
    label,
    usedPct,
    resetsAt,
  };
}

export function parseCodexWhamUsagePayload(jsonText, nowMs = Date.now()) {
  if (typeof jsonText !== "string" || !jsonText.trim()) {
    return makeUnavailableProvider("codex", nowMs, { source: "api" });
  }
  let data;
  try {
    data = JSON.parse(jsonText.trim());
  } catch {
    return makeUnavailableProvider("codex", nowMs, { source: "api" });
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    return makeUnavailableProvider("codex", nowMs, { source: "api" });
  }

  const rl = data.rate_limit && typeof data.rate_limit === "object" ? data.rate_limit : data;
  const windows = [];
  const primary = parseCodexWindow(rl?.primary_window ?? rl?.primary, 300, nowMs);
  if (primary) windows.push(primary);
  const secondary = parseCodexWindow(rl?.secondary_window ?? rl?.secondary, 10080, nowMs);
  if (secondary && !windows.some((w) => w.id === secondary.id)) windows.push(secondary);

  const plan = formatPlanLabel(data.plan_type ?? data.plan ?? rl?.plan_type ?? null);

  return {
    provider: "codex",
    status: windows.length > 0 ? "ok" : "unavailable",
    plan,
    source: "api",
    windows,
    groups: null,
    error: null,
    fetchedAt: nowMs,
  };
}

export function parseCodexRolloutRateLimits(jsonlText, nowMs = Date.now()) {
  if (typeof jsonlText !== "string" || !jsonlText.trim()) {
    return makeUnavailableProvider("codex", nowMs, { source: "rollout" });
  }

  const lines = jsonlText.split("\n");
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i].trim();
    if (!line || line[0] !== "{") continue;
    let rec;
    try {
      rec = JSON.parse(line);
    } catch {
      continue;
    }
    if (!rec || typeof rec !== "object") continue;
    if (rec.type !== "event_msg") continue;
    const payload = rec.payload;
    if (!payload || typeof payload !== "object" || payload.type !== "token_count") continue;

    const rl = payload.rate_limits;
    if (!rl || typeof rl !== "object") continue;
    if (rl.primary == null && rl.secondary == null) continue;

    const windows = [];
    const primary = parseCodexWindow(rl.primary, 300, nowMs);
    if (primary) windows.push(primary);
    const secondary = parseCodexWindow(rl.secondary, 10080, nowMs);
    if (secondary && !windows.some((w) => w.id === secondary.id)) windows.push(secondary);

    if (windows.length > 0) {
      const plan = formatPlanLabel(rl.plan_type ?? payload.plan_type ?? null);
      return {
        provider: "codex",
        status: "ok",
        plan,
        source: "rollout",
        windows,
        groups: null,
        error: null,
        fetchedAt: nowMs,
      };
    }
  }

  return makeUnavailableProvider("codex", nowMs, { source: "rollout" });
}

function parseHttpProbeEnvelope(stdout) {
  const raw = typeof stdout === "string" ? stdout : "";
  const lines = raw.split(/\r?\n/);
  let idx = 0;
  let plan = null;
  let httpCode = null;

  if (lines[idx]?.startsWith("ARBOR_PLAN:")) {
    const val = lines[idx].slice("ARBOR_PLAN:".length).trim();
    plan = val || null;
    idx += 1;
  }
  if (lines[idx]?.startsWith("ARBOR_HTTP:")) {
    const codeNum = Number(lines[idx].slice("ARBOR_HTTP:".length).trim());
    httpCode = Number.isInteger(codeNum) ? codeNum : null;
    idx += 1;
  }

  if (httpCode !== null) {
    return { plan, httpCode, body: lines.slice(idx).join("\n").trim() };
  }

  // Fallback for plain `<body>\n<http_code>` or bare JSON body
  const trimmed = raw.trim();
  const bodyLines = trimmed.split(/\r?\n/);
  const tail = bodyLines[bodyLines.length - 1]?.trim() ?? "";
  if (/^\d{3}$/.test(tail) && bodyLines.length >= 1) {
    return {
      plan,
      httpCode: Number(tail),
      body: bodyLines.slice(0, -1).join("\n").trim(),
    };
  }
  return { plan, httpCode: trimmed ? 200 : null, body: trimmed };
}

function buildMachineLayoutMap(machines) {
  const map = new Map();
  if (!Array.isArray(machines)) return map;
  for (const m of machines) {
    if (!m || typeof m !== "object") continue;
    map.set(m.name ?? null, m.layout ?? "ready");
  }
  return map;
}

function isMachineReady(machineLayoutMap, machine) {
  if (machine === null || machine === undefined) return true;
  if (!machineLayoutMap.has(machine)) return true;
  return machineLayoutMap.get(machine) === "ready";
}

export function collectQuotaTargetMachines(state = {}) {
  const spaces = Array.isArray(state?.spaces) ? state.spaces : [];
  const panes = Array.isArray(state?.panes) ? state.panes : [];
  const machineLayoutMap = buildMachineLayoutMap(state?.machines);
  const cfg = normalizeCanopySettings(state?.canopy);

  const targets = [];
  const seen = new Set();
  const add = (machine) => {
    const m = machine ?? null;
    if (!isMachineReady(machineLayoutMap, m)) return;
    const key = m ?? "local";
    if (seen.has(key)) return;
    seen.add(key);
    targets.push(m);
  };

  const activeSpace = spaces.find((s) => s?.active) ?? spaces[0] ?? null;
  if (activeSpace) {
    add(activeSpace.machine ?? null);
  } else {
    add(null);
  }

  // Pane Header quota chips show each pane's own machine, so every pane's machine is a target.
  const paneQuotaVisible = isAnyChipPlaced(cfg, QUOTA_CHIP_IDS, "paneHeader");

  if (paneQuotaVisible && panes.length > 0) {
    const spaceByTabId = new Map();
    for (const sp of spaces) {
      for (const tb of sp?.tabs ?? []) {
        if (tb?.id) spaceByTabId.set(tb.id, sp);
      }
    }
    for (const pane of panes) {
      if (!pane || typeof pane !== "object") continue;
      const sp = pane.tab ? spaceByTabId.get(pane.tab) : null;
      let machine = null;
      if (sp && "machine" in sp) {
        machine = sp.machine ?? null;
      } else if (typeof pane.terminal === "string" && pane.terminal.includes("/")) {
        machine = pane.terminal.split("/")[0] || null;
      }
      add(machine);
    }
  }

  return targets;
}

const NO_EXEC_RESULT = Object.freeze({ code: -1, stdout: "", stderr: "" });

/**
 * `account-usage` probe adapter. A reconcile or timer tick probes every quota target machine,
 * at most once per ACCOUNT_USAGE_POLL_MS per machine (the TTL cache); a 429 backs that provider
 * off for ACCOUNT_USAGE_BACKOFF_MS. A manual probe with `request: { machine, force: true }` (the
 * popup's Refresh) bypasses the cache and the backoff for that one machine.
 */
export function createAccountUsageProbe() {
  const hostStates = new Map();

  function getOrCreateHostState(machineKey) {
    let st = hostStates.get(machineKey);
    if (!st) {
      st = {
        inFlightPromise: null,
        lastFetchedAt: 0,
        providers: {
          claude: { lastGood: null, lastResult: null, backoffUntil: 0 },
          antigravity: { lastGood: null, lastResult: null, backoffUntil: 0 },
          codex: { lastGood: null, lastResult: null, backoffUntil: 0 },
        },
      };
      hostStates.set(machineKey, st);
    }
    return st;
  }

  async function shell(ports, script, tag, machine) {
    if (typeof ports?.exec !== "function") return NO_EXEC_RESULT;
    try {
      const opts = {
        ...(machine ? { on: machine } : {}),
        timeout: ACCOUNT_USAGE_EXEC_TIMEOUT_MS,
      };
      const res = await ports.exec("sh", ["-c", script, tag], opts);
      return res && typeof res === "object" ? res : NO_EXEC_RESULT;
    } catch {
      return NO_EXEC_RESULT;
    }
  }

  async function newestCodexRolloutTail(ports, machine) {
    if (typeof ports?.exec !== "function") return null;
    const host = { exec: (cmd, args, opts) => ports.exec(cmd, args, opts) };
    try {
      return await agentTranscriptAdapter("codex").newestTail(host, {
        machine,
        bytes: CODEX_ROLLOUT_TAIL_BYTES,
        timeout: ACCOUNT_USAGE_EXEC_TIMEOUT_MS,
      });
    } catch {
      return null;
    }
  }

  function isWindowsMachine(ctx, machine) {
    if (machine === null) {
      return isNativeWindows(ctx.state?.platform, null, Boolean(ctx.state?.wsl ?? ctx.ports?.settings?.()?.wsl));
    }
    return ctx.snapshot()?.machines?.[machine]?.platform === "windows";
  }

  async function probeClaude(ports, machine, pState, nowMs, force) {
    // A fresh Default Account reading from the Account Bridge spares a second probe of the same
    // credentials; Refresh (force) always probes.
    if (!force && typeof ports?.readAccountState === "function") {
      let shared = null;
      try {
        shared = sharedDefaultUsage(ports.readAccountState(), { machine, harnessId: "claude", now: nowMs });
      } catch {
        shared = null;
      }
      if (shared) {
        pState.lastResult = shared;
        return shared;
      }
    }
    if (!force && pState.backoffUntil > nowMs) {
      return pState.lastGood ?? pState.lastResult ?? makeErrorProvider("claude", "rate_limited", nowMs);
    }

    const res = await shell(ports, CLAUDE_USAGE_PROBE_SCRIPT, "arbor-quota-claude", machine);
    if (res.code === UNAVAILABLE_EXIT_CODE) {
      pState.lastGood = null;
      pState.backoffUntil = 0;
      const result = makeUnavailableProvider("claude", nowMs);
      pState.lastResult = result;
      return result;
    }

    if (res.code !== 0) {
      const result = makeErrorProvider("claude", "exec_failed", nowMs);
      pState.lastResult = result;
      return result;
    }

    const { plan, httpCode, body } = parseHttpProbeEnvelope(res.stdout);
    if (httpCode === 429) {
      pState.backoffUntil = nowMs + ACCOUNT_USAGE_BACKOFF_MS;
      const result = pState.lastGood
        ? { ...pState.lastGood, error: "rate_limited" }
        : makeErrorProvider("claude", "rate_limited", nowMs, plan);
      pState.lastResult = result;
      return result;
    }

    if (httpCode !== 200) {
      const result = makeErrorProvider("claude", httpCode ? `http_${httpCode}` : "network_error", nowMs, plan);
      pState.lastResult = result;
      return result;
    }

    pState.backoffUntil = 0;
    const parsed = parseClaudeUsagePayload(body, plan, nowMs);
    if (parsed.status === "ok") {
      pState.lastGood = parsed;
    }
    pState.lastResult = parsed;
    return parsed;
  }

  async function probeAntigravity(ports, machine, pState, nowMs) {
    const res = await shell(ports, ANTIGRAVITY_USAGE_PROBE_SCRIPT, "arbor-quota-antigravity", machine);
    if (res.code !== 0 || typeof res.stdout !== "string" || !res.stdout.trim()) {
      const result = makeUnavailableProvider("antigravity", nowMs);
      pState.lastResult = result;
      return result;
    }
    const parsed = parseAntigravityUsagePayload(res.stdout, nowMs);
    if (parsed.status === "ok") {
      pState.lastGood = parsed;
    }
    pState.lastResult = parsed;
    return parsed;
  }

  async function probeCodex(ports, machine, pState, nowMs, force) {
    let rateLimited = false;

    if (!force && pState.backoffUntil > nowMs) {
      if (pState.lastGood) {
        return pState.lastGood;
      }
      rateLimited = true;
    } else {
      const apiRes = await shell(ports, CODEX_WHAM_PROBE_SCRIPT, "arbor-quota-codex", machine);
      if (apiRes.code === 0) {
        const { httpCode, body } = parseHttpProbeEnvelope(apiRes.stdout);
        if (httpCode === 429) {
          pState.backoffUntil = nowMs + ACCOUNT_USAGE_BACKOFF_MS;
          rateLimited = true;
          if (pState.lastGood) {
            const preserved = { ...pState.lastGood, error: "rate_limited" };
            pState.lastResult = preserved;
            return preserved;
          }
        } else if (httpCode === 200) {
          pState.backoffUntil = 0;
          const parsed = parseCodexWhamUsagePayload(body, nowMs);
          if (parsed.status === "ok") {
            pState.lastGood = parsed;
            pState.lastResult = parsed;
            return parsed;
          }
        }
      }
    }

    // Fallback: rate_limits from the tail of the newest Codex rollout, located by its adapter.
    const rolloutTail = await newestCodexRolloutTail(ports, machine);
    if (rolloutTail) {
      const parsed = parseCodexRolloutRateLimits(rolloutTail, nowMs);
      if (parsed.status === "ok") {
        pState.lastGood = parsed;
        pState.lastResult = parsed;
        return parsed;
      }
    }

    const result = rateLimited
      ? makeErrorProvider("codex", "rate_limited", nowMs, null, { source: "api" })
      : makeUnavailableProvider("codex", nowMs);
    pState.lastResult = result;
    return result;
  }

  function probeMachine(ctx, machine, force) {
    const { ports, publish } = ctx;
    const now = () => (typeof ports?.now === "function" ? ports.now() : Date.now());
    const machineKey = machine ?? "local";
    const st = getOrCreateHostState(machineKey);
    const nowMs = now();

    if (st.inFlightPromise) return st.inFlightPromise;
    if (!force && st.lastFetchedAt > 0 && nowMs - st.lastFetchedAt < ACCOUNT_USAGE_POLL_MS) {
      return Promise.resolve();
    }

    const existingQuota = ctx.snapshot()?.quotas?.[machineKey] ?? null;
    publish.quota(machineKey, {
      updatedAt: existingQuota?.updatedAt ?? 0,
      refreshing: true,
      providers: existingQuota?.providers ?? {},
    });

    const task = (async () => {
      try {
        if (isWindowsMachine(ctx, machine)) {
          const finishedAt = now();
          st.lastFetchedAt = finishedAt;
          publish.quota(machineKey, {
            updatedAt: finishedAt,
            refreshing: false,
            providers: {
              claude: makeUnavailableProvider("claude", finishedAt),
              antigravity: makeUnavailableProvider("antigravity", finishedAt),
              codex: makeUnavailableProvider("codex", finishedAt),
            },
          });
          return;
        }

        const [claude, antigravity, codex] = await Promise.all([
          probeClaude(ports, machine, st.providers.claude, nowMs, force),
          probeAntigravity(ports, machine, st.providers.antigravity, nowMs),
          probeCodex(ports, machine, st.providers.codex, nowMs, force),
        ]);

        const finishedAt = now();
        st.lastFetchedAt = finishedAt;
        publish.quota(machineKey, {
          updatedAt: finishedAt,
          refreshing: false,
          providers: { claude, antigravity, codex },
        });
      } finally {
        st.inFlightPromise = null;
      }
    })();

    st.inFlightPromise = task;
    return task;
  }

  return {
    id: "account-usage",
    version: ACCOUNT_USAGE_PROBE_VERSION,
    cadenceMs: ACCOUNT_USAGE_POLL_MS,

    async probe(ctx) {
      if (ctx.reason === "manual") {
        await probeMachine(ctx, ctx.request?.machine ?? null, ctx.request?.force === true);
        return;
      }
      await Promise.allSettled(
        collectQuotaTargetMachines(ctx.state).map((machine) => probeMachine(ctx, machine, false)),
      );
    },
  };
}
