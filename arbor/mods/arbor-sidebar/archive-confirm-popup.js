// Compact anchored confirmation popup for archiving a Workspace with active
// (`working` or `blocked`) agent Sessions. Uses `kind: "popup"` with an explicit
// bounded pixel height derived from the visible session list.

import { div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { resolveWorkspaceAccentKey } from "./core/accent.js";
import { hexAlpha } from "./core/color.js";
import { DEFAULT_LOCALE, createTranslator } from "./core/i18n.js";
import { estimateArchiveConfirmHeight } from "./core/quick-launch.js";
import { accentSwatch, programIcon } from "./overlays.js";
import { flushAndClose } from "./settings-canopy.js";
import { RADIUS, SPACE, TYPE } from "./core/scale.js";

const stop = (_e, cx) => cx.stop_propagation();

function renderStatusGlyph(t, status) {
  if (status === "blocked") {
    return div()
      .size(15)
      .flex_none()
      .rounded(RADIUS.sm)
      .bg(hexAlpha(t.blocked, "24"))
      .text_size(TYPE.xs)
      .font_bold()
      .text_color(t.blocked)
      .flex()
      .items_center()
      .justify_center()
      .child("!");
  }
  return div()
    .size(14)
    .flex_none()
    .flex()
    .items_center()
    .justify_center()
    .child(
      svg("mods/workspace-chrome/spinner.svg")
        .size(12)
        .flex_none()
        .text_color(t.working)
        .spin(900),
    );
}

export function openArchiveConfirmOverlay(herdr, inspection, at = null) {
  if (!inspection?.workspaceKey || !herdr?.openOverlay) return null;
  return herdr.openOverlay({
    mod: "arbor-sidebar",
    kind: "popup",
    width: 312,
    height: 320,
    ...(at ? { at } : {}),
    props: {
      overlayMode: "archive-confirm",
      workspaceKey: inspection.workspaceKey,
      workspaceName: inspection.workspaceName ?? "",
      displayPath: inspection.displayPath ?? "",
      machine: inspection.machine ?? null,
      accentKey: inspection.accentKey ?? null,
      spaceIds: Array.isArray(inspection.spaceIds) ? inspection.spaceIds : [],
      activeSessions: Array.isArray(inspection.activeSessions) ? inspection.activeSessions : [],
    },
  });
}

export function renderArchiveConfirmPopup({
  overlayProps,
  overlayState,
  theme: t,
  controller,
  snapshot,
  close,
}) {
  const locale = controller?.registry?.getSettings?.()?.locale ?? DEFAULT_LOCALE;
  const tr = createTranslator(locale);
  const workspaceKey = overlayProps?.workspaceKey ?? "";
  const spaceIds = Array.isArray(overlayProps?.spaceIds) ? overlayProps.spaceIds : null;
  const liveInspection = workspaceKey
    ? controller.inspectWorkspaceArchive?.(workspaceKey, snapshot, { spaceIds }) ?? null
    : null;
  const fallbackSessions = Array.isArray(overlayProps?.activeSessions)
    ? overlayProps.activeSessions
    : [];
  const activeSessions =
    liveInspection && Array.isArray(snapshot?.spaces)
      ? liveInspection.activeSessions
      : fallbackSessions;
  const activeCount = activeSessions.length;
  const workspaceName =
    liveInspection?.workspaceName || overlayProps?.workspaceName || tr("sidebar.workspace.defaultName");
  const accentKey =
    overlayProps?.accentKey ||
    liveInspection?.accentKey ||
    resolveWorkspaceAccentKey(workspaceKey, null);
  const popupHeight = estimateArchiveConfirmHeight(activeCount);
  const subtitle =
    activeCount > 0
      ? tr.count("archive.subtitle.active", activeCount)
      : tr("archive.subtitle.none");
  const confirmLabel =
    activeCount > 0
      ? tr("archive.action.confirmClose", { count: activeCount })
      : tr("archive.action.confirm");

  return v_flex()
    .id("arbor-archive-confirm")
    .w_full()
    .min_h(0)
    .h(popupHeight)
    .bg(t.popover)
    .when(Boolean(overlayState?.focusHandle), (el) => el.track_focus(overlayState.focusHandle))
    .on_key_down((e, keyCx) => {
      if (e.key === "escape") {
        keyCx.stop_propagation();
        close();
      }
    })
    .child(
      h_flex()
        .id("arbor-archive-confirm-header")
        .px(SPACE.s6)
        .pt(SPACE.s4)
        .pb(SPACE.s4)
        .gap(SPACE.s4)
        .flex_none()
        .items_center()
        .border_b(1)
        .border_color(t.border)
        .child(accentSwatch(t, accentKey, { size: 8 }))
        .child(
          v_flex()
            .flex_1()
            .min_w(0)
            .gap(SPACE.s1)
            .child(
              div()
                .text_size(TYPE.md)
                .font_semibold()
                .text_color(t.foreground)
                .truncate()
                .child(tr("archive.title", { name: workspaceName })),
            )
            .child(
              div()
                .text_size(TYPE.sm)
                .text_color(t.dim)
                .truncate()
                .child(subtitle),
            ),
        )
        .child(
          div()
            .flex_none()
            .text_size(TYPE.xs)
            .text_color(t.dim)
            .child("Esc"),
        ),
    )
    .child(
      v_flex()
        .id("arbor-archive-confirm-body")
        .flex_1()
        .min_h(0)
        .p(SPACE.s3)
        .gap(SPACE.s1)
        .overflow_y_scrollbar()
        .when(Boolean(overlayState?.scrollHandle), (el) =>
          el.track_scroll(overlayState.scrollHandle),
        )
        .when(activeCount === 0, (el) =>
          el.child(
            div()
              .px(SPACE.s4)
              .py(SPACE.s3)
              .flex_none()
              .text_size(TYPE.sm)
              .text_color(t.dim)
              .child(tr("archive.body.settled")),
          ),
        )
        .children(
          activeSessions.map((sess, idx) => {
            const isBlocked = sess.status === "blocked";
            const statusText = isBlocked ? tr("common.status.blocked") : tr("common.status.working");
            const statusColor = isBlocked ? t.blocked : t.working;
            return h_flex()
              .id(`arbor-archive-confirm-session-${idx}-${sess.tabId ?? idx}`)
              .h(32)
              .px(SPACE.s4)
              .gap(SPACE.s4)
              .flex_none()
              .rounded(RADIUS.md)
              .items_center()
              .bg(t.chrome)
              .border(1)
              .border_color(t.border)
              .child(renderStatusGlyph(t, sess.status))
              .child(programIcon(sess.program, 13, t.muted))
              .child(
                div()
                  .flex_1()
                  .min_w(0)
                  .truncate()
                  .text_size(TYPE.md)
                  .text_color(t.foreground)
                  .child(sess.title || tr("sidebar.session.defaultTitle")),
              )
              .child(
                div()
                  .flex_none()
                  .text_size(TYPE.xs)
                  .font_medium()
                  .text_color(statusColor)
                  .child(statusText),
              );
          }),
        ),
    )
    .child(
      h_flex()
        .id("arbor-archive-confirm-footer")
        .h(46)
        .px(SPACE.s4)
        .gap(SPACE.s4)
        .flex_none()
        .items_center()
        .justify_end()
        .border_t(1)
        .border_color(t.border)
        .child(
          div()
            .id("arbor-archive-confirm-cancel")
            .h(28)
            .px(SPACE.s4)
            .rounded(RADIUS.md)
            .flex()
            .items_center()
            .justify_center()
            .cursor_pointer()
            .bg(t.raised)
            .border(1)
            .border_color(t.border)
            .text_size(TYPE.md)
            .text_color(t.foreground)
            .hover((s) => s.bg(t.hover))
            .on_mouse_down("left", stop)
            .on_click((_e, clickCx) => {
              clickCx.stop_propagation();
              close();
            })
            .child(tr("archive.action.cancel")),
        )
        .child(
          div()
            .id("arbor-archive-confirm-submit")
            .h(28)
            .px(SPACE.s6)
            .rounded(RADIUS.md)
            .flex()
            .items_center()
            .justify_center()
            .cursor_pointer()
            .bg(t.solid ?? t.accent)
            .border(1)
            .border_color(t.solid ?? t.accent)
            .text_size(TYPE.md)
            .font_medium()
            .text_color(t.solid_foreground ?? t.accent_foreground ?? t.foreground)
            .hover((s) => s.opacity(0.88))
            .on_mouse_down("left", stop)
            .on_click((_e, clickCx) => {
              clickCx.stop_propagation();
              controller.archiveWorkspace(workspaceKey, snapshot, {
                spaceIds,
                force: true,
              });
              flushAndClose(controller, clickCx, close);
            })
            .child(confirmLabel),
        ),
    );
}
