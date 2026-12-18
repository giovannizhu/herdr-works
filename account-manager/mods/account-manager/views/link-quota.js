// Provider reading on a Magpie Link card: the provider behind the Link's main
// model with its balance, its usage windows, or a quiet note when the
// provider reports nothing or the check failed. Nothing renders before the
// first reading.

import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { createTranslator } from "../core/i18n.js";
import { renderQuotaWindowRow } from "./quota-bars.js";

const DEFAULT_TR = createTranslator("en");

export function renderLinkQuota(t, card, mono, tr = DEFAULT_TR) {
  const q = card.quota;
  if (!q) return null;
  const noteColor = q.isError ? t.ansi1 : t.dim;

  return v_flex()
    .id(`am-link-quota-${card.id}`)
    .gap(6)
    .when(Boolean(q.provider || q.balance), (el) =>
      el.child(
        h_flex()
          .gap(8)
          .items_center()
          .when(q.dimmed, (row) => row.opacity(0.45))
          .child(
            div()
              .flex_1()
              .min_w(0)
              .truncate()
              .text_size(11)
              .text_color(t.dim)
              .child(q.provider || tr("linkQuota.providerFallback")),
          )
          .when(Boolean(q.balance), (row) =>
            row.child(
              div()
                .flex_none()
                .when(Boolean(mono), (b) => b.font_family(mono))
                .text_size(11.5)
                .text_color(t.foreground)
                .child(q.balance),
            ),
          ),
      ),
    )
    .when(q.windows.length > 0, (el) =>
      el.child(
        v_flex()
          .gap(6)
          .when(q.dimmed, (inner) => inner.opacity(0.45))
          .children(q.windows.map((win) => renderQuotaWindowRow(t, card.id, win, mono, tr))),
      ),
    )
    .when(Boolean(q.note), (el) =>
      el.child(div().min_w(0).truncate().text_size(11).text_color(noteColor).child(q.note)),
    );
}
