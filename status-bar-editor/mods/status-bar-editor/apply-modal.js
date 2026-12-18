// In-view Apply & Recovery Confirmation Modal sub-view (<= 800 lines).
// Shows Target checkboxes (Apply & Snapshot Apply), ~ contracted paths, wrapped monospace unified diff
// with visible scrollbar, warnings/errors/CAS Refresh, Esc key isolation, and 90ms braille spinner.

import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { describeApplyTransaction } from "./core/apply-transaction.js";
import {
  SBE_OVERLAY_ACTIONS,
  SBE_OVERLAY_KEY_CONTEXT,
  renderHostPill,
  scrollPaneWithBar,
  semanticToneColor,
} from "./ui-helpers.js";

const BRAILLE_FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

export function renderApplyModal({
  modal,
  descriptors = [],
  inspections = {},
  activeMachineDescriptor = null,
  machineStatus = "ready",
  homeDir = "",
  overlayFocusHandle = null,
  t,
  tr,
  monoFont,
  diffScroll,
  actions,
}) {
  const vm = describeApplyTransaction(modal, { homeDir, descriptors, inspections, tr });
  if (!vm) return null;
  const {
    busy,
    casConflict,
    outcomes,
    warnings,
    errors,
    files,
    diffLines,
    showTargetPicker,
    targetPickerItems,
    diffHeaderPath,
    canConfirm,
  } = vm;

  const diffContent = v_flex()
    .w_full()
    .pl(14)
    .pr(18)
    .py(8)
    .gap(2)
    .children(
      diffLines.map((line, idx) => {
        const prefix = line.kind === "add" ? "+ " : line.kind === "remove" ? "- " : "  ";
        const color =
          line.kind === "add" ? t.ansi2
          : line.kind === "remove" ? t.ansi1
          : line.kind === "meta" ? t.dim
          : t.muted;
        const displayLine =
          line.kind === "meta" && homeDir
            ? String(line.text || "").replaceAll(homeDir, "~")
            : line.text;
        return div()
          .id(`diff-line-${idx}`)
          .w_full()
          .min_w(0)
          .font_family(monoFont)
          .text_size(11)
          .text_color(color)
          .whitespace_normal()
          .child(`${prefix}${displayLine}`);
      })
    );

  return div()
    .id("apply-modal-backdrop")
    .absolute()
    .inset_0()
    .bg("#00000088")
    .flex()
    .items_center()
    .justify_center()
    .on_mouse_down("left", (_e, cx) => {
      cx.stop_propagation();
      if (!busy) actions.closeApplyModal(cx);
    })
    .child(
      v_flex()
        .id("apply-modal-dialog")
        .w(740)
        .h(580)
        .max_w(800)
        .max_h(640)
        .bg(t.popover)
        .border_1()
        .border_color(t.border)
        .rounded(8)
        .overflow_hidden()
        .key_context(SBE_OVERLAY_KEY_CONTEXT)
        .when(Boolean(overlayFocusHandle), (el) => el.track_focus(overlayFocusHandle))
        .on_action(SBE_OVERLAY_ACTIONS.closeOverlay, (_e, cx) => {
          cx.stop_propagation?.();
          if (!busy) actions.closeApplyModal(cx);
        })
        .on_key_down((e, cx) => {
          if (e.key === "escape") {
            cx.stop_propagation();
            if (!busy) actions.closeApplyModal(cx);
          }
        })
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .child(
          h_flex()
            .w_full()
            .h(44)
            .flex_none()
            .px(16)
            .items_center()
            .justify_between()
            .border_b(1)
            .border_color(t.border)
            .child(
              h_flex()
                .items_center()
                .gap(8)
                .min_w(0)
                .child(div().text_size(13).font_semibold().text_color(t.foreground).truncate().child(vm.title))
                .child(renderHostPill(tr, t, activeMachineDescriptor, { machineStatus }))
                .child(
                  div()
                    .flex_none()
                    .px(6)
                    .py(2)
                    .rounded(4)
                    .bg(t.surface)
                    .text_size(10)
                    .text_color(t.muted)
                    .child(vm.badge)
                )
            )
            .child(
              h_flex()
                .items_center()
                .gap(6)
                .flex_none()
                .child(
                  div()
                    .px(5)
                    .py(1)
                    .rounded(4)
                    .bg(t.surface)
                    .text_size(10)
                    .text_color(t.dim)
                    .child(tr("common.esc"))
                )
                .child(
                  div()
                    .id("apply-modal-close")
                    .w(24)
                    .h(24)
                    .flex()
                    .items_center()
                    .justify_center()
                    .rounded(4)
                    .text_size(14)
                    .text_color(busy ? t.dim : t.muted)
                    .when(!busy, (btn) =>
                      btn
                        .cursor_pointer()
                        .hover((s) => s.bg(t.hover).text_color(t.foreground))
                        .on_click((_e, cx) => actions.closeApplyModal(cx))
                    )
                    .child("×")
                )
            )
        )
        .when(showTargetPicker, (el) =>
          el.child(
            h_flex()
              .w_full()
              .flex_none()
              .px(16)
              .py(8)
              .items_center()
              .gap(8)
              .bg(t.chrome)
              .border_b(1)
              .border_color(t.border)
              .child(div().text_size(10).font_semibold().text_color(t.dim).child(tr("apply.targets")))
              .children(
                targetPickerItems.map((item) => {
                  const on = item.selected;
                  return h_flex()
                    .id(`apply-target-${item.id}`)
                    .items_center()
                    .gap(5)
                    .px(8)
                    .py(3)
                    .rounded(4)
                    .border_1()
                    .border_color(busy ? t.border : on ? t.accent : t.input)
                    .bg(busy ? t.surface : on ? t.selected : t.raised)
                    .text_size(11)
                    .font_medium()
                    .text_color(busy ? t.dim : on ? t.foreground : t.muted)
                    .when(!busy, (btn) =>
                      btn
                        .cursor_pointer()
                        .hover((s) => s.bg(on ? t.selected : t.hover).text_color(t.foreground))
                        .on_click((_e, cx) => actions.toggleApplyTarget(item.id, cx))
                    )
                    .child(on ? `✓ ${item.label}` : item.label)
                    .child(div().text_size(10).text_color(t.dim).child(item.adoptionStateLabel));
                })
              )
          )
        )
        .child(
          v_flex()
            .w_full()
            .flex_none()
            .px(16)
            .py(10)
            .gap(6)
            .border_b(1)
            .border_color(t.border)
            .bg(t.surface)
            .child(div().text_size(10).font_semibold().text_color(t.dim).child(vm.filesHeader))
            .children(
              files.map((f, idx) =>
                h_flex()
                  .id(`plan-file-${idx}`)
                  .w_full()
                  .items_center()
                  .gap(8)
                  .child(
                    div()
                      .w(56)
                      .flex_none()
                      .text_size(10)
                      .font_semibold()
                      .text_color(semanticToneColor(f.actionTone, t))
                      .child(f.actionLabel)
                  )
                  .child(
                    div()
                      .flex_1()
                      .min_w(0)
                      .truncate()
                      .font_family(monoFont)
                      .text_size(11)
                      .text_color(t.foreground)
                      .tooltip(f.path)
                      .child(f.displayPath)
                  )
              )
            )
            .when(files.length === 0, (el) =>
              el.child(div().text_size(11).text_color(t.dim).child(vm.emptyFilesMessage))
            )
            .when(Boolean(vm.runtimeSummary), (el) =>
              el.child(
                div()
                  .font_family(monoFont)
                  .text_size(11)
                  .text_color(t.muted)
                  .truncate()
                  .tooltip(vm.runtimePath)
                  .child(vm.runtimeSummary)
              )
            )
            .when(Boolean(vm.skippedSummary), (el) =>
              el.child(
                div()
                  .text_size(11)
                  .text_color(t.dim)
                  .truncate()
                  .child(vm.skippedSummary)
              )
            )
        )
        .when(warnings.length > 0, (el) =>
          el.child(
            v_flex()
              .w_full()
              .flex_none()
              .px(16)
              .py(8)
              .gap(3)
              .border_b(1)
              .border_color(t.border)
              .bg(t.chrome)
              .children(
                warnings.map((w, idx) =>
                  div()
                    .id(`plan-warn-${idx}`)
                    .text_size(11)
                    .text_color(t.ansi3)
                    .whitespace_normal()
                    .child(tr("apply.warning", { text: tr.msg(w) }))
                )
              )
          )
        )
        .when(errors.length > 0, (el) =>
          el.child(
            v_flex()
              .w_full()
              .flex_none()
              .px(16)
              .py(8)
              .gap(4)
              .border_b(1)
              .border_color(t.border)
              .bg(t.chrome)
              .children(
                errors.map((msg, idx) =>
                  div()
                    .id(`plan-err-${idx}`)
                    .text_size(11)
                    .text_color(t.ansi1)
                    .whitespace_normal()
                    .child(tr("apply.error", { text: tr.msg(msg) }))
                )
              )
              .when(Array.isArray(outcomes) && outcomes.length > 0, (errEl) =>
                errEl.children(
                  outcomes.map((o, idx) =>
                    div()
                      .id(`plan-outcome-${idx}`)
                      .text_size(11)
                      .text_color(o.ok ? t.ansi2 : t.ansi1)
                      .whitespace_normal()
                      .child(`${o.ok ? "✓" : "✗"} ${tr("common.labeled", { label: o.targetLabel, text: o.ok ? tr("apply.outcome.completed") : tr.msg(o.error) })}`)
                  )
                )
              )
          )
        )
        .child(
          v_flex()
            .flex_1()
            .min_h(0)
            .bg(t.background)
            .child(
              h_flex()
                .w_full()
                .h(26)
                .flex_none()
                .px(14)
                .items_center()
                .border_b(1)
                .border_color(t.border)
                .child(
                  div()
                    .font_family(monoFont)
                    .text_size(10)
                    .text_color(t.dim)
                    .truncate()
                    .child(tr("apply.diffHeader", { path: diffHeaderPath }))
                )
            )
            .child(
              scrollPaneWithBar({
                id: "apply-diff-scroll",
                scrollHandle: diffScroll,
                content: diffContent,
              })
            )
        )
        .child(
          h_flex()
            .w_full()
            .h(48)
            .flex_none()
            .px(16)
            .items_center()
            .justify_end()
            .gap(8)
            .border_t(1)
            .border_color(t.border)
            .bg(t.surface)
            .when(Boolean(casConflict), (el) =>
              el.child(
                div()
                  .id("apply-modal-refresh")
                  .px(10)
                  .py(5)
                  .rounded(5)
                  .border_1()
                  .border_color(busy ? t.border : t.input)
                  .bg(busy ? t.surface : t.raised)
                  .text_size(12)
                  .text_color(busy ? t.dim : t.foreground)
                  .when(!busy, (btn) =>
                    btn
                      .cursor_pointer()
                      .hover((s) => s.bg(t.hover))
                      .on_click((_e, cx) => actions.refreshApplyModal(cx))
                  )
                  .child(tr("apply.refreshDiff"))
              )
            )
            .child(
              div()
                .id("apply-modal-cancel")
                .px(12)
                .py(5)
                .rounded(5)
                .border_1()
                .border_color(busy ? t.border : t.input)
                .bg(busy ? t.surface : t.raised)
                .text_size(12)
                .text_color(busy ? t.dim : t.foreground)
                .when(!busy, (btn) =>
                  btn
                    .cursor_pointer()
                    .hover((s) => s.bg(t.hover))
                    .on_click((_e, cx) => actions.closeApplyModal(cx))
                )
                .child(tr("common.cancel"))
            )
            .child(
              h_flex()
                .id("apply-modal-confirm")
                .items_center()
                .gap(6)
                .px(14)
                .py(5)
                .rounded(5)
                .border_1()
                .border_color(canConfirm && !busy ? t.solid : t.border)
                .bg(canConfirm && !busy ? t.solid : t.raised)
                .text_size(12)
                .font_semibold()
                .text_color(canConfirm && !busy ? t.solid_foreground : t.dim)
                .when(canConfirm && !busy, (el) =>
                  el.cursor_pointer().hover((s) => s.opacity(0.88)).on_click((_e, cx) => actions.confirmApply(cx))
                )
                .when(busy, (el) =>
                  el.child(div().w(10).text_color(t.working).frames(BRAILLE_FRAMES, 90).child("⠋"))
                )
                .child(busy ? vm.busyLabel : vm.confirmLabel)
            )
        )
    );
}
