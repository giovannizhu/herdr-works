// Unified 44px Top Header sub-view (<= 800 lines).
// Single disciplined row: title, Remote Machine Selector Popover, recessed Segmented Target Control,
// fixed-slot Unsaved indicator, Presets Popover, Snapshots trigger, Refresh icon, Apply… CTA, and overlay ×.

import { div } from "gpui-kit";
import { Popover, h_flex, v_flex } from "gpui-base";
import { PRESETS } from "./core/schema.js";
import { normalizeMachineId } from "./core/machines.js";
import {
  adoptionStateDescription,
  machineStateLabel,
  presetDescription,
  presetLabel,
  targetTabLabel,
} from "./core/ui-text.js";
import {
  adoptionStateColor,
  machineStateColor,
  scrollPaneWithBar,
  secondaryLabelColor,
  stopProp,
} from "./ui-helpers.js";

const MACHINE_ROW_H = 38;
const MACHINE_ROW_GAP = 2;
const MACHINE_FOOTER_H = 36;
const MACHINE_MENU_MAX_H = 276;

const PRESET_ROW_H = 44;
const PRESET_ROW_GAP = 2;
const PRESET_MENU_MAX_H = 240;

function renderMachineSelector({ controller, t, tr, monoFont, machineMenuOpen, machineScroll, actions }) {
  const machines = Array.isArray(controller.machines) ? controller.machines : [];
  const activeDesc = controller.getActiveMachineDescriptor();
  const isLocal = !activeDesc || activeDesc.isLocal;
  const activeLabel = isLocal ? tr("machine.local") : activeDesc.label;
  const effectiveState = isLocal
    ? "connected"
    : controller.machineStatus === "ready"
      ? "connected"
      : controller.machineStatus;
  const dotColor = machineStateColor(effectiveState, t, isLocal);

  const listH =
    machines.length * MACHINE_ROW_H + Math.max(0, machines.length - 1) * MACHINE_ROW_GAP + 10;
  const menuH = Math.min(MACHINE_MENU_MAX_H, Math.max(82, listH + MACHINE_FOOTER_H));

  const triggerEl = h_flex()
    .id("btn-machine-selector")
    .h(28)
    .max_w(164)
    .px(8)
    .gap(6)
    .flex_none()
    .items_center()
    .rounded(5)
    .bg(machineMenuOpen ? t.selected : t.raised)
    .border_1()
    .border_color(machineMenuOpen ? t.accent : t.border)
    .cursor_pointer()
    .hover((s) => s.bg(machineMenuOpen ? t.selected : t.hover))
    .tooltip(
      isLocal
        ? tr("header.machine.tooltipLocal")
        : tr("header.machine.tooltipRemote", {
            host: activeDesc.target ? `${activeDesc.label} (${activeDesc.target})` : activeDesc.label,
            state: machineStateLabel(tr, effectiveState, false),
          })
    )
    .child(div().size(6).rounded_full().flex_none().bg(dotColor))
    .child(
      div()
        .min_w(0)
        .truncate()
        .text_size(12)
        .font_medium()
        .text_color(t.foreground)
        .child(activeLabel)
    )
    .child(div().flex_none().text_size(10).text_color(secondaryLabelColor(t)).child("▾"));

  const listContent = v_flex()
    .w_full()
    .pl(6)
    .pr(12)
    .py(5)
    .gap(MACHINE_ROW_GAP)
    .children(
      machines.map((m) => {
        const isCurrent = normalizeMachineId(m.id) === controller.activeMachine;
        const mDot = machineStateColor(m.state, t, m.isLocal);
        const mStateText = machineStateLabel(tr, m.state, m.isLocal);
        const subtitle = m.isLocal
          ? tr("header.machine.localSubtitle")
          : m.target || (m.via ? tr("header.machine.via", { via: m.via }) : tr("header.machine.remoteSubtitle"));
        return h_flex()
          .id(`machine-opt-${m.key}`)
          .w_full()
          .h(MACHINE_ROW_H)
          .px(8)
          .gap(8)
          .flex_none()
          .items_center()
          .rounded(5)
          .cursor_pointer()
          .bg(isCurrent ? t.selected : t.popover)
          .hover((s) => s.bg(isCurrent ? t.selected : t.hover))
          .on_mouse_down("left", stopProp)
          .on_click((_e, cx) => {
            cx.stop_propagation();
            actions.selectMachine(m.id, cx);
          })
          .child(div().size(7).rounded_full().flex_none().bg(mDot))
          .child(
            v_flex()
              .flex_1()
              .min_w(0)
              .gap(1)
              .child(
                h_flex()
                  .w_full()
                  .items_center()
                  .gap(6)
                  .min_w(0)
                  .child(
                    div()
                      .flex_1()
                      .min_w(0)
                      .truncate()
                      .text_size(12)
                      .font_medium()
                      .text_color(t.foreground)
                      .child(m.isLocal ? tr("machine.local") : m.label)
                  )
                  .child(
                    div()
                      .flex_none()
                      .text_size(10)
                      .text_color(m.isLocal ? t.dim : mDot)
                      .child(mStateText)
                  )
              )
              .child(
                div()
                  .w_full()
                  .min_w(0)
                  .truncate()
                  .when(!m.isLocal, (el) => el.font_family(monoFont))
                  .text_size(10)
                  .text_color(t.dim)
                  .child(subtitle)
              )
          )
          .child(
            div()
              .w(14)
              .flex_none()
              .flex()
              .items_center()
              .justify_center()
              .text_size(11)
              .font_semibold()
              .text_color(t.accent)
              .child(isCurrent ? "✓" : "")
          );
      })
    );

  const menuEl = v_flex()
    .id("sbe-machine-menu")
    .w(276)
    .h(menuH)
    .mt(4)
    .rounded(7)
    .bg(t.popover)
    .border_1()
    .border_color(t.border)
    .shadow_lg()
    .overflow_hidden()
    .on_mouse_down("left", stopProp)
    .child(
      scrollPaneWithBar({
        id: "sbe-machine-list",
        scrollHandle: machineScroll,
        content: listContent,
      })
    )
    .child(
      h_flex()
        .w_full()
        .h(MACHINE_FOOTER_H)
        .flex_none()
        .px(8)
        .items_center()
        .justify_between()
        .bg(t.surface)
        .border_t(1)
        .border_color(t.border)
        .child(
          div()
            .text_size(10)
            .text_color(t.dim)
            .child(tr.count("header.machine.hostCount", machines.length))
        )
        .child(
          div()
            .id("btn-refresh-hosts")
            .px(8)
            .py(3)
            .rounded(4)
            .bg(t.raised)
            .border_1()
            .border_color(t.border)
            .text_size(11)
            .font_medium()
            .text_color(t.foreground)
            .cursor_pointer()
            .hover((s) => s.bg(t.hover))
            .on_mouse_down("left", stopProp)
            .on_click((_e, cx) => {
              cx.stop_propagation();
              actions.refreshMachines(cx);
            })
            .child(tr("header.machine.refresh"))
        )
    );

  return Popover.new("sbe-machine-popover")
    .anchor("top_left")
    .open(Boolean(machineMenuOpen))
    .overlay_closable(true)
    .on_open_change((nextOpen, cx) => actions.setMachineMenuOpen(Boolean(nextOpen), cx))
    .trigger(triggerEl)
    .content(menuEl);
}

