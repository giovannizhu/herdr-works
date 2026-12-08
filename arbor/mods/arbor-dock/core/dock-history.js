// GPUI-free Session navigation history (< >), strict MRU state machine,
// hover destination tab preview resolution, right-click history popup sizing,
// centered MRU Quick-Switcher model, and mod command parsing for `arbor-dock`.

import { DEFAULT_LOCALE, createTranslator } from "./i18n.js";

export const MAX_HISTORY_ENTRIES = 50;
export const HISTORY_POPUP_MAX_ITEMS = 8;
export const HISTORY_POPUP_WIDTH = 288;
export const HISTORY_POPUP_MIN_HEIGHT = 78;
export const HISTORY_POPUP_MAX_HEIGHT = 320;
export const MRU_OVERLAY_KEY = "arbor-dock-mru";
export const MRU_DIALOG_SIZE = Object.freeze({ width: 520, height: 440 });
export const MRU_SHARED_STATE_KEY = "herdr-works.arbor.mruState";
export const MRU_UNACKED_STALE_MS = 250;

// Leading < > cluster dimensions (logical px) used both by `nav-view.js` and
// `dock-layout.js` leadingOffset so drag-and-drop drop-slot math stays pixel-exact.
// Layout inside `arbor-dock-nav-cluster` (`flex_none`, `gap: 0`):
//   `<` (24px) + spacer/gap (1px) + `>` (24px) + sep left margin (4px) + sep (1px) + sep right margin (2px) = 56px
// Plus `arbor-dock-root`'s `gap(6)` between `navCluster` and `pillArea` => `leadingOffset = 62px`.
export const DOCK_NAV_CLUSTER_METRICS = Object.freeze({
  buttonWidth: 24,
  buttonHeight: 26,
  buttonGap: 1,
  separatorWidth: 1,
  separatorHeight: 14,
  separatorMarginLeft: 4,
  separatorMarginRight: 2,
  clusterWidth: 56,
  rootGap: 6,
  leadingOffset: 62,
});

// GPUI's own Tab binding moves focus before raw `on_key_down` sees Tab, so the MRU dialog
// binds Tab / Shift+Tab as actions under its key context (matching `arbor-sidebar`).
export const MRU_KEY_CONTEXT = "ArborDockMru";
export const MRU_ACTIONS = Object.freeze({
  next: "arbor_dock_mru::Next",
  prev: "arbor_dock_mru::Prev",
});

export function mruKeyBindings() {
  return [
    { keystroke: "tab", action: MRU_ACTIONS.next, context: MRU_KEY_CONTEXT },
    { keystroke: "shift-tab", action: MRU_ACTIONS.prev, context: MRU_KEY_CONTEXT },
  ];
}

function toLiveSet(liveTabIds) {
  if (!liveTabIds) return null;
  if (liveTabIds instanceof Set) return liveTabIds;
  if (Array.isArray(liveTabIds)) return new Set(liveTabIds.filter((id) => typeof id === "string" && id));
  return null;
}

function normalizeTabId(raw) {
  return typeof raw === "string" && raw.length > 0 ? raw : null;
}

/**
 * Pure Session navigation history (< >) & strict MRU state machine.
 */
