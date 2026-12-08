// Arbor Sidebar row chrome shared by the Session row view (session-rows.js) and the Child
// Terminal row view (child-terminal-rows.js): fixed 20x20px trailing slots, the End? pill,
// per-row hover tracking, and the 1px geometric tree connector.

import { div, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { hexAlpha } from "./core/color.js";
import { DEFAULT_LOCALE, createTranslator } from "./core/i18n.js";
import { END_PILL_HEIGHT_PX, END_PILL_WIDTH_PX } from "./core/confirm-guard.js";
import { orderedTrailingSlots } from "./core/session-row.js";
import { TRAILING_SLOT_GAP } from "./core/row-geometry.js";
import { statusPill } from "./sidebar-widgets.js";
import { RADIUS, TYPE } from "./core/scale.js";

export const stop = (_e, cx) => cx.stop_propagation();
const SLOT_PX = 20;

// Hover tracker for one row: sets `rowState[field]` to `key` on enter and clears it on leave
// (only if no other row has already claimed hover). Resets any inline close confirmation on leave
// or when hovering a different row.
export function trackHover(rowState, field, key, confirmKey = null) {
  return (hovered, hoverCx) => {
    const current = rowState[field];
    const next = hovered ? key : current === key ? null : current;
    const confirmCleared = Boolean(confirmKey && rowState.closeGuard?.hover(confirmKey, hovered));
    if (next !== current || confirmCleared) {
      rowState[field] = next;
      hoverCx.notify();
    }
  };
}

function confirmClosePill(t, { id, label, tooltip, onClick }) {
  return div()
    .id(id)
    .w(END_PILL_WIDTH_PX)
    .h(END_PILL_HEIGHT_PX)
    .flex_none()
    .overflow_hidden()
    .whitespace_nowrap()
    .rounded(RADIUS.sm)
    .flex()
    .items_center()
    .justify_center()
    .cursor_pointer()
    .bg(hexAlpha(t.blocked, "24"))
    .border(1)
    .border_color(hexAlpha(t.blocked, "66"))
    .text_size(TYPE.xs)
    .font_semibold()
    .text_color(t.blocked)
    .hover((s) => s.bg(hexAlpha(t.blocked, "38")).border_color(t.blocked))
    .tooltip(tooltip)
    .on_mouse_down("left", stop)
    .on_mouse_down("right", stop)
    .on_click((_e, clickCx) => {
      clickCx.stop_propagation();
      onClick?.(clickCx);
      clickCx.notify();
    })
    .child(label);
}

function slotBox() {
  return div().size(SLOT_PX).flex_none().flex().items_center().justify_center();
}

function slotButton(t, { id, tooltip, color, icon, onClick }) {
  return slotBox()
    .id(id)
    .rounded(RADIUS.sm)
    .cursor_pointer()
    .text_color(color)
    .hover((s) => s.bg(t.hover).text_color(t.foreground))
    .tooltip(tooltip)
    .on_mouse_down("left", stop)
    .on_mouse_down("right", stop)
    .on_click((_e, clickCx) => {
      clickCx.stop_propagation();
      onClick?.(clickCx);
      clickCx.notify();
    })
    .child(icon);
}

/**
 * Fixed 20x20px bare trailing slots (Variant C — zero-shift pin & End? geometry):
 *   Rest:          `[pin -2] [status/empty -1]` (compact pinned rest) or `[status -1]`
 *   Hover (live):  `[status -3] [pin/unpin or ↗ -2] [× -1]` (pin stays anchored at -2)
 *   Confirm live:  `[status -3] [End? 42px covering -2 & -1]` (0px horizontal shift for status)
 *   Hover (other): `[pin/unpin or ↗ -2] [× -1]`
 *   Child Terminal: rest `[status -1]`; hover `[status -2]? [× -1]` (never pinnable)
 *   Child toggle:  `[⌄N] [fixed reserve holding the cells above]` — pass the toggle element as
 *                  `opts.toggle`; hover chrome appears inside the reserve, never over the toggle.
 * Returns null when all slots are empty so idle unpinned titles keep full width.
 */
export function renderTrailingSlots(t, slots, opts = {}) {
  const {
    pinId = null,
    detachId = null,
    closeId = null,
    onTogglePin = null,
    onDetach = null,
    onClose = null,
    locale = DEFAULT_LOCALE,
    closeTooltip = null,
    confirmTooltip = null,
    toggle = null,
  } = opts;
  const ordered = orderedTrailingSlots(slots);
  if (ordered.length === 0) return null;
  const tr = createTranslator(locale);
  const renderCells = (list) => renderSlotCells(t, list, { ...opts, locale, tr });
  const cells = [];
  for (const cell of ordered) {
    if (cell.kind === "child-toggle") {
      if (toggle) cells.push(toggle);
    } else if (cell.kind === "reserve") {
      // Fixed-width box: hover chrome fills it from the right and never pushes the toggle.
      cells.push(
        h_flex()
          .w(cell.width)
          .flex_none()
          .justify_end()
          .gap(TRAILING_SLOT_GAP)
          .items_center()
          .children(renderCells(cell.cells)),
      );
    } else {
      cells.push(...renderCells([cell]));
    }
  }
  return h_flex().flex_none().gap(TRAILING_SLOT_GAP).items_center().children(cells);
}

function renderSlotCells(t, ordered, opts) {
  const {
    pinId = null,
    detachId = null,
    closeId = null,
    onTogglePin = null,
    onDetach = null,
    onClose = null,
    locale,
    tr,
    closeTooltip = null,
    confirmTooltip = null,
  } = opts;
  const cells = [];

  for (const cell of ordered) {
    if (cell.kind === "glyph") {
      cells.push(
        slotBox().child(svg("mods/workspace-chrome/pin.svg").size(11).flex_none().text_color(t.dim)),
      );
    } else if (cell.kind === "button") {
      const unpin = cell.action === "unpin";
      cells.push(
        slotButton(t, {
          id: pinId,
          tooltip: unpin ? tr("sidebar.session.unpinTooltip") : tr("sidebar.session.pinTooltip"),
          color: unpin ? t.accent : t.muted,
          icon: svg(`mods/workspace-chrome/${unpin ? "pin-off" : "pin"}.svg`).size(12),
          onClick: onTogglePin,
        }),
      );
    } else if (cell.kind === "detach") {
      cells.push(
        slotButton(t, {
          id: detachId,
          tooltip: tr("drag.action.detachRecent"),
          color: t.muted,
          icon: div().text_size(TYPE.sm).font_medium().child("↗"),
          onClick: onDetach,
        }),
      );
    } else if (cell.kind === "status") {
      cells.push(slotBox().child(statusPill(t, cell.status, locale)));
    } else if (cell.kind === "empty") {
      cells.push(slotBox());
    } else if (cell.kind === "close") {
      cells.push(
        slotButton(t, {
          id: closeId,
          tooltip: closeTooltip ?? tr("sidebar.session.close"),
          color: t.muted,
          icon: svg("mods/pane/close.svg").size(11),
          onClick: onClose,
        }),
      );
    } else if (cell.kind === "confirm") {
      cells.push(
        confirmClosePill(t, {
          id: closeId,
          label: tr("sidebar.action.confirmEnd"),
          tooltip: confirmTooltip ?? tr("sidebar.action.confirmEndTooltip"),
          onClick: onClose,
        }),
      );
    }
  }

  return cells;
}

/**
 * Geometric 1px tree connector cell for h(25) child rows inside a gap(1) v_flex (26px pitch).
 * Uses absolute top(-2) spans to bridge the 1px inter-row gap with 0px vertical break.
 */
export function renderTreeConnectorCell(t, kind, { mr = 0 } = {}) {
  return div()
    .relative()
    .self_start()
    .w(9)
    .h(25)
    .flex_none()
    .when(mr > 0, (el) => el.mr(mr))
    .when(kind === "│" || kind === "├", (el) =>
      el.child(div().absolute().left(0).top(-2).h(28).w(1).bg(t.border)),
    )
    .when(kind === "├", (el) =>
      el.child(div().absolute().left(0).top(12).w(8).h(1).bg(t.border)),
    )
    .when(kind === "└", (el) =>
      el.child(
        div()
          .absolute()
          .left(0)
          .top(-2)
          .w(8)
          .h(15)
          .border_l(1)
          .border_b(1)
          .border_color(t.border)
          .rounded_bl(RADIUS.sm),
      ),
    );
}
