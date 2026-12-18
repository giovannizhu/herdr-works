// Where the Composer hangs: under the Loupe's bottom edge, flipped above its top edge when the
// window has no room below. Logical px, GPUI-free.

const INSET = 12;
const GAP = 6;
// Space kept clear at the window's bottom (the status bar sits there).
const BOTTOM_MARGIN = 4;

/**
 * `composerPlace({ frame, main, windowHeight, height })` -> `{ x, y, width, height, above }` or
 * null. `frame`: the Loupe's rect; `windowHeight`: the window's height in logical px.
 */
export function composerPlace({ frame, main = null, windowHeight, height }) {
  if (!frame || !(height > 0)) return null;
  const left = frame.x + INSET;
  const width = Math.max(0, frame.width - 2 * INSET);
  const bottomLimit = (Number(windowHeight) > 0 ? Number(windowHeight) : (main ? main.y + main.height : Infinity)) - BOTTOM_MARGIN;
  const below = frame.y + frame.height + GAP;
  const above = frame.y - GAP - height;
  if (below + height <= bottomLimit) return { x: left, y: below, width, height, above: false };
  if (above >= 0) return { x: left, y: above, width, height, above: true };
  // Neither side fits: sit inside the Loupe at the bottom of the window.
  return { x: left, y: Math.max(0, bottomLimit - height), width, height, above: false };
}
