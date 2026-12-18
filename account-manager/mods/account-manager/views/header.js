// Single-row 40px header: Accounts / Routing tabs, <= 78px Machine Selector
// (window-layer Popup dropdown), and fixed-width Refresh / native GPUI spinner.
// Fits 320px docked width with 0px horizontal clipping and zero wrapping.

import { div } from "gpui-kit";
import { h_flex, v_flex, Popup } from "gpui-base";
import { createTranslator } from "../core/i18n.js";
import {
  POPUP_KEY_CONTEXT,
  PANEL_ACTIONS,
  formatBusyLabel,
  formatMachineOption,
} from "../core/view-helpers.js";
import { renderSpinner } from "./primitives.js";

const DEFAULT_TR = createTranslator("en");

function renderTabButton(t, { id, label, active, onClick }) {
  return div()
    .id(id)
    .h(26)
    .px(8)
    .flex()
    .flex_none()
    .items_center()
    .rounded(6)
    .text_size(12)
    .whitespace_nowrap()
    .text_color(active ? t.foreground : t.muted)
    .when(active, (el) => el.bg(t.selected).font_semibold())
    .when(!active, (el) =>
      el
        .cursor_pointer()
        .hover((s) => s.bg(t.hover).text_color(t.foreground))
        .on_click((_e, cx) => onClick(cx)),
    )
    .child(label);
}

function renderMachineMenu(t, snap, actions, tr = DEFAULT_TR, menuFocus = null) {
  const rows = (snap.machineOptions ?? []).map((raw) => {
    const opt = formatMachineOption(raw, tr);
    const selected = opt.machine === snap.selectedMachine;
    const statusTone = opt.isOffline ? t.ansi3 : t.dim;

    return h_flex()
      .id(`am-machine-opt-${opt.key}`)
      .h(26)
      .px(8)
      .gap(6)
      .items_center()
      .rounded(5)
      .cursor_pointer()
      .when(selected, (el) => el.bg(t.selected))
      .hover((s) => s.bg(t.hover))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_click((_e, cx) => {
        cx.stop_propagation();
        actions.selectMachine(opt.machine, cx);
      })
      .child(
        div()
          .w(10)
          .flex_none()
          .text_size(11)
          .text_color(selected ? t.accent : t.dim)
          .child(selected ? "✓" : ""),
      )
      .child(
        div()
          .flex_1()
          .min_w(0)
          .truncate()
          .text_size(11.5)
          .text_color(selected ? t.foreground : t.muted)
          .when(selected, (el) => el.font_medium())
          .child(opt.label),
      )
      .when(Boolean(opt.statusText), (el) =>
        el.child(div().flex_none().text_size(10.5).text_color(statusTone).child(opt.statusText)),
      );
  });

  return v_flex()
    .id("am-machine-menu")
    .mt(4)
    .w(188)
    .max_h(220)
    .overflow_y_scrollbar()
    .p(4)
    .gap(2)
    .rounded(8)
    .border_1()
    .border_color(t.border)
    .bg(t.popover)
    .shadow_md()
    .key_context(POPUP_KEY_CONTEXT)
    .when(Boolean(menuFocus), (el) => el.track_focus(menuFocus))
    .on_action(PANEL_ACTIONS.escapePopup, (_e, cx) => actions.handleEscape(cx))
    .on_key_down((e, cx) => {
      if (e.key === "escape") actions.handleEscape(cx);
    })
    .on_mouse_down_out((_e, cx) => actions.closeMachineMenu(cx, { fromCapture: true }))
    .children(rows);
}

function renderMachineSelector(t, snap, actions, tr = DEFAULT_TR, menuFocus = null) {
  const menuOpen = Boolean(snap.ui?.machineMenuOpen);
  const current = (snap.machineOptions ?? []).find((m) => m.machine === snap.selectedMachine) ?? {
    key: "local",
    machine: null,
    label: tr("machine.local"),
    layout: "ready",
  };
  const opt = formatMachineOption(current, tr);
  const hasMultiple = (snap.machineOptions ?? []).length > 1;

  const trigger = h_flex()
    .id("am-machine-trigger")
    .h(24)
    .max_w(78)
    .px(6)
    .gap(4)
    .flex_none()
    .items_center()
    .rounded(5)
    .border_1()
    .border_color(menuOpen ? t.accent : t.border)
    .bg(menuOpen ? t.selected : t.surface)
    .text_size(11)
    .text_color(opt.isOffline ? t.ansi3 : t.foreground)
    .tooltip(
      opt.statusText
        ? tr("header.machineTooltipStatus", { label: opt.label, status: opt.statusText })
        : tr("header.machineTooltip", { label: opt.label }),
    )
    .cursor_pointer()
    .hover((s) => s.bg(t.hover))
    .on_mouse_down("left", (_e, cx) => {
      cx.stop_propagation();
      actions.toggleMachineMenu(cx);
    })
    .child(div().min_w(0).truncate().child(opt.label))
    .child(div().flex_none().text_size(9).text_color(hasMultiple ? t.muted : t.dim).child("▾"));

  return Popup.new("am-machine-popup", trigger)
    .flex_none()
    .anchor("top_right")
    .when(menuOpen, (el) => el.content(renderMachineMenu(t, snap, actions, tr, menuFocus)));
}

function renderRefreshSlot(t, snap, actions, tr = DEFAULT_TR) {
  const isBusy = Boolean(snap.busy);
  const label = formatBusyLabel(snap.busy, tr);

  if (isBusy) {
    return h_flex()
      .id("am-refresh-busy")
      .min_w(54)
      .max_w(92)
      .px(6)
      .h(24)
      .gap(4)
      .flex_none()
      .items_center()
      .justify_center()
      .rounded(5)
      .text_size(11)
      .text_color(t.muted)
      .tooltip(label)
      .child(renderSpinner(t.muted))
      .child(div().min_w(0).truncate().child(tr("header.sync")));
  }

  return div()
    .id("am-refresh")
    .min_w(54)
    .max_w(92)
    .px(6)
    .h(24)
    .flex()
    .flex_none()
    .items_center()
    .justify_center()
    .rounded(5)
    .text_size(11)
    .whitespace_nowrap()
    .text_color(t.muted)
    .cursor_pointer()
    .hover((s) => s.bg(t.hover).text_color(t.foreground))
    .on_click((_e, cx) => actions.refreshAll(cx))
    .child(div().min_w(0).truncate().child(tr("header.refresh")));
}

export function renderHeader(t, snap, actions, tr = DEFAULT_TR, menuFocus = null) {
  return h_flex()
    .id("am-header")
    .h(40)
    .flex_none()
    .px(10)
    .gap(4)
    .items_center()
    .border_b(1)
    .border_color(t.border)
    .child(
      renderTabButton(t, {
        id: "am-tab-accounts",
        label: tr("header.tab.accounts"),
        active: snap.tab === "accounts",
        onClick: (cx) => actions.selectTab("accounts", cx),
      }),
    )
    .child(
      renderTabButton(t, {
        id: "am-tab-routing",
        label: tr("header.tab.routing"),
        active: snap.tab === "routing",
        onClick: (cx) => actions.selectTab("routing", cx),
      }),
    )
    .child(div().flex_1().min_w(0))
    .child(renderMachineSelector(t, snap, actions, tr, menuFocus))
    .child(renderRefreshSlot(t, snap, actions, tr));
}
