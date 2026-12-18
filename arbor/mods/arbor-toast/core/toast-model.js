// Pure GPUI-free Arbor Toast Session/Workspace matcher, view-model projector,
// and action dispatcher. Zero GPUI / Herdr runtime imports.

import {
  MACHINE_HOMES_SHARED_KEY,
  NEUTRAL_ACCENT_KEY,
  accentIdentityHome,
  resolveRegistryEntryAccent,
  resolveWorkspaceAccentKey,
} from "./accent.js";
import { normalizeStatus, recognizeStatus, statusToken } from "./agent-status.js";
import { createTranslator, readSharedLocale } from "./i18n.js";
import { isTerminalEnded } from "./live-terminal.js";
import {
  headlessTerminalTitle,
  cleanLiveTitle,
  isGenericTitle,
  projectPaneTitle,
  projectSession,
} from "./session-projection.js";
import {
  cleanNotificationBody,
  cleanTailSingleLine,
  computeTailTransitionKey,
  createToastTailReader,
  extractOscInfo,
  formatBlockedKind,
  stripLeadingKindPrefix,
} from "./toast-snippets.js";
import {
  ALLOWED_SESSION_FOCUS_ACTIONS,
  isSessionFocusAction,
} from "./toast-queue.js";

export {
  cleanLiveTitle,
  cleanTailSingleLine,
  createToastTailReader,
  formatBlockedKind,
};

export const SHARED_KEYS = Object.freeze({
  REGISTRY: "herdr-works.arbor.registry",
  MACHINE_HOMES: MACHINE_HOMES_SHARED_KEY,
  DOCK_CONTEXT: "herdr-works.arbor.dockContext",
  TOAST_QUEUE: "herdr-works.arbor.toastQueue",
  TOAST_HOST: "herdr-works.arbor.toastHostReady",
});

// CONTRIBUTING.md §4.3: reserve `working`, `blocked`, and `done` strictly for live
// Session attention; map generic non-session notification levels to ANSI / accent tokens.
const GENERIC_LEVEL_TOKENS = Object.freeze({
  error: "ansi1",
  warning: "ansi3",
  success: "ansi2",
  info: "accent",
});

const LOGIN_BODY_RE = /^([a-z0-9][a-z0-9_.-]{0,31}) needs login; run hc machine login \1$/;

function firstLine(value) {
  if (typeof value !== "string") return "";
  return value.split(/\r?\n/, 1)[0];
}

function normalizeFolder(raw) {
  if (!raw || typeof raw !== "string") return "";
  const cleaned = raw.trim().replace(/\\/g, "/").replace(/\/+/g, "/");
  return cleaned.length > 1 && cleaned.endsWith("/") ? cleaned.slice(0, -1) : cleaned;
}

function folderBasename(folder, fallback = "Workspace") {
  const norm = normalizeFolder(folder);
  if (!norm) return fallback;
  if (norm === "/" || norm === "~") return norm;
  const parts = norm.split("/").filter(Boolean);
  return parts[parts.length - 1] ?? norm;
}

function canonicalWorkspaceKey(machine, folder) {
  return `${machine ?? "local"}:${normalizeFolder(folder) || "~"}`;
}

function inferMachineFromPrefixedId(id) {
  if (typeof id !== "string") return null;
  const idx = id.indexOf("/");
  return idx > 0 ? id.slice(0, idx) : null;
}

function normalizeRemoteMachine(raw) {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.toLowerCase() === "local") return null;
  return trimmed;
}

function findRegistryWorkspace(registryDoc, machine, folder) {
  const map = registryDoc?.workspaces;
  if (!map || typeof map !== "object") return null;
  const normFolder = normalizeFolder(folder);
  const directKey = canonicalWorkspaceKey(machine, normFolder);
  if (map[directKey]) return map[directKey];

  for (const entry of Object.values(map)) {
    if (!entry || typeof entry !== "object") continue;
    const entryMachine = normalizeRemoteMachine(entry.machine);
    if (entryMachine !== (machine ?? null)) continue;
    if (normalizeFolder(entry.folder) === normFolder) return entry;
    if (
      Array.isArray(entry.worktrees) &&
      entry.worktrees.some((wt) => normalizeFolder(wt) === normFolder)
    ) {
      return entry;
    }
  }
  return null;
}

/**
 * Title of the row a toast or Peek Window targets, through the Session Projection, so it
 * matches the sidebar: a Child Terminal without a pane of its own shows its sidebar row's title, a
 * non-lead Split Pane its pane title, and anything else its Session title. The sidebar's
 * projected title in `herdr-works.arbor.dockContext` wins for the Session title because only the
 * sidebar knows explicit renames. Returns null when nothing live matches.
 */
export function resolveTargetTitle(target) {
  return resolveTargetTitleInfo(target)?.title ?? null;
}

