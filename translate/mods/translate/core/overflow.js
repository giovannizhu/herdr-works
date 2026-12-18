// Overflow cascade (Strategy C): how a translation longer than its rows still fits. L1 absorbs
// into the slot and the slack below it, L2 steps the type down (never under 11.5px), L3 pushes
// later slots down within a 46px budget, and L4 clamps the text and offers the full translation
// in a card. Passthrough and blocked slots are anchors: they never move, so drift must heal
// before them.
// GPUI exposes no text measurement, so heights come from one replaceable estimator. GPUI-free.

import { isWideChar, layoutLines, prefixWidth } from "./line-structure.js";

// Advance widths in em. CJK (and other full-width) characters are square; Latin prose averages
// a little over half an em; Shielded Spans are drawn in the terminal's monospace font.
const WIDE_EM = 1;
const NARROW_EM = 0.55;
const MONO_EM = 0.6;
const EPSILON = 1e-6;

const round2 = (n) => Math.round(n * 100) / 100;

function pieceWidth(text, fontSize, shielded) {
  let em = 0;
  for (const ch of text) em += shielded ? MONO_EM : isWideChar(ch) ? WIDE_EM : NARROW_EM;
  return em * fontSize;
}

/** Lines one line of wrappable pieces takes at `width`: greedy, a Shielded Span never broken. */
function wrappedLines(pieces, width, fontSize) {
  let lines = 1;
  let used = 0;
  for (const piece of pieces) {
    // Trailing blanks may hang past the edge, so only the visible part has to fit.
    const visible = pieceWidth(piece.shielded ? piece.text : piece.text.trimEnd(), fontSize, piece.shielded);
    const full = pieceWidth(piece.text, fontSize, piece.shielded);
    if (used > 0 && used + visible > width + EPSILON) {
      lines += 1;
      used = 0;
    }
    used += full;
  }
  return lines;
}

/**
 * Lines and height (logical px) of `text` (a string, or translated `[{ text, shielded }]` runs)
 * laid out like the Loupe lays it out: one block per line of its Line Structure, the line's
 * indentation and marker in a column of their own and the words wrapping beside it (a hanging
 * indent); greedy wrapping between words and between wide characters, a Shielded Span never broken.
 * `box`: `{ width, fontSize, lineHeight }`, line height as a multiple of the font size.
 */
export function estimateTextHeight(text, { width, fontSize, lineHeight }) {
  let lines = 0;
  for (const line of layoutLines(text)) {
    lines += wrappedLines(line.pieces, width - prefixWidth(line.prefix, fontSize), fontSize);
  }
  lines = Math.max(1, lines);
  return { lines, height: round2(lines * round2(fontSize * lineHeight)) };
}

// L1 base type, then the L2 steps; the last step is the 11.5px floor with tight leading.
export const BASE_TYPE = { fontSize: 13.5, lineHeight: 1.48 };
// Canonical prose metrics shared across translated slots, folded slots, and the Expand card.
export const PROSE_SIZE = BASE_TYPE.fontSize;
export const PROSE_LINE = round2(BASE_TYPE.fontSize * BASE_TYPE.lineHeight);
export const TYPE_STEPS = [
  { fontSize: 13.0, lineHeight: 1.34 },
  { fontSize: 12.5, lineHeight: 1.28 },
  { fontSize: 12.0, lineHeight: 1.26 },
  { fontSize: 11.5, lineHeight: 1.24 },
];
const FLOOR_TYPE = TYPE_STEPS[TYPE_STEPS.length - 1];
// Space kept between a pushed slot and the one above it.
const GAP = 5;
// How far one slot may push the next (L3) before it is clamped instead (L4).
export const PUSH_BUDGET = 46;
// How far a clamped (L4) slot may still reach past its room.
const CLAMP_REACH = 28;
// Height of the "Expand full translation" bar under clamped text.
export const EXPAND_BAR = 22;
// Translated prose, agent cards, and HUD chrome stop this far short of the Loupe's right edge.
export const TEXT_RIGHT_INSET = 12;
// Loupe chrome geometry: the HUD at the top right, the hover Copy strip on a translated slot,
// the error strip at the top left, and the Cost Breaker `Translate remaining` control.
export const HUD_TOP = 6;
export const HUD_HEIGHT = 24;
const HUD_GAP = 2;
export const HUD_BAND = HUD_TOP + HUD_HEIGHT + HUD_GAP;
export const COPY_STRIP_HEIGHT = 20;
export const ERROR_STRIP_TOP = 8;
export const ERROR_STRIP_HEIGHT = 26;
export const ERROR_STRIP_BAND = ERROR_STRIP_TOP + ERROR_STRIP_HEIGHT + 4;
export const FOLD_CONTROL_HEIGHT = 22;
export const FOLD_CONTROL_MARGIN = 4;
const FOLD_CONTROL_BAND = FOLD_CONTROL_HEIGHT + 2 * FOLD_CONTROL_MARGIN;

