// Drag Runtime (see arbor/GLOSSARY.md): the GPUI-free module that owns one cross-region drag
// gesture end to end. Its public interface is `createDragRuntime({ region, herdr })`; everything
// else here (2D pane-geometry registry, 4-way edge (25%) + center (50%x50%) hit-tester, drop
// previews, and the async park -> unzoom -> focus -> keep -> swap Drop Engine) is internal.
// Mirrored byte-for-byte in arbor-pane/core/pane-drag.js, arbor-dock/core/pane-drag.js,
// and arbor-sidebar/core/pane-drag.js.

import { DEFAULT_LOCALE, normalizeLocale, readSharedLocale, t } from "./i18n.js";
import { buildPeekOverlaySpec } from "./peek-spec.js";
import { DROP_EXECUTOR_MOD, SIDEBAR_EXECUTOR_MOD, headerDragsPanes, showsMod } from "./layout-mounts.js";
import { hasTodoEntry } from "./todo-membership.js";
import { readViewportSize } from "./viewport.js";

export const DRAG_SHARED_KEY = "herdr-works.arbor.drag";
export const DRAG_COMMIT_KEY = "herdr-works.arbor.dragCommit";
const DOCK_GEOMETRY_KEY = "herdr-works.arbor.dockGeometry";
const PANE_GEOMETRY_KEY = "herdr-works.arbor.paneGeometry";
const SIDEBAR_GEOMETRY_KEY = "herdr-works.arbor.sidebarGeometry";
const DRAG_GEOMETRY_SYMBOL = Symbol.for("herdr-works.arbor.dragGeometry");
const PANE_DRAG_THRESHOLD_PX = 5;
const EDGE_BAND_RATIO = 0.25;
const ZONE_GUIDE_INSET_PX = 6;
const ZONE_GUIDE_GAP_PX = 4;

const DOCK_CONTEXT_KEY = "herdr-works.arbor.dockContext";
const REGISTRY_SHARED_KEY = "herdr-works.arbor.registry";
const DEFAULT_POLL_MS = 25;
const DEFAULT_PARK_TIMEOUT_MS = 1500;
const DEFAULT_KEEP_TIMEOUT_MS = 1500;
const DEFAULT_FOCUS_TIMEOUT_MS = 300;
const OVERLAP_TOLERANCE_PX = 4;
const EMPTY_PIN_LANDING_MAX_PX = 120;
const TODO_STRIP_FALLBACK_HEIGHT_PX = 38;
const SIDEBAR_TODO_ACTIONS = new Set(["todo-add", "todo-remove"]);

const ZONE_LABEL_KEYS = Object.freeze({
  left: "drag.zone.left",
  right: "drag.zone.right",
  top: "drag.zone.top",
  bottom: "drag.zone.bottom",
  down: "drag.zone.down",
});

const ACTION_LABEL_KEYS = Object.freeze({
  "split-left": "drag.action.splitLeft",
  "split-right": "drag.action.splitRight",
  "split-top": "drag.action.splitTop",
  "split-bottom": "drag.action.splitBottom",
  "switch-session": "drag.action.switchSession",
  "swap-pane": "drag.action.swapPane",
  "peek-window": "drag.action.peekWindow",
  "promote-child": "drag.action.promoteSession",
  "detach-pin": "drag.action.detachPin",
  "detach-recent": "drag.action.detachRecent",
  "detach-sidebar": "drag.action.detachRecent",
  "pin-item": "drag.action.pinSession",
  "todo-add": "drag.action.todoAdd",
  "todo-remove": "drag.action.todoRemove",
});

function zoneLabel(zone, locale = DEFAULT_LOCALE) {
  const key = ZONE_LABEL_KEYS[zone];
  return key ? t(locale, key) : null;
}

function actionLabel(action, locale = DEFAULT_LOCALE, sourceKind = null) {
  if (action === "pin-item" && sourceKind === "workspace") {
    return t(locale, "drag.action.pinWorkspace");
  }
  if (action === "detach-pin" && sourceKind === "child-terminal") {
    return t(locale, "drag.action.promotePin");
  }
  if (action === "detach-recent" && sourceKind === "child-terminal") {
    return t(locale, "drag.action.promoteSession");
  }
  const key = ACTION_LABEL_KEYS[action];
  return key ? t(locale, key) : null;
}

function disabledReasonLabel(code, locale = DEFAULT_LOCALE) {
  if (code === "same-machine") return t(locale, "drag.disabled.sameMachine");
  if (code === "same-workspace") return t(locale, "drag.disabled.sameWorkspace");
  return null;
}

function validZoom(zoom) {
  return Number.isFinite(zoom) && zoom > 0 ? zoom : 1;
}

function normalizeFolder(raw) {
  if (!raw || typeof raw !== "string") return "";
  const cleaned = raw.trim().replace(/\\/g, "/").replace(/\/+/g, "/");
  return cleaned.length > 1 && cleaned.endsWith("/") ? cleaned.slice(0, -1) : cleaned;
}

function roundPx(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

function normalizeRect(rect, zoom = 1) {
  if (!rect || typeof rect !== "object") return null;
  const scale = validZoom(zoom);
  const x = Number(rect.x);
  const y = Number(rect.y);
  const width = Number(rect.width);
  const height = Number(rect.height);
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(width) || !Number.isFinite(height)) {
    return null;
  }
  if (width <= 0 || height <= 0) return null;
  return {
    x: roundPx(x / scale),
    y: roundPx(y / scale),
    width: roundPx(width / scale),
    height: roundPx(height / scale),
  };
}

function findLayoutNode(node, id) {
  if (!node || typeof node !== "object") return null;
  if (node.id === id) return node;
  for (const child of node.children ?? []) {
    const found = findLayoutNode(child, id);
    if (found) return found;
  }
  return null;
}

function findPaneConfig(layout) {
  const main = findLayoutNode(layout, "main");
  if (main?.content?.pane) return main.content.pane;
  function walk(node) {
    if (!node || typeof node !== "object" || node.hidden) return null;
    if (node.content?.tab && node.content.pane) return node.content.pane;
    for (const child of node.children ?? []) {
      const found = walk(child);
      if (found) return found;
    }
    return null;
  }
  return walk(layout);
}

function pointerTravelPx(startPos, endPos) {
  if (!startPos || !endPos) return 0;
  const dx = (Number(endPos.x) || 0) - (Number(startPos.x) || 0);
  const dy = (Number(endPos.y) || 0) - (Number(startPos.y) || 0);
  return Math.hypot(dx, dy);
}

function shouldStartPaneDrag(startPos, currentPos) {
  return pointerTravelPx(startPos, currentPos) >= PANE_DRAG_THRESHOLD_PX;
}

function isPaneClickFocus(startPos, endPos) {
  return pointerTravelPx(startPos, endPos) < PANE_DRAG_THRESHOLD_PX;
}

function isPointInRect(point, rect, pad = 0) {
  if (!point || !rect) return false;
  const px = Number(point.x);
  const py = Number(point.y);
  if (!Number.isFinite(px) || !Number.isFinite(py)) return false;
  return (
    px >= rect.x - pad &&
    px <= rect.x + rect.width + pad &&
    py >= rect.y - pad &&
    py <= rect.y + rect.height + pad
  );
}

function createRectSlot() {
  let rect = null;
  return {
    record(bounds, zoom = 1) {
      if (bounds === null) {
        rect = null;
        return null;
      }
      const norm = normalizeRect(bounds, zoom);
      if (!norm) return null;
      rect = norm;
      return { ...rect };
    },
    get() {
      return rect ? { ...rect } : null;
    },
    clear() {
      rect = null;
    },
  };
}

function createDragGeometryRegistry() {
  const headers = new Map();
  let dockBounds = null;
  let dockLayout = null;
  const sidebarSlot = createRectSlot();
  const todoSlot = createRectSlot();
  const treeSlot = createRectSlot();

  function recordPaneHeader(paneId, bounds, options = {}) {
    if (!paneId) return null;
    const norm = normalizeRect(bounds, options.zoom ?? 1);
    if (!norm) return null;
    const entry = {
      paneId,
      tabId: options.tabId ?? null,
      x: norm.x,
      y: norm.y,
      width: norm.width,
      height: norm.height,
      headerPosition: options.headerPosition === "bottom" ? "bottom" : "top",
    };
    headers.set(paneId, entry);
    return entry;
  }

  function removePaneHeader(paneId) {
    if (!paneId) return false;
    return headers.delete(paneId);
  }

  function getPaneHeaders(tabId = null) {
    const out = new Map();
    for (const [paneId, entry] of headers.entries()) {
      if (tabId && entry.tabId && entry.tabId !== tabId) continue;
      out.set(paneId, { ...entry });
    }
    return out;
  }

  function recordDockBounds(bounds, zoom = 1) {
    const norm = normalizeRect(bounds, zoom);
    if (!norm) return null;
    dockBounds = norm;
    return { ...dockBounds };
  }

  function getDockBounds() {
    return dockBounds ? { ...dockBounds } : null;
  }

  function recordDockLayout(layout) {
    if (!layout || typeof layout !== "object") return null;
    const pillAreaBounds = layout.pillAreaBounds ? normalizeRect(layout.pillAreaBounds, 1) : null;
    const pinnedBounds = Array.isArray(layout.pinnedBounds)
      ? layout.pinnedBounds
          .filter((b) => b && Number.isFinite(b.left) && Number.isFinite(b.right))
          .map((b, idx) => ({
            left: roundPx(b.left),
            right: roundPx(b.right),
            ...(Number.isFinite(b.top) ? { top: roundPx(b.top) } : {}),
            ...(Number.isFinite(b.bottom) ? { bottom: roundPx(b.bottom) } : {}),
            pinIndex: Number.isFinite(b.pinIndex) ? b.pinIndex : idx,
          }))
      : [];
    const dividerBounds =
      layout.dividerBounds &&
      Number.isFinite(layout.dividerBounds.left) &&
      Number.isFinite(layout.dividerBounds.right)
        ? {
            left: roundPx(layout.dividerBounds.left),
            right: roundPx(layout.dividerBounds.right),
            ...(Number.isFinite(layout.dividerBounds.top)
              ? { top: roundPx(layout.dividerBounds.top) }
              : {}),
            ...(Number.isFinite(layout.dividerBounds.bottom)
              ? { bottom: roundPx(layout.dividerBounds.bottom) }
              : {}),
          }
        : null;
    dockLayout = {
      dockMode: layout.dockMode === "multi-row" ? "multi-row" : "single-row",
      pillAreaBounds,
      pinnedBounds,
      dividerX: Number.isFinite(layout.dividerX) ? roundPx(layout.dividerX) : null,
      dividerBounds,
      dividerOffset: Number.isFinite(layout.dividerOffset) ? roundPx(layout.dividerOffset) : null,
      pinnedCount: Number.isFinite(layout.pinnedCount)
        ? Math.max(0, Math.round(layout.pinnedCount))
        : pinnedBounds.length,
      recentCount: Number.isFinite(layout.recentCount)
        ? Math.max(0, Math.round(layout.recentCount))
        : 0,
    };
    return getDockLayout();
  }

  function getDockLayout() {
    if (!dockLayout) return null;
    return {
      ...dockLayout,
      pillAreaBounds: dockLayout.pillAreaBounds ? { ...dockLayout.pillAreaBounds } : null,
      pinnedBounds: dockLayout.pinnedBounds.map((b) => ({ ...b })),
      dividerBounds: dockLayout.dividerBounds ? { ...dockLayout.dividerBounds } : null,
    };
  }

  function clear() {
    headers.clear();
    dockBounds = null;
    dockLayout = null;
    sidebarSlot.clear();
    todoSlot.clear();
    treeSlot.clear();
  }

  return {
    recordPaneHeader,
    removePaneHeader,
    getPaneHeaders,
    recordDockBounds,
    getDockBounds,
    recordDockLayout,
    getDockLayout,
    recordSidebarBounds: sidebarSlot.record,
    getSidebarBounds: sidebarSlot.get,
    recordTodoBounds: todoSlot.record,
    getTodoBounds: todoSlot.get,
    recordTreeBounds: treeSlot.record,
    getTreeBounds: treeSlot.get,
    clear,
  };
}

function acquireDragGeometryRegistry(root = globalThis) {
  const host = root && typeof root === "object" ? root : globalThis;
  const existing = host[DRAG_GEOMETRY_SYMBOL];
  if (
    !existing ||
    typeof existing.recordSidebarBounds !== "function" ||
    typeof existing.getSidebarBounds !== "function" ||
    typeof existing.recordTodoBounds !== "function" ||
    typeof existing.getTodoBounds !== "function" ||
    typeof existing.recordTreeBounds !== "function" ||
    typeof existing.getTreeBounds !== "function"
  ) {
    const next = createDragGeometryRegistry();
    if (existing) {
      const prevDockBounds = existing.getDockBounds?.();
      if (prevDockBounds) next.recordDockBounds(prevDockBounds, 1);
      const prevDockLayout = existing.getDockLayout?.();
      if (prevDockLayout) next.recordDockLayout(prevDockLayout);
      const prevSidebarBounds = existing.getSidebarBounds?.();
      if (prevSidebarBounds) next.recordSidebarBounds(prevSidebarBounds, 1);
      const prevTodoBounds = existing.getTodoBounds?.();
      if (prevTodoBounds) next.recordTodoBounds(prevTodoBounds, 1);
      const prevTreeBounds = existing.getTreeBounds?.();
      if (prevTreeBounds) next.recordTreeBounds(prevTreeBounds, 1);
      const prevHeaders = existing.getPaneHeaders?.();
      if (prevHeaders instanceof Map) {
        for (const [paneId, entry] of prevHeaders.entries()) {
          next.recordPaneHeader(paneId, entry, {
            zoom: 1,
            tabId: entry.tabId,
            headerPosition: entry.headerPosition,
          });
        }
      }
    }
    host[DRAG_GEOMETRY_SYMBOL] = next;
  }
  return host[DRAG_GEOMETRY_SYMBOL];
}

function roundRectInt(rect) {
  if (!rect || typeof rect !== "object") return null;
  const x = Math.round(Number(rect.x));
  const y = Math.round(Number(rect.y));
  const width = Math.round(Number(rect.width));
  const height = Math.round(Number(rect.height));
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(width) || !Number.isFinite(height)) {
    return null;
  }
  if (width <= 0 || height <= 0) return null;
  return { x, y, width, height };
}