/**
 * `resolveTargetTitle` plus Session Projection's `genericTitle` flag for that title:
 * `{ title, genericTitle }`, or null when nothing live matches. The Session title takes the
 * flag the projection (or the sidebar's dockContext) reports; a pane or Child Terminal title
 * goes through the projection's own generic-title rule.
 */
export function resolveTargetTitleInfo({
  liveTerm = null,
  pane = null,
  agent = null,
  tab = null,
  dockSession = null,
  panes = [],
  agents = [],
  tr,
}) {
  const own = (title) => (title ? { title, genericTitle: isGenericTitle(title) } : null);
  const labels = {
    terminal: tr("sidebar.terminal.defaultTitle"),
    agent: tr("sidebar.agent.defaultTitle"),
    childTerminal: tr("sidebar.childTerminal.defaultTitle"),
  };
  if (!pane && liveTerm) {
    const headless = own(headlessTerminalTitle(liveTerm, labels));
    if (headless) return headless;
  }
  const projection = tab ? projectSession(tab, { panes, agents, labels }) : null;
  if (pane && projection && projection.splits.length > 1 && projection.leadPane?.pane !== pane.pane) {
    return own(projectPaneTitle(pane, agent, labels));
  }
  if (dockSession?.title && (!tab || dockSession.tabId === tab.id || dockSession.key === tab.id)) {
    return {
      title: dockSession.title,
      genericTitle:
        typeof dockSession.genericTitle === "boolean" ? dockSession.genericTitle : isGenericTitle(dockSession.title),
    };
  }
  return projection ? { title: projection.title, genericTitle: projection.genericTitle } : null;
}

/**
 * The one host snapshot every arbor-toast surface resolves against: the live model lists,
 * window focus, the shared Arbor context (dock, registry, machine homes) and the locale.
 * `host` is the `herdr` module (or any port with the same functions); missing functions read
 * as empty. The In-App Toast stack, the Peek Window and System Notification all build it here.
 */
export function buildHostSnapshot(host = {}, options = {}) {
  const call = (name, fallback) => (typeof host?.[name] === "function" ? host[name]() : fallback);
  const shared = (key) => (typeof host?.shared === "function" ? host.shared(key) : undefined);
  const home = call("home", "") ?? "";
  const win = call("window", null);
  return {
    locale: readSharedLocale(host),
    spaces: call("spaces", null) ?? [],
    panes: call("panes", null) ?? [],
    agents: call("agents", null) ?? [],
    terminals: call("terminals", null) ?? [],
    home,
    windowActive: win?.active !== false,
    ...(options.includeFocused ? { focused: call("focused", null) } : {}),
    ...(options.includeHome ? { homeDir: home } : {}),
    dockContext: shared(SHARED_KEYS.DOCK_CONTEXT),
    registry: shared(SHARED_KEYS.REGISTRY),
    machineHomes: shared(SHARED_KEYS.MACHINE_HOMES),
    ...(Number.isFinite(options.now) ? { now: options.now } : {}),
    ...(options.tailTextByKey !== undefined ? { tailTextByKey: options.tailTextByKey } : {}),
  };
}

/**
 * True when the Arbor sidebar has published its context (registry or Focus Dock context).
 * Standalone Arbor Peek runs without either and falls back to neutral defaults.
 */
function hasArborContext(snapshot) {
  const isDoc = (v) => Boolean(v) && typeof v === "object";
  return isDoc(snapshot?.registry) || isDoc(snapshot?.dockContext);
}

function textOrNull(value) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

// True when a request names `terminal` and a pane that shows a different terminal.
function paneShowsOtherTerminal(pane, terminal) {
  return Boolean(terminal && typeof pane?.terminal === "string" && pane.terminal !== terminal);
}

