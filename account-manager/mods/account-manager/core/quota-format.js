// Quota Snapshot formatting, threshold rules, and status projection.
// Pure GPUI-free module (zero gpui-kit / gpui-base / herdr imports).

import { createTranslator } from "./i18n.js";

const DEFAULT_TR = createTranslator("en");

export const CRITICAL_PCT = 85;
export const QUOTA_TTL_MS = 240_000;
export const MIN_RATE_LIMIT_BACKOFF_MS = 600_000;

// Filter out epoch <= 0 and 1970-01-01 sentinel timestamps (spec §4.4).
const MIN_VALID_RESET_MS = 86_400_000;

export function clampUsedPct(value) {
  if (value === null || value === undefined || value === "") return null;
  const num = typeof value === "number" ? value : Number(String(value).trim());
  if (!Number.isFinite(num)) return null;
  const rounded = Math.round(num);
  if (rounded < 0) return 0;
  if (rounded > 100) return 100;
  return rounded;
}

export function isCriticalPct(usedPct) {
  const pct = clampUsedPct(usedPct);
  return pct !== null && pct >= CRITICAL_PCT;
}

export function formatResetCountdown(resetsAt, now, tr = DEFAULT_TR) {
  if (typeof resetsAt !== "number" || !Number.isFinite(resetsAt) || resetsAt <= MIN_VALID_RESET_MS) {
    return "";
  }
  const diff = resetsAt - now;
  if (diff <= 0) return tr("time.now");
  if (diff < 60_000) return tr("time.ltMinute");
  const totalMinutes = Math.floor(diff / 60_000);
  if (totalMinutes < 60) return tr("time.minutes", { m: totalMinutes });
  const totalHours = Math.floor(totalMinutes / 60);
  const remMinutes = totalMinutes % 60;
  if (totalHours < 24) {
    return remMinutes > 0
      ? tr("time.hoursMinutes", { h: totalHours, m: remMinutes })
      : tr("time.hours", { h: totalHours });
  }
  const days = Math.floor(totalHours / 24);
  const remHours = totalHours % 24;
  return remHours > 0 ? tr("time.daysHours", { d: days, h: remHours }) : tr("time.days", { d: days });
}

export function formatRetryIn(backoffUntil, now, tr = DEFAULT_TR) {
  if (typeof backoffUntil !== "number" || !Number.isFinite(backoffUntil)) return tr("time.minutes", { m: 10 });
  const diff = backoffUntil - now;
  if (diff < 60_000) return tr("time.ltMinute");
  const totalMinutes = Math.ceil(diff / 60_000);
  if (totalMinutes < 60) return tr("time.minutes", { m: totalMinutes });
  const hours = Math.floor(totalMinutes / 60);
  const mins = totalMinutes % 60;
  return mins > 0 ? tr("time.hoursMinutes", { h: hours, m: mins }) : tr("time.hours", { h: hours });
}

export function formatRelativeAge(timestampMs, now, tr = DEFAULT_TR) {
  if (typeof timestampMs !== "number" || !Number.isFinite(timestampMs) || timestampMs <= 0) {
    return "";
  }
  const diff = Math.max(0, now - timestampMs);
  if (diff < 60_000) return tr("time.justNow");
  const mins = Math.floor(diff / 60_000);
  if (mins < 60) return tr("time.minutesAgo", { m: mins });
  const hours = Math.floor(mins / 60);
  if (hours < 24) return tr("time.hoursAgo", { h: hours });
  const days = Math.floor(hours / 24);
  return tr("time.daysAgo", { d: days });
}

export function normalizeWindow(raw, now, tr = DEFAULT_TR) {
  if (!raw || typeof raw !== "object") return null;
  const usedPct = clampUsedPct(raw.usedPct);
  if (usedPct === null) return null;
  const id = String(raw.id ?? raw.label ?? "quota");
  const label = String(raw.label ?? id);
  const resetsAt =
    typeof raw.resetsAt === "number" && Number.isFinite(raw.resetsAt) && raw.resetsAt > MIN_VALID_RESET_MS
      ? raw.resetsAt
      : null;
  const group = raw.group ? String(raw.group).trim() : "";
  return {
    id,
    label,
    usedPct,
    resetsAt,
    resetsNow: resetsAt !== null && resetsAt - now <= 0,
    critical: usedPct >= CRITICAL_PCT,
    resetText: formatResetCountdown(resetsAt, now, tr),
    ...(group ? { group } : {}),
  };
}

// Groups normalized quota windows by their additive `group` name (preserving
// first-seen group order). Ungrouped harnesses return a single entry with
// `group: ""` so existing flat rendering stays untouched.
export function groupQuotaWindows(windows) {
  if (!Array.isArray(windows) || windows.length === 0) return [];
  const hasGroups = windows.some((w) => Boolean(w?.group));
  if (!hasGroups) return [{ group: "", windows }];
  const order = [];
  const byGroup = new Map();
  for (const w of windows) {
    const key = w?.group ? String(w.group) : "";
    if (!byGroup.has(key)) {
      byGroup.set(key, []);
      order.push(key);
    }
    byGroup.get(key).push(w);
  }
  return order.map((group) => ({ group, windows: byGroup.get(group) }));
}