function roundDockLayoutInt(layout) {
  if (!layout || typeof layout !== "object") return null;
  const pillAreaBounds = roundRectInt(layout.pillAreaBounds);
  const pinnedBounds = Array.isArray(layout.pinnedBounds)
    ? layout.pinnedBounds
        .filter((b) => b && Number.isFinite(b.left) && Number.isFinite(b.right))
        .map((b, idx) => ({
          left: Math.round(Number(b.left)),
          right: Math.round(Number(b.right)),
          ...(Number.isFinite(b.top) ? { top: Math.round(Number(b.top)) } : {}),
          ...(Number.isFinite(b.bottom) ? { bottom: Math.round(Number(b.bottom)) } : {}),
          pinIndex: Number.isFinite(b.pinIndex) ? Math.round(Number(b.pinIndex)) : idx,
        }))
    : [];
  const dividerBounds =
    layout.dividerBounds &&
    Number.isFinite(layout.dividerBounds.left) &&
    Number.isFinite(layout.dividerBounds.right)
      ? {
          left: Math.round(Number(layout.dividerBounds.left)),
          right: Math.round(Number(layout.dividerBounds.right)),
          ...(Number.isFinite(layout.dividerBounds.top)
            ? { top: Math.round(Number(layout.dividerBounds.top)) }
            : {}),
          ...(Number.isFinite(layout.dividerBounds.bottom)
            ? { bottom: Math.round(Number(layout.dividerBounds.bottom)) }
            : {}),
        }
      : null;
  return {
    dockMode: layout.dockMode === "multi-row" ? "multi-row" : "single-row",
    pillAreaBounds,
    pinnedBounds,
    dividerX: Number.isFinite(layout.dividerX) ? Math.round(Number(layout.dividerX)) : null,
    dividerBounds,
    dividerOffset: Number.isFinite(layout.dividerOffset) ? Number(layout.dividerOffset) : null,
    pinnedCount: Number.isFinite(layout.pinnedCount)
      ? Math.max(0, Math.round(Number(layout.pinnedCount)))
      : pinnedBounds.length,
    recentCount: Number.isFinite(layout.recentCount)
      ? Math.max(0, Math.round(Number(layout.recentCount)))
      : 0,
  };
}

function publishDockGeometryShared(host, dockBounds, dockLayout, prevJson = null) {
  if (!host || typeof host.setShared !== "function") {
    return { changed: false, json: prevJson };
  }
  const roundedBounds = roundRectInt(dockBounds);
  const roundedLayout = roundDockLayoutInt(dockLayout);
  const nextPayload =
    roundedBounds || roundedLayout
      ? { dockBounds: roundedBounds, dockLayout: roundedLayout }
      : null;
  const serialized = JSON.stringify(nextPayload);
  const baseline =
    typeof prevJson === "string"
      ? prevJson
      : JSON.stringify(host.shared?.(DOCK_GEOMETRY_KEY) ?? null);
  if (serialized === baseline) {
    return { changed: false, json: serialized };
  }
  host.setShared(DOCK_GEOMETRY_KEY, nextPayload);
  return { changed: true, json: serialized };
}

function publishSidebarGeometryShared(
  host,
  sidebarBounds,
  prevJson = null,
  { todoBounds = null, treeBounds = null } = {},
) {
  if (!host || typeof host.setShared !== "function") {
    return { changed: false, json: prevJson };
  }
  const roundedBounds = roundRectInt(sidebarBounds);
  const roundedTodo = roundRectInt(todoBounds);
  const roundedTree = roundRectInt(treeBounds);
  const nextPayload =
    roundedBounds || roundedTodo || roundedTree
      ? {
          ...(roundedBounds ? { sidebarBounds: roundedBounds } : {}),
          ...(roundedTodo ? { todoBounds: roundedTodo } : {}),
          ...(roundedTree ? { treeBounds: roundedTree } : {}),
        }
      : null;
  const serialized = JSON.stringify(nextPayload);
  const baseline =
    typeof prevJson === "string"
      ? prevJson
      : JSON.stringify(host.shared?.(SIDEBAR_GEOMETRY_KEY) ?? null);
  if (serialized === baseline) {
    return { changed: false, json: serialized };
  }
  host.setShared(SIDEBAR_GEOMETRY_KEY, nextPayload);
  return { changed: true, json: serialized };
}

function publishPaneGeometryShared(
  host,
  registry,
  { activeTabId = null, livePaneIds = null, removePaneId = null } = {},
) {
  if (!host || typeof host.setShared !== "function") return false;
  const prev = host.shared?.(PANE_GEOMETRY_KEY) ?? null;
  const merged = new Map();

  const liveSet =
    livePaneIds instanceof Set
      ? livePaneIds
      : Array.isArray(livePaneIds)
        ? new Set(livePaneIds)
        : null;

  if (prev && typeof prev === "object" && prev.headers && typeof prev.headers === "object") {
    for (const [pid, raw] of Object.entries(prev.headers)) {
      if (!raw || typeof raw !== "object") continue;
      const paneId = raw.paneId || pid;
      if (removePaneId && paneId === removePaneId) continue;
      if (activeTabId && raw.tabId && raw.tabId !== activeTabId) continue;
      if (liveSet && !liveSet.has(paneId)) continue;
      const rounded = roundRectInt(raw);
      if (!rounded) continue;
      merged.set(paneId, {
        paneId,
        tabId: raw.tabId ?? activeTabId ?? null,
        ...rounded,
        headerPosition: raw.headerPosition === "bottom" ? "bottom" : "top",
      });
    }
  }

  if (registry?.getPaneHeaders) {
    for (const [paneId, entry] of registry.getPaneHeaders(activeTabId).entries()) {
      if (removePaneId && paneId === removePaneId) continue;
      if (liveSet && !liveSet.has(paneId)) continue;
      const rounded = roundRectInt(entry);
      if (!rounded) continue;
      merged.set(paneId, {
        paneId,
        tabId: entry.tabId ?? activeTabId ?? null,
        ...rounded,
        headerPosition: entry.headerPosition === "bottom" ? "bottom" : "top",
      });
    }
  }

  const sortedIds = [...merged.keys()].sort();
  let nextPayload = null;
  if (sortedIds.length > 0) {
    const headers = {};
    for (const pid of sortedIds) {
      headers[pid] = merged.get(pid);
    }
    nextPayload = { tabId: activeTabId ?? null, headers };
  }

  const prevJson = JSON.stringify(prev ?? null);
  const nextJson = JSON.stringify(nextPayload);
  if (nextJson === prevJson) return false;
  host.setShared(PANE_GEOMETRY_KEY, nextPayload);
  return true;
}

function computeMainWorkAreaBounds({
  layout = null,
  dockBounds = null,
  viewportSize = null,
  zoom = 1,
} = {}) {
  const scale = validZoom(zoom);
  const dividerPx = Number(layout?.divider?.width) || 1;
  const sidebar = findLayoutNode(layout, "sidebar");
  const tabs = findLayoutNode(layout, "tabs");
  const workBody = findLayoutNode(layout, "work-body");
  const panel = findLayoutNode(layout, "panel");
  const status = findLayoutNode(layout, "status");

  const pad = Number.isFinite(Number(workBody?.padding)) ? Number(workBody.padding) : 8;
  const workGap = Number.isFinite(Number(workBody?.gap)) ? Number(workBody.gap) : 8;
  const panelVisible = Boolean(panel && !panel.hidden);
  const panelWidth = panelVisible ? (Number(panel?.size?.px) || 368) + workGap : 0;
  const statusVisible = Boolean(status && !status.hidden);
  const statusHeight = statusVisible ? (Number(status?.size?.px) || 28) + dividerPx : 0;

  let workLeft;
  let workTop;
  let workWidth;

  if (dockBounds && dockBounds.width > 0 && dockBounds.height > 0) {
    workLeft = dockBounds.x;
    workTop = dockBounds.y + dockBounds.height;
    workWidth = dockBounds.width;
  } else {
    const sidebarVisible = Boolean(sidebar && !sidebar.hidden);
    const sidebarPx = sidebarVisible ? (Number(sidebar?.size?.px) || 272) + dividerPx : 0;
    const tabsPx = Number(tabs?.size?.px) || 42;
    workLeft = sidebarPx;
    workTop = tabsPx;
    const rawWinW = Number(viewportSize?.width) || 0;
    workWidth = rawWinW > 0 ? Math.max(0, rawWinW / scale - sidebarPx) : 0;
  }

  let winHeight = 0;
  const rawVpW = Number(viewportSize?.width) || 0;
  const rawVpH = Number(viewportSize?.height) || 0;
  if (rawVpH > 0) {
    // Auto-detect whether viewportSize is already in logical px or window px using dockRight.
    let vpScale = scale;
    if (dockBounds && rawVpW > 0 && scale !== 1) {
      const dockRight = dockBounds.x + dockBounds.width;
      if (Math.abs(rawVpW - dockRight) < Math.abs(rawVpW / scale - dockRight)) {
        vpScale = 1;
      }
    }
    winHeight = rawVpH / vpScale;
  }

  const x = roundPx(workLeft + pad);
  const y = roundPx(workTop + pad);
  const width = roundPx(Math.max(0, workWidth - pad * 2 - panelWidth));
  const height = roundPx(Math.max(0, winHeight - workTop - statusHeight - pad * 2));

  if (width <= 0 || height <= 0) return null;
  return { x, y, width, height };
}

function horizontalOverlapPx(a, b) {
  const left = Math.max(a.x, b.x);
  const right = Math.min(a.x + a.width, b.x + b.width);
  return Math.max(0, right - left);
}

function reconstructPaneRects({
  panes = [],
  activeTabId = null,
  headerBoundsMap = null,
  mainBounds = null,
  headerPosition = "top",
  paneGap = 8,
  headersHidden = false,
} = {}) {
  const tabPanes = activeTabId ? panes.filter((p) => p && p.tab === activeTabId) : [];
  if (tabPanes.length === 0) {
    return { rects: [], fallback: false };
  }

  const zoomedPane = tabPanes.find((p) => p.zoomed) ?? null;
  const focusedPane = zoomedPane ?? tabPanes.find((p) => p.focused) ?? tabPanes[0];

  const getHeader = (paneId) => {
    if (!headerBoundsMap) return null;
    if (headerBoundsMap instanceof Map) return headerBoundsMap.get(paneId) ?? null;
    return headerBoundsMap[paneId] ?? null;
  };

  // Zoomed pane occupies the entire main work area.
  if (zoomedPane) {
    const hdr = headersHidden ? null : getHeader(zoomedPane.pane);
    const rect = mainBounds
      ? { ...mainBounds }
      : hdr
        ? { x: hdr.x, y: hdr.y, width: hdr.width, height: Math.max(hdr.height, 200) }
        : null;
    if (!rect) return { rects: [], fallback: Boolean(headersHidden || !hdr) };
    return {
      rects: [
        {
          paneId: zoomedPane.pane,
          tabId: activeTabId,
          ...rect,
          headerRect: hdr ? { x: hdr.x, y: hdr.y, width: hdr.width, height: hdr.height } : null,
          fallback: Boolean(headersHidden || !hdr),
        },
      ],
      fallback: Boolean(headersHidden || !hdr),
    };
  }

  const mounted = [];
  if (!headersHidden) {
    for (const p of tabPanes) {
      const hdr = getHeader(p.pane);
      if (hdr && hdr.width > 0 && hdr.height > 0) {
        mounted.push({ pane: p, hdr });
      }
    }
  }

  // Graceful fallback when Canopy pane headers are Hidden (or none mounted).
  if (mounted.length === 0) {
    if (!mainBounds || mainBounds.width <= 0 || mainBounds.height <= 0) {
      return { rects: [], fallback: true };
    }
    return {
      rects: [
        {
          paneId: focusedPane.pane,
          tabId: activeTabId,
          ...mainBounds,
          headerRect: null,
          fallback: true,
        },
      ],
      fallback: true,
    };
  }

  const gap = Number.isFinite(Number(paneGap)) ? Math.max(0, Number(paneGap)) : 8;
  const effectivePos =
    headerPosition === "bottom" || mounted.every((m) => m.hdr.headerPosition === "bottom")
      ? "bottom"
      : "top";

  // Infer outer vertical bounds from mainBounds when present, otherwise from mounted headers.
  const minHeaderTop = Math.min(...mounted.map((m) => m.hdr.y));
  const maxHeaderBottom = Math.max(...mounted.map((m) => m.hdr.y + m.hdr.height));
  const outerTop = mainBounds ? mainBounds.y : minHeaderTop;
  const outerBottom = mainBounds
    ? mainBounds.y + mainBounds.height
    : Math.max(maxHeaderBottom, minHeaderTop + 200);

  const rects = mounted.map(({ pane, hdr }) => {
    let top;
    let bottom;

    if (effectivePos === "bottom") {
      bottom = hdr.y + hdr.height;
      let nearestAbove = outerTop;
      for (const other of mounted) {
        if (other.pane.pane === pane.pane) continue;
        if (horizontalOverlapPx(hdr, other.hdr) <= OVERLAP_TOLERANCE_PX) continue;
        const otherBottom = other.hdr.y + other.hdr.height;
        if (otherBottom < bottom - OVERLAP_TOLERANCE_PX) {
          const candidateTop = otherBottom + gap;
          if (candidateTop > nearestAbove) {
            nearestAbove = candidateTop;
          }
        }
      }
      top = Math.min(nearestAbove, bottom - hdr.height);
    } else {
      top = hdr.y;
      let nearestBelow = outerBottom;
      for (const other of mounted) {
        if (other.pane.pane === pane.pane) continue;
        if (horizontalOverlapPx(hdr, other.hdr) <= OVERLAP_TOLERANCE_PX) continue;
        const otherTop = other.hdr.y;
        if (otherTop > top + OVERLAP_TOLERANCE_PX) {
          const candidateBottom = otherTop - gap;
          if (candidateBottom < nearestBelow) {
            nearestBelow = candidateBottom;
          }
        }
      }
      bottom = Math.max(nearestBelow, top + hdr.height);
    }

    return {
      paneId: pane.pane,
      tabId: activeTabId,
      x: roundPx(hdr.x),
      y: roundPx(top),
      width: roundPx(hdr.width),
      height: roundPx(Math.max(hdr.height, bottom - top)),
      headerRect: {
        x: roundPx(hdr.x),
        y: roundPx(hdr.y),
        width: roundPx(hdr.width),
        height: roundPx(hdr.height),
      },
      fallback: false,
    };
  });

  return { rects, fallback: false };
}

function hitTestPaneZone(rect, point) {
  if (!rect || !point) return null;
  if (rect.width <= 0 || rect.height <= 0) return null;
  if (!isPointInRect(point, rect)) return null;

  const nx = (point.x - rect.x) / rect.width;
  const ny = (point.y - rect.y) / rect.height;

  const minBand = EDGE_BAND_RATIO;
  const maxBand = 1 - EDGE_BAND_RATIO;
  if (ny < minBand) return "top";
  if (ny > maxBand) return "bottom";
  if (nx < minBand) return "left";
  if (nx > maxBand) return "right";
  return "center";
}

function isEligibleCentralDragSource(source) {
  if (!source || typeof source !== "object") return false;
  if (source.kind === "session") {
    const paneCount = Number.isFinite(Number(source.paneCount)) ? Number(source.paneCount) : 1;
    if (paneCount !== 1) return false;
    return Boolean(source.tabId);
  }
  if (source.kind === "pane") {
    return Boolean(source.paneId && source.terminal);
  }
  if (source.kind === "child-terminal") {
    return Boolean(source.terminal);
  }
  return false;
}