// Finds the live rows (pane, agent, terminal, owning pane for a Child Terminal, tab, space,
// dock Session and Workspace) a request names. `found` is false when nothing live matches.
function locateTarget(snapshot, { terminal = null, paneId = null, tabId = null } = {}) {
  const spaces = Array.isArray(snapshot?.spaces) ? snapshot.spaces : [];
  const panes = Array.isArray(snapshot?.panes) ? snapshot.panes : [];
  const agents = Array.isArray(snapshot?.agents) ? snapshot.agents : [];
  const terminals = Array.isArray(snapshot?.terminals) ? snapshot.terminals : [];
  const dockSessions = Array.isArray(snapshot?.dockContext?.sessions)
    ? snapshot.dockContext.sessions
    : [];
  const dockWorkspaces = Array.isArray(snapshot?.dockContext?.workspaces)
    ? snapshot.dockContext.workspaces
    : [];

  const terminalByAddr = new Map();
  for (const t of terminals) {
    if (t?.address) terminalByAddr.set(t.address, t);
  }
  const paneById = new Map();
  const paneByTerminal = new Map();
  for (const p of panes) {
    if (p?.pane) paneById.set(p.pane, p);
    if (p?.terminal && !paneByTerminal.has(p.terminal)) paneByTerminal.set(p.terminal, p);
  }
  const agentByAddr = new Map();
  const agentByPane = new Map();
  for (const a of agents) {
    if (a?.address) agentByAddr.set(a.address, a);
    if (a?.pane && !agentByPane.has(a.pane)) agentByPane.set(a.pane, a);
  }

  // A request naming a terminal and a pane that shows another terminal carries an ancestor's
  // pane (a resolved Child Terminal target's `paneId`) or a stale one: the terminal stays the
  // target, and that pane names neither its pane, agent, nor dock Session.
  const requestedPane = paneId ? (paneById.get(paneId) ?? null) : null;
  const directPaneId = paneShowsOtherTerminal(requestedPane, terminal) ? null : paneId;
  let directPane = directPaneId ? requestedPane : null;
  const directAgent =
    (terminal && agentByAddr.get(terminal)) || (directPaneId && agentByPane.get(directPaneId)) || null;
  const targetTerminalAddr = terminal || directPane?.terminal || directAgent?.address || null;
  const directTerminal = targetTerminalAddr ? (terminalByAddr.get(targetTerminalAddr) ?? null) : null;
  if (!directPane && targetTerminalAddr) {
    directPane = paneByTerminal.get(targetTerminalAddr) ?? null;
  }

  // Walk the parent chain of a Child Terminal without a pane to its owning pane and agent.
  let ownerPane = directPane;
  let ownerAgent = directAgent;
  let ownerTerminalAddr = targetTerminalAddr;
  if (!ownerPane && directTerminal?.parent) {
    const seen = new Set([targetTerminalAddr]);
    let cur = directTerminal.parent;
    while (cur && !seen.has(cur)) {
      seen.add(cur);
      ownerTerminalAddr = cur;
      ownerPane = paneByTerminal.get(cur) ?? null;
      ownerAgent = agentByAddr.get(cur) ?? ownerAgent;
      if (ownerPane) break;
      cur = terminalByAddr.get(cur)?.parent ?? null;
    }
  }

  const ownTabId =
    tabId || directPane?.tab || directAgent?.tab || ownerPane?.tab || ownerAgent?.tab || null;

  const dockSession =
    (directPaneId && dockSessions.find((s) => s?.paneId === directPaneId)) ||
    (targetTerminalAddr && dockSessions.find((s) => s?.address === targetTerminalAddr)) ||
    (ownerPane?.pane && dockSessions.find((s) => s?.paneId === ownerPane.pane)) ||
    (ownerTerminalAddr && dockSessions.find((s) => s?.address === ownerTerminalAddr)) ||
    (ownTabId && dockSessions.find((s) => s?.tabId === ownTabId || s?.key === ownTabId)) ||
    null;

  const effectiveTabId = ownTabId || dockSession?.tabId || null;
  let matchedSpace = null;
  let matchedTab = null;
  for (const sp of spaces) {
    if (dockSession?.spaceId && sp?.id === dockSession.spaceId) {
      matchedSpace = sp;
    }
    for (const tb of sp?.tabs ?? []) {
      if (effectiveTabId && tb?.id === effectiveTabId) {
        matchedSpace = sp;
        matchedTab = tb;
        break;
      }
    }
    if (matchedTab) break;
  }
  const agentSpaceId = directAgent?.space || ownerAgent?.space || null;
  if (!matchedSpace && agentSpaceId) {
    matchedSpace = spaces.find((sp) => sp?.id === agentSpaceId) ?? null;
  }

  const dockWorkspace = dockSession?.workspaceKey
    ? (dockWorkspaces.find((w) => w?.key === dockSession.workspaceKey) ?? null)
    : null;

  return {
    found: Boolean(directPane || directAgent || directTerminal || dockSession),
    targetTerminalAddr,
    directPane,
    directAgent,
    directTerminal,
    ownerPane,
    ownerAgent,
    ownerTerminalAddr,
    effectiveTabId,
    matchedSpace,
    matchedTab,
    dockSession,
    dockWorkspace,
  };
}

/**
 * The Session target a terminal (or pane, or tab) names: its Workspace (key, name, accent
 * key), machine, branch, program, Session title, terminal/pane/tab/space ids and live Agent
 * Status. The In-App Toast and the Peek Window both resolve through here, so a toast and its
 * Peek always name the same Workspace and Session. `fallbacks` carries what the caller
 * already knows (a Peek Window's props) for when nothing live answers. Returns null when
 * nothing live matches and `requireLive` is set.
 */
