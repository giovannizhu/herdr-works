// Shared native GPUI primitives for Account Manager (Variant A — Switchboard Cards).
// Uses ONLY semantic Herdr theme() tokens — NEVER working/blocked/done.

import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { createTranslator } from "../core/i18n.js";
import { SPIN_FRAMES, SPIN_FRAME_MS, hexAlpha, formatContextLine } from "../core/view-helpers.js";
import { renderCliMissingCard, renderCliOutdatedBanner } from "./install-card.js";

const DEFAULT_TR = createTranslator("en");

export function monoFont(settings) {
  return typeof settings?.font_family === "string" && settings.font_family.length > 0
    ? settings.font_family
    : "JetBrains Mono";
}

export function renderSpinner(color) {
  return div()
    .w(10)
    .flex_none()
    .text_color(color)
    .frames(SPIN_FRAMES, SPIN_FRAME_MS)
    .child(SPIN_FRAMES[0]);
}

export function renderPrimaryButton(
  t,
  { id, label, enabled = true, pending = false, onClick, h = 24, px = 9, textSize = 11.5 },
) {
  const active = enabled && !pending;
  return h_flex()
    .id(id)
    .h(h)
    .px(px)
    .gap(5)
    .flex_none()
    .items_center()
    .justify_center()
    .rounded(5)
    .bg(active ? t.solid : t.raised)
    .border_1()
    .border_color(active ? t.solid : t.border)
    .text_size(textSize)
    .font_medium()
    .text_color(active ? t.solid_foreground : t.muted)
    .when(active, (el) => el.cursor_pointer().hover((s) => s.opacity(0.88)).on_click((_e, cx) => onClick(cx)))
    .when(pending, (el) => el.child(renderSpinner(t.muted)))
    .child(div().whitespace_nowrap().child(label));
}

export function renderGhostChip(t, { id, label, enabled = true, onClick, tooltip = null, hoverColor = null }) {
  return div()
    .id(id)
    .h(22)
    .px(6)
    .flex()
    .flex_none()
    .items_center()
    .justify_center()
    .rounded(4)
    .text_size(11)
    .whitespace_nowrap()
    .text_color(enabled ? t.muted : t.dim)
    .when(Boolean(tooltip), (el) => el.tooltip(tooltip))
    .when(enabled, (el) =>
      el
        .cursor_pointer()
        .hover((s) => s.bg(t.hover).text_color(hoverColor ?? t.foreground))
        .on_click((_e, cx) => onClick(cx)),
    )
    .child(label);
}

// Two-step destructive Remove confirmation button shared by Account cards and
// Orphaned Link rows. Min-width slot avoids English width collapse while
// expanding cleanly for longer translations.
export function renderRemoveButton(t, { id, remove, busy = false, disabledTooltip = null, onArm, onConfirm }) {
  if (!remove?.visible) return null;
  const base = div()
    .id(id)
    .min_w(58)
    .px(6)
    .h(22)
    .flex()
    .flex_none()
    .items_center()
    .justify_center()
    .rounded(4)
    .text_size(11)
    .whitespace_nowrap();

  if (remove.disabled) {
    return base
      .text_color(t.dim)
      .opacity(0.55)
      .when(Boolean(disabledTooltip), (el) => el.tooltip(disabledTooltip))
      .child(remove.label);
  }

  if (remove.armed) {
    return base
      .border_1()
      .border_color(t.ansi1)
      .bg(hexAlpha(t.ansi1, "1f"))
      .font_medium()
      .text_color(t.ansi1)
      .when(!busy, (el) =>
        el
          .cursor_pointer()
          .hover((s) => s.bg(hexAlpha(t.ansi1, "33")))
          .on_click((_e, cx) => onConfirm(cx)),
      )
      .child(remove.label);
  }

  return base
    .text_color(busy ? t.dim : t.muted)
    .when(!busy, (el) =>
      el
        .cursor_pointer()
        .hover((s) => s.bg(t.hover).text_color(t.ansi1))
        .on_click((_e, cx) => onArm(cx)),
    )
    .child(remove.label);
}

