// Shared GPUI view helpers: semantic color helpers, native pill toggles, host badges,
// visible Scrollbar.vertical().mode("always") wrapper, and inner-overlay Escape key context.

import { div } from "gpui-kit";
import { Scrollbar, h_flex } from "gpui-base";
import {
  adoptionStateTone,
  formatMachineLoginCommand,
  machineStateLabel,
  machineStateTone,
} from "./core/ui-text.js";

export const SBE_ROOT_KEY_CONTEXT = "StatusBarEditorRoot";
export const SBE_INPUT_KEY_CONTEXT = "StatusBarEditorInput";
export const SBE_OVERLAY_KEY_CONTEXT = "StatusBarEditorInnerOverlay";
export const SBE_OVERLAY_ACTIONS = Object.freeze({
  escapeRoot: "status_bar_editor::EscapeRoot",
  blurInput: "status_bar_editor::BlurInput",
  closeOverlay: "status_bar_editor::CloseInnerOverlay",
});

export function overlayKeyBindings() {
  return [
    {
      keystroke: "escape",
      action: SBE_OVERLAY_ACTIONS.escapeRoot,
      context: SBE_ROOT_KEY_CONTEXT,
    },
    {
      keystroke: "escape",
      action: SBE_OVERLAY_ACTIONS.blurInput,
      context: SBE_INPUT_KEY_CONTEXT,
    },
    {
      keystroke: "escape",
      action: SBE_OVERLAY_ACTIONS.closeOverlay,
      context: SBE_OVERLAY_KEY_CONTEXT,
    },
  ];
}

export function stopProp(_e, cx) {
  cx?.stop_propagation?.();
}

export function resolveThemeColor(t, token, fallback) {
  if (!token) return fallback;
  if (t && t[token]) return t[token];
  return fallback;
}

export function hexAlpha(hex, alphaHex) {
  if (typeof hex !== "string" || !hex.startsWith("#")) return hex;
  if (hex.length === 7) return `${hex}${alphaHex}`;
  if (hex.length === 9) return `${hex.slice(0, 7)}${alphaHex}`;
  return hex;
}

export function isLightColorHex(hex) {
  if (typeof hex !== "string" || !hex.startsWith("#") || hex.length < 7) return false;
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  return ![r, g, b].some(Number.isNaN) && (r * 299 + g * 587 + b * 114) / 1000 > 150;
}

export function secondaryLabelColor(t) {
  return isLightColorHex(t?.background) ? t.muted : t.dim;
}

// Maps GPUI-free semantic tones ("ok", "warn", "error", "muted"/"neutral") to steady-state
// theme tokens (strictly avoids agent attention tokens t.working/t.blocked/t.done).
export function semanticToneColor(tone, t, neutralToken = "muted") {
  if (tone === "ok") return t.ansi2;
  if (tone === "warn") return t.ansi3;
  if (tone === "error") return t.ansi1;
  return t[neutralToken] || t.muted;
}

export function adoptionStateColor(state, t, neutralToken = "muted") {
  return semanticToneColor(adoptionStateTone(state), t, neutralToken);
}

// Steady-state host indicator color (strictly avoids agent attention tokens t.working/t.blocked/t.done).
export function machineStateColor(state, t, isLocal = false) {
  return semanticToneColor(machineStateTone(state, isLocal), t, "muted");
}

export function renderTogglePill(t, checked) {
  const thumbBg = checked
    ? (t.accent_foreground || (isLightColorHex(t.accent) ? t.background : t.solid_foreground || t.foreground))
    : t.muted;
  return h_flex()
    .w(32)
    .h(18)
    .px(2)
    .flex_none()
    .items_center()
    .rounded_full()
    .bg(checked ? t.accent : t.raised)
    .border_1()
    .border_color(checked ? t.accent : t.border)
    .when(Boolean(checked), (el) => el.justify_end())
    .when(!checked, (el) => el.justify_start())
    .child(div().size(12).rounded_full().bg(thumbBg));
}