export function resolveSessionTarget(snapshot = {}, request = {}, options = {}) {
  const tr = options.tr ?? createTranslator(options.locale ?? snapshot?.locale);
  const fallbacks = options.fallbacks ?? {};
  const ctx = locateTarget(snapshot, request);
  if (!ctx.found && options.requireLive) return null;

  const machine =
    normalizeRemoteMachine(ctx.dockSession?.machine) ??
    normalizeRemoteMachine(ctx.dockWorkspace?.machine) ??
    normalizeRemoteMachine(ctx.matchedSpace?.machine) ??
    normalizeRemoteMachine(fallbacks.machine) ??
    normalizeRemoteMachine(
      inferMachineFromPrefixedId(
        ctx.targetTerminalAddr ||
          request.paneId ||
          ctx.effectiveTabId ||
          fallbacks.paneId ||
          fallbacks.tabId ||
          fallbacks.spaceId,
      ),
    );

  const rawFolder =
    ctx.directPane?.cwd ||
    ctx.ownerPane?.cwd ||
    ctx.dockSession?.folder ||
    ctx.dockWorkspace?.folder ||
    ctx.matchedSpace?.folder ||
    null;
  const lookupFolder = ctx.dockWorkspace?.folder || rawFolder;
  const regEntry = lookupFolder ? findRegistryWorkspace(snapshot?.registry, machine, lookupFolder) : null;

  const workspaceFolder = ctx.dockWorkspace?.folder || regEntry?.folder || rawFolder || "";
  const workspaceKey =
    ctx.dockSession?.workspaceKey ||
    ctx.dockWorkspace?.key ||
    regEntry?.key ||
    fallbacks.workspaceKey ||
    canonicalWorkspaceKey(machine, workspaceFolder);

  const workspaceName =
    ctx.dockSession?.workspaceName ||
    ctx.dockWorkspace?.name ||
    regEntry?.name ||
    (ctx.matchedSpace?.named && ctx.matchedSpace.name
      ? ctx.matchedSpace.name
      : workspaceFolder
        ? folderBasename(workspaceFolder, tr("toast.fallback.workspace"))
        : null) ||
    fallbacks.workspaceName ||
    tr("toast.fallback.workspace");

  const regColors = snapshot?.registry?.workspaceColors ?? null;
  const identityHome = accentIdentityHome(
    machine,
    snapshot?.home ?? snapshot?.homeDir ?? "",
    snapshot?.machineHomes,
  );
  let accentKey = null;
  if (regEntry) {
    const resolved = resolveRegistryEntryAccent(regEntry, regColors, identityHome);
    if (regEntry.accentIdentity || resolved.accentCustom) {
      accentKey = resolved.accentKey;
    }
  }
  if (!accentKey) {
    accentKey =
      ctx.dockSession?.accentKey ||
      ctx.dockWorkspace?.accentKey ||
      fallbacks.accentKey ||
      null;
  }
  // Without the Arbor sidebar (no registry, no dock context published) a Workspace Accent
  // names nothing the user sees elsewhere: the card draws a neutral swatch instead.
  if (!accentKey) {
    if (!hasArborContext(snapshot)) accentKey = NEUTRAL_ACCENT_KEY;
    else if (workspaceFolder) {
      accentKey = resolveRegistryEntryAccent(regEntry ?? { folder: workspaceFolder }, regColors, identityHome)
        .accentKey;
    } else accentKey = resolveWorkspaceAccentKey(workspaceKey, regEntry?.accentColor ?? null);
  }

  const branch = textOrNull(
    ctx.directPane?.branch ||
      ctx.ownerPane?.branch ||
      ctx.dockSession?.branch ||
      ctx.dockWorkspace?.inlineBranch ||
      ctx.matchedSpace?.branch ||
      fallbacks.branch ||
      null,
  );

  const program =
    ctx.directAgent?.program ||
    ctx.directPane?.program ||
    ctx.directTerminal?.program ||
    ctx.dockSession?.program ||
    ctx.ownerAgent?.program ||
    ctx.ownerPane?.program ||
    fallbacks.program ||
    null;

  const targetTitle = resolveTargetTitleInfo({
    liveTerm: ctx.directTerminal,
    pane: ctx.directPane,
    agent: ctx.directAgent,
    tab: ctx.matchedTab,
    dockSession: ctx.dockSession,
    panes: Array.isArray(snapshot?.panes) ? snapshot.panes : [],
    agents: Array.isArray(snapshot?.agents) ? snapshot.agents : [],
    tr,
  });
  const fallbackTitle = fallbacks.sessionTitle || program?.name || fallbacks.lastResortTitle || "";
  const sessionTitle = targetTitle?.title || fallbackTitle || tr("toast.fallback.session");
  // Session Projection's flag for the shown title: true when it names only a shell.
  const genericTitle = targetTitle?.title ? targetTitle.genericTitle : isGenericTitle(fallbackTitle);

  // Live Agent Status: the terminal's own status first; a Child Terminal never takes its
  // owner's dock status, only its owner's pane or tab.
  const status =
    recognizeStatus(ctx.directTerminal?.status) ||
    recognizeStatus(ctx.directAgent?.status) ||
    recognizeStatus(ctx.directPane?.status) ||
    recognizeStatus(ctx.ownerPane?.status) ||
    (ctx.targetTerminalAddr === ctx.ownerTerminalAddr ? recognizeStatus(ctx.dockSession?.status) : null) ||
    recognizeStatus(ctx.matchedTab?.status);
  const ended = isTerminalEnded(ctx.directTerminal);

  return {
    ctx,
    workspaceKey,
    workspaceName,
    accentKey,
    workspaceFolder,
    rawFolder,
    machine: machine ?? null,
    branch,
    program,
    sessionTitle,
    genericTitle,
    status,
    ended,
    terminal: ctx.targetTerminalAddr || ctx.dockSession?.address || null,
    paneId: ctx.directPane?.pane || ctx.ownerPane?.pane || ctx.dockSession?.paneId || fallbacks.paneId || null,
    tabId: ctx.effectiveTabId || fallbacks.tabId || null,
    spaceId: ctx.matchedSpace?.id || ctx.dockSession?.spaceId || fallbacks.spaceId || null,
    spaceName: ctx.matchedSpace?.name ?? "",
  };
}

