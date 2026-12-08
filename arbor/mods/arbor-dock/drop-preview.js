// GPUI view adapter for Focus Dock drags and the Canopy Hidden fallback drop preview overlay
// (`Popup` anchored below `#arbor-dock-root`). The Drag Runtime (`core/pane-drag.js`) owns the
// gesture, hit-testing (the Pin Slot under the pointer included), and every cross-region commit
// (the dock is the Drop Executor); this file registers the dock's geometry, forwards pointer
// events, renders the slot the runtime resolved, and applies dock-local drops (pin reorder,
// Recent -> Pinned promotion, Dock Tabs reorder).

import { div, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import * as herdr from "herdr";
import { resolveDockLocalDrop } from "./core/dock-controller.js";
import { DOCK_COMMAND_KEY, isFreshDockCommand } from "./core/dock-menu.js";
import { DOCK_GEOMETRY, restoreSidebarReservation } from "./core/dock-layout.js";
import { createDragRuntime } from "./core/pane-drag.js";
import { hexAlpha } from "./core/color.js";
import { DEFAULT_LOCALE, t } from "./core/i18n.js";
import { RADIUS, SPACE, TYPE, disabledInk } from "./core/scale.js";

export { hexAlpha };

const stop = (_e, cx) => cx.stop_propagation();

/** The pill a dock gesture carries as its meta; the runtime owns everything else. */
export function createPillDragState({ sourceZone, sourceIndex, pinIndex, item }) {
  return { sourceZone, sourceIndex, pinIndex, item };
}

/**
 * The dock pill drag as the view renders it (armed or started), or null: the pill meta plus the
 * runtime's `active` flag and the visible Pin Slot it resolved inside the dock.
 */
export function readDockDrag(runtime) {
  const state = runtime?.getState() ?? null;
  if (!state) return null;
  const r = state.resolved;
  const pinSlot = r?.targetRegion === "dock" && !r.action && r.dockZone === "pinned" ? r.dropSlot : null;
  return { ...state.meta, active: state.active, dropSlot: Number.isInteger(pinSlot) ? pinSlot : null };
}

export function buildDockDragSource(pill) {
  if (!pill) return null;
  return {
    kind: pill.kind,
    origin: "dock",
    tabId: pill.tabId ?? null,
    paneId: pill.paneId ?? null,
    terminal: pill.address ?? null,
    spaceId: pill.spaceId ?? null,
    workspaceKey: pill.workspaceKey ?? null,
    machine: pill.machine ?? null,
    folder: pill.folder ?? null,
    label: pill.label ?? "",
    paneCount: pill.paneCount ?? 1,
    pinned: pill.zone === "pinned",
    sourceZone: pill.zone ?? null,
  };
}

export function createDockDragRuntime(controller) {
  return createDragRuntime({
    region: "dock",
    herdr,
    pins: controller.pins,
  });
}

/** Arm a pill drag on left mouse-down; the pill state rides along as the gesture's meta. */
export function pressDockPill(view, e, { sourceZone, sourceIndex, pinIndex, item }) {
  view.tabDropTarget = null;
  view.dragRuntime?.press(e, {
    source: buildDockDragSource(item),
    meta: createPillDragState({ sourceZone, sourceIndex, pinIndex, item }),
    localDrag: true,
  });
}

export function syncDockGeometry(view, vm = null, { publishShared = false } = {}) {
  const runtime = view?.dragRuntime;
  if (!runtime || !view?.dockLayout) return;
  const dockBounds = runtime.geometry().bounds;
  const exported = view.dockLayout.exportLayout({
    pinnedItems: vm?.pinnedItems ?? view.lastPinnedItems ?? [],
    recentItems: vm?.recentItems ?? view.lastRecentItems ?? [],
    dockMode: vm?.dockMode ?? view.lastDockMode ?? "single-row",
    scrollX: view.lastScrollX ?? 0,
    lightsPadding:
      (vm?.lightsPadding !== undefined
        ? vm.lightsPadding + restoreSidebarReservation(vm.showRestoreSidebar)
        : view.lastLightsPadding) ?? DOCK_GEOMETRY.row1PadLeft,
    leadingOffset: vm?.leadingOffset ?? view.lastLeadingOffset ?? 0,
    dockBounds,
  });
  runtime.geometry({ layout: exported, publish: publishShared });
}

// The dock Session menu (hosted by arbor-sidebar) hands Pin / Close / End session back here.
export function consumeDockMenuCommand(view, cx) {
  if (!view || view.closed || herdr.checking?.() || !herdr.window()) return false;
  const cmd = herdr.shared(DOCK_COMMAND_KEY);
  if (!isFreshDockCommand(cmd, view.lastDockCommandId ?? null)) return false;
  view.lastDockCommandId = cmd.id;
  cx.timer.after(0, (timerCx) => {
    if (view.closed) return;
    if (herdr.shared(DOCK_COMMAND_KEY)?.id === cmd.id) herdr.setShared(DOCK_COMMAND_KEY, null);
    view.controller?.applyDockCommand(cmd);
    timerCx.notify();
  });
  return true;
}

export function renderRecentDetachChip(theme, label = null, locale = DEFAULT_LOCALE) {
  return h_flex()
    .id("arbor-dock-recent-detach")
    .w(DOCK_GEOMETRY.detachChipWidth)
    .h(DOCK_GEOMETRY.detachChipHeight)
    .px(SPACE.s4)
    .flex_none()
    .items_center()
    .justify_center()
    .rounded(RADIUS.md)
    .bg(hexAlpha(theme.accent, "22"))
    .border(1)
    .border_color(hexAlpha(theme.accent, "99"))
    .text_size(TYPE.sm)
    .font_semibold()
    .text_color(theme.accent)
    .child(div().min_w(0).truncate().child(label || t(locale, "drag.action.detachRecent")));
}

/**
 * Cancel the pill drag, armed or started. A GPUI event cancels only on Escape / right button.
 * Returns true when a drag was cancelled.
 */
export function cancelDockDrag(view, cx = null, reasonOrEvent = "cancel") {
  const res = view.dragRuntime?.cancel(reasonOrEvent, { armed: true });
  if (!res?.cancelled) return false;
  view.tabDropTarget = null;
  cx?.notify?.();
  return true;
}

export function handleDockMouseMove(view, e, cx) {
  const runtime = view.dragRuntime;
  if (!runtime) return;
  if (e?.bounds) {
    runtime.geometry({ bounds: e.bounds });
    syncDockGeometry(view, null, { publishShared: true });
  }
  if (!runtime.getState()) return;
  if (e.pressed_button !== "left") {
    cancelDockDrag(view, cx, "button-changed");
    return;
  }

  // The runtime resolves every target: the Pin Slot inside the dock, or the cross-region target
  // below it. The view only re-renders when that changed.
  const step = runtime.move(e);
  const activated = step?.phase === "started";
  if (activated) {
    try {
      view.dragFocus?.focus?.();
    } catch {}
  }
  if (!runtime.isDragging()) return;
  const tabTargetCleared = clearStaleTabTarget(view, e.position);
  if (activated || step?.changed || tabTargetCleared) cx.notify();
}

/**
 * Dock Tabs reorder: while a tab is dragged over a sibling tab, remember which half the pointer
 * is in. Positions and bounds are raw window pixels on both sides, so zoom cancels out.
 */
export function trackTabDropTarget(view, pill, e, cx) {
  const drag = readDockDrag(view.dragRuntime);
  if (!drag?.active || drag.sourceZone !== "recent" || drag.dropSlot !== null) return;
  if (view.lastDockRightZone !== "tabs" || !e.bounds || drag.item?.tabId === pill.tabId) return;
  const place = e.position.x < e.bounds.x + e.bounds.width / 2 ? "before" : "after";
  const prev = view.tabDropTarget;
  view.tabDropTarget = { tabId: pill.tabId, place, bounds: e.bounds };
  if (prev?.tabId !== pill.tabId || prev?.place !== place) cx.notify();
}

const inBounds = (p, b) =>
  Boolean(p && b) && p.x >= b.x && p.x <= b.x + b.width && p.y >= b.y && p.y <= b.y + b.height;

/** Forget the tab drop target once the pointer left it or the drag became a pin drop. */
function clearStaleTabTarget(view, position) {
  const target = view.tabDropTarget;
  if (!target) return false;
  if (readDockDrag(view.dragRuntime)?.dropSlot === null && inBounds(position, target.bounds)) {
    return false;
  }
  view.tabDropTarget = null;
  return true;
}

// Dock-local drops at the slot the runtime resolved; returns false otherwise so the runtime
// commits (or cancels) the cross-region drop.
function applyDockLocalDrop(view, state, tabTarget, position) {
  const op = resolveDockLocalDrop(state, tabTarget, position);
  if (!op) return false;
  if (op.type === "moveTab") view.controller.moveTab(op.tabId, op.targetTabId, op.place);
  else view.controller.pins.apply(op);
  return true;
}

export function handleDockMouseUp(view, e, cx) {
  const tabTarget = view.tabDropTarget;
  view.tabDropTarget = null;
  const runtime = view.dragRuntime;
  if (!runtime?.getState()) return;
  const res = runtime.release(e, {
    cx,
    localDrop: (state) => applyDockLocalDrop(view, state, tabTarget, e.position),
  });
  if (!res.gesture?.active) {
    view.controller.activatePill(res.gesture?.meta?.item, { at: e.position });
  }
  cx.notify();
}

export function renderFallbackDropOverlay(
  theme,
  preview,
  dockBounds = null,
  defaultPad = 8,
  locale = DEFAULT_LOCALE,
) {
  const rect = preview?.rect;
  const zones = preview?.zones;
  if (!rect || !Array.isArray(zones) || zones.length === 0 || rect.width <= 0 || rect.height <= 0) {
    return div();
  }

  const pad = Number.isFinite(Number(defaultPad)) ? Math.max(0, Math.round(Number(defaultPad))) : 8;
  const offsetX = dockBounds ? Math.max(0, Math.round(rect.x - dockBounds.x)) : pad;
  const offsetY = dockBounds
    ? Math.max(0, Math.round(rect.y - (dockBounds.y + dockBounds.height)))
    : pad;

  return div()
    .id("arbor-dock-fallback-drop-wrap")
    .pl(offsetX)
    .pt(offsetY)
    .child(
      div()
        .id("arbor-dock-fallback-drop-canvas")
        .relative()
        .w(rect.width)
        .h(rect.height)
        .rounded(RADIUS.lg)
        .bg(hexAlpha(theme.background, "b2"))
        .children(
          zones.map((tile) => {
            const fill = tile.disabled
              ? hexAlpha(theme.foreground, "06")
              : tile.active
                ? hexAlpha(theme.accent, "2c")
                : hexAlpha(theme.foreground, "0f");
            const labelText =
              tile.disabled && tile.active
                ? (preview.disabledReason || t(locale, "drag.disabled.sameWorkspace"))
                : tile.label;
            return div()
              .id(`arbor-dock-fallback-drop-zone-${tile.zone}`)
              .absolute()
              .left(tile.x)
              .top(tile.y)
              .w(tile.width)
              .h(tile.height)
              .px(SPACE.s2)
              .rounded(RADIUS.md)
              .overflow_hidden()
              .flex()
              .items_center()
              .justify_center()
              .bg(fill)
              .child(
                div()
                  .min_w(0)
                  .truncate()
                  .when(tile.disabled, (el) => el.text_size(TYPE.sm).text_color(disabledInk(theme)))
                  .when(!tile.disabled && tile.active, (el) =>
                    el.text_size(TYPE.md).font_semibold().text_color(theme.foreground),
                  )
                  .when(!tile.disabled && !tile.active, (el) =>
                    el.text_size(TYPE.sm).font_medium().text_color(theme.muted),
                  )
                  .child(labelText),
              );
          }),
        ),
    );
}

function windowButton(t, id, content, action) {
  return div()
    .id(id)
    .size(26)
    .flex_none()
    .flex()
    .items_center()
    .justify_center()
    .rounded(RADIUS.md)
    .cursor_pointer()
    .text_color(t.dim)
    .hover((s) => s.bg(t.hover).text_color(t.foreground))
    .on_mouse_down("left", stop)
    .on_mouse_down("right", stop)
    .on_click(action)
    .child(content);
}

export function renderDockRightControls(t, vm, isMultiRow, controller, { onSizeChange = null } = {}) {
  const panelButton = (btn) =>
    h_flex()
      .id(`arbor-panel-${btn.id}`)
      .h(26)
      .px(SPACE.s4)
      .gap(SPACE.s2)
      .flex_none()
      .items_center()
      .rounded(RADIUS.md)
      .cursor_pointer()
      .text_size(TYPE.md)
      .bg(btn.active ? t.selected : t.chrome)
      .text_color(btn.active ? t.foreground : t.muted)
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_mouse_down("left", stop)
      .on_mouse_down("right", stop)
      .on_click(() => controller.togglePanel(btn.id, { layout: herdr.layout() }))
      .child(svg(btn.icon).size(14).flex_none())
      .child(btn.label)
      .when(btn.hasChanges, (el) =>
        el
          .child(div().size(5).rounded(RADIUS.pill).flex_none().bg(t.accent))
          .child(
            div()
              .flex_none()
              .text_size(TYPE.xs)
              .text_color(btn.active ? t.foreground : t.dim)
              .child(String(btn.changedCount)),
          ),
      );

  const wb = vm.windowButtons;
  const isWin = wb.platform === "windows";
  return h_flex()
    .id("arbor-dock-controls")
    .flex_none()
    .gap(SPACE.s3)
    .items_center()
    .when(Boolean(onSizeChange), (el) => el.on_size_change((sz, cx) => onSizeChange(sz, cx)))
    .children(vm.panelButtons.map(panelButton))
    .when(wb.show, (el) =>
      el
        .child(
          windowButton(
            t,
            "arbor-win-min",
            isWin ? svg("mods/tabs/win-min.svg").size(16) : svg("mods/workspace-chrome/minus.svg").size(13),
            () => controller.windowAction("minimize"),
          ),
        )
        .child(
          windowButton(
            t,
            "arbor-win-max",
            isWin
              ? svg(`mods/tabs/${wb.maximized ? "win-restore" : "win-max"}.svg`).size(16)
              : svg("mods/workspace-chrome/square.svg").size(12),
            () => controller.windowAction("maximize"),
          ),
        )
        .child(
          windowButton(
            t,
            "arbor-win-close",
            isWin ? svg("mods/tabs/win-close.svg").size(16) : svg("mods/pane/close.svg").size(13),
            () => controller.windowAction("close"),
          ),
        ),
    );
}