function isEligibleDockDragSource(source) {
  if (!source || typeof source !== "object") return false;
  if (source.kind === "pane") {
    const paneCount = Number.isFinite(Number(source.paneCount)) ? Number(source.paneCount) : 1;
    if (paneCount > 1) return Boolean(source.paneId && source.terminal);
    return Boolean(source.tabId);
  }
  if (source.kind === "session") {
    return Boolean(source.tabId);
  }
  if (source.kind === "workspace") {
    return Boolean(source.workspaceKey);
  }
  if (source.kind === "child-terminal") {
    return Boolean(source.terminal);
  }
  return false;
}

function isEligibleDragSource(source) {
  return isEligibleCentralDragSource(source) || isEligibleDockDragSource(source);
}

function buildSidebarDragSource(item) {
  if (!item || typeof item !== "object") return null;

  if (item.kind === "session" || item.kind === "todo-item") {
    const tabId = item.tabId ?? (item.kind === "todo-item" ? item.sessionKey : null);
    if (!tabId) return null;
    const paneCount = Number.isFinite(Number(item.paneCount))
      ? Math.max(1, Number(item.paneCount))
      : 1;
    const todoOrigin = item.kind === "todo-item" || Boolean(item.todoOrigin);
    return {
      kind: "session",
      origin: "sidebar",
      tabId,
      paneId: item.paneId ?? null,
      terminal: item.terminal ?? item.agentAddress ?? item.address ?? null,
      spaceId: item.spaceId ?? null,
      workspaceKey: item.workspaceKey ?? null,
      machine: item.machine ?? null,
      folder: item.folder ?? item.cwd ?? null,
      label: item.title ?? item.label ?? "",
      paneCount,
      pinned: Boolean(item.pinned),
      ...(todoOrigin ? { todoOrigin: true } : {}),
      ...(todoOrigin || item.inTodo ? { inTodo: true } : {}),
    };
  }

  if (item.kind === "split-pane") {
    const terminal = item.terminal ?? item.address ?? null;
    if (!item.paneId || !terminal) return null;
    const paneCount = Number.isFinite(Number(item.paneCount))
      ? Math.max(2, Number(item.paneCount))
      : 2;
    return {
      kind: "pane",
      origin: "sidebar",
      tabId: item.tabId ?? null,
      paneId: item.paneId,
      terminal,
      spaceId: item.spaceId ?? null,
      workspaceKey: item.workspaceKey ?? null,
      machine: item.machine ?? null,
      folder: item.cwd ?? item.folder ?? null,
      label: item.title ?? item.label ?? "",
      paneCount,
    };
  }

  if (item.kind === "child-terminal") {
    const terminal = item.terminal ?? item.address ?? null;
    if (!terminal) return null;
    const mounted = Boolean(item.hasPane && item.paneId);
    return {
      kind: "child-terminal",
      origin: "sidebar",
      tabId: mounted ? (item.tabId ?? null) : null,
      paneId: mounted ? item.paneId : null,
      terminal,
      spaceId: item.spaceId ?? null,
      workspaceKey: item.workspaceKey ?? null,
      machine: item.machine ?? null,
      folder: item.folder ?? item.cwd ?? null,
      label: item.title ?? item.label ?? "",
      paneCount: 1,
    };
  }

  if (item.kind === "workspace") {
    const workspaceKey = item.key ?? item.workspaceKey ?? null;
    if (!workspaceKey) return null;
    return {
      kind: "workspace",
      origin: "sidebar",
      tabId: null,
      paneId: null,
      terminal: null,
      spaceId: item.primarySpaceId ?? item.spaceId ?? null,
      workspaceKey,
      machine: item.machine ?? null,
      folder: item.folder ?? null,
      label: item.name ?? item.label ?? "",
      paneCount: 0,
      dormant: Boolean(item.dormant),
    };
  }

  return null;
}

function canDetachSource(source) {
  if (!source || typeof source !== "object") return false;
  if (source.kind === "child-terminal") return Boolean(source.terminal);
  if (source.kind === "pane") {
    const paneCount = Number.isFinite(Number(source.paneCount)) ? Number(source.paneCount) : 1;
    return paneCount > 1 && Boolean(source.terminal);
  }
  return false;
}

function computePinnedSlotIndex(pointer, pinnedBounds = []) {
  if (pinnedBounds.length === 0) return 0;
  const hasVertical =
    Number.isFinite(pointer.y) &&
    pinnedBounds.every((b) => Number.isFinite(b.top) && Number.isFinite(b.bottom));

  if (hasVertical) {
    let firstOnRow = -1;
    let lastOnRow = -1;
    let minTop = Infinity;
    let maxBottom = -Infinity;
    for (let i = 0; i < pinnedBounds.length; i += 1) {
      const b = pinnedBounds[i];
      if (b.top < minTop) minTop = b.top;
      if (b.bottom > maxBottom) maxBottom = b.bottom;
      if (pointer.y >= b.top - 4 && pointer.y <= b.bottom + 4) {
        if (firstOnRow === -1) firstOnRow = i;
        lastOnRow = i;
      }
    }
    if (firstOnRow !== -1) {
      for (let i = firstOnRow; i <= lastOnRow; i += 1) {
        const b = pinnedBounds[i];
        if (pointer.x < (b.left + b.right) / 2) return i;
      }
      return lastOnRow + 1;
    }
    if (pointer.y < minTop) return 0;
    if (pointer.y > maxBottom) return pinnedBounds.length;
  }

  for (let i = 0; i < pinnedBounds.length; i += 1) {
    const b = pinnedBounds[i];
    if (pointer.x < (b.left + b.right) / 2) return i;
  }
  return pinnedBounds.length;
}

function resolveRawPinSlot(visibleSlot, pinnedBounds = []) {
  if (!Array.isArray(pinnedBounds) || pinnedBounds.length === 0 || visibleSlot <= 0) return 0;
  if (visibleSlot >= pinnedBounds.length) {
    const last = pinnedBounds[pinnedBounds.length - 1];
    return Number.isFinite(last?.pinIndex) ? last.pinIndex + 1 : pinnedBounds.length;
  }
  const entry = pinnedBounds[visibleSlot];
  return Number.isFinite(entry?.pinIndex) ? entry.pinIndex : visibleSlot;
}

function isPointerOnPinnedSide(pointer, dockLayout) {
  const pinnedBounds = dockLayout?.pinnedBounds ?? [];
  const dividerX = dockLayout?.dividerX;
  const dividerBounds = dockLayout?.dividerBounds;
  const hasVertical =
    Number.isFinite(pointer.y) &&
    pinnedBounds.length > 0 &&
    pinnedBounds.every((b) => Number.isFinite(b.top) && Number.isFinite(b.bottom));

  if (pinnedBounds.length === 0) return false;
  const lastBound = pinnedBounds[pinnedBounds.length - 1];

  if (hasVertical && dividerBounds && Number.isFinite(dividerBounds.top) && Number.isFinite(dividerBounds.bottom)) {
    const onEarlierRow = pointer.y < dividerBounds.top - 2;
    const onDividerRow = pointer.y <= dividerBounds.bottom + 4;
    const boundary = Number.isFinite(dividerX) ? dividerX : dividerBounds.left;
    return onEarlierRow || (onDividerRow && pointer.x <= boundary);
  }

  // No divider published: the boundary sits where the dock renders its divider centre, from the
  // divider metrics the dock publishes with its layout (`dividerOffset`).
  const trailing = Number.isFinite(dockLayout?.dividerOffset) ? dockLayout.dividerOffset : 0;
  const boundary = Number.isFinite(dividerX) ? dividerX : lastBound.right + trailing;
  if (hasVertical && Number.isFinite(lastBound.top) && pointer.y < lastBound.top - 2) {
    return true;
  }
  return pointer.x <= boundary;
}

// A dock pill dragged inside the dock: the dock adapter applies the drop itself (pin reorder,
// Recent -> Pinned, Dock Tab reorder), so the hit carries the slot but no runtime action.
function dockLocalHit(dockZone, dropSlot = null, rawDropSlot = null) {
  return { dockZone, dropSlot, rawDropSlot, action: null, label: null };
}

/**
 * The single Pin Slot hit-test: which side of the Pinned Items a pointer is on and the slot it
 * lands in, for drags from every region (dock pills included, `source.origin === "dock"`).
 */
function hitTestDockZone({
  dockLayout = null,
  dockBounds = null,
  pointer = null,
  source = null,
  startPos = null,
  locale = DEFAULT_LOCALE,
} = {}) {
  if (!pointer || !source || !isEligibleDockDragSource(source)) return null;
  const hitBox = dockLayout?.pillAreaBounds ?? dockBounds;
  if (!hitBox || !isPointInRect(pointer, hitBox)) return null;
  const fromDock = source.origin === "dock";

  const detachable = canDetachSource(source);
  const pinnedBounds = dockLayout?.pinnedBounds ?? [];
  const hasPinned = pinnedBounds.length > 0;
  const hasRecent = (dockLayout?.recentCount ?? 0) > 0;
  const pinLabel = actionLabel("pin-item", locale, source.kind);
  const detachPinLabel = actionLabel("detach-pin", locale, source.kind);
  const detachRecentLabel = actionLabel("detach-recent", locale, source.kind);

  if (!hasPinned && fromDock) {
    // Only Recent pills exist: promote one by dragging it left into the empty Pinned landing.
    const landingWidth = Math.min(EMPTY_PIN_LANDING_MAX_PX, Math.max(48, hitBox.width * 0.35));
    const movedLeft = !startPos || pointer.x < startPos.x;
    return pointer.x <= hitBox.x + landingWidth && movedLeft
      ? dockLocalHit("pinned", 0, 0)
      : dockLocalHit("recent");
  }

  if (!hasPinned) {
    if (!detachable) {
      return {
        dockZone: "pinned",
        dropSlot: 0,
        rawDropSlot: 0,
        action: "pin-item",
        label: pinLabel,
      };
    }
    const landingWidth = Math.min(EMPTY_PIN_LANDING_MAX_PX, Math.max(48, hitBox.width * 0.35));
    if (pointer.x <= hitBox.x + landingWidth) {
      return {
        dockZone: "pinned",
        dropSlot: 0,
        rawDropSlot: 0,
        action: "detach-pin",
        label: detachPinLabel,
      };
    }
    return {
      dockZone: "recent",
      dropSlot: null,
      rawDropSlot: null,
      action: "detach-recent",
      label: detachRecentLabel,
    };
  }

  const onPinnedSide = isPointerOnPinnedSide(pointer, dockLayout);
  if (onPinnedSide || (!detachable && !hasRecent)) {
    const dropSlot = computePinnedSlotIndex(pointer, pinnedBounds);
    const rawDropSlot = resolveRawPinSlot(dropSlot, pinnedBounds);
    if (fromDock) return dockLocalHit("pinned", dropSlot, rawDropSlot);
    return {
      dockZone: "pinned",
      dropSlot,
      rawDropSlot,
      action: detachable ? "detach-pin" : "pin-item",
      label: detachable ? detachPinLabel : pinLabel,
    };
  }

  if (fromDock) return dockLocalHit("recent");

  if (detachable) {
    return {
      dockZone: "recent",
      dropSlot: null,
      rawDropSlot: null,
      action: "detach-recent",
      label: detachRecentLabel,
    };
  }

  return null;
}

function isSourceInTodo(source, host = null) {
  if (!source || source.kind !== "session") return false;
  if (source.todoOrigin === true || source.inTodo === true) return true;
  return hasTodoEntry(host?.shared?.(REGISTRY_SHARED_KEY)?.todo, source);
}

function isEligibleTodoAddSource(source, host = null) {
  if (!source || source.kind !== "session" || !source.tabId) return false;
  if (source.origin !== "sidebar" && source.origin !== "dock") return false;
  return !isSourceInTodo(source, host);
}

function isEligibleTodoRemoveSource(source) {
  return Boolean(source && source.kind === "session" && source.tabId && source.todoOrigin === true);
}

function resolveEffectiveTodoDropRect({ todoBounds = null, treeBounds = null } = {}) {
  if (todoBounds) return todoBounds;
  if (!treeBounds) return null;
  const h = Math.min(TODO_STRIP_FALLBACK_HEIGHT_PX, Math.max(1, treeBounds.height));
  return {
    x: treeBounds.x,
    y: treeBounds.y,
    width: treeBounds.width,
    height: h,
  };
}

function resolveEffectiveTodoRemoveRect({ todoBounds = null, treeBounds = null, sidebarBounds = null } = {}) {
  if (treeBounds) return treeBounds;
  if (!todoBounds || !sidebarBounds) return null;
  const top = roundPx(todoBounds.y + todoBounds.height);
  const bottom = roundPx(sidebarBounds.y + sidebarBounds.height);
  if (bottom <= top) return null;
  return {
    x: sidebarBounds.x,
    y: top,
    width: sidebarBounds.width,
    height: roundPx(bottom - top),
  };
}

function hitTestSidebarTodoZone({
  todoBounds = null,
  treeBounds = null,
  sidebarBounds = null,
  pointer = null,
  source = null,
  host = null,
  locale = DEFAULT_LOCALE,
} = {}) {
  if (!pointer || !source) return null;
  if (isEligibleTodoAddSource(source, host)) {
    const dropRect = resolveEffectiveTodoDropRect({ todoBounds, treeBounds });
    if (dropRect && isPointInRect(pointer, dropRect)) {
      return {
        targetRegion: "sidebar",
        targetTabId: source.tabId,
        action: "todo-add",
        label: actionLabel("todo-add", locale, source.kind),
      };
    }
    return null;
  }
  if (isEligibleTodoRemoveSource(source)) {
    const removeRect = resolveEffectiveTodoRemoveRect({ todoBounds, treeBounds, sidebarBounds });
    if (removeRect && isPointInRect(pointer, removeRect) && !(todoBounds && isPointInRect(pointer, todoBounds))) {
      return {
        targetRegion: "sidebar",
        targetTabId: source.tabId,
        action: "todo-remove",
        label: actionLabel("todo-remove", locale, source.kind),
      };
    }
  }
  return null;
}

function hitTestSidebarZone({
  sidebarBounds = null,
  sourceBounds = null,
  pointer = null,
  source = null,
  locale = DEFAULT_LOCALE,
} = {}) {
  if (!pointer || !source || !sidebarBounds) return null;
  if (source.kind !== "pane" || !canDetachSource(source)) return null;
  if (!isPointInRect(pointer, sidebarBounds)) return null;
  if (sourceBounds && isPointInRect(pointer, sourceBounds)) return null;
  return {
    targetRegion: "sidebar",
    action: "detach-sidebar",
    label: actionLabel("detach-sidebar", locale, source.kind),
  };
}

function resolveSidebarDropIndicator(dragState, sessionTabId = null, locale = null) {
  if (!dragState || typeof dragState !== "object") return null;
  if (!dragState.active || dragState.disabled) return null;
  if (dragState.targetRegion !== "sidebar" || dragState.action !== "detach-sidebar") return null;
  const sourceTabId = dragState.source?.tabId ?? dragState.targetTabId ?? null;
  if (sessionTabId && sourceTabId && sessionTabId !== sourceTabId) return null;
  return {
    action: "detach-sidebar",
    label:
      typeof locale === "string" && locale.trim()
        ? actionLabel("detach-sidebar", normalizeLocale(locale), dragState.source?.kind ?? null)
        : dragState.label || actionLabel("detach-sidebar", normalizeLocale(dragState.locale), null),
    sourceTabId,
    sourcePaneId: dragState.source?.paneId ?? null,
    sourceLabel: dragState.source?.label ?? "",
  };
}

