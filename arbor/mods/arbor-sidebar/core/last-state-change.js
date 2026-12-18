// Last State Change (ADR 0018): the one recency signal every Arbor surface orders Sessions by.
// It is the largest herdr-core `agents().since` across a Session's agents, so every client sees
// the same value; a Session without one (plain terminal, older core) has `null`, and no
// client-local time ever stands in for it. Zero GPUI / Herdr runtime imports.

// Largest finite, positive `since` among the given agents, or null.
export function lastStateChangeOf(agents = []) {
  let latest = null;
  for (const agent of agents) {
    const since = agent?.since;
    if (typeof since === "number" && Number.isFinite(since) && since > 0 && (latest === null || since > latest)) {
      latest = since;
    }
  }
  return latest;
}

// Newest Last State Change first; items without one follow. 0 when both times are equal or both
// unknown, so callers chain their own tie-breaks. Reads `lastStateChangeAt` (number or null).
export function compareLastStateChangeAt(a, b) {
  const at = a?.lastStateChangeAt ?? null;
  const bt = b?.lastStateChangeAt ?? null;
  if (at === bt) return 0;
  if (at === null) return 1;
  if (bt === null) return -1;
  return bt - at;
}

// Session order shared by every Session list: newest Last State Change first, then Sessions
// without one. Ties fall back to `leadSeq` (only among known times), then `tabIndex`, then
// `tabId`, so the order is the same on every client.
export function compareByLastStateChange(a, b) {
  const byTime = compareLastStateChangeAt(a, b);
  if (byTime !== 0) return byTime;
  if ((a?.lastStateChangeAt ?? null) !== null) {
    const bySeq = (b?.leadSeq ?? 0) - (a?.leadSeq ?? 0);
    if (bySeq !== 0) return bySeq;
  }
  return (
    (a?.tabIndex ?? 0) - (b?.tabIndex ?? 0) ||
    String(a?.tabId ?? "").localeCompare(String(b?.tabId ?? ""))
  );
}
