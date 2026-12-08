// Sidebar Chrome: the one owner of the sidebar's expanded / Narrow Rail / hidden state and its
// remembered expanded width, as driven by the `sidebar_button` layout option (ADR 0012).
// Mirrored byte-for-byte in arbor-sidebar/core and arbor-dock/core. Zero GPUI / Herdr imports.
//
// Planners are pure: they return `{ commands, writes }` (ordered `run()` layout commands and
// shared-key writes). The previous `sidebar_button` mode lives in one VM-wide singleton, so the
// first controller to observe a change claims it and a later one observing the same state gets
// an empty plan: each layout command is issued once whichever mod renders first.

export const DEFAULT_SIDEBAR_WIDTH = 272;
/** Below this width the sidebar renders as the Narrow Rail; only widths at or above it are remembered. */
export const NARROW_THRESHOLD_PX = 160;
export const MIN_EXPANDED_WIDTH_PX = 180;
export const NARROW_RAIL_MAC_PX = 76;
export const NARROW_RAIL_COMPACT_PX = 48;
// Widths a collapse can leave behind (44 = the pre-v2 compact rail); only these are re-fitted.
const RAIL_SNAP_WIDTHS = new Set([44, NARROW_RAIL_COMPACT_PX, NARROW_RAIL_MAC_PX]);

export const SIDEBAR_WIDTH_KEYS = Object.freeze(["herdr-works.arbor.sidebarWidth", "sidebar.width"]);
export const SIDEBAR_COLLAPSED_KEY = "sidebar.collapsed";
export const SIDEBAR_CHROME_SYMBOL = Symbol.for("herdr-works.arbor.sidebarChrome");

const SIDEBAR_ID = "sidebar";
const EMPTY_PLAN = Object.freeze({ commands: Object.freeze([]), writes: Object.freeze([]) });

/** 76px leaves room for macOS traffic lights; fullscreen macOS, Linux and Windows use 48px. */
export function resolveRailWidth(win) {
  return win?.platform === "macos" && !win?.fullscreen ? NARROW_RAIL_MAC_PX : NARROW_RAIL_COMPACT_PX;
}

export function isSnappedRailWidth(px) {
  return RAIL_SNAP_WIDTHS.has(px);
}

/** True when a sidebar of this width renders as the Narrow Rail. */
export function isNarrowSidebarWidth(px) {
  return Number.isFinite(px) && px < NARROW_THRESHOLD_PX;
}

/** `sidebar_button` layout option value (or the whole options object) -> "rail" | "hide". */
export function readSidebarButtonMode(option) {
  const value = option && typeof option === "object" ? option.sidebar_button : option;
  return value === "hide" ? "hide" : "rail";
}

/** The width a restore expands to: the remembered expanded width, never below the minimum. */
export function readRememberedSidebarWidth(readShared) {
  const saved = readShared?.(SIDEBAR_WIDTH_KEYS[0]) ?? readShared?.(SIDEBAR_WIDTH_KEYS[1]) ?? DEFAULT_SIDEBAR_WIDTH;
  return Math.max(MIN_EXPANDED_WIDTH_PX, Number(saved) || DEFAULT_SIDEBAR_WIDTH);
}

export function findSidebarNode(node) {
  if (!node || typeof node !== "object") return null;
  if (node.id === SIDEBAR_ID) return node;
  for (const child of node.children ?? []) {
    const found = findSidebarNode(child);
    if (found) return found;
  }
  return null;
}

function readSidebar(sidebar) {
  return {
    width: sidebar?.size?.px ?? DEFAULT_SIDEBAR_WIDTH,
    hidden: Boolean(sidebar?.hidden),
  };
}

const resizeTo = (px) => ({ cmd: "layout.resize", args: { id: SIDEBAR_ID, px } });
const HIDE = Object.freeze({ cmd: "layout.hide", args: Object.freeze({ id: SIDEBAR_ID }) });
const SHOW = Object.freeze({ cmd: "layout.show", args: Object.freeze({ id: SIDEBAR_ID }) });

function rememberWrites(width) {
  if (!Number.isFinite(width) || width < NARROW_THRESHOLD_PX) return [];
  return SIDEBAR_WIDTH_KEYS.map((key) => ({ key, value: width }));
}

/**
 * Plan for a `sidebar_button` mode observation. `previousMode` is the mode last observed (null on
 * the first observation). Covers rail -> hide while the rail shows or is hidden, a hidden rail-width
 * sidebar in hide mode, and hide -> rail while hidden.
 */
export function planSidebarModeSync({ option, previousMode = null, sidebar, window: win = null, rememberedWidth } = {}) {
  if (!sidebar) return EMPTY_PLAN;
  const mode = readSidebarButtonMode(option);
  const { width, hidden } = readSidebar(sidebar);
  const narrow = width < NARROW_THRESHOLD_PX;
  if (!hidden && !narrow) return EMPTY_PLAN;

  if (mode === "hide" && narrow && (previousMode === "rail" || hidden)) {
    const commands = [];
    if (previousMode === "rail" && !hidden) commands.push(HIDE);
    commands.push(resizeTo(rememberedWidth ?? DEFAULT_SIDEBAR_WIDTH));
    return { commands, writes: [] };
  }

  if (mode === "rail" && previousMode === "hide" && hidden) {
    return { commands: [resizeTo(resolveRailWidth(win)), SHOW], writes: rememberWrites(width) };
  }

  return EMPTY_PLAN;
}

