// Native GPUI companion view for Arbor Settings' 580x547 embedded Status Bar tab (<= 320 lines).
// Renders Quick Launch, live Target adoption summary (with host switcher), and Quick Actions.

import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";

import { sanitizeHostSlug } from "./core/machines.js";
import { launchFullEditor, projectSettingsEntryState } from "./core/settings-entry.js";
import {
  adoptionStateColor,
  hexAlpha,
  machineStateColor,
  scrollPaneWithBar,
  secondaryLabelColor,
  stopProp,
} from "./ui-helpers.js";

function renderHostPillRow({ hosts, t, onSelectMachine }) {
  return h_flex()
    .w_full().flex_wrap().gap_x(6).gap_y(6)
    .children(
      hosts.map((hostItem) => {
        const slug = hostItem.isLocal ? "local" : (sanitizeHostSlug(hostItem.id) || "remote");
        const dotColor = machineStateColor(hostItem.state, t, hostItem.isLocal);
        return h_flex()
          .id(`sbe-entry-host-${slug}`)
          .items_center().gap(5).px(8).py(3).rounded(6).border_1()
          .bg(hostItem.selected ? t.selected : t.chrome)
          .border_color(hostItem.selected ? t.accent : t.border)
          .cursor_pointer()
          .hover((s) => (hostItem.selected ? s : s.bg(t.hover)))
          .on_mouse_down("left", stopProp)
          .on_click((_e, cx) => onSelectMachine?.(hostItem.id, cx))
          .child(div().size(6).rounded_full().flex_none().bg(dotColor))
          .child(
            div().text_size(11).font_medium()
              .text_color(hostItem.selected ? t.foreground : t.muted)
              .child(hostItem.label)
          );
      })
    );
}

function renderTargetRow({ target, index, t, tr, monoFont, onOpenTarget }) {
  const badgeColor =
    target.state === "checking" ? t.muted : adoptionStateColor(target.state, t, "muted");
  const secondary = secondaryLabelColor(t);

  return h_flex()
    .id(`sbe-entry-target-${target.id}`)
    .w_full().px(14).py(9).gap(10).items_center().justify_between()
    .when(index > 0, (el) => el.border_t(1).border_color(t.border))
    .cursor_pointer().hover((s) => s.bg(t.hover))
    .on_mouse_down("left", stopProp)
    .on_click((_e, cx) => onOpenTarget?.(target.id, cx))
    .child(
      v_flex().flex_1().min_w(0).gap(2)
        .child(
          h_flex().min_w(0).items_center().gap(6)
            .child(
              div().min_w(0).truncate().text_size(12.5).font_medium()
                .text_color(t.foreground).child(target.label)
            )
            .child(
              div().flex_none().px(6).py(1).rounded(4).border_1()
                .bg(hexAlpha(badgeColor, "1F")).border_color(hexAlpha(badgeColor, "4D"))
                .text_size(10).font_medium().text_color(badgeColor)
                .child(target.badgeLabel)
            )
        )
        .child(
          div().min_w(0).truncate().font_family(monoFont).text_size(11)
            .text_color(secondary).child(target.detail)
        )
    )
    .child(div().flex_none().text_size(11.5).text_color(t.dim).child(tr("settingsEntry.edit")));
}

function renderQuickActionRow({
  id, title, subtitle, t, tr, disabled = false, topBorder = false, pillLabel = null, onClick,
}) {
  const secondary = secondaryLabelColor(t);
  return h_flex()
    .id(id).w_full().px(14).py(10).gap(10).items_center().justify_between()
    .when(topBorder, (el) => el.border_t(1).border_color(t.border))
    .when(disabled, (el) => el.opacity(0.5))
    .when(!disabled, (el) =>
      el.cursor_pointer().hover((s) => s.bg(t.hover))
        .on_mouse_down("left", stopProp)
        .on_click((_e, cx) => onClick?.(cx))
    )
    .child(
      v_flex().flex_1().min_w(0).gap(2)
        .child(div().text_size(12.5).font_medium().text_color(t.foreground).child(title))
        .child(div().min_w(0).truncate().text_size(11).text_color(secondary).child(subtitle))
    )
    .child(
      h_flex().flex_none().items_center().gap(8)
        .when(Boolean(pillLabel), (el) =>
          el.child(
            div().px(6).py(1).rounded(4).bg(t.raised).border_1().border_color(t.border)
              .text_size(10.5).text_color(t.muted).child(pillLabel)
          )
        )
        .child(div().text_size(11.5).text_color(t.dim).child(tr("settingsEntry.open")))
    );
}

