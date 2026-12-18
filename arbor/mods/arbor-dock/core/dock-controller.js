// GPUI-free Arbor Focus Dock controller (self-contained inside arbor-dock).
// Handles cross-directory Pinned Items, manual drag reordering, slot-stable Recent Sessions,
// Workspace Accent palette resolution, rich hover tooltips,
// Single-Row wheel panning, IDEA Multi-Row height calculation, traffic-light inset,
// Windows/Linux window buttons, per-space panel memory, and changed-file indicator.

import {
  ACCENT_PALETTE,
  ACCENT_PALETTE_KEYS,
  MACHINE_HOMES_SHARED_KEY,
  accentIdentityHome,
  canonicalPathIdentity,
  hashWorkspaceAccentKey,
  isLightTheme,
  isValidAccentKey,
  resolveAccentHex,
  resolveRegistryEntryAccent,
  resolveWorkspaceAccentKey,
} from "./accent.js";
import { hexAlpha } from "./color.js";
import { createSidebarChrome } from "./sidebar-chrome.js";
import {
  DOCK_DIVIDER_METRICS,
  DOCK_GEOMETRY,
  computeMultiRowHeight,
  dockHasVerticalOverflow,
  dockHeightForRows,
} from "./dock-layout.js";
import { ACCOUNT_RESTART_PROGRAMS, DOCK_MENU_LAYOUT, dockSessionMenuHeight } from "./dock-menu.js";
import { PINS_SHARED_KEY, createPinStore, normalizePinList } from "./pin-store.js";
import { isAttentionStatus, moreUrgentStatus, normalizeStatus, statusToken } from "./agent-status.js";
import { projectPaneTitle, projectSession } from "./session-projection.js";
import {
  DOCK_TABS_STORAGE_KEY,
  closeDockTabs,
  moveDockTab,
  normalizeDockTabs,
  openDockTab,
  reconcileDockTabs,
  sameDockTabs,
} from "./dock-tabs.js";
import { DEFAULT_LOCALE, createTranslator, normalizeLocale, readSharedLocale, t } from "./i18n.js";
import {
  DOCK_NAV_CLUSTER_METRICS,
  HISTORY_POPUP_MAX_ITEMS,
  MRU_SHARED_STATE_KEY,
  buildHistoryMenuOverlaySpec,
  buildMruDialogOverlaySpec,
  buildMruEntries,
  createDockHistory,
  isMruSharedStateLive,
  parseDockCommand,
} from "./dock-history.js";
import {
  MAX_VISIBLE_PANE_PIPS,
  PILL_CAPSULE_SPECS,
  VARIANT_A_RAIL_ALPHA,
  adjustGlyphForContrast,
  buildSplitPanePips,
  compositeOver,
  contrastRatio,
  isAmbiguousPillTitle,
  mixHex,
  mixHexColors,
  parseHexColor,
  relativeLuminance,
  resolveDockPillVisuals,
  resolvePanePipColor,
  resolvePillDisplayTitle,
  resolvePillHoverActionSurface,
  resolveTabTrailingActionIcon,
  resolveTabTrailingSlot,
} from "./dock-visuals.js";

export {
  ACCENT_PALETTE,
  ACCENT_PALETTE_KEYS,
  MAX_VISIBLE_PANE_PIPS,
  PILL_CAPSULE_SPECS,
  VARIANT_A_RAIL_ALPHA,
  adjustGlyphForContrast,
  buildSplitPanePips,
  compositeOver,
  contrastRatio,
  hashWorkspaceAccentKey,
  hexAlpha,
  isAmbiguousPillTitle,
  isLightTheme,
  mixHex,
  mixHexColors,
  parseHexColor,
  relativeLuminance,
  resolveAccentHex,
  resolveDockPillVisuals,
  resolvePanePipColor,
  resolvePillDisplayTitle,
  resolvePillHoverActionSurface,
  resolveTabTrailingActionIcon,
  resolveTabTrailingSlot,
  resolveWorkspaceAccentKey,
};

export const SHARED_KEYS = Object.freeze({
  SETTINGS: "herdr-works.arbor.settings",
  REGISTRY: "herdr-works.arbor.registry",
  PINS: PINS_SHARED_KEY,
  DOCK_CONTEXT: "herdr-works.arbor.dockContext",
});

// Pre-ADR 0011 per-client copy of the pin list; read once for migration, never written again.
const LEGACY_PINS_STORAGE_KEY = "arbor.pins";

export function resolveDividerVisualState({ drag = null, theme = {} } = {}) {
  const highlighted = Boolean(
    drag?.active &&
      drag.sourceZone === "recent" &&
      Number.isInteger(drag.dropSlot) &&
      drag.dropSlot >= 0,
  );
  const steadyBase = theme.muted ?? theme.border;
  const bg = highlighted ? theme.accent : hexAlpha(steadyBase, "7a");
  return {
    width: DOCK_DIVIDER_METRICS.width,
    height: DOCK_DIVIDER_METRICS.height,
    marginX: DOCK_DIVIDER_METRICS.marginX,
    radius: DOCK_DIVIDER_METRICS.radius,
    highlighted,
    bg,
  };
}

export function resolveNextSplitPane(pill, livePanes = null) {
  if (!pill || pill.kind !== "session") return null;
  const basePanes = Array.isArray(pill.splitPanes) ? pill.splitPanes : [];
  if (basePanes.length < 2) return null;

  const liveById = new Map();
  if (Array.isArray(livePanes)) {
    for (const p of livePanes) {
      if (p?.pane) liveById.set(p.pane, p);
    }
  }

  let currentIdx = basePanes.findIndex((p) => {
    const live = p.paneId ? liveById.get(p.paneId) : null;
    return live ? Boolean(live.focused) : Boolean(p.focused);
  });
  if (currentIdx < 0 && pill.paneId) {
    currentIdx = basePanes.findIndex((p) => p.paneId === pill.paneId);
  }
  if (currentIdx < 0) currentIdx = 0;

  return basePanes[(currentIdx + 1) % basePanes.length] ?? null;
}

const STATUS_LABEL_KEYS = Object.freeze({
  blocked: "common.status.blocked",
  working: "common.status.working",
  done: "common.status.done",
});

function pillStatusBadge(pill, locale = DEFAULT_LOCALE) {
  if (pill?.dormant) return { label: t(locale, "common.status.dormant"), tone: "dormant" };
  if (!isAttentionStatus(pill?.status)) return null;
  return { label: t(locale, STATUS_LABEL_KEYS[pill.status]), tone: statusToken(pill.status) };
}

function pillStatusWord(pill, locale = DEFAULT_LOCALE) {
  return pillStatusBadge(pill, locale)?.label ?? null;
}

export function buildSplitPaneDetachSource(pill, pane) {
  if (!pill || !pane) return null;
  const terminal = pane.terminal ?? pane.address ?? null;
  if (!terminal) return null;
  return {
    kind: "pane",
    origin: "dock-hover-card",
    tabId: pane.tabId ?? pill.tabId ?? pill.key ?? null,
    paneId: pane.paneId ?? null,
    terminal,
    spaceId: pane.spaceId ?? pill.spaceId ?? null,
    workspaceKey: pill.workspaceKey ?? null,
    machine: pill.machine ?? null,
    folder: pane.cwd || pill.folder || null,
    label: pane.title || pill.label || "",
    paneCount: Math.max(1, Number(pill.paneCount) || pill.splitPanes?.length || 1),
    pinned: pill.zone === "pinned",
    sourceZone: pill.zone ?? null,
  };
}

export function buildPillHoverCardModel(pill, locale = DEFAULT_LOCALE) {
  if (!pill) return null;
  const tr = createTranslator(locale);
  const base = {
    title: String(pill.label ?? ""),
    kind: pill.kind,
    accentKey: pill.accentKey,
    dormant: Boolean(pill.dormant),
    program: pill.program ?? null,
    statusBadge: pillStatusBadge(pill, tr.locale),
    workspaceName: pill.kind === "workspace" ? null : pill.workspaceName || null,
    branch: pill.branch || null,
    machineLabel: pill.machine || tr("common.host.local"),
    isRemote: Boolean(pill.machine),
    displayPath: pill.displayPath || pill.folder || "",
  };

  const rawPanes = Array.isArray(pill.splitPanes) ? pill.splitPanes : [];
  const paneCount = Math.max(rawPanes.length, Number(pill.paneCount) || 1);
  if (pill.kind === "session" && paneCount > 1 && rawPanes.length > 0) {
    return {
      ...base,
      isSplit: true,
      paneCount,
      splitPanes: rawPanes.map((pane) => ({
        paneId: pane.paneId ?? null,
        terminal: pane.terminal ?? pane.address ?? null,
        tabId: pane.tabId ?? pill.tabId ?? pill.key ?? null,
        spaceId: pane.spaceId ?? pill.spaceId ?? null,
        title: String(pane.title || pane.program?.name || tr("dock.fallback.terminal")),
        status: normalizeStatus(pane.status),
        focused: Boolean(pane.focused),
        program: pane.program ?? null,
        cwd: pane.cwd || pill.folder || "",
        branch: pane.branch || pill.branch || null,
        canDetach: Boolean(pane.terminal ?? pane.address),
      })),
    };
  }

  return base;
}