export function renderBorderedButton(t, { id, label, enabled = true, onClick, h = 28, px = 10 }) {
  return div()
    .id(id)
    .h(h)
    .px(px)
    .flex()
    .flex_none()
    .items_center()
    .justify_center()
    .rounded(6)
    .border_1()
    .border_color(t.input)
    .bg(t.raised)
    .text_size(11.5)
    .font_medium()
    .whitespace_nowrap()
    .text_color(enabled ? t.foreground : t.dim)
    .when(enabled, (el) => el.cursor_pointer().hover((s) => s.bg(t.hover)).on_click((_e, cx) => onClick(cx)))
    .child(label);
}

export function renderCommandBox(t, { id, command, copied = false, mono, onCopy, tr = DEFAULT_TR }) {
  return h_flex()
    .id(`am-cmd-${id}`)
    .gap(8)
    .items_center()
    .px(8)
    .py(6)
    .rounded(6)
    .border_1()
    .border_color(t.border)
    .bg(t.raised)
    .child(
      div()
        .flex_1()
        .min_w(0)
        .truncate()
        .font_family(mono)
        .text_size(11)
        .text_color(t.foreground)
        .tooltip(command)
        .child(command),
    )
    .child(
      renderGhostChip(t, {
        id: `am-copy-${id}`,
        label: copied ? tr("action.copied") : tr("action.copy"),
        enabled: true,
        onClick: (cx) => onCopy(id, command, cx),
      }),
    );
}

export function renderNoticeBanner(t, notice, onDismiss, tr = DEFAULT_TR) {
  if (!notice?.text) return null;
  const tone =
    notice.level === "error"
      ? t.ansi1
      : notice.level === "warning"
        ? t.ansi3
        : notice.level === "success"
          ? t.ansi2
          : t.muted;

  return h_flex()
    .id("am-notice")
    .px(9)
    .py(7)
    .gap(8)
    .items_start()
    .rounded(6)
    .border_1()
    .border_color(hexAlpha(tone, "55"))
    .bg(hexAlpha(tone, "14"))
    .child(
      div()
        .flex_1()
        .min_w(0)
        .whitespace_normal()
        .text_size(11.5)
        .text_color(notice.level === "info" ? t.muted : tone)
        .child(tr.msg(notice.text)),
    )
    .child(
      div()
        .id("am-notice-dismiss")
        .w(18)
        .h(18)
        .flex()
        .flex_none()
        .items_center()
        .justify_center()
        .rounded(4)
        .text_size(11)
        .text_color(t.dim)
        .cursor_pointer()
        .hover((s) => s.bg(t.hover).text_color(t.foreground))
        .on_click((_e, cx) => onDismiss(cx))
        .child("×"),
    );
}

export function renderMachineStatusBanner(t, { cliState, machineLayout, statusError, busy, onRetry, tr = DEFAULT_TR }) {
  if (machineLayout === "loading" || (cliState === "loading" && !statusError)) {
    return h_flex()
      .id("am-machine-loading")
      .px(10)
      .py(8)
      .gap(8)
      .items_center()
      .rounded(8)
      .border_1()
      .border_color(t.border)
      .bg(t.surface)
      .child(renderSpinner(t.muted))
      .child(
        div()
          .flex_1()
          .min_w(0)
          .whitespace_normal()
          .text_size(11.5)
          .text_color(t.muted)
          .child(tr("machine.connecting")),
      );
  }

  const isOffline = machineLayout === "unavailable" || cliState === "unreachable";
  const isTimedOut = cliState === "timed_out";
  const isError = cliState === "error";
  if (!isOffline && !isTimedOut && !isError) return null;

  const tone = isError ? t.ansi1 : t.ansi3;
  const title = isOffline
    ? tr("machine.offlineBanner")
    : isTimedOut
      ? tr("machine.timedOutBanner")
      : tr.msg(statusError?.message) || tr("machine.statusErrorFallback");

  return h_flex()
    .id("am-machine-error")
    .px(9)
    .py(7)
    .gap(8)
    .items_center()
    .rounded(6)
    .border_1()
    .border_color(hexAlpha(tone, "55"))
    .bg(hexAlpha(tone, "14"))
    .child(div().flex_1().min_w(0).whitespace_normal().text_size(11.5).text_color(tone).child(title))
    .child(
      renderGhostChip(t, {
        id: "am-machine-retry",
        label: tr("action.retry"),
        enabled: !busy,
        onClick: onRetry,
      }),
    );
}

