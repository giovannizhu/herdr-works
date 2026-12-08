// Pure GPUI-free Account Usage Summary view-model and bounded popup height estimator.
// Computes explicit pixel heights so `openOverlay({ kind: "popup" })` never collapses to 0px.

import { parseTimestampMs } from "./platform-time.js";
import { DEFAULT_LOCALE, t } from "./i18n.js";

export const ACCOUNT_USAGE_POPUP_WIDTH = 340;
export const ACCOUNT_USAGE_POPUP_HEIGHT = 460;
export const ACCOUNT_USAGE_MIN_HEIGHT = 160;
export const ACCOUNT_USAGE_MAX_HEIGHT = ACCOUNT_USAGE_POPUP_HEIGHT;

const CRITICAL_USED_PCT = 85;
const MINUTE_MS = 60_000;
const CANONICAL_PROVIDERS = Object.freeze(["claude", "antigravity", "codex"]);

const POPUP_LAYOUT = Object.freeze({
  HEADER_HEIGHT: 44,
  FOOTER_HEIGHT: 28,
  BODY_PADDING_Y: 16,
  CARD_GAP: 8,
  EMPTY_CARD_HEIGHT: 68,
  OK_CARD_BASE_HEIGHT: 44,
  GROUP_LABEL_HEIGHT: 18,
  WINDOW_ROW_HEIGHT: 30,
  SLACK: 10,
});

function toEpochMs(raw) {
  if (raw === null || raw === undefined || raw === "") return null;
  if (typeof raw === "number") {
    if (!Number.isFinite(raw) || raw <= 0) return null;
    return raw < 1e12 ? Math.round(raw * 1000) : Math.round(raw);
  }
  if (typeof raw === "string") {
    const ms = parseTimestampMs(raw);
    return Number.isFinite(ms) && ms > 0 ? ms : null;
  }
  return null;
}

export function formatResetCountdown(resetsAtMs, nowMs = Date.now(), _locale = DEFAULT_LOCALE) {
  const targetMs = toEpochMs(resetsAtMs);
  if (targetMs === null || !Number.isFinite(nowMs)) return null;
  const diffMs = targetMs - nowMs;
  if (!Number.isFinite(diffMs) || diffMs <= 0) return null;
  if (diffMs < MINUTE_MS) return "<1m";

  const totalMinutes = Math.floor(diffMs / MINUTE_MS);
  if (totalMinutes < 60) return `${totalMinutes}m`;

  const totalHours = Math.floor(totalMinutes / 60);
  const remMinutes = totalMinutes % 60;
  if (totalHours < 24) {
    return remMinutes > 0 ? `${totalHours}h ${remMinutes}m` : `${totalHours}h`;
  }

  const days = Math.floor(totalHours / 24);
  const remHours = totalHours % 24;
  return remHours > 0 ? `${days}d ${remHours}h` : `${days}d`;
}

export function selectAntigravityWindows(providerData, modelHint = "") {
  if (!providerData || typeof providerData !== "object") return [];
  const groups = Array.isArray(providerData.groups) ? providerData.groups : [];
  const hint = typeof modelHint === "string" ? modelHint.trim() : "";

  if (groups.length > 0) {
    const preferredId = hint && !/gemini/i.test(hint) ? "3p" : "gemini";
    const preferred = groups.find((g) => g?.id === preferredId && Array.isArray(g.windows) && g.windows.length > 0);
    if (preferred) return preferred.windows;
  }

  if (Array.isArray(providerData.windows) && providerData.windows.length > 0) {
    return providerData.windows;
  }

  const firstGroup = groups.find((g) => Array.isArray(g?.windows) && g.windows.length > 0);
  return firstGroup ? firstGroup.windows : [];
}

function projectWindow(win, nowMs, locale) {
  const usedPct = Number.isFinite(win?.usedPct)
    ? Math.max(0, Math.min(100, Math.round(win.usedPct)))
    : 0;
  const critical = usedPct >= CRITICAL_USED_PCT;
  const countdown = formatResetCountdown(win?.resetsAt, nowMs, locale);
  let resetText = null;
  if (countdown !== null) {
    resetText = t(locale, "quota.window.resetsIn", { duration: countdown });
  } else if (toEpochMs(win?.resetsAt) !== null) {
    resetText = t(locale, "quota.window.resetReady");
  }
  return {
    id: String(win?.id ?? win?.label ?? "quota"),
    label: String(win?.label ?? win?.id ?? "quota"),
    usedPct,
    critical,
    resetText,
  };
}

function resolveGroupLabel(group, locale) {
  if (group?.id === "gemini") return t(locale, "quota.group.gemini");
  if (group?.id === "3p") return t(locale, "quota.group.3p");
  return typeof group?.name === "string" && group.name.trim() ? group.name.trim() : String(group?.id ?? "");
}