export function renderHostPill(tr, t, machineDescriptor, { machineStatus = "ready" } = {}) {
  const isLocal = !machineDescriptor || machineDescriptor.isLocal;
  const label = isLocal ? tr("machine.local") : tr("machine.remotePill", { host: machineDescriptor.label });
  const state = isLocal ? "connected" : (machineStatus === "ready" ? "connected" : machineStatus);
  const dotColor = machineStateColor(state, t, isLocal);
  return h_flex()
    .flex_none()
    .items_center()
    .gap(5)
    .px(7)
    .py(2)
    .rounded(4)
    .bg(t.surface)
    .border_1()
    .border_color(isLocal ? t.border : hexAlpha(dotColor, "66"))
    .child(div().size(6).rounded_full().flex_none().bg(dotColor))
    .child(
      div()
        .text_size(10)
        .font_medium()
        .text_color(isLocal ? t.muted : t.foreground)
        .child(label)
    );
}

export function renderOfflineBanner({
  tr,
  controller,
  t,
  monoFont,
  copiedLoginCmd,
  actions,
  bannerId = "remote-offline-banner",
  copyBtnId = "btn-copy-machine-login",
}) {
  if (controller.isTargetMachineReady()) return null;
  const activeDesc = controller.getActiveMachineDescriptor();
  const machineId = controller.activeMachine || activeDesc?.label || "remote";
  const machineName = activeDesc?.label || machineId;
  const status = controller.machineStatus;
  const dotColor = machineStateColor(status, t, false);
  const loginCmd = formatMachineLoginCommand(machineId);

  return h_flex()
    .id(bannerId)
    .w_full()
    .flex_none()
    .px(14)
    .py(7)
    .gap(8)
    .items_center()
    .justify_between()
    .bg(t.surface)
    .border_b(1)
    .border_color(t.border)
    .child(
      h_flex()
        .flex_1()
        .min_w(0)
        .items_center()
        .gap(8)
        .child(div().size(7).rounded_full().flex_none().bg(dotColor))
        .child(
          div()
            .flex_1()
            .min_w(0)
            .text_size(11)
            .text_color(t.foreground)
            .whitespace_normal()
            .child(
              controller.machineError
                ? tr.msg(controller.machineError)
                : tr("machine.offlineBanner", { host: machineName, state: machineStateLabel(tr, status) })
            )
        )
    )
    .when(status === "needs_login", (el) =>
      el.child(
        h_flex()
          .id(copyBtnId)
          .flex_none()
          .items_center()
          .gap(6)
          .px(8)
          .py(3)
          .rounded(4)
          .bg(t.background)
          .border_1()
          .border_color(copiedLoginCmd ? t.ansi2 : t.border)
          .cursor_pointer()
          .hover((s) => s.border_color(t.accent))
          .tooltip(tr("machine.copyLogin.tooltip"))
          .on_mouse_down("left", stopProp)
          .on_click((_e, cx) => actions.copyLoginCommand(loginCmd, cx))
          .child(div().font_family(monoFont).text_size(10).text_color(t.foreground).child(loginCmd))
          .child(
            div()
              .text_size(10)
              .font_medium()
              .text_color(copiedLoginCmd ? t.ansi2 : t.accent)
              .child(copiedLoginCmd ? tr("common.copied") : tr("common.copy"))
          )
      )
    );
}

export function scrollPaneWithBar({ id, scrollHandle, content }) {
  return div()
    .flex_1()
    .min_h(0)
    .w_full()
    .relative()
    .child(
      content
        .id(id)
        .absolute()
        .inset_0()
        .overflow_y_scroll()
        .when(Boolean(scrollHandle), (el) => el.track_scroll(scrollHandle))
    )
    .child(Scrollbar.vertical(id).mode("always").absolute().inset_0());
}

// One-line notice strip under the header; `notice.text` is a Message (ADR 0006).
export function renderNoticeBar({ tr, t, notice, onDismiss }) {
  const noticeColor =
    notice.level === "error" ? t.ansi1
    : notice.level === "warning" ? t.ansi3
    : notice.level === "success" ? t.ansi2
    : t.muted;
  return h_flex()
    .w_full()
    .flex_none()
    .px(14)
    .py(5)
    .items_center()
    .justify_between()
    .bg(t.surface)
    .border_b(1)
    .border_color(t.border)
    .child(div().text_size(11).text_color(noticeColor).truncate().child(tr.msg(notice.text)))
    .child(
      div()
        .id("btn-dismiss-notice")
        .px(6)
        .text_size(11)
        .text_color(t.dim)
        .cursor_pointer()
        .hover((s) => s.text_color(t.foreground))
        .on_click((_e, cx) => onDismiss(cx))
        .child("×")
    );
}
