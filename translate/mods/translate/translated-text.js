// Draws translated runs in their Line Structure: one block per line, the line's indentation and
// list marker in a column of their own and its words wrapping beside it. Shared by the Loupe, the
// Expand card, and folded paragraphs. Pure element building.

import { div } from "gpui-kit";
import { layoutLines, prefixWidth } from "./core/line-structure.js";

/** One line's wrappable pieces; Shielded Spans in the terminal font. */
function linePieces(id, pieces, look, fontSize) {
  return pieces.map((piece, i) => {
    const el = div().id(`${id}-w-${i}`).whitespace_nowrap().child(piece.text);
    return piece.shielded ? el.font_family(look.fontFamily).text_size(Math.min(fontSize, look.fontSize)) : el;
  });
}

/**
 * Translated runs at `fontSize` / `linePx`, one block per line of their Line Structure: the
 * line's indentation and list marker in a column of their own (the terminal font, as on screen)
 * and its words wrapping beside it, so a wrapped list item hangs under its first word.
 */
export function translatedPieces(t, id, runs, look, fontSize, linePx) {
  const lines = layoutLines(runs).map((line, n) => {
    const words = div()
      .id(`${id}-l${n}`)
      .flex_1()
      .min_w(0)
      .flex()
      .flex_row()
      .flex_wrap()
      .content_start()
      .children(linePieces(`${id}-l${n}`, line.pieces, look, fontSize));
    const row = div().id(`${id}-row${n}`).w_full().min_h(linePx).flex().flex_row();
    if (!line.prefix) return row.child(words);
    const column = div()
      .id(`${id}-m${n}`)
      .flex_none()
      .w(prefixWidth(line.prefix, fontSize))
      .pl(prefixWidth(line.indent, fontSize))
      .whitespace_nowrap()
      .font_family(look.fontFamily)
      .text_size(Math.min(fontSize, look.fontSize))
      .child(line.marker);
    return row.child(column).child(words);
  });
  return div()
    .id(id)
    .flex()
    .flex_col()
    .text_size(fontSize)
    .line_height(`${linePx}px`)
    .text_color(t.foreground)
    .children(lines);
}