export function projectAccountUsageSummary({
  activeMachine = null,
  telemetry = null,
  now = Date.now(),
  locale = DEFAULT_LOCALE,
} = {}) {
  const machineKey = activeMachine ?? "local";
  const machineLabel = activeMachine ?? t(locale, "common.host.local");
  const quotaSnapshot =
    telemetry?.quotas && typeof telemetry.quotas === "object"
      ? (telemetry.quotas[machineKey] ?? null)
      : null;

  const updatedAt =
    Number.isFinite(quotaSnapshot?.updatedAt) && quotaSnapshot.updatedAt > 0
      ? quotaSnapshot.updatedAt
      : null;
  const refreshing = Boolean(quotaSnapshot?.refreshing);
  const providersMap =
    quotaSnapshot?.providers && typeof quotaSnapshot.providers === "object"
      ? quotaSnapshot.providers
      : {};

  let activeCount = 0;

  const cards = CANONICAL_PROVIDERS.map((id) => {
    const raw = providersMap[id] ?? null;
    const name = t(locale, `quota.provider.${id}`);

    let status;
    if (!raw && refreshing) {
      status = "loading";
    } else if (raw?.status === "ok") {
      status = "ok";
    } else if (raw?.status === "error") {
      status = "error";
    } else {
      status = "unavailable";
    }

    if (status === "ok") activeCount += 1;

    const statusLabel =
      status === "ok"
        ? t(locale, "quota.status.connected")
        : status === "loading"
          ? t(locale, "quota.status.loading")
          : status === "error"
            ? t(locale, "quota.status.error")
            : t(locale, "quota.status.unavailable");

    const plan = typeof raw?.plan === "string" && raw.plan.trim() ? raw.plan.trim() : null;
    const sourceLabel = raw?.source === "rollout" ? t(locale, "quota.source.rollout") : null;

    let groups = [];
    if (status === "ok") {
      if (Array.isArray(raw.groups) && raw.groups.length > 0) {
        groups = raw.groups
          .map((g) => ({
            id: String(g?.id ?? "default"),
            label: resolveGroupLabel(g, locale),
            windows: (Array.isArray(g?.windows) ? g.windows : [])
              .filter((w) => w && Number.isFinite(w.usedPct))
              .map((w) => projectWindow(w, now, locale)),
          }))
          .filter((g) => g.windows.length > 0);
      } else if (Array.isArray(raw.windows) && raw.windows.length > 0) {
        const projected = raw.windows
          .filter((w) => w && Number.isFinite(w.usedPct))
          .map((w) => projectWindow(w, now, locale));
        if (projected.length > 0) {
          groups = [{ id: "default", label: null, windows: projected }];
        }
      }
    }

    return {
      id,
      name,
      status,
      statusLabel,
      plan,
      sourceLabel,
      groups,
      emptyDetail: status === "loading" || status === "ok" ? null : t(locale, "quota.empty.detail"),
    };
  });

  return {
    machineKey,
    machineLabel,
    activeCount,
    totalCount: CANONICAL_PROVIDERS.length,
    updatedAt,
    refreshing,
    cards,
  };
}

export function estimateAccountUsagePopupHeight({ cards = [] } = {}) {
  const list = Array.isArray(cards) ? cards : [];
  if (list.length === 0) {
    return ACCOUNT_USAGE_MIN_HEIGHT;
  }

  let cardsHeight = 0;
  for (const card of list) {
    const groups = Array.isArray(card?.groups) ? card.groups : [];
    if (card?.status !== "ok" || groups.length === 0) {
      cardsHeight += POPUP_LAYOUT.EMPTY_CARD_HEIGHT;
      continue;
    }
    let cardHeight = POPUP_LAYOUT.OK_CARD_BASE_HEIGHT;
    for (const group of groups) {
      if (group?.label) {
        cardHeight += POPUP_LAYOUT.GROUP_LABEL_HEIGHT;
      }
      const winCount = Array.isArray(group?.windows) ? group.windows.length : 0;
      cardHeight += winCount * POPUP_LAYOUT.WINDOW_ROW_HEIGHT;
    }
    cardsHeight += cardHeight;
  }

  const gapsHeight = Math.max(0, list.length - 1) * POPUP_LAYOUT.CARD_GAP;
  const estimatedPx =
    POPUP_LAYOUT.HEADER_HEIGHT +
    POPUP_LAYOUT.FOOTER_HEIGHT +
    POPUP_LAYOUT.BODY_PADDING_Y +
    cardsHeight +
    gapsHeight +
    POPUP_LAYOUT.SLACK;

  return Math.min(
    ACCOUNT_USAGE_MAX_HEIGHT,
    Math.max(ACCOUNT_USAGE_MIN_HEIGHT, estimatedPx),
  );
}
