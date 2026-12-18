// Test driver for the Drag Runtime (`core/pane-drag.js`): plays one pointer gesture through the
// real public interface, the way the mods do. The source's region runtime gets press / move /
// release; a handed-off drop is then consumed by a dock runtime on the same fake host, so every
// cross-region drop runs the real `herdr-works.arbor.dragCommit` protocol end to end.
//
// `beginDrag(source, start)` / `updatePointer(pos)` / `commitDrop()` take logical px (the driver
// multiplies by `settings().zoom` to make window-px events). The first `updatePointer` must
// travel at least the 5px threshold from `start`, like a real drag.

import { DRAG_COMMIT_KEY, createDragRuntime } from "../../mods/arbor-pane/core/pane-drag.js";

/** A fake GPUI `cx` whose timers fire at once and whose spawned task promise is kept. */
export function createFakeCx(sleep = async () => {}) {
  const cx = {
    notified: 0,
    spawned: [],
    notify() {
      cx.notified += 1;
    },
    sleep,
    spawn(fn) {
      const task = Promise.resolve().then(() => fn(cx));
      cx.spawned.push(task);
      return task;
    },
    timer: {
      after(_ms, fn) {
        fn(cx);
      },
    },
  };
  return cx;
}

/** A VM root whose ambient `window.viewport_size()` reports the fake host's viewport. */
export function ambientRoot(host) {
  return { window: { viewport_size: () => host.viewportSize?.() ?? null } };
}

const DOCK_NODE = { id: "driver-dock", content: { mod: "arbor-dock" } };

/** Mount the Focus Dock (the Drop Executor) in a fake layout that lacks it, as `floating`. */
function withDock(layout) {
  if (!layout || typeof layout !== "object") return { floating: [DOCK_NODE] };
  if (JSON.stringify(layout).includes('"arbor-dock"')) return layout;
  return { ...layout, floating: [...(layout.floating ?? []), DOCK_NODE] };
}

/**
 * A herdr port over a plain test host: live window, never checking, focus overridable, and the
 * Focus Dock mounted unless `{ dockMounted: false }`.
 */
export function livePort(host, focusOverride = { value: null }, dockMounted = true) {
  return new Proxy(host, {
    get(target, prop) {
      if (prop === "window") return target.window ?? (() => ({ visible: true }));
      if (prop === "checking") return target.checking ?? (() => false);
      if (prop === "layout" && dockMounted) return () => withDock(target.layout?.());
      if (prop === "focused" && focusOverride.value) {
        const f = focusOverride.value;
        return () => ({ pane: f.paneId ?? null, tab: f.tabId ?? null, space: f.spaceId ?? null });
      }
      return target[prop];
    },
  });
}

/**
 * A Pin Store port wired to the legacy test-host hooks (`onPinAtSlot`, `onMergeComplete`), so
 * older fixtures observe the dock's pin ops without mounting a dock controller.
 */
function pinsPortFor(host) {
  if (typeof host.onPinAtSlot !== "function" && typeof host.onMergeComplete !== "function") return null;
  return {
    apply(op) {
      if (op.type === "pin") return host.onPinAtSlot?.(op.item, op.slot);
      if (op.type === "reconcileMerge") {
        const t = op.target ?? {};
        return host.onMergeComplete?.({
          sourceTabId: op.sourceTabId,
          targetTabId: t.tabId,
          targetSpaceId: t.spaceId,
          targetPaneId: t.paneId,
          targetWorkspaceKey: t.workspaceKey,
          targetAddress: t.address,
          targetTitle: t.title,
        });
      }
      return null;
    },
  };
}

