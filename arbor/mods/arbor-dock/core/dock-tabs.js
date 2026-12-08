// GPUI-free Dock Tabs model for the Focus Dock's right zone (IDEA-style tabs).
// A Dock Tab is an unpinned live Session the user visited. Tabs append at the end in visit
// order, stay until the user closes them or the Session ends, and never roll off on their own.
// Closing a tab never ends its Session. The list is a plain array of Session tab ids.

const str = (v) => (typeof v === "string" && v.trim() ? v.trim() : null);

export const DOCK_TABS_STORAGE_KEY = "arbor.dockTabs";

/** Deduplicated list of non-empty tab ids. */
export function normalizeDockTabs(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  const seen = new Set();
  for (const item of raw) {
    const id = str(item);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

/**
 * Bring the tab list up to date with the live Sessions.
 * - `liveTabIds`: Sessions alive now. Tabs whose Session ended are dropped, but only once
 *   `ready` (live state has loaded), so a cold start never wipes the stored tabs.
 * - `pinnedTabIds`: pinned Sessions live in the pinned zone, never as tabs.
 * - `closingTabIds`: Sessions being ended right now.
 * - `visitedTabId`: the Session focus just moved to (only on a focus change), appended at the
 *   end when it is not a tab yet. Passing it only on a change lets the user close the tab of
 *   the Session they are looking at without it reopening at once.
 */
export function reconcileDockTabs(tabs, { liveTabIds, pinnedTabIds, closingTabIds, visitedTabId = null, ready = true }) {
  const live = liveTabIds ?? new Set();
  const pinned = pinnedTabIds ?? new Set();
  const closing = closingTabIds ?? new Set();
  const next = normalizeDockTabs(tabs).filter(
    (id) => !pinned.has(id) && !closing.has(id) && (!ready || live.has(id)),
  );
  const visited = str(visitedTabId);
  if (visited && live.has(visited) && !pinned.has(visited) && !closing.has(visited) && !next.includes(visited)) {
    next.push(visited);
  }
  return next;
}

/** Append a tab (e.g. a Session the user just unpinned) unless it is already open. */
export function openDockTab(tabs, tabId) {
  const list = normalizeDockTabs(tabs);
  const id = str(tabId);
  if (!id || list.includes(id)) return list;
  return [...list, id];
}

/** Remove the given tabs. Their Sessions keep running. */
export function closeDockTabs(tabs, tabIds) {
  const drop = new Set((tabIds ?? []).map(str).filter(Boolean));
  return normalizeDockTabs(tabs).filter((id) => !drop.has(id));
}

/** Move `tabId` right before or after `targetId` ("before" | "after"). Unknown ids change nothing. */
export function moveDockTab(tabs, tabId, targetId, place) {
  const list = normalizeDockTabs(tabs);
  if (!list.includes(tabId) || !list.includes(targetId) || tabId === targetId) return list;
  const rest = list.filter((id) => id !== tabId);
  const at = rest.indexOf(targetId);
  rest.splice(place === "after" ? at + 1 : at, 0, tabId);
  return rest;
}

export function sameDockTabs(a, b) {
  return a.length === b.length && a.every((id, i) => id === b[i]);
}