export function createDockHistory({ maxHistory = MAX_HISTORY_ENTRIES } = {}) {
  const cap = Number.isInteger(maxHistory) && maxHistory > 0 ? maxHistory : MAX_HISTORY_ENTRIES;
  let history = [];
  let historyIndex = -1;
  let mru = [];

  function touchMru(tabId) {
    mru = [tabId, ...mru.filter((id) => id !== tabId)];
  }

  function recordVisit(rawTabId, { pushHistory = true } = {}) {
    const tabId = normalizeTabId(rawTabId);
    if (!tabId) return false;
    touchMru(tabId);
    if (!pushHistory) return true;

    if (historyIndex >= 0 && history[historyIndex] === tabId) {
      return false;
    }
    history = history.slice(0, historyIndex + 1);
    history.push(tabId);
    if (history.length > cap) {
      history = history.slice(history.length - cap);
    }
    historyIndex = history.length - 1;
    return true;
  }

  function prune(liveTabIds) {
    const liveSet = toLiveSet(liveTabIds);
    if (!liveSet) return false;

    const prevHistoryLen = history.length;
    const prevIndex = historyIndex;
    const prevMruLen = mru.length;

    mru = mru.filter((id) => liveSet.has(id));

    const nextHistory = [];
    let nextIndex = -1;
    for (let i = 0; i < history.length; i += 1) {
      const id = history[i];
      if (!liveSet.has(id)) continue;
      if (nextHistory[nextHistory.length - 1] !== id) {
        nextHistory.push(id);
      }
      if (i <= historyIndex) {
        nextIndex = nextHistory.length - 1;
      }
    }

    history = nextHistory;
    if (history.length === 0) {
      historyIndex = -1;
    } else if (nextIndex < 0) {
      historyIndex = 0;
    } else {
      historyIndex = Math.min(nextIndex, history.length - 1);
    }

    return (
      history.length !== prevHistoryLen ||
      historyIndex !== prevIndex ||
      mru.length !== prevMruLen
    );
  }

  function findBackIndex(liveTabIds = null) {
    if (historyIndex <= 0) return -1;
    const liveSet = toLiveSet(liveTabIds);
    for (let i = historyIndex - 1; i >= 0; i -= 1) {
      const id = history[i];
      if (!liveSet || liveSet.has(id)) return i;
    }
    return -1;
  }

  function findForwardIndex(liveTabIds = null) {
    if (historyIndex < 0 || historyIndex >= history.length - 1) return -1;
    const liveSet = toLiveSet(liveTabIds);
    for (let i = historyIndex + 1; i < history.length; i += 1) {
      const id = history[i];
      if (!liveSet || liveSet.has(id)) return i;
    }
    return -1;
  }

  function backTarget(liveTabIds = null) {
    const idx = findBackIndex(liveTabIds);
    return idx >= 0 ? history[idx] : null;
  }

  function forwardTarget(liveTabIds = null) {
    const idx = findForwardIndex(liveTabIds);
    return idx >= 0 ? history[idx] : null;
  }

  function stepBack(liveTabIds = null) {
    const idx = findBackIndex(liveTabIds);
    if (idx < 0) return null;
    historyIndex = idx;
    const target = history[historyIndex];
    touchMru(target);
    return target;
  }

  function stepForward(liveTabIds = null) {
    const idx = findForwardIndex(liveTabIds);
    if (idx < 0) return null;
    historyIndex = idx;
    const target = history[historyIndex];
    touchMru(target);
    return target;
  }

  function previousMruTarget(activeTabId = null, liveTabIds = null) {
    const active = normalizeTabId(activeTabId) ?? (mru[0] ?? null);
    const liveSet = toLiveSet(liveTabIds);
    for (const id of mru) {
      if (id === active) continue;
      if (!liveSet || liveSet.has(id)) return id;
    }
    return null;
  }

  function currentTarget() {
    return historyIndex >= 0 && historyIndex < history.length ? history[historyIndex] : null;
  }

  function snapshot() {
    return {
      history: [...history],
      historyIndex,
      mru: [...mru],
    };
  }

  return {
    recordVisit,
    prune,
    backTarget,
    forwardTarget,
    stepBack,
    stepForward,
    previousMruTarget,
    currentTarget,
    snapshot,
  };
}

/** Normalize raw `nextCommand()` payloads (`"back"`, `"arbor-dock.back"`, or `{ command }`). */
export function parseDockCommand(raw) {
  const str =
    typeof raw === "string"
      ? raw
      : raw && typeof raw === "object"
        ? String(raw.command ?? raw.name ?? "")
        : "";
  const cleaned = str.trim().toLowerCase();
  if (!cleaned) return null;
  const suffix = cleaned.startsWith("arbor-dock.") ? cleaned.slice("arbor-dock.".length) : cleaned;
  if (suffix === "back" || suffix === "forward" || suffix === "previous" || suffix === "mru") {
    return suffix;
  }
  return null;
}

/** Resolve which destination `tabId` is previewed while hovering `<` or `>`. */
export function resolvePreviewHistoryTabId(hoveredNavButton, nav = null) {
  if (!nav) return null;
  if (hoveredNavButton === "back") return nav.backTarget?.tabId ?? null;
  if (hoveredNavButton === "forward") return nav.forwardTarget?.tabId ?? null;
  return null;
}