export function createDragDriver(
  host,
  {
    geometryRegistry = null,
    root = ambientRoot(host),
    now = undefined,
    dockMounted = true,
    pins = pinsPortFor(host),
    canopy = null,
  } = {},
) {
  const focusOverride = { value: null };
  const port = livePort(host, focusOverride, dockMounted);
  const sleep = async (ms) => {
    if (typeof host.sleep === "function") await host.sleep(ms);
  };
  const runtimes = new Map();
  let current = null;
  let last = null;

  function runtimeFor(region) {
    if (!runtimes.has(region)) {
      runtimes.set(
        region,
        createDragRuntime({
          region,
          herdr: port,
          root,
          now,
          geometryRegistry,
          pins: region === "dock" ? pins : undefined,
          canopy,
        }),
      );
    }
    return runtimes.get(region);
  }

  function windowPx(pos) {
    const z = Number(host.settings?.()?.zoom) > 0 ? Number(host.settings().zoom) : 1;
    return pos ? { x: pos.x * z, y: pos.y * z } : null;
  }

  function windowRect(rect) {
    const z = Number(host.settings?.()?.zoom) > 0 ? Number(host.settings().zoom) : 1;
    return rect
      ? { x: rect.x * z, y: rect.y * z, width: rect.width * z, height: rect.height * z }
      : undefined;
  }

  async function runSpawned(cx) {
    const results = await Promise.all(cx.spawned);
    return results.at(-1) ?? { outcome: "cancelled", reason: "not-run" };
  }

  const driver = {
    /** The last `herdr-works.arbor.dragCommit` payload a handed-off drop wrote, before the dock consumed it. */
    lastHandoff: null,
    runtime: runtimeFor,

    /**
     * Publish the Focus Dock's geometry the way the dock view does: window-px `bounds` (logical
     * here, scaled by the driver) and the logical `layout` from its dock layout's `exportLayout`.
     */
    publishDock({ bounds, layout }) {
      return runtimeFor("dock").geometry({ bounds: windowRect(bounds), layout, publish: true });
    },

    /**
     * Press on a source and remember it. A dock pill (`origin: "dock"`) presses like the dock
     * view: a local drag carrying the adapter's `meta`, so in-dock drops can apply.
     */
    beginDrag(source, startPos, { preFocus = null, sourceBounds = null, meta = null } = {}) {
      const region = ["pane", "sidebar", "dock"].includes(source?.origin) ? source.origin : "sidebar";
      current?.cancel("re-press");
      current = runtimeFor(region);
      last = startPos;
      focusOverride.value = preFocus;
      try {
        const state = current.press(
          { position: windowPx(startPos), bounds: windowRect(sourceBounds) },
          region === "dock" ? { source, meta, localDrag: true } : { source },
        );
        return Boolean(state?.source);
      } finally {
        focusOverride.value = null;
      }
    },

    updatePointer(pos) {
      if (!current) return null;
      last = pos;
      const step = current.move({ position: windowPx(pos), pressed_button: "left" });
      return step?.resolved ?? null;
    },

    /**
     * Release at the last pointer. `localDrop` is the dock adapter's in-dock drop hook (it gets
     * the runtime state and returns true when it applied the drop).
     */
    async commitDrop({ localDrop = null } = {}) {
      if (!current) return { outcome: "cancelled" };
      const runtime = current;
      current = null;
      const res = runtime.release({ position: windowPx(last) }, { cx: createFakeCx(sleep), localDrop });
      if (res.outcome === "local") return { outcome: "local", gesture: res.gesture };
      if (res.outcome === "executing") return res.done;
      if (res.outcome !== "handed-off") return { outcome: "cancelled", reason: res.reason ?? res.outcome };
      const commit = host.shared?.(DRAG_COMMIT_KEY);
      driver.lastHandoff = commit ?? null;
      const cx = createFakeCx(sleep);
      if (!runtimeFor("dock").consumeHandoff(cx)) {
        return { outcome: "cancelled", reason: "stale-commit", commit };
      }
      return runSpawned(cx);
    },

    cancelDrag(reason = "cancel") {
      const res = current?.cancel(reason) ?? { cancelled: false };
      current = null;
      return { outcome: "cancelled", cancelled: res.cancelled };
    },

    /** A key-down or right-button event while dragging (Escape / right click cancel it). */
    pressKey(event) {
      const res = current?.cancel(event, { armed: true }) ?? { cancelled: false };
      if (res.cancelled) current = null;
      return res;
    },

    isDragging: () => Boolean(current?.isDragging()),
    getState: () => current?.getState() ?? null,

    /** Run a resolved drop on the dock (Drop Executor) side, as a consumed handoff would. */
    async executeResolvedDrop(source, resolved, { preFocus = null } = {}) {
      host.setShared?.(DRAG_COMMIT_KEY, {
        commitId: `driver-${Date.now()}-${Math.random()}`,
        issuedAt: typeof now === "function" ? now() : Date.now(),
        source,
        resolved,
        preFocus,
      });
      const cx = createFakeCx(sleep);
      if (!runtimeFor("dock").consumeHandoff(cx)) return { outcome: "cancelled", reason: "stale-commit" };
      return runSpawned(cx);
    },
  };
  return driver;
}