function renderOfflineRow({ projection, t, tr, secondary, onOpenDialog }) {
  const hostDotColor = machineStateColor(projection.host.status, t, projection.host.isLocal);
  return h_flex()
    .w_full().px(14).py(11).gap(10).items_center().justify_between()
    .child(
      v_flex().flex_1().min_w(0).gap(3)
        .child(
          h_flex().min_w(0).items_center().gap(6)
            .child(div().size(6).rounded_full().flex_none().bg(hostDotColor))
            .child(
              div().min_w(0).truncate().text_size(12.5).font_medium().text_color(t.foreground)
                .child(tr("settingsEntry.offline.title", { host: projection.host.label, summary: projection.summary }))
            )
        )
        .child(
          div().text_size(11).line_height("16px").text_color(secondary).whitespace_normal()
            .child(
              projection.host.error || tr("settingsEntry.offline.body")
            )
        )
    )
    .child(
      div().id("sbe-entry-offline-open").flex_none().px(8).py(4).rounded(5)
        .text_size(11.5).font_medium().text_color(t.accent)
        .cursor_pointer().hover((s) => s.bg(t.hover))
        .on_mouse_down("left", stopProp)
        .on_click((_e, cx) => onOpenDialog?.(cx))
        .child(tr("settingsEntry.openEditorArrow"))
    );
}