function resolveDockDropIndicator(dragState, locale = null) {
  if (!dragState || typeof dragState !== "object") return null;
  if (!dragState.active || dragState.disabled) return null;
  if (dragState.origin === "dock") return null;
  if (dragState.targetRegion !== "dock" || !dragState.action) return null;
  const hasExplicitLocale = typeof locale === "string" && locale.trim().length > 0;
  const effLocale = hasExplicitLocale ? normalizeLocale(locale) : normalizeLocale(dragState.locale);
  const sourceKind = dragState.source?.kind ?? null;
  if (dragState.dockZone === "pinned" && Number.isInteger(dragState.dropSlot)) {
    const label = hasExplicitLocale
      ? actionLabel(dragState.action, effLocale, sourceKind) || dragState.label || ""
      : dragState.label || actionLabel(dragState.action, effLocale, sourceKind) || "";
    return {
      zone: "pinned",
      dropSlot: dragState.dropSlot,
      action: dragState.action,
      label,
    };
  }
  if (dragState.dockZone === "recent" && dragState.action === "detach-recent") {
    const label = hasExplicitLocale
      ? actionLabel("detach-recent", effLocale, sourceKind) || dragState.label || ""
      : dragState.label || actionLabel("detach-recent", effLocale, sourceKind) || "";
    return {
      zone: "recent",
      dropSlot: null,
      action: dragState.action,
      label,
    };
  }
  return null;
}

function isSameWorkspaceForSplit(source, target) {
  if (!source || !target) return false;
  const srcMachine = source.machine ?? null;
  const tgtMachine = target.machine ?? null;
  if (srcMachine !== tgtMachine) return false;

  if (source.spaceId && target.spaceId && source.spaceId === target.spaceId) {
    return true;
  }

  const srcWs = typeof source.workspaceKey === "string" && source.workspaceKey.trim()
    ? source.workspaceKey.trim()
    : null;
  const tgtWs = typeof target.workspaceKey === "string" && target.workspaceKey.trim()
    ? target.workspaceKey.trim()
    : null;
  if (srcWs && tgtWs) {
    return srcWs === tgtWs;
  }

  const srcFolder = normalizeFolder(source.folder);
  const tgtFolder = normalizeFolder(target.folder);
  if (srcFolder && tgtFolder) {
    return srcFolder === tgtFolder;
  }

  return false;
}

function computeDropPreviewBand(zone, width, height) {
  const w = Math.max(0, Math.round(Number(width) || 0));
  const h = Math.max(0, Math.round(Number(height) || 0));
  if (w === 0 || h === 0) return null;
  if (zone === "left") {
    return { x: 0, y: 0, width: Math.round(w * 0.5), height: h };
  }
  if (zone === "right") {
    const left = Math.floor(w * 0.5);
    return { x: left, y: 0, width: w - left, height: h };
  }
  if (zone === "top") {
    return { x: 0, y: 0, width: w, height: Math.round(h * 0.5) };
  }
  if (zone === "bottom" || zone === "down") {
    const top = Math.floor(h * 0.5);
    return { x: 0, y: top, width: w, height: h - top };
  }
  if (zone === "center") {
    return { x: 0, y: 0, width: w, height: h };
  }
  return null;
}

function resolvePaneDropIndicator(dragState, paneId, locale = null) {
  if (!paneId || !dragState || typeof dragState !== "object") return null;
  if (dragState.targetPane !== paneId) return null;
  if (dragState.disabled) return null;
  if (dragState.action === null) return null;

  const zone = dragState.zone;
  if (!zone) return null;
  const hasExplicitLocale = typeof locale === "string" && locale.trim().length > 0;
  const effLocale = hasExplicitLocale ? normalizeLocale(locale) : normalizeLocale(dragState.locale);
  const translated =
    (dragState.action && actionLabel(dragState.action, effLocale, dragState.source?.kind ?? null)) ||
    zoneLabel(zone, effLocale);
  const label = hasExplicitLocale
    ? translated || (typeof dragState.label === "string" && dragState.label) || null
    : (typeof dragState.label === "string" && dragState.label) || translated || null;
  if (!label) return null;
  return { zone, label };
}

function computePaneZoneRects(
  width,
  height,
  { inset = ZONE_GUIDE_INSET_PX, gap = ZONE_GUIDE_GAP_PX } = {},
) {
  const w = Math.max(0, Math.round(Number(width) || 0));
  const h = Math.max(0, Math.round(Number(height) || 0));
  const m = Math.max(0, Math.round(Number(inset) || 0));
  const g = Math.max(0, Math.round(Number(gap) || 0));
  const innerW = Math.max(0, w - m * 2);
  const innerH = Math.max(0, h - m * 2);
  if (innerW <= 0 || innerH <= 0) return [];

  const availH = Math.max(0, innerH - g * 2);
  const topH = Math.round(availH * EDGE_BAND_RATIO);
  const bottomH = Math.round(availH * EDGE_BAND_RATIO);
  const midH = Math.max(0, availH - topH - bottomH);
  const topY = m;
  const midY = topY + topH + g;
  const bottomY = midY + midH + g;

  const availW = Math.max(0, innerW - g * 2);
  const leftW = Math.round(availW * EDGE_BAND_RATIO);
  const rightW = Math.round(availW * EDGE_BAND_RATIO);
  const centerW = Math.max(0, availW - leftW - rightW);
  const leftX = m;
  const centerX = leftX + leftW + g;
  const rightX = centerX + centerW + g;

  return [
    { zone: "top", x: m, y: topY, width: innerW, height: topH },
    { zone: "left", x: leftX, y: midY, width: leftW, height: midH },
    { zone: "center", x: centerX, y: midY, width: centerW, height: midH },
    { zone: "right", x: rightX, y: midY, width: rightW, height: midH },
    { zone: "bottom", x: m, y: bottomY, width: innerW, height: bottomH },
  ];
}

function resolvePaneZoneGuide(dragState, paneId, options = {}) {
  if (!paneId || !dragState || typeof dragState !== "object") return null;
  if (!dragState.active) return null;
  if (dragState.targetRegion && dragState.targetRegion !== "main") return null;
  if (!options.allowFallback && dragState.fallbackMode) return null;
  if (dragState.targetPane !== paneId) return null;

  const rect = dragState.targetRect;
  const headerHeight = Number.isFinite(Number(options.headerHeight))
    ? Math.max(0, Number(options.headerHeight))
    : 30;
  const width = Math.max(80, Math.round(rect?.width ?? options.fallbackWidth ?? 0));
  const fullHeight = Math.max(60, Math.round(rect?.height ?? options.fallbackHeight ?? 0));
  const bodyHeight = Math.max(40, fullHeight - headerHeight);
  const areaHeight = options.excludeHeader ? bodyHeight : fullHeight;

  const hasExplicitLocale = typeof options.locale === "string" && options.locale.trim().length > 0;
  const effLocale = hasExplicitLocale
    ? normalizeLocale(options.locale)
    : normalizeLocale(dragState.locale);

  const canSplitEdges =
    typeof dragState.canSplitEdges === "boolean"
      ? dragState.canSplitEdges
      : !(dragState.disabled && dragState.zone !== "center");
  const resolvedCenterAction =
    dragState.centerAction ||
    (dragState.zone === "center" ? dragState.action : null) ||
    null;
  const centerLabel = hasExplicitLocale
    ? (resolvedCenterAction && actionLabel(resolvedCenterAction, effLocale)) ||
      (typeof dragState.centerLabel === "string" && dragState.centerLabel) ||
      actionLabel("switch-session", effLocale)
    : (typeof dragState.centerLabel === "string" && dragState.centerLabel) ||
      (dragState.zone === "center" && typeof dragState.label === "string" && dragState.label) ||
      (resolvedCenterAction && actionLabel(resolvedCenterAction, effLocale)) ||
      actionLabel("switch-session", effLocale);

  const zoneRects = computePaneZoneRects(width, areaHeight, {
    inset: options.inset ?? ZONE_GUIDE_INSET_PX,
    gap: options.gap ?? ZONE_GUIDE_GAP_PX,
  });
  const zones = zoneRects.map((z) => {
    const isCenter = z.zone === "center";
    return {
      ...z,
      label: isCenter ? centerLabel : zoneLabel(z.zone, effLocale) || "",
      active: dragState.zone === z.zone,
      disabled: isCenter ? false : !canSplitEdges,
    };
  });

  const translatedMainLabel =
    (dragState.action && actionLabel(dragState.action, effLocale, dragState.source?.kind ?? null)) ||
    (dragState.zone && zoneLabel(dragState.zone, effLocale)) ||
    "";
  const resolvedDisabledReason = hasExplicitLocale
    ? disabledReasonLabel(dragState.disabledReasonCode, effLocale) || dragState.disabledReason || null
    : dragState.disabledReason ?? disabledReasonLabel(dragState.disabledReasonCode, effLocale);

  return {
    paneId,
    zone: dragState.zone ?? null,
    action: dragState.action ?? null,
    label: hasExplicitLocale ? translatedMainLabel || dragState.label || "" : dragState.label || translatedMainLabel,
    disabled: Boolean(dragState.disabled),
    disabledReason: resolvedDisabledReason,
    canSplitEdges,
    centerLabel,
    width,
    height: fullHeight,
    bodyHeight,
    zones,
  };
}

function resolvePaneDropPreview(dragState, paneId, options = {}) {
  if (!paneId || !dragState || typeof dragState !== "object") return null;
  if (!dragState.active) return null;
  if (dragState.fallbackMode) return null;
  if (dragState.targetPane !== paneId) return null;
  if (dragState.disabled || !dragState.action) return null;

  const guide = resolvePaneZoneGuide(dragState, paneId, options);
  if (!guide) return null;
  const band = computeDropPreviewBand(dragState.zone, guide.width, guide.bodyHeight);
  const fullBand = computeDropPreviewBand(dragState.zone, guide.width, guide.height);

  return {
    paneId,
    zone: dragState.zone,
    action: dragState.action,
    label: guide.label,
    width: guide.width,
    height: guide.height,
    bodyHeight: guide.bodyHeight,
    band: options.excludeHeader ? band : fullBand,
    bodyBand: band,
    zones: guide.zones,
    canSplitEdges: guide.canSplitEdges,
    centerLabel: guide.centerLabel,
  };
}

function resolveFallbackDropPreview(dragState, locale = null) {
  if (!dragState || typeof dragState !== "object") return null;
  if (!dragState.active || !dragState.fallbackMode) return null;
  if (dragState.targetRegion && dragState.targetRegion !== "main") return null;
  if (!dragState.targetPane) return null;
  const rect = dragState.targetRect;
  if (!rect || rect.width <= 0 || rect.height <= 0) return null;
  const guide = resolvePaneZoneGuide(dragState, dragState.targetPane, {
    allowFallback: true,
    excludeHeader: false,
    ...(locale ? { locale } : {}),
  });
  if (!guide) return null;
  const band = computeDropPreviewBand(dragState.zone, rect.width, rect.height);
  return {
    paneId: dragState.targetPane,
    zone: dragState.zone,
    action: dragState.action ?? null,
    label: guide.label,
    disabled: guide.disabled,
    disabledReason: guide.disabledReason,
    canSplitEdges: guide.canSplitEdges,
    centerLabel: guide.centerLabel,
    rect: { ...rect },
    band,
    zones: guide.zones,
  };
}

function resolveActiveContext(host) {
  const spaces = host.spaces?.() ?? [];
  const panes = host.panes?.() ?? [];
  const focused = host.focused?.() ?? null;
  const dockContext = host.shared?.(DOCK_CONTEXT_KEY) ?? null;

  const activeSpace =
    (focused?.space ? spaces.find((s) => s.id === focused.space) : null) ??
    spaces.find((s) => s.active) ??
    null;
  const activeTab =
    (focused?.tab
      ? (activeSpace?.tabs ?? []).find((t) => t.id === focused.tab)
      : null) ??
    (activeSpace?.tabs ?? []).find((t) => t.active) ??
    null;

  const activeTabId = focused?.tab ?? activeTab?.id ?? null;
  const tabPanes = activeTabId ? panes.filter((p) => p.tab === activeTabId) : [];

  let targetWorkspaceKey = null;
  if (activeTabId && Array.isArray(dockContext?.sessions)) {
    const match = dockContext.sessions.find((s) => s.tabId === activeTabId);
    if (match?.workspaceKey) targetWorkspaceKey = match.workspaceKey;
  }
  if (!targetWorkspaceKey && activeSpace) {
    const folder = normalizeFolder(tabPanes[0]?.cwd || activeSpace.folder || "");
    targetWorkspaceKey = `${activeSpace.machine ?? "local"}:${folder}`;
  }

  return {
    spaces,
    panes,
    focused,
    activeSpace,
    activeTab,
    activeTabId,
    tabPanes,
    targetWorkspaceKey,
    targetMachine: activeSpace?.machine ?? null,
    targetSpaceId: activeSpace?.id ?? null,
    targetFolder: normalizeFolder(tabPanes[0]?.cwd || activeSpace?.folder || ""),
  };
}

function findPaneRectAtPoint(rects, point, paneGap = 8) {
  for (const rect of rects) {
    if (isPointInRect(point, rect)) return rect;
  }
  // Smooth transition across the narrow split gap between sibling panes.
  const halfGap = Math.max(2, Math.ceil((Number(paneGap) || 8) / 2) + 1);
  let best = null;
  let bestDist = Infinity;
  for (const rect of rects) {
    if (!isPointInRect(point, rect, halfGap)) continue;
    const cx = Math.max(rect.x, Math.min(point.x, rect.x + rect.width));
    const cy = Math.max(rect.y, Math.min(point.y, rect.y + rect.height));
    const dist = Math.hypot(point.x - cx, point.y - cy);
    if (dist < bestDist) {
      bestDist = dist;
      best = rect;
    }
  }
  return best;
}

function isCanopyHeaderHidden(host, layout) {
  // Canopy settings come from the mod's own Canopy Store copy (ADR 0019); a mod without one
  // (arbor-dock) follows the layout, which the store keeps in line with them.
  const canopy = host.canopy?.() ?? null;
  if (canopy?.paneHeader?.reveal === "hidden" || canopy?.paneHeader?.reveal === "never") {
    return true;
  }
  const paneCfg = findPaneConfig(layout);
  if (paneCfg?.header?.reveal === "hidden" || paneCfg?.header?.reveal === "never") return true;
  if (paneCfg && !paneCfg.header) return true;
  return false;
}

/**
 * The Drop Engine behind a Drag Runtime: resolves the pointer to a drop target (publishing
 * transition-only `herdr-works.arbor.drag` state) and executes a resolved drop as Herdr commands.
 * Internal; mods reach it only through `createDragRuntime`.
 */