function matchTargetSession(toastProps, snapshot, tr) {
  const action = toastProps?.action;
  const args = action?.args && typeof action.args === "object" ? action.args : {};
  const actionName = typeof action?.name === "string" ? action.name : "";

  if (actionName && !isSessionFocusAction(actionName, args)) {
    return null;
  }

  const spaces = Array.isArray(snapshot.spaces) ? snapshot.spaces : [];
  const panes = Array.isArray(snapshot.panes) ? snapshot.panes : [];
  const dockSessions = Array.isArray(snapshot.dockContext?.sessions)
    ? snapshot.dockContext.sessions
    : [];

  let requestedPaneId = typeof args.pane === "string" && args.pane ? args.pane : null;
  let requestedTerminal = typeof args.terminal === "string" && args.terminal ? args.terminal : null;
  let requestedTabId =
    actionName === "tab.select" && typeof args.id === "string" && args.id ? args.id : null;
  const requestedSpaceId =
    typeof args.space === "string" && args.space
      ? args.space
      : actionName === "space.select" && typeof args.id === "string" && args.id
        ? args.id
        : null;

  if (!requestedPaneId && !requestedTerminal && !requestedTabId && requestedSpaceId) {
    const sp = spaces.find((s) => s?.id === requestedSpaceId) ?? null;
    const dockCand =
      dockSessions.find((s) => s?.spaceId === requestedSpaceId && s.status === "blocked") ||
      dockSessions.find((s) => s?.spaceId === requestedSpaceId && s.status === "done") ||
      null;
    if (dockCand) {
      requestedPaneId = dockCand.paneId ?? null;
      requestedTerminal = dockCand.address ?? null;
      requestedTabId = dockCand.tabId ?? null;
    } else if (sp?.tabs?.length) {
      const targetTab =
        sp.tabs.find((tb) => recognizeStatus(tb?.status) === "blocked") ||
        sp.tabs.find((tb) => recognizeStatus(tb?.status) === "done") ||
        sp.tabs.find((tb) => tb?.active) ||
        sp.tabs[0];
      requestedTabId = targetTab?.id ?? null;
      const tabPane = requestedTabId
        ? panes.find((p) => p?.tab === requestedTabId && p.terminal) ??
          panes.find((p) => p?.tab === requestedTabId) ??
          null
        : null;
      requestedPaneId = tabPane?.pane ?? null;
      requestedTerminal = tabPane?.terminal ?? null;
    }
  }

  if (!requestedPaneId && !requestedTerminal && !requestedTabId) {
    return null;
  }

  const target = resolveSessionTarget(
    snapshot,
    { terminal: requestedTerminal, paneId: requestedPaneId, tabId: requestedTabId },
    {
      tr,
      requireLive: true,
      fallbacks: { sessionTitle: cleanLiveTitle(toastProps?.title ?? "") || null },
    },
  );
  if (!target) return null;

  let status = null;
  if (target.status === "blocked") {
    status = "blocked";
  } else if (target.status === "done") {
    status = "done";
  } else if (toastProps?.level === "error" || toastProps?.level === "warning") {
    status = "blocked";
  } else if (toastProps?.level === "success") {
    status = "done";
  } else {
    // Plain `info` or level-less `notify()` targeting an `idle`/`working` pane is a generic
    // notification, not a Session attention alert (`blocked` / unseen `done`).
    return null;
  }

  return {
    ...target,
    status,
    tab: target.ctx.matchedTab,
    dockSession: target.ctx.dockSession,
    directTerminal: target.ctx.directTerminal,
    focusAction: resolveSafeFocusAction(action, null, target.paneId, target.terminal),
  };
}