/**
 * Resolve which visible Focus Dock pill should receive the accent inset highlight when hovering
 * `<` or `>`. Prefers an exact session pill (`pill.tabId === previewTabId`), falling back to a
 * pinned Workspace / Branch Group whose `latestSession.tabId === previewTabId`.
 */
export function resolvePreviewHighlightPillId(previewTabId, pinnedItems = [], recentItems = []) {
  const target = normalizeTabId(previewTabId);
  if (!target) return null;
  const all = [...(Array.isArray(pinnedItems) ? pinnedItems : []), ...(Array.isArray(recentItems) ? recentItems : [])];
  const direct = all.find((pill) => pill?.kind === "session" && pill.tabId === target);
  if (direct) return direct.id;
  const container = all.find(
    (pill) =>
      (pill?.kind === "workspace" || pill?.kind === "branch-group") &&
      !pill.dormant &&
      pill.latestSession?.tabId === target,
  );
  return container ? container.id : null;
}

function formatKeyChord(chord, platform = "macos") {
  if (typeof chord !== "string" || !chord.trim()) return "";
  const isMac = platform === "macos";
  const parts = chord
    .trim()
    .toLowerCase()
    .split("-")
    .filter(Boolean);
  if (parts.length === 0) return "";
  const formatted = parts.map((part) => {
    if (part === "secondary") return isMac ? "⌘" : "Ctrl+";
    if (part === "cmd" || part === "super" || part === "meta" || part === "win") return isMac ? "⌘" : "Super+";
    if (part === "ctrl" || part === "control") return "Ctrl+";
    if (part === "alt" || part === "option") return isMac ? "⌥" : "Alt+";
    if (part === "shift") return isMac ? "⇧" : "Shift+";
    if (part === "tab") return "Tab";
    if (part === "left") return "←";
    if (part === "right") return "→";
    if (part.length === 1) return part.toUpperCase();
    return part[0].toUpperCase() + part.slice(1);
  });
  if (isMac) {
    // Keep compact macOS symbol style like "⌘[" and "Ctrl+Tab"
    return formatted.join("");
  }
  return formatted.join("+").replace(/\+\+/g, "+");
}

const DEFAULT_SHORTCUTS_MAC = Object.freeze({
  "arbor-dock.back": "cmd-[",
  "arbor-dock.forward": "cmd-]",
  "arbor-dock.previous": "ctrl-shift-tab",
  "arbor-dock.mru": "ctrl-tab",
});

const DEFAULT_SHORTCUTS_OTHER = Object.freeze({
  "arbor-dock.back": "alt-left",
  "arbor-dock.forward": "alt-right",
  "arbor-dock.previous": "ctrl-shift-tab",
  "arbor-dock.mru": "ctrl-tab",
});

function isPlatformMetaChord(chord) {
  const norm = String(chord ?? "").trim().toLowerCase();
  return /^(?:cmd|super|meta|win)-/.test(norm);
}

/** Format the live (or platform-default) shortcut hint for a dock navigation command. */
export function formatNavShortcut(actionName, keysList = [], platform = "macos") {
  const fullAction = actionName.startsWith("arbor-dock.") ? actionName : `arbor-dock.${actionName}`;
  const isMac = platform === "macos";
  const list = Array.isArray(keysList) ? keysList : [];
  const inLayout = list.filter((k) => k?.action === fullAction && k?.section === "layout:arbor");
  const candidates = inLayout.length > 0 ? inLayout : list.filter((k) => k?.action === fullAction);

  let preferred = null;
  if (candidates.length > 0) {
    preferred = isMac
      ? (candidates.find((k) => isPlatformMetaChord(k.keys) || /^secondary-/i.test(String(k.keys ?? "").trim())) ??
        candidates[0])
      : (candidates.find((k) => !isPlatformMetaChord(k.keys)) ?? candidates[0]);
  }
  const defaults = isMac ? DEFAULT_SHORTCUTS_MAC : DEFAULT_SHORTCUTS_OTHER;
  const chord = preferred?.keys || defaults[fullAction] || "";
  return formatKeyChord(chord, platform);
}