function createDropEngine(host = {}, options = {}) {
  const registry = options.geometryRegistry ?? acquireDragGeometryRegistry(options.root ?? globalThis);
  const viewportRoot = options.root ?? globalThis;
  const pollMs = options.pollMs ?? DEFAULT_POLL_MS;
  const parkTimeoutMs = options.parkTimeoutMs ?? DEFAULT_PARK_TIMEOUT_MS;
  const keepTimeoutMs = options.keepTimeoutMs ?? DEFAULT_KEEP_TIMEOUT_MS;
  const focusTimeoutMs = options.focusTimeoutMs ?? DEFAULT_FOCUS_TIMEOUT_MS;

  let dragSeq = 0;
  let activeDrag = null;
  let lastPublishedJson = "null";

  function snapshotPreFocus(explicitPreFocus = null) {
    if (explicitPreFocus && typeof explicitPreFocus === "object") {
      return {
        paneId: explicitPreFocus.paneId ?? null,
        tabId: explicitPreFocus.tabId ?? null,
        spaceId: explicitPreFocus.spaceId ?? null,
      };
    }
    const f = host.focused?.() ?? null;
    if (f && (f.pane || f.tab || f.space)) {
      return {
        paneId: f.pane ?? null,
        tabId: f.tab ?? null,
        spaceId: f.space ?? null,
      };
    }
    const fp = (host.panes?.() ?? []).find((p) => p?.focused) ?? null;
    const activeSp = (host.spaces?.() ?? []).find((sp) => sp?.active) ?? null;
    return {
      paneId: fp?.pane ?? null,
      tabId: fp?.tab ?? null,
      spaceId: activeSp?.id ?? null,
    };
  }

  function publishShared(nextState) {
    const serialized = JSON.stringify(nextState ?? null);
    if (serialized === lastPublishedJson) return false;
    lastPublishedJson = serialized;
    host.setShared?.(DRAG_SHARED_KEY, nextState ? JSON.parse(serialized) : null);
    return true;
  }

  function readLocale() {
    if (typeof options.locale === "string" && options.locale.trim()) {
      return normalizeLocale(options.locale);
    }
    return readSharedLocale(host);
  }

  function buildIdleDragPayload(drag, locale = DEFAULT_LOCALE) {
    const inTodo = isSourceInTodo(drag.source, host);
    const todoAddEligible = isEligibleTodoAddSource(drag.source, host);
    return {
      active: true,
      dragId: drag.dragId,
      locale,
      origin: drag.source.origin ?? "dock",
      source: {
        kind: drag.source.kind,
        tabId: drag.source.tabId ?? null,
        paneId: drag.source.paneId ?? null,
        terminal: drag.source.terminal ?? null,
        spaceId: drag.source.spaceId ?? null,
        workspaceKey: drag.source.workspaceKey ?? null,
        machine: drag.source.machine ?? null,
        label: drag.source.label ?? "",
        ...(drag.source.todoOrigin ? { todoOrigin: true } : {}),
        ...(inTodo ? { inTodo: true } : {}),
        ...(todoAddEligible ? { todoAddEligible: true } : {}),
      },
      targetRegion: "none",
      targetPane: null,
      targetTabId: null,
      zone: null,
      dockZone: null,
      dropSlot: null,
      rawDropSlot: null,
      action: null,
      label: null,
      canSplitEdges: false,
      centerAction: null,
      centerLabel: null,
      disabled: false,
      disabledReasonCode: null,
      disabledReason: null,
      fallbackMode: false,
      targetRect: null,
    };
  }

  function beginDrag(source, startPos = null, dragOptions = {}) {
    if (!isEligibleDragSource(source)) {
      activeDrag = null;
      return null;
    }
    dragSeq += 1;
    const normalizedSource = {
      kind: source.kind,
      origin: source.origin ?? "dock",
      tabId: source.tabId ?? null,
      paneId: source.paneId ?? null,
      terminal: source.terminal ?? source.address ?? null,
      spaceId: source.spaceId ?? null,
      workspaceKey: source.workspaceKey ?? null,
      machine: source.machine ?? null,
      folder: source.folder ?? null,
      label: source.label ?? source.title ?? "",
      paneCount: Number.isFinite(Number(source.paneCount)) ? Number(source.paneCount) : 1,
      pinned: Boolean(source.pinned),
      sourceZone: source.sourceZone ?? null,
      todoOrigin: Boolean(source.todoOrigin),
      inTodo: Boolean(source.inTodo),
    };
    activeDrag = {
      dragId: `drag-${dragSeq}`,
      source: normalizedSource,
      startPos: startPos ? { x: Number(startPos.x) || 0, y: Number(startPos.y) || 0 } : null,
      sourceBounds: normalizeRect(dragOptions?.sourceBounds ?? source.sourceBounds, 1),
      preFocus: dragOptions?.preFocus ? snapshotPreFocus(dragOptions.preFocus) : null,
      resolved: null,
      hasPublishedTarget: false,
    };
    return activeDrag;
  }

  function readMergedDockGeometry() {
    const sharedDock = host.shared?.(DOCK_GEOMETRY_KEY) ?? null;
    const localBounds = registry.getDockBounds();
    const localLayout = registry.getDockLayout();
    const sharedBounds = sharedDock?.dockBounds ? normalizeRect(sharedDock.dockBounds, 1) : null;
    const sharedLayout =
      sharedDock?.dockLayout && typeof sharedDock.dockLayout === "object"
        ? sharedDock.dockLayout
        : null;
    return {
      dockBounds: localBounds ?? sharedBounds,
      dockLayout: localLayout ?? sharedLayout,
    };
  }

  function readMergedSidebarGeometry() {
    const sharedSidebar = host.shared?.(SIDEBAR_GEOMETRY_KEY) ?? null;
    const sidebarBounds =
      registry.getSidebarBounds?.() ??
      (sharedSidebar?.sidebarBounds ? normalizeRect(sharedSidebar.sidebarBounds, 1) : null);
    const todoBounds =
      registry.getTodoBounds?.() ??
      (sharedSidebar?.todoBounds ? normalizeRect(sharedSidebar.todoBounds, 1) : null);
    const treeBounds =
      registry.getTreeBounds?.() ??
      (sharedSidebar?.treeBounds ? normalizeRect(sharedSidebar.treeBounds, 1) : null);
    return { sidebarBounds, todoBounds, treeBounds };
  }

  function readMergedPaneHeaders(activeTabId) {
    const merged = new Map();
    const sharedPaneGeo = host.shared?.(PANE_GEOMETRY_KEY) ?? null;
    if (sharedPaneGeo?.headers && typeof sharedPaneGeo.headers === "object") {
      for (const [pid, raw] of Object.entries(sharedPaneGeo.headers)) {
        if (!raw || typeof raw !== "object") continue;
        if (activeTabId && raw.tabId && raw.tabId !== activeTabId) continue;
        const norm = normalizeRect(raw, 1);
        if (!norm) continue;
        const paneId = raw.paneId || pid;
        merged.set(paneId, {
          paneId,
          tabId: raw.tabId ?? activeTabId ?? null,
          ...norm,
          headerPosition: raw.headerPosition === "bottom" ? "bottom" : "top",
        });
      }
    }
    for (const [pid, entry] of registry.getPaneHeaders(activeTabId).entries()) {
      merged.set(pid, entry);
    }
    return merged;
  }

  function resolvePointerTarget(pointer) {
    if (!activeDrag || !pointer) return null;

    const layout = host.layout?.() ?? null;
    const zoom = validZoom(host.settings?.()?.zoom);
    const paneCfg = findPaneConfig(layout);
    const paneGap = Number(paneCfg?.gap) || 8;
    const headerPos = paneCfg?.header?.position === "bottom" ? "bottom" : "top";
    const headersHidden = isCanopyHeaderHidden(host, layout);

    const { dockBounds, dockLayout } = readMergedDockGeometry();
    const locale = readLocale();
    const base = buildIdleDragPayload(activeDrag, locale);
    const src = activeDrag.source;

    // Drags hovering over Focus Dock (Pinned Items slot bar or Recent Sessions zone), from any
    // region; a dock pill's own hit carries the slot for the dock adapter's local drop.
    if (isEligibleDockDragSource(src)) {
      const dockHit = hitTestDockZone({
        dockLayout,
        dockBounds,
        pointer,
        source: src,
        startPos: activeDrag.startPos,
        locale,
      });
      if (dockHit) {
        return {
          ...base,
          targetRegion: "dock",
          dockZone: dockHit.dockZone,
          dropSlot: dockHit.dropSlot,
          rawDropSlot: dockHit.rawDropSlot,
          action: dockHit.action,
          label: dockHit.label,
          disabled: false,
          disabledReason: null,
        };
      }
      if (dockBounds && isPointInRect(pointer, dockBounds)) {
        return base;
      }
    }

    // In-sidebar Split Pane tear-off and bidirectional To-Do drop zones.
    const { sidebarBounds, todoBounds, treeBounds } = readMergedSidebarGeometry();
    if (src.kind === "pane" && canDetachSource(src) && sidebarBounds) {
      const sidebarHit = hitTestSidebarZone({
        sidebarBounds,
        sourceBounds: activeDrag.sourceBounds,
        pointer,
        source: src,
        locale,
      });
      if (sidebarHit) {
        return {
          ...base,
          targetRegion: "sidebar",
          targetTabId: src.tabId ?? null,
          action: sidebarHit.action,
          label: sidebarHit.label,
          disabled: false,
          disabledReason: null,
        };
      }
      if (isPointInRect(pointer, sidebarBounds)) {
        return base;
      }
    }

    const todoHit = hitTestSidebarTodoZone({
      todoBounds,
      treeBounds,
      sidebarBounds,
      pointer,
      source: src,
      host,
      locale,
    });
    if (todoHit) {
      return {
        ...base,
        targetRegion: "sidebar",
        targetTabId: todoHit.targetTabId,
        action: todoHit.action,
        label: todoHit.label,
        disabled: false,
        disabledReason: null,
      };
    }
    if (sidebarBounds && isPointInRect(pointer, sidebarBounds)) {
      return base;
    }

    if (!isEligibleCentralDragSource(src)) {
      return base;
    }

    const viewportSize = host.viewportSize?.() ?? readViewportSize(viewportRoot);
    const mainBounds = computeMainWorkAreaBounds({ layout, dockBounds, viewportSize, zoom });

    const ctx = resolveActiveContext(host);

    if (!ctx.activeTabId || !mainBounds || !isPointInRect(pointer, mainBounds)) {
      return base;
    }

    const headerMap = readMergedPaneHeaders(ctx.activeTabId);
    const { rects, fallback } = reconstructPaneRects({
      panes: ctx.panes,
      activeTabId: ctx.activeTabId,
      headerBoundsMap: headerMap,
      mainBounds,
      headerPosition: headerPos,
      paneGap,
      headersHidden,
    });

    const targetRect = findPaneRectAtPoint(rects, pointer, paneGap);
    if (!targetRect) return base;

    // Self-drop cancellation: dragging the currently active single-pane Session onto its own tab,
    // or dragging a Split Pane / single-pane header onto itself.
    if (src.kind === "session" && src.tabId && src.tabId === ctx.activeTabId) {
      return base;
    }
    if (
      (src.kind === "pane" || src.kind === "child-terminal") &&
      src.paneId &&
      src.paneId === targetRect.paneId
    ) {
      return base;
    }
    if (src.kind === "pane" && src.tabId === ctx.activeTabId && src.paneCount <= 1) {
      return base;
    }

    const zone = hitTestPaneZone(targetRect, pointer);
    if (!zone) return base;

    const sameWorkspace = isSameWorkspaceForSplit(src, {
      spaceId: ctx.targetSpaceId,
      workspaceKey: ctx.targetWorkspaceKey,
      machine: ctx.targetMachine,
      folder: ctx.targetFolder,
    });

    const isSameTabSibling = src.kind === "pane" && src.tabId && src.tabId === ctx.activeTabId;
    const canSplitEdges = (isSameTabSibling || sameWorkspace) && Boolean(src.terminal);
    const centerAction = isSameTabSibling
      ? "swap-pane"
      : src.kind === "child-terminal"
        ? "peek-window"
        : "switch-session";
    const centerLabel = actionLabel(centerAction, locale);
    const roundedRect = {
      x: Math.round(targetRect.x),
      y: Math.round(targetRect.y),
      width: Math.round(targetRect.width),
      height: Math.round(targetRect.height),
    };

    if (zone === "center") {
      return {
        ...base,
        targetRegion: "main",
        targetPane: targetRect.paneId,
        targetTabId: ctx.activeTabId,
        zone: "center",
        action: centerAction,
        label: centerLabel,
        canSplitEdges,
        centerAction,
        centerLabel,
        disabled: false,
        disabledReasonCode: null,
        disabledReason: null,
        fallbackMode: fallback,
        targetRect: roundedRect,
      };
    }

    // 4-way edge bands (left, right, top, bottom)
    if (!canSplitEdges) {
      const disabledReasonCode =
        (src.machine ?? null) !== (ctx.targetMachine ?? null) ? "same-machine" : "same-workspace";
      return {
        ...base,
        targetRegion: "main",
        targetPane: targetRect.paneId,
        targetTabId: ctx.activeTabId,
        zone,
        action: null,
        label: null,
        canSplitEdges: false,
        centerAction,
        centerLabel,
        disabled: true,
        disabledReasonCode,
        disabledReason: disabledReasonLabel(disabledReasonCode, locale),
        fallbackMode: fallback,
        targetRect: roundedRect,
      };
    }

    const action = `split-${zone}`;
    return {
      ...base,
      targetRegion: "main",
      targetPane: targetRect.paneId,
      targetTabId: ctx.activeTabId,
      zone,
      action,
      label: actionLabel(action, locale) ?? zoneLabel(zone, locale) ?? null,
      canSplitEdges: true,
      centerAction,
      centerLabel,
      disabled: false,
      disabledReasonCode: null,
      disabledReason: null,
      fallbackMode: fallback,
      targetRect: roundedRect,
    };
  }

  function updatePointer(pointer) {
    if (!activeDrag) return null;
    const resolved = resolvePointerTarget(pointer);
    activeDrag.resolved = resolved;
    const dockLocal = resolved?.targetRegion === "dock" && !resolved.action;
    if (
      resolved?.targetRegion === "main" ||
      (resolved?.targetRegion === "dock" && !dockLocal) ||
      resolved?.targetRegion === "sidebar"
    ) {
      activeDrag.hasPublishedTarget = true;
      publishShared(resolved);
    } else if (
      activeDrag.source.origin === "dock" &&
      isEligibleTodoAddSource(activeDrag.source, host)
    ) {
      activeDrag.hasPublishedTarget = true;
      publishShared(buildIdleDragPayload(activeDrag, readLocale()));
    } else if (activeDrag.hasPublishedTarget) {
      publishShared(null);
    }
    return resolved;
  }

  function cancelDrag(_reason = "cancel") {
    activeDrag = null;
    publishShared(null);
    return { outcome: "cancelled" };
  }

  async function waitUntil(predicate, timeoutMs, sleepOverride = null) {
    if (predicate()) return true;
    const sleep = typeof sleepOverride === "function" ? sleepOverride : host.sleep;
    if (typeof sleep !== "function") return predicate();
    const maxSteps = Math.max(1, Math.ceil(timeoutMs / pollMs));
    for (let i = 0; i < maxSteps; i += 1) {
      await sleep(pollMs);
      if (predicate()) return true;
    }
    return predicate();
  }

  async function parkTerminalIfMounted(terminal, sleepOverride = null) {
    const currentlyMounted = (host.panes?.() ?? []).some((p) => p.terminal === terminal);
    if (!currentlyMounted) return true;
    host.run?.("terminal.park", { terminal });
    return waitUntil(
      () => !(host.panes?.() ?? []).some((p) => p.terminal === terminal),
      parkTimeoutMs,
      sleepOverride,
    );
  }

  async function executeSplitMerge(source, targetPaneId, targetTabId, zone, sleepOverride = null) {
    const terminal = source.terminal;
    if (!terminal || !targetPaneId) {
      return { outcome: "cancelled" };
    }

    const place = zone === "left" || zone === "right" ? "right" : "down";
    const needsSwap = zone === "left" || zone === "top";

    // Snapshot target metadata before parking for pin reconciliation
    const preCtx = resolveActiveContext(host);
    const targetPaneObj = preCtx.panes.find((p) => p.pane === targetPaneId) ?? null;

    // 1. Park dragged terminal (skip if already parked, e.g., background Child Terminal)
    const parked = await parkTerminalIfMounted(terminal, sleepOverride);
    if (!parked) {
      return { outcome: "aborted", reason: "park-timeout" };
    }

    // 2. Unzoom target tab if zoomed
    const postParkPanes = host.panes?.() ?? [];
    const zoomedPane = postParkPanes.find((p) => p.tab === targetTabId && p.zoomed) ?? null;
    if (zoomedPane) {
      host.run?.("pane.zoom", { pane: zoomedPane.pane });
      await waitUntil(
        () => !(host.panes?.() ?? []).some((p) => p.tab === targetTabId && p.zoomed),
        focusTimeoutMs,
        sleepOverride,
      );
    }

    // 3. Focus target pane
    host.run?.("pane.focus", { pane: targetPaneId });
    await waitUntil(() => {
      const f = host.focused?.();
      if (f?.pane === targetPaneId) return true;
      return (host.panes?.() ?? []).some((p) => p.pane === targetPaneId && p.focused);
    }, focusTimeoutMs, sleepOverride);

    // 4. Attach parked terminal beside target pane
    host.run?.("terminal.keep", { terminal, place });
    let newPane = null;
    await waitUntil(() => {
      newPane = (host.panes?.() ?? []).find((p) => p.terminal === terminal) ?? null;
      return Boolean(newPane);
    }, keepTimeoutMs, sleepOverride);

    if (!newPane) {
      return { outcome: "aborted", reason: "keep-timeout" };
    }

    // 5. Swap for Left or Top so the dragged terminal lands on the exact requested side
    if (needsSwap && newPane.pane !== targetPaneId) {
      host.run?.("pane.swap", { pane: newPane.pane, target: targetPaneId });
    }

    // 6. Reconcile Focus Dock pins only when a separate Session tab was fully consumed into targetTabId
    const sourceTabConsumed =
      source.kind !== "child-terminal" &&
      Boolean(source.tabId) &&
      Boolean(targetTabId) &&
      source.tabId !== targetTabId &&
      !(host.panes?.() ?? []).some((p) => p.tab === source.tabId);
    if (sourceTabConsumed) {
      const mergeInfo = {
        sourceTabId: source.tabId,
        targetTabId,
        targetPaneId,
        targetSpaceId: preCtx.targetSpaceId,
        targetWorkspaceKey: preCtx.targetWorkspaceKey,
        targetAddress: targetPaneObj?.terminal ?? null,
        targetTitle: targetPaneObj?.title ?? null,
        newPaneId: newPane.pane,
      };
      host.onMergeComplete?.(mergeInfo);
    }

    return {
      outcome: `split-${zone}`,
      targetPaneId,
      targetTabId,
      newPaneId: newPane.pane,
    };
  }

  // Pins change only through the dock's Pin Store; a runtime without one leaves them alone.
  function applyPinAtSlot(pinItem, rawDropSlot) {
    return host.pins?.apply({ type: "pin", item: pinItem, slot: rawDropSlot ?? null }) ?? null;
  }

  async function executeDetachToTab(
    source,
    {
      pinAtSlot = false,
      outcome = null,
      dropSlot = null,
      rawDropSlot = null,
      preFocus = null,
      sleep = null,
    } = {},
  ) {
    const terminal = source.terminal;
    if (!terminal) return { outcome: "cancelled" };

    const initialPanes = host.panes?.() ?? [];
    if (source.kind === "pane" && source.tabId) {
      const liveCount = initialPanes.filter((p) => p.tab === source.tabId).length;
      if (liveCount === 1) {
        return { outcome: "cancelled" };
      }
    }

    const focusSnap = snapshotPreFocus(preFocus);
    const preFocusedPaneId = focusSnap.paneId;
    const preFocusedTabId = focusSnap.tabId;
    const preFocusedSpaceId = focusSnap.spaceId;
    const wasDraggedPaneFocused = source.paneId
      ? Boolean(preFocusedPaneId && preFocusedPaneId === source.paneId)
      : true;

    const oldTabId = source.kind === "child-terminal" && !source.paneId ? null : (source.tabId ?? null);
    const parked = await parkTerminalIfMounted(terminal, sleep);
    if (!parked) {
      return { outcome: "aborted", reason: "park-timeout" };
    }

    if (source.spaceId) {
      const liveSpaces = host.spaces?.() ?? [];
      const targetSpaceExists = liveSpaces.some((sp) => sp.id === source.spaceId);
      const activeSpaceId =
        host.focused?.()?.space ?? liveSpaces.find((sp) => sp.active)?.id ?? null;
      if (targetSpaceExists && activeSpaceId !== source.spaceId) {
        host.run?.("space.select", { id: source.spaceId });
        await waitUntil(() => {
          const f = host.focused?.();
          if (f?.space === source.spaceId) return true;
          return (host.spaces?.() ?? []).some((sp) => sp.id === source.spaceId && sp.active);
        }, focusTimeoutMs, sleep);
      }
    }

    host.run?.("terminal.keep", { terminal, place: "tab" });
    let newPane = null;
    await waitUntil(() => {
      newPane =
        (host.panes?.() ?? []).find(
          (p) => p.terminal === terminal && (!oldTabId || p.tab !== oldTabId),
        ) ?? null;
      return Boolean(newPane && newPane.tab);
    }, keepTimeoutMs, sleep);

    if (!newPane || !newPane.tab) {
      return { outcome: "aborted", reason: "keep-timeout" };
    }

    const newTabId = newPane.tab;
    host.run?.("tab.rename", { id: newTabId, name: "" });

    if (pinAtSlot) {
      const spaces = host.spaces?.() ?? [];
      const newSpace =
        spaces.find((sp) => (sp.tabs ?? []).some((t) => t.id === newTabId)) ?? null;
      const newSpaceId = newSpace?.id ?? source.spaceId ?? null;
      const fallbackFolder = normalizeFolder(newPane.cwd || source.folder || newSpace?.folder || "");
      const workspaceKey =
        source.workspaceKey ||
        (fallbackFolder ? `${newSpace?.machine ?? source.machine ?? "local"}:${fallbackFolder}` : null);
      const pinItem = {
        kind: "session",
        key: newTabId,
        tabId: newTabId,
        spaceId: newSpaceId,
        paneId: newPane.pane,
        workspaceKey,
        address: terminal,
        title: source.label || newPane.title || null,
      };
      applyPinAtSlot(pinItem, rawDropSlot);
    }

    // Exact focus preservation: focus the new standalone Session if the dragged pane
    // (or promoted background Child Terminal) was focused; otherwise restore original focus.
    if (wasDraggedPaneFocused) {
      host.run?.("tab.select", { id: newTabId });
      host.run?.("pane.focus", { pane: newPane.pane });
    } else {
      const currentSpaces = host.spaces?.() ?? [];
      const currentActiveSpaceId =
        host.focused?.()?.space ?? currentSpaces.find((sp) => sp.active)?.id ?? null;
      if (
        preFocusedSpaceId &&
        preFocusedSpaceId !== currentActiveSpaceId &&
        currentSpaces.some((sp) => sp.id === preFocusedSpaceId)
      ) {
        host.run?.("space.select", { id: preFocusedSpaceId });
        await waitUntil(() => {
          const f = host.focused?.();
          if (f?.space === preFocusedSpaceId) return true;
          return (host.spaces?.() ?? []).some((sp) => sp.id === preFocusedSpaceId && sp.active);
        }, focusTimeoutMs, sleep);
      }
      if (preFocusedTabId) {
        host.run?.("tab.select", { id: preFocusedTabId });
        await waitUntil(() => {
          const f = host.focused?.();
          if (f?.tab === preFocusedTabId) return true;
          return (host.spaces?.() ?? []).some((sp) =>
            (sp.tabs ?? []).some((t) => t.id === preFocusedTabId && t.active),
          );
        }, focusTimeoutMs, sleep);
      }
      if (preFocusedPaneId) {
        host.run?.("pane.focus", { pane: preFocusedPaneId });
      }
    }

    if (pinAtSlot) {
      return {
        outcome: outcome || "detach-pin",
        newTabId,
        newPaneId: newPane.pane,
        dropSlot,
        rawDropSlot,
        wasDraggedPaneFocused,
      };
    }

    return {
      outcome: outcome || "detach-recent",
      newTabId,
      newPaneId: newPane.pane,
      wasDraggedPaneFocused,
    };
  }

  async function executeResolvedDrop(source, resolved, options = {}) {
    if (!source || !resolved || resolved.disabled || !resolved.action) {
      return { outcome: "cancelled" };
    }

    const { action, targetPane, targetTabId, zone, dropSlot, rawDropSlot } = resolved;

    if (action === "detach-pin" || action === "detach-recent" || action === "detach-sidebar") {
      return executeDetachToTab(source, {
        pinAtSlot: action === "detach-pin",
        outcome: action,
        dropSlot,
        rawDropSlot,
        preFocus: options?.preFocus ?? null,
        sleep: options?.sleep ?? null,
      });
    }

    if (action === "pin-item") {
      const pinItem =
        source.kind === "workspace"
          ? { kind: "workspace", key: source.workspaceKey }
          : {
              kind: "session",
              key: source.tabId,
              tabId: source.tabId,
              spaceId: source.spaceId ?? null,
              paneId: source.paneId ?? null,
              workspaceKey: source.workspaceKey ?? null,
              address: source.terminal ?? null,
              title: source.label || null,
            };
      if (!pinItem.key) return { outcome: "cancelled" };
      applyPinAtSlot(pinItem, rawDropSlot);
      return {
        outcome: "pin-item",
        kind: pinItem.kind,
        key: pinItem.key,
        dropSlot,
        rawDropSlot,
      };
    }

    if (action === "switch-session") {
      if (source.paneId) {
        host.run?.("pane.focus", { pane: source.paneId });
      } else if (source.terminal) {
        host.run?.("pane.focus", { terminal: source.terminal });
      } else if (source.tabId) {
        host.run?.("tab.select", { id: source.tabId });
      }
      return { outcome: "switch-session", tabId: source.tabId };
    }

    if (action === "swap-pane") {
      if (source.paneId && targetPane && source.paneId !== targetPane) {
        host.run?.("pane.swap", { pane: source.paneId, target: targetPane });
        return { outcome: "swap-pane", sourcePaneId: source.paneId, targetPaneId: targetPane };
      }
      return { outcome: "cancelled" };
    }

    if (action === "peek-window") {
      if (source.terminal) {
        const zoom = validZoom(host.settings?.()?.zoom);
        const rawVp = host.viewportSize?.() ?? readViewportSize(viewportRoot);
        const viewportLogical =
          rawVp && Number.isFinite(rawVp.width) && rawVp.width > 0 && Number.isFinite(rawVp.height) && rawVp.height > 0
            ? { width: rawVp.width / zoom, height: rawVp.height / zoom }
            : null;
        const spec = buildPeekOverlaySpec(
          {
            ...source,
            sessionTitle: source.label || null,
            isChildTerminal: !source.paneId,
            promoteEligible: !source.paneId,
          },
          viewportLogical,
        );
        if (spec) host.openOverlay?.(spec);
        return { outcome: "peek-window", terminal: source.terminal };
      }
      return { outcome: "cancelled" };
    }

    if (action === "promote-child") {
      if (source.terminal) {
        host.run?.("terminal.keep", { terminal: source.terminal, place: "tab" });
        return { outcome: "promote-child", terminal: source.terminal };
      }
      return { outcome: "cancelled" };
    }

    if (
      action === "split-left" ||
      action === "split-right" ||
      action === "split-top" ||
      action === "split-bottom"
    ) {
      return executeSplitMerge(source, targetPane, targetTabId, zone, options?.sleep ?? null);
    }

    return { outcome: "cancelled" };
  }

  return {
    beginDrag,
    updatePointer,
    cancelDrag,
    executeResolvedDrop,
    isDragging: () => Boolean(activeDrag),
    getState: () => (activeDrag ? { ...activeDrag } : null),
  };
}

