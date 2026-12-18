// What a live agent changes in the Loupe: while it is `working`, the tail paragraph waits until
// its text has held still for about a second (it stays muted original text and costs nothing);
// while it is `blocked` on a numbered menu, the prompt and its choices become one blocked slot.
// Attention kinds (`streaming`, `blocked`) only ever follow the agent's reported status.
// GPUI-free; the Loupe Engine calls it after the prose slots have their translation state.

import { createSlotResolver, isPendingTranslation, slotWorkKeys } from "./slot-translation.js";

// Text reads come every 500 ms, so a paragraph seen this long ago has survived a second read.
export const SETTLE_MS = 900;

/**
 * Marks the tail paragraph as `streaming` while it is still changing and drops its work. Only the
 * tail (`tailRow`: the first row of the last prose paragraph read) streams; a paragraph above it
 * is finished even when the Loupe sees it for the first time (opened mid-work, or scrolled).
 * `fingerprints` (from the previous projection) maps paragraph text to when it was first seen.
 * Returns `{ slots, work, fingerprints }` with the fingerprints for the next projection.
 */
export function settleSlots({ slots, work }, { status, fingerprints, now, tailRow }) {
  const at = Number.isFinite(Number(now)) ? Number(now) : 0;
  const seen = fingerprints && typeof fingerprints === "object" ? fingerprints : {};
  const next = {};
  const held = new Set();
  const out = slots.map((slot) => {
    if (slot.kind !== "prose" || typeof slot.text !== "string") return slot;
    const since = Number.isFinite(seen[slot.text]) ? seen[slot.text] : at;
    next[slot.text] = since;
    if (status !== "working" || !isPendingTranslation(slot) || slot.rowFrom !== tailRow || at - since >= SETTLE_MS) return slot;
    for (const key of slotWorkKeys(slot)) held.add(key);
    return { ...slot, kind: "streaming" };
  });
  return { slots: out, work: work.filter((item) => !held.has(item.key)), fingerprints: next };
}

/** `slot` without the rows inside [from, to), as Passthrough: what is left of a cut paragraph. */
function clipped(slot, from, to, rowTop, rowHeight) {
  const parts = [];
  const keep = (a, b) => {
    if (b <= a) return;
    parts.push({
      kind: "passthrough",
      rowFrom: a,
      rowTo: b,
      top: Math.round(rowTop(a) * 100) / 100,
      height: Math.round((b - a) * rowHeight * 100) / 100,
      original: slot.original.slice(a - slot.rowFrom, b - slot.rowFrom),
    });
  };
  keep(slot.rowFrom, Math.min(slot.rowTo, from));
  keep(Math.max(slot.rowFrom, to), slot.rowTo);
  return parts;
}

/**
 * The blocked menu's part of the projection. While the agent reports `blocked` and `menu` (from
 * the segmenter) lies wholly inside the Loupe, its rows become one `blocked` slot carrying the
 * question, the lines between it and the menu, and the choices, each with its translation.
 * Otherwise the HUD is told the menu is outside, with where to move the Loupe (`rect`, inside
 * the main block) or how far to scroll the terminal down (`scrollLines`) to bring it into view.
 * `geo`: `{ rowTop(row), rowHeight, touches(row), onScreen(row), loupe, mainHeight, scroll }`.
 * Returns `{ slots, work, blockedOutside, blockedJump }`.
 */
export function blockSlots({ slots, work }, { status, menu, snapshot, geo }) {
  if (status !== "blocked") return { slots, work, blockedOutside: false, blockedJump: null };
  const fromBottom = Number(geo.scroll?.from_bottom) || 0;
  if (!menu) {
    const jump = fromBottom > 0 ? { scrollLines: fromBottom } : null;
    return { slots, work, blockedOutside: Boolean(jump), blockedJump: jump };
  }
  const { rowFrom, rowTo } = menu;
  const kept = slots.flatMap((slot) => {
    if (slot.rowTo <= rowFrom || slot.rowFrom >= rowTo) return [slot];
    return clipped(slot, rowFrom, rowTo, geo.rowTop, geo.rowHeight);
  });
  const keys = new Set(kept.flatMap(slotWorkKeys));
  const nextWork = work.filter((item) => keys.has(item.key));
  const menuRows = [];
  for (let row = menu.menuFrom; row < rowTo; row += 1) menuRows.push(row);
  if (!menuRows.every(geo.touches)) {
    let jump = null;
    if (menuRows.every(geo.onScreen)) {
      const height = Math.min(geo.mainHeight, Math.max(geo.loupe.height, (rowTo - rowFrom + 2) * geo.rowHeight));
      const bottom = geo.rowTop(rowTo) + geo.loupe.top + geo.rowHeight;
      const top = Math.min(geo.mainHeight - height, Math.max(0, bottom - height));
      jump = { rect: { top: Math.round(top * 100) / 100, height: Math.round(height * 100) / 100 } };
    } else if (fromBottom > 0) {
      jump = { scrollLines: fromBottom };
    }
    return { slots: kept, work: nextWork, blockedOutside: true, blockedJump: jump };
  }
  const resolver = createSlotResolver(snapshot, nextWork);
  const translate = (text) => {
    const { key, translated } = resolver.resolveText(text);
    return { key, translated };
  };
  const prompt = menu.prompt ? { text: menu.prompt, ...translate(menu.prompt) } : null;
  const choices = menu.choices.map((choice) => {
    const { key, translated } = translate(choice.label);
    return { key: choice.key, label: choice.label, labelKey: key, translated };
  });
  const slot = {
    kind: "blocked",
    rowFrom,
    rowTo,
    top: Math.round(geo.rowTop(rowFrom) * 100) / 100,
    height: Math.round((rowTo - rowFrom) * geo.rowHeight * 100) / 100,
    prompt,
    detail: menu.detail,
    choices,
  };
  const out = [...kept.filter((s) => s.rowFrom < rowFrom), slot, ...kept.filter((s) => s.rowFrom >= rowTo)];
  return { slots: out, work: resolver.work, blockedOutside: false, blockedJump: null };
}