export function formatPillTooltip(pill, locale = DEFAULT_LOCALE) {
  if (!pill) return "";
  const tr = createTranslator(locale);
  const lines = [];
  const statusWord = pillStatusWord(pill, tr.locale);
  const titleLine = statusWord ? `${pill.label} · ${statusWord}` : String(pill.label ?? "");
  if (titleLine) lines.push(titleLine);

  const metaParts = [];
  if (pill.kind !== "workspace" && pill.workspaceName) {
    metaParts.push(pill.workspaceName);
  }
  if (pill.branch && pill.kind !== "branch-group") {
    metaParts.push(`⎇ ${pill.branch}`);
  }
  metaParts.push(pill.machine || tr("common.host.local"));
  lines.push(metaParts.join(" · "));

  if (pill.displayPath) {
    lines.push(pill.displayPath);
  }

  const hint =
    pill.zone === "pinned"
      ? pill.dormant
        ? tr("dock.tooltip.pinnedDormantHint")
        : tr("dock.tooltip.pinnedHint")
      : tr("dock.tooltip.recentHint");
  lines.push(hint);

  return lines.join("\n");
}

function abbreviateHome(folder, homeDir) {
  const normFolder = normalizeFolder(folder);
  const normHome = normalizeFolder(homeDir);
  if (!normFolder || !normHome) return normFolder;
  if (normFolder === normHome) return "~";
  if (normFolder.startsWith(`${normHome}/`)) {
    return `~${normFolder.slice(normHome.length)}`;
  }
  return normFolder;
}

function findNode(node, id) {
  if (!node) return null;
  if (node.id === id) return node;
  for (const child of node.children ?? []) {
    const found = findNode(child, id);
    if (found) return found;
  }
  return null;
}

function normalizeFolder(raw) {
  if (!raw || typeof raw !== "string") return "";
  const cleaned = raw.trim().replace(/\\/g, "/").replace(/\/+/g, "/");
  return cleaned.length > 1 && cleaned.endsWith("/") ? cleaned.slice(0, -1) : cleaned;
}

function folderBasename(folder) {
  if (!folder) return "~";
  if (folder === "/" || folder === "~") return folder;
  const parts = folder.split("/").filter(Boolean);
  return parts[parts.length - 1] ?? folder;
}

function normalizeDockRecentLimit(raw) {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return 3;
  return Math.max(0, Math.min(8, Math.round(raw)));
}

function normalizeDockSettings(raw) {
  const src = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  return {
    dockMode: src.dockMode === "multi-row" ? "multi-row" : "single-row",
    dockRecentLimit: normalizeDockRecentLimit(src.dockRecentLimit),
    // Right-of-divider zone is permanently locked to Dock Tabs ("tabs"); legacy "recent" normalizes cleanly.
    dockRightZone: "tabs",
  };
}

export function activeSpaceLocation(space, panes = []) {
  if (!space) return null;
  const tabIds = new Set((space.tabs ?? []).map((t) => t.id));
  const liveCwd = panes.find((p) => tabIds.has(p.tab) && p.cwd)?.cwd;
  const folder = normalizeFolder(liveCwd || space.folder || "");
  return {
    machine: space.machine ?? null,
    folder,
    key: `${space.machine ?? "local"}:${folder}`,
  };
}

function liveSpaceFolder(space, panes = []) {
  const tabIds = new Set((space.tabs ?? []).map((t) => t.id));
  const liveCwd = panes.find((p) => tabIds.has(p.tab) && p.cwd)?.cwd;
  return normalizeFolder(liveCwd || space.folder || "~") || "~";
}

function findMatchingOpenSpace({
  folder,
  machine = null,
  spaces = [],
  panes = [],
  spaceId = null,
} = {}) {
  const targetFolder = normalizeFolder(folder) || "~";
  const targetMachine = machine ?? null;

  if (spaceId) {
    const direct = spaces.find(
      (s) =>
        s.id === spaceId &&
        (s.machine ?? null) === targetMachine &&
        (liveSpaceFolder(s, panes) === targetFolder || normalizeFolder(s.folder) === targetFolder),
    );
    if (direct) return direct;
  }

  const byFolder = spaces.find(
    (s) =>
      (s.machine ?? null) === targetMachine &&
      (liveSpaceFolder(s, panes) === targetFolder || normalizeFolder(s.folder) === targetFolder),
  );
  if (byFolder) return byFolder;

  if (spaceId) {
    return spaces.find((s) => s.id === spaceId && (s.machine ?? null) === targetMachine) ?? null;
  }

  return null;
}

/**
 * Count changed entries in `git status --porcelain=v1 -z` output.
 * Handles rename/copy entries (R / C) which emit two NUL-terminated paths.
 */
export function countPorcelainZChanges(stdout) {
  if (!stdout || typeof stdout !== "string") return 0;
  const records = stdout.split("\0");
  let count = 0;
  for (let i = 0; i < records.length; i++) {
    const entry = records[i];
    if (entry.length < 3) continue;
    count += 1;
    const x = entry[0];
    const y = entry[1];
    if (x === "R" || x === "C" || y === "R" || y === "C") {
      i += 1; // skip the original path that follows rename/copy in -z format
    }
  }
  return count;
}

/**
 * The in-dock drop for a released dock pill, read from the Drag Runtime's resolved state (the
 * runtime alone hit-tests Pin Slots): `{ type: "moveToSlot" | "pin" | "moveTab", ... }`, or null
 * when the drop is not dock-local (the runtime commits or cancels it). `tabTarget` is the Dock
 * Tab under the pointer the view tracked; `position` the release point in window px.
 */
export function resolveDockLocalDrop(state, tabTarget = null, position = null) {
  const meta = state?.meta ?? null;
  const resolved = state?.resolved ?? null;
  if (!meta) return null;
  const pinSlot =
    resolved?.targetRegion === "dock" && !resolved.action && resolved.dockZone === "pinned"
      ? resolved.rawDropSlot
      : null;
  if (Number.isInteger(pinSlot)) {
    if (meta.sourceZone === "pinned") {
      return { type: "moveToSlot", from: meta.pinIndex, slot: pinSlot };
    }
    if (meta.sourceZone === "recent") return { type: "pin", item: meta.item, slot: pinSlot };
    return null;
  }
  const b = tabTarget?.bounds;
  const inTab =
    Boolean(position && b) &&
    position.x >= b.x &&
    position.x <= b.x + b.width &&
    position.y >= b.y &&
    position.y <= b.y + b.height;
  if (meta.sourceZone === "recent" && inTab && meta.item?.tabId !== tabTarget.tabId) {
    return { type: "moveTab", tabId: meta.item?.tabId, targetTabId: tabTarget.tabId, place: tabTarget.place };
  }
  return null;
}

export function computeLightsPadding(layout, win, zoom = 1) {
  if (
    win?.platform !== "macos" ||
    win?.titlebar !== "none" ||
    win?.fullscreen ||
    !Array.isArray(layout?.traffic_lights)
  ) {
    return DOCK_GEOMETRY.row1PadLeft;
  }
  const sidebar = findNode(layout, "sidebar");
  const sidebarWidth = sidebar?.hidden ? 0 : (sidebar?.size?.px ?? 0);
  const scale = Number.isFinite(zoom) && zoom > 0 ? zoom : 1;
  const inset = (layout.traffic_lights[0] + DOCK_GEOMETRY.trafficLightsClearance) / scale - sidebarWidth;
  return Math.max(DOCK_GEOMETRY.row1PadLeft, inset);
}

