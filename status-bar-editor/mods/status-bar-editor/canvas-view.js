// Center Visual Row Canvas (flex_1) sub-view (<= 800 lines).
// Single 34px scope header, conditional Shared Profile inheritance/offline/conflict banners,
// stacked full-width dual-lane LEFT / [Split Divider rail] / RIGHT row geometry,
// zoom-normalized direct-manipulation drag & drop with 2px accent insertion carets,
// compact corner hover × badge, ghost + Add Row card, and floating drag ghost.

import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { getSegmentDefinition, isSegmentSupported } from "./core/capabilities.js";
import { MAX_ROWS, MIN_ROWS, SPLIT_DIVIDERS } from "./core/schema.js";
import {
  adoptionStateColor,
  hexAlpha,
  renderOfflineBanner,
  resolveThemeColor,
  scrollPaneWithBar,
  secondaryLabelColor,
  stopProp,
} from "./ui-helpers.js";
import {
  segmentShortLabel,
  splitDividerLabel,
  splitDividerSummary,
} from "./core/ui-text.js";

function renderActionableAlertBanner({ controller, t, tr, monoFont }) {
  const activeTab = controller.activeTab;
  if (activeTab === "shared" || activeTab === "codex" || !controller.isTargetMachineReady()) {
    return null;
  }
  const inspect = controller.inspections[activeTab];
  if (!inspect) return null;
  const state = inspect.adoptionState;
  const competing = activeTab === "pi" ? (inspect.competingExtensions || []) : [];

  if (competing.length > 0) {
    return h_flex()
      .w_full()
      .flex_none()
      .px(14)
      .py(6)
      .gap(8)
      .items_center()
      .bg(t.surface)
      .border_b(1)
      .border_color(t.border)
      .child(div().size(6).rounded_full().flex_none().bg(t.ansi3))
      .child(
        div()
          .flex_1()
          .min_w(0)
          .font_family(monoFont)
          .text_size(11)
          .text_color(t.ansi3)
          .whitespace_normal()
          .child(tr("canvas.alert.footerCollision", { extensions: competing.join(", ") }))
      );
  }
  if (state === "external" && inspect.externalCommand) {
    return h_flex()
      .w_full()
      .flex_none()
      .px(14)
      .py(6)
      .gap(8)
      .items_center()
      .bg(t.surface)
      .border_b(1)
      .border_color(t.border)
      .child(div().text_size(10).font_semibold().text_color(t.ansi3).flex_none().child(tr("canvas.alert.external")))
      .child(
        div()
          .flex_1()
          .min_w(0)
          .truncate()
          .font_family(monoFont)
          .text_size(11)
          .text_color(t.muted)
          .tooltip(inspect.externalCommand)
          .child(tr("canvas.alert.existingCommand", { command: inspect.externalCommand }))
      );
  }
  if (state === "error" && inspect.error) {
    return h_flex()
      .w_full()
      .flex_none()
      .px(14)
      .py(6)
      .gap(8)
      .items_center()
      .bg(t.surface)
      .border_b(1)
      .border_color(t.border)
      .child(div().text_size(10).font_semibold().text_color(t.ansi1).flex_none().child(tr("canvas.alert.readError")))
      .child(
        div()
          .flex_1()
          .min_w(0)
          .text_size(11)
          .text_color(t.ansi1)
          .whitespace_normal()
          .child(tr.msg(inspect.error))
      );
  }
  return null;
}