function renderSettingsEntryView({
  projection, hydrated, hydrating, t, tr, monoFont, scrollHandle,
  onOpenDialog, onOpenTab, onOpenTarget, onOpenApply, onOpenSnapshots, onSelectMachine, onRefresh,
}) {
  const secondary = secondaryLabelColor(t);

  const quickLaunchCard = v_flex()
    .w_full().bg(t.chrome).rounded(8).border_1().border_color(t.border).px(14).py(12).gap(10)
    .child(
      v_flex().w_full().gap(4)
        .child(div().text_size(13).font_semibold().text_color(t.foreground).child(tr("app.title")))
        .child(
          div().text_size(11.5).line_height("16px").text_color(secondary).whitespace_normal()
            .child(
              tr("settingsEntry.blurb")
            )
        )
    )
    .child(
      h_flex().gap(8).items_center()
        .child(
          h_flex().id("sbe-entry-open-dialog").h(28).px(12).rounded(6).items_center().bg(t.solid)
            .text_size(12).font_medium().text_color(t.solid_foreground ?? t.foreground)
            .cursor_pointer().hover((s) => s.opacity(0.9))
            .on_mouse_down("left", stopProp).on_click((_e, cx) => onOpenDialog?.(cx))
            .child(tr("settingsEntry.openEditor"))
        )
        .child(
          h_flex().id("sbe-entry-open-tab").h(28).px(12).rounded(6).items_center()
            .bg(t.raised).border_1().border_color(t.border)
            .text_size(12).font_medium().text_color(t.foreground)
            .cursor_pointer().hover((s) => s.bg(t.hover))
            .on_mouse_down("left", stopProp).on_click((_e, cx) => onOpenTab?.(cx))
            .child(tr("settingsEntry.openTab"))
        )
    );

  const targetsCard = v_flex()
    .w_full().bg(t.chrome).rounded(8).border_1().border_color(t.border).overflow_hidden()
    .children(
      hydrated && !projection.host.ready
        ? [renderOfflineRow({ projection, t, tr, secondary, onOpenDialog })]
        : projection.targets.map((target, index) =>
            renderTargetRow({ target, index, t, tr, monoFont, onOpenTarget })
          )
    );

  const targetsSection = v_flex()
    .w_full().gap(6)
    .child(
      h_flex().w_full().items_center().justify_between().gap(8)
        .child(
          h_flex().flex_1().min_w(0).items_center().gap(6)
            .child(div().flex_none().text_size(11.5).font_semibold().text_color(t.dim).child(tr("settingsEntry.targets")))
            .child(div().flex_none().text_size(11.5).text_color(t.dim).child("·"))
            .child(div().min_w(0).truncate().text_size(11.5).text_color(t.muted).child(projection.summary))
        )
        .child(
          div().id("sbe-entry-refresh").flex_none().px(6).py(2).rounded(4).text_size(11).text_color(t.dim)
            .when(Boolean(hydrating), (el) => el.opacity(0.55))
            .when(!hydrating, (el) =>
              el.cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground))
                .on_mouse_down("left", stopProp).on_click((_e, cx) => onRefresh?.(cx))
            )
            .child(hydrating ? tr("settingsEntry.checking") : tr("settingsEntry.refresh"))
        )
    )
    .when(projection.hosts.length > 1, (el) =>
      el.child(renderHostPillRow({ hosts: projection.hosts, t, onSelectMachine }))
    )
    .child(targetsCard);

  const quickActionsSection = v_flex()
    .w_full().gap(6)
    .child(div().text_size(11.5).font_semibold().text_color(t.dim).child(tr("settingsEntry.quickActions")))
    .child(
      v_flex().w_full().bg(t.chrome).rounded(8).border_1().border_color(t.border).overflow_hidden()
        .child(
          renderQuickActionRow({
            id: "sbe-entry-apply",
            title: tr("settingsEntry.apply.title"),
            subtitle: tr("settingsEntry.apply.subtitle", { host: projection.host.label }),
            t,
            tr,
            disabled: !projection.canApply,
            onClick: onOpenApply,
          })
        )
        .child(
          renderQuickActionRow({
            id: "sbe-entry-snapshots",
            title: tr("snapshots.title"),
            subtitle: tr("settingsEntry.snapshots.subtitle"),
            t,
            tr,
            topBorder: true,
            pillLabel: projection.snapshots.label,
            onClick: onOpenSnapshots,
          })
        )
    );

  const body = v_flex()
    .w_full().px(16).py(12).gap(12)
    .child(quickLaunchCard).child(targetsSection).child(quickActionsSection);

  return v_flex()
    .id("sbe-arbor-settings-root")
    .size_full().min_h(0).bg(t.popover).text_color(t.foreground)
    .child(scrollPaneWithBar({ id: "sbe-arbor-settings-body", scrollHandle, content: body }));
}

export function renderEmbeddedSettings({
  controller, t, tr, monoFont, homeDir, overlayId, scrollHandle, actions, host,
}) {
  const projection = projectSettingsEntryState({
    hydrated: controller.hydrated,
    hydrating: controller.hydrating,
    machines: controller.machines,
    activeMachine: controller.activeMachine,
    machineStatus: controller.machineStatus,
    machineError: controller.machineError,
    descriptors: controller.getTargetDescriptors(),
    inspections: controller.inspections,
    snapshots: controller.snapshots,
    dirty: controller.isDirty(),
    homeDir,
    tr,
  });

  const openFull = (opts) =>
    launchFullEditor(host, {
      machine: controller.activeMachine,
      replaceOverlayId: overlayId,
      ...opts,
    });

  return renderSettingsEntryView({
    projection,
    hydrated: controller.hydrated,
    hydrating: controller.hydrating,
    t,
    tr,
    monoFont,
    scrollHandle,
    onOpenDialog: () => openFull({ mode: "dialog" }),
    onOpenTab: () => openFull({ mode: "tab" }),
    onOpenTarget: (targetId) => openFull({ mode: "dialog", tab: targetId }),
    onOpenApply: () => openFull({ mode: "dialog", action: "apply" }),
    onOpenSnapshots: () => openFull({ mode: "dialog", action: "snapshots" }),
    onSelectMachine: (machineId, cx) => actions.selectMachine(machineId, cx),
    onRefresh: (cx) =>
      controller.isTargetMachineReady()
        ? actions.refreshAll(cx)
        : actions.refreshMachines(cx),
  });
}
