// GPUI view adapter for Arbor Sidebar drags. The Drag Runtime (`core/pane-drag.js`) owns the
// gesture (>=5px travel, Escape/right-click cancel, hit-testing, commit or handoff); this file
// registers the tree's bounds, forwards pointer events, and keeps click-vs-drag disambiguation.
// A drag that carries `pin` (see sidebar-pin-drag.js) can also land on a sibling row to reorder,
// pin, or unpin; rows with no cross-region source (Branch Groups) drag for that alone.

import * as herdr from "herdr";
import { createDragRuntime } from "./core/pane-drag.js";
import { clearStalePinTarget, commitPinDrop } from "./sidebar-pin-drag.js";

const SUPPRESSED_CLICK_MS = 400;

function isTodoTargetArmed(view) {
  const preview = readSidebarTodoPreview(view);
  return Boolean(preview.addTarget.armed || preview.removeTarget.armed);
}

function applySidebarTodoCommit(view, commit, cx) {
  const action = commit?.resolved?.action ?? null;
  const source = commit?.source ?? null;
  if (!view?.controller || !source?.tabId) return false;
  if (action === "todo-add") {
    view.controller.addToTodo(source, view.snapshot?.() ?? {});
    view.scheduleFlush?.(cx);
    cx?.notify?.();
    return true;
  }
  if (action === "todo-remove") {
    view.controller.removeFromTodo(source);
    view.scheduleFlush?.(cx);
    cx?.notify?.();
    return true;
  }
  return false;
}

export function initSidebarDrag(view, cx) {
  view.suppressedClick = null;
  view.cancelledUntilMouseUp = null;
  view.dragFocus = null;
  view.pinDropTarget = null;
  // Overlay copies (switcher, archive confirm) never drag and must not touch sidebar geometry.
  // The runtime reads the pane header reveal through the sidebar's Canopy Store copy (ADR 0019).
  view.dragRuntime = view.overlayMode
    ? null
    : createDragRuntime({ region: "sidebar", herdr, canopy: view.controller?.canopy ?? null });
  ensureSidebarDragRuntime(view, cx);
}

export function ensureSidebarDragRuntime(view, cx) {
  if (view.closed || view.overlayMode || herdr.checking?.() || !herdr.window()) return;
  if (!view.dragFocus && cx?.focus_handle) {
    view.dragFocus = cx.focus_handle();
  }
}

export function recordSidebarRootBounds(view, bounds) {
  if (!view || view.closed || herdr.checking?.() || !herdr.window()) return;
  if (!bounds || typeof bounds !== "object") return;
  view.dragRuntime?.geometry({ bounds });
}

export function recordSidebarTreeBounds(view, bounds) {
  if (!view || view.closed || herdr.checking?.() || !herdr.window()) return;
  if (!bounds || typeof bounds !== "object") return;
  view.dragRuntime?.geometry({ treeBounds: bounds, todoVisible: Boolean(view.todoSurfaceVisible) });
  if (!view.dragRuntime?.geometry?.()) {
    view.dragRuntime?.geometry({ bounds });
  }
}

export function recordSidebarTodoBounds(view, bounds) {
  if (!view || view.closed || herdr.checking?.() || !herdr.window()) return;
  if (bounds !== null && (!bounds || typeof bounds !== "object")) return;
  view.dragRuntime?.geometry({ todoBounds: bounds });
}

export function clearSidebarTreeBounds(view) {
  view?.dragRuntime?.geometry({ clear: true });
}

export function consumeSidebarDragHandoff(view, cx) {
  if (!view || view.closed || view.overlayMode) return false;
  return Boolean(
    view.dragRuntime?.consumeHandoff(cx, (commit, timerCx) =>
      applySidebarTodoCommit(view, commit, timerCx),
    ),
  );
}

export function readSidebarTodoPreview(view, locale) {
  return (
    view?.dragRuntime?.preview({ kind: "todo", locale }) ?? {
      addTarget: { visible: false, armed: false, label: null },
      removeTarget: { visible: false, armed: false, label: null },
    }
  );
}

export function closeSidebarDrag(view) {
  view.pinDropTarget = null;
  view.suppressedClick = null;
  view.cancelledUntilMouseUp = null;
  view.dragRuntime?.dispose();
  try {
    view.dragFocus?.release?.();
  } catch {}
  view.dragFocus = null;
}

export function isSidebarDragActive(view) {
  return Boolean(view?.dragRuntime?.isDragging());
}

export function isSidebarDraggingRow(view, rowKey) {
  return Boolean(
    rowKey && isSidebarDragActive(view) && view.dragRuntime.getState()?.meta?.rowKey === rowKey,
  );
}

export function consumeSuppressedClick(view, rowKey) {
  if (!view?.suppressedClick) return false;
  const { rowKey: suppressedKey, at } = view.suppressedClick;
  if (suppressedKey === rowKey && Date.now() - at < SUPPRESSED_CLICK_MS) {
    view.suppressedClick = null;
    return true;
  }
  if (Date.now() - at >= SUPPRESSED_CLICK_MS) {
    view.suppressedClick = null;
  }
  return false;
}

