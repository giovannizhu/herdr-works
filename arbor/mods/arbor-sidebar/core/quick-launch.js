// Pure GPUI-free folder-targeted Quick Launch engine for Arbor.
// Handles primary agent resolution, `+` menu model, Cmd/Ctrl/Alt click dispatch,
// `tab.new` vs `space.new` routing, and Herdr `worktree` dialog overlay specs.

import { DEFAULT_LOCALE, t } from "./i18n.js";
import { normalizePath } from "./path-tree.js";

export const SHARED_KNOWN_AGENTS_KEY = "herdr-works.arbor.knownAgents";

export function filterInstalledAgents(agents = []) {
  if (!Array.isArray(agents)) return [];
  return agents.filter(
    (a) =>
      a &&
      typeof a === "object" &&
      a.installed !== false &&
      Array.isArray(a.run) &&
      a.run.length > 0,
  );
}

/**
 * Resolve the effective primary coding agent on a machine:
 * explicit `defaultAgent` setting if installed, else first installed agent.
 */
export function resolvePrimaryAgent(agents = [], defaultAgent = null) {
  const installed = filterInstalledAgents(agents);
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

/**
 * Build the compact `+` launch overlay menu for a Workspace or Branch Group target.
 * Order:
 *  1. Effective primary coding agent (shortcut "1", Enter default)
 *  2. Remaining installed coding agents on that machine ("2".."9")
 *  3. Plain Terminal (Enter default if zero installed agents)
 *  4. New Worktree…
 */
export function buildQuickLaunchMenu({ target = {}, agents = [], defaultAgent = null, locale = DEFAULT_LOCALE } = {}) {
  const installed = filterInstalledAgents(agents);
  const primaryAgent = resolvePrimaryAgent(installed, defaultAgent);
  const orderedAgents = primaryAgent
    ? [primaryAgent, ...installed.filter((a) => a.key !== primaryAgent.key)]
    : [];

  const items = [];
  orderedAgents.forEach((agent, index) => {
    items.push({
      kind: "agent",
      key: agent.key,
      label: agent.name || agent.key,
      shortcut: index < 9 ? String(index + 1) : "",
      isPrimary: index === 0,
      enterDefault: index === 0,
      agent,
    });
  });

  items.push({
    kind: "terminal",
    key: "terminal",
    label: t(locale, "menu.quickLaunch.terminal"),
    shortcut: "",
    isPrimary: false,
    enterDefault: orderedAgents.length === 0,
    agent: null,
  });

  items.push({
    kind: "worktree",
    key: "worktree",
    label: t(locale, "menu.quickLaunch.newWorktree"),
    shortcut: "",
    isPrimary: false,
    enterDefault: false,
    agent: null,
  });

  return {
    target: {
      kind: target.kind ?? "workspace",
      workspaceKey: target.workspaceKey ?? null,
      folder: normalizePath(target.folder),
      machine: target.machine ?? null,
      name: target.name ?? "",
      branch: target.branch ?? null,
      spaceId: target.spaceId ?? null,
    },
    primaryAgent,
    installedAgents: orderedAgents,
    items,
  };
}

/**
 * Resolve what clicking a row's `+` button should do based on keyboard modifiers:
 * - Alt+Click -> "terminal" (immediate plain terminal, zero popup)
 * - Cmd+Click (macOS) / Ctrl+Click (Linux/Windows) -> "primary-agent" (immediate primary agent)
 * - Plain click -> "menu" (compact launch popup)
 */
export function resolvePlusClickAction(modifiers = {}, platform = null) {
  if (modifiers?.alt) return "terminal";
  if (platform === "macos") {
    return modifiers?.platform ? "primary-agent" : "menu";
  }
  if (platform === "linux" || platform === "windows") {
    return modifiers?.control ? "primary-agent" : "menu";
  }
  if (modifiers?.platform || modifiers?.control) return "primary-agent";
  return "menu";
}

function expandTildeAndSymlink(rawPath, home = "") {
  let raw = typeof rawPath === "string" ? rawPath.trim() : "";
  const normHome = normalizePath(home);
  if (normHome && (raw === "~" || raw.startsWith("~/"))) {
    raw = raw === "~" ? normHome : `${normHome}${raw.slice(1)}`;
  }
  const norm = normalizePath(raw);
  const out = new Set(norm ? [norm] : []);
  if (norm === "/tmp" || norm.startsWith("/tmp/")) out.add(`/private${norm}`);
  else if (norm === "/private/tmp" || norm.startsWith("/private/tmp/")) out.add(norm.slice("/private".length));
  else if (norm === "/var" || norm.startsWith("/var/")) out.add(`/private${norm}`);
  else if (norm === "/private/var" || norm.startsWith("/private/var/")) out.add(norm.slice("/private".length));
  return out;
}

function liveSpaceFolder(space, panes = [], home = "") {
  const tabIds = new Set((space.tabs ?? []).map((t) => t.id));
  const liveCwd = panes.find((p) => tabIds.has(p.tab) && p.cwd)?.cwd;
  const raw = liveCwd || space.folder || "~";
  const normHome = normalizePath(home);
  if (!space.machine && normHome && (raw === "~" || raw.startsWith("~/"))) {
    return normalizePath(raw === "~" ? normHome : `${normHome}${raw.slice(1)}`);
  }
  return normalizePath(raw);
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

/**
 * Find an already-open Herdr space matching `{ folder, machine }`.
 */
export function findMatchingOpenSpace({
  folder,
  machine = null,
  spaces = [],
  panes = [],
  spaceId = null,
  home = "",
} = {}) {
  const targetMachine = machine ?? null;
  const targetSet = expandTildeAndSymlink(folder, targetMachine ? "" : home);

  if (spaceId) {
    const direct = spaces.find(
      (s) =>
        s.id === spaceId &&
        (s.machine ?? null) === targetMachine &&
        spaceMatchesTargetSet(s, panes, targetSet, home),
    );
    if (direct) return direct;
  }

  const byFolder = spaces.find(
    (s) =>
      (s.machine ?? null) === targetMachine &&
      spaceMatchesTargetSet(s, panes, targetSet, home),
  );
  if (byFolder) return byFolder;

  if (spaceId) {
    return spaces.find((s) => s.id === spaceId && (s.machine ?? null) === targetMachine) ?? null;
  }

  return null;
}

/**
 * Build the exact Herdr `run(cmd, args)` invocation for launching an agent, terminal,
 * or resumed session in `{ folder, machine }`.
 * - Open matching space -> `tab.new` using `folder` (NEVER `cwd`) and optional explicit `name`
 * - Dormant / closed target -> `space.new` using `folder`, `machine: machine ?? ""`, and optional explicit `tab`
 * Normal agent launches omit `name`/`tab` so `herdr-app` natively tracks the active program and
 * reverts cleanly to the shell name when the agent exits.
 */
export function buildLaunchCommand({
  target = {},
  mode = "terminal",
  agent = null,
  argv = null,
  name = null,
  spaces = [],
  panes = [],
  home = "",
} = {}) {
  const folder = normalizePath(target.folder);
  const machine = target.machine ?? null;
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
      : Array.isArray(argv) && argv.length > 0
        ? [...argv]
        : Array.isArray(agent?.run) && agent.run.length > 0
          ? [...agent.run]
          : null;

  const resolvedTabName =
    mode === "terminal"
      ? null
      : typeof name === "string" && name.trim()
        ? name.trim()
        : null;

  if (matchingSpace) {
    const args = {
      space: matchingSpace.id,
      folder,
    };
    if (resolvedTabName) args.name = resolvedTabName;
    if (resolvedArgv) args.argv = resolvedArgv;
    return { cmd: "tab.new", args };
  }

  const args = {
    folder,
    machine: machine ?? "",
  };
  if (resolvedTabName) args.tab = resolvedTabName;
  if (resolvedArgv) args.argv = resolvedArgv;
  return { cmd: "space.new", args };
}

/**
 * Build the Herdr `openOverlay` spec for `New Worktree…` matching `mods/worktree/main.js`.
 */
export function buildWorktreeOverlaySpec(target = {}, spaces = [], panes = []) {
  const folder = normalizePath(target.folder);
  const machine = target.machine ?? null;
  const matchingSpace = findMatchingOpenSpace({
    folder,
    machine,
    spaces,
    panes,
    spaceId: target.spaceId ?? null,
  });

  return {
    mod: "worktree",
    kind: "dialog",
    width: 460,
    height: 280,
    props: {
      space: matchingSpace?.id ?? undefined,
      folder,
      machine,
      action: "new",
    },
  };
}

const POPUP_LAYOUT = Object.freeze({
  HEADER_HEIGHT: 50,
  BODY_PADDING_Y: 12,
  ROW_STEP: 32,
  LOADING_ROW_HEIGHT: 30,
  DIVIDER_HEIGHT: 9,
  QUICK_LAUNCH_SLACK: 4,
  QUICK_LAUNCH_MIN_HEIGHT: 132,
  QUICK_LAUNCH_MAX_HEIGHT: 352,
  SECTION_LABEL_HEIGHT: 25,
  EMPTY_RECENT_HEIGHT: 32,
  RECENT_SESSION_ROW_HEIGHT: 44,
  ACCENT_PICKER_HEIGHT: 78,
  WORKSPACE_MENU_SLACK: 8,
  WORKSPACE_MENU_MIN_HEIGHT: 240,
  WORKSPACE_MENU_MAX_HEIGHT: 432,
  ARCHIVE_CONFIRM_HEADER_HEIGHT: 56,
  ARCHIVE_CONFIRM_ROW_STEP: 34,
  ARCHIVE_CONFIRM_EMPTY_HEIGHT: 32,
  ARCHIVE_CONFIRM_FOOTER_HEIGHT: 46,
  ARCHIVE_CONFIRM_SLACK: 6,
  ARCHIVE_CONFIRM_MIN_HEIGHT: 148,
  ARCHIVE_CONFIRM_MAX_HEIGHT: 316,
});

/**
 * Compute an explicit bounded pixel height for the `+` quick-launch popup so
 * Herdr's auto-sized popup host gives the scrollable body a definite viewport.
 */
export function estimateQuickLaunchHeight({
  agentCount = 0,
  agentsLoading = false,
  hasTerminal = true,
  hasWorktree = true,
} = {}) {
  const count = Math.max(0, Number(agentCount) || 0);
  const estimatedPx =
    POPUP_LAYOUT.HEADER_HEIGHT +
    POPUP_LAYOUT.BODY_PADDING_Y +
    count * POPUP_LAYOUT.ROW_STEP +
    (count === 0 && Boolean(agentsLoading) ? POPUP_LAYOUT.LOADING_ROW_HEIGHT : 0) +
    POPUP_LAYOUT.DIVIDER_HEIGHT +
    (hasTerminal ? POPUP_LAYOUT.ROW_STEP : 0) +
    (hasWorktree ? POPUP_LAYOUT.ROW_STEP : 0) +
    POPUP_LAYOUT.QUICK_LAUNCH_SLACK;
  return Math.min(
    POPUP_LAYOUT.QUICK_LAUNCH_MAX_HEIGHT,
    Math.max(POPUP_LAYOUT.QUICK_LAUNCH_MIN_HEIGHT, estimatedPx),
  );
}

/**
 * Compute an explicit bounded pixel height for the right-click workspace-menu
 * popup so short menus fit snugly and tall history lists scroll smoothly.
 */
export function estimateWorkspaceMenuHeight({
  dormant = false,
  hasFolder = true,
  hasPrimaryAgent = false,
  recentSessionCount = 0,
} = {}) {
  const recentCount = Math.max(0, Number(recentSessionCount) || 0);
  const dormantQuickStartHeight =
    dormant && hasFolder
      ? (hasPrimaryAgent ? POPUP_LAYOUT.ROW_STEP : 0) +
        POPUP_LAYOUT.ROW_STEP +
        POPUP_LAYOUT.DIVIDER_HEIGHT
      : 0;
  const recentListHeight =
    recentCount === 0
      ? POPUP_LAYOUT.EMPTY_RECENT_HEIGHT
      : recentCount * POPUP_LAYOUT.RECENT_SESSION_ROW_HEIGHT;
  const footerActionsHeight =
    (hasFolder ? POPUP_LAYOUT.ROW_STEP : 0) +
    POPUP_LAYOUT.ROW_STEP +
    POPUP_LAYOUT.ROW_STEP;

  const estimatedPx =
    POPUP_LAYOUT.HEADER_HEIGHT +
    POPUP_LAYOUT.BODY_PADDING_Y +
    dormantQuickStartHeight +
    POPUP_LAYOUT.SECTION_LABEL_HEIGHT +
    recentListHeight +
    POPUP_LAYOUT.DIVIDER_HEIGHT +
    POPUP_LAYOUT.ACCENT_PICKER_HEIGHT +
    POPUP_LAYOUT.DIVIDER_HEIGHT +
    footerActionsHeight +
    POPUP_LAYOUT.WORKSPACE_MENU_SLACK;
  return Math.min(
    POPUP_LAYOUT.WORKSPACE_MENU_MAX_HEIGHT,
    Math.max(POPUP_LAYOUT.WORKSPACE_MENU_MIN_HEIGHT, estimatedPx),
  );
}

/**
 * Compute an explicit bounded pixel height for the archive confirmation popup
 * so Herdr's `kind: "popup"` host gives the active-session list a definite frame.
 */
export function estimateArchiveConfirmHeight(sessionCount = 0) {
  const count = Math.max(0, Number(sessionCount) || 0);
  const listHeight =
    count === 0
      ? POPUP_LAYOUT.ARCHIVE_CONFIRM_EMPTY_HEIGHT
      : count * POPUP_LAYOUT.ARCHIVE_CONFIRM_ROW_STEP;
  const estimatedPx =
    POPUP_LAYOUT.ARCHIVE_CONFIRM_HEADER_HEIGHT +
    POPUP_LAYOUT.BODY_PADDING_Y +
    listHeight +
    POPUP_LAYOUT.ARCHIVE_CONFIRM_FOOTER_HEIGHT +
    POPUP_LAYOUT.ARCHIVE_CONFIRM_SLACK;
  return Math.min(
    POPUP_LAYOUT.ARCHIVE_CONFIRM_MAX_HEIGHT,
    Math.max(POPUP_LAYOUT.ARCHIVE_CONFIRM_MIN_HEIGHT, estimatedPx),
  );
}
