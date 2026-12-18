// Order Hold: while the pointer rests on the Expanded Sidebar, rows keep the order they were last
// shown in, and Last State Change (ADR 0018) re-sorts them once the hold lifts. Rows that appear
// during a hold join after the held ones. Zero GPUI / Herdr runtime imports.

// A comparator that keeps `heldKeys` (last shown order) first and in that order, and sorts the
// rest after them with `fallback`. `keyOf` reads a row's key.
export function holdComparator(heldKeys, keyOf, fallback) {
  const rank = new Map((heldKeys ?? []).map((key, i) => [key, i]));
  return (a, b) => {
    const ra = rank.get(keyOf(a));
    const rb = rank.get(keyOf(b));
    if (ra !== undefined && rb !== undefined) return ra - rb;
    if (ra !== undefined) return -1;
    if (rb !== undefined) return 1;
    return fallback(a, b);
  };
}

// A menu record (`SHARED_KEYS.MENU_OPEN`) older than this no longer holds: shared state persists,
// so one a popup failed to clear (or one from before a restart) must not keep the order stale.
export const MENU_HOLD_MAX_MS = 60_000;

// Whether the Order Hold is on: the pointer is on the Expanded Sidebar, or a sidebar drag, menu
// (opened at `menuOpenedAt`, epoch ms), or inline rename has carried it elsewhere. An inactive or
// hidden window always lifts it, so a pointer left resting on the sidebar never keeps the order
// stale.
export function orderHoldActive({
  pointerInside = false,
  dragging = false,
  menuOpenedAt = null,
  renaming = false,
  windowActive = true,
  visible = true,
  now = Date.now(),
} = {}) {
  if (!windowActive || !visible) return false;
  const menuOpen = Number.isFinite(menuOpenedAt) && now - menuOpenedAt < MENU_HOLD_MAX_MS;
  return Boolean(pointerInside || dragging || menuOpen || renaming);
}
