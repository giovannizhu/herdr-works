// Pure GPUI-free contextual Quick Launch helpers for `arbor-pane`.
// Plain ES module with zero UI/runtime imports; all host I/O is injected via ports.

import { ARBOR_SIDEBAR_MOD, mountsMod } from "./layout-mounts.js";

export const PANE_LAUNCH_POPUP_WIDTH = 248;
export const PANE_LAUNCH_POPUP_HEIGHT = 360;
export const PANE_MACHINE_SUMMARY_WIDTH = 380;
export const PANE_MACHINE_SUMMARY_HEIGHT = 420;
export const PANE_ACCOUNT_USAGE_WIDTH = 380;
export const PANE_ACCOUNT_USAGE_HEIGHT = 460;
export const PANE_POPUP_EDGE_MARGIN_PX = 12;
export const PANE_POPUP_BAR_GAP_PX = 6;
export const PANE_HEADER_HEIGHT_PX = 30;
export const SHARED_KNOWN_AGENTS_KEY = "herdr-works.arbor.knownAgents";
export const SHARED_SETTINGS_KEY = "herdr-works.arbor.settings";
export const SHARED_DOCK_CONTEXT_KEY = "herdr-works.arbor.dockContext";

export function normalizeLaunchFolder(raw) {
  if (!raw || typeof raw !== "string") return "";
  const cleaned = raw.trim().replace(/\\/g, "/").replace(/\/+/g, "/");
  return cleaned.length > 1 && cleaned.endsWith("/") ? cleaned.slice(0, -1) : cleaned;
}