function renderPresetsPopover({ t, tr, presetsMenuOpen, presetsScroll, actions }) {
  const menuH = Math.min(
    PRESET_MENU_MAX_H,
    PRESETS.length * PRESET_ROW_H + Math.max(0, PRESETS.length - 1) * PRESET_ROW_GAP + 14
  );

  const triggerEl = h_flex()
    .id("btn-presets-trigger")
    .h(26)
    .px(8)
    .gap(5)
    .flex_none()
    .items_center()
    .rounded(5)
    .bg(presetsMenuOpen ? t.selected : t.raised)
    .border_1()
    .border_color(presetsMenuOpen ? t.accent : t.border)
    .text_size(11)
    .font_medium()
    .text_color(presetsMenuOpen ? t.foreground : t.muted)
    .cursor_pointer()
    .hover((s) => s.bg(presetsMenuOpen ? t.selected : t.hover).text_color(t.foreground))
    .tooltip(tr("header.presets.tooltip"))
    .child(tr("header.presets.label"))
    .child(div().text_size(10).text_color(secondaryLabelColor(t)).child("▾"));

  const listContent = v_flex()
    .w_full()
    .pl(6)
    .pr(12)
    .py(6)
    .gap(PRESET_ROW_GAP)
    .children(
      PRESETS.map((preset) =>
        v_flex()
          .id(`preset-${preset.id}`)
          .w_full()
          .h(PRESET_ROW_H)
          .px(8)
          .justify_center()
          .gap(1)
          .flex_none()
          .rounded(5)
          .cursor_pointer()
          .hover((s) => s.bg(t.hover))
          .on_mouse_down("left", stopProp)
          .on_click((_e, cx) => {
            cx.stop_propagation();
            actions.loadPreset(preset.id, cx);
          })
          .child(div().text_size(12).font_medium().text_color(t.foreground).child(presetLabel(tr, preset.id)))
          .child(div().w_full().min_w(0).truncate().text_size(10).text_color(t.dim).child(presetDescription(tr, preset.id)))
      )
    );

  const menuEl = v_flex()
    .id("sbe-presets-menu")
    .w(260)
    .h(menuH)
    .mt(4)
    .rounded(7)
    .bg(t.popover)
    .border_1()
    .border_color(t.border)
    .shadow_lg()
    .overflow_hidden()
    .on_mouse_down("left", stopProp)
    .child(
      scrollPaneWithBar({
        id: "sbe-presets-list",
        scrollHandle: presetsScroll,
        content: listContent,
      })
    );

  return Popover.new("sbe-presets-popover")
    .anchor("top_right")
    .open(Boolean(presetsMenuOpen))
    .overlay_closable(true)
    .on_open_change((nextOpen, cx) => actions.setPresetsMenuOpen(Boolean(nextOpen), cx))
    .trigger(triggerEl)
    .content(menuEl);
}

