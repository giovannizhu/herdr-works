// Arbor Settings -> General -> Notifications sub-view (`<= 800` lines).
// Renders the client-local `System Notifications` toggle and inline `Test` button backed by
// `arbor-toast.test-system-notification` and `shared("herdr-works.arbor.systemNotifyTestStatus")`.

import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import {
  SYSTEM_NOTIFY_TEST_TIMEOUT_MS,
  resolveSystemNotificationTestFeedback,
} from "./core/notifications-status.js";
import { flushAsync } from "./settings-canopy.js";
import { RADIUS, SPACE, TYPE } from "./core/scale.js";

const stop = (_e, cx) => cx.stop_propagation();

function resolveFeedbackColor(t, state) {
  // CONTRIBUTING.md §4.3: reserve working/blocked/done strictly for live Session attention;
  // style non-session test feedback with ANSI / neutral semantic tokens.
  if (state === "sent") return t.ansi2 ?? t.foreground;
  if (state === "failed") return t.ansi1 ?? t.foreground;
  if (state === "sending") return t.muted;
  return t.dim;
}

export function renderNotificationsSection({
  theme: t,
  tr,
  settings,
  controller,
  overlayState,
  renderSectionTitle,
  renderTogglePill,
}) {
  const enabled = settings.systemNotifications !== false;
  const rawStatus = controller.getSystemNotificationTestStatus?.() ?? null;
  const feedback = resolveSystemNotificationTestFeedback(rawStatus, {
    minAt: overlayState?.settingsOpenedAt ?? null,
    pending: overlayState?.systemNotifyTestPending ?? null,
    now: Date.now(),
    tr,
  });
  const isSending = feedback.state === "sending";
  const statusColor = resolveFeedbackColor(t, feedback.state);

  return v_flex()
    .gap(SPACE.s4)
    .child(renderSectionTitle(t, tr("settings.section.notifications")))
    .child(
      v_flex()
        .id("arbor-setting-notifications-card")
        .rounded(RADIUS.lg)
        .overflow_hidden()
        .bg(t.chrome)
        .border(1)
        .border_color(t.border)
        .child(
          h_flex()
            .id("arbor-setting-system-notifications")
            .px(SPACE.s6)
            .py(SPACE.s4)
            .gap(SPACE.s6)
            .items_center()
            .cursor_pointer()
            .hover((s) => s.bg(t.hover))
            .on_mouse_down("left", stop)
            .on_click((_e, clickCx) => {
              if (overlayState) overlayState.languageMenuOpen = false;
              controller.registry.updateSettings({ systemNotifications: !enabled });
              flushAsync(controller, clickCx);
              clickCx.notify();
            })
            .child(
              v_flex()
                .flex_1()
                .min_w(0)
                .gap(SPACE.s1)
                .child(
                  div()
                    .text_size(TYPE.md)
                    .font_medium()
                    .text_color(t.foreground)
                    .child(tr("settings.notifications.system.title")),
                )
                .child(
                  div()
                    .text_size(TYPE.sm)
                    .line_height("16px")
                    .text_color(t.dim)
                    .whitespace_normal()
                    .child(tr("settings.notifications.system.description")),
                ),
            )
            .child(renderTogglePill(t, enabled)),
        )
        .child(
          h_flex()
            .id("arbor-setting-system-notifications-test-row")
            .px(SPACE.s6)
            .py(SPACE.s4)
            .gap(SPACE.s4)
            .items_center()
            .border_t(1)
            .border_color(t.border)
            .child(
              div()
                .id("arbor-setting-system-notifications-test")
                .h(26)
                .px(SPACE.s4)
                .flex_none()
                .rounded(RADIUS.md)
                .flex()
                .items_center()
                .justify_center()
                .bg(t.raised)
                .border(1)
                .border_color(t.border)
                .text_size(TYPE.sm)
                .font_medium()
                .text_color(isSending ? t.muted : t.foreground)
                .cursor_pointer()
                .hover((s) => s.bg(t.hover).text_color(t.foreground))
                .on_mouse_down("left", stop)
                .on_click((_e, clickCx) => {
                  const token = (overlayState?.systemNotifyTestToken ?? 0) + 1;
                  if (overlayState) {
                    overlayState.languageMenuOpen = false;
                    overlayState.systemNotifyTestToken = token;
                    overlayState.systemNotifyTestPending = {
                      baseSeq: rawStatus?.seq ?? 0,
                      requestedAt: Date.now(),
                      token,
                    };
                  }
                  controller.triggerSystemNotificationTest?.();
                  clickCx.timer?.after?.(SYSTEM_NOTIFY_TEST_TIMEOUT_MS + 50, (timerCx) => {
                    if (
                      !overlayState ||
                      overlayState.closed ||
                      overlayState.systemNotifyTestPending?.token !== token
                    ) {
                      return;
                    }
                    timerCx.notify();
                  });
                  clickCx.notify();
                })
                .child(tr("settings.notifications.test.action")),
            )
            .child(
              div()
                .id("arbor-setting-system-notifications-status")
                .flex_1()
                .min_w(0)
                .text_size(TYPE.sm)
                .line_height("16px")
                .text_color(statusColor)
                .when(feedback.state === "sent" || feedback.state === "failed", (el) =>
                  el.font_medium(),
                )
                .truncate()
                .when(feedback.state === "failed", (el) => el.tooltip(feedback.text))
                .child(feedback.text),
            ),
        ),
    );
}