// ---------------------------------------------------------------------------------------------
// Drag Runtime: the one public interface of this module.
// ---------------------------------------------------------------------------------------------

const DRAG_REGIONS = Object.freeze(["pane", "sidebar", "dock"]);
// `arbor-dock` executes handed-off drops (the Drop Executor, `layout-mounts.js`). Pane headers can
// unmount while a drop runs (parking a terminal removes its header), so they never execute drops.
// A handed-off commit older than this is dropped instead of executed (e.g. one persisted in
// shared state across a restart, or written while the dock was briefly unmounted).
const COMMIT_MAX_AGE_MS = 5000;
const PANE_HEADER_HEIGHT_PX = 30;
const SIDEBAR_FALLBACK_WIDTH_PX = 272;
const SIDEBAR_FALLBACK_HEIGHT_PX = 900;

function scalePoint(position, zoom) {
  if (!position || typeof position !== "object") return null;
  const x = Number(position.x);
  const y = Number(position.y);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  return { x: x / zoom, y: y / zoom };
}

function dragTargetKey(resolved) {
  return resolved
    ? `${resolved.targetRegion}:${resolved.action ?? ""}:${resolved.dockZone ?? ""}:${resolved.dropSlot ?? ""}`
    : null;
}

/** An Escape key-down, or a right-button pointer event, cancels an active drag. */
function isCancelGestureEvent(event) {
  if (typeof event.keystroke === "string" || typeof event.key === "string") {
    return event.key === "escape" || event.keystroke === "escape";
  }
  return event.button == null || event.button === "right";
}