/** Build the localized tooltip string for the `<` (back) or `>` (forward) button. */
export function formatNavButtonTooltip(
  direction,
  target,
  { locale = DEFAULT_LOCALE, shortcut = "", platform = "macos" } = {},
) {
  const tr = createTranslator(locale);
  const isBack = direction !== "forward";
  if (!target) {
    return tr(isBack ? "dock.nav.backEmpty" : "dock.nav.forwardEmpty");
  }
  const title = String(target.title || target.label || tr("dock.fallback.terminal"));
  const workspace = String(target.workspaceName || "").trim();
  const keyHint =
    shortcut || formatNavShortcut(isBack ? "arbor-dock.back" : "arbor-dock.forward", [], platform);
  if (workspace) {
    return tr(isBack ? "dock.nav.backTooltip" : "dock.nav.forwardTooltip", {
      title,
      workspace,
      shortcut: keyHint,
    });
  }
  return tr(isBack ? "dock.nav.backTooltipNoWorkspace" : "dock.nav.forwardTooltipNoWorkspace", {
    title,
    shortcut: keyHint,
  });
}

/**
 * Build ordered MRU display entries for both the right-click `< >` history popup and the centered
 * MRU Quick-Switcher dialog. Strict `mru` entries lead, followed optionally by unvisited live
 * Sessions so every live Session is reachable.
 */
export function buildMruEntries({
  mru = [],
  sessions = [],
  activeTabId = null,
  pinnedSessionKeys = null,
  limit = null,
  includeUnvisited = true,
} = {}) {
  const sessionList = Array.isArray(sessions) ? sessions : [];
  const sessionByTabId = new Map();
  for (const s of sessionList) {
    if (s?.tabId) sessionByTabId.set(s.tabId, s);
  }
  const pinnedSet =
    pinnedSessionKeys instanceof Set
      ? pinnedSessionKeys
      : new Set(Array.isArray(pinnedSessionKeys) ? pinnedSessionKeys : []);

  const orderedIds = [];
  const seen = new Set();
  const visitedSet = new Set();

  const resolvedActive =
    normalizeTabId(activeTabId) ??
    sessionList.find((s) => s?.focused)?.tabId ??
    (Array.isArray(mru) ? normalizeTabId(mru[0]) : null);

  if (resolvedActive && sessionByTabId.has(resolvedActive)) {
    orderedIds.push(resolvedActive);
    seen.add(resolvedActive);
  }
  for (const id of Array.isArray(mru) ? mru : []) {
    if (!id || !sessionByTabId.has(id)) continue;
    visitedSet.add(id);
    if (!seen.has(id)) {
      orderedIds.push(id);
      seen.add(id);
    }
  }
  if (includeUnvisited) {
    const remaining = sessionList
      .filter((s) => s?.tabId && !seen.has(s.tabId))
      .sort((a, b) => (b._changedAt ?? 0) - (a._changedAt ?? 0));
    for (const s of remaining) {
      orderedIds.push(s.tabId);
      seen.add(s.tabId);
    }
  }

  const capped = Number.isInteger(limit) && limit > 0 ? orderedIds.slice(0, limit) : orderedIds;
  return capped.map((tabId, idx) => {
    const s = sessionByTabId.get(tabId);
    const isPinned = pinnedSet.has(tabId);
    const isCurrent = idx === 0 && tabId === resolvedActive;
    const isPrevious = idx === 1 && (visitedSet.has(tabId) || capped.length >= 2);
    const role = isCurrent ? "current" : isPrevious ? "previous" : isPinned ? "pinned" : "tab";
    return {
      tabId,
      spaceId: s.spaceId ?? null,
      paneId: s.paneId ?? null,
      address: s.address ?? null,
      title: String(s.title || s.label || ""),
      workspaceKey: s.workspaceKey ?? null,
      workspaceName: s.workspaceName ?? null,
      branch: s.branch ?? null,
      machine: s.machine ?? null,
      accentKey: s.accentKey ?? null,
      status: s.status ?? null,
      program: s.program ?? null,
      focused: Boolean(s.focused),
      pinned: isPinned,
      role,
    };
  });
}

/** Pre-select index 1 (previous Session) whenever >= 2 live sessions exist, else 0 or -1. */
export function resolveMruInitialIndex(entries = []) {
  const len = Array.isArray(entries) ? entries.length : 0;
  if (len >= 2) return 1;
  if (len === 1) return 0;
  return -1;
}