function normalizeMachine(raw) {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function inferRemoteMachinePrefix(pane) {
  for (const field of [pane?.terminal, pane?.pane, pane?.tab]) {
    if (typeof field !== "string") continue;
    const slash = field.indexOf("/");
    if (slash > 0) {
      const prefix = field.slice(0, slash).trim();
      if (prefix) return prefix;
    }
  }
  return null;
}

function folderBasename(folder) {
  const norm = normalizeLaunchFolder(folder);
  if (!norm || norm === "~" || norm === "/") return "";
  const idx = norm.lastIndexOf("/");
  return idx >= 0 ? norm.slice(idx + 1) : norm;
}

/**
 * Resolve a pane's own Workspace launch target (`space.id`, `folder`, `machine`, `branch`,
 * `workspaceKey`, `name`, `kind`) strictly from the clicked pane's context rather than global focus.
 */
export function resolvePaneLaunchTarget({
  pane = null,
  space = null,
  dockContext = null,
} = {}) {
  const matchedSess =
    pane?.tab && Array.isArray(dockContext?.sessions)
      ? (dockContext.sessions.find((s) => s?.tabId === pane.tab) ?? null)
      : null;

  const machine =
    normalizeMachine(space?.machine) ??
    normalizeMachine(matchedSess?.machine) ??
    inferRemoteMachinePrefix(pane) ??
    null;

  const paneFolder = normalizeLaunchFolder(pane?.cwd);
  const spaceFolder = normalizeLaunchFolder(space?.folder);
  const sessFolder = normalizeLaunchFolder(matchedSess?.folder);
  const folder = paneFolder || spaceFolder || sessFolder || "~";

  const spaceId = space?.id ?? matchedSess?.spaceId ?? null;
  const branch =
    (typeof pane?.branch === "string" && pane.branch.trim()) ||
    (typeof space?.branch === "string" && space.branch.trim()) ||
    (typeof matchedSess?.branch === "string" && matchedSess.branch.trim()) ||
    null;

  const sameAsSessionFolder = Boolean(sessFolder && sessFolder === folder);
  const sameAsSpaceFolder = Boolean(spaceFolder && spaceFolder === folder);
  const workspaceKey =
    (sameAsSessionFolder && matchedSess?.workspaceKey) ||
    (folder && folder !== "~" ? `${machine ?? "local"}:${folder}` : null) ||
    matchedSess?.workspaceKey ||
    null;

  const explicitSpaceName =
    typeof space?.name === "string" && space.name.trim() && space.name.trim() !== "~"
      ? space.name.trim()
      : "";
  const name =
    (sameAsSessionFolder && matchedSess?.workspaceName) ||
    (space?.named && sameAsSpaceFolder && explicitSpaceName) ||
    folderBasename(folder) ||
    explicitSpaceName ||
    machine ||
    "";

  return {
    kind: branch ? "branch-group" : "workspace",
    workspaceKey,
    name,
    folder,
    machine,
    branch,
    spaceId,
  };
}

/**
 * Resolve what clicking the pane header's `+` button does based on keyboard modifiers:
 * - Alt+Click -> "terminal" (direct plain terminal)
 * - Shift+Click or Cmd+Click (macOS) / Ctrl+Click (Linux/Windows) -> "primary-agent"
 * - Plain click -> "menu" (anchored Workspace quick-launch popup)
 */
export function resolvePanePlusAction(modifiers = {}, platform = null) {
  if (modifiers?.alt) return "terminal";
  if (modifiers?.shift) return "primary-agent";
  if (platform === "macos") {
    return modifiers?.platform ? "primary-agent" : "menu";
  }
  if (platform === "linux" || platform === "windows") {
    return modifiers?.control ? "primary-agent" : "menu";
  }
  if (modifiers?.platform || modifiers?.control) return "primary-agent";
  return "menu";
}

export function resolvePanePrimaryAgent(agents = [], defaultAgent = null) {
  if (!Array.isArray(agents)) return null;
  const installed = agents.filter(
    (a) =>
      a &&
      typeof a === "object" &&
      a.installed !== false &&
      Array.isArray(a.run) &&
      a.run.length > 0,
  );
  if (installed.length === 0) return null;

  if (typeof defaultAgent === "string" && defaultAgent.trim()) {
    const wanted = defaultAgent.trim().toLowerCase();
    const match = installed.find(
      (a) =>
        String(a.key ?? "").toLowerCase() === wanted ||
        String(a.name ?? "").toLowerCase() === wanted,
    );
    if (match) return match;
  }

  return installed[0];
}

function expandTildeAndSymlink(rawPath, home = "") {
  let raw = typeof rawPath === "string" ? rawPath.trim() : "";
  const normHome = normalizeLaunchFolder(home);
  if (normHome && (raw === "~" || raw.startsWith("~/"))) {
    raw = raw === "~" ? normHome : `${normHome}${raw.slice(1)}`;
  }
  const norm = normalizeLaunchFolder(raw);
  const out = new Set(norm ? [norm] : []);
  if (norm === "/tmp" || norm.startsWith("/tmp/")) out.add(`/private${norm}`);
  else if (norm === "/private/tmp" || norm.startsWith("/private/tmp/")) out.add(norm.slice("/private".length));
  else if (norm === "/var" || norm.startsWith("/var/")) out.add(`/private${norm}`);
  else if (norm === "/private/var" || norm.startsWith("/private/var/")) out.add(norm.slice("/private".length));
  return out;
}

function liveSpaceFolder(space, panes = [], home = "") {
  const tabIds = new Set((space.tabs ?? []).map((tb) => tb.id));
  const liveCwd = panes.find((p) => tabIds.has(p.tab) && p.cwd)?.cwd;
  const raw = liveCwd || space.folder || "~";
  const normHome = normalizeLaunchFolder(home);
  if (!space.machine && normHome && (raw === "~" || raw.startsWith("~/"))) {
    return normalizeLaunchFolder(raw === "~" ? normHome : `${normHome}${raw.slice(1)}`);
  }
  return normalizeLaunchFolder(raw);
}

function spaceMatchesTargetSet(space, panes, targetSet, home = "") {
  const effectiveHome = space.machine ? "" : home;
  for (const cand of [liveSpaceFolder(space, panes, effectiveHome), space.folder]) {
    for (const v of expandTildeAndSymlink(cand, effectiveHome)) {
      if (targetSet.has(v)) return true;
    }
  }
  return false;
}

function findMatchingOpenSpace({
  folder,
  machine = null,
  spaces = [],
  panes = [],
  spaceId = null,
  home = "",
} = {}) {
  const targetMachine = normalizeMachine(machine);
  const targetSet = expandTildeAndSymlink(folder, targetMachine ? "" : home);

  if (spaceId) {
    const direct = spaces.find(
      (s) =>
        s.id === spaceId &&
        normalizeMachine(s.machine) === targetMachine &&
        spaceMatchesTargetSet(s, panes, targetSet, home),
    );
    if (direct) return direct;
  }

  const byFolder = spaces.find(
    (s) =>
      normalizeMachine(s.machine) === targetMachine &&
      spaceMatchesTargetSet(s, panes, targetSet, home),
  );
  if (byFolder) return byFolder;

  if (spaceId) {
    return spaces.find((s) => s.id === spaceId && normalizeMachine(s.machine) === targetMachine) ?? null;
  }

  return null;
}

/**
 * Build the Herdr `run(cmd, args)` invocation for launching an agent or plain terminal
 * into the clicked pane's Workspace:
 * - Matching open space -> `tab.new` using `folder` (NEVER `cwd`)
 * - Fallback / unmapped space -> `space.new` using `folder` and `machine: machine ?? ""`
 */
export function buildPaneLaunchCommand({
  target = {},
  mode = "terminal",
  agent = null,
  spaces = [],
  panes = [],
  home = "",
} = {}) {
  const folder = normalizeLaunchFolder(target.folder) || "~";
  const machine = normalizeMachine(target.machine);
  const matchingSpace = findMatchingOpenSpace({
    folder,
    machine,
    spaces,
    panes,
    spaceId: target.spaceId ?? null,
    home,
  });

  const resolvedArgv =
    mode === "terminal"
      ? null
      : Array.isArray(agent?.run) && agent.run.length > 0
        ? [...agent.run]
        : null;
  const resolvedName =
    mode === "terminal"
      ? null
      : typeof agent?.name === "string" && agent.name.trim()
        ? agent.name.trim()
        : null;

  if (matchingSpace) {
    const args = {
      space: matchingSpace.id,
      folder,
    };
    if (resolvedName) args.name = resolvedName;
    if (resolvedArgv) args.argv = resolvedArgv;
    return { cmd: "tab.new", args };
  }

  const args = {
    folder,
    machine: machine ?? "",
  };
  if (resolvedName) args.tab = resolvedName;
  if (resolvedArgv) args.argv = resolvedArgv;
  return { cmd: "space.new", args };
}

/**
 * Read the live window viewport width in window pixels from the ambient `window` global, or null.
 * Mirrors `readViewportSize` in `core/pane-drag.js`: GPUI exposes `viewport_size()` only on the
 * ambient `window` (never on callback `cx`) and throws outside a host call, so the read is guarded.
 */
export function readViewportSize(root = globalThis) {
  try {
    const size = root?.window?.viewport_size?.();
    const width = Number(size?.width);
    const height = Number(size?.height);
    if (Number.isFinite(width) && width > 0 && Number.isFinite(height) && height > 0) {
      return { width, height };
    }
  } catch {}
  return null;
}

export function readMousePosition(root = globalThis) {
  try {
    const pos = root?.window?.mouse_position?.();
    const x = Number(pos?.x);
    const y = Number(pos?.y);
    if (Number.isFinite(x) && Number.isFinite(y)) {
      return { x, y };
    }
  } catch {}
  return null;
}

export function readViewportWidth(root = globalThis) {
  return readViewportSize(root)?.width ?? null;
}

/**
 * Compute clamped window-pixel `{ x, y }` anchor for a Pane Header global popup
 * (`global.host` Machine Summary or `global.quota` Account Usage):
 * - Below the bar/chip when `bottom === false` (`position === "top"`)
 * - Above the bar/chip when `bottom === true` (`position === "bottom"`)
 * - Clamped horizontally and vertically against `viewport` using `zoom` so it never clips off-screen.
 */
export function computePanePopupAnchor(
  event,
  {
    bottom = false,
    popupWidth = PANE_MACHINE_SUMMARY_WIDTH,
    popupHeight = PANE_MACHINE_SUMMARY_HEIGHT,
    zoom = 1,
    viewport = null,
    fallbackPosition = null,
  } = {},
) {
  const scale = Number.isFinite(zoom) && zoom > 0 ? zoom : 1;
  const safeWidth =
    Number.isFinite(popupWidth) && popupWidth > 0 ? Math.round(popupWidth) : PANE_MACHINE_SUMMARY_WIDTH;
  const safeHeight =
    Number.isFinite(popupHeight) && popupHeight > 0 ? Math.round(popupHeight) : PANE_MACHINE_SUMMARY_HEIGHT;
  const popupWinWidth = Math.round(safeWidth * scale);
  const popupWinHeight = Math.round(safeHeight * scale);
  const marginWin = Math.round(PANE_POPUP_EDGE_MARGIN_PX * scale);
  const gapWin = Math.round(PANE_POPUP_BAR_GAP_PX * scale);
  const halfBarWin = Math.round((PANE_HEADER_HEIGHT_PX / 2) * scale);

  const bounds = event?.bounds;
  const hasBounds =
    bounds &&
    Number.isFinite(bounds.x) &&
    Number.isFinite(bounds.y) &&
    Number.isFinite(bounds.width) &&
    Number.isFinite(bounds.height);

  const rawPos = event?.position ?? fallbackPosition;
  const hasPos = rawPos && Number.isFinite(rawPos.x) && Number.isFinite(rawPos.y);

  if (!hasBounds && !hasPos) {
    return null;
  }

  let rawX;
  let rawY;
  if (hasBounds) {
    rawX = Math.round(bounds.x);
    rawY = bottom
      ? Math.round(bounds.y - gapWin - popupWinHeight)
      : Math.round(bounds.y + bounds.height + gapWin);
  } else {
    rawX = Math.round(rawPos.x);
    rawY = bottom
      ? Math.round(rawPos.y - halfBarWin - gapWin - popupWinHeight)
      : Math.round(rawPos.y + halfBarWin + gapWin);
  }

  let x = Math.max(marginWin, rawX);
  if (Number.isFinite(viewport?.width) && viewport.width > 0) {
    const maxX = Math.max(marginWin, Math.round(viewport.width - popupWinWidth - marginWin));
    x = Math.max(marginWin, Math.min(rawX, maxX));
  }

  let y = Math.max(marginWin, rawY);
  if (Number.isFinite(viewport?.height) && viewport.height > 0) {
    const maxY = Math.max(marginWin, Math.round(viewport.height - popupWinHeight - marginWin));
    y = Math.max(marginWin, Math.min(rawY, maxY));
  }

  return { x, y };
}

/**
 * Compute window-pixel anchor `{ x, y }` for the Workspace quick-launch popup beneath the
 * pane header's `+` button (right-aligned to the button and clamped to the viewport).
 */
export function computePaneLaunchAnchor(
  event,
  {
    bottom = false,
    popupWidth = PANE_LAUNCH_POPUP_WIDTH,
    zoom = 1,
    viewportWidth = null,
  } = {},
) {
  const safeZoom = Number.isFinite(zoom) && zoom > 0 ? zoom : 1;
  const popupWinWidth = Math.round(popupWidth * safeZoom);
  const margin = 8;
  const gap = 4;

  const bounds = event?.bounds;
  if (
    bounds &&
    Number.isFinite(bounds.x) &&
    Number.isFinite(bounds.y) &&
    Number.isFinite(bounds.width) &&
    Number.isFinite(bounds.height)
  ) {
    let x = Math.round(bounds.x + bounds.width - popupWinWidth);
    if (Number.isFinite(viewportWidth) && viewportWidth > 0) {
      x = Math.min(x, Math.round(viewportWidth - popupWinWidth - margin));
    }
    x = Math.max(margin, x);
    const y = bottom
      ? Math.max(margin, Math.round(bounds.y - gap))
      : Math.round(bounds.y + bounds.height + gap);
    return { x, y };
  }

  const pos = event?.position;
  if (pos && Number.isFinite(pos.x) && Number.isFinite(pos.y)) {
    let x = Math.round(pos.x);
    if (Number.isFinite(viewportWidth) && viewportWidth > 0) {
      x = Math.min(x, Math.round(viewportWidth - popupWinWidth - margin));
    }
    return {
      x: Math.max(margin, x),
      y: Math.max(margin, Math.round(pos.y + (bottom ? -gap : gap))),
    };
  }

  return null;
}

/**
 * Build the `openOverlay` spec for `arbor-sidebar`'s explicit-height `quick-launch` popup.
 */
export function buildPaneQuickLaunchOverlaySpec(target = {}, anchor = null) {
  const folder = normalizeLaunchFolder(target.folder) || "~";
  return {
    mod: ARBOR_SIDEBAR_MOD,
    kind: "popup",
    width: PANE_LAUNCH_POPUP_WIDTH,
    height: PANE_LAUNCH_POPUP_HEIGHT,
    ...(anchor ? { at: anchor } : {}),
    props: {
      overlayMode: "quick-launch",
      targetKind: target.kind ?? "workspace",
      workspaceKey: target.workspaceKey ?? null,
      workspaceName: target.name ?? "",
      folder,
      machine: normalizeMachine(target.machine),
      branch: target.branch ?? null,
      spaceId: target.spaceId ?? null,
    },
  };
}

// Herdr's own new menu, opened the way Herdr's `tabs` mod opens it.
const HERDR_NEW_MENU_SPEC = Object.freeze({ mod: "new-menu", kind: "popup", width: 250, height: 512 });

/** A readable layout that mounts no `arbor-sidebar` (hidden counts as mounted): standalone Canopy. */
function lacksArborSidebar(host) {
  const layout = host.layout?.();
  return Boolean(layout && typeof layout === "object") && !mountsMod(layout, ARBOR_SIDEBAR_MOD);
}

function readCachedKnownAgents(host, machine = null) {
  const map = host?.shared?.(SHARED_KNOWN_AGENTS_KEY);
  const key = normalizeMachine(machine) ?? "";
  return Array.isArray(map?.[key]) ? map[key] : [];
}

function writeCachedKnownAgents(host, machine, list) {
  if (!Array.isArray(list) || typeof host?.setShared !== "function") return;
  const key = normalizeMachine(machine) ?? "";
  const prev = host.shared?.(SHARED_KNOWN_AGENTS_KEY);
  const next = { ...(prev && typeof prev === "object" ? prev : {}), [key]: list };
  try {
    if (JSON.stringify(prev) === JSON.stringify(next)) return;
  } catch {}
  host.setShared(SHARED_KNOWN_AGENTS_KEY, next);
}

/**
 * Handle left mouse-down on the pane header's `+` button:
 * immediately cancel any armed header drag, stop propagation, and capture the popup anchor.
 */
export function handlePanePlusPress({
  event = null,
  dragRuntime = null,
  stopPropagation = null,
  bottom = false,
  zoom = 1,
  viewportWidth = null,
} = {}) {
  dragRuntime?.cancel?.("pane-launch");
  stopPropagation?.();
  return computePaneLaunchAnchor(event, { bottom, zoom, viewportWidth });
}

/**
 * Dispatch a click on the pane header's `+` button:
 * - Plain click -> opens anchored `arbor-sidebar` quick-launch popup (`kind: "popup"`), or
 *   Herdr's own `new-menu` popup when the layout mounts no `arbor-sidebar` (standalone Canopy)
 * - Alt+Click -> launches plain terminal directly into the pane's Workspace
 * - Shift+Click / Cmd(Ctrl)+Click -> launches primary coding agent directly (fetching
 *   `knownAgents({ on: machine })` via `spawn` when cache is cold, falling back to terminal)
 */
export function dispatchPanePlusClick({
  host,
  target,
  modifiers = {},
  anchor = null,
  platform = null,
  spawn = null,
  isClosed = null,
} = {}) {
  if (!host || !target) return null;
  const resolvedPlatform = platform ?? host.window?.()?.platform ?? null;
  const action = resolvePanePlusAction(modifiers, resolvedPlatform);

  const runDirect = (mode, agent = null) => {
    const command = buildPaneLaunchCommand({
      target,
      mode,
      agent,
      spaces: host.spaces?.() ?? [],
      panes: host.panes?.() ?? [],
      home: host.home?.() ?? "",
    });
    host.run?.(command.cmd, command.args);
    return command;
  };

  if (action === "terminal") {
    return { action, dispatched: runDirect("terminal") };
  }

  if (action === "primary-agent") {
    const defaultAgent = host.shared?.(SHARED_SETTINGS_KEY)?.defaultAgent ?? null;
    const cached = readCachedKnownAgents(host, target.machine);
    const primary = resolvePanePrimaryAgent(cached, defaultAgent);
    if (primary) {
      return { action, agent: primary, dispatched: runDirect("agent", primary) };
    }
    if (typeof host.knownAgents === "function" && typeof spawn === "function") {
      spawn(async () => {
        let fetched = [];
        try {
          const list = await host.knownAgents({ on: normalizeMachine(target.machine) });
          if (Array.isArray(list)) {
            fetched = list;
            writeCachedKnownAgents(host, target.machine, list);
          }
        } catch {}
        if (isClosed?.()) return;
        const resolved = resolvePanePrimaryAgent(
          fetched,
          host.shared?.(SHARED_SETTINGS_KEY)?.defaultAgent ?? defaultAgent,
        );
        if (resolved) runDirect("agent", resolved);
        else runDirect("terminal");
      });
      return { action, dispatched: null, needsAgents: true };
    }
    return { action, dispatched: runDirect("terminal") };
  }

  const spec = lacksArborSidebar(host)
    ? { ...HERDR_NEW_MENU_SPEC, ...(anchor ? { at: anchor } : {}) }
    : buildPaneQuickLaunchOverlaySpec(target, anchor);
  host.openOverlay?.(spec);
  return { action: "menu", overlay: spec };
}
