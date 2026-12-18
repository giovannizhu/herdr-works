// Draws cost control inside the Loupe: a folded paragraph (Cost Breaker) with its head and tail
// translations around an inline `Translate remaining (~N chars)` control, and the HUD's Soft Cap
// warning and manual-only chips. Renders strictly from the Loupe Engine projection; user-action
// callbacks call the translation runtime, and the next poll redraws with the result. Attention
// colours are never used here: cost is not agent state.

import { div } from "gpui-kit";
import { createTranslator } from "./core/i18n.js";
import {
  FOLD_CONTROL_HEIGHT,
  FOLD_CONTROL_MARGIN,
  PROSE_LINE,
  PROSE_SIZE,
  TEXT_RIGHT_INSET,
} from "./core/overflow.js";
import { withManualOnly } from "./core/settings.js";
import { approxChars, shortChars } from "./core/usage-meter.js";
import { translatedPieces } from "./translated-text.js";
import { requestTranslation, unfold, updateSettings } from "./translation-runtime.js";

const EN_TR = createTranslator("en");

function hudButton(t, id, label, onPress) {
  return div()
    .id(id)
    .px(5)
    .rounded(3)
    .border_1()
    .border_color(t.border)
    .text_color(t.accent)
    .cursor_pointer()
    .hover((s) => s.bg(t.hover))
    // Stopped, so the button neither drags the Loupe nor gives it the keyboard.
    .on_mouse_down("left", (_event, cx) => {
      cx.stop_propagation();
      onPress();
      cx.notify();
    })
    .child(label);
}

/**
 * HUD parts for cost: past the Soft Cap a `Soft Cap · 452K/450K` chip and a `Manual only` offer;
 * in manual-only mode a `Manual` chip and `Translate (N)` for what is waiting on screen.
 */
export function costChips(t, projection, tr = EN_TR) {
  const cost = projection.hud?.cost;
  if (!cost || projection.quiet) return [];
  const parts = [];
  if (cost.overCap) {
    parts.push(div()
      .id("hud-softcap")
      .px(5)
      .rounded(3)
      .border_1()
      .border_color(t.accent)
      .text_color(t.foreground)
      .child(tr("hud.softCap", { billed: shortChars(cost.billed), cap: shortChars(cost.softCap) })));
  }
  if (cost.manualOnly) {
    parts.push(div().id("hud-manual").px(5).rounded(3).border_1().border_color(t.border).text_color(t.muted).child(tr("hud.manual")));
    const keys = (projection.work ?? []).map((item) => item.key);
    if (keys.length) parts.push(hudButton(t, "hud-translate", tr("hud.translateCount", { count: keys.length }), () => requestTranslation(keys)));
  } else if (cost.overCap) {
    parts.push(hudButton(t, "hud-manual-only", tr("hud.manualOnly"), () => updateSettings((s) => withManualOnly(s, true))));
  }
  return parts;
}

function waiting(t, id, text) {
  return div().id(id).w_full().text_size(PROSE_SIZE).line_height(`${PROSE_LINE}px`).text_color(t.muted).child(text);
}

// A head or tail gives up its height first when the visible part is short; the control keeps its own.
function shrinkable(el) {
  return el.flex_shrink(1).min_h(0).overflow_hidden();
}

/**
 * A folded slot: the head translation, the `Translate remaining (~N chars)` control, and the
 * tail translation, placed by the Loupe Engine (`slot.fold.place`, core/overflow.js) within the
 * part of the paragraph's rows the Loupe shows, on the slot's own background. Too little of it in
 * view leaves only the control.
 */
export function foldedSlot(t, projection, slot, look, tr = EN_TR) {
  const { head, tail, remaining, place } = slot.fold;
  const control = div()
    .id(`unfold-${slot.rowFrom}`)
    .h(FOLD_CONTROL_HEIGHT)
    .px(10)
    .my(FOLD_CONTROL_MARGIN)
    .flex()
    .flex_none()
    .items_center()
    .self_start()
    .rounded(5)
    .border_1()
    .border_color(t.border)
    .bg(t.raised)
    .text_size(12)
    .text_color(t.accent)
    .cursor_pointer()
    .hover((s) => s.bg(t.hover))
    .on_mouse_down("left", (_event, cx) => {
      cx.stop_propagation();
      unfold(slot.key, [head.key, slot.fold.middle.key, tail.key]);
      cx.notify();
    })
    .child(tr("fold.translateRemaining", { chars: approxChars(remaining) }));
  const id = `fold-${slot.rowFrom}`;
  const box = place ?? { offset: 0, height: slot.fit?.height ?? slot.height, controlOnly: false };
  const piece = (part, name) => shrinkable(part.runs
    ? translatedPieces(t, `${id}-${name}`, part.runs, look, PROSE_SIZE, PROSE_LINE).w_full()
    : waiting(t, `${id}-${name}`, tr.msg(part.placeholder)));
  const column = div()
    .id(id)
    .absolute()
    .top(box.offset)
    .h(box.height)
    .left(projection.textLeft)
    .right(TEXT_RIGHT_INSET)
    .overflow_hidden()
    .flex()
    .flex_col()
    .children(box.controlOnly ? [control] : [piece(head, "head"), control, piece(tail, "tail")]);
  return div().id(`slot-wrap-${slot.rowFrom}`).absolute().top(0).left(0).size_full().child(column);
}
