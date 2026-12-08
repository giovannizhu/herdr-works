// Follow-bottom rule for the Peek Window body: keep the newest output in view.
// Pure and GPUI-free; the body feeds it content changes, wheel scrolls and its scroll handle's
// metrics, and applies `scrollToEnd` through that handle.
// - pinned on open (a fresh body, including one reopened under the same key to resize)
// - pinned + content changed: scroll to the end
// - a scroll that leaves the column above its end unpins; one that reaches the end re-pins
// - a scrollbar drag sends no wheel event: the handle's offset says where the user left it, but
//   only once the last scroll to the end has settled for the content the handle measured

export function createFollowBottom() {
  return { pinned: true, contentKey: null, settledKey: null };
}

/**
 * What counts as new content in the body: its status, the feed's version, the menu's size, and
 * the loading and error states (each changes what sits at the column's end).
 */
export function peekContentKey({ status = null, feed = null, loading = false, error = null } = {}) {
  const version = Number(feed?.version) || 0;
  const menu = Array.isArray(feed?.menu) ? feed.menu.length : 0;
  return [status ?? "", version, menu, loading ? 1 : 0, error ? 1 : 0].join("|");
}

/** Content was (re)rendered under `contentKey`. Returns `{ state, scrollToEnd }`. */
export function followBottomOnContent(state, contentKey) {
  const prev = state ?? createFollowBottom();
  const changed = prev.contentKey !== contentKey;
  return {
    state: changed ? { ...prev, contentKey } : prev,
    scrollToEnd: prev.pinned && changed,
  };
}

/** The scroll to the end for the current content has been applied and laid out. */
export function followBottomSettled(state) {
  const prev = state ?? createFollowBottom();
  return prev.settledKey === prev.contentKey ? prev : { ...prev, settledKey: prev.contentKey };
}

// ScrollHandle metrics are logical px; the wheel delta is window px (divide by zoom).
// A positive delta scrolls toward the start, so it lowers the offset.
const AT_END_TOLERANCE = 1;

/**
 * The user turned the wheel over the column. `offset` / `contentSize` / `viewportSize` come from
 * the column's ScrollHandle; `deltaY` is the event's window-px delta. Whether the handler runs
 * before or after the area applies the wheel, the projected offset lands on the same side of
 * the end. Returns the next state.
 */
export function followBottomOnScroll(state, { offset, contentSize, viewportSize, deltaY = 0, zoom = 1 } = {}) {
  const prev = state ?? createFollowBottom();
  const viewport = Number(viewportSize?.height) || 0;
  const content = Number(contentSize?.height) || 0;
  // All zero before the first layout: nothing to judge yet.
  if (viewport <= 0 || content <= 0) return prev;
  const scale = Number(zoom) > 0 ? Number(zoom) : 1;
  const maxOffset = Math.max(0, content - viewport);
  const projected = Math.max(0, Math.min(maxOffset, (Number(offset?.y) || 0) - (Number(deltaY) || 0) / scale));
  const pinned = projected + viewport >= content - AT_END_TOLERANCE;
  return pinned === prev.pinned ? prev : { ...prev, pinned };
}

/**
 * Read where the handle sits now, between renders (a scrollbar drag moves it without a wheel
 * event). While pinned, it is trusted only once the scroll to the end for this content has
 * settled; before that the handle can still measure an older layout. Unpinned, reaching the
 * end re-pins. Returns the next state.
 */
export function followBottomOnMetrics(state, metrics = {}) {
  const prev = state ?? createFollowBottom();
  if (prev.pinned && prev.settledKey !== prev.contentKey) return prev;
  return followBottomOnScroll(prev, { ...metrics, deltaY: 0 });
}