function renderCanvasChip({
  seg,
  rowIndex,
  side,
  segIndex,
  selected,
  hovered,
  isDraggingThis,
  dragActive,
  targetId,
  t,
  tr,
  actions,
}) {
  const def = getSegmentDefinition(seg.type);
  const label = def ? segmentShortLabel(tr, seg.type) : seg.type;
  const supported = isSegmentSupported(seg.type, targetId);
  const swatchColor = resolveThemeColor(t, seg.color, t.foreground);
  const surfaceBg = selected ? t.selected : hovered ? t.hover : seg.enabled ? t.raised : t.surface;
  const secondaryInk = secondaryLabelColor(t);

  return h_flex()
    .id(`seg-${seg.id}`)
    .h(26)
    .px(7)
    .gap(5)
    .relative()
    .items_center()
    .rounded(5)
    .border_1()
    .when(!seg.enabled && !isDraggingThis && !selected, (el) => el.border_dashed())
    .border_color(isDraggingThis || selected ? t.accent : t.border)
    .bg(surfaceBg)
    .when(isDraggingThis, (el) => el.opacity(0.35))
    .cursor_grab()
    .on_hover((isHov, cx) => actions.setHoveredChipId(isHov ? seg.id : null, cx))
    .on_mouse_move((e, cx) => {
      actions.recordChipBounds(rowIndex, side, segIndex, e?.bounds, e?.position, cx);
    })
    .on_mouse_down("left", (e, cx) => {
      cx.stop_propagation();
      actions.recordChipBounds(rowIndex, side, segIndex, e?.bounds, null, cx);
      actions.startCanvasDrag(
        {
          rowIndex,
          side,
          segmentId: seg.id,
          label: seg.prefix ? `${seg.prefix}${label}` : label,
          colorToken: seg.color || "foreground",
        },
        e,
        cx
      );
    })
    // Selection on non-drag click is handled once in handleWindowMouseUpLeft; stop bubble to row-block
    .on_click((_e, cx) => cx.stop_propagation())
    .child(div().flex_none().text_size(9).text_color(secondaryInk).child("⋮⋮"))
    .child(div().w(6).h(6).flex_none().rounded_full().bg(seg.enabled ? swatchColor : secondaryInk))
    .child(
      div()
        .text_size(12)
        .font_medium()
        .text_color(supported && seg.enabled ? t.foreground : secondaryInk)
        .child(seg.prefix ? `${seg.prefix}${label}` : label)
    )
    .when(!supported, (el) =>
      el.child(
        div()
          .text_size(9)
          .font_bold()
          .text_color(t.ansi3)
          .tooltip(tr("canvas.chip.unsupported", { target: targetId }))
          .child("!")
      )
    )
    // Crisp opaque 16x16 corner × badge leaving the entire chip body unobstructed for click & drag
    .when(hovered && !dragActive, (hovEl) =>
      hovEl.child(
        div()
          .id(`seg-del-${seg.id}`)
          .absolute()
          .top(-5)
          .right(-5)
          .w(16)
          .h(16)
          .flex()
          .items_center()
          .justify_center()
          .rounded_full()
          .bg(t.raised)
          .border_1()
          .border_color(t.border)
          .text_size(10)
          .font_medium()
          .text_color(t.muted)
          .cursor_pointer()
          .hover((s) => s.bg(t.hover).border_color(t.ansi1).text_color(t.ansi1))
          .tooltip(tr("canvas.chip.remove"))
          .on_mouse_down("left", stopProp)
          .on_click((_e, cx) => {
            cx.stop_propagation();
            actions.removeSegment(rowIndex, side, seg.id, cx);
          })
          .child("×")
      )
    );
}

function renderInsertionCaret(id, t) {
  return div().id(id).w(2).h(22).rounded_full().bg(t.accent).flex_none();
}

