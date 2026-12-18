// One rolling quota window: label, used percentage, reset countdown, and a
// thin bar. Shared by subscription cards and Magpie Link cards.

import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { createTranslator } from "../core/i18n.js";
import { groupQuotaWindows } from "../core/quota-format.js";

const DEFAULT_TR = createTranslator("en");

export function renderQuotaWindowRow(t, cardId, win, mono, tr = DEFAULT_TR) {
  const fillColor = win.critical ? t.ansi3 : t.muted;
  const pctColor = win.critical ? t.ansi3 : t.foreground;
  const resetCopy = win.resetText ? (win.resetsNow ? tr("quota.resetsNow") : tr("quota.resetsIn", { duration: win.resetText })) : "";

  return v_flex()
    .id(`am-quota-${cardId}-${win.id}`)
    .gap(3)
    .child(
      h_flex()
        .items_center()
        .gap(6)
        .child(div().min_w(20).flex_none().text_size(11).font_medium().text_color(t.dim).child(win.label))
        .child(div().flex_none().font_family(mono).text_size(11).text_color(pctColor).child(`${win.usedPct}%`))
        .child(div().flex_1().min_w(0))
        .when(Boolean(resetCopy), (el) =>
          el.child(div().flex_none().font_family(mono).text_size(10.5).text_color(t.dim).child(resetCopy)),
        ),
    )
    .child(
      div()
        .w_full()
        .h(4)
        .rounded_full()
        .bg(t.border)
        .overflow_hidden()
        .when(win.usedPct > 0, (el) => el.child(div().h_full().w(`${win.usedPct}%`).rounded_full().bg(fillColor))),
    );
}

// Renders flat quota rows for ungrouped Harnesses (Claude Code) and compact
// titled sections for grouped dual-pool Harnesses (Antigravity).
export function renderQuotaGroups(t, cardId, windows, mono, tr = DEFAULT_TR) {
  const groups = groupQuotaWindows(windows);
  if (groups.length === 0) return [];
  if (groups.length === 1 && !groups[0].group) {
    return groups[0].windows.map((win) => renderQuotaWindowRow(t, cardId, win, mono, tr));
  }
  return groups.map((g, idx) =>
    v_flex()
      .id(`am-quota-group-${cardId}-${idx}`)
      .gap(4)
      .when(idx > 0, (el) => el.pt(3))
      .when(Boolean(g.group), (el) =>
        el.child(div().min_w(0).truncate().text_size(10.5).font_medium().text_color(t.muted).child(g.group)),
      )
      .children(g.windows.map((win) => renderQuotaWindowRow(t, cardId, win, mono, tr))),
  );
}