/** Plan for an explicit restore (the Focus Dock's restore button, or expanding the rail). */
export function planSidebarRestore({ sidebar, rememberedWidth } = {}) {
  const { width, hidden } = readSidebar(sidebar);
  const commands = [];
  if (width < NARROW_THRESHOLD_PX) commands.push(resizeTo(rememberedWidth ?? DEFAULT_SIDEBAR_WIDTH));
  if (hidden) commands.push(SHOW);
  return { commands, writes: [{ key: SIDEBAR_COLLAPSED_KEY, value: false }] };
}

/** Plan for the sidebar's collapse/expand toggle: collapse an expanded sidebar, else restore it. */
export function planSidebarToggle({ option, sidebar, window: win = null, rememberedWidth } = {}) {
  const { width, hidden } = readSidebar(sidebar);
  if (hidden || width < NARROW_THRESHOLD_PX) return planSidebarRestore({ sidebar, rememberedWidth });
  return {
    commands: [readSidebarButtonMode(option) === "hide" ? HIDE : resizeTo(resolveRailWidth(win))],
    writes: [...rememberWrites(width), { key: SIDEBAR_COLLAPSED_KEY, value: true }],
  };
}

/** Plan to re-fit a showing rail to the window mode (e.g. entering macOS fullscreen). */
export function planRailRefit({ sidebar, window: win = null } = {}) {
  if (!sidebar || sidebar.hidden) return EMPTY_PLAN;
  const px = sidebar.size?.px ?? null;
  const target = resolveRailWidth(win);
  if (px === target || !isSnappedRailWidth(px)) return EMPTY_PLAN;
  return { commands: [resizeTo(target)], writes: [] };
}

export function createSidebarChromeState() {
  return { previousMode: null, claimedSignature: null };
}

/** The VM-wide Sidebar Chrome state shared by every mod in this Herdr VM. */
export function acquireSidebarChromeState(root = globalThis) {
  const host = root && typeof root === "object" ? root : globalThis;
  const existing = host[SIDEBAR_CHROME_SYMBOL];
  if (existing && typeof existing === "object") return existing;
  const state = createSidebarChromeState();
  host[SIDEBAR_CHROME_SYMBOL] = state;
  return state;
}

/**
 * Observe the current mode and claim the resulting plan. The first observer of a transition (or
 * of a state needing repair) gets the plan; a later observer of the same state gets an empty one.
 */
export function claimSidebarModeSync(state, input = {}) {
  const mode = readSidebarButtonMode(input.option);
  const previousMode = state.previousMode;
  state.previousMode = mode;
  const plan = planSidebarModeSync({ ...input, previousMode });
  if (plan.commands.length === 0 && plan.writes.length === 0) {
    state.claimedSignature = null;
    return EMPTY_PLAN;
  }
  const { width, hidden } = readSidebar(input.sidebar);
  const signature = JSON.stringify([mode, hidden, width, plan.commands]);
  if (signature === state.claimedSignature) return EMPTY_PLAN;
  state.claimedSignature = signature;
  return plan;
}

/** Perform a plan: compare-before-write shared keys, then issue layout commands in order. */
export function applySidebarPlan(plan, host = {}) {
  for (const { key, value } of plan.writes) {
    if (host.shared?.(key) !== value) host.setShared?.(key, value);
  }
  for (const { cmd, args } of plan.commands) host.run?.(cmd, args);
  return plan.commands.length > 0;
}

/**
 * One controller's handle on Sidebar Chrome. `host` needs `run`, `shared`, `setShared` and
 * optionally `layoutOptions`; `state` defaults to the VM-wide singleton.
 */
export function createSidebarChrome(host = {}, { state = acquireSidebarChromeState() } = {}) {
  const optionOf = (snapshot) => snapshot?.layoutOptions ?? host.layoutOptions?.() ?? null;
  const inputOf = (snapshot = {}) => ({
    option: optionOf(snapshot),
    sidebar: findSidebarNode(snapshot.layout),
    window: snapshot.window ?? null,
    rememberedWidth: readRememberedSidebarWidth(host.shared),
  });
  let requestedRailPx = null;

  return {
    /** Observe `sidebar_button` and the sidebar node; returns true when commands were issued. */
    sync(snapshot = {}) {
      return applySidebarPlan(claimSidebarModeSync(state, inputOf(snapshot)), host);
    },
    toggle(snapshot = {}) {
      return applySidebarPlan(planSidebarToggle(inputOf(snapshot)), host);
    },
    restore(snapshot = {}) {
      return applySidebarPlan(planSidebarRestore(inputOf(snapshot)), host);
    },
    /** Re-fit a showing rail to the window mode; an in-flight resize is not repeated. */
    refitRail(snapshot = {}) {
      const sidebar = findSidebarNode(snapshot.layout);
      const target = resolveRailWidth(snapshot.window);
      if (sidebar && !sidebar.hidden && sidebar.size?.px === target) requestedRailPx = null;
      const plan = planRailRefit({ sidebar, window: snapshot.window });
      if (plan.commands.length === 0 || requestedRailPx === target) return false;
      requestedRailPx = target;
      return applySidebarPlan(plan, host);
    },
  };
}
