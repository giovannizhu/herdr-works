// Arbor Sidebar sub-view: Child Terminal rows (`hc run` terminals nested under the Session or
// Split Pane that spawned them) and the Session / Split Pane child-count fold toggles. session-rows.js imports both.
//
// Callers pass the same context as session-rows.js: `{ view, controller, rowState, herdr,
// snapshot, locale }`. A click focuses the Child Terminal's pane, or opens its Peek Window
// when it has none.

import { div, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { DEFAULT_LOCALE, createTranslator } from "./core/i18n.js";
import { childTerminalCloseTarget } from "./core/confirm-guard.js";
import { childTerminalTrailingSlots } from "./core/session-row.js";
import { PANE_SPINE_GAP_PX, ROW_TRAILING_PAD_PX, insetRowPadLeft } from "./core/row-geometry.js";
import { programIcon } from "./overlays.js";
import * as sidebarDrag from "./sidebar-drag.js";
import {
  renderTrailingSlots,
  renderTreeConnectorCell,
  stop,
  trackHover,
} from "./row-chrome.js";
import { RADIUS, SPACE, TYPE } from "./core/scale.js";

// Child-count fold toggle (`⌄N`) for a Session or Split Pane row: `row.childTerminals` carries
// the count, fold, and top status; `onToggle` flips that row's remembered fold.
function childCountToggle(t, row, tr, { id, onToggle }) {
  const { count, folded, topStatus } = row.childTerminals;
  return h_flex()
    .id(id)
    .flex_none()
    .h(18)
    .px(SPACE.s2)
    .gap(SPACE.s1)
    .rounded(RADIUS.sm)
    .items_center()
    .cursor_pointer()
    .text_size(TYPE.xs)
    .text_color(folded ? (t[topStatus] ?? t.dim) : t.dim)
    .hover((s) => s.bg(t.hover).text_color(t.foreground))
    .tooltip(
      folded
        ? tr.count("sidebar.childTerminal.show", count)
        : tr.count("sidebar.childTerminal.hide", count),
    )
    .on_mouse_down("left", stop)
    .on_click((_e, cx) => {
      cx.stop_propagation();
      onToggle();
      cx.notify();
    })
    .child(
      svg(`mods/workspace-chrome/chevron-${folded ? "right" : "down"}.svg`)
        .size(10)
        .flex_none(),
    )
    .child(String(count));
}

/** Child-count fold toggle on a Session row; hides or shows its Child Terminals. */
export function childTerminalToggle(t, session, controller, tr) {
  return childCountToggle(t, session, tr, {
    id: `arbor-child-terminals-toggle-${session.key}`,
    onToggle: () => controller.toggleChildTerminals(session),
  });
}

/** Child-count fold toggle on a Split Pane row; folds only that pane's Child Terminals. */
export function paneChildToggle(t, pane, controller, tr) {
  return childCountToggle(t, pane, tr, {
    id: `arbor-pane-child-terminals-toggle-${pane.key}`,
    onToggle: () => controller.toggleChildTerminals(pane),
  });
}

/**
 * One Child Terminal row: tree connectors, program icon, title, and its trailing slots. Hover
 * shows a close × that ends the terminal (guarded two-click for a working or blocked agent).
 * `spine` (Split Pane children only): the pane's own tree column, `│` while sibling panes
 * follow and `""` under the last pane, so the Session's tree lines stay continuous.
 */
export function renderChildTerminal(t, child, baseIndent, ctx, { spine = null } = {}) {
  const { controller, view, rowState } = ctx;
  const locale = ctx.locale ?? controller?.registry?.getSettings?.()?.locale ?? DEFAULT_LOCALE;
  const tr = createTranslator(locale);
  const isFocused = Boolean(child.focused);
  const iconColor = isFocused ? t.foreground : t.muted;
  const draggingAny = sidebarDrag.isSidebarDragActive(view);
  const closeTarget = childTerminalCloseTarget(child);
  const confirmKey = closeTarget.key;
  const slots = childTerminalTrailingSlots(child, {
    hovered: Boolean(rowState) && !draggingAny && rowState.hoveredChildAddress === child.address,
    confirmingClose: Boolean(rowState) && !draggingAny && rowState.closeGuard.isArmed(closeTarget),
  });
  const trailing = renderTrailingSlots(t, slots, {
    closeId: `arbor-child-terminal-close-${child.address}`,
    locale,
    closeTooltip: tr("sidebar.childTerminal.end"),
    confirmTooltip: tr("sidebar.childTerminal.confirmEndTooltip"),
    onClose: () => {
      rowState?.closeGuard?.step(closeTarget, { onConfirm: () => controller.endChildTerminal(child) });
    },
  });
  const rowEl = h_flex()
    .id(`arbor-child-terminal-${child.address}`)
    .h(25)
    .ml(SPACE.s3)
    .pl(insetRowPadLeft(baseIndent))
    .pr(ROW_TRAILING_PAD_PX)
    .gap(0)
    .flex_none()
    .items_center()
    .rounded(RADIUS.md)
    .cursor_pointer()
    .text_size(TYPE.md)
    .when(isFocused, (el) => el.bg(t.selected))
    .when(!isFocused, (el) => el.hover((s) => s.bg(t.hover)))
    .when(Boolean(rowState), (el) =>
      el.on_hover(trackHover(rowState, "hoveredChildAddress", child.address, confirmKey)),
    )
    .when(spine !== null, (el) => el.child(renderTreeConnectorCell(t, spine, { mr: PANE_SPINE_GAP_PX })))
    .children(child.lines.map((line) => renderTreeConnectorCell(t, line, { mr: SPACE.s2 })))
    .child(div().mr(SPACE.s3).flex_none().child(programIcon(child.program, 12, iconColor)))
    .child(
      div()
        .flex_1()
        .min_w(0)
        .truncate()
        .text_color(isFocused ? t.foreground : t.muted)
        .child(child.title),
    )
    .when(Boolean(trailing), (el) => el.child(trailing));
  return sidebarDrag.attachSidebarRowDrag(rowEl, view, `child-terminal:${child.address}`, child, (_e, clickCx) => {
    controller.focusChildTerminal(child, ctx.snapshot?.() ?? null);
  });
}