export function dispatchToastAction(actionSpec, host = {}) {
  if (!actionSpec) return;
  if (actionSpec.type === "open-peek-window") {
    if (actionSpec.queueId && typeof host.dismissQueueItem === "function") {
      host.dismissQueueItem(actionSpec.queueId);
    }
    if (typeof host.openPeekWindow === "function") {
      host.openPeekWindow(actionSpec);
    }
    if (actionSpec.overlay && typeof host.closeOverlay === "function") {
      host.closeOverlay(actionSpec.overlay);
    }
    return;
  }
  if (actionSpec.type === "run-and-dismiss") {
    if (actionSpec.action?.name && typeof host.run === "function") {
      host.run(actionSpec.action.name, actionSpec.action.args ?? {});
    }
    if (actionSpec.queueId && typeof host.dismissQueueItem === "function") {
      host.dismissQueueItem(actionSpec.queueId);
    }
    if (actionSpec.overlay && typeof host.closeOverlay === "function") {
      host.closeOverlay(actionSpec.overlay);
    }
    return;
  }
  if (actionSpec.type === "dismiss") {
    if (actionSpec.queueId && typeof host.dismissQueueItem === "function") {
      host.dismissQueueItem(actionSpec.queueId);
    }
    if (actionSpec.overlay && typeof host.closeOverlay === "function") {
      host.closeOverlay(actionSpec.overlay);
    }
  }
}

