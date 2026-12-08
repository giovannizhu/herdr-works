// Arbor Sidebar sub-view: expanded tree Session rows (lead row, Split Pane rows) with
// two-slot 20x20px trailing chrome (row-chrome.js) and drag initiation. Child Terminal rows
// and the Session child-count toggle live in child-terminal-rows.js.
//
// Callers pass a context `{ view, controller, rowState, herdr, snapshot }`; `rowState` (from
// createSessionRowState) owns per-row UI state: hover keys and the inline rename editor.
// Double-click a Session / Split Pane title to rename it in place; right-click opens
// the Session context menu popup (session-menu-view.js).

import { div, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { hexAlpha } from "./core/color.js";
import { DEFAULT_LOCALE, createTranslator } from "./core/i18n.js";
import { createConfirmGuard, sessionRowCloseTarget, splitPaneCloseTarget } from "./core/confirm-guard.js";
import {
  clearRowHover,
  formatExpandedSplitSummary,
  hasChildTerminals,
  sessionChildRows,
  sessionSplitFoldView,
  sessionTrailingSlots,
} from "./core/session-row.js";
import { ROW_TRAILING_PAD_PX, insetRowPadLeft } from "./core/row-geometry.js";
import { programIcon } from "./overlays.js";
import {
  beginInlineRename,
  commitSessionRename,
  isEditing,
  renderInlineRenameInput,
} from "./session-rename-view.js";
import { openSessionMenuOverlay } from "./session-menu-view.js";
import * as sidebarDrag from "./sidebar-drag.js";
import { attachPinDropTarget, pinDragItem } from "./sidebar-pin-drag.js";
import { statusPill } from "./sidebar-widgets.js";
import {
  renderTrailingSlots,
  renderTreeConnectorCell,
  stop,
  trackHover,
} from "./row-chrome.js";
import { paneChildToggle, renderChildTerminal, childTerminalToggle } from "./child-terminal-rows.js";
import { RADIUS, SPACE, TYPE } from "./core/scale.js";

export { statusPill };

/** `guardPorts`: the Confirm Guard timer port and redraw hook (`viewGuardPorts(initCx)`). */
export function createSessionRowState(guardPorts = {}) {
  return {
    hoveredSession: null,
    hoveredSplitKey: null,
    hoveredChildAddress: null,
    closeGuard: createConfirmGuard(guardPorts),
    editing: null,
    retiredInputs: [],
  };
}

// Title cell of a Session row; swaps to the inline rename editor at the same height.
// When an expanded multi-pane Session renders its child panes right underneath, show a
// concise non-duplicating summary (e.g. "2 panes · Claude Code + zsh") instead of repeating the first child.
function sessionTitleCell(t, session, isFocused, rowState, editKey, { expandedSummary = null } = {}) {
  if (isEditing(rowState, editKey)) return renderInlineRenameInput(t, rowState, { height: 22 });
  if (expandedSummary) {
    return div()
      .flex_1()
      .min_w(0)
      .truncate()
      .text_size(TYPE.md)
      .text_color(t.muted)
      .child(expandedSummary);
  }
  return div()
    .flex_1()
    .min_w(0)
    .truncate()
    .text_color(isFocused ? t.foreground : session.status === "idle" ? t.muted : t.foreground)
    .child(session.title);
}

// Left click focuses; a double-click starts the inline rename editor instead.
function clickOrRename(ctx, target, editKey) {
  return (e, cx) => {
    if (isEditing(ctx.rowState, editKey)) return;
    if (ctx.rowState?.closeGuard?.clear()) cx.notify();
    if (e?.click_count >= 2) {
      clearRowHover(ctx.rowState);
      beginInlineRename(ctx.rowState, cx, {
        key: editKey,
        title: target.title,
        locale: ctx.locale ?? ctx.controller?.registry?.getSettings?.()?.locale ?? DEFAULT_LOCALE,
        onCommit: commitSessionRename(ctx, target),
      });
      return;
    }
    ctx.controller.focusSession(target);
  };
}

function openMenuOnRightClick(ctx, target) {
  return (e, cx) => {
    cx.stop_propagation();
    if (clearRowHover(ctx.rowState)) cx.notify();
    if (ctx.herdr) openSessionMenuOverlay(ctx.herdr, target, e.position);
  };
}

function renderLeadingSessionSlot(t, session, fold, iconColor, controller) {
  const lead = fold.leadSlot;
  if (lead.kind === "program") {
    return div()
      .size(15)
      .flex_none()
      .flex()
      .items_center()
      .justify_center()
      .child(programIcon(session.program, 14, iconColor));
  }

  const toggleSplit = (_e, cx) => {
    cx.stop_propagation();
    controller.toggleSplitExpand(session.tabId);
    cx.notify();
  };

  if (lead.kind === "chevron") {
    return div()
      .id(`arbor-split-fold-${session.tabId}`)
      .size(15)
      .flex_none()
      .rounded(RADIUS.sm)
      .border_1()
      .border_color(t.border)
      .bg(t.surface)
      .flex()
      .items_center()
      .justify_center()
      .cursor_pointer()
      .text_color(t.muted)
      .hover((s) => s.bg(t.raised).text_color(t.foreground))
      .tooltip(lead.tooltip)
      .on_mouse_down("left", stop)
      .on_mouse_down("right", stop)
      .on_click(toggleSplit)
      .child(svg(`mods/workspace-chrome/${lead.icon}.svg`).size(10).flex_none());
  }

  if (lead.kind === "split-count") {
    return div()
      .id(`arbor-split-fold-${session.tabId}`)
      .size(15)
      .flex_none()
      .rounded(RADIUS.sm)
      .border_1()
      .border_color(t.border)
      .bg(t.surface)
      .flex()
      .items_center()
      .justify_center()
      .cursor_pointer()
      .text_size(TYPE.xs)
      .font_semibold()
      .text_color(iconColor)
      .hover((s) => s.bg(t.raised).text_color(t.foreground))
      .tooltip(lead.tooltip)
      .on_mouse_down("left", stop)
      .on_mouse_down("right", stop)
      .on_click(toggleSplit)
      .child(lead.label);
  }

  return div()
    .id(`arbor-split-fold-${session.tabId}`)
    .size(15)
    .flex_none()
    .rounded(RADIUS.sm)
    .flex()
    .items_center()
    .justify_center()
    .cursor_pointer()
    .text_color(iconColor)
    .hover((s) => s.bg(t.raised).text_color(t.foreground))
    .tooltip(lead.tooltip)
    .on_mouse_down("left", stop)
    .on_mouse_down("right", stop)
    .on_click(toggleSplit)
    .child(svg("mods/pane/split-right.svg").size(13).flex_none());
}

// The Split Pane detach banner shows under its Session from the moment the drag starts, so the
// tree never shifts when the pointer crosses into the sidebar: dashed "Drop in the sidebar to
// detach" while the drop is not armed, solid accent "Release to detach as Session" once it is.
export function renderSidebarDetachDropBanner(t, indicator, indent = 6, locale = DEFAULT_LOCALE, { armed = true } = {}) {
  const tr = createTranslator(locale);
  return h_flex()
    .id(`arbor-sidebar-detach-drop-${indicator?.sourceTabId ?? "active"}`)
    .min_h(26)
    .ml(Math.max(SPACE.s3, indent))
    .mr(SPACE.s3)
    .mt(SPACE.s1)
    .mb(SPACE.s2)
    .px(SPACE.s4)
    .py(SPACE.s2)
    .gap(SPACE.s3)
    .flex_none()
    .items_center()
    .rounded(RADIUS.md)
    .border_1()
    .text_size(TYPE.sm)
    .when(!armed, (el) => el.border_dashed().border_color(hexAlpha(t.accent, "88")).text_color(t.muted))
    .when(armed, (el) => el.bg(hexAlpha(t.accent, "24")).border_color(t.accent).text_color(t.foreground).font_medium())
    .child(div().flex_none().font_semibold().text_color(armed ? t.accent : t.muted).child("↗"))
    .child(
      // Wraps rather than truncates: longer locales still say what the drop does.
      div()
        .flex_1()
        .min_w(0)
        .child(tr(armed ? "sidebar.drop.detachArmed" : "sidebar.drop.detachPending")),
    );
}

/** A Split Pane of this Session is being dragged from the sidebar (detach is its drop). */
function isLocalDetachDrag(view, session) {
  const drag = view?.dragRuntime?.getState?.() ?? null;
  const source = drag?.active ? drag.source : null;
  return Boolean(
    source?.kind === "pane" && source.tabId && source.tabId === session.tabId && Number(source.paneCount) > 1,
  );
}

function renderSplitPane(t, session, pane, idx, total, nestedIndent, ctx) {
  const { controller, rowState, view } = ctx;
  const locale = ctx.locale ?? controller?.registry?.getSettings?.()?.locale ?? DEFAULT_LOCALE;
  const tr = createTranslator(locale);
  const paneKey = pane.key ?? `${session.tabId}:${pane.paneId ?? idx}`;
  const editKey = `split:${paneKey}`;
  const isLast = idx === total - 1;
  const paneFocused = Boolean(pane.focused);
  const draggingAny = sidebarDrag.isSidebarDragActive(view);
  const editing = isEditing(rowState, editKey);
  const detachable = Boolean(pane.paneId && (pane.terminal || pane.address) && total > 1);
  const closeTarget = splitPaneCloseTarget({ key: paneKey, status: pane.status });
  const confirmKey = closeTarget.key;
  const slots = sessionTrailingSlots(pane, {
    hovered: !draggingAny && rowState.hoveredSplitKey === paneKey,
    pinnable: false,
    closable: Boolean(pane.paneId),
    detachable,
    confirmingClose: !draggingAny && rowState.closeGuard.isArmed(closeTarget),
  });
  const trailing = renderTrailingSlots(t, slots, {
    toggle: hasChildTerminals(pane) ? paneChildToggle(t, pane, controller, tr) : null,
    detachId: `arbor-split-detach-${session.tabId}-${pane.paneId}`,
    closeId: `arbor-split-close-${session.tabId}-${pane.paneId}`,
    locale,
    closeTooltip: tr("sidebar.session.closePane"),
    confirmTooltip: tr("sidebar.action.confirmEndPaneTooltip"),
    onDetach: (clickCx) => {
      const f = ctx.herdr?.focused?.() ?? null;
      const preFocus = f
        ? { paneId: f.pane ?? null, tabId: f.tab ?? null, spaceId: f.space ?? null }
        : null;
      clearRowHover(rowState);
      clickCx.spawn(async (spawnCx) => {
        try {
          await controller.detachSplitPane(pane, {
            runtime: view?.dragRuntime ?? null,
            preFocus,
            sleep: (ms) => spawnCx.sleep(ms),
          });
        } catch {}
        if (!view?.closed) {
          try {
            spawnCx.notify();
          } catch {}
        }
      });
    },
    onClose: (clickCx) => {
      rowState.closeGuard.step(closeTarget, { onConfirm: () => controller.closeSplitPane(pane) });
    },
  });
  const trackSplitHover = trackHover(rowState, "hoveredSplitKey", paneKey, confirmKey);
  const rowEl = h_flex()
    .id(`arbor-split-pane-${session.tabId}-${pane.paneId ?? idx}`)
    .h(25)
    .ml(SPACE.s3)
    .pl(insetRowPadLeft(nestedIndent))
    .pr(ROW_TRAILING_PAD_PX)
    .gap(SPACE.s3)
    .flex_none()
    .items_center()
    .rounded(RADIUS.md)
    .cursor_pointer()
    .text_size(TYPE.md)
    .when(paneFocused, (el) => el.bg(t.selected))
    .when(!paneFocused, (el) => el.hover((s) => s.bg(t.hover)))
    .on_hover(trackSplitHover)
    .child(renderTreeConnectorCell(t, isLast ? "└" : "├"))
    .child(programIcon(pane.program, 13, paneFocused ? t.foreground : t.muted))
    .child(
      editing
        ? renderInlineRenameInput(t, rowState, { height: 20, textSize: TYPE.md })
        : div()
            .flex_1()
            .min_w(0)
            .truncate()
            .text_color(
              paneFocused ? t.foreground : pane.status === "idle" ? t.muted : t.foreground,
            )
            .child(pane.title),
    )
    .when(Boolean(trailing), (el) => el.child(trailing));
  return sidebarDrag.attachSidebarRowDrag(
    rowEl,
    view,
    `split:${paneKey}`,
    pane,
    clickOrRename(ctx, pane, editKey),
    { onRightDown: openMenuOnRightClick(ctx, pane), disabled: editing },
  );
}

/** Render a Session's lead row plus its Split Pane rows, each with its own Child Terminal rows. */
export function renderSession(t, session, depth, baseIndent, ctx) {
  const { controller, rowState, view } = ctx;
  const locale = ctx.locale ?? controller?.registry?.getSettings?.()?.locale ?? DEFAULT_LOCALE;
  const tr = createTranslator(locale);
  const indent = baseIndent + depth * 10;
  const isFocused = session.focused;
  const iconColor = isFocused ? t.foreground : t.muted;
  const splitPanes = session.splitPanes ?? session.splitAgents ?? [];
  const isExpandedSplit = Boolean(session.splitExpanded && splitPanes.length > 1);
  const expandedSummary = isExpandedSplit ? formatExpandedSplitSummary(session, locale) : null;
  const closeTarget = sessionRowCloseTarget(session);
  const sessionRowKey = closeTarget.key;
  const draggingAny = sidebarDrag.isSidebarDragActive(view);
  const editing = isEditing(rowState, sessionRowKey);
  const sessionHovered = !draggingAny && rowState.hoveredSession === session.key;
  const slots = sessionTrailingSlots(session, {
    hovered: sessionHovered,
    confirmingClose: !draggingAny && rowState.closeGuard.isArmed(closeTarget),
    suppressStatus: isExpandedSplit,
  });
  const trailing = renderTrailingSlots(t, slots, {
    locale,
    toggle: hasChildTerminals(session) ? childTerminalToggle(t, session, controller, tr) : null,
    pinId: `arbor-session-pin-${session.key}`,
    closeId: `arbor-session-close-${session.key}`,
    closeTooltip: tr("sidebar.session.closeSession"),
    confirmTooltip: tr("sidebar.action.confirmEndTooltip"),
    onTogglePin: (clickCx) => {
      rowState.closeGuard.clear(sessionRowKey);
      controller.pins.apply({ type: "toggle", item: { ...session, kind: "session" } });
    },
    onClose: (clickCx) => {
      rowState.closeGuard.step(closeTarget, { onConfirm: () => controller.closeSession(session) });
    },
  });

  const fold = sessionSplitFoldView(session, { hovered: sessionHovered, locale });
  const trackSessionHover = trackHover(rowState, "hoveredSession", session.key, sessionRowKey);
  const mainRowBase = sidebarDrag.attachSidebarRowDrag(
    h_flex()
      .id(`arbor-session-${session.key}`)
      .h(28)
      .ml(SPACE.s3)
      .pl(insetRowPadLeft(indent))
      .pr(ROW_TRAILING_PAD_PX)
      .gap(SPACE.s3)
      .flex_none()
      .items_center()
      .rounded(RADIUS.md)
      .cursor_pointer()
      .text_size(TYPE.md)
      .when(isFocused && !isExpandedSplit, (el) => el.bg(t.selected).font_medium())
      .when(!isFocused || isExpandedSplit, (el) => el.hover((s) => s.bg(t.hover)))
      .on_hover(trackSessionHover)
      .child(renderLeadingSessionSlot(t, session, fold, iconColor, controller))
      .child(sessionTitleCell(t, session, isFocused, rowState, sessionRowKey, { expandedSummary }))
      .when(Boolean(trailing), (el) => el.child(trailing)),
    view,
    sessionRowKey,
    session,
    clickOrRename(ctx, session, sessionRowKey),
    {
      onRightDown: openMenuOnRightClick(ctx, session),
      disabled: editing,
      pin: pinDragItem("session", session),
    },
  );
  const mainRow = view
    ? attachPinDropTarget(mainRowBase, t, view, sessionRowKey, session.pinZone, { inset: 6 + Math.max(4, indent - 6) })
    : mainRowBase;

  const rows = [mainRow];

  // Split Panes and Child Terminals share one inset; a pane child's spine cell adds the nesting.
  const nestedIndent = indent + 7;
  for (const row of sessionChildRows(session)) {
    rows.push(
      row.kind === "split-pane"
        ? renderSplitPane(t, session, row.pane, row.index, row.total, nestedIndent, ctx)
        : renderChildTerminal(t, row.child, nestedIndent, ctx, { spine: row.spine }),
    );
  }

  const sidebarDrop = view?.dragRuntime?.preview({ tabId: session.tabId, locale }) ?? null;
  if (sidebarDrop || isLocalDetachDrag(view, session)) {
    if (view) view.sidebarDropRendered = true;
    rows.push(
      renderSidebarDetachDropBanner(t, sidebarDrop ?? { sourceTabId: session.tabId }, indent + 4, locale, {
        armed: Boolean(sidebarDrop),
      }),
    );
  }

  return rows;
}
