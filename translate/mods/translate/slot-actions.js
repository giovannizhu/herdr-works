// Controls drawn on a translated slot: the hover Copy strip and, on a clamped (L4) slot, the
// "Expand full translation" control. Both are absolutely placed over the slot, so showing them
// never moves a line of text. Pure element building; main.js owns the state and handlers.

import { div, svg } from "gpui-kit";
import { createTranslator } from "./core/i18n.js";
import { COPY_STRIP_HEIGHT, EXPAND_BAR } from "./core/overflow.js";

const EN_TR = createTranslator("en");

const STRIP_HEIGHT = COPY_STRIP_HEIGHT;
const ICON = 12;
const FADE = { duration: 120, easing: "ease-out" };
export const COPY_ICON = "mods/translate/copy.svg";

const withAlpha = (color, alpha) => (typeof color === "string" && /^#[0-9a-fA-F]{6}$/.test(color) ? `${color}${alpha}` : color);

/** The translation as plain text, Shielded Spans included. */
export function runsText(runs) {
  return (Array.isArray(runs) ? runs : []).map((run) => run.text).join("");
}

/**
 * The Copy strip at the slot's top right. It is always laid out and only fades in while the slot
 * is hovered (or just copied), so revealing it shifts nothing.
 * `actions`: `{ hovered, copied, onCopy(slot, cx) }`. `top`: its offset from the slot's top.
 */
export function copyStrip(t, slot, actions, top = 0, tr = EN_TR) {
  const copied = actions.copied === slot.key;
  const shown = copied || actions.hovered === slot.key;
  return div()
    .id(`copy-${slot.rowFrom}`)
    .absolute()
    .top(top)
    .right(4)
    .h(STRIP_HEIGHT)
    .px(6)
    .flex()
    .flex_row()
    .items_center()
    .gap(4)
    .rounded(4)
    .border_1()
    .border_color(t.border)
    .bg(t.popover)
    .text_size(11)
    .text_color(copied ? t.accent : t.muted)
    .cursor_pointer()
    .opacity(shown ? 1 : 0)
    .transition("opacity", FADE)
    .hover((s) => s.text_color(t.foreground))
    .on_mouse_down("left", (_event, cx) => {
      cx.stop_propagation();
      actions.onCopy(slot, cx);
    })
    .child(svg(COPY_ICON).size(ICON).flex_none())
    .child(copied ? tr("common.copied") : tr("common.copy"));
}

/**
 * The Expand control of a clamped slot: a bar under the clamped lines, or, when the slot had no
 * room for one, a chip over the end of the last line.
 * `textLeft`: where the slot's text starts. `onExpand(slot, cx)`.
 */
export function expandControl(t, slot, textLeft, onExpand, rightInset, tr = EN_TR) {
  const fit = slot.fit;
  const textHeight = fit.clampLines * fit.linePx;
  const inline = fit.height + 0.01 < textHeight + EXPAND_BAR;
  const control = div()
    .id(`expand-${slot.rowFrom}`)
    .absolute()
    .bottom(inline ? 0 : (EXPAND_BAR - STRIP_HEIGHT) / 2)
    .h(STRIP_HEIGHT)
    .px(6)
    .flex()
    .items_center()
    .rounded(4)
    .text_size(11)
    .text_color(t.accent)
    .cursor_pointer()
    .hover((s) => s.bg(t.hover))
    .on_mouse_down("left", (_event, cx) => {
      cx.stop_propagation();
      onExpand(slot, cx);
    })
    .child(tr("slot.expand"));
  // The bar lines its label up with the text above it; the chip covers the line it sits on.
  return inline ? control.right(rightInset).bg(withAlpha(t.background, "f5")) : control.left(textLeft - 6);
}
