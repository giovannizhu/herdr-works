// Pure GPUI view renderer for Arbor's 50px 2-row draggable native PiP Peek Window header.
// Mounted inside `openOverlay({ kind: "window", key: "arbor-pip:<terminal>", frame: "none", layout })`
// above the quick-reply body. Leaves left mouse-down unstopped on the 2-row header surface so
// dragging anywhere on the header moves the window natively, while stopping left and right
// mouse-down on its three icon buttons: Focus (or Promote), Collapse to Toast, and Close.

import { div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { isLightTheme } from "./core/accent.js";
import { isAttentionStatus, statusToken } from "./core/agent-status.js";
import { PEEK_HEADER_HEIGHT } from "./core/peek-window.js";
import { RADIUS, SPACE, TYPE } from "./core/scale.js";
import {
  hexAlpha,
  renderProgramIcon,
  renderWorkspaceEyebrow,
} from "./toast-cards.js";

const stop = (_e, cx) => cx.stop_propagation();

function renderFocusIconButton(t, { id, tooltip, onClick }) {
  return div()
    .id(id)
    .size(20)
    .rounded(RADIUS.sm)
    .flex_none()
    .flex()
    .items_center()
    .justify_center()
    .text_color(t.muted)
    .cursor_pointer()
    .tooltip(tooltip)
    .hover((s) => s.bg(t.hover).text_color(t.foreground))
    .on_mouse_down("left", stop)
    .on_mouse_down("right", stop)
    .on_click((_e, cx) => {
      cx.stop_propagation();
      onClick?.(cx);
    })
    .child(svg("mods/arbor-toast/focus.svg").size(11.5));
}

export function renderPeekHeader(vm, t, options = {}) {
  const { onFocus, onPromote, onCollapse, onClose, onPointer } = options;
  const key = vm.overlayId || vm.terminal || "peek";
  const light = isLightTheme(t);
  const attention = isAttentionStatus(vm.status);
  const statusColor = t[vm.statusToken ?? statusToken(vm.status)] ?? t.foreground;
  const statusBg = attention
    ? hexAlpha(statusColor, light ? "1f" : "26")
    : t.raised;
  const chipText = vm.elapsedLabel
    ? `${vm.statusLabel} · ${vm.elapsedLabel}`
    : vm.statusLabel;

  return v_flex()
    .id(`peek-header-${key}`)
    .w_full()
    .h(PEEK_HEADER_HEIGHT)
    .px(SPACE.s4)
    .gap(SPACE.s2)
    .justify_center()
    .bg(t.popover)
    .cursor_grab()
    // Not stopped: a press here still drags the window; a move reports where it now is.
    .on_mouse_move((e, _cx) => onPointer?.(e))
    .tooltip(vm.tooltip)
    .child(
      h_flex()
        .h(22)
        .items_center()
        .gap(SPACE.s4)
        .min_w(0)
        .child(
          renderWorkspaceEyebrow(vm, t, {
            workspaceMaxW: 148,
            workspaceSoloMaxW: 280,
            branchMaxW: 140,
            branchWithMachineMaxW: 92,
            machineMaxW: 68,
          }),
        )
        .child(
          h_flex()
            .flex_none()
            .items_center()
            .gap(SPACE.s2)
            .child(
              vm.canPromoteToSession
                ? renderFocusIconButton(t, {
                    id: `peek-header-promote-${key}`,
                    tooltip: vm.promoteTooltip,
                    onClick: (cx) => onPromote?.(vm, cx),
                  })
                : renderFocusIconButton(t, {
                    id: `peek-header-focus-${key}`,
                    tooltip: vm.focusTooltip,
                    onClick: (cx) => onFocus?.(vm, cx),
                  }),
            )
            .child(
              div()
                .id(`peek-header-collapse-${key}`)
                .size(20)
                .rounded(RADIUS.sm)
                .flex_none()
                .flex()
                .items_center()
                .justify_center()
                .text_color(t.muted)
                .cursor_pointer()
                .tooltip(vm.collapseTooltip)
                .hover((s) => s.bg(t.hover).text_color(t.foreground))
                .on_mouse_down("left", stop)
                .on_mouse_down("right", stop)
                .on_click((_e, cx) => {
                  cx.stop_propagation();
                  onCollapse?.(vm, cx);
                })
                .child(svg("mods/workspace-chrome/chevron-down.svg").size(11)),
            )
            .child(
              div()
                .id(`peek-header-close-${key}`)
                .size(20)
                .rounded(RADIUS.sm)
                .flex_none()
                .flex()
                .items_center()
                .justify_center()
                .text_color(t.muted)
                .cursor_pointer()
                .tooltip(vm.closeTooltip)
                .hover((s) => s.bg(t.hover).text_color(t.foreground))
                .on_mouse_down("left", stop)
                .on_mouse_down("right", stop)
                .on_click((_e, cx) => {
                  cx.stop_propagation();
                  onClose?.(vm, cx);
                })
                .child(svg("mods/pane/close.svg").size(10)),
            ),
        ),
    )
    .child(
      h_flex()
        .h(22)
        .items_center()
        .gap(SPACE.s4)
        .min_w(0)
        .child(
          h_flex()
            .flex_1()
            .min_w(0)
            .items_center()
            .gap(SPACE.s3)
            .child(renderProgramIcon(vm.program, 14, t.muted))
            .child(
              div()
                .flex_1()
                .min_w(0)
                .truncate()
                .text_size(TYPE.md)
                .font_semibold()
                .text_color(t.foreground)
                .child(vm.sessionTitle),
            ),
        )
        .child(
          h_flex()
            .id(`peek-header-status-${key}`)
            .h(18)
            .px(SPACE.s3)
            .rounded(RADIUS.sm)
            .flex_none()
            .items_center()
            .bg(statusBg)
            .text_size(TYPE.sm)
            .font_semibold()
            .text_color(statusColor)
            .child(chipText),
        ),
    );
}
