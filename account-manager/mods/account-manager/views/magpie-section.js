// Machine-level rows of the Magpie Links group: a calm "Magpie unavailable"
// note when Magpie's files cannot be read (or a "Some Presets skipped" note),
// and one compact row per orphaned Link directory (its Preset vanished in
// Magpie) using the shared two-step Remove confirmation primitive.
// Nothing here is shown on a Machine without Magpie.

import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { createTranslator } from "../core/i18n.js";
import { hexAlpha } from "../core/view-helpers.js";
import { renderRemoveButton } from "./primitives.js";

const DEFAULT_TR = createTranslator("en");

function renderUnavailable(t, unavailable, id = "am-magpie-unavailable") {
  return v_flex()
    .id(id)
    .px(10)
    .py(8)
    .gap(2)
    .rounded(8)
    .border_1()
    .border_color(t.border)
    .bg(t.surface)
    .child(div().text_size(12).font_medium().text_color(t.muted).child(unavailable.label))
    .child(div().text_size(11).text_color(t.dim).whitespace_normal().child(unavailable.detail));
}

function renderOrphanRow(t, orphan, busy, actions, tr = DEFAULT_TR) {
  return h_flex()
    .id(`am-orphan-${orphan.id}`)
    .px(10)
    .py(6)
    .gap(8)
    .items_center()
    .rounded(8)
    .border_1()
    .border_color(orphan.remove.armed ? hexAlpha(t.ansi1, "66") : t.border)
    .bg(t.surface)
    .on_hover((hovered, cx) => {
      if (!hovered && orphan.remove.armed) actions.disarmRemove(cx);
    })
    .child(
      v_flex()
        .flex_1()
        .min_w(0)
        .child(div().min_w(0).truncate().text_size(12).text_color(t.muted).child(orphan.title))
        .child(
          div()
            .min_w(0)
            .truncate()
            .text_size(11)
            .text_color(orphan.remove.armed ? t.ansi1 : t.dim)
            .child(orphan.remove.armed ? tr("magpie.orphanRemoveConfirm") : orphan.note),
        ),
    )
    .child(
      renderRemoveButton(t, {
        id: `am-remove-${orphan.id}`,
        remove: orphan.remove,
        busy,
        disabledTooltip: tr("magpie.orphanRemoveDisabled"),
        onArm: (cx) => actions.armRemove(orphan.id, cx),
        onConfirm: (cx) => actions.confirmRemove(orphan.id, cx),
      }),
    );
}

// Rows that follow the Link cards in the Magpie group.
export function renderMagpieSectionRows(t, section, busy, actions, tr = DEFAULT_TR) {
  const rows = [];
  if (section.unavailable) rows.push(renderUnavailable(t, section.unavailable));
  if (section.notice) rows.push(renderUnavailable(t, section.notice, "am-magpie-notice"));
  for (const orphan of section.orphans ?? []) rows.push(renderOrphanRow(t, orphan, busy, actions, tr));
  return rows;
}