export function formatElapsedDuration(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return null;
  const totalSec = Math.round(ms / 1000);
  if (totalSec < 60) return `${Math.max(1, totalSec)}s`;
  const m = Math.floor(totalSec / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h}h` : `${Math.floor(h / 24)}d`;
}

function resolveSafeFocusAction(preferredAction, fallbackAction, paneId, terminal) {
  if (preferredAction?.name && ALLOWED_SESSION_FOCUS_ACTIONS.has(preferredAction.name)) {
    return preferredAction;
  }
  if (fallbackAction?.name && ALLOWED_SESSION_FOCUS_ACTIONS.has(fallbackAction.name)) {
    return fallbackAction;
  }
  if (paneId) {
    return { name: "pane.focus", args: { pane: paneId } };
  }
  if (terminal) {
    return { name: "agent.focus", args: { terminal } };
  }
  return null;
}

function resolveDoneElapsedLabel(matched, now) {
  const dockDuration = matched.dockSession?.durationMs;
  if (Number.isFinite(dockDuration) && dockDuration > 0) {
    return formatElapsedDuration(dockDuration);
  }
  const terminalDuration = matched.directTerminal?.duration_ms;
  if (Number.isFinite(terminalDuration) && terminalDuration > 0) {
    return formatElapsedDuration(terminalDuration);
  }
  const workingSince = matched.tab?.working_since;
  if (Number.isFinite(workingSince) && workingSince > 0) {
    const endTs =
      Number.isFinite(matched.tab?.changed_at) && matched.tab.changed_at >= workingSince
        ? matched.tab.changed_at
        : now;
    if (Number.isFinite(endTs) && endTs > workingSince) {
      return formatElapsedDuration(endTs - workingSince);
    }
  }
  return null;
}

function buildPreviewMatchedSession(toastProps, tr) {
  const spec = toastProps?.previewSession;
  if (!spec || typeof spec !== "object") return null;
  // A preview without a status demos Needs you; any other value resolves through Agent Status.
  const status = spec.status == null ? "blocked" : normalizeStatus(spec.status);
  const workspaceName = spec.workspaceName || tr("toast.fallback.workspace");
  const machine = normalizeRemoteMachine(spec.machine);
  const workspaceKey = `${machine ?? "local"}:${workspaceName}`;
  const terminal = spec.terminal || null;
  const paneId = spec.paneId || null;
  return {
    status,
    workspaceKey,
    workspaceName,
    spaceName: workspaceName,
    spaceId: spec.spaceId ?? null,
    tabId: spec.tabId ?? null,
    // A collapsed standalone Peek carries NEUTRAL_ACCENT_KEY; only a spec without an accent (a
    // settings preview) derives one from its Workspace name.
    accentKey: spec.accentKey || resolveWorkspaceAccentKey(workspaceKey, null),
    branch: spec.branch || null,
    machine,
    sessionTitle: spec.sessionTitle || tr("toast.fallback.session"),
    program: spec.program || null,
    terminal,
    paneId,
    tab: null,
    dockSession: null,
    directTerminal: null,
    focusAction: resolveSafeFocusAction(toastProps?.action, null, paneId, terminal),
  };
}

// Notification worthiness (ADR 0015), keyed by event kind and then by Session status or
// alert level. In-App Toast shows every event Herdr emits (the queue dedups); a System
// Notification additionally needs the Herdr window to be inactive.
export const NOTIFICATION_WORTHINESS = Object.freeze({
  session: Object.freeze({ blocked: true, done: true }),
  login: true,
  alert: Object.freeze({ error: true, warning: true, success: false, info: false }),
  preview: false,
  "collapse-peek": false,
  suppressed: false,
});

const PREVIEW_SOURCES = Object.freeze(new Set(["preview", "preview-single"]));

function syntheticKind(event) {
  if (event?.source === "collapse-peek") return "collapse-peek";
  if (PREVIEW_SOURCES.has(event?.source) || event?.previewSession) return "preview";
  if (event?.suppressSystemNotification === true) return "suppressed";
  return null;
}

function systemWorthy(kind, key) {
  const row = NOTIFICATION_WORTHINESS[kind];
  return row !== null && typeof row === "object" ? row[key] === true : row === true;
}

/**
 * The Notification Target of one toast event against one host snapshot (see
 * `buildHostSnapshot`): its kind (`session`, `login`, `alert`, `preview`, `collapse-peek`,
 * `suppressed`), the resolved Session target for a Session event (Workspace, machine,
 * Session title, ids, Agent Status) and its worthiness `{ inApp, system }`. In-App Toast,
 * the Peek Window it opens, and System Notification all read this one resolution.
 */
export function resolveNotificationTarget(event = {}, snapshot = {}, locale = undefined) {
  const p = event ?? {};
  const tr = createTranslator(locale ?? snapshot?.locale);
  const level = typeof p.level === "string" ? p.level : null;
  const synthetic = syntheticKind(p);
  const rawBody = typeof p.body === "string" ? p.body : "";
  const login = LOGIN_BODY_RE.exec(rawBody);

  let target;
  if (login) {
    target = { kind: "login", machine: login[1] };
  } else {
    const matched = matchTargetSession(p, snapshot, tr) ?? buildPreviewMatchedSession(p, tr);
    if (matched) {
      const previewSpec =
        p.previewSession && typeof p.previewSession === "object" ? p.previewSession : null;
      const hasPreviewMachine = Boolean(
        previewSpec && Object.prototype.hasOwnProperty.call(previewSpec, "machine"),
      );
      target = {
        ...matched,
        kind: "session",
        status: recognizeStatus(previewSpec?.status) || matched.status,
        machine: hasPreviewMachine
          ? normalizeRemoteMachine(previewSpec.machine)
          : normalizeRemoteMachine(matched.machine),
      };
    } else {
      target = { kind: "alert", machine: null };
    }
  }

  const kind = synthetic ?? target.kind;
  const worthKey = target.kind === "session" ? target.status : level;
  const worthy = synthetic ? systemWorthy(synthetic, null) : systemWorthy(target.kind, worthKey);
  return {
    ...target,
    kind,
    eventKind: target.kind,
    level,
    worthiness: { inApp: true, system: worthy && snapshot?.windowActive === false },
  };
}

export function resolveToastViewModel(toastProps = {}, snapshot = {}, locale = undefined) {
  const p = toastProps ?? {};
  const tr = createTranslator(locale ?? snapshot?.locale);
  const dismissTooltip = tr("toast.action.dismiss");
  const overlay = p.overlay ?? null;
  const queueId = typeof p.queueId === "string" && p.queueId ? p.queueId : null;
  const fitHeight = Boolean(p.fitHeight);
  const rawBody = typeof p.body === "string" ? p.body : "";
  const target = resolveNotificationTarget(p, snapshot, tr.locale);
  const worthiness = target.worthiness;
  const notificationKind = target.kind;

  if (target.eventKind === "login") {
    const machine = target.machine;
    return {
      kind: "login",
      locale: tr.locale,
      worthiness,
      notificationKind,
      machine,
      title: tr("toast.login.title", { machine }),
      command: `hc machine login ${machine}`,
      copyLabel: tr("toast.action.copy"),
      copiedLabel: tr("toast.action.copied"),
      dismissTooltip,
      fitHeight,
      overlay,
      queueId,
      dismissAction: { type: "dismiss", overlay, queueId },
      cardAction: { type: "run-and-dismiss", action: p.action ?? null, overlay, queueId },
    };
  }

  if (target.eventKind === "session") {
    const matched = target;
    const previewSpec = p.previewSession && typeof p.previewSession === "object" ? p.previewSession : null;
    const effectiveStatus = target.status;
    const canPeek = Boolean(matched.terminal);
    const previewOscKind = previewSpec?.oscKind ?? previewSpec?.oscKindLabel ?? null;
    const osc = previewOscKind || previewSpec?.oscMsg
      ? {
          rawKind: typeof previewOscKind === "string" && previewOscKind.trim() ? previewOscKind.trim() : null,
          enKindLabel: formatBlockedKind(previewOscKind, "en"),
          kindLabel: formatBlockedKind(previewOscKind, tr.locale),
          msg: typeof previewSpec.oscMsg === "string" && previewSpec.oscMsg.trim() ? previewSpec.oscMsg.trim() : null,
        }
      : extractOscInfo(matched.directTerminal, tr.locale);
    const cleanedBody = cleanNotificationBody(rawBody, {
      workspaceName: matched.workspaceName,
      spaceName: matched.spaceName,
      sessionTitle: matched.sessionTitle,
      programName: matched.program?.name ?? "",
      programKey: matched.program?.key ?? "",
      kindLabel: osc.enKindLabel || osc.kindLabel,
    });

    let chipLabel = tr("toast.status.completed");
    let detailText = tr("toast.detail.readyForReview");
    let elapsedLabel = null;
    let tailKey = null;
    let needsTailRead = false;

    if (effectiveStatus === "blocked") {
      chipLabel = osc.kindLabel || tr("toast.status.needsYou");
      tailKey = computeTailTransitionKey(matched.directTerminal, matched.terminal);
      const tailMap = snapshot.tailTextByKey instanceof Map ? snapshot.tailTextByKey : null;
      const hasTailEntry = Boolean(tailKey && tailMap?.has(tailKey));
      let cachedTail = hasTailEntry
        ? stripLeadingKindPrefix(tailMap.get(tailKey) ?? "", osc.enKindLabel || osc.kindLabel)
        : null;
      if (cachedTail && osc.kindLabel && osc.kindLabel !== osc.enKindLabel) {
        cachedTail = stripLeadingKindPrefix(cachedTail, osc.kindLabel);
      }

      if (osc.msg) {
        detailText = osc.msg;
      } else if (cleanedBody) {
        detailText = cleanedBody;
      } else if (cachedTail) {
        detailText = cachedTail;
      } else {
        detailText = tr("toast.detail.waitingForResponse");
        needsTailRead = Boolean(
          (!previewSpec || previewSpec.allowTailRead) &&
            matched.terminal &&
            tailKey &&
            !hasTailEntry,
        );
      }
    } else if (effectiveStatus === "working") {
      chipLabel = tr("toast.status.working");
      detailText = osc.msg || cleanedBody || tr("toast.detail.runningInBackground");
    } else if (effectiveStatus === "idle") {
      chipLabel = tr("toast.status.idle");
      detailText = osc.msg || cleanedBody || tr("toast.detail.liveTerminal");
    } else if (effectiveStatus === "ended") {
      chipLabel = tr("toast.status.ended");
      detailText = cleanedBody || tr("toast.detail.sessionExited");
    } else {
      const now = Number.isFinite(snapshot.now) ? snapshot.now : Date.now();
      elapsedLabel = Number.isFinite(previewSpec?.durationMs)
        ? formatElapsedDuration(previewSpec.durationMs)
        : resolveDoneElapsedLabel(matched, now);
      if (osc.msg) {
        detailText = osc.msg;
      } else if (cleanedBody) {
        detailText = cleanedBody;
      } else if (elapsedLabel) {
        const turns = matched.directTerminal?.turn;
        detailText =
          Number.isFinite(turns) && turns > 0
            ? tr.count("toast.detail.finishedInWithTurns", turns, { elapsed: elapsedLabel })
            : tr("toast.detail.finishedIn", { elapsed: elapsedLabel });
      }
    }

    const qExtra = queueId ? { queueId } : {};
    const primaryAction = {
      type: "run-and-dismiss",
      action: matched.focusAction,
      overlay,
      ...qExtra,
    };

    return {
      kind: "session",
      locale: tr.locale,
      worthiness,
      notificationKind,
      status: effectiveStatus,
      statusToken: statusToken(effectiveStatus),
      fitHeight,
      workspaceKey: matched.workspaceKey,
      workspaceName: matched.workspaceName,
      accentKey: matched.accentKey,
      branch: matched.branch || previewSpec?.branch || null,
      machine: target.machine,
      sessionTitle:
        previewSpec?.sessionTitle && (!matched.program || matched.genericTitle)
          ? previewSpec.sessionTitle
          : matched.sessionTitle,
      program: matched.program || previewSpec?.program || null,
      spaceId: matched.spaceId ?? null,
      tabId: matched.tabId ?? null,
      terminal: matched.terminal,
      paneId: matched.paneId,
      canPeek,
      peekLabel: tr("toast.action.peek"),
      peekTooltip: tr("toast.action.peekTooltip"),
      dismissTooltip,
      chipLabel,
      detailText,
      elapsedLabel,
      tailKey,
      needsTailRead,
      oscPrompt: osc.kindLabel || osc.msg ? osc : null,
      overlay,
      queueId,
      dismissAction: { type: "dismiss", overlay, ...qExtra },
      peekAction: canPeek
        ? {
            type: "open-peek-window",
            terminal: matched.terminal,
            overlay,
            ...qExtra,
          }
        : null,
      primaryAction,
      cardAction: primaryAction,
    };
  }

  const qExtra = queueId ? { queueId } : {};
  const title = typeof p.title === "string" ? p.title : "";
  return {
    kind: "generic",
    locale: tr.locale,
    worthiness,
    notificationKind,
    title,
    body: rawBody,
    singleLineTitle: firstLine(title),
    singleLineBody: firstLine(rawBody),
    icon: typeof p.icon === "string" && p.icon ? p.icon : null,
    dotToken: GENERIC_LEVEL_TOKENS[p.level] ?? "accent",
    dismissTooltip,
    fitHeight,
    overlay,
    queueId,
    dismissAction: { type: "dismiss", overlay, ...qExtra },
    cardAction: { type: "run-and-dismiss", action: p.action ?? null, overlay, ...qExtra },
  };
}
