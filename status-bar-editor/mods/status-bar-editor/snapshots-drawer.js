// In-view Snapshots & Restore Drawer sub-view (<= 800 lines).
// Displays Original Backup + Pre-Apply Backup recovery per Target, global Restore All Originals,
// and Named Snapshots (Save, Load Draft, Restore & Apply…, Delete) with visible scrollbar & Esc isolation.

import { div } from "gpui-kit";
import { h_flex, v_flex, Input } from "gpui-base";
import { MAX_PRE_APPLY_BACKUPS } from "./core/backups.js";
import {
  SBE_OVERLAY_ACTIONS,
  SBE_OVERLAY_KEY_CONTEXT,
  adoptionStateColor,
  renderHostPill,
  scrollPaneWithBar,
} from "./ui-helpers.js";

function formatShortTimestamp(iso) {
  if (!iso || typeof iso !== "string") return "";
  const match = iso.match(/^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/);
  if (!match) return iso.slice(0, 16);
  return `${match[1]} ${match[2]}`;
}

function renderActionButton({ id, label, enabled, tone = "default", tooltip = null, t, onClick }) {
  const textColor =
    !enabled ? t.dim
    : tone === "danger" ? t.ansi1
    : tone === "primary" ? t.solid_foreground
    : t.foreground;
  const bgColor =
    !enabled ? t.surface
    : tone === "primary" ? t.solid
    : t.raised;
  const borderColor =
    !enabled ? t.border
    : tone === "primary" ? t.solid
    : t.input;

  let el = div()
    .id(id)
    .px(8)
    .py(3)
    .rounded(4)
    .border_1()
    .border_color(borderColor)
    .bg(bgColor)
    .text_size(11)
    .font_medium()
    .text_color(textColor);

  if (tooltip) {
    el = el.tooltip(tooltip);
  }
  if (enabled) {
    el = el
      .cursor_pointer()
      .hover((s) => (tone === "primary" ? s.opacity(0.88) : s.bg(t.hover)))
      .on_click((_e, cx) => onClick(cx));
  }
  return el.child(label);
}

function renderTargetBackupRow({ descriptor, inspection, summary, canReset, machineReady, t, tr, actions }) {
  const targetId = descriptor.id;
  const adoptionState = inspection?.adoptionState || "default";
  const hasOriginal = Boolean(summary?.hasOriginal);
  const original = summary?.original || null;
  const preApplyCount = Number(summary?.preApplyCount || 0);
  const resetEnabled = machineReady && Boolean(canReset);

  const originalLabel = !hasOriginal
    ? tr("snapshots.original.none")
    : original.existed
      ? tr("snapshots.original.saved", { time: formatShortTimestamp(original.capturedAt) })
      : tr("snapshots.original.absent", { time: formatShortTimestamp(original.capturedAt) });

  const historyLabel =
    preApplyCount === 0
      ? tr("snapshots.history.none", { max: MAX_PRE_APPLY_BACKUPS })
      : tr("snapshots.history.some", {
          count: preApplyCount,
          max: MAX_PRE_APPLY_BACKUPS,
          time: formatShortTimestamp(summary?.latestPreApply?.capturedAt),
        });

  return v_flex()
    .id(`backup-row-${targetId}`)
    .w_full()
    .pl(16)
    .pr(18)
    .py(10)
    .gap(6)
    .border_b(1)
    .border_color(t.border)
    .child(
      h_flex()
        .w_full()
        .items_center()
        .justify_between()
        .gap(8)
        .child(
          div()
            .text_size(12)
            .font_semibold()
            .text_color(t.foreground)
            .child(descriptor.fullName || descriptor.label)
        )
        .child(
          div()
            .px(6)
            .py(1)
            .rounded(4)
            .bg(t.surface)
            .text_size(10)
            .font_medium()
            .text_color(adoptionStateColor(adoptionState, t, "dim"))
            .child(tr(`adoption.state.${adoptionState}`))
        )
    )
    .child(
      v_flex()
        .w_full()
        .gap(2)
        .child(
          div()
            .text_size(11)
            .text_color(hasOriginal ? t.muted : t.dim)
            .truncate()
            .child(originalLabel)
        )
        .child(
          div()
            .text_size(10)
            .text_color(t.dim)
            .truncate()
            .child(historyLabel)
        )
    )
    .child(
      h_flex()
        .w_full()
        .items_center()
        .gap(6)
        .pt(2)
        .child(
          renderActionButton({
            id: `btn-undo-${targetId}`,
            label: tr("snapshots.undo.label"),
            enabled: machineReady && preApplyCount > 0,
            tooltip: machineReady
              ? tr("snapshots.undo.tooltip", { target: descriptor.fullName })
              : tr("snapshots.connectHost"),
            t,
            onClick: (cx) => actions.openUndoLastApply(targetId, cx),
          })
        )
        .child(
          renderActionButton({
            id: `btn-restore-orig-${targetId}`,
            label: tr("snapshots.restoreOriginal.label"),
            enabled: machineReady && hasOriginal,
            tooltip: machineReady
              ? tr("snapshots.restoreOriginal.tooltip", { target: descriptor.fullName })
              : tr("snapshots.connectHost"),
            t,
            onClick: (cx) => actions.openRestoreOriginal(targetId, cx),
          })
        )
        .child(
          renderActionButton({
            id: `btn-reset-target-${targetId}`,
            label: tr("snapshots.reset.label"),
            enabled: resetEnabled,
            tone: "danger",
            tooltip: resetEnabled
              ? tr("snapshots.reset.tooltip", { target: descriptor.fullName })
              : tr("snapshots.reset.disabledTooltip"),
            t,
            onClick: (cx) => actions.openResetTargetModal(targetId, cx),
          })
        )
    );
}