function buildFallbackContext(
  snapshot = {},
  registryDoc = null,
  machineHomes = null,
  locale = DEFAULT_LOCALE,
) {
  const { spaces = [], panes = [], agents = [], home = null } = snapshot;
  const regWorkspaces = registryDoc?.workspaces ?? {};
  const regColors = registryDoc?.workspaceColors ?? null;
  const panesByTab = new Map();
  for (const p of panes) {
    if (!panesByTab.has(p.tab)) panesByTab.set(p.tab, []);
    panesByTab.get(p.tab).push(p);
  }
  const labels = { terminal: t(locale, "dock.fallback.terminal"), agent: t(locale, "sidebar.agent.defaultTitle") };

  const workspacesByKey = new Map();
  const sessions = [];

  for (const sp of spaces) {
    const loc = activeSpaceLocation(sp, panes);
    const key = loc?.key ?? `${sp.machine ?? "local"}:${normalizeFolder(sp.folder || "")}`;
    const folder = loc?.folder ?? normalizeFolder(sp.folder || "");
    const wsName = sp.name || folderBasename(folder);
    const wsDisplayPath = sp.machine ? folder : abbreviateHome(folder, home);
    const { accentKey: wsAccentKey, accentCustom: wsAccentCustom } = resolveRegistryEntryAccent(
      regWorkspaces[key] ?? { folder },
      regColors,
      accentIdentityHome(sp.machine, home, machineHomes),
    );
    const wsSessions = [];

    for (const tab of sp.tabs ?? []) {
      const tabPanes = panesByTab.get(tab.id) ?? [];
      // Same projection as the sidebar. Explicit renames are not needed here: this fallback
      // only runs without the sidebar's `herdr-works.arbor.dockContext`, and only the sidebar renames.
      const { leadPane, leadAgent, title, genericTitle, status } = projectSession(tab, { panes: tabPanes, agents, labels });
      const focused =
        Boolean(leadAgent?.focused || leadPane?.focused) ||
        tabPanes.some((p) => p.focused) ||
        (Boolean(sp.active) && Boolean(tab.active));
      const changedAt = tab.changed_at ?? tab.settled_at ?? tab.working_since ?? 0;
      const sessFolder = normalizeFolder(
        leadPane?.cwd || tabPanes.find((p) => p.cwd)?.cwd || folder,
      );
      const sessDisplayPath = sp.machine ? sessFolder : abbreviateHome(sessFolder, home);
      const sameAsSpaceFolder = normalizeFolder(sp.folder || "") === sessFolder;
      const sessBranch =
        leadPane?.branch ||
        tabPanes.find((p) => p.branch)?.branch ||
        (sameAsSpaceFolder ? sp.branch : null) ||
        null;

      const sess = {
        key: tab.id,
        tabId: tab.id,
        spaceId: sp.id,
        paneId: leadAgent?.pane ?? leadPane?.pane ?? null,
        address: leadAgent?.address ?? leadPane?.terminal ?? null,
        paneCount: Math.max(1, tabPanes.length || Number(tab.panes) || 1),
        workspaceKey: key,
        workspaceName: wsName,
        accentKey: wsAccentKey,
        accentCustom: wsAccentCustom,
        branch: sessBranch,
        folder: sessFolder,
        displayPath: sessDisplayPath,
        machine: sp.machine ?? null,
        title,
        genericTitle,
        status,
        focused,
        program: leadAgent?.program ?? leadPane?.program ?? null,
        _changedAt: changedAt,
      };
      wsSessions.push(sess);
      sessions.push(sess);
    }

    let aggStatus = normalizeStatus(sp.status);
    for (const s of wsSessions) {
      aggStatus = moreUrgentStatus(aggStatus, s.status);
    }

    const latest =
      wsSessions.length > 0
        ? [...wsSessions].sort((a, b) => (b._changedAt ?? 0) - (a._changedAt ?? 0))[0]
        : null;
    const wsSameAsSpaceFolder = normalizeFolder(sp.folder || "") === folder;
    const inlineBranch =
      (wsSameAsSpaceFolder ? sp.branch : null) ||
      wsSessions.find((s) => s.branch)?.branch ||
      null;

    if (!workspacesByKey.has(key)) {
      workspacesByKey.set(key, {
        key,
        name: wsName,
        folder,
        displayPath: wsDisplayPath,
        machine: sp.machine ?? null,
        dormant: false,
        active: Boolean(sp.active),
        status: aggStatus,
        primarySpaceId: sp.id,
        accentKey: wsAccentKey,
        accentCustom: wsAccentCustom,
        inlineBranch,
        latestSession: latest
          ? {
              tabId: latest.tabId,
              paneId: latest.paneId,
              spaceId: latest.spaceId,
              address: latest.address,
            }
          : null,
      });
    } else {
      const existing = workspacesByKey.get(key);
      if (sp.active) {
        existing.active = true;
        existing.primarySpaceId = sp.id;
      }
      existing.status = moreUrgentStatus(existing.status, aggStatus);
      if (!existing.inlineBranch && inlineBranch) {
        existing.inlineBranch = inlineBranch;
      }
      if (latest && !existing.latestSession) {
        existing.latestSession = {
          tabId: latest.tabId,
          paneId: latest.paneId,
          spaceId: latest.spaceId,
          address: latest.address,
        };
      }
    }
  }

  // Merge dormant workspaces from registry if available
  for (const entry of Object.values(regWorkspaces)) {
    if (!entry || entry.lifecycle === "archived") continue;
    if (workspacesByKey.has(entry.key)) continue;
    const entryFolder = normalizeFolder(entry.folder);
    const entryAccent = resolveRegistryEntryAccent(
      entry,
      regColors,
      accentIdentityHome(entry.machine, home, machineHomes),
    );
    workspacesByKey.set(entry.key, {
      key: entry.key,
      name: entry.name || folderBasename(entryFolder),
      folder: entryFolder,
      displayPath: entry.machine ? entryFolder : abbreviateHome(entryFolder, home),
      machine: entry.machine ?? null,
      dormant: true,
      active: false,
      status: null,
      primarySpaceId: null,
      accentKey: entryAccent.accentKey,
      accentCustom: entryAccent.accentCustom,
      inlineBranch: null,
      latestSession: null,
    });
  }

  return {
    workspaces: [...workspacesByKey.values()],
    sessions,
  };
}

const PANEL_DEFS = [
  { id: "files", labelKey: "dock.panel.files", icon: "mods/files/file.svg" },
  { id: "changes", labelKey: "dock.panel.changes", icon: "mods/changes/changes.svg" },
];