/** Cyclic selection movement for ArrowDown / ArrowUp / Tab / Shift+Tab / repeat `arbor-dock.mru`. */
export function stepMruSelection(currentIndex, count, delta = 1) {
  if (!Number.isInteger(count) || count <= 0) return -1;
  const base = Number.isInteger(currentIndex) && currentIndex >= 0 && currentIndex < count ? currentIndex : 0;
  return (((base + delta) % count) + count) % count;
}

/** Map a GPUI keydown event inside the MRU dialog to a semantic action. */
export function resolveMruKeyAction(event) {
  const key = String(event?.key ?? "").toLowerCase();
  const shift = Boolean(event?.modifiers?.shift);
  if (key === "escape") return { type: "close" };
  if (key === "enter" || key === "return") return { type: "confirm" };
  if (key === "down" || key === "arrowdown") return { type: "move", delta: 1 };
  if (key === "up" || key === "arrowup") return { type: "move", delta: -1 };
  if (key === "tab") return { type: "move", delta: shift ? -1 : 1 };
  return null;
}

/**
 * Explicit bounded pixel height for the right-click `< >` `kind: "popup"` history menu
 * (CONTRIBUTING.md §5.1: never rely on `.size_full()` inside `kind: "popup"`).
 */
export function estimateHistoryMenuHeight(itemCount) {
  const count = Math.max(0, Math.min(HISTORY_POPUP_MAX_ITEMS, Number(itemCount) || 0));
  const headerPx = 30;
  const paddingPx = 12; // p(6) top+bottom
  const bodyPx = count === 0 ? 34 : count * 32 + Math.max(0, count - 1) * 2;
  const total = headerPx + paddingPx + bodyPx;
  return Math.max(HISTORY_POPUP_MIN_HEIGHT, Math.min(HISTORY_POPUP_MAX_HEIGHT, total));
}

export function buildHistoryMenuOverlaySpec({ mru = [], at = null, itemCount = 0 } = {}) {
  const height = estimateHistoryMenuHeight(itemCount || (Array.isArray(mru) ? mru.length : 0));
  return {
    mod: "arbor-dock",
    kind: "popup",
    width: HISTORY_POPUP_WIDTH,
    height,
    ...(at ? { at } : { at: "pointer" }),
    props: {
      overlayMode: "history-menu",
      mru: Array.isArray(mru) ? mru.slice(0, HISTORY_POPUP_MAX_ITEMS) : [],
    },
  };
}

/**
 * Decide whether the shared `herdr-works.arbor.mruState` latch refers to a genuinely live MRU dialog
 * for this dock session, rejecting stale persisted latches, mismatched overlays, and wedged
 * overlays that failed to acknowledge prior `stepSeq` advances.
 */
export function isMruSharedStateLive(
  sharedState,
  { sessionNonce = null, lastOverlayId = null, now = Date.now(), staleMs = MRU_UNACKED_STALE_MS } = {},
) {
  if (!sharedState || sharedState.open !== true) return false;
  if (sessionNonce && sharedState.sessionNonce !== sessionNonce) return false;
  if (lastOverlayId && sharedState.overlayId && sharedState.overlayId !== lastOverlayId) return false;
  if (typeof sharedState.ackSeq === "number") {
    const stepSeq = Number(sharedState.stepSeq) || 0;
    const unacked = stepSeq - sharedState.ackSeq;
    if (unacked >= 2) return false;
    if (unacked >= 1 && Number.isFinite(sharedState.advancedAt) && now - sharedState.advancedAt >= staleMs) {
      return false;
    }
  }
  return true;
}

export function buildMruDialogOverlaySpec({ mru = [], sessionNonce = null, openSeq = 0 } = {}) {
  return {
    mod: "arbor-dock",
    kind: "dialog",
    key: MRU_OVERLAY_KEY,
    width: MRU_DIALOG_SIZE.width,
    height: MRU_DIALOG_SIZE.height,
    props: {
      overlayMode: "mru",
      mru: Array.isArray(mru) ? [...mru] : [],
      sessionNonce,
      openSeq,
    },
  };
}