function renderSnapshotRow({ snap, machineReady, t, tr, actions }) {
  return v_flex()
    .id(`snapshot-row-${snap.id}`)
    .w_full()
    .pl(16)
    .pr(18)
    .py(10)
    .gap(5)
    .border_b(1)
    .border_color(t.border)
    .child(
      h_flex()
        .w_full()
        .items_center()
        .justify_between()
        .gap(8)
        .child(
          div()
            .flex_1()
            .min_w(0)
            .truncate()
            .text_size(12)
            .font_semibold()
            .text_color(t.foreground)
            .child(snap.name)
        )
        .child(
          div()
            .flex_none()
            .text_size(10)
            .text_color(t.dim)
            .child(formatShortTimestamp(snap.createdAt))
        )
    )
    .when(Boolean(snap.summary || snap.stats), (el) =>
      el.child(
        div()
          .text_size(11)
          .text_color(t.muted)
          .truncate()
          .child(
            snap.stats
              ? tr("snapshots.summary", {
                  rows: tr.count("snapshots.summary.rows", snap.stats.rows),
                  segments: tr.count("snapshots.summary.segments", snap.stats.segments),
                  codex: tr.count("snapshots.summary.codex", snap.stats.codexItems),
                })
              : snap.summary
          )
      )
    )
    .when(Boolean(snap.note), (el) =>
      el.child(
        div()
          .text_size(11)
          .text_color(t.dim)
          .whitespace_normal()
          .child(snap.note)
      )
    )
    .child(
      h_flex()
        .w_full()
        .items_center()
        .gap(6)
        .pt(2)
        .child(
          renderActionButton({
            id: `btn-snap-load-${snap.id}`,
            label: tr("snapshots.load.label"),
            enabled: true,
            tooltip: tr("snapshots.load.tooltip"),
            t,
            onClick: (cx) => actions.loadSnapshotDraft(snap.id, cx),
          })
        )
        .child(
          renderActionButton({
            id: `btn-snap-apply-${snap.id}`,
            label: tr("snapshots.apply.label"),
            enabled: machineReady,
            tone: "primary",
            tooltip: machineReady
              ? tr("snapshots.apply.tooltip")
              : tr("snapshots.apply.disabledTooltip"),
            t,
            onClick: (cx) => actions.openRestoreAndApplySnapshot(snap.id, cx),
          })
        )
        .child(
          renderActionButton({
            id: `btn-snap-delete-${snap.id}`,
            label: tr("snapshots.delete.label"),
            enabled: true,
            tone: "danger",
            tooltip: tr("snapshots.delete.tooltip"),
            t,
            onClick: (cx) => actions.deleteSnapshot(snap.id, cx),
          })
        )
    );
}