function renderDropZone({
  rowIndex,
  side,
  segments,
  controller,
  hoveredChipId,
  segmentDrag,
  targetId,
  t,
  tr,
  actions,
}) {
  const isRight = side === "right";
  const dragActive = Boolean(segmentDrag?.active);
  const dropTarget = dragActive ? segmentDrag.dropTarget : null;
  const isOver = Boolean(dropTarget && dropTarget.rowIndex === rowIndex && dropTarget.side === side);
  const dropSlot = isOver ? dropTarget.slotIndex : null;

  const chipItems = [];
  segments.forEach((seg, segIndex) => {
    if (dropSlot === segIndex) {
      chipItems.push(renderInsertionCaret(`caret-${rowIndex}-${side}-${segIndex}`, t));
    }
    const isDraggingThis =
      dragActive && segmentDrag?.source === "canvas" && segmentDrag?.segmentId === seg.id;
    chipItems.push(
      renderCanvasChip({
        seg,
        rowIndex,
        side,
        segIndex,
        selected: controller.selectedSegmentId === seg.id,
        hovered: hoveredChipId === seg.id,
        isDraggingThis,
        dragActive,
        targetId,
        t,
        tr,
        actions,
      })
    );
  });
  if (dropSlot !== null && dropSlot >= segments.length) {
    chipItems.push(renderInsertionCaret(`caret-${rowIndex}-${side}-end`, t));
  }

  const secondaryInk = secondaryLabelColor(t);

  return v_flex()
    .id(`drop-zone-${rowIndex}-${side}`)
    .w_full()
    .min_w(0)
    .min_h(44)
    .px(10)
    .py(6)
    .gap(4)
    .rounded(6)
    .border_1()
    .when(isOver, (el) => el.border_color(t.accent).bg(hexAlpha(t.accent, "18")))
    .when(!isOver && dragActive, (el) => el.border_dashed().border_color(t.muted).bg(t.background))
    .when(!isOver && !dragActive, (el) => el.border_color(t.border).bg(t.background))
    .on_mouse_move((e, cx) => {
      actions.recordZoneBounds(rowIndex, side, segments.length, e?.bounds, e?.position, cx);
    })
    .on_mouse_down("left", (e, cx) => {
      actions.recordZoneBounds(rowIndex, side, segments.length, e?.bounds, null, cx);
    })
    .child(
      h_flex()
        .w_full()
        .items_center()
        .justify_between()
        .gap(8)
        .child(
          div()
            .text_size(9)
            .font_semibold()
            .text_color(isOver ? t.accent : secondaryInk)
            .child(isRight ? `${tr("canvas.zone.right")} ⇥` : `⇤ ${tr("canvas.zone.left")}`)
        )
        .child(
          div()
            .text_size(9)
            .text_color(secondaryInk)
            .child(isRight ? tr("canvas.zone.rightHint") : tr("canvas.zone.leftHint"))
        )
    )
    .child(
      h_flex()
        .w_full()
        .min_h(26)
        .flex_wrap()
        .items_center()
        .justify_start()
        .gap_x(6)
        .gap_y(5)
        .when(segments.length === 0 && dropSlot === null, (el) =>
          el.child(
            div()
              .text_size(11)
              .text_color(secondaryInk)
              .child(isRight ? tr("canvas.zone.dropRight") : tr("canvas.zone.dropLeft"))
          )
        )
        .children(chipItems)
    );
}

function renderSplitDividerRail({ rowId, dividerActive, dividerDisplay, dividerName, t, tr, onCycle }) {
  const railColor = dividerActive ? hexAlpha(t.accent, "55") : t.border;
  const secondaryInk = secondaryLabelColor(t);

  return h_flex()
    .w_full()
    .h(24)
    .items_center()
    .gap(8)
    .child(div().flex_1().h(1).bg(railColor))
    .child(
      h_flex()
        .id(`btn-split-divider-${rowId}`)
        .h(20)
        .px(10)
        .gap(5)
        .rounded_full()
        .flex_none()
        .items_center()
        .bg(t.raised)
        .border_1()
        .border_color(dividerActive ? t.accent : t.border)
        .text_size(10)
        .font_medium()
        .text_color(dividerActive ? t.foreground : t.muted)
        .cursor_pointer()
        .hover((s) => s.bg(t.hover).border_color(t.accent).text_color(t.foreground))
        .tooltip(tr("canvas.divider.tooltip", { divider: dividerName }))
        .on_mouse_down("left", stopProp)
        .on_click((_e, cx) => {
          cx.stop_propagation();
          onCycle(cx);
        })
        .child(tr("canvas.divider.label", { divider: dividerDisplay }))
        .child(div().text_size(9).text_color(secondaryInk).child("▾"))
    )
    .child(div().flex_1().h(1).bg(railColor));
}

