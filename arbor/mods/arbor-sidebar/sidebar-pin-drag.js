// GPUI view helper for dragging Pinned Items inside the Arbor Sidebar (ADR 0009): a row dragged
// within its own parent (Directory Group, Workspace, or Branch Group) reorders the pinned zone,
// pins when dropped into it, and unpins when dropped below it. Sibling rows report the drop
// place from their own bounds on mouse move and draw a 2px insertion line. From the moment the
// drag starts, the parent also shows a Pin Slot on the edge of its pinned zone that says what a
// drop there does ("Drop here to pin" / "Drop here to unpin").

import { div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { hexAlpha } from "./core/color.js";
import { DEFAULT_LOCALE, createTranslator } from "./core/i18n.js";
import { pinSlotFor, placeInBounds, pointInBounds } from "./core/pin-drag.js";
import { RADIUS, SPACE, TYPE } from "./core/scale.js";

export { pinDragItem } from "./core/pin-drag.js";

// The started drag as `{ rowKey, pin }` (the meta the row armed the Drag Runtime with), or null.
// Suppressed while a To-Do add target is armed so workspace Pin Slots do not compete visually.
function activeRowDrag(view) {
  if (view?.todoPreview?.addTarget?.armed) return null;
  const state = view.dragRuntime?.getState?.() ?? null;
  if (!state?.active) return null;
  return { rowKey: state.meta?.rowKey ?? null, pin: state.meta?.pin ?? null };
}

/**
 * Make a pinnable row a drop target while a sibling is dragged, and draw its insertion line.
 * Positions and bounds stay in raw window pixels on both sides, so zoom cancels out.
 */
export function attachPinDropTarget(el, t, view, rowKey, zone, { inset = 6 } = {}) {
  if (!zone?.parentKey) return el;
  const drag = activeRowDrag(view);
  const target = drag && view.pinDropTarget?.rowKey === rowKey ? view.pinDropTarget : null;
  const slot = drag ? pinSlotFor(zone, drag.pin) : null;
  const row = el
    .relative()
    .on_mouse_move((e, cx) => {
      const drag = activeRowDrag(view);
      if (!drag?.pin || drag.rowKey === rowKey) return;
      if (drag.pin.parentKey !== zone.parentKey || !e.bounds) return;
      const place = placeInBounds(e.position, e.bounds);
      if (!place) return;
      const prev = view.pinDropTarget;
      view.pinDropTarget = { rowKey, zone, place, bounds: e.bounds };
      if (prev?.rowKey !== rowKey || prev?.place !== place) cx.notify();
    })
    .when(Boolean(target), (row) =>
      row.child(
        div()
          .absolute()
          .left(0)
          .right(0)
          .h(2)
          .rounded(RADIUS.pill)
          .bg(t.accent)
          .when(target.place === "before", (line) => line.top(-1))
          .when(target.place === "after", (line) => line.bottom(-1)),
      ),
    );
  if (!slot) return row;
  const slotEl = renderPinSlot(t, view, zone.parentKey, slot, inset);
  return v_flex()
    .w_full()
    .flex_none()
    .when(slot.where === "before", (col) => col.child(slotEl).child(row))
    .when(slot.where === "after", (col) => col.child(row).child(slotEl));
}

// Dashed while the drag is elsewhere; solid accent once the pointer is over it.
function renderPinSlot(t, view, parentKey, slot, inset) {
  const slotKey = `pin-slot:${parentKey}`;
  const armed = view.pinDropTarget?.rowKey === slotKey;
  const tr = createTranslator(view.controller?.registry?.getSettings?.()?.locale ?? DEFAULT_LOCALE);
  const icon = slot.mode === "pin" ? "mods/workspace-chrome/pin.svg" : "mods/workspace-chrome/pin-off.svg";
  return h_flex()
    .id(`arbor-pin-slot-${parentKey}`)
    .h(26)
    .ml(inset)
    .mr(SPACE.s3)
    .my(SPACE.s1)
    .px(SPACE.s4)
    .gap(SPACE.s3)
    .flex_none()
    .items_center()
    .rounded(RADIUS.md)
    .border_1()
    .text_size(TYPE.sm)
    .when(!armed, (s) =>
      s.border_dashed().border_color(hexAlpha(t.accent, "88")).text_color(t.muted),
    )
    .when(armed, (s) =>
      s.bg(hexAlpha(t.accent, "24")).border_color(t.accent).text_color(t.foreground).font_medium(),
    )
    .on_mouse_move((e, cx) => {
      const drag = activeRowDrag(view);
      if (!drag?.pin || !e.bounds) return;
      const prev = view.pinDropTarget;
      view.pinDropTarget = { rowKey: slotKey, zone: slot.target, place: "before", bounds: e.bounds };
      if (prev?.rowKey !== slotKey) cx.notify();
    })
    .child(svg(icon).size(12).flex_none().text_color(armed ? t.accent : t.muted))
    .child(
      div()
        .flex_1()
        .min_w(0)
        .truncate()
        .child(tr(slot.mode === "pin" ? "sidebar.drop.pinHere" : "sidebar.drop.unpinHere")),
    );
}

/** Forget a drop target the pointer has left (raw window position). Returns true if cleared. */
export function clearStalePinTarget(view, position) {
  const target = view.pinDropTarget;
  if (!target || pointInBounds(position, target.bounds)) return false;
  view.pinDropTarget = null;
  return true;
}

/**
 * On mouse up: apply the drop when the pointer is still over the target row. Returns true when
 * the drop was a pin drop (applied or a no-op), so the cross-region drag must not commit.
 */
export function commitPinDrop(view, drag, position) {
  const target = view.pinDropTarget;
  view.pinDropTarget = null;
  if (!drag?.pin || !target || !pointInBounds(position, target.bounds)) return false;
  view.controller?.pins?.apply({
    type: "dropInParent",
    item: drag.pin.entry,
    itemParentKey: drag.pin.parentKey,
    target: target.zone,
    place: target.place,
  });
  return true;
}