const lineOf = (type) => round2(type.fontSize * type.lineHeight);
const translated = (slot) => slot.state === "translated" && Array.isArray(slot.runs);
// Passthrough Slots show real terminal pixels and a blocked slot's card sits over the menu rows
// it answers, so neither may move.
const isAnchor = (slot) => slot.kind === "passthrough" || slot.kind === "blocked";

/**
 * How far each slot may be pushed down without anything after it reaching the next anchor:
 * an anchor takes no push; a slot takes the push its slack (less the gap) and the next slot can
 * absorb. Every slot is counted at its own row height, the least it can take.
 */
function pushCapacities(slots, after) {
  const caps = new Array(slots.length);
  let next = after.anchor ? 0 : Infinity;
  for (let i = slots.length - 1; i >= 0; i -= 1) {
    const slot = slots[i];
    const nextTop = i + 1 < slots.length ? slots[i + 1].top : after.top;
    caps[i] = isAnchor(slot) ? 0 : Math.max(0, nextTop - (slot.top + slot.height) - GAP + next);
    next = caps[i];
  }
  return caps;
}

/** Type and height for a translated slot with `room` before the next one and `limit` before an anchor. */
function fitTranslation(slot, room, limit, width, estimate) {
  const measure = (type) => estimate(slot.runs, { width, ...type }).height;
  for (const [level, type] of [["L1", BASE_TYPE], ...TYPE_STEPS.map((step) => ["L2", step])]) {
    const height = measure(type);
    if (height <= room) return { level, ...type, height };
  }
  const floor = measure(FLOOR_TYPE);
  if (floor <= Math.min(room + PUSH_BUDGET, limit)) return { level: "L3", ...FLOOR_TYPE, height: floor };
  const linePx = lineOf(FLOOR_TYPE);
  const available = Math.min(room + CLAMP_REACH, limit);
  const clampLines = Math.max(1, Math.floor((available - EXPAND_BAR) / linePx));
  let height = round2(clampLines * linePx + EXPAND_BAR);
  // Too little room for a bar under the text: the Expand control sits over its last line.
  if (height > available) height = round2(Math.max(clampLines * linePx, available));
  return { level: "L4", ...FLOOR_TYPE, height, clampLines, expandable: true };
}

/** Copy strip's offset from its slot's top so the HUD at the top right never covers it. */
function copyStripOffset(fitTop, fitHeight, hud) {
  if (!hud) return 0;
  const clear = HUD_BAND - fitTop;
  if (clear <= 0) return 0;
  return round2(Math.max(0, Math.min(clear, fitHeight - COPY_STRIP_HEIGHT)));
}

/**
 * Where a folded paragraph's head / `Translate remaining` / tail column sits within the part of
 * it the Loupe shows, keeping clear of `reserveTop` (the HUD and, while showing, the error strip)
 * and never leaving the paragraph's own rows.
 */