export function createDockController(host = {}, options = {}) {
  const readOnly = Boolean(host?.readOnly);
  let panels = {};
  if (!readOnly) {
    try {
      const stored = host.readStorage?.("arbor.panels");
      if (stored && typeof stored === "object" && !Array.isArray(stored)) {
        panels = { ...stored };
      }
    } catch {
      panels = {};
    }
  }

  let currentSpaceId;
  let pending = null;
  let recentSlots = [];
  // Recent mode: Sessions the user dismissed stay hidden until they are visited again.
  const dismissedRecentTabIds = new Set();
  // Dock Tabs mode: open tabs in user order, kept per client in localStorage.
  let dockTabs = readOnly ? [] : normalizeDockTabs(host.readStorage?.(DOCK_TABS_STORAGE_KEY));
  let lastRightZone = "tabs";
  const closingTabIds = new Set();
  const visitedAtByTabId = new Map();
  let visitSeq = 0;
  let lastFocusedTabId = null;
  let lastRequestedTabsPx = null;
  const dockHistory = createDockHistory();
  const pendingHistoryNavTargets = new Set();
  let pendingActiveTabId = null;
  let lastLiveSessionsByTabId = new Map();
  let lastPinnedSessionKeys = new Set();
  let mruOpenSeq = 0;
  let lastMruOverlayId = null;
  const sidebarChrome = createSidebarChrome(host, options.sidebarChromeState ? { state: options.sidebarChromeState } : {});

  /** `sidebar_button` mode sync through the VM-wide Sidebar Chrome owner. */
  function syncSidebarMode(snapshot = {}) {
    if (readOnly) return false;
    return sidebarChrome.sync(snapshot);
  }

  function restoreSidebar(snapshot = {}) {
    sidebarChrome.restore(snapshot);
  }

  // The Pin Store (ADR 0011). The dock has no durable port: the sidebar persists the live list
  // into the Workspace registry. Its legacy localStorage copy is merged in once and cleared.
  // Read-only overlay controllers skip writes and legacy migration completely.
  const pins = createPinStore(
    readOnly
      ? {
          readShared: () => host.shared?.(SHARED_KEYS.PINS),
          setShared: null,
          legacy: null,
        }
      : {
          readShared: () => host.shared?.(SHARED_KEYS.PINS),
          setShared: (list) => host.setShared?.(SHARED_KEYS.PINS, list),
          legacy: {
            read: () => host.readStorage?.(LEGACY_PINS_STORAGE_KEY),
            clear: () => host.writeStorage?.(LEGACY_PINS_STORAGE_KEY, null),
          },
        },
  );
  // Dock-local consequences of this dock's own pin ops.
  pins.subscribe(({ op, next, changed }) => {
    if (op?.type === "reconcileMerge" && op.sourceTabId) {
      recentSlots = recentSlots.filter((id) => id !== op.sourceTabId);
      visitedAtByTabId.delete(op.sourceTabId);
    }
    const pinnedTabIds = new Set(next.filter((p) => p.kind === "session").map((p) => p.key));
    const settled = [op?.type === "pin" ? op.item?.tabId ?? op.item?.key : null, op?.target?.tabId];
    recentSlots = recentSlots.filter((id) => !(settled.includes(id) && pinnedTabIds.has(id)));
    if (!changed) return;
    // In Dock Tabs mode an unpinned Session stays in the dock as a tab instead of vanishing.
    if (op?.type === "unpin" && op.kind === "session" && op.reopenAsTab !== false && lastRightZone === "tabs") {
      setDockTabs(openDockTab(dockTabs, op.key));
    }
    invalidateBounds();
  });

  function setDockTabs(next) {
    if (readOnly) return dockTabs;
    if (sameDockTabs(next, dockTabs)) return dockTabs;
    dockTabs = next;
    host.writeStorage?.(DOCK_TABS_STORAGE_KEY, next);
    return dockTabs;
  }

  // Pins or dock pills changed: the view-owned Dock Layout drops its recorded pill bounds.
  function invalidateBounds() {
    host.invalidateLayout?.();
  }

  // `snapshot.wrappedHeight` is the view-measured logical height of the Multi-Row pill strip.
  function syncDockHeight(snapshot = {}) {
    const dockSettings = readDockSettings(snapshot);
    const targetPx =
      dockSettings.dockMode === "multi-row"
        ? computeMultiRowHeight(snapshot.wrappedHeight)
        : dockHeightForRows(1);
    const tabsNode = findNode(snapshot.layout, "tabs");
    if (!tabsNode) return targetPx;
    const currentPx = tabsNode.size?.px ?? dockHeightForRows(1);
    if (currentPx === targetPx) {
      lastRequestedTabsPx = null;
      return targetPx;
    }
    if (lastRequestedTabsPx !== targetPx) {
      lastRequestedTabsPx = targetPx;
      host.run?.("layout.resize", { id: "tabs", px: targetPx });
    }
    return targetPx;
  }

  function persistPanels() {
    if (readOnly) return;
    try {
      host.writeStorage?.("arbor.panels", { ...panels });
    } catch {}
  }

  function readDockLocale(snapshot = {}) {
    if (typeof snapshot.locale === "string" && snapshot.locale.trim()) {
      return normalizeLocale(snapshot.locale);
    }
    if (snapshot.arborSettings && typeof snapshot.arborSettings === "object" && "locale" in snapshot.arborSettings) {
      return normalizeLocale(snapshot.arborSettings.locale);
    }
    return readSharedLocale(host);
  }

  function readDockSettings(snapshot = {}) {
    const sharedSettings = host.shared?.(SHARED_KEYS.SETTINGS);
    return normalizeDockSettings(snapshot.arborSettings ?? sharedSettings);
  }

  function readMachineHomes(snapshot = {}) {
    return snapshot.machineHomes ?? host.shared?.(MACHINE_HOMES_SHARED_KEY) ?? null;
  }

  function resolveContext(snapshot = {}, locale = DEFAULT_LOCALE) {
    const ctx = snapshot.dockContext ?? host.shared?.(SHARED_KEYS.DOCK_CONTEXT);
    if (ctx && Array.isArray(ctx.workspaces) && Array.isArray(ctx.sessions)) {
      return ctx;
    }
    const reg = snapshot.registry ?? host.shared?.(SHARED_KEYS.REGISTRY);
    return buildFallbackContext(snapshot, reg, readMachineHomes(snapshot), locale);
  }

  function syncPanel(snapshot = {}) {
    const { spaces = [], layout = null, enabledPanels, now = Date.now() } = snapshot;
    const space = spaces.find((s) => s.active) ?? null;
    const panel = findNode(layout, "panel");
    const body = findNode(layout, "panel-body");
    if (!space || !panel) return;

    const enabled = Array.isArray(enabledPanels)
      ? enabledPanels
      : (host.shared?.("workspace.panels") ?? ["files", "changes"]);

    const currentOpen = panel.hidden ? null : (body?.active ?? null);

    if (space.id !== currentSpaceId) {
      const first = currentSpaceId === undefined;
      currentSpaceId = space.id;
      pending = null;
      if (!(first && !(space.id in panels))) {
        const stored = panels[space.id] ?? null;
        const want = enabled.includes(stored) ? stored : null;
        if (want !== currentOpen) {
          pending = { want, until: now + 1000 };
          if (want) {
            host.run?.("layout.select", { stack: "panel-body", child: want });
            host.run?.("layout.show", { id: "panel" });
          } else {
            host.run?.("layout.hide", { id: "panel" });
          }
          return;
        }
      }
    }

    if (pending) {
      if (pending.want !== currentOpen && now < pending.until) return;
      pending = null;
    }

    if (panels[space.id] === currentOpen) return;
    panels[space.id] = currentOpen;
    persistPanels();
  }

  function project(snapshot = {}) {
    const {
      spaces = [],
      panes = [],
      agents = [],
      layout = null,
      window: win = null,
      settings = null,
      enabledPanels,
      dirtyRepos = {},
    } = snapshot;

    const zoom = settings?.zoom ?? 1;
    const lightsPadding = computeLightsPadding(layout, win, zoom);
    const activeSpace = spaces.find((s) => s.active) ?? null;
    const location = activeSpaceLocation(activeSpace, panes);
    const panel = findNode(layout, "panel");
    const body = findNode(layout, "panel-body");
    const dockSettings = readDockSettings(snapshot);
    const locale = readDockLocale(snapshot);

    const enabled = Array.isArray(enabledPanels)
      ? enabledPanels
      : (host.shared?.("workspace.panels") ?? ["files", "changes"]);

    const changedCount = location ? (Number(dirtyRepos[location.key]) || 0) : 0;

    const panelButtons = PANEL_DEFS.filter((def) => enabled.includes(def.id)).map((def) => ({
      id: def.id,
      label: t(locale, def.labelKey),
      icon: def.icon,
      active: Boolean(panel && !panel.hidden && body?.active === def.id),
      changedCount: def.id === "changes" ? changedCount : 0,
      hasChanges: def.id === "changes" && changedCount > 0,
    }));

    const context = resolveContext(snapshot, locale);
    const regDoc = snapshot.registry ?? host.shared?.(SHARED_KEYS.REGISTRY);
    const regWorkspaces = regDoc?.workspaces ?? {};
    const paneById = new Map(panes.map((p) => [p.pane, p]));
    const panesByTab = new Map();
    const paneCountByTab = new Map();
    for (const p of panes) {
      if (!p?.tab) continue;
      if (!panesByTab.has(p.tab)) panesByTab.set(p.tab, []);
      panesByTab.get(p.tab).push(p);
      paneCountByTab.set(p.tab, (paneCountByTab.get(p.tab) ?? 0) + 1);
    }
    const agentByPane = new Map();
    for (const a of agents) {
      if (a?.pane) agentByPane.set(a.pane, a);
    }
    const splitLabels = {
      terminal: t(locale, "dock.fallback.terminal"),
      agent: t(locale, "sidebar.agent.defaultTitle"),
    };
    const tabById = new Map();
    for (const sp of spaces) {
      for (const tb of sp.tabs ?? []) {
        if (tb?.id) tabById.set(tb.id, tb);
      }
    }
    const spaceById = new Map(spaces.map((s) => [s.id, s]));
    const wsByKey = new Map(context.workspaces.map((w) => [w.key, w]));
    const groupByKey = new Map((context.branchGroups ?? []).map((g) => [g.key, g]));
    const sessionByTabId = new Map(context.sessions.map((s) => [s.tabId, s]));
    const rawPins = Array.isArray(snapshot.pins) ? normalizePinList(snapshot.pins) : pins.read();

    for (const tabId of [...closingTabIds]) {
      if (!sessionByTabId.has(tabId)) closingTabIds.delete(tabId);
    }

    // The shared registry (canonical identity + LWW `workspaceColors`) is authoritative so a
    // pick in any window reflects immediately; the sidebar's dockContext accent comes next.
    const regColors = regDoc?.workspaceColors ?? null;
    const machineHomes = readMachineHomes(snapshot);
    const resolveEffectiveAccent = (wsKey, fallbackAccentKey, fallbackAccentCustom = false) => {
      const regEntry = wsKey ? regWorkspaces[wsKey] : null;
      if (regEntry) {
        const resolved = resolveRegistryEntryAccent(
          regEntry,
          regColors,
          accentIdentityHome(regEntry.machine, snapshot.home, machineHomes),
        );
        if (regEntry.accentIdentity || resolved.accentCustom || !isValidAccentKey(fallbackAccentKey)) {
          return { accentKey: resolved.accentKey, accentCustom: resolved.accentCustom };
        }
      }
      if (isValidAccentKey(fallbackAccentKey)) {
        return { accentKey: fallbackAccentKey, accentCustom: Boolean(fallbackAccentCustom) };
      }
      return {
        accentKey: resolveWorkspaceAccentKey(canonicalPathIdentity(wsKey ?? "", snapshot.home)),
        accentCustom: false,
      };
    };

    const resolveSessionMeta = (sess, fallbackWsKey = null) => {
      const wsKey = sess.workspaceKey ?? fallbackWsKey ?? null;
      const ws = wsKey ? wsByKey.get(wsKey) : null;
      const pane = sess.paneId ? paneById.get(sess.paneId) : null;
      const space = sess.spaceId ? spaceById.get(sess.spaceId) : null;
      const accent = resolveEffectiveAccent(
        wsKey ?? sess.key ?? sess.tabId,
        sess.accentKey ?? ws?.accentKey ?? null,
        sess.accentCustom ?? ws?.accentCustom,
      );
      const folder = sess.folder || pane?.cwd || ws?.folder || space?.folder || "~";
      const normFolder = normalizeFolder(folder);
      const sameAsSpaceFolder = Boolean(
        space && normalizeFolder(space.folder || "") === normFolder,
      );
      const sameAsWsFolder = Boolean(ws && normalizeFolder(ws.folder || "") === normFolder);
      const branch =
        sess.branch ??
        pane?.branch ??
        (sameAsSpaceFolder ? space?.branch : null) ??
        (sameAsWsFolder ? ws?.inlineBranch : null) ??
        null;
      const displayPath =
        sess.displayPath ||
        ws?.displayPath ||
        (sess.machine ? normFolder : abbreviateHome(folder, snapshot.home));
      return {
        wsKey,
        workspaceName: sess.workspaceName ?? ws?.name ?? null,
        accentKey: accent.accentKey,
        accentCustom: accent.accentCustom,
        branch,
        folder,
        displayPath,
      };
    };

    const buildSessionPill = (sess, meta, { zone, pinIndex = null }) => {
      const liveTabPanes = panesByTab.get(sess.tabId);
      const rawTabPanes =
        liveTabPanes && liveTabPanes.length > 0
          ? liveTabPanes
          : Array.isArray(sess.splitPanes)
            ? sess.splitPanes
            : [];
      const splitPanes = rawTabPanes.map((p) => {
        const pId = p.pane ?? p.paneId ?? null;
        const ag = pId ? (agentByPane.get(pId) ?? null) : null;
        const program = ag?.program ?? p.program ?? null;
        const title = projectPaneTitle(p, ag, splitLabels);
        return {
          paneId: pId,
          terminal: ag?.address ?? p.terminal ?? p.address ?? null,
          tabId: p.tab ?? p.tabId ?? sess.tabId,
          spaceId: sess.spaceId ?? null,
          title,
          status: normalizeStatus(ag?.status ?? p.status),
          focused: Boolean(ag?.focused || p.focused),
          program,
          cwd: p.cwd || meta.folder || "",
          branch: p.branch || meta.branch || null,
        };
      });
      const liveCount = paneCountByTab.get(sess.tabId);
      const tabInfo = tabById.get(sess.tabId);
      const paneCount = Math.max(
        1,
        splitPanes.length,
        Number(liveCount) || Number(tabInfo?.panes) || Number(sess.paneCount) || 1,
      );
      const pill = {
        id: `session:${sess.tabId}`,
        zone,
        ...(pinIndex !== null ? { pinIndex } : {}),
        kind: "session",
        key: sess.tabId,
        tabId: sess.tabId,
        spaceId: sess.spaceId,
        paneId: sess.paneId,
        address: sess.address ?? null,
        paneCount,
        splitPanes,
        workspaceKey: meta.wsKey,
        workspaceName: sess.workspaceName ?? meta.workspaceName ?? null,
        accentKey: meta.accentKey,
        accentCustom: meta.accentCustom,
        branch: meta.branch,
        folder: meta.folder,
        displayPath: meta.displayPath,
        machine: sess.machine ?? null,
        label: sess.title,
        genericTitle: Boolean(sess.genericTitle),
        dormant: false,
        focused: Boolean(sess.focused),
        status: sess.status,
        program: sess.program ?? null,
      };
      pill.tooltip = formatPillTooltip(pill, locale);
      pill.hoverCard = buildPillHoverCardModel(pill, locale);
      return pill;
    };

    // A pinned Branch Group (one worktree checkout, ADR 0009) is live while the sidebar publishes
    // it with Sessions; otherwise it reads as dormant and opens the Workspace menu on its folder.
    const buildBranchGroupPill = (pin, group, workspaces, pinIndex) => {
      const ws = workspaces.get(group?.workspaceKey ?? pin.workspaceKey) ?? null;
      const folder = group?.folder || pin.folder || "~";
      const machine = group?.machine ?? pin.machine ?? ws?.machine ?? null;
      const accent = resolveEffectiveAccent(
        ws?.key ?? pin.workspaceKey ?? pin.key,
        group?.accentKey ?? ws?.accentKey ?? null,
        group?.accentCustom ?? ws?.accentCustom,
      );
      const latestSession = group?.latestSession ?? null;
      const dormant = !latestSession;
      const branch = group?.branch || pin.branch || null;
      const pill = {
        id: `branch-group:${pin.key}`,
        zone: "pinned",
        pinIndex,
        kind: "branch-group",
        key: pin.key,
        workspaceKey: ws?.key ?? pin.workspaceKey ?? null,
        workspaceName: group?.workspaceName || ws?.name || null,
        accentKey: accent.accentKey,
        accentCustom: accent.accentCustom,
        branch,
        label: branch || folderBasename(folder) || folder,
        folder,
        displayPath:
          group?.displayPath ||
          (machine ? normalizeFolder(folder) : abbreviateHome(folder, snapshot.home)),
        machine,
        dormant,
        focused: false,
        status: dormant ? null : (group?.status ?? null),
        primarySpaceId: group?.primarySpaceId ?? null,
        latestSession,
        program: null,
      };
      pill.tooltip = formatPillTooltip(pill, locale);
      pill.hoverCard = buildPillHoverCardModel(pill, locale);
      return pill;
    };

    const pinnedItems = [];
    const pinnedWorkspaceKeys = new Set();
    const pinnedSessionKeys = new Set();
    for (let i = 0; i < rawPins.length; i += 1) {
      const pin = rawPins[i];
      if (pin.kind === "workspace") {
        pinnedWorkspaceKeys.add(pin.key);
        const ws = wsByKey.get(pin.key);
        if (!ws) continue;
        const space = ws.primarySpaceId ? spaceById.get(ws.primarySpaceId) : null;
        const accent = resolveEffectiveAccent(ws.key, ws.accentKey ?? null, ws.accentCustom);
        const branch =
          "inlineBranch" in ws
            ? (ws.inlineBranch ?? null)
            : (ws.branch ?? space?.branch ?? null);
        const folder = ws.folder || space?.folder || "~";
        const displayPath =
          ws.displayPath ||
          (ws.machine ? normalizeFolder(folder) : abbreviateHome(folder, snapshot.home));
        const pill = {
          id: `workspace:${ws.key}`,
          zone: "pinned",
          pinIndex: i,
          kind: "workspace",
          key: ws.key,
          workspaceKey: ws.key,
          accentKey: accent.accentKey,
          accentCustom: accent.accentCustom,
          branch,
          label: ws.name,
          folder,
          displayPath,
          machine: ws.machine ?? null,
          dormant: Boolean(ws.dormant),
          focused: Boolean(ws.active && !ws.dormant),
          status: ws.dormant ? null : ws.status,
          primarySpaceId: ws.primarySpaceId ?? null,
          latestSession: ws.latestSession ?? null,
          program: null,
        };
        pill.tooltip = formatPillTooltip(pill, locale);
        pill.hoverCard = buildPillHoverCardModel(pill, locale);
        pinnedItems.push(pill);
      } else if (pin.kind === "branch-group") {
        pinnedItems.push(buildBranchGroupPill(pin, groupByKey.get(pin.key) ?? null, wsByKey, i));
      } else if (pin.kind === "session") {
        pinnedSessionKeys.add(pin.key);
        const sess = sessionByTabId.get(pin.key);
        // Live Session pins only render while that Session is still alive.
        if (!sess || closingTabIds.has(pin.key)) continue;
        const meta = resolveSessionMeta(sess, pin.workspaceKey);
        pinnedItems.push(buildSessionPill(sess, meta, { zone: "pinned", pinIndex: i }));
      }
    }

    for (const tabId of [...visitedAtByTabId.keys()]) {
      if (!sessionByTabId.has(tabId) || closingTabIds.has(tabId)) visitedAtByTabId.delete(tabId);
    }

    const focusedSession =
      context.sessions.find((s) => s.focused && !closingTabIds.has(s.tabId)) ?? null;
    const focusedTabId = focusedSession?.tabId ?? null;
    if (focusedTabId && (focusedTabId !== lastFocusedTabId || !visitedAtByTabId.has(focusedTabId))) {
      visitSeq += 1;
      visitedAtByTabId.set(focusedTabId, visitSeq);
    }
    const focusMoved = Boolean(focusedTabId) && focusedTabId !== lastFocusedTabId;
    if (focusMoved) dismissedRecentTabIds.delete(focusedTabId);
    lastFocusedTabId = focusedTabId;
    for (const tabId of [...dismissedRecentTabIds]) {
      if (!sessionByTabId.has(tabId)) dismissedRecentTabIds.delete(tabId);
    }

    const liveReady = context.sessions.length > 0 || (snapshot.spaces?.length ?? 0) > 0;
    const liveSessionMap = new Map();
    for (const sess of context.sessions) {
      if (!sess?.tabId || closingTabIds.has(sess.tabId)) continue;
      const meta = resolveSessionMeta(sess);
      liveSessionMap.set(sess.tabId, {
        tabId: sess.tabId,
        spaceId: sess.spaceId ?? null,
        paneId: sess.paneId ?? null,
        address: sess.address ?? null,
        title: sess.title ?? "",
        label: sess.title ?? "",
        workspaceKey: meta.wsKey,
        workspaceName: sess.workspaceName ?? meta.workspaceName ?? null,
        branch: meta.branch,
        folder: meta.folder,
        displayPath: meta.displayPath,
        machine: sess.machine ?? null,
        accentKey: meta.accentKey,
        status: sess.status ?? null,
        program: sess.program ?? null,
        focused: Boolean(sess.focused),
        _changedAt: sess._changedAt ?? 0,
      });
    }
    const liveTabIds = new Set(liveSessionMap.keys());
    if (liveReady) {
      dockHistory.prune(liveTabIds);
      for (const id of [...pendingHistoryNavTargets]) {
        if (!liveTabIds.has(id)) pendingHistoryNavTargets.delete(id);
      }
      if (pendingActiveTabId && !liveTabIds.has(pendingActiveTabId)) {
        pendingActiveTabId = null;
      }
    }
    if (focusedTabId && liveTabIds.has(focusedTabId)) {
      if (focusedTabId === pendingActiveTabId) {
        pendingActiveTabId = null;
      }
      const inMru = dockHistory.snapshot().mru.includes(focusedTabId);
      if (focusMoved || !inMru) {
        if (pendingHistoryNavTargets.has(focusedTabId)) {
          pendingHistoryNavTargets.delete(focusedTabId);
          if (dockHistory.currentTarget() === focusedTabId) {
            pendingHistoryNavTargets.clear();
          }
          dockHistory.recordVisit(focusedTabId, { pushHistory: false });
        } else {
          pendingHistoryNavTargets.clear();
          pendingActiveTabId = null;
          dockHistory.recordVisit(focusedTabId, { pushHistory: true });
        }
      }
    }
    lastLiveSessionsByTabId = liveSessionMap;
    lastPinnedSessionKeys = new Set(pinnedSessionKeys);

    const rightZone = "tabs";
    lastRightZone = rightZone;
    const recentLimit = dockSettings.dockRecentLimit;
    if (!readOnly) {
      setDockTabs(
        reconcileDockTabs(dockTabs, {
          liveTabIds: new Set(sessionByTabId.keys()),
          pinnedTabIds: pinnedSessionKeys,
          closingTabIds,
          visitedTabId: focusMoved ? focusedTabId : null,
          // Drop tabs of ended Sessions only once live state has loaded.
          ready: context.sessions.length > 0 || (snapshot.spaces?.length ?? 0) > 0,
        }),
      );
    }

    const recentItems = [];
    for (const tabId of dockTabs) {
      const sess = sessionByTabId.get(tabId);
      if (!sess || closingTabIds.has(tabId)) continue;
      const meta = resolveSessionMeta(sess);
      const pill = buildSessionPill(sess, meta, { zone: "recent" });
      pill.closeAction = "close-tab";
      recentItems.push(pill);
    }
    for (const pill of pinnedItems) pill.closeAction = "unpin";

    const showDivider = pinnedItems.length > 0 && recentItems.length > 0;
    const wrappedHeight = snapshot.wrappedHeight;
    const targetDockHeight =
      dockSettings.dockMode === "multi-row"
        ? computeMultiRowHeight(wrappedHeight)
        : dockHeightForRows(1);
    const verticalOverflow =
      dockSettings.dockMode === "multi-row" && dockHasVerticalOverflow(wrappedHeight);

    const histSnap = dockHistory.snapshot();
    const backTabId = dockHistory.backTarget(liveTabIds);
    const forwardTabId = dockHistory.forwardTarget(liveTabIds);
    const prevMruTabId = dockHistory.previousMruTarget(focusedTabId, liveTabIds);
    const backTarget = backTabId ? (liveSessionMap.get(backTabId) ?? null) : null;
    const forwardTarget = forwardTabId ? (liveSessionMap.get(forwardTabId) ?? null) : null;
    const previousMruTarget = prevMruTabId ? (liveSessionMap.get(prevMruTabId) ?? null) : null;
    const showRestoreSidebar = Boolean(findNode(layout, "sidebar")?.hidden);

    return {
      locale,
      lightsPadding,
      leadingOffset: DOCK_NAV_CLUSTER_METRICS.leadingOffset,
      showRestoreSidebar,
      dockMode: dockSettings.dockMode,
      dockRecentLimit: recentLimit,
      dockRightZone: rightZone,
      targetDockHeight,
      verticalOverflow,
      pinnedItems,
      recentItems,
      showDivider,
      nav: {
        history: histSnap.history,
        historyIndex: histSnap.historyIndex,
        mru: histSnap.mru,
        backTarget,
        forwardTarget,
        previousMruTarget,
        canGoBack: Boolean(backTarget),
        canGoForward: Boolean(forwardTarget),
        hasLiveSessions: liveSessionMap.size > 0,
      },
      activeSpace: activeSpace
        ? {
            id: activeSpace.id,
            name: activeSpace.name,
            machine: activeSpace.machine ?? null,
            folder: location?.folder ?? activeSpace.folder ?? "",
            key: location?.key ?? null,
          }
        : null,
      panelButtons,
      windowButtons: {
        show: Boolean(win?.buttons),
        platform: win?.platform ?? "linux",
        maximized: Boolean(win?.maximized),
      },
    };
  }

  function sync(snapshot = {}) {
    syncSidebarMode(snapshot);
    syncPanel(snapshot);
    syncDockHeight(snapshot);
    return project(snapshot);
  }

  function activatePill(pill, options = {}) {
    if (!pill) return;
    if (pill.kind === "workspace" || pill.kind === "branch-group") {
      if (pill.dormant) {
        openWorkspaceMenu(pill, options.at ?? null);
        return;
      }
      if (pill.latestSession?.paneId) {
        host.run?.("pane.focus", { pane: pill.latestSession.paneId });
        return;
      }
      if (pill.latestSession?.tabId) {
        host.run?.("tab.select", { id: pill.latestSession.tabId });
        return;
      }
      if (pill.primarySpaceId) {
        host.run?.("space.select", { id: pill.primarySpaceId });
      }
      return;
    }

    if (pill.kind === "session") {
      const tabId = pill.tabId ?? pill.key;
      if (tabId) {
        visitSeq += 1;
        visitedAtByTabId.set(tabId, visitSeq);
      }
      if (pill.focused && (pill.paneCount > 1 || (pill.splitPanes?.length ?? 0) > 1)) {
        const nextPane = resolveNextSplitPane(pill, options.panes ?? null);
        if (nextPane?.paneId) {
          host.run?.("pane.focus", { pane: nextPane.paneId });
          return;
        }
        if (nextPane?.terminal) {
          host.run?.("pane.focus", { terminal: nextPane.terminal });
          return;
        }
      }
      if (pill.paneId) {
        host.run?.("pane.focus", { pane: pill.paneId });
        return;
      }
      if (pill.tabId) {
        host.run?.("tab.select", { id: pill.tabId });
        return;
      }
      if (pill.spaceId) {
        host.run?.("space.select", { id: pill.spaceId });
      }
    }
  }

  /** The Workspace menu popup (hosted by arbor-sidebar) for a Workspace or Branch Group pill. */
  function openWorkspaceMenu(pill, at = null) {
    if (!pill || (pill.kind !== "workspace" && pill.kind !== "branch-group")) return false;
    const primarySpaceId = pill.primarySpaceId ?? null;
    host.openOverlay?.({
      mod: "arbor-sidebar",
      kind: "popup",
      width: 276,
      height: 440,
      ...(at ? { at } : {}),
      props: {
        overlayMode: "workspace-menu",
        workspaceKey: pill.kind === "workspace" ? pill.key : (pill.workspaceKey ?? pill.key),
        workspaceName: pill.kind === "workspace" ? pill.label : (pill.workspaceName ?? pill.label),
        displayPath: pill.displayPath ?? pill.folder ?? "",
        folder: pill.folder ?? "",
        machine: pill.machine ?? null,
        spaceId: primarySpaceId,
        spaceIds: primarySpaceId ? [primarySpaceId] : [],
        dormant: Boolean(pill.dormant),
        branchGroup: pill.kind === "branch-group" ? { key: pill.key, branch: pill.branch ?? null } : null,
      },
    });
    return true;
  }

  /**
   * Right-click menu for a dock pill: the Workspace menu for a Workspace or Branch Group, the
   * dock Session menu (hosted by arbor-sidebar) for a Session. `recentTabIds` lists the right
   * zone's Sessions in order, for Close others / to the right / all.
   */
  function openPillMenu(pill, { at = null, recentTabIds = [] } = {}) {
    if (!pill) return false;
    if (pill.kind !== "session") return openWorkspaceMenu(pill, at);
    const tabId = pill.tabId ?? pill.key;
    if (!tabId) return false;
    const dock = {
      zone: pill.zone === "pinned" ? "pinned" : "recent",
      mode: "tabs",
      tabIds: recentTabIds.filter((id) => typeof id === "string" && id),
    };
    // Room for Restart with account; the sidebar shrinks the popup when the machine has none.
    const accounts = ACCOUNT_RESTART_PROGRAMS.includes(pill.program?.key);
    host.openOverlay?.({
      mod: "arbor-sidebar",
      kind: "popup",
      width: DOCK_MENU_LAYOUT.WIDTH,
      height: dockSessionMenuHeight(dock, { accounts }),
      ...(at ? { at } : {}),
      props: {
        overlayMode: "session-menu",
        sessionTarget: {
          kind: "session",
          origin: "dock",
          dock,
          key: tabId,
          tabId,
          spaceId: pill.spaceId ?? null,
          paneId: pill.paneId ?? null,
          address: pill.address ?? null,
          workspaceKey: pill.workspaceKey ?? null,
          machine: pill.machine ?? null,
          folder: pill.folder ?? null,
          title: pill.label ?? "",
          status: pill.status ?? null,
          program: pill.program ? { key: pill.program.key ?? null, name: pill.program.name ?? null } : null,
        },
      },
    });
    return true;
  }

  /** Close Dock Tabs without ending their Sessions. */
  function closeRightZone(tabIds = []) {
    const ids = tabIds.filter((id) => typeof id === "string" && id);
    if (ids.length === 0) return false;
    setDockTabs(closeDockTabs(dockTabs, ids));
    invalidateBounds();
    return true;
  }

  /** Apply a command from the dock Session menu (shared `herdr-works.arbor.dockCommand`). */
  function applyDockCommand(cmd) {
    if (!cmd || typeof cmd !== "object") return null;
    if (cmd.action === "close") return closeRightZone(cmd.tabIds ?? []) ? { action: "close" } : null;
    if (cmd.action === "end-session") return endSession({ kind: "session", tabId: cmd.tabId });
    if (cmd.action === "toggle-pin" && cmd.pin?.tabId) {
      const key = cmd.pin.tabId;
      const res = pins.apply({ type: "toggle", item: { ...cmd.pin, kind: "session", key } });
      return res.changed ? { action: res.pinned ? "pin" : "unpin", kind: "session", key } : null;
    }
    return null;
  }

  function focusSplitPane(pane) {
    if (!pane) return false;
    if (pane.tabId) {
      visitSeq += 1;
      visitedAtByTabId.set(pane.tabId, visitSeq);
    }
    if (pane.paneId) {
      host.run?.("pane.focus", { pane: pane.paneId });
      return true;
    }
    if (pane.terminal) {
      host.run?.("pane.focus", { terminal: pane.terminal });
      return true;
    }
    if (pane.tabId) {
      host.run?.("tab.select", { id: pane.tabId });
      return true;
    }
    return false;
  }

  async function detachSplitPane(pill, pane, options = {}) {
    if (!pill || !pane) return { outcome: "cancelled" };
    const paneCount = Math.max(
      Array.isArray(pill.splitPanes) ? pill.splitPanes.length : 0,
      Number(pill.paneCount) || 1,
    );
    if (paneCount <= 1) return { outcome: "cancelled" };

    const source = buildSplitPaneDetachSource(pill, pane);
    if (!source) return { outcome: "cancelled" };

    // The dock view's Drag Runtime (`options.runtime`) runs the drop.
    const runtime = options.runtime ?? null;
    if (typeof runtime?.drop !== "function") return { outcome: "cancelled", reason: "no-drag-runtime" };
    return runtime.drop({ source }, "detach-recent", {
      preFocus: options.preFocus ?? null,
      sleep: options.sleep ?? null,
    });
  }

  function resolvePrimaryAgent(agents = []) {
    if (!Array.isArray(agents) || agents.length === 0) return null;
    const installed = agents.filter(
      (a) =>
        a &&
        typeof a === "object" &&
        a.installed !== false &&
        Array.isArray(a.run) &&
        a.run.length > 0,
    );
    if (installed.length === 0) return null;
    const configured = host.shared?.(SHARED_KEYS.SETTINGS)?.defaultAgent;
    if (typeof configured === "string" && configured.trim()) {
      const wanted = configured.trim().toLowerCase();
      const matched = installed.find(
        (a) =>
          String(a.key ?? "").toLowerCase() === wanted ||
          String(a.name ?? "").toLowerCase() === wanted,
      );
      if (matched) return matched;
    }
    return installed[0];
  }

  function resolveActiveWorkspaceTarget({ spaces = [], panes = [], dockContext = null } = {}) {
    const space = spaces.find((s) => s.active) ?? spaces[0] ?? null;
    if (!space) return null;
    const tabIds = new Set((space.tabs ?? []).map((tb) => tb.id));
    const spacePanes = panes.filter((p) => tabIds.has(p.tab));
    const focusedPane = spacePanes.find((p) => p.focused) ?? spacePanes[0] ?? null;
    const folder = normalizeFolder(focusedPane?.cwd || space.folder || "") || "~";
    const machine = space.machine ?? null;
    const fallbackKey = `${machine ?? "local"}:${folder}`;
    const ctx = dockContext ?? host.shared?.(SHARED_KEYS.DOCK_CONTEXT);
    const workspaces = Array.isArray(ctx?.workspaces) ? ctx.workspaces : [];
    const matchedWs =
      workspaces.find((w) => w.key === fallbackKey) ??
      workspaces.find((w) => w.primarySpaceId === space.id && (w.machine ?? null) === machine) ??
      null;
    const workspaceKey = matchedWs?.key ?? fallbackKey;
    const label = matchedWs?.name || space.name || folderBasename(folder);
    const branch = focusedPane?.branch ?? space.branch ?? matchedWs?.inlineBranch ?? null;
    return {
      kind: "workspace",
      key: workspaceKey,
      workspaceKey,
      label,
      folder,
      machine,
      branch,
      primarySpaceId: space.id,
    };
  }

  function handlePillPlus(pill, { modifiers = {}, at = null, spaces = [], panes = [], agents = null } = {}) {
    if (!pill) return null;
    const folder = normalizeFolder(pill.folder) || "~";
    const machine = pill.machine ?? null;
    const branch = pill.branch ?? null;
    const targetKind =
      pill.kind === "branch-group" || (pill.kind === "session" && branch) ? "branch-group" : "workspace";
    const workspaceKey = pill.workspaceKey ?? (pill.kind === "workspace" ? pill.key : null);
    const workspaceName =
      pill.kind === "workspace"
        ? pill.label
        : pill.workspaceName || (pill.folder ? folderBasename(folder) : "") || pill.label;
    const spaceId =
      pill.kind === "session" ? (pill.spaceId ?? null) : (pill.primarySpaceId ?? null);

    if (modifiers?.alt) {
      const matchingSpace = findMatchingOpenSpace({
        folder,
        machine,
        spaces,
        panes,
        spaceId,
      });
      if (matchingSpace) {
        const args = { space: matchingSpace.id, folder };
        host.run?.("tab.new", args);
        return { action: "terminal", cmd: "tab.new", args };
      }
      const args = { folder, machine: machine ?? "" };
      host.run?.("space.new", args);
      return { action: "terminal", cmd: "space.new", args };
    }

    if (modifiers?.shift || modifiers?.platform || modifiers?.control) {
      const primary = resolvePrimaryAgent(agents);
      if (primary) {
        const matchingSpace = findMatchingOpenSpace({
          folder,
          machine,
          spaces,
          panes,
          spaceId,
        });
        const argv = [...primary.run];
        if (matchingSpace) {
          const args = { space: matchingSpace.id, folder, argv };
          host.run?.("tab.new", args);
          return { action: "agent", agent: primary.key ?? primary.name ?? null, cmd: "tab.new", args };
        }
        const args = { folder, machine: machine ?? "", argv };
        host.run?.("space.new", args);
        return { action: "agent", agent: primary.key ?? primary.name ?? null, cmd: "space.new", args };
      }
    }

    host.openOverlay?.({
      mod: "arbor-sidebar",
      kind: "popup",
      width: 248,
      height: 360,
      ...(at ? { at } : {}),
      props: {
        overlayMode: "quick-launch",
        targetKind,
        workspaceKey,
        workspaceName,
        folder,
        machine,
        branch,
        spaceId,
      },
    });
    return { action: "menu" };
  }

  function handleStripPlus({ modifiers = {}, at = null, spaces = [], panes = [], dockContext = null, agents = null } = {}) {
    const target = resolveActiveWorkspaceTarget({ spaces, panes, dockContext });
    if (!target) return null;
    return handlePillPlus(target, { modifiers, at, spaces, panes, agents });
  }

  function dismissPill(pill) {
    if (!pill) return null;
    if (pill.kind === "workspace" || pill.kind === "branch-group") {
      pins.apply({ type: "unpin", kind: pill.kind, key: pill.key });
      return { action: "unpin", kind: pill.kind, key: pill.key };
    }
    if (pill.kind === "session") {
      const tabId = pill.tabId ?? pill.key;
      if (!tabId) return null;
      // × never ends a Session: it unpins a Pinned Item or closes a Dock Tab.
      if (pill.zone === "pinned") {
        pins.apply({ type: "unpin", kind: "session", key: tabId });
        return { action: "unpin", kind: "session", key: tabId };
      }
      setDockTabs(closeDockTabs(dockTabs, [tabId]));
      return { action: "close-tab", tabId };
    }
    return null;
  }

  /** End a Session for good (`tab.close`), dropping its pin, tab, and recent slot. */
  function endSession(pill) {
    const tabId = pill?.kind === "session" ? (pill.tabId ?? pill.key) : null;
    if (!tabId) return null;
    closingTabIds.add(tabId);
    recentSlots = recentSlots.filter((id) => id !== tabId);
    visitedAtByTabId.delete(tabId);
    pins.apply({ type: "unpin", kind: "session", key: tabId, reopenAsTab: false });
    setDockTabs(closeDockTabs(dockTabs, [tabId]));
    host.run?.("tab.close", { id: tabId });
    return { action: "close-session", tabId };
  }

  /** Dock Tabs mode: move a tab before or after another tab. */
  function moveTab(tabId, targetTabId, place) {
    return setDockTabs(moveDockTab(dockTabs, tabId, targetTabId, place));
  }

  function togglePanel(id, snapshot = {}) {
    const panel = findNode(snapshot.layout, "panel");
    const body = findNode(snapshot.layout, "panel-body");
    const isOn = Boolean(panel && !panel.hidden && body?.active === id);
    if (isOn) {
      host.run?.("layout.hide", { id: "panel" });
    } else {
      host.run?.("layout.select", { stack: "panel-body", child: id });
      host.run?.("layout.show", { id: "panel" });
    }
  }

  function focusSessionTarget(target) {
    if (!target) return false;
    if (target.paneId) {
      host.run?.("pane.focus", { pane: target.paneId });
      return true;
    }
    if (target.address) {
      host.run?.("pane.focus", { terminal: target.address });
      return true;
    }
    if (target.tabId) {
      host.run?.("tab.select", { id: target.tabId });
      return true;
    }
    if (target.spaceId) {
      host.run?.("space.select", { id: target.spaceId });
      return true;
    }
    return false;
  }

  function currentLiveTabSet() {
    const live = new Set();
    for (const tabId of lastLiveSessionsByTabId.keys()) {
      if (!closingTabIds.has(tabId)) live.add(tabId);
    }
    return live;
  }

  function stepHistory(direction) {
    const targetTabId =
      direction === "forward"
        ? dockHistory.stepForward(currentLiveTabSet())
        : dockHistory.stepBack(currentLiveTabSet());
    if (!targetTabId) return null;
    const target = lastLiveSessionsByTabId.get(targetTabId) ?? null;
    if (!target) return null;
    pendingHistoryNavTargets.add(targetTabId);
    pendingActiveTabId = targetTabId;
    focusSessionTarget(target);
    return { action: direction, target };
  }

  function goBack() {
    return stepHistory("back");
  }

  function goForward() {
    return stepHistory("forward");
  }

  function goPrevious() {
    const liveSet = currentLiveTabSet();
    const activeId = pendingActiveTabId ?? lastFocusedTabId ?? dockHistory.snapshot().mru[0] ?? null;
    const targetTabId = dockHistory.previousMruTarget(activeId, liveSet);
    if (!targetTabId) return null;
    const target = lastLiveSessionsByTabId.get(targetTabId) ?? null;
    if (!target) return null;
    pendingHistoryNavTargets.clear();
    dockHistory.recordVisit(targetTabId, { pushHistory: true });
    pendingActiveTabId = targetTabId;
    focusSessionTarget(target);
    return { action: "previous", target };
  }

  function listMruEntries({ mruOverride = null, limit = null, includeUnvisited = true } = {}) {
    const sessions = [...lastLiveSessionsByTabId.values()];
    const activeId = pendingActiveTabId ?? lastFocusedTabId ?? null;
    return buildMruEntries({
      mru: Array.isArray(mruOverride) ? mruOverride : dockHistory.snapshot().mru,
      sessions,
      activeTabId: activeId,
      pinnedSessionKeys: lastPinnedSessionKeys,
      limit,
      includeUnvisited,
    });
  }

  function openHistoryMenu({ at = null } = {}) {
    const entries = listMruEntries({ limit: HISTORY_POPUP_MAX_ITEMS, includeUnvisited: true });
    if (entries.length === 0) return null;
    host.openOverlay?.(
      buildHistoryMenuOverlaySpec({
        mru: entries.map((e) => e.tabId),
        at,
        itemCount: entries.length,
      }),
    );
    return { action: "open-history-menu", count: entries.length };
  }

  function openOrAdvanceMru({ sessionNonce = null, now = Date.now() } = {}) {
    const sharedState = host.shared?.(MRU_SHARED_STATE_KEY);
    if (isMruSharedStateLive(sharedState, { sessionNonce, lastOverlayId: lastMruOverlayId, now })) {
      const nextStep = (Number(sharedState.stepSeq) || 0) + 1;
      host.setShared?.(MRU_SHARED_STATE_KEY, {
        ...sharedState,
        stepSeq: nextStep,
        advancedAt: now,
      });
      return { action: "advance-mru", stepSeq: nextStep };
    }
    if (sharedState?.open === true) {
      host.setShared?.(MRU_SHARED_STATE_KEY, {
        open: false,
        overlayId: null,
        sessionNonce: null,
        stepSeq: 0,
        ackSeq: 0,
      });
    }
    mruOpenSeq += 1;
    const openedId = host.openOverlay?.(
      buildMruDialogOverlaySpec({
        mru: dockHistory.snapshot().mru,
        sessionNonce,
        openSeq: mruOpenSeq,
      }),
    );
    lastMruOverlayId = typeof openedId === "string" && openedId ? openedId : null;
    return { action: "open-mru", openSeq: mruOpenSeq };
  }

  function handleCommand(rawCmd, opts = {}) {
    const cmd = parseDockCommand(rawCmd);
    if (cmd === "back") return goBack();
    if (cmd === "forward") return goForward();
    if (cmd === "previous") return goPrevious();
    if (cmd === "mru") return openOrAdvanceMru(opts);
    return null;
  }

  function windowAction(action) {
    if (action === "minimize") host.run?.("window.minimize");
    else if (action === "maximize") host.run?.("window.maximize");
    else if (action === "close") host.run?.("window.close");
  }

  return {
    project,
    sync,
    syncPanel,
    syncDockHeight,
    resolveDividerVisualState,
    resolveDockPillVisuals,
    resolvePillHoverActionSurface,
    resolveTabTrailingSlot,
    activatePill,
    focusSplitPane,
    detachSplitPane,
    resolveActiveWorkspaceTarget,
    handlePillPlus,
    handleStripPlus,
    dismissPill,
    endSession,
    openWorkspaceMenu,
    openPillMenu,
    applyDockCommand,
    moveTab,
    /** The Pin Store: dock views and the Drag Runtime change Pinned Items only through it. */
    pins,
    history: dockHistory,
    focusSessionTarget,
    goBack,
    goForward,
    goPrevious,
    listMruEntries,
    openHistoryMenu,
    openOrAdvanceMru,
    handleCommand,
    togglePanel,
    restoreSidebar,
    syncSidebarMode,
    windowAction,
  };
}
