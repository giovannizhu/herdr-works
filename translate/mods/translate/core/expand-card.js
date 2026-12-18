// Where the "Expand full translation" card opens and how big it is. The card is a popup over the
// main block rather than part of the Loupe, so a short Loupe never clips it; it lines its text up
// with the slot it expands and scrolls once the translation is taller than its cap. GPUI-free.

import { BASE_TYPE, estimateTextHeight } from "./overflow.js";

export const CARD_MAX_WIDTH = 560;
export const CARD_MAX_HEIGHT = 360;
export const CARD_HEADER = 32;
export const CARD_PAD = 12;
// Room kept for the body's scrollbar so wrapping does not change when it appears.
export const CARD_SCROLLBAR = 10;
// Space kept between the card and the main block's sides.
const SIDE_MARGIN = 12;

const round2 = (n) => Math.round(n * 100) / 100;
const clamp = (value, low, high) => Math.min(Math.max(value, low), Math.max(low, high));

/**
 * The card for one clamped slot: `{ at, width, height, scrolls }`, `at` in window px (where
 * `openOverlay` places a popup) and the size in logical px. `main` and `frame` (the Loupe) are
 * `{ x, y, width, height }` in logical px; `slotTop` is the slot's top inside the Loupe.
 */
export function expandCardRect({ runs, main, frame, textLeft, slotTop, zoom = 1, estimate = estimateTextHeight }) {
  const width = Math.min(CARD_MAX_WIDTH, main.width - 2 * SIDE_MARGIN);
  const textWidth = width - 2 * CARD_PAD - CARD_SCROLLBAR;
  const body = estimate(runs, { width: textWidth, ...BASE_TYPE }).height + 2 * CARD_PAD;
  const cap = Math.min(CARD_MAX_HEIGHT, main.height - 2 * SIDE_MARGIN);
  const height = Math.min(CARD_HEADER + body, cap);
  const x = clamp(frame.x + textLeft - CARD_PAD, main.x, main.x + main.width - width);
  const y = clamp(frame.y + slotTop, main.y, main.y + main.height - height);
  return {
    at: { x: round2(x * zoom), y: round2(y * zoom) },
    width: round2(width),
    height: round2(height),
    scrolls: CARD_HEADER + body > cap,
  };
}
