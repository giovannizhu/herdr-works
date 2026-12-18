// Draws translation inside the Loupe: a translated slot over its muted original (cross-fading in
// when the translation arrives), the inline Setup card for a first v2 key, and the non-blocking
// error strip. Pure element building; main.js owns the state and handlers.

import { div } from "gpui-kit";
import { Input } from "gpui-base";
import { errorMessage } from "./core/error-text.js";
import { createTranslator } from "./core/i18n.js";
import { foldedSlot } from "./cost-view.js";
import { translatedPieces } from "./translated-text.js";
import {
  ERROR_STRIP_HEIGHT,
  ERROR_STRIP_TOP,
  PROSE_LINE,
  PROSE_SIZE,
  TEXT_RIGHT_INSET,
} from "./core/overflow.js";
import { copyStrip, expandControl } from "./slot-actions.js";
import { button } from "./view-kit.js";

const EN_TR = createTranslator("en");

const FADE = { duration: 120, easing: "ease-out" };
const CARD_WIDTH = 460;
const CARD_HEIGHT = 168;

function translatedText(t, slot, look, projection) {
  const fit = slot.fit ?? {};
  const fontSize = fit.fontSize ?? PROSE_SIZE;
  const linePx = fit.linePx ?? PROSE_LINE;
  const text = translatedPieces(t, `tr-text-${slot.rowFrom}`, slot.runs, look, fontSize, linePx)
    .absolute()
    .left(projection.textLeft)
    .right(TEXT_RIGHT_INSET)
    .top(0);
  // L4 clamps to whole lines; the Expand control offers the rest.
  return fit.level === "L4" ? text.h(fit.clampLines * linePx).overflow_hidden() : text.min_h(slot.height);
}

/** The Copy strip and, on a clamped slot, the Expand control; none without `actions`. */
function slotControls(t, projection, slot, actions, tr) {
  if (!actions) return [];
  const top = slot.fit?.copyStripTop ?? 0;
  const controls = [copyStrip(t, slot, actions, top, tr)];
  if (slot.fit?.level === "L4") controls.unshift(expandControl(t, slot, projection.textLeft, actions.onExpand, TEXT_RIGHT_INSET, tr));
  return controls;
}

/**
 * One slot's painted content: a translated slot's translation, faded in over its rows; any other
 * slot draws nothing here, leaving the live terminal to show through (loupe-view.js).
 * `actions` (optional): `{ hovered, copied, onCopy(slot, cx), onExpand(slot, cx) }` for the
 * translated slot's Copy strip and Expand control.
 */
export function decorateSlot(t, projection, slot, look, actions = null, tr = EN_TR) {
  if (slot.state === "folded") return foldedSlot(t, projection, slot, look, tr);
  const translated = slot.state === "translated";
  const translation = div()
    .id(`tr-${slot.rowFrom}`)
    .absolute()
    .left(0)
    .right(0)
    .top(0)
    .opacity(translated ? 1 : 0)
    .transition("opacity", FADE)
    .size_full()
    .children(translated ? [translatedText(t, slot, look, projection), ...slotControls(t, projection, slot, actions, tr)] : []);
  return div()
    .id(`slot-wrap-${slot.rowFrom}`)
    .absolute()
    .top(0)
    .left(0)
    .size_full()
    .child(translation);
}

// The full path fits beside `Save key` alone; with `Cancel` too it would clip.
function savedHint(setup, tr) {
  return setup.onCancel ? tr("setup.savedHintShort") : tr("setup.savedHintFull");
}

/**
 * The inline Setup card shown while no credentials exist.
 * `setup`: `{ input, saving, message, onSave(cx), onCancel?(cx) }`.
 */
export function setupCard(t, setup, tr = EN_TR) {
  const actions = [button(t, "setup-save", setup.saving ? tr("common.saving") : tr("setup.saveKey"), setup.onSave, { solid: true })];
  if (setup.onCancel) actions.unshift(button(t, "setup-cancel", tr("common.cancel"), setup.onCancel));
  const card = div()
    .id("setup-card")
    .w(CARD_WIDTH)
    .h(CARD_HEIGHT)
    .p(14)
    .flex()
    .flex_col()
    .gap(8)
    .rounded(8)
    .border_1()
    .border_color(t.border)
    .bg(t.popover)
    .shadow_md()
    .on_mouse_down("left", (_event, cx) => cx.stop_propagation())
    .child(div().text_size(13).text_color(t.foreground).child(tr("setup.title")))
    .child(div().text_size(12).text_color(t.muted).child(tr("setup.prompt")))
    .child(
      Input.new(setup.input)
        .w_full()
        .h(28)
        .px(8)
        .rounded(5)
        .border_1()
        .border_color(t.input ?? t.border)
        .bg(t.background)
        .text_size(12)
        .text_color(t.foreground),
    )
    .child(
      div()
        .flex()
        .flex_row()
        .items_center()
        .gap(8)
        .child(div().flex_1().min_w(0).text_size(11).line_height("14px").text_color(t.muted).whitespace_normal().overflow_hidden().child(setup.message ? tr.msg(setup.message) : savedHint(setup, tr)))
        .children(actions),
    );
  return div()
    .id("setup-layer")
    .absolute()
    .left(0)
    .right(0)
    .top(0)
    .bottom(0)
    .flex()
    .items_center()
    .justify_center()
    .child(card);
}

/**
 * The non-blocking error strip with Retry and Settings.
 * `strip`: `{ error, provider?, onRetry(cx), onSettings(cx) }`.
 */
export function errorStrip(t, strip, tr = EN_TR) {
  return div()
    .id("error-strip")
    .absolute()
    .top(ERROR_STRIP_TOP)
    .left(12)
    .h(ERROR_STRIP_HEIGHT)
    .pl(10)
    .pr(2)
    .flex()
    .flex_row()
    .items_center()
    .gap(8)
    .rounded(6)
    .border_1()
    .border_color(t.border)
    .bg(t.popover)
    .on_mouse_down("left", (_event, cx) => cx.stop_propagation())
    .child(div().text_size(12).text_color(t.foreground).whitespace_nowrap().child(tr.msg(errorMessage(strip.error, strip.provider))))
    .child(button(t, "error-retry", tr("error.retry"), strip.onRetry))
    .child(button(t, "error-settings", tr("common.settings"), strip.onSettings));
}