export function armSidebarDrag(view, rowKey, item, e, cx, pin = null) {
  cx?.stop_propagation?.();
  view.cancelledUntilMouseUp = null;
  view.pinDropTarget = null;
  const runtime = view.dragRuntime;
  if (!runtime) return false;
  ensureSidebarDragRuntime(view, cx);
  const state = runtime.press(e, { item, meta: { rowKey, pin }, localDrag: Boolean(pin) });
  if (!state?.source && !pin) {
    runtime.cancel("not-draggable");
    return false;
  }
  return true;
}

/**
 * Cancel the row drag. A string reason cancels it unconditionally; a GPUI event cancels only an
 * active drag on Escape / right button. Returns true when an active drag was cancelled.
 */
export function cancelSidebarDrag(view, cx = null, reasonOrEvent = "cancel") {
  const res = view.dragRuntime?.cancel(reasonOrEvent);
  if (!res?.cancelled) return false;
  view.pinDropTarget = null;
  if (!res.wasActive) return false;
  const rowKey = res.gesture?.meta?.rowKey;
  if (rowKey) {
    view.suppressedClick = { rowKey, at: Date.now() };
    view.cancelledUntilMouseUp = rowKey;
  }
  cx?.notify?.();
  return true;
}

export function handleSidebarMouseMove(view, e, cx) {
  const runtime = view.dragRuntime;
  if (!runtime?.getState()) return;
  if (e?.pressed_button !== "left") {
    cancelSidebarDrag(view, cx, "button-changed");
    return;
  }
  const step = runtime.move(e);
  if (step?.phase === "started") {
    view.wsClickToken = (view.wsClickToken ?? 0) + 1;
    try {
      view.dragFocus?.focus?.();
    } catch {}
    cx.notify();
    return;
  }
  if (step?.phase !== "dragging") return;
  let cleared = clearStalePinTarget(view, e.position);
  if (isTodoTargetArmed(view) && view.pinDropTarget) {
    view.pinDropTarget = null;
    cleared = true;
  }
  if (cleared || step.changed) cx.notify();
}

export function handleSidebarMouseUp(view, e, cx) {
  if (view.cancelledUntilMouseUp) {
    view.suppressedClick = { rowKey: view.cancelledUntilMouseUp, at: Date.now() };
    view.cancelledUntilMouseUp = null;
  }
  const runtime = view.dragRuntime;
  if (!runtime?.getState()) return;
  if (isTodoTargetArmed(view)) {
    view.pinDropTarget = null;
  }
  // A pin drop on a sibling row (or a pin-only drag) is local; otherwise the runtime commits:
  // a tear-off or To-Do drop runs here, any other target is handed to the dock.
  const res = runtime.release(e, {
    cx,
    localDrop: (state) => commitPinDrop(view, state.meta, e?.position) || !state.source,
    onSidebarCommit: (commit, commitCx) => applySidebarTodoCommit(view, commit, commitCx),
  });
  view.pinDropTarget = null;
  if (!res.gesture?.active) return;
  view.suppressedClick = { rowKey: res.gesture.meta?.rowKey, at: Date.now() };
  if (res.outcome === "local") view.scheduleFlush?.(cx);
  cx.notify();
}

export function attachSidebarRowDrag(el, view, rowKey, item, onClick, options = {}) {
  const onRightDown = typeof options?.onRightDown === "function" ? options.onRightDown : null;
  const disabled = Boolean(options?.disabled);
  const pin = options?.pin ?? null;
  return el
    .when(!disabled && isSidebarDraggingRow(view, rowKey), (row) => row.opacity(0.5))
    .on_mouse_down("left", (e, downCx) => {
      if (disabled) {
        downCx.stop_propagation();
        return;
      }
      armSidebarDrag(view, rowKey, item, e, downCx, pin);
    })
    .on_mouse_down("right", (e, rightCx) => {
      rightCx.stop_propagation();
      if (isSidebarDragActive(view)) {
        cancelSidebarDrag(view, rightCx, "right-click");
        return;
      }
      if (onRightDown) onRightDown(e, rightCx);
    })
    .on_click((e, clickCx) => {
      clickCx.stop_propagation();
      if (consumeSuppressedClick(view, rowKey)) return;
      onClick(e, clickCx);
    });
}

export function attachSidebarDragListeners(rootEl, view) {
  return rootEl
    .when(Boolean(view.dragFocus), (el) => el.track_focus(view.dragFocus))
    .on_key_down((e, keyCx) => {
      if (cancelSidebarDrag(view, keyCx, e)) keyCx.stop_propagation();
    })
    .on_mouse_down("right", (e, rightCx) => {
      if (cancelSidebarDrag(view, rightCx, e)) rightCx.stop_propagation();
    })
    .on_mouse_down_out((e, outCx) => cancelSidebarDrag(view, outCx, e))
    .on_window_mouse_move((e, moveCx) => handleSidebarMouseMove(view, e, moveCx))
    .on_window_mouse_up("left", (e, upCx) => handleSidebarMouseUp(view, e, upCx));
}