/**
 * Create the Drag Runtime for one participating mod copy. It owns one pointer gesture end to
 * end: the 5px threshold, Escape/right-click cancel, ambient-window viewport sampling, the
 * region's geometry registration, hit-testing, the drop preview, and the commit-or-handoff
 * decision. Only a Drag Runtime writes a `herdr-works.arbor.dragCommit` payload.
 *
 * Options:
 * - `region`: "pane" | "sidebar" | "dock" (the dock is the Drop Executor).
 * - `herdr`: the injected herdr runtime port (`spaces`, `panes`, `focused`, `layout`, `settings`,
 *   `shared`, `setShared`, `run`, `openOverlay`, `checking`, `window`).
 * - `root`: where the ambient `window` and the VM geometry registry live (default `globalThis`).
 * - `pins` (dock only): the dock's Pin Store. Pin drops apply `{ type: "pin", item, slot }` and a
 *   merge that consumes a Session tab applies `{ type: "reconcileMerge", sourceTabId, target }`.
 * - `canopy` (arbor-sidebar, arbor-pane): the mod's Canopy Store copy, read through `get()` for
 *   the pane header reveal; without one the runtime follows the layout.
 * - `geometryRegistry`, `locale`, `now`, `pollMs`, `parkTimeoutMs`, `keepTimeoutMs`,
 *   `focusTimeoutMs`: test seams; production omits them.
 *
 * Pointer events are the raw GPUI events (window pixels); the runtime divides by
 * `settings().zoom`. Construction does no I/O, so a copy may create its runtime before the
 * `checking()` guard.
 */
export function createDragRuntime(options = {}) {
  const region = options.region;
  if (!DRAG_REGIONS.includes(region)) {
    throw new TypeError(`createDragRuntime: unknown region ${JSON.stringify(region)}`);
  }
  const port = options.herdr ?? {};
  const root = options.root ?? globalThis;
  const now = typeof options.now === "function" ? options.now : () => Date.now();
  const pins = region === "dock" && options.pins ? options.pins : null;
  // The mod's Canopy Store copy, read-only here: `{ get() }` (arbor-sidebar, arbor-pane).
  const canopyStore = options.canopy ?? null;

  let registry = options.geometryRegistry ?? null;
  let engine = null;
  let viewport = readViewportSize(root);
  let gesture = null;
  let disposed = false;
  let commitSeq = 0;
  let lastConsumedCommitId = null;
  let lastPaneId = null;
  let lastTabId = null;
  let lastHeaderSig = null;
  let lastSidebarJson = null;
  let lastDockJson = null;

  const host = {
    spaces: () => port.spaces?.() ?? [],
    panes: () => port.panes?.() ?? [],
    focused: () => port.focused?.() ?? null,
    layout: () => port.layout?.() ?? null,
    settings: () => port.settings?.() ?? {},
    viewportSize: () => viewport,
    shared: (key) => port.shared?.(key),
    setShared: (key, value) => port.setShared?.(key, value),
    canopy: () => canopyStore?.get?.() ?? null,
    openOverlay: (spec) => port.openOverlay?.(spec),
    run: (cmd, args) => port.run?.(cmd, args),
    pins,
    onMergeComplete: pins
      ? (info) =>
          pins.apply({
            type: "reconcileMerge",
            sourceTabId: info.sourceTabId,
            target: {
              tabId: info.targetTabId,
              spaceId: info.targetSpaceId,
              paneId: info.targetPaneId,
              workspaceKey: info.targetWorkspaceKey,
              address: info.targetAddress,
              title: info.targetTitle,
            },
          })
      : undefined,
  };

  function geometryRegistry() {
    if (!registry) registry = acquireDragGeometryRegistry(root);
    return registry;
  }

  function dropEngine() {
    if (!engine) {
      engine = createDropEngine(host, {
        geometryRegistry: geometryRegistry(),
        root,
        locale: options.locale,
        pollMs: options.pollMs,
        parkTimeoutMs: options.parkTimeoutMs,
        keepTimeoutMs: options.keepTimeoutMs,
        focusTimeoutMs: options.focusTimeoutMs,
      });
    }
    return engine;
  }

  function stopEngine(reason) {
    if (engine?.isDragging()) engine.cancelDrag(reason);
  }

  function zoom() {
    return validZoom(port.settings?.()?.zoom);
  }

  function sampleViewport() {
    const next = readViewportSize(root);
    if (next) viewport = next;
  }

  function isLive() {
    return !disposed && !port.checking?.() && Boolean(port.window?.());
  }

  function readLocale(explicit) {
    if (typeof explicit === "string" && explicit.trim()) return explicit;
    if (typeof options.locale === "string" && options.locale.trim()) return options.locale;
    return readSharedLocale(port);
  }

  function focusSnapshot() {
    const f = port.focused?.() ?? null;
    return f ? { paneId: f.pane ?? null, tabId: f.tab ?? null, spaceId: f.space ?? null } : null;
  }

  function getState() {
    if (!gesture) return null;
    const live = gesture.active && engine?.isDragging() ? engine.getState() : null;
    return {
      active: gesture.active,
      startPos: gesture.startPos ? { ...gesture.startPos } : null,
      pointer: gesture.pointer ? { ...gesture.pointer } : null,
      source: gesture.source ? (live?.source ?? gesture.source) : null,
      preFocus: gesture.preFocus,
      resolved: live?.resolved ?? null,
      meta: gesture.meta,
    };
  }

  // ---- region geometry ----------------------------------------------------------------------

  function activeTabIdForGeometry(fallbackTabId = null) {
    const focusedTab = port.focused?.()?.tab ?? null;
    if (focusedTab) return focusedTab;
    const activeSpace = (port.spaces?.() ?? []).find((sp) => sp?.active) ?? null;
    const activeTab = activeSpace?.tabs?.find((tb) => tb?.active) ?? null;
    return activeTab?.id ?? fallbackTabId;
  }

  function livePaneIdsFor(activeTabId, excludePaneId = null) {
    return (port.panes?.() ?? [])
      .filter((p) => (!activeTabId || p.tab === activeTabId) && p.pane !== excludePaneId)
      .map((p) => p.pane);
  }

  function recordPaneHeader(paneId, bounds, tabId, headerPosition) {
    const reg = geometryRegistry();
    const z = zoom();
    let rawBounds = bounds;
    if (!Number.isFinite(Number(bounds.x)) || !Number.isFinite(Number(bounds.y))) {
      // Size-change events carry no origin: keep the last known origin.
      const existing = reg.getPaneHeaders(tabId).get(paneId);
      if (!existing) return;
      rawBounds = { x: existing.x * z, y: existing.y * z, width: bounds.width, height: bounds.height };
    }
    const entry = reg.recordPaneHeader(paneId, rawBounds, { zoom: z, tabId, headerPosition });
    if (!entry || !isLive()) return;
    const activeTabId = activeTabIdForGeometry(tabId);
    if (activeTabId && tabId && tabId !== activeTabId) return;

    const rounded = roundRectInt(entry);
    if (!rounded) return;
    const sig = `${paneId}:${tabId ?? ""}:${rounded.x}:${rounded.y}:${rounded.width}:${rounded.height}:${entry.headerPosition}`;
    const shared = port.shared?.(PANE_GEOMETRY_KEY)?.headers?.[paneId] ?? null;
    if (
      lastHeaderSig === sig &&
      shared &&
      shared.x === rounded.x &&
      shared.y === rounded.y &&
      shared.width === rounded.width &&
      shared.height === rounded.height &&
      shared.headerPosition === entry.headerPosition
    ) {
      return;
    }
    publishPaneGeometryShared(port, reg, { activeTabId, livePaneIds: livePaneIdsFor(activeTabId) });
    lastHeaderSig = sig;
  }

  function removePaneHeader(paneId, tabId) {
    if (!paneId) return;
    geometryRegistry().removePaneHeader(paneId);
    if (paneId === lastPaneId) lastHeaderSig = null;
    if (!isLive()) return;
    const activeTabId = activeTabIdForGeometry(tabId);
    publishPaneGeometryShared(port, geometryRegistry(), {
      activeTabId,
      livePaneIds: livePaneIdsFor(activeTabId, paneId),
      removePaneId: paneId,
    });
  }

  function paneGeometry(update) {
    const paneId = update.paneId ?? null;
    if (!paneId) return null;
    if (lastPaneId && lastPaneId !== paneId) {
      geometryRegistry().removePaneHeader(lastPaneId);
      lastHeaderSig = null;
    }
    lastPaneId = paneId;
    if (update.tabId !== undefined) lastTabId = update.tabId ?? null;
    if (update.clear) {
      removePaneHeader(paneId, lastTabId);
      lastPaneId = null;
      return null;
    }
    if (update.bounds && typeof update.bounds === "object") {
      recordPaneHeader(
        paneId,
        update.bounds,
        lastTabId,
        update.headerPosition === "bottom" ? "bottom" : "top",
      );
    }
    return geometryRegistry().getPaneHeaders(null).get(paneId) ?? null;
  }

  function publishSidebar(bounds, todoBounds = null, treeBounds = null) {
    if (!isLive()) return;
    const res = publishSidebarGeometryShared(port, bounds, lastSidebarJson, { todoBounds, treeBounds });
    lastSidebarJson = res.json;
  }

  let preStripTreeBounds = null;

  function hasExplicitOrigin(raw) {
    return (
      raw &&
      typeof raw === "object" &&
      raw.x !== null &&
      raw.x !== undefined &&
      raw.y !== null &&
      raw.y !== undefined &&
      Number.isFinite(Number(raw.x)) &&
      Number.isFinite(Number(raw.y))
    );
  }

  function recordSidebarRect(raw, getFallback, recordFn, z) {
    if (raw === null) {
      if (!getFallback()) return false;
      recordFn(null);
      return true;
    }
    if (!raw || typeof raw !== "object" || disposed) return false;
    let candidate = raw;
    if (!hasExplicitOrigin(raw)) {
      const existing = getFallback();
      if (!existing) return false;
      candidate = { x: existing.x * z, y: existing.y * z, width: raw.width, height: raw.height };
    }
    return Boolean(recordFn(candidate, z));
  }

  function sidebarGeometry(update) {
    const reg = geometryRegistry();
    if (update.clear) {
      preStripTreeBounds = null;
      reg.recordSidebarBounds(null);
      reg.recordTodoBounds(null);
      reg.recordTreeBounds(null);
      publishSidebar(null, null, null);
      return null;
    }
    const z = zoom();
    let changed = false;
    if (update.bounds !== undefined) {
      changed = recordSidebarRect(update.bounds, reg.getSidebarBounds, reg.recordSidebarBounds, z) || changed;
    }
    if (update.treeBounds !== undefined) {
      const treeChanged = recordSidebarRect(update.treeBounds, reg.getTreeBounds, reg.recordTreeBounds, z);
      changed = treeChanged || changed;
      if (treeChanged && hasExplicitOrigin(update.treeBounds) && !update.todoVisible && !reg.getTodoBounds()) {
        preStripTreeBounds = reg.getTreeBounds();
      }
    }
    if (update.todoBounds !== undefined) {
      const getTodoFallback = () =>
        update.todoBounds === null
          ? reg.getTodoBounds()
          : (reg.getTodoBounds() ?? preStripTreeBounds ?? reg.getTreeBounds());
      changed = recordSidebarRect(update.todoBounds, getTodoFallback, reg.recordTodoBounds, z) || changed;
    }
    if (changed) {
      publishSidebar(reg.getSidebarBounds(), reg.getTodoBounds(), reg.getTreeBounds());
    }
    return reg.getSidebarBounds();
  }

  // Before the tree has reported its bounds, a tear-off still needs a sidebar rect to hit-test.
  function ensureSidebarFallbackBounds(sourceBounds, z) {
    if (geometryRegistry().getSidebarBounds()) return;
    const layoutPx =
      Number(port.layout?.()?.children?.[0]?.size?.px) || SIDEBAR_FALLBACK_WIDTH_PX;
    const width = sourceBounds
      ? Math.max((sourceBounds.x + sourceBounds.width + 8) * z, layoutPx * z)
      : layoutPx * z;
    const height =
      Number(viewport?.height) > 0 ? viewport.height : SIDEBAR_FALLBACK_HEIGHT_PX * z;
    sidebarGeometry({ bounds: { x: 0, y: 0, width, height } });
  }

  function dockGeometry(update) {
    const reg = geometryRegistry();
    if (update.bounds && typeof update.bounds === "object") reg.recordDockBounds(update.bounds, zoom());
    if (update.layout && typeof update.layout === "object") reg.recordDockLayout(update.layout);
    const bounds = reg.getDockBounds();
    const layout = reg.getDockLayout();
    if (update.publish && bounds && isLive()) {
      const res = publishDockGeometryShared(port, bounds, layout, lastDockJson);
      lastDockJson = res.json;
    }
    return { bounds, layout };
  }

  /**
   * Register this region's geometry, and read it back. Window-pixel bounds; omit `bounds` to
   * only read. pane: `{ paneId, tabId, headerPosition, bounds }` or `{ paneId, clear: true }`;
   * sidebar: `{ bounds }` or `{ clear: true }`; dock: `{ bounds, layout, publish }`.
   */
  function geometry(update = {}) {
    sampleViewport();
    const u = update && typeof update === "object" ? update : {};
    if (region === "pane") return paneGeometry(u);
    if (region === "sidebar") return sidebarGeometry(u);
    return dockGeometry(u);
  }

  // ---- pointer gesture ----------------------------------------------------------------------

  /**
   * Arm a gesture on left mouse-down. `source` is the cross-region drag source, or `item` a
   * sidebar tree item to build it from (dropped when not eligible: read `getState().source`);
   * `meta` is the adapter's own state, handed back by `getState()`; `localDrag` lets a gesture
   * without a cross-region source still start (in-region reorders).
   */
  function press(event, { source = null, item = null, meta = null, localDrag = false } = {}) {
    sampleViewport();
    if (gesture) cancel("re-press");
    const z = zoom();
    const startPos = scalePoint(event?.position, z);
    const sourceBounds = event?.bounds ? normalizeRect(event.bounds, z) : null;
    // A pane header press stays a click unless the pane-drag rule gives the header the drag
    // (the layout shows the Drop Executor); otherwise Herdr's own pane grip moves panes.
    const built = region === "pane" && !canDrag() ? null : (source ?? (item ? buildSidebarDragSource(item) : null));
    // Dock-local drops (reorder, pin, promote) belong to the dock adapter, so a dock gesture only
    // carries a cross-region source the main area can take.
    const isEligible = region === "dock" ? isEligibleCentralDragSource : isEligibleDragSource;
    const eligible = built && isEligible(built) ? built : null;
    if (eligible && region === "sidebar") ensureSidebarFallbackBounds(sourceBounds, z);
    // A dock pill is still hit-tested against the Pin Slots while it stays inside the dock.
    const hitSource =
      eligible ?? (region === "dock" && built && isEligibleDockDragSource(built) ? built : null);
    gesture = {
      active: false,
      startPos,
      pointer: startPos,
      source: eligible,
      hitSource,
      sourceBounds,
      localDrag: Boolean(localDrag),
      meta: meta && typeof meta === "object" ? meta : {},
      preFocus: focusSnapshot(),
      targetKey: null,
    };
    return getState();
  }

  /**
   * Feed a window mouse-move. Returns null without a gesture, else
   * `{ phase: "pending" | "started" | "dragging" | "cancelled", changed, pointer, resolved }`;
   * `changed` says the drop target or Pin Slot changed (re-render). A dock pill inside the dock
   * resolves to `{ targetRegion: "dock", dockZone, dropSlot, rawDropSlot, action: null }`: the slot
   * the dock renders and its local drop applies.
   */
  function move(event) {
    sampleViewport();
    if (!gesture) return null;
    if (event?.pressed_button !== "left") {
      const res = cancel("button-changed");
      return { phase: "cancelled", changed: res.wasActive, pointer: null, resolved: null };
    }
    const pos = scalePoint(event?.position, zoom());
    if (!pos) {
      return {
        phase: gesture.active ? "dragging" : "pending",
        changed: false,
        pointer: gesture.pointer,
        resolved: getState()?.resolved ?? null,
      };
    }
    gesture.pointer = pos;
    if (!gesture.active) {
      const canStart = Boolean(gesture.source) || gesture.localDrag;
      if (!canStart || !gesture.startPos || !shouldStartPaneDrag(gesture.startPos, pos)) {
        return { phase: "pending", changed: false, pointer: pos, resolved: null };
      }
      gesture.active = true;
      let resolved = null;
      if (gesture.hitSource) {
        const eng = dropEngine();
        eng.beginDrag(gesture.hitSource, gesture.startPos, {
          preFocus: gesture.preFocus,
          sourceBounds: gesture.sourceBounds,
        });
        resolved = eng.updatePointer(pos);
      }
      gesture.targetKey = dragTargetKey(resolved);
      return { phase: "started", changed: true, pointer: pos, resolved };
    }
    const resolved = gesture.hitSource && engine?.isDragging() ? engine.updatePointer(pos) : null;
    const key = dragTargetKey(resolved);
    const changed = key !== gesture.targetKey;
    gesture.targetKey = key;
    return { phase: "dragging", changed, pointer: pos, resolved };
  }

  function runDrop(source, resolved, { cx = null, sleep = null, preFocus = null } = {}) {
    const execute = (sleepFn) =>
      dropEngine().executeResolvedDrop(source, resolved, { preFocus, sleep: sleepFn });
    if (cx && typeof cx.spawn === "function") {
      return new Promise((resolve) => {
        cx.spawn(async (spawnCx) => {
          let result = { outcome: "aborted", reason: "error" };
          try {
            result = await execute((ms) => spawnCx.sleep(ms));
          } catch {}
          if (!disposed) {
            try {
              spawnCx.notify();
            } catch {}
          }
          resolve(result);
          return result;
        });
      });
    }
    return Promise.resolve()
      .then(() => execute(sleep))
      .catch(() => ({ outcome: "aborted", reason: "error" }));
  }

  /**
   * Whether this region can start a cross-region drag: always for the sidebar and the dock; for a
   * pane header only under the pane-drag rule (`headerDragsPanes`: the layout shows `arbor-dock`),
   * the same rule the Canopy layout planner uses to give root `movable` to Herdr's grip.
   */
  function canDrag() {
    if (region !== "pane") return true;
    return headerDragsPanes(port.layout?.() ?? null);
  }

  function isDropExecutorMounted(action = null) {
    if (SIDEBAR_TODO_ACTIONS.has(action)) {
      if (region === "sidebar") return true;
      return showsMod(port.layout?.() ?? null, SIDEBAR_EXECUTOR_MOD);
    }
    if (region === "dock") return true;
    return showsMod(port.layout?.() ?? null, DROP_EXECUTOR_MOD);
  }

  function handOff(source, resolved, preFocus) {
    if (!isDropExecutorMounted(resolved?.action)) {
      return { outcome: "cancelled", reason: "no-drop-executor", action: resolved.action };
    }
    commitSeq += 1;
    const issuedAt = now();
    const payload = {
      commitId: `${region}-${issuedAt}-${commitSeq}`,
      issuedAt,
      source,
      resolved,
      preFocus: preFocus ?? focusSnapshot(),
    };
    port.setShared?.(DRAG_COMMIT_KEY, payload);
    return { outcome: "handed-off", action: resolved.action, commitId: payload.commitId };
  }

  /**
   * Feed the window left mouse-up. Below the threshold it is a click. Otherwise `localDrop`
   * (when given) gets the first say and returns true when it handled an in-region drop; then the
   * runtime commits the resolved cross-region target: the dock executes every drop, the sidebar
   * executes its own tear-off (`detach-sidebar`), and everything else is handed to the dock via
   * one `herdr-works.arbor.dragCommit` payload. Without a mounted dock the drop is cancelled.
   *
   * Returns `{ outcome, gesture, ... }` with outcome one of "none", "click", "local",
   * "executing" (with `done`, the drop's promise), "handed-off", or "cancelled" (with `reason`).
   */
  function release(event, { cx = null, localDrop = null, onSidebarCommit = null } = {}) {
    sampleViewport();
    if (!gesture) return { outcome: "none", gesture: null };
    const g = gesture;
    const snapshot = getState();
    gesture = null;

    if (!g.active) {
      stopEngine("click");
      const upPos = scalePoint(event?.position, zoom());
      const click = !g.startPos || !upPos || isPaneClickFocus(g.startPos, upPos);
      return click
        ? { outcome: "click", gesture: snapshot }
        : { outcome: "cancelled", reason: "not-draggable", gesture: snapshot };
    }

    if (typeof localDrop === "function" && localDrop(snapshot) === true) {
      stopEngine("local-drop");
      return { outcome: "local", gesture: snapshot };
    }

    const live = engine?.isDragging() ? engine.getState() : null;
    const resolved = live?.resolved ?? null;
    if (!live || !resolved || resolved.disabled || !resolved.action) {
      stopEngine("no-target");
      return { outcome: "cancelled", reason: "no-target", gesture: snapshot };
    }
    stopEngine("commit");

    if (region === "sidebar" && SIDEBAR_TODO_ACTIONS.has(resolved.action)) {
      const handler = typeof onSidebarCommit === "function" ? onSidebarCommit : options.onSidebarCommit;
      if (typeof handler === "function") {
        handler({ source: live.source, resolved, preFocus: g.preFocus }, cx);
      }
      return { outcome: "local", action: resolved.action, gesture: snapshot };
    }

    if (region === "dock" && SIDEBAR_TODO_ACTIONS.has(resolved.action)) {
      return { ...handOff(live.source, resolved, g.preFocus), gesture: snapshot };
    }

    if (region === "dock" || (region === "sidebar" && resolved.action === "detach-sidebar")) {
      const done = runDrop(live.source, resolved, { cx, preFocus: g.preFocus });
      return { outcome: "executing", action: resolved.action, done, gesture: snapshot };
    }
    return { ...handOff(live.source, resolved, g.preFocus), gesture: snapshot };
  }

  /**
   * Cancel the gesture. A string reason cancels unconditionally (armed or active). A GPUI event
   * cancels only when it is an Escape key-down or a right-button event, and only an active drag
   * unless `{ armed: true }` (then a pressed, not yet started gesture too).
   * Returns `{ cancelled, wasActive, gesture }`.
   */
  function cancel(reason = "cancel", { armed = false } = {}) {
    if (reason && typeof reason === "object") {
      if (!gesture || (!armed && !gesture.active) || !isCancelGestureEvent(reason)) {
        return { cancelled: false, wasActive: false, gesture: null };
      }
    }
    const prev = getState();
    const wasActive = Boolean(gesture?.active);
    gesture = null;
    stopEngine(typeof reason === "string" ? reason : "cancel");
    return { cancelled: Boolean(prev), wasActive, gesture: prev };
  }

  /**
   * The drop preview this region renders, from the shared transition-only drag state.
   * pane: `{ paneId, widthPx }` -> 5-zone guide; sidebar: `{ tabId }` -> tear-off indicator;
   * dock: `{}` -> `{ dock, fallback }` (slot-bar indicator and Canopy Hidden overlay).
   */
  function resolveSidebarTodoPreview(sharedState, locale) {
    const effLocale = normalizeLocale(locale);
    let addVisible = false;
    let addArmed = false;
    let removeVisible = false;
    let removeArmed = false;

    const live = gesture?.active && engine?.isDragging() ? engine.getState() : null;
    if (live?.source) {
      addVisible = isEligibleTodoAddSource(live.source, host);
      addArmed = addVisible && live.resolved?.targetRegion === "sidebar" && live.resolved?.action === "todo-add";
      removeVisible = isEligibleTodoRemoveSource(live.source);
      removeArmed =
        removeVisible && live.resolved?.targetRegion === "sidebar" && live.resolved?.action === "todo-remove";
    } else if (sharedState?.active && sharedState.source) {
      const src = sharedState.source;
      const eligibleAdd =
        typeof src.todoAddEligible === "boolean"
          ? src.todoAddEligible
          : isEligibleTodoAddSource({ ...src, origin: sharedState.origin }, host);
      addVisible = Boolean(eligibleAdd);
      addArmed = addVisible && sharedState.targetRegion === "sidebar" && sharedState.action === "todo-add";
      removeVisible = Boolean(src.todoOrigin);
      removeArmed =
        removeVisible && sharedState.targetRegion === "sidebar" && sharedState.action === "todo-remove";
    }

    return {
      addTarget: {
        visible: addVisible,
        armed: addArmed,
        label: addVisible
          ? t(effLocale, addArmed ? "sidebar.drop.todoAddArmed" : "sidebar.drop.todoAddPending")
          : null,
      },
      removeTarget: {
        visible: removeVisible,
        armed: removeArmed,
        label: removeVisible
          ? t(effLocale, removeArmed ? "sidebar.drop.todoRemoveArmed" : "sidebar.drop.todoRemovePending")
          : null,
      },
    };
  }

  function preview(query = {}) {
    const q = query && typeof query === "object" ? query : {};
    const state = port.shared?.(DRAG_SHARED_KEY) ?? null;
    const locale = readLocale(q.locale);
    if (region === "pane") {
      return resolvePaneZoneGuide(state, q.paneId ?? null, {
        excludeHeader: true,
        headerHeight: PANE_HEADER_HEIGHT_PX,
        fallbackWidth: q.widthPx,
        locale,
      });
    }
    if (region === "sidebar") {
      if (q.kind === "todo") return resolveSidebarTodoPreview(state, locale);
      return resolveSidebarDropIndicator(state, q.tabId ?? null, locale);
    }
    return {
      dock: resolveDockDropIndicator(state, locale),
      fallback: resolveFallbackDropPreview(state, locale),
    };
  }

  /**
   * Drop executor side of the handoff: call from render. `arbor-dock` consumes dock/main/detach
   * commits; `arbor-sidebar` consumes sidebar-targeted To-Do commits through `onCommit`. Each
   * region ignores commits owned by the other without touching `herdr-works.arbor.dragCommit`.
   */
  function consumeHandoff(cx, onCommit = null) {
    if ((region !== "dock" && region !== "sidebar") || !cx || !isLive()) return false;
    const commit = port.shared?.(DRAG_COMMIT_KEY);
    if (!commit || typeof commit !== "object" || !commit.commitId) return false;
    const isSidebarTodo = SIDEBAR_TODO_ACTIONS.has(commit.resolved?.action);
    if (region === "dock" && isSidebarTodo) return false;
    if (region === "sidebar" && !isSidebarTodo) return false;
    const sidebarHandler =
      region === "sidebar"
        ? typeof onCommit === "function"
          ? onCommit
          : options.onSidebarCommit
        : null;
    if (region === "sidebar" && typeof sidebarHandler !== "function") return false;
    if (commit.commitId === lastConsumedCommitId) return false;
    lastConsumedCommitId = commit.commitId;
    const age = now() - Number(commit.issuedAt);
    const fresh = Number.isFinite(age) && Math.abs(age) <= COMMIT_MAX_AGE_MS;
    cx.timer.after(0, (timerCx) => {
      if (disposed) return;
      const current = port.shared?.(DRAG_COMMIT_KEY);
      if (!current || current.commitId === commit.commitId) {
        port.setShared?.(DRAG_COMMIT_KEY, null);
      }
      if (!fresh) return;
      if (region === "sidebar") {
        sidebarHandler(commit, timerCx);
        return;
      }
      runDrop(commit.source, commit.resolved, { cx: timerCx, preFocus: commit.preFocus ?? null });
    });
    return fresh;
  }

  /**
   * Run `action` on a source right away, without a pointer gesture (hover-card and row
   * buttons). Pass `{ source }`, or `{ item }` for a sidebar tree item. Always executes here.
   */
  function drop(target, action, { cx = null, sleep = null, preFocus = null } = {}) {
    const source =
      target?.source ?? (target?.item ? buildSidebarDragSource(target.item) : null);
    if (!source || !action) return Promise.resolve({ outcome: "cancelled", reason: "no-source" });
    if (action.startsWith("detach-") && !canDetachSource(source)) {
      return Promise.resolve({ outcome: "cancelled", reason: "not-detachable" });
    }
    const resolved = {
      targetRegion: region,
      targetTabId: source.tabId ?? null,
      action,
      label: actionLabel(action, normalizeLocale(readLocale()), source.kind),
      disabled: false,
    };
    return runDrop(source, resolved, { cx, sleep, preFocus });
  }

  /** Release everything this copy registered; call from `close(cx)`. */
  function dispose() {
    if (disposed) return;
    cancel("close");
    stopEngine("close");
    if (region === "pane" && lastPaneId) removePaneHeader(lastPaneId, lastTabId);
    if (region === "sidebar") sidebarGeometry({ clear: true });
    lastPaneId = null;
    disposed = true;
  }

  return {
    press,
    move,
    release,
    cancel,
    canDrag,
    isDragging: () => Boolean(gesture?.active),
    getState,
    preview,
    geometry,
    consumeHandoff,
    drop,
    dispose,
  };
}

