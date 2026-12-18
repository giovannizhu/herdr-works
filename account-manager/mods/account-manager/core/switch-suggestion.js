// Switch suggestion: the engine names it (harnesses.<id>.suggestion in status
// and quota); this module only sanitizes it, projects it for the banner, and
// keeps the user's dismissals. A dismissal lasts until the window that
// triggered the suggestion resets, and survives a mod restart.
// Pure GPUI-free module (zero gpui-kit / gpui-base / herdr imports).

import { formatResetCountdown } from "./quota-format.js";
import { createTranslator } from "./i18n.js";

const DEFAULT_TR = createTranslator("en");

export const DISMISSALS_SCHEMA_VERSION = 1;
export const DISMISSALS_FILE = "suggestion-dismissals.json";

const finiteOrNull = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);

// Returns the sanitized suggestion, null when the engine names none, and
// undefined when the field is absent (an engine that predates it).
export function sanitizeSuggestion(raw) {
  if (raw === undefined) return undefined;
  if (!raw || typeof raw !== "object" || !raw.fromAccount || !raw.toAccount) return null;
  const w = raw.window && typeof raw.window === "object" ? raw.window : {};
  const group = w.group ? String(w.group).trim() : "";
  return {
    fromAccount: String(raw.fromAccount),
    toAccount: String(raw.toAccount),
    toUsedPct: finiteOrNull(raw.toUsedPct) ?? 0,
    window: {
      id: String(w.id ?? w.label ?? "quota"),
      label: String(w.label ?? w.id ?? "quota"),
      usedPct: finiteOrNull(w.usedPct) ?? 0,
      resetsAt: finiteOrNull(w.resetsAt),
      ...(group ? { group } : {}),
    },
  };
}

// The identity of what a dismissal silences: this Account's window until it resets.
function dismissalOf(machine, harness, s) {
  return {
    machine: String(machine),
    harness: String(harness),
    fromAccount: s.fromAccount,
    windowId: s.window.id,
    ...(s.window.group ? { windowGroup: s.window.group } : {}),
    resetsAt: s.window.resetsAt,
  };
}

function sameWindow(d, machine, harness, s) {
  return (
    d.machine === machine &&
    d.harness === harness &&
    d.fromAccount === s.fromAccount &&
    d.windowId === s.window.id &&
    (d.windowGroup || "") === (s.window.group || "")
  );
}

// Upstream reset times jitter by seconds between readings of the same window;
// the next window of the same id resets hours later. A dismissal therefore
// matches a reset time within this tolerance, and still expires at the reset
// it recorded.
export const RESET_TOLERANCE_MS = 2 * 60_000;

function sameReset(a, b) {
  if (a === null || b === null) return a === b;
  return Math.abs(a - b) <= RESET_TOLERANCE_MS;
}

export function isDismissed(dismissals, { machine, harness, suggestion, now }) {
  return dismissals.some(
    (d) =>
      sameWindow(d, machine, harness, suggestion) &&
      sameReset(d.resetsAt, suggestion.window.resetsAt) &&
      (d.resetsAt === null || now < d.resetsAt),
  );
}

export function addDismissal(dismissals, { machine, harness, suggestion, now }) {
  const kept = pruneDismissals(dismissals, now).filter((d) => !sameWindow(d, machine, harness, suggestion));
  return [...kept, dismissalOf(machine, harness, suggestion)];
}

// Drops dismissals whose window has reset.
export function pruneDismissals(dismissals, now) {
  return dismissals.filter((d) => d.resetsAt === null || now < d.resetsAt);
}

// A window without a reset time has no clock to expire on: its dismissal
// lasts while the engine keeps naming that window, and ends once a fresh
// reading on this Machine and Harness no longer does.
export function releaseDismissals(dismissals, { machine, harness, suggestion }) {
  return dismissals.filter(
    (d) =>
      d.resetsAt !== null ||
      d.machine !== machine ||
      d.harness !== harness ||
      (suggestion && sameWindow(d, machine, harness, suggestion)),
  );
}

// False for a dismissals file that exists but cannot be parsed: the mod then
// keeps its dismissals in memory and never overwrites the file.
export function dismissalsReadable(rawText) {
  if (typeof rawText !== "string" || !rawText.trim()) return true;
  try {
    const doc = JSON.parse(rawText);
    return Boolean(doc) && doc.version === DISMISSALS_SCHEMA_VERSION && Array.isArray(doc.dismissals);
  } catch {
    return false;
  }
}

export function parseDismissals(rawText) {
  if (typeof rawText !== "string" || !rawText.trim()) return [];
  try {
    const doc = JSON.parse(rawText);
    if (!doc || doc.version !== DISMISSALS_SCHEMA_VERSION || !Array.isArray(doc.dismissals)) return [];
    return doc.dismissals
      .filter((d) => d && typeof d === "object" && d.fromAccount && d.windowId)
      .map((d) => ({
        machine: String(d.machine ?? ""),
        harness: String(d.harness ?? ""),
        fromAccount: String(d.fromAccount),
        windowId: String(d.windowId),
        ...(d.windowGroup ? { windowGroup: String(d.windowGroup) } : {}),
        resetsAt: finiteOrNull(d.resetsAt),
      }));
  } catch {
    return [];
  }
}

export function serializeDismissals(dismissals) {
  return `${JSON.stringify({ version: DISMISSALS_SCHEMA_VERSION, dismissals }, null, 2)}\n`;
}

// Banner view-model, or null. The suggestion must still be about the active
// Account and name another listed Account: right after a switch the last
// suggestion is stale until the next refresh.
export function projectSuggestion(harness, suggestion, { machine, dismissals, now, tr = DEFAULT_TR }) {
  if (!harness || !suggestion) return null;
  if (suggestion.fromAccount !== harness.activeAccount || suggestion.toAccount === harness.activeAccount) return null;
  const accounts = Array.isArray(harness.accounts) ? harness.accounts : [];
  const from = accounts.find((a) => a.id === suggestion.fromAccount);
  const to = accounts.find((a) => a.id === suggestion.toAccount);
  if (!from || !to) return null;
  if (isDismissed(dismissals, { machine, harness: harness.id, suggestion, now })) return null;
  return {
    fromId: from.id,
    fromLabel: from.isDefault ? tr("account.default") : (from.label || from.id),
    toId: to.id,
    toLabel: to.isDefault ? tr("account.default") : (to.label || to.id),
    windowLabel: suggestion.window.label,
    ...(suggestion.window.group ? { windowGroup: suggestion.window.group } : {}),
    usedPct: suggestion.window.usedPct,
    toUsedPct: suggestion.toUsedPct,
    resetsAt: suggestion.window.resetsAt,
    resetsNow: Boolean(suggestion.window.resetsAt !== null && suggestion.window.resetsAt - now <= 0),
    resetText: formatResetCountdown(suggestion.window.resetsAt, now, tr),
  };
}