function placeFoldColumn({ top, height, viewHeight, reserveTop }) {
  const visibleTop = Math.max(top, top < reserveTop ? reserveTop : 0, 0);
  const visibleBottom = Math.min(top + height, viewHeight);
  const visible = Math.max(0, visibleBottom - visibleTop);
  const controlOnly = visible < FOLD_CONTROL_BAND + 2 * PROSE_LINE;
  const columnHeight = Math.min(height, Math.max(visible, controlOnly ? FOLD_CONTROL_BAND : 0));
  const offset = Math.max(0, Math.min(visibleTop - top, height - columnHeight));
  return { offset: round2(offset), height: round2(columnHeight), controlOnly };
}

/**
 * Lays out the Loupe's slots (in row order, tops and heights in Loupe px) and adds `fit` to each:
 * `{ level, top, height, push }`, where `level` is "L1".."L4" for a translated slot and null
 * otherwise, and `push` is how far the slot moved down from its rows. Translated slots also get
 * `fontSize`, `lineHeight` (a multiple of the font size), `linePx`, `copyStripTop`, and on L4
 * `clampLines` and `expandable`. Folded slots also get `fold.place` (`{ offset, height,
 * controlOnly }`). `after`: `{ top, anchor }`, the next paragraph past the last slot (an anchor
 * when it can't move). `width`: the translated text's width. `estimate`: the text measure.
 * `error`: whether the error strip is showing (reserves `ERROR_STRIP_BAND`). `hud`: whether the
 * HUD is showing (clears the Copy strip and folded columns below `HUD_BAND`). `viewHeight`: the
 * Loupe's logical height. `reserveTop`: optional extra band at the Loupe's top kept for its own
 * chrome; a slot that starts in it is pushed below it. A slot that starts above the Loupe stays
 * where it is: pushing it would drag its whole height over the slots below.
 */
export function solveOverflow(slots, { width, after, estimate = estimateTextHeight, reserveTop = 0, hud = false, error = false, viewHeight = Infinity }) {
  const end = after ?? { top: Infinity, anchor: false };
  const slotReserve = Math.max(error ? ERROR_STRIP_BAND : 0, Math.max(0, Number(reserveTop) || 0));
  const foldReserve = Math.max(hud ? HUD_BAND : 0, slotReserve);
  const caps = pushCapacities(slots, end);
  let prevBottom = -Infinity;
  let prevOverflowed = false;
  return slots.map((slot, i) => {
    const nextTop = i + 1 < slots.length ? slots[i + 1].top : end.top;
    const nextCap = i + 1 < slots.length ? caps[i + 1] : end.anchor ? 0 : Infinity;
    // A slot that spilled past its own rows keeps the gap to the next one.
    let startY = !isAnchor(slot) && prevOverflowed ? Math.max(slot.top, prevBottom + GAP) : slot.top;
    if (!isAnchor(slot) && slot.top >= 0 && startY < slotReserve) startY = slotReserve;
    const push = round2(startY - slot.top);
    const ownBottom = startY + slot.height;
    // The lowest this slot may end without pushing an anchor.
    const limit = Math.max(ownBottom, nextTop - GAP + nextCap) - startY;
    let fit = { level: null, top: round2(startY), height: slot.height, push };
    if (translated(slot)) {
      const room = Math.min(limit, Math.max(slot.height, nextTop - startY - GAP));
      const type = fitTranslation(slot, room, limit, width, estimate);
      fit = { ...fit, ...type, linePx: lineOf(type) };
      fit.copyStripTop = copyStripOffset(fit.top, fit.height, hud);
    }
    prevBottom = startY + fit.height;
    prevOverflowed = prevBottom > slot.top + slot.height;
    if (slot.state === "folded" && slot.fold) {
      const place = placeFoldColumn({ top: fit.top, height: fit.height, viewHeight, reserveTop: foldReserve });
      return { ...slot, fit, fold: { ...slot.fold, place } };
    }
    return { ...slot, fit };
  });
}
