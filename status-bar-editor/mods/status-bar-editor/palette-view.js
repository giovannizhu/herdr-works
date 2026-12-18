// Left Segment Palette (264px) sub-view (<= 800 lines).
// Compact two-line rows with live scenario-driven mini-preview chips, placed/unsupported cues,
// zero-jitter hover-only [+L][+R] quick-add strips, and drag-and-drop initiation.

import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { getSegmentsByCategory, isSegmentSupported } from "./core/capabilities.js";
import { renderSegmentPalettePreview } from "./core/mocks.js";
import { isLightColorHex, scrollPaneWithBar, stopProp } from "./ui-helpers.js";
import { renderStyledSpan } from "./preview-view.js";
import {
  segmentCategoryLabel,
  segmentDescription,
  segmentLabel,
  segmentShortLabel,
} from "./core/ui-text.js";

function countPlacedByType(profile) {
  const counts = new Map();
  if (!profile?.rows) return counts;
  for (const row of profile.rows) {
    for (const side of ["left", "right"]) {
      for (const seg of row[side] || []) {
        counts.set(seg.type, (counts.get(seg.type) || 0) + 1);
      }
    }
  }
  return counts;
}

function quickAddBtn({ id, label, tooltip, t, onClick }) {
  return div()
    .id(id)
    .w(24)
    .h(18)
    .flex()
    .items_center()
    .justify_center()
    .rounded(3)
    .bg(t.raised)
    .border_1()
    .border_color(t.border)
    .text_size(10)
    .font_medium()
    .text_color(t.foreground)
    .cursor_pointer()
    .hover((s) => s.bg(t.selected).border_color(t.accent))
    .tooltip(tooltip)
    .on_mouse_down("left", stopProp)
    .on_click((e, cx) => {
      cx.stop_propagation();
      onClick(e, cx);
    })
    .child(label);
}