export function renderSnapshotsDrawer({
  controller,
  t,
  tr,
  drawerScroll,
  overlayFocusHandle = null,
  snapshotNameInput,
  snapshotNoteInput,
  actions,
}) {
  if (!controller.snapshotsDrawerOpen) return null;

  const descriptors = controller.getTargetDescriptors();
  const summaries = controller.backupSummaries || {};
  const snapshots = controller.snapshots || [];
  const machineReady = controller.isTargetMachineReady();
  const activeMachineDescriptor = controller.getActiveMachineDescriptor();
  const backedUpCount = descriptors.filter((d) => summaries[d.id]?.hasOriginal).length;
  const canSaveSnapshot = Boolean(
    controller.hydrated && !controller.snapshotBusy && snapshotNameInput?.value?.()?.trim()
  );

  const drawerContent = v_flex()
    .w_full()
    .pb(12)
    .child(
      h_flex()
        .w_full()
        .pl(16)
        .pr(18)
        .py(10)
        .items_center()
        .justify_between()
        .bg(t.surface)
        .border_b(1)
        .border_color(t.border)
        .child(
          div()
            .text_size(10)
            .font_semibold()
            .text_color(t.dim)
            .child(tr("snapshots.backups.title"))
        )
        .child(
          renderActionButton({
            id: "btn-restore-all-originals",
            label: backedUpCount > 0 ? tr("snapshots.restoreAll.labelCount", { count: backedUpCount }) : tr("snapshots.restoreAll.label"),
            enabled: machineReady && backedUpCount > 0,
            tooltip: machineReady
              ? tr("snapshots.restoreAll.tooltip")
              : tr("snapshots.restoreAll.disabledTooltip"),
            t,
            onClick: (cx) => actions.openRestoreAllOriginals(cx),
          })
        )
    )
    .children(
      descriptors.map((descriptor) =>
        renderTargetBackupRow({
          descriptor,
          inspection: controller.inspections[descriptor.id],
          summary: summaries[descriptor.id],
          canReset: controller.canResetTarget(descriptor.id),
          machineReady,
          t,
          tr,
          actions,
        })
      )
    )
    .child(
      h_flex()
        .w_full()
        .pl(16)
        .pr(18)
        .py(10)
        .items_center()
        .justify_between()
        .bg(t.surface)
        .border_b(1)
        .border_color(t.border)
        .child(
          div()
            .text_size(10)
            .font_semibold()
            .text_color(t.dim)
            .child(tr("snapshots.named.title", { count: snapshots.length }))
        )
    )
    .child(
      v_flex()
        .w_full()
        .pl(16)
        .pr(18)
        .py(10)
        .gap(6)
        .border_b(1)
        .border_color(t.border)
        .child(
          div()
            .text_size(11)
            .text_color(t.muted)
            .child(tr("snapshots.save.prompt"))
        )
        .child(
          h_flex()
            .w_full()
            .items_center()
            .gap(6)
            .child(
              Input.new(snapshotNameInput)
                .flex_1()
                .h(28)
                .px(8)
                .rounded(5)
                .border_1()
                .border_color(t.input)
                .bg(t.surface)
                .text_size(12)
                .text_color(t.foreground)
            )
            .child(
              renderActionButton({
                id: "btn-save-snapshot",
                label: tr("snapshots.save.label"),
                enabled: canSaveSnapshot,
                tone: "primary",
                tooltip: tr("snapshots.save.tooltip"),
                t,
                onClick: (cx) => actions.saveSnapshot(cx),
              })
            )
        )
        .child(
          Input.new(snapshotNoteInput)
            .w_full()
            .h(26)
            .px(8)
            .rounded(5)
            .border_1()
            .border_color(t.input)
            .bg(t.surface)
            .text_size(11)
            .text_color(t.foreground)
        )
    )
    .when(snapshots.length === 0, (el) =>
      el.child(
        div()
          .w_full()
          .pl(16)
          .pr(18)
          .py(18)
          .text_size(11)
          .text_color(t.dim)
          .whitespace_normal()
          .child(
            tr("snapshots.empty")
          )
      )
    )
    .when(snapshots.length > 0, (el) =>
      el.children(snapshots.map((snap) => renderSnapshotRow({ snap, machineReady, t, tr, actions })))
    );

  return div()
    .id("snapshots-drawer-backdrop")
    .absolute()
    .inset_0()
    .bg("#00000066")
    .flex()
    .justify_end()
    .on_mouse_down("left", (_e, cx) => {
      cx.stop_propagation();
      actions.closeSnapshotsDrawer(cx);
    })
    .child(
      v_flex()
        .id("snapshots-drawer-panel")
        .w(450)
        .h_full()
        .min_h(0)
        .bg(t.popover)
        .border_l(1)
        .border_color(t.border)
        .key_context(SBE_OVERLAY_KEY_CONTEXT)
        .when(Boolean(overlayFocusHandle), (el) => el.track_focus(overlayFocusHandle))
        .on_action(SBE_OVERLAY_ACTIONS.closeOverlay, (_e, cx) => {
          cx.stop_propagation?.();
          actions.closeSnapshotsDrawer(cx);
        })
        .on_key_down((e, cx) => {
          if (e.key === "escape") {
            cx.stop_propagation();
            actions.closeSnapshotsDrawer(cx);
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
            .bg(t.chrome)
            .border_b(1)
            .border_color(t.border)
            .child(
              h_flex()
                .items_center()
                .gap(8)
                .child(
                  div()
                    .text_size(13)
                    .font_semibold()
                    .text_color(t.foreground)
                    .child(tr("snapshots.title"))
                )
                .child(renderHostPill(tr, t, activeMachineDescriptor, { machineStatus: controller.machineStatus }))
                .child(
                  div()
                    .px(6)
                    .py(1)
                    .rounded(4)
                    .bg(t.surface)
                    .text_size(10)
                    .text_color(t.muted)
                    .child(tr("common.esc"))
                )
            )
            .child(
              div()
                .id("snapshots-drawer-close")
                .w(24)
                .h(24)
                .flex()
                .items_center()
                .justify_center()
                .rounded(4)
                .text_size(14)
                .text_color(t.muted)
                .cursor_pointer()
                .hover((s) => s.bg(t.hover).text_color(t.foreground))
                .on_click((_e, cx) => actions.closeSnapshotsDrawer(cx))
                .child("×")
            )
        )
        .child(
          scrollPaneWithBar({
            id: "snapshots-drawer-scroll",
            scrollHandle: drawerScroll,
            content: drawerContent,
          })
        )
    );
}
