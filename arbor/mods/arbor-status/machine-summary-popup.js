// Multi-Machine Summary popup view (`props().overlayMode === "machine-summary"`).
// Opened when clicking `global.host` in `arbor-status`. Uses an explicit computed pixel
// height on the root (`.w_full().min_h(0).h(computedPx)`) so `kind: "popup"` never
// collapses to 0px, and follows ADR-0003 attention color discipline across dark/light themes.

import { div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { RADIUS, SPACE, TYPE } from "./core/scale.js";
import {
  MACHINE_SUMMARY_POPUP_HEIGHT,
  MACHINE_SUMMARY_POPUP_WIDTH,
  estimateMachineSummaryHeight,
  hexAlpha,
  projectMachineSummary,
  resolveHostHealthColors,
} from "./core/machine-summary.js";
import { DEFAULT_LOCALE, createTranslator } from "./core/i18n.js";
import { statusToken } from "./core/agent-status.js";
import { STATUS_ROLE } from "./core/status-role.js";

const stop = (_e, cx) => cx.stop_propagation();

export function openMachineSummaryOverlay(herdr, at = null) {
  if (!herdr?.openOverlay) return null;
  return herdr.openOverlay({
    mod: "arbor-status",
    kind: "popup",
    key: "arbor-machine-summary",
    width: MACHINE_SUMMARY_POPUP_WIDTH,
    height: MACHINE_SUMMARY_POPUP_HEIGHT,
    ...(at ? { at } : { at: "pointer" }),
    props: {
      overlayMode: STATUS_ROLE.MACHINE_SUMMARY,
    },
  });
}

function renderMeterBar(t, pct, critical) {
  const safePct = Number.isFinite(pct) ? Math.max(0, Math.min(100, pct)) : 0;
  const fillWidth = safePct > 0 ? `${Math.max(4, safePct)}%` : "0%";
  const fillColor = critical ? (t.ansi3 ?? t.muted) : t.muted;
  return div()
    .w_full()
    .h(4)
    .rounded(RADIUS.pill)
    .overflow_hidden()
    .bg(t.border)
    .when(Number.isFinite(pct), (el) =>
      el.child(
        div()
          .h(4)
          .w(fillWidth)
          .rounded(RADIUS.pill)
          .bg(fillColor),
      ),
    );
}

function renderMachineCard(t, card, tr, onFocusBlocked = null) {
  const healthColors = resolveHostHealthColors(t, card.health, t.popover || t.chrome);

  const headerRow = h_flex()
    .w_full()
    .items_center()
    .justify_between()
    .gap(SPACE.s4)
    .child(
      h_flex()
        .flex_1()
        .min_w(0)
        .items_center()
        .gap(SPACE.s3)
        .child(
          svg(`mods/workspace-chrome/${card.icon}.svg`)
            .size(13)
            .flex_none()
            .text_color(healthColors.icon),
        )
        .child(
          div()
            .min_w(0)
            .truncate()
            .text_size(TYPE.md)
            .font_semibold()
            .text_color(t.foreground)
            .child(card.name),
        )
        .when(card.isActive, (el) =>
          el.child(
            div()
              .flex_none()
              .px(SPACE.s2)
              .h(16)
              .rounded(RADIUS.sm)
              .flex()
              .items_center()
              .bg(hexAlpha(t.accent, "1f"))
              .text_size(TYPE.xs)
              .font_medium()
              .text_color(t.muted)
              .child(tr("machine.badge.active")),
          ),
        ),
    )
    .child(
      h_flex()
        .flex_none()
        .items_center()
        .gap(SPACE.s3)
        .when(Boolean(card.osLabel), (el) =>
          el.child(
            div()
              .text_size(TYPE.xs)
              .text_color(t.dim)
              .child(card.osLabel),
          ),
        )
        .child(
          card.health === "ready"
            ? div().text_size(TYPE.xs).text_color(t.dim).child(card.healthLabel)
            : div()
                .px(SPACE.s2)
                .h(16)
                .rounded(RADIUS.sm)
                .flex()
                .items_center()
                .bg(healthColors.badgeBg)
                .text_size(TYPE.xs)
                .font_semibold()
                .text_color(healthColors.badgeText)
                .child(card.healthLabel),
        ),
    );

  const metricsSection =
    card.health !== "ready"
      ? div()
          .text_size(TYPE.sm)
          .line_height("16px")
          .text_color(t.dim)
          .child(
            card.health === "loading"
              ? tr("machine.status.loadingDetail")
              : tr("machine.status.offlineDetail"),
          )
      : v_flex()
          .w_full()
          .gap(SPACE.s3)
          .child(
            h_flex()
              .w_full()
              .gap(SPACE.s4)
              .child(
                v_flex()
                  .flex_1()
                  .min_w(0)
                  .gap(SPACE.s1)
                  .child(
                    h_flex()
                      .w_full()
                      .justify_between()
                      .items_center()
                      .child(div().text_size(TYPE.xs).text_color(t.dim).child("CPU"))
                      .child(
                        div()
                          .text_size(TYPE.sm)
                          .font_medium()
                          .text_color(t.foreground)
                          .child(card.cpuText),
                      ),
                  )
                  .child(renderMeterBar(t, card.cpuPct, false)),
              )
              .child(
                v_flex()
                  .flex_1()
                  .min_w(0)
                  .gap(SPACE.s1)
                  .child(
                    h_flex()
                      .w_full()
                      .justify_between()
                      .items_center()
                      .child(div().text_size(TYPE.xs).text_color(t.dim).child("RAM"))
                      .child(
                        div()
                          .text_size(TYPE.sm)
                          .font_medium()
                          .text_color(card.memCritical ? (t.ansi3 ?? t.foreground) : t.foreground)
                          .child(card.memText),
                      ),
                  )
                  .child(renderMeterBar(t, card.memPct, card.memCritical)),
              ),
          )
          .child(
            h_flex()
              .w_full()
              .flex_wrap()
              .gap_x(SPACE.s4)
              .gap_y(SPACE.s1)
              .items_center()
              .text_size(TYPE.xs)
              .text_color(t.muted)
              .child(div().child(tr("machine.metric.diskLabel", { value: card.diskText })))
              .when(Boolean(card.swapText), (el) =>
                el.child(div().text_color(t.dim).child(tr("machine.metric.swapLabel", { value: card.swapText }))),
              )
              .when(Boolean(card.netText), (el) =>
                el.child(div().text_color(t.muted).child(tr("machine.metric.netLabel", { value: card.netText }))),
              ),
          );

  const agentSummaryText =
    card.agentTotal > 0
      ? tr.count("machine.agents.total", card.agentTotal)
      : tr("machine.agents.none");

  // Status colours are Agent Status tokens (core/agent-status.js), never picked here.
  const workingInk = t[statusToken("working")];
  const blockedInk = t[statusToken("blocked")];
  const footerRow = h_flex()
    .w_full()
    .pt(SPACE.s2)
    .border_t(1)
    .border_color(hexAlpha(t.border, "99"))
    .items_center()
    .justify_between()
    .gap(SPACE.s4)
    .text_size(TYPE.sm)
    .child(div().text_color(card.agentTotal > 0 ? t.muted : t.dim).child(agentSummaryText))
    .child(
      h_flex()
        .flex_none()
        .items_center()
        .gap(SPACE.s4)
        .when(card.agentWorking > 0, (el) =>
          el.child(
            div()
              .text_color(workingInk)
              .child(tr("machine.agents.working", { count: card.agentWorking })),
          ),
        )
        .when(card.agentBlocked > 0, (el) =>
          el.child(
            card.blockedTarget && onFocusBlocked
              ? h_flex()
                  .id(`arbor-machine-blocked-${card.key}`)
                  .flex_none()
                  .h(20)
                  .px(SPACE.s3)
                  .gap(SPACE.s2)
                  .items_center()
                  .rounded(RADIUS.sm)
                  .bg(hexAlpha(blockedInk, "22"))
                  .border(1)
                  .border_color(hexAlpha(blockedInk, "66"))
                  .text_size(TYPE.sm)
                  .font_semibold()
                  .text_color(blockedInk)
                  .cursor_pointer()
                  .hover((s) => s.bg(hexAlpha(blockedInk, "38")).border_color(blockedInk))
                  .tooltip(tr("status.agents.focusBlockedTooltip"))
                  .on_mouse_down("left", stop)
                  .on_mouse_down("right", stop)
                  .on_click((_e, clickCx) => {
                    clickCx.stop_propagation();
                    onFocusBlocked(card.blockedTarget);
                  })
                  .child(tr.count("machine.agents.blocked", card.agentBlocked))
                  .child(div().text_size(TYPE.xs).child("▸"))
              : div()
                  .font_medium()
                  .text_color(blockedInk)
                  .child(tr.count("machine.agents.blocked", card.agentBlocked)),
          ),
        ),
    );

  return v_flex()
    .id(`arbor-machine-card-${card.key}`)
    .flex_none()
    .w_full()
    .p(SPACE.s4)
    .gap(SPACE.s3)
    .rounded(RADIUS.lg)
    .bg(card.isActive ? t.raised : t.surface)
    .border(1)
    .border_color(t.border)
    .child(headerRow)
    .child(metricsSection)
    .child(footerRow);
}

export function renderMachineSummaryPopup({
  theme: t,
  machines,
  spaces,
  agents,
  telemetry,
  activeMachine,
  readStamps = null,
  locale = DEFAULT_LOCALE,
  scrollHandle,
  focusHandle,
  onFocusBlocked = null,
  onClose,
}) {
  const tr = createTranslator(locale);
  const summary = projectMachineSummary({
    machines,
    spaces,
    agents,
    telemetry,
    activeMachine,
    readStamps,
    locale: tr.locale,
  });
  const computedHeight = estimateMachineSummaryHeight({ cards: summary.cards });

  const header = h_flex()
    .flex_none()
    .w_full()
    .h(44)
    .px(SPACE.s6)
    .items_center()
    .justify_between()
    .border_b(1)
    .border_color(t.border)
    .child(
      h_flex()
        .items_center()
        .gap(SPACE.s4)
        .child(
          div()
            .text_size(TYPE.md)
            .font_semibold()
            .text_color(t.foreground)
            .child(tr("machine.popup.title")),
        )
        .child(
          div()
            .text_size(TYPE.sm)
            .text_color(t.dim)
            .child(
              tr("machine.popup.onlineCount", {
                ready: summary.readyMachines,
                total: summary.totalMachines,
              }),
            ),
        ),
    )
    .child(
      div()
        .id("arbor-machine-summary-close")
        .size(22)
        .rounded(RADIUS.sm)
        .flex()
        .items_center()
        .justify_center()
        .cursor_pointer()
        .text_color(t.dim)
        .hover((s) => s.bg(t.hover).text_color(t.foreground))
        .tooltip(tr("machine.popup.close"))
        .on_mouse_down("left", stop)
        .on_click((_e, clickCx) => {
          clickCx.stop_propagation();
          onClose?.();
        })
        .child(svg("mods/workspace-chrome/x.svg").size(12).flex_none()),
    );

  const body = v_flex()
    .id("arbor-machine-summary-body")
    .flex_1()
    .min_h(0)
    .p(SPACE.s4)
    .gap(SPACE.s4)
    .overflow_y_scrollbar()
    .when(Boolean(scrollHandle), (el) => el.track_scroll(scrollHandle))
    .children(summary.cards.map((card) => renderMachineCard(t, card, tr, onFocusBlocked)));

  return v_flex()
    .id("arbor-machine-summary-popup")
    .w_full()
    .min_h(0)
    .h(computedHeight)
    .bg(t.popover)
    .when(Boolean(focusHandle), (el) => el.track_focus(focusHandle))
    .on_key_down((e, keyCx) => {
      if (e?.key === "escape" || e?.key === "Escape") {
        keyCx.stop_propagation();
        onClose?.();
      }
    })
    .child(header)
    .child(body);
}