export function renderHeader({
  controller,
  t,
  tr,
  monoFont,
  machineMenuOpen,
  presetsMenuOpen,
  machineScroll,
  presetsScroll,
  overlayId,
  actions,
}) {
  const descriptors = controller.getTargetDescriptors();
  const dirty = controller.isDirty();
  const isCodex = controller.activeTab === "codex";
  const machineReady = controller.isTargetMachineReady();

  const tabs = [
    { id: "shared", label: targetTabLabel(tr, "shared"), implemented: true },
    ...descriptors.map((d) => ({
      id: d.id,
      label: d.label,
      implemented: d.implemented,
    })),
  ];

  return h_flex()
    .w_full()
    .h(44)
    .flex_none()
    .px(12)
    .items_center()
    .justify_between()
    .gap(8)
    .bg(t.chrome)
    .border_b(1)
    .border_color(t.border)
    .child(
      h_flex()
        .items_center()
        .gap(8)
        .min_w(0)
        .child(
          div()
            .text_size(13)
            .font_semibold()
            .text_color(t.foreground)
            .flex_none()
            .child(tr("app.title"))
        )
        .child(div().w(1).h(16).bg(t.border).flex_none())
        .child(
          renderMachineSelector({
            controller,
            t,
            tr,
            monoFont,
            machineMenuOpen,
            machineScroll,
            actions,
          })
        )
        .child(
          h_flex()
            .items_center()
            .p(2)
            .gap(2)
            .rounded(6)
            .bg(t.surface)
            .border_1()
            .border_color(t.border)
            .flex_none()
            .children(
              tabs.map((tab) => {
                const active = controller.activeTab === tab.id;
                const tabState = tab.id !== "shared" ? controller.inspections[tab.id]?.adoptionState : null;
                const dotColor = tabState && tabState !== "default" ? adoptionStateColor(tabState, t) : null;
                const tabTooltip =
                  tab.id === "shared"
                    ? tr("header.tab.sharedTooltip")
                    : adoptionStateDescription(tr, tabState, tab.label);
                return h_flex()
                  .id(`tab-${tab.id}`)
                  .h(24)
                  .px(8)
                  .gap(5)
                  .items_center()
                  .rounded(4)
                  .border_1()
                  .border_color(active ? t.border : t.surface)
                  .bg(active ? t.selected : t.surface)
                  .text_size(12)
                  .when(active, (el) => el.font_medium().text_color(t.foreground))
                  .when(!active, (el) =>
                    el.text_color(tab.implemented ? t.muted : secondaryLabelColor(t)).hover((s) => s.bg(t.hover).text_color(t.foreground))
                  )
                  .tooltip(tabTooltip)
                  .cursor_pointer()
                  .on_click((_e, cx) => actions.setActiveTab(tab.id, cx))
                  .child(tab.label)
                  .when(Boolean(dotColor), (el) => el.child(div().size(5).rounded_full().flex_none().bg(dotColor)));
              })
            )
        )
    )
    .child(
      h_flex()
        .items_center()
        .gap(6)
        .flex_none()
        // Fixed-width Unsaved slot (0px horizontal shift when dirty toggles)
        .child(
          h_flex()
            .w(66)
            .flex_none()
            .items_center()
            .justify_end()
            .when(dirty, (el) =>
              el.child(
                h_flex()
                  .items_center()
                  .gap(5)
                  .child(div().size(6).rounded_full().flex_none().bg(t.ansi3))
                  .child(div().text_size(11).font_medium().text_color(t.ansi3).child(tr("header.unsaved")))
              )
            )
        )
        .when(!isCodex, (el) =>
          el.child(
            renderPresetsPopover({
              t,
              tr,
              presetsMenuOpen,
              presetsScroll,
              actions,
            })
          )
        )
        .child(
          h_flex()
            .id("btn-snapshots")
            .h(26)
            .px(8)
            .gap(5)
            .items_center()
            .rounded(5)
            .border_1()
            .border_color(controller.snapshotsDrawerOpen ? t.accent : t.border)
            .bg(controller.snapshotsDrawerOpen ? t.selected : t.raised)
            .text_size(11)
            .font_medium()
            .text_color(controller.snapshotsDrawerOpen ? t.foreground : t.muted)
            .cursor_pointer()
            .hover((s) => s.bg(controller.snapshotsDrawerOpen ? t.selected : t.hover).text_color(t.foreground))
            .tooltip(tr("header.snapshots.tooltip"))
            .on_click((_e, cx) => actions.toggleSnapshotsDrawer(cx))
            .child(tr("header.snapshots.label"))
            .when(controller.snapshots.length > 0, (el) =>
              el.child(
                div()
                  .px(4)
                  .py(1)
                  .rounded(3)
                  .bg(t.surface)
                  .text_size(10)
                  .text_color(t.muted)
                  .child(String(controller.snapshots.length))
              )
            )
        )
        .child(
          div()
            .id("btn-refresh")
            .w(26)
            .h(26)
            .flex()
            .items_center()
            .justify_center()
            .rounded(5)
            .text_size(13)
            .text_color(machineReady ? t.muted : t.dim)
            .tooltip(machineReady ? tr("header.refresh.tooltip") : tr("header.hostUnavailable"))
            .when(machineReady, (el) =>
              el
                .cursor_pointer()
                .hover((s) => s.bg(t.hover).text_color(t.foreground))
                .on_click((_e, cx) => actions.refreshAll(cx))
            )
            .child("↻")
        )
        .child(
          div()
            .id("btn-apply")
            .h(26)
            .px(12)
            .flex()
            .items_center()
            .justify_center()
            .rounded(5)
            .border_1()
            .border_color(machineReady ? t.solid : t.border)
            .bg(machineReady ? t.solid : t.surface)
            .text_size(12)
            .font_semibold()
            .text_color(machineReady ? t.solid_foreground : t.dim)
            .when(!machineReady, (el) => el.tooltip(tr("header.apply.disabledTooltip")))
            .when(machineReady, (el) =>
              el
                .cursor_pointer()
                .hover((s) => s.opacity(0.88))
                .on_click((_e, cx) => actions.openApplyModal(cx))
            )
            .child(tr("header.apply.label"))
        )
        .when(Boolean(overlayId), (el) =>
          el
            .child(div().w(1).h(16).mx(1).bg(t.border).flex_none())
            .child(
              div()
                .id("btn-close-overlay")
                .w(24)
                .h(24)
                .flex()
                .items_center()
                .justify_center()
                .rounded(5)
                .text_size(15)
                .text_color(t.muted)
                .cursor_pointer()
                .hover((s) => s.bg(t.hover).text_color(t.foreground))
                .tooltip(tr("header.close.tooltip"))
                .on_click((_e, cx) => actions.closeMainOverlay(cx))
                .child("×")
            )
        )
    );
}