export function renderSegmentPalette({
  controller,
  projection,
  t,
  tr,
  monoFont,
  scrollHandle,
  hoveredPaletteType,
  segmentDrag,
  actions,
}) {
  const targetForSupport = controller.activeTab;
  const activeTargetId = projection?.targetId || controller.getActiveTargetId();
  const profile = controller.getActiveProfile();
  const mockState = projection?.state || null;
  const groups = getSegmentsByCategory();
  const activeRowIdx = controller.selectedRowIndex;
  const placedCounts = countPlacedByType(profile);
  const isDarkBg = !isLightColorHex(t.background);
  const isDraggingAny = Boolean(segmentDrag?.active);

  const paletteContent = v_flex()
    .pl(8)
    .pr(14)
    .py(8)
    .gap(10)
    .children(
      groups.map((group) =>
        v_flex()
          .w_full()
          .gap(2)
          .child(
            div()
              .px(5)
              .pb(2)
              .text_size(10)
              .font_semibold()
              .text_color(t.dim)
              .child(segmentCategoryLabel(tr, group.category).toUpperCase())
          )
          .children(
            group.segments.map((seg) => {
              const supported = isSegmentSupported(seg.type, targetForSupport);
              const count = placedCounts.get(seg.type) || 0;
              const isHovered = hoveredPaletteType === seg.type && !isDraggingAny;
              const isDraggingThis =
                isDraggingAny && segmentDrag?.source === "palette" && segmentDrag?.segmentType === seg.type;
              const mini = renderSegmentPalettePreview(seg.type, {
                state: mockState,
                profile,
                targetId: activeTargetId,
              });

              return v_flex()
                .id(`pal-${seg.type}`)
                .w_full()
                .min_h(44)
                .px(7)
                .py(5)
                .gap(3)
                .relative()
                .rounded(5)
                .bg(isHovered ? t.hover : t.chrome)
                .when(isDraggingThis, (el) => el.opacity(0.35))
                .cursor_grab()
                .tooltip(tr("palette.segment.tooltip", { description: segmentDescription(tr, seg.type) }))
                .on_hover((hovered, cx) => actions.setHoveredPaletteType(hovered ? seg.type : null, cx))
                .on_mouse_down("left", (e, cx) => {
                  cx.stop_propagation();
                  actions.startPaletteDrag(
                    {
                      segmentType: seg.type,
                      label: segmentShortLabel(tr, seg.type),
                      sampleText: mini.plain,
                      colorToken: seg.defaultColor || "foreground",
                    },
                    e,
                    cx
                  );
                })
                .child(
                  h_flex()
                    .w_full()
                    .items_center()
                    .justify_between()
                    .gap(4)
                    .child(
                      h_flex()
                        .flex_1()
                        .min_w(0)
                        .items_center()
                        .gap(5)
                        .child(div().flex_none().text_size(9).text_color(t.dim).child("⋮⋮"))
                        .child(
                          div()
                            .flex_1()
                            .min_w(0)
                            .truncate()
                            .text_size(12)
                            .font_medium()
                            .text_color(supported ? t.foreground : t.dim)
                            .child(segmentLabel(tr, seg.type))
                        )
                    )
                    .child(
                      h_flex()
                        .flex_none()
                        .items_center()
                        .gap(3)
                        .when(!supported, (naEl) =>
                          naEl.child(
                            div()
                              .px(4)
                              .py(1)
                              .rounded(3)
                              .bg(t.surface)
                              .text_size(9)
                              .text_color(t.dim)
                              .child(tr("palette.unsupported"))
                          )
                        )
                        .when(supported && count > 0, (placedEl) =>
                          placedEl.child(
                            div()
                              .px(4)
                              .py(1)
                              .rounded(3)
                              .bg(t.surface)
                              .text_size(9)
                              .font_medium()
                              .text_color(t.muted)
                              .child(count === 1 ? "✓" : `×${count}`)
                          )
                        )
                    )
                )
                .child(
                  h_flex()
                    .w_full()
                    .min_w(0)
                    .pl(13)
                    .items_center()
                    .child(
                      h_flex()
                        .max_w_full()
                        .overflow_hidden()
                        .px(5)
                        .py(1)
                        .rounded(3)
                        .bg(t.background)
                        .border_1()
                        .border_color(t.border)
                        .font_family(monoFont)
                        .text_size(10)
                        .when(!supported || mini.fallback, (fbEl) => fbEl.opacity(0.76))
                        .children(
                          mini.spans.map((sp, spIdx) =>
                            renderStyledSpan(sp, t, monoFont, `pal-mini-${seg.type}-${spIdx}`, isDarkBg)
                          )
                        )
                    )
                )
                // Zero-jitter hover-only quick-add strip mounted absolutely over row hover fill
                .when(isHovered, (hovEl) =>
                  hovEl.child(
                    h_flex()
                      .absolute()
                      .right(5)
                      .top(4)
                      .pl(6)
                      .gap(3)
                      .items_center()
                      .bg(t.hover)
                      .child(
                        quickAddBtn({
                          id: `pal-add-l-${seg.type}`,
                          label: "+L",
                          tooltip: tr("palette.addLeft", { segment: segmentLabel(tr, seg.type), row: activeRowIdx + 1 }),
                          t,
                          onClick: (_e, cx) => actions.addSegment(activeRowIdx, "left", seg.type, cx),
                        })
                      )
                      .child(
                        quickAddBtn({
                          id: `pal-add-r-${seg.type}`,
                          label: "+R",
                          tooltip: tr("palette.addRight", { segment: segmentLabel(tr, seg.type), row: activeRowIdx + 1 }),
                          t,
                          onClick: (_e, cx) => actions.addSegment(activeRowIdx, "right", seg.type, cx),
                        })
                      )
                  )
                );
            })
          )
      )
    );

  return v_flex()
    .w(264)
    .flex_none()
    .h_full()
    .min_h(0)
    .bg(t.chrome)
    .border_r(1)
    .border_color(t.border)
    .child(
      h_flex()
        .w_full()
        .h(34)
        .flex_none()
        .px(12)
        .items_center()
        .justify_between()
        .border_b(1)
        .border_color(t.border)
        .child(div().text_size(11).font_semibold().text_color(t.muted).child(tr("palette.title")))
        .child(div().text_size(10).text_color(t.dim).child(tr("common.row", { row: activeRowIdx + 1 })))
    )
    .child(
      scrollPaneWithBar({
        id: "palette-scroll",
        scrollHandle,
        content: paletteContent,
      })
    );
}
