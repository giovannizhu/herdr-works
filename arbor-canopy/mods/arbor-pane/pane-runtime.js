// Runtime context and drag-source helpers for `arbor-pane`.
// Extracted from `arbor-pane/main.js` to keep the GPUI view module focused and well under 800 lines.

import * as herdr from "herdr";
import { DEFAULT_LOCALE, t } from "./core/i18n.js";
import { readMousePosition, readViewportSize, readViewportWidth } from "./core/pane-launch.js";

export function normalizeFolderPath(raw) {
  if (!raw || typeof raw !== "string") return "";
  const cleaned = raw.trim().replace(/\\/g, "/").replace(/\/+/g, "/");
  return cleaned.length > 1 && cleaned.endsWith("/") ? cleaned.slice(0, -1) : cleaned;
}

export function findPaneFrame(node) {
  if (!node || node.hidden) return null;
  if (node.content?.tab && node.content.pane) return node.content.pane;
  let children = node.children ?? [];
  if (node.type === "stack") {
    const visible = children.filter((child) => !child.hidden);
    children = [visible.find((child) => child.id === node.active) ?? visible[0]];
  }
  for (const child of children) {
    const frame = findPaneFrame(child);
    if (frame) return frame;
  }
  return null;
}

export function buildPaneDragSource(pane, tab, space, row, locale = DEFAULT_LOCALE) {
  const tabPanes = herdr.panes().filter((p) => p.tab === pane.tab);
  const paneCount = Math.max(1, tabPanes.length || Number(tab?.panes) || 1);
  const dockCtx = herdr.shared("herdr-works.arbor.dockContext");
  const matchedSess = Array.isArray(dockCtx?.sessions)
    ? dockCtx.sessions.find((s) => s.tabId === pane.tab)
    : null;
  const folder = normalizeFolderPath(pane.cwd || space?.folder || "");
  const workspaceKey =
    matchedSess?.workspaceKey ||
    (folder ? `${space?.machine ?? "local"}:${folder}` : null);
  const identityChip = row?.left?.find((c) => c.kind === "identity") ?? null;
  const label =
    identityChip?.detail ||
    identityChip?.programName ||
    pane.title ||
    pane.program?.name ||
    t(locale, "pane.fallback.terminal");

  return {
    kind: "pane",
    origin: "pane",
    tabId: pane.tab,
    paneId: pane.pane,
    terminal: pane.terminal ?? null,
    spaceId: space?.id ?? null,
    workspaceKey,
    machine: space?.machine ?? null,
    folder: folder || null,
    label,
    paneCount,
  };
}

export function findPaneContext() {
  const paneId = herdr.props?.()?.pane;
  const pane = herdr.panes().find((p) => p.pane === paneId) ?? null;
  if (!pane) return { pane: null, tab: null, space: null, terminal: null };

  let space = null;
  let tab = null;
  for (const sp of herdr.spaces()) {
    const foundTab = (sp.tabs ?? []).find((tb) => tb.id === pane.tab);
    if (foundTab) {
      space = sp;
      tab = foundTab;
      break;
    }
  }
  const terminal = pane.terminal
    ? (herdr.terminals().find((tm) => tm?.address === pane.terminal) ?? null)
    : null;
  return { pane, tab, space, terminal };
}

export function readPaneViewportWidth(root = globalThis) {
  return readViewportWidth(root);
}

export function readPaneViewportSize(root = globalThis) {
  return readViewportSize(root);
}

export function readPaneMousePosition(root = globalThis) {
  return readMousePosition(root);
}

export function createPaneLaunchHost() {
  return {
    spaces: () => herdr.spaces?.() ?? [],
    panes: () => herdr.panes?.() ?? [],
    home: () => herdr.home?.() ?? "",
    window: () => herdr.window?.() ?? null,
    settings: () => herdr.settings?.() ?? {},
    layout: () => herdr.layout?.() ?? null,
    shared: (key) => herdr.shared?.(key),
    setShared: (key, val) => herdr.setShared?.(key, val),
    run: (cmd, args) => herdr.run?.(cmd, args),
    openOverlay: (spec) => herdr.openOverlay?.(spec),
    knownAgents: (opts) => herdr.knownAgents?.(opts),
  };
}