/**
 * Internal seam: the pure geometry, hit-testing, and preview math behind the Drag Runtime,
 * exposed only so tests can pin it down with table-driven cases. Mods must not import it
 * (enforced by tests/arbor-drag-runtime.test.js); they go through `createDragRuntime`.
 */
export const dragInternals = Object.freeze({
  PANE_DRAG_THRESHOLD_PX,
  EDGE_BAND_RATIO,
  DRAG_GEOMETRY_SYMBOL,
  DOCK_GEOMETRY_KEY,
  PANE_GEOMETRY_KEY,
  SIDEBAR_GEOMETRY_KEY,
  createDragGeometryRegistry,
  acquireDragGeometryRegistry,
  readViewportSize,
  publishDockGeometryShared,
  publishPaneGeometryShared,
  publishSidebarGeometryShared,
  computeMainWorkAreaBounds,
  reconstructPaneRects,
  hitTestPaneZone,
  hitTestDockZone,
  hitTestSidebarZone,
  computePaneZoneRects,
  isSameWorkspaceForSplit,
  isEligibleCentralDragSource,
  isEligibleDockDragSource,
  buildSidebarDragSource,
  shouldStartPaneDrag,
  isPaneClickFocus,
  resolvePaneDropIndicator,
  resolvePaneDropPreview,
  resolvePaneZoneGuide,
  resolveDockDropIndicator,
  resolveSidebarDropIndicator,
  resolveFallbackDropPreview,
});
