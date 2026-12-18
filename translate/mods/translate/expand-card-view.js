// The "Expand full translation" card: a popup (role "card") showing one clamped slot's whole
// translation in a scrollable body, with Copy and Close. Herdr closes a popup on Esc and on a
// click beside it; the card also closes itself on Esc while it holds the keyboard.
// `kind: "popup"` sizes its host to the content, so the root carries the explicit pixel height
// computed by core/expand-card.js (CONTRIBUTING.md §5.1).

import { div, svg } from "gpui-kit";
import { createTranslator } from "./core/i18n.js";
import { PROSE_LINE, PROSE_SIZE } from "./core/overflow.js";
import { CARD_HEADER, CARD_PAD } from "./core/expand-card.js";
import { COPY_ICON } from "./slot-actions.js";
import { translatedPieces } from "./translated-text.js";

const EN_TR = createTranslator("en");

function headerButton(t, id, onPress, children) {
  return div()
    .id(id)
    .h(22)
    .px(8)
    .flex()
    .flex_none()
    .flex_row()
    .items_center()
    .gap(4)
    .rounded(5)
    .text_size(12)
    .text_color(t.muted)
    .cursor_pointer()
    .hover((s) => s.bg(t.hover).text_color(t.foreground))
    .on_mouse_down("left", (_event, cx) => {
      cx.stop_propagation();
      onPress(cx);
    })
    .children(children);
}

/**
 * `card`: `{ runs, height, look, copied, scroll, focus, onCopy(cx), onClose(cx) }`; `height` is
 * the popup's logical height, `scroll` a ScrollHandle, `focus` a focus handle (optional).
 */
export function renderExpandCard(t, card, tr = EN_TR) {
  const header = div()
    .id("card-header")
    .h(CARD_HEADER)
    .flex_none()
    .pl(CARD_PAD)
    .pr(6)
    .flex()
    .flex_row()
    .items_center()
    .gap(4)
    .border_b_1()
    .border_color(t.border)
    .child(div().flex_1().min_w(0).text_size(12).text_color(t.muted).whitespace_nowrap().overflow_hidden().child(tr("expandCard.title")))
    .child(headerButton(t, "card-copy", card.onCopy, [
      svg(COPY_ICON).size(12).flex_none(),
      card.copied ? tr("common.copied") : tr("common.copy"),
    ]))
    .child(headerButton(t, "card-close", card.onClose, ["✕"]));
  let body = div()
    .id("card-body")
    .flex_1()
    .min_h(0)
    .p(CARD_PAD)
    .overflow_y_scrollbar()
    .child(translatedPieces(t, "card-text", card.runs, card.look, PROSE_SIZE, PROSE_LINE));
  if (card.scroll) body = body.track_scroll(card.scroll);
  let root = div()
    .id("expand-card")
    .w_full()
    .min_h(0)
    .h(card.height)
    .flex()
    .flex_col()
    .bg(t.popover)
    .on_key_down((event, cx) => {
      if (event?.key === "escape" || event?.key === "Escape" || event?.keystroke === "escape") {
        cx.stop_propagation();
        card.onClose(cx);
      }
    })
    .child(header)
    .child(body);
  if (card.focus) root = root.track_focus(card.focus);
  return root;
}