export function renderDragGhost({ segmentDrag, rootBounds, t, tr, monoFont }) {
  if (!segmentDrag?.active || !segmentDrag.current) return null;
  const originX = rootBounds?.x ?? 0;
  const originY = rootBounds?.y ?? 0;
  const leftPx = Math.max(8, Math.round(segmentDrag.current.x - originX + 12));
  const topPx = Math.max(8, Math.round(segmentDrag.current.y - originY - 12));
  const swatchColor = resolveThemeColor(t, segmentDrag.colorToken, t.accent);

  return h_flex()
    .id("sbe-drag-ghost")
    .absolute()
    .left(leftPx)
    .top(topPx)
    .h(26)
    .px(9)
    .gap(6)
    .items_center()
    .rounded(5)
    .bg(t.popover)
    .border_1()
    .border_color(t.accent)
    .shadow_lg()
    .child(div().size(6).rounded_full().flex_none().bg(swatchColor))
    .child(
      div()
        .when(segmentDrag.source === "palette", (el) => el.font_family(monoFont))
        .text_size(11)
        .font_medium()
        .text_color(t.foreground)
        .child(segmentDrag.sampleText || segmentDrag.label || tr("canvas.ghost.segment"))
    );
}

export function renderRowCanvas({
  controller,
  t,
  tr,
  monoFont,
  scrollHandle,
  hoveredChipId,
  segmentDrag,
  copiedLoginCmd,
  actions,
}) {
  const profile = controller.getActiveProfile();
  const activeTab = controller.activeTab;
  const descriptors = controller.getTargetDescriptors();
  const descriptor = descriptors.find((d) => d.id === activeTab);
  const targetLabel = descriptor?.label || activeTab;
  const inspect = activeTab !== "shared" ? controller.inspections[activeTab] : null;
  const adoptionState = inspect?.adoptionState || "default";
  const inheritShared = activeTab !== "shared" && controller.spec.targets?.[activeTab]?.inheritShared !== false;
  const isPi = activeTab === "pi";
  const editingScopeLabel = controller.isEditingTargetOverride()
    ? tr("canvas.scope.override", { target: targetLabel.toUpperCase() })
    : tr("canvas.scope.shared");

  const dividerActive = Boolean(profile.splitDivider && profile.splitDivider !== "space");
  const dividerDisplay = splitDividerSummary(tr, profile.splitDivider, profile.splitDividerChar);
  const dividerName = splitDividerLabel(tr, profile.splitDivider);
  const secondaryInk = secondaryLabelColor(t);
  const showSharedScopeBanner = activeTab !== "shared" && activeTab !== "codex" && inheritShared;

  const cycleSplitDivider = (cx) => {
    const idx = SPLIT_DIVIDERS.indexOf(profile.splitDivider || "space");
    const next = SPLIT_DIVIDERS[(idx + 1) % SPLIT_DIVIDERS.length];
    actions.setSplitDivider(next, cx);
  };

  const offlineBanner = renderOfflineBanner({ tr, controller, t, monoFont, copiedLoginCmd, actions });
  const alertBanner = renderActionableAlertBanner({ controller, t, tr, monoFont });

  const canvasContent = v_flex()
    .pr(10)
    .children(
      profile.rows.map((row, rowIndex) => {
        const isSelectedRow = controller.selectedRowIndex === rowIndex;
        const totalSegments = row.left.length + row.right.length;
        const countLabel = tr.count("canvas.row.segmentCount", totalSegments);
        return v_flex()
          .id(`row-block-${row.id}`)
          .w_full()
          .px(14)
          .py(10)
          .gap(6)
          .border_b(1)
          .border_color(t.border)
          .when(isSelectedRow, (el) => el.bg(t.surface))
          .on_click((_e, cx) => actions.selectRow(rowIndex, cx))
          .child(
            h_flex()
              .w_full()
              .items_center()
              .justify_between()
              .gap(8)
              .child(
                h_flex()
                  .items_center()
                  .gap(8)
                  .child(
                    div()
                      .text_size(11)
                      .font_semibold()
                      .text_color(isSelectedRow ? t.foreground : t.muted)
                      .child(tr("common.row", { row: rowIndex + 1 }))
                  )
                  .child(div().text_size(10).text_color(secondaryInk).child(countLabel))
              )
              .when(profile.rows.length > MIN_ROWS, (el) =>
                el.child(
                  div()
                    .id(`btn-del-row-${row.id}`)
                    .px(6)
                    .py(2)
                    .rounded(4)
                    .text_size(11)
                    .text_color(t.muted)
                    .cursor_pointer()
                    .hover((s) => s.bg(t.hover).text_color(t.ansi1))
                    .on_mouse_down("left", stopProp)
                    .on_click((_e, cx) => {
                      cx.stop_propagation();
                      actions.removeRow(rowIndex, cx);
                    })
                    .child(tr("canvas.row.remove"))
                )
              )
          )
          // Full-width stacked dual-lane LEFT / [Split Divider rail] / RIGHT row layout
          .child(
            v_flex()
              .w_full()
              .gap(2)
              .child(
                renderDropZone({
                  rowIndex,
                  side: "left",
                  segments: row.left,
                  controller,
                  hoveredChipId,
                  segmentDrag,
                  targetId: activeTab,
                  t,
                  tr,
                  actions,
                })
              )
              .child(
                renderSplitDividerRail({
                  rowId: row.id,
                  dividerActive,
                  dividerDisplay,
                  dividerName,
                  t,
                  tr,
                  onCycle: cycleSplitDivider,
                })
              )
              .child(
                renderDropZone({
                  rowIndex,
                  side: "right",
                  segments: row.right,
                  controller,
                  hoveredChipId,
                  segmentDrag,
                  targetId: activeTab,
                  t,
                  tr,
                  actions,
                })
              )
          );
      })
    )
    .when(profile.rows.length < MAX_ROWS, (el) =>
      el.child(
        div()
          .w_full()
          .px(14)
          .py(10)
          .child(
            h_flex()
              .id("btn-add-row-canvas")
              .w_full()
              .h(36)
              .items_center()
              .justify_center()
              .gap(6)
              .rounded(6)
              .border_1()
              .border_dashed()
              .border_color(t.border)
              .bg(t.canvas)
              .text_size(11)
              .font_medium()
              .text_color(t.muted)
              .cursor_pointer()
              .hover((s) => s.bg(t.surface).border_color(t.muted).text_color(t.foreground))
              .on_mouse_down("left", stopProp)
              .on_click((_e, cx) => {
                cx.stop_propagation();
                actions.addRow(cx);
              })
              .child(tr("canvas.row.addWithCount", { count: profile.rows.length, max: MAX_ROWS }))
          )
      )
    );

  return v_flex()
    .flex_1()
    .min_w(0)
    .h_full()
    .min_h(0)
    .bg(t.canvas)
    // Single 34px merged Canvas scope & adoption header
    .child(
      h_flex()
        .w_full()
        .h(34)
        .flex_none()
        .px(14)
        .items_center()
        .justify_between()
        .gap(8)
        .border_b(1)
        .border_color(t.border)
        .child(
          h_flex()
            .items_center()
            .gap(8)
            .min_w(0)
            .child(div().text_size(11).font_semibold().text_color(t.muted).flex_none().child(editingScopeLabel))
            .when(activeTab !== "shared", (el) => {
              const badgeColor = adoptionStateColor(adoptionState, t);
              return el
                .child(
                  h_flex()
                    .flex_none()
                    .items_center()
                    .gap(4)
                    .px(6)
                    .py(1)
                    .rounded(4)
                    .bg(t.surface)
                    .border_1()
                    .border_color(t.border)
                    .child(div().size(5).rounded_full().bg(badgeColor))
                    .child(div().text_size(10).text_color(badgeColor).child(tr(`adoption.state.${adoptionState}`)))
                )
                .child(
                  div()
                    .id("toggle-inherit-shared")
                    .flex_none()
                    .px(7)
                    .py(2)
                    .rounded(4)
                    .border_1()
                    .border_color(inheritShared ? t.border : t.accent)
                    .bg(inheritShared ? t.raised : t.selected)
                    .text_size(10)
                    .font_medium()
                    .text_color(t.foreground)
                    .cursor_pointer()
                    .hover((s) => s.bg(t.hover))
                    .tooltip(
                      inheritShared
                        ? tr("canvas.inherit.onTooltip", { target: targetLabel })
                        : tr("canvas.inherit.offTooltip", { target: targetLabel })
                    )
                    .on_click((_e, cx) => actions.setInheritShared(activeTab, !inheritShared, cx))
                    .child(inheritShared ? tr("canvas.inherit.on") : tr("canvas.inherit.off", { target: targetLabel }))
                )
                .when(isPi && controller.canResetTarget("pi") && controller.isTargetMachineReady(), (resetEl) =>
                  resetEl.child(
                    div()
                      .id("btn-reset-pi")
                      .flex_none()
                      .px(7)
                      .py(2)
                      .rounded(4)
                      .border_1()
                      .border_color(t.border)
                      .bg(t.raised)
                      .text_size(10)
                      .text_color(t.muted)
                      .cursor_pointer()
                      .hover((s) => s.bg(t.hover).text_color(t.ansi1))
                      .tooltip(tr("canvas.resetPi.tooltip"))
                      .on_click((_e, cx) => actions.openResetTargetModal("pi", cx))
                      .child(tr("canvas.resetPi.label"))
                  )
                );
            })
        )
        .child(
          h_flex()
            .flex_none()
            .items_center()
            .gap(8)
            .child(div().text_size(10).text_color(secondaryInk).child(tr("canvas.rows.footer", { count: profile.rows.length, max: MAX_ROWS })))
            .when(profile.rows.length < MAX_ROWS, (el) =>
              el.child(
                div()
                  .id("btn-add-row")
                  .px(8)
                  .py(2)
                  .rounded(4)
                  .border_1()
                  .border_color(t.border)
                  .bg(t.raised)
                  .text_size(11)
                  .font_medium()
                  .text_color(t.foreground)
                  .cursor_pointer()
                  .hover((s) => s.bg(t.hover))
                  .on_click((_e, cx) => actions.addRow(cx))
                  .child(tr("canvas.row.add"))
              )
            )
        )
    )
    .when(showSharedScopeBanner, (el) =>
      el.child(
        h_flex()
          .id("shared-scope-banner")
          .w_full()
          .flex_none()
          .px(14)
          .py(6)
          .gap(8)
          .items_center()
          .justify_between()
          .bg(t.surface)
          .border_b(1)
          .border_color(t.border)
          .child(
            div()
              .flex_1()
              .min_w(0)
              .truncate()
              .text_size(11)
              .text_color(t.muted)
              .child(tr("canvas.sharedBanner"))
          )
          .child(
            div()
              .id("btn-fork-override")
              .flex_none()
              .px(8)
              .py(2)
              .rounded(4)
              .border_1()
              .border_color(t.border)
              .bg(t.raised)
              .text_size(11)
              .font_medium()
              .text_color(t.foreground)
              .cursor_pointer()
              .hover((s) => s.bg(t.hover).border_color(t.accent))
              .on_mouse_down("left", stopProp)
              .on_click((_e, cx) => {
                cx.stop_propagation();
                actions.setInheritShared(activeTab, false, cx);
              })
              .child(tr("canvas.fork", { target: targetLabel }))
          )
      )
    )
    .when(Boolean(offlineBanner), (el) => el.child(offlineBanner))
    .when(Boolean(alertBanner), (el) => el.child(alertBanner))
    .child(
      scrollPaneWithBar({
        id: "canvas-scroll",
        scrollHandle,
        content: canvasContent,
      })
    );
}