function normalizeWindows(list, now, tr = DEFAULT_TR) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const raw of list) {
    const w = normalizeWindow(raw, now, tr);
    if (w) out.push(w);
  }
  return out;
}

function errorSubtitle(errorCode, tr = DEFAULT_TR) {
  switch (errorCode) {
    case "timeout":
      return tr("quota.error.timeout");
    case "network_error":
      return tr("quota.error.network");
    case "invalid_response":
      return tr("quota.error.invalid");
    default:
      return errorCode ? tr("quota.error.code", { code: errorCode }) : tr("quota.unavailable");
  }
}

export function formatQuotaSummary(entry, now, tr = DEFAULT_TR) {
  if (!entry || typeof entry !== "object") {
    return {
      status: "none",
      windows: [],
      dimmed: false,
      omitBars: false,
      subtitle: null,
      showSignIn: false,
      showRetry: false,
      isError: false,
      errorCode: null,
    };
  }

  const status = String(entry.status || "none");
  const errorCode = entry.errorCode ? String(entry.errorCode) : null;
  const currentWindows = normalizeWindows(entry.windows, now, tr);
  const fallbackWindows = normalizeWindows(entry.lastValidWindows, now, tr);

  switch (status) {
    case "ok":
      return {
        status,
        windows: currentWindows,
        dimmed: false,
        omitBars: false,
        subtitle: null,
        showSignIn: false,
        showRetry: false,
        isError: false,
        errorCode: null,
      };
    case "stale":
      // F4 / ADR 0004: expired access token is still signed in. Keep last-known
      // bars dimmed, show "Start a session to refresh", and NEVER show Sign in.
      return {
        status,
        windows: currentWindows.length > 0 ? currentWindows : fallbackWindows,
        dimmed: true,
        omitBars: false,
        subtitle: tr("quota.stale"),
        showSignIn: false,
        showRetry: false,
        isError: false,
        errorCode: null,
      };
    case "rate_limited": {
      const backoffUntil =
        typeof entry.backoffUntil === "number" && Number.isFinite(entry.backoffUntil)
          ? entry.backoffUntil
          : now + Math.max(Number(entry.retryAfterMs) || MIN_RATE_LIMIT_BACKOFF_MS, MIN_RATE_LIMIT_BACKOFF_MS);
      return {
        status,
        windows: currentWindows.length > 0 ? currentWindows : fallbackWindows,
        dimmed: true,
        omitBars: false,
        subtitle: tr("quota.rateLimited", { duration: formatRetryIn(backoffUntil, now, tr) }),
        showSignIn: false,
        showRetry: false,
        isError: false,
        errorCode: errorCode || "http_429",
      };
    }
    case "unavailable":
      if (errorCode === "auth_expired") {
        return {
          status,
          windows: [],
          dimmed: false,
          omitBars: false,
          subtitle: tr("quota.authExpired"),
          showSignIn: true,
          showRetry: false,
          isError: false,
          errorCode,
        };
      }
      if (errorCode === "not_signed_in") {
        return {
          status,
          windows: [],
          dimmed: false,
          omitBars: true,
          subtitle: tr("quota.notSignedIn"),
          showSignIn: true,
          showRetry: false,
          isError: false,
          errorCode,
        };
      }
      if (errorCode === "agy_incompatible" || errorCode === "binary_not_found") {
        return {
          status,
          windows: [],
          dimmed: false,
          omitBars: true,
          subtitle: null,
          showSignIn: false,
          showRetry: false,
          isError: false,
          errorCode,
        };
      }
      return {
        status,
        windows: [],
        dimmed: false,
        omitBars: true,
        subtitle: tr("quota.unavailable"),
        showSignIn: false,
        showRetry: true,
        isError: false,
        errorCode,
      };
    case "unsupported":
      return {
        status,
        windows: [],
        dimmed: false,
        omitBars: true,
        subtitle: null,
        showSignIn: false,
        showRetry: false,
        isError: false,
        errorCode: null,
      };
    case "error":
      return {
        status,
        windows: currentWindows.length > 0 ? currentWindows : fallbackWindows,
        dimmed: fallbackWindows.length > 0 || currentWindows.length > 0,
        omitBars: false,
        subtitle: errorSubtitle(errorCode, tr),
        showSignIn: false,
        showRetry: true,
        isError: true,
        errorCode,
      };
    default:
      return {
        status,
        windows: currentWindows,
        dimmed: false,
        omitBars: false,
        subtitle: null,
        showSignIn: false,
        showRetry: false,
        isError: false,
        errorCode,
      };
  }
}
