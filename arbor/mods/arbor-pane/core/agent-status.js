// Agent Status: the one rule for what status an agent terminal shows on every Arbor surface.
// It normalizes a raw Herdr status, ranks urgency, names the attention theme token, and applies
// the Peek Window's transcript correction. GPUI-free and i18n-free. Mirrored byte-for-byte into
// every Arbor mod (arbor/mirrors.json lists them; the mirror parity tests guard the copies).

/** Every status an Arbor surface shows, most urgent first. */
export const AGENT_STATUSES = Object.freeze(["blocked", "done", "working", "idle", "ended"]);

// Urgency: Needs you, then Done, then Working, then idle, then ended.
const RANK = Object.freeze({ blocked: 4, done: 3, working: 2, idle: 1, ended: 0 });

// Theme token names (ADR 0003): attention colours for live Session states, quiet tokens otherwise.
const TOKEN = Object.freeze({ blocked: "blocked", working: "working", done: "done", idle: "muted", ended: "dim" });

/** Shared key: the Peek Window bodies' corrected statuses, `{ [terminal]: status }`. Peek is its only writer. */
export const PEEK_FEED_STATUS_KEY = "herdr-works.arbor.peekFeedStatus";

/**
 * The status `raw` names, or null when `raw` names none (missing, empty, or a value Herdr
 * does not define). `error` is Needs you. Use this only to fall through a chain of sources;
 * `normalizeStatus` is the display rule.
 */
export function recognizeStatus(raw) {
  if (raw === "error") return "blocked";
  return typeof raw === "string" && Object.prototype.hasOwnProperty.call(RANK, raw) ? raw : null;
}

/** One of `blocked | working | done | idle | ended`. Anything unrecognized is idle. */
export function normalizeStatus(raw) {
  return recognizeStatus(raw) ?? "idle";
}

/** Urgency rank of a (raw or normalized) status; higher is more urgent. */
export function statusRank(status) {
  return RANK[normalizeStatus(status)];
}

/** Sort comparator: more urgent statuses first. */
export function compareUrgency(a, b) {
  return statusRank(b) - statusRank(a);
}

/** The more urgent of two statuses (normalized); ties keep `a`. */
export function moreUrgentStatus(a, b) {
  return statusRank(b) > statusRank(a) ? normalizeStatus(b) : normalizeStatus(a);
}

/** Theme token name for a status's colour. Never a colour value. */
export function statusToken(status) {
  return TOKEN[normalizeStatus(status)];
}

/** True for the live Session attention states (`blocked`, `working`, `done`). */
export function isAttentionStatus(status) {
  return statusRank(status) >= RANK.working;
}

/**
 * True for a live agent, one that could lose work if its terminal closed now: `working` or
 * `blocked` (Needs you, including a raw `error`). Confirm Guard guards agent-close targets on it.
 */
export function isLiveStatus(status) {
  const normalized = normalizeStatus(status);
  return normalized === "working" || normalized === "blocked";
}

/** The Peek transcript correction for `terminal` in the shared `{ [terminal]: status }` map, or null. */
export function peekCorrectionFor(map, terminal) {
  const key = typeof terminal === "string" ? terminal.trim() : "";
  if (!key || !map || typeof map !== "object" || Array.isArray(map)) return null;
  return recognizeStatus(map[key]);
}

/**
 * The Agent Status a surface shows. `raw`: the Herdr status (or a status a surface already
 * derived, such as `ended`). `correction`: the Peek transcript correction for this terminal
 * (see `peekCorrectionFor`). Peek's rule holds: the correction only raises an idle or working
 * status toward working or blocked; Herdr's blocked, done and ended always win. `markedRead`: whether the Session is marked
 * as read, as `core/session-read.js` decides it; a read `done` shows as idle. Needs you keeps its
 * Mark-as-read semantics (it stays Needs you).
 */
export function resolveAgentStatus(raw, { correction = null, markedRead = false } = {}) {
  let status = normalizeStatus(raw);
  const corrected = recognizeStatus(correction);
  if ((status === "idle" || status === "working") && (corrected === "working" || corrected === "blocked")) {
    status = moreUrgentStatus(status, corrected);
  }
  if (status === "done" && markedRead === true) status = "idle";
  return { status, rank: RANK[status], token: TOKEN[status] };
}