export function renderTabPreamble(t, { snap, mono, busy, actions, tr = DEFAULT_TR }) {
  const ui = snap.ui ?? {};
  const items = [];
  const noticeEl = renderNoticeBanner(t, snap.notice, (cx) => actions.dismissNotice(cx), tr);
  if (noticeEl) items.push(noticeEl);

  const installProps = {
    install: snap.install,
    machine: snap.selectedMachine,
    copiedId: ui.copiedId ?? null,
    manualOpen: Boolean(ui.installManualOpen),
    mono,
    busy,
    actions,
    tr,
  };
  if (snap.cliState === "missing") {
    items.push(renderCliMissingCard(t, installProps));
    return { items, blocked: true };
  }
  const outdated = renderCliOutdatedBanner(t, installProps);
  if (outdated) items.push(outdated);

  const statusBanner = renderMachineStatusBanner(t, {
    cliState: snap.cliState,
    machineLayout: snap.machineLayout,
    statusError: snap.statusError,
    busy,
    onRetry: (cx) => actions.refreshAll(cx),
    tr,
  });
  if (statusBanner) items.push(statusBanner);

  return { items, blocked: false };
}

export function renderToggleSwitch(t, { id, on, enabled = true, onToggle }) {
  return div()
    .id(id)
    .w(30)
    .h(18)
    .flex_none()
    .p(2)
    .flex()
    .items_center()
    .rounded_full()
    .bg(on ? t.accent : t.input)
    .when(on, (el) => el.justify_end())
    .when(!enabled, (el) => el.opacity(0.5))
    .when(enabled, (el) => el.cursor_pointer().on_click((_e, cx) => onToggle(cx)))
    .child(div().w(14).h(14).rounded_full().bg(on ? t.accent_foreground : t.background));
}

// The muted "Last launched 5m ago" line shared by subscription and Magpie Link cards.
export function renderLastLaunched(t, text) {
  return div().truncate().text_size(10.5).text_color(t.dim).child(text);
}

// Harness filter pills when 2+ Harnesses are present on the Machine, else a
// quiet 11px context line (Accounts tab) or null when `pillsOnly` is set.
export function renderHarnessStrip(t, snap, actions, tr = DEFAULT_TR, { pillsOnly = false } = {}) {
  if (snap.showHarnessFilter && Array.isArray(snap.harnesses) && snap.harnesses.length > 1) {
    return h_flex()
      .id("am-harness-filter")
      .h(24)
      .flex_none()
      .gap(4)
      .items_center()
      .children(
        snap.harnesses.map((h) => {
          const active = snap.activeHarness?.id === h.id;
          return div()
            .id(`am-harness-${h.id}`)
            .h(22)
            .px(8)
            .flex()
            .flex_none()
            .items_center()
            .rounded(5)
            .text_size(11)
            .whitespace_nowrap()
            .bg(active ? t.selected : t.surface)
            .text_color(active ? t.foreground : t.muted)
            .when(active, (el) => el.font_medium())
            .when(!active, (el) =>
              el
                .cursor_pointer()
                .hover((s) => s.bg(t.hover).text_color(t.foreground))
                .on_click((_e, cx) => actions.selectHarness(h.id, cx)),
            )
            .child(h.displayName);
        }),
      );
  }

  if (pillsOnly) return null;
  const text = formatContextLine(snap, tr);
  if (!text) return null;
  return div()
    .id("am-harness-context")
    .h(18)
    .flex_none()
    .text_size(11)
    .text_color(t.dim)
    .truncate()
    .child(text);
}
