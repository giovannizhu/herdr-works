// Yield: the Loupe steps aside so a click or a scroll reaches the terminal natively, then comes
// back re-projected once things settle. Herdr overlays have no pointer passthrough, so this is
// how the terminal under the Loupe stays usable. GPUI-free; the view feeds it what each poll
// sees of the Target Terminal and carries out the answer.
//
// While shown, `watch` yields when the terminal moved under the Loupe because of something the
// Loupe did not do: history scrolled outside it, or a full-screen app scrolled back. While
// yielded, `settle` answers `back` once the screen and the pointer have been still long enough.

export const YIELD_TIMING = {
  // Screen position and rows unchanged this long count as settled.
  settleMs: 450,
  // A pointer working where the Loupe was keeps it away until it rests this long.
  pointerIdleMs: 700,
  // Rows that keep changing with nobody scrolling or pointing (streaming output) hold the Loupe
  // away at most this long after the last scroll, pointer move, or the Yield itself.
  streamCapMs: 2500,
  // A Yield lasts at least this long, so the Loupe never blinks.
  minYieldMs: 300,
  // After the Loupe scrolls the terminal itself (Jump), position changes are its own this long.
  ownMoveMs: 600,
};

// Matching rows needed before two reads count as the same content shifted.
const MIN_SHIFT_MATCHES = 2;

/**
 * What one poll sees of a terminal: `scroll` is `PaneInfo.scroll` (null on the alternate
 * screen), `rows` the on-screen row texts (or null). On the normal screen the position is
 * "end" while following output, else the first row in view; the alternate screen has none.
 */
export function screenView(terminal, scroll, rows) {
  let position = null;
  if (scroll) {
    const fromBottom = Number.isFinite(scroll.from_bottom) ? scroll.from_bottom : scroll.total - scroll.offset - scroll.len;
    position = fromBottom <= 0 ? "end" : scroll.offset;
  }
  return { terminal: terminal ?? null, alt: !scroll, position, rows: Array.isArray(rows) ? rows : null };
}

/** The Loupe is shown and watching from no view yet. */
export function shown(view = null) {
  return { mode: "shown", view, ownUntil: 0 };
}

/** The Loupe scrolled the terminal itself: position changes until `now + ownMoveMs` are its own. */
export function ownMove(state, now) {
  return { ...state, ownUntil: now + YIELD_TIMING.ownMoveMs };
}

function sameScreen(a, b) {
  return Boolean(a && b) && a.terminal === b.terminal && a.alt === b.alt;
}

/**
 * How many rows the content moved between two reads of one screen: positive when it moved
 * down (older text came in at the top, a scroll back), negative when it moved up. 0 when it
 * did not move or too little non-blank text matches to tell.
 */
export function rowShift(prev, rows) {
  if (!Array.isArray(prev) || !Array.isArray(rows)) return 0;
  const matches = (k) => {
    let count = 0;
    for (let i = 0; i < rows.length; i += 1) {
      const j = i - k;
      if (j >= 0 && j < prev.length && rows[i].trim() && rows[i] === prev[j]) count += 1;
    }
    return count;
  };
  let best = 0;
  let bestCount = matches(0);
  const span = Math.max(rows.length, prev.length) - 1;
  // Nearest shifts first, so a tie keeps the smaller move.
  for (let d = 1; d <= span; d += 1) {
    for (const k of [d, -d]) {
      const count = matches(k);
      if (count > bestCount) {
        best = k;
        bestCount = count;
      }
    }
  }
  return bestCount >= MIN_SHIFT_MATCHES ? best : 0;
}

/** Whether the person moved this screen: history scrolled, or a full-screen app scrolled back. */
function moved(prev, view) {
  if (!view.alt) return prev.position !== view.position;
  return rowShift(prev.rows, view.rows) > 0;
}

function sameRows(a, b) {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  return a.every((text, i) => text === b[i]);
}

/** One poll while shown: `yield` when the terminal moved under the Loupe by someone else's hand. */
export function watch(state, view, now) {
  const prev = state?.view ?? null;
  const next = { ...(state ?? shown()), mode: "shown", view };
  if (!sameScreen(prev, view) || now < next.ownUntil) return { state: next, yield: false };
  return { state: next, yield: moved(prev, view) };
}

/**
 * The Loupe steps aside. `reason`: "click" (the pointer is in use where the Loupe was, so it
 * must rest before the Loupe returns), "wheel", or "moved" (the terminal moved under it).
 */
export function yieldTo(state, reason, view, now) {
  return {
    mode: "yielded",
    reason,
    view,
    since: now,
    lastPointer: reason === "click" ? now : -Infinity,
    lastMotion: now,
    lastContent: now,
    ownUntil: state?.ownUntil ?? 0,
  };
}

/** The pointer moved or released where the Loupe was. */
export function pointerActivity(state, now) {
  return state?.mode === "yielded" ? { ...state, lastPointer: now } : state;
}

/**
 * One poll while yielded: `back` once the Loupe should return. It returns when the screen
 * position and rows have been unchanged for `settleMs` and the pointer idle for
 * `pointerIdleMs`; rows that keep changing with no scroll or pointer (streaming) delay it by
 * at most `streamCapMs`. Focus moving to another terminal or screen brings it back at once.
 */
export function settle(state, view, now) {
  if (state?.mode !== "yielded") return { state, back: false };
  const prev = state.view;
  if (!sameScreen(prev, view)) return { state: shown(view), back: true };
  const next = { ...state, view };
  if (moved(prev, view)) next.lastMotion = now;
  if (!sameRows(prev.rows, view.rows)) next.lastContent = now;
  const T = YIELD_TIMING;
  const user = Math.max(next.since, next.lastMotion, next.lastPointer);
  const back = now - next.since >= T.minYieldMs
    && now - next.lastPointer >= T.pointerIdleMs
    && now - next.lastMotion >= T.settleMs
    && (now - next.lastContent >= T.settleMs || now - user >= T.streamCapMs);
  return back ? { state: shown(view), back: true } : { state: next, back: false };
}
