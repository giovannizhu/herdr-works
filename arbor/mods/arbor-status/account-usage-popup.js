// Account Usage popup view (`props().overlayMode === "account-usage"`).
// Opened when clicking `global.quota` in `arbor-status` or invoking `arbor-status.account-usage`.
// Uses an explicit computed pixel height on the root (`.w_full().min_h(0).h(computedHeight)`)
// so `kind: "popup"` never collapses to 0px, and follows ADR-0003 attention color discipline.

import { div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { RADIUS, SPACE, TYPE } from "./core/scale.js";
import {
  ACCOUNT_USAGE_POPUP_HEIGHT,
  ACCOUNT_USAGE_POPUP_WIDTH,
  estimateAccountUsagePopupHeight,
  projectAccountUsageSummary,
} from "./core/account-usage-summary.js";
import { hexAlpha } from "./core/color.js";
import { DEFAULT_LOCALE, createTranslator } from "./core/i18n.js";
import { STATUS_ROLE } from "./core/status-role.js";

const stop = (_e, cx) => cx.stop_propagation();

const PROVIDER_LABEL_KEYS = Object.freeze({
  claude: "quota.provider.claude",
  antigravity: "quota.provider.antigravity",
  codex: "quota.provider.codex",
});

export function openAccountUsageOverlay(herdr, at = null) {
  if (!herdr?.openOverlay) return null;
  return herdr.openOverlay({
    mod: "arbor-status",
    kind: "popup",
    key: "arbor-account-usage",
    width: ACCOUNT_USAGE_POPUP_WIDTH,
    height: ACCOUNT_USAGE_POPUP_HEIGHT,
    ...(at ? { at } : { at: "pointer" }),
    props: {
      overlayMode: STATUS_ROLE.ACCOUNT_USAGE,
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

function renderWindowRow(t, win, tr) {
  const usedColor = win.critical ? (t.ansi3 ?? t.foreground) : t.muted;
  return v_flex()
    .w_full()
    .gap(SPACE.s1)
    .child(
      h_flex()
        .w_full()
        .items_center()
        .justify_between()
        .gap(SPACE.s4)
        .child(
          h_flex()
            .min_w(0)
            .items_center()
            .gap(SPACE.s3)
            .child(
              div()
                .flex_none()
                .text_size(TYPE.sm)
                .font_medium()
                .text_color(t.foreground)
                .child(win.label),
            )
            .child(
              div()
                .min_w(0)
                .truncate()
                .text_size(TYPE.xs)
                .font_medium()
                .text_color(usedColor)
                .child(tr("quota.window.used", { pct: win.usedPct })),
            ),
        )
        .when(Boolean(win.resetText), (el) =>
          el.child(
            div()
              .flex_none()
              .text_size(TYPE.xs)
              .text_color(t.dim)
              .child(win.resetText),
          ),
        ),
    )
    .child(renderMeterBar(t, win.usedPct, win.critical));
}

function renderStatusBadge(t, card) {
  if (card.status === "loading") {
    return h_flex()
      .flex_none()
      .items_center()
      .gap(SPACE.s2)
      .child(
        svg("mods/workspace-chrome/spinner.svg")
          .size(10.5)
          .flex_none()
          .text_color(t.dim)
          .spin(900),
      )
      .child(div().text_size(TYPE.xs).text_color(t.dim).child(card.statusLabel));
  }
  if (card.status === "error") {
    const err = t.ansi1 ?? t.dim;
    return div()
      .flex_none()
      .px(SPACE.s2)
      .h(16)
      .rounded(RADIUS.sm)
      .flex()
      .items_center()
      .bg(hexAlpha(err, "22"))
      .text_size(TYPE.xs)
      .font_semibold()
      .text_color(err)
      .child(card.statusLabel);
  }
  return div()
    .flex_none()
    .text_size(TYPE.xs)
    .text_color(t.dim)
    .child(card.statusLabel);
}

function renderProviderCard(t, card, tr) {
  const providerName = card.name || tr(PROVIDER_LABEL_KEYS[card.id] ?? "quota.provider.claude");
  const hasGroups = card.status === "ok" && Array.isArray(card.groups) && card.groups.length > 0;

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
          div()
            .min_w(0)
            .truncate()
            .text_size(TYPE.md)
            .font_semibold()
            .text_color(t.foreground)
            .child(providerName),
        )
        .when(Boolean(card.plan), (el) =>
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
              .child(card.plan),
          ),
        ),
    )
    .child(renderStatusBadge(t, card));

  const bodySection = hasGroups
    ? v_flex()
        .w_full()
        .gap(SPACE.s3)
        .children(
          card.groups.map((group) =>
            v_flex()
              .w_full()
              .gap(SPACE.s2)
              .when(Boolean(group.label), (el) =>
                el.child(
                  div()
                    .text_size(TYPE.xs)
                    .font_medium()
                    .text_color(t.dim)
                    .child(group.label),
                ),
              )
              .children(group.windows.map((win) => renderWindowRow(t, win, tr))),
          ),
        )
        .when(Boolean(card.sourceLabel), (el) =>
          el.child(
            div()
              .text_size(TYPE.xs)
              .text_color(t.dim)
              .child(card.sourceLabel),
          ),
        )
    : h_flex()
        .w_full()
        .items_start()
        .gap(SPACE.s3)
        .child(
          div()
            .flex_none()
            .text_size(TYPE.sm)
            .line_height("16px")
            .font_medium()
            .text_color(t.dim)
            .child("—"),
        )
        .when(Boolean(card.emptyDetail), (el) =>
          el.child(
            div()
              .flex_1()
              .min_w(0)
              .text_size(TYPE.sm)
              .line_height("16px")
              .text_color(t.dim)
              .whitespace_normal()
              .child(card.emptyDetail),
          ),
        );

  return v_flex()
    .id(`arbor-quota-card-${card.id}`)
    .flex_none()
    .w_full()
    .p(SPACE.s4)
    .gap(SPACE.s3)
    .rounded(RADIUS.lg)
    .bg(card.status === "ok" ? t.raised : t.surface)
    .border(1)
    .border_color(t.border)
    .child(headerRow)
    .child(bodySection);
}

export function renderAccountUsagePopup({
  theme: t,
  activeMachine = null,
  telemetry = null,
  now = Date.now(),
  locale = DEFAULT_LOCALE,
  scrollHandle = null,
  focusHandle = null,
  onRefresh = null,
  onClose = null,
}) {
  const tr = createTranslator(locale);
  const summary = projectAccountUsageSummary({
    activeMachine,
    telemetry,
    now,
    locale: tr.locale,
  });
  const computedHeight = estimateAccountUsagePopupHeight({ cards: summary.cards });

  const refreshBtn = h_flex()
    .id("arbor-account-usage-refresh")
    .flex_none()
    .h(22)
    .px(SPACE.s3)
    .gap(SPACE.s2)
    .rounded(RADIUS.sm)
    .items_center()
    .text_size(TYPE.sm)
    .when(summary.refreshing, (el) =>
      el
        .text_color(t.dim)
        .child(
          svg("mods/workspace-chrome/spinner.svg")
            .size(10.5)
            .flex_none()
            .text_color(t.dim)
            .spin(900),
        )
        .child(div().child(tr("quota.popup.refreshing"))),
    )
    .when(!summary.refreshing, (el) =>
      el
        .cursor_pointer()
        .text_color(t.muted)
        .hover((s) => s.bg(t.hover).text_color(t.foreground))
        .on_mouse_down("left", stop)
        .on_click((_e, clickCx) => {
          clickCx.stop_propagation();
          onRefresh?.();
        })
        .child(div().child(tr("quota.popup.refresh"))),
    );

  const header = h_flex()
    .flex_none()
    .w_full()
    .h(44)
    .px(SPACE.s6)
    .items_center()
    .justify_between()
    .gap(SPACE.s4)
    .border_b(1)
    .border_color(t.border)
    .child(
      h_flex()
        .flex_1()
        .min_w(0)
        .items_center()
        .gap(SPACE.s4)
        .child(
          div()
            .min_w(0)
            .truncate()
            .text_size(TYPE.md)
            .font_semibold()
            .text_color(t.foreground)
            .child(tr("quota.popup.title")),
        )
        .child(
          div()
            .flex_none()
            .text_size(TYPE.sm)
            .text_color(t.dim)
            .child(
              tr("quota.popup.activeCount", {
                active: summary.activeCount,
                total: summary.totalCount,
              }),
            ),
        ),
    )
    .child(
      h_flex()
        .flex_none()
        .items_center()
        .gap(SPACE.s2)
        .child(refreshBtn)
        .child(
          div()
            .id("arbor-account-usage-close")
            .size(22)
            .rounded(RADIUS.sm)
            .flex()
            .items_center()
            .justify_center()
            .cursor_pointer()
            .text_color(t.dim)
            .hover((s) => s.bg(t.hover).text_color(t.foreground))
            .tooltip(tr("quota.popup.close"))
            .on_mouse_down("left", stop)
            .on_click((_e, clickCx) => {
              clickCx.stop_propagation();
              onClose?.();
            })
            .child(svg("mods/workspace-chrome/x.svg").size(12).flex_none()),
        ),
    );

  const body = v_flex()
    .id("arbor-account-usage-body")
    .flex_1()
    .min_h(0)
    .p(SPACE.s4)
    .gap(SPACE.s4)
    .overflow_y_scrollbar()
    .when(Boolean(scrollHandle), (el) => el.track_scroll(scrollHandle))
    .children(summary.cards.map((card) => renderProviderCard(t, card, tr)));

  const updatedLabel = summary.updatedAt
    ? tr("quota.popup.updatedAgo", { age: tr.relativeAge(Math.max(0, now - summary.updatedAt)) })
    : tr("quota.popup.neverUpdated");

  const footer = h_flex()
    .id("arbor-account-usage-footer")
    .flex_none()
    .w_full()
    .h(28)
    .px(SPACE.s6)
    .items_center()
    .justify_between()
    .gap(SPACE.s4)
    .border_t(1)
    .border_color(t.border)
    .text_size(TYPE.xs)
    .text_color(t.dim)
    .child(div().min_w(0).truncate().child(summary.machineLabel))
    .child(div().flex_none().child(updatedLabel));

  return v_flex()
    .id("arbor-account-usage-popup")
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
    .child(body)
    .child(footer);
}
