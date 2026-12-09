// Pure GPUI-free Narrow Rail (Session Radar) projection: width modes, Inbox and To-Do pucks,
// machine-grouped Active + Pinned Workspace brackets, and the Dormant footer count.
// Zero GPUI / Herdr runtime imports.

import { DEFAULT_LOCALE, t } from "./i18n.js";
import { NARROW_RAIL_COMPACT_PX, NARROW_RAIL_MAC_PX, resolveRailWidth } from "./sidebar-chrome.js";

// The 60px footer button fits "N dormant ›" only for one digit; from 10 up the chevron goes.
export function railDormantButton(count, compact, locale = DEFAULT_LOCALE) {
  if (!(count > 0)) return null;
  if (compact) return { text: String(count), chevron: false };
  return { text: t(locale, "rail.dormantButton.label", { count }), chevron: count < 10 };
}

const DEGRADED_MACHINE_STATES = new Set(["needs_login", "unreachable", "offline", "disconnected"]);

function workspaceSessions(ws) {
  return ws.branchGroups?.length > 0 ? ws.branchGroups.flatMap((bg) => bg.sessions ?? []) : (ws.sessions ?? []);
}

// Tab order, not activity order: pucks must not jump under the pointer when a Session gets busy.
function byTabOrder(a, b) {
  return (
    String(a.spaceId ?? "").localeCompare(String(b.spaceId ?? "")) ||
    (a.tabIndex ?? 0) - (b.tabIndex ?? 0) ||
    String(a.tabId ?? "").localeCompare(String(b.tabId ?? ""))
  );
}

function sessionPuck(ws, session) {
  return {
    id: `session:${session.key}`,
    kind: "session",
    sessionKey: session.key,
    workspaceKey: ws.key,
    title: session.title,
    status: session.status ?? "idle",
    program: session.program ?? null,
    focused: Boolean(session.focused),
    pinned: Boolean(session.pinned),
    splitCount: Math.max(1, session.paneCount ?? 1),
    session,
  };
}

function plusTarget(ws) {
  return {
    kind: "workspace",
    key: ws.key,
    workspaceKey: ws.key,
    folder: ws.folder,
    machine: ws.machine ?? null,
    name: ws.name,
    branch: null,
    spaceId: ws.primarySpaceId ?? null,
  };
}

function workspaceBracket(ws) {
  const sessions = ws.dormant ? [] : [...workspaceSessions(ws)].sort(byTabOrder);
  return {
    key: ws.key,
    name: ws.name,
    machine: ws.machine ?? null,
    accentKey: ws.accentKey,
    accentCustom: Boolean(ws.accentCustom),
    dormant: Boolean(ws.dormant),
    pinned: Boolean(ws.pinned),
    tooltip: ws.machine ? `${ws.name} (${ws.machine})` : ws.name,
    sessions: sessions.map((s) => sessionPuck(ws, s)),
    plusTarget: plusTarget(ws),
    workspace: ws,
  };
}

function inboxPuck(item) {
  return {
    id: `inbox:${item.sessionKey}`,
    kind: "inbox",
    sessionKey: item.sessionKey,
    workspaceKey: item.workspaceKey,
    workspaceName: item.workspaceName,
    accentKey: item.accentKey,
    title: item.title,
    status: item.status,
    program: item.program ?? null,
    focused: Boolean(item.focused),
    item,
  };
}

function todoPuck(item) {
  return {
    id: `todo:${item.sessionKey}`,
    kind: "todo",
    sessionKey: item.sessionKey,
    workspaceKey: item.workspaceKey,
    workspaceName: item.workspaceName,
    accentKey: item.accentKey,
    title: item.title,
    status: item.status ?? "idle",
    program: item.program ?? null,
    focused: Boolean(item.focused),
    item,
  };
}

/**
 * Narrow Rail view-model. `machines` = `[{ id, state, activeWorkspaces, dormantWorkspaces }]`
 * where dormantWorkspaces carry `pinned`; `inbox` is buildInbox() and `todo` is buildTodo().
 */
export function buildRailProjection({
  window: win = null,
  inbox = null,
  todo = null,
  machines = [],
  showMachineHeaders = false,
  locale = DEFAULT_LOCALE,
} = {}) {
  const width = resolveRailWidth(win);
  const inboxCount = (inbox?.blockedCount ?? 0) + (inbox?.doneCount ?? 0);
  let dormantCount = 0;
  const railMachines = machines.map((m) => {
    const pinnedDormant = (m.dormantWorkspaces ?? []).filter((ws) => ws.pinned);
    dormantCount += (m.dormantWorkspaces?.length ?? 0) - pinnedDormant.length;
    const isLocal = m.id === null;
    const degraded = !isLocal && DEGRADED_MACHINE_STATES.has(m.state);
    return {
      id: m.id,
      label: isLocal ? t(locale, "rail.machine.localShort") : m.id,
      isLocal,
      state: m.state,
      degraded,
      canAdd: m.state === "connected",
      workspaces: [...(m.activeWorkspaces ?? []), ...pinnedDormant].map(workspaceBracket),
    };
  });
  return {
    width,
    compact: width === NARROW_RAIL_COMPACT_PX,
    macLights: width === NARROW_RAIL_MAC_PX,
    inbox:
      inbox?.visible && inboxCount > 0
        ? {
            blockedCount: inbox.blockedCount,
            doneCount: inbox.doneCount,
            canClearDone: inbox.doneCount > 0,
            pucks: [...inbox.blockedItems, ...inbox.doneItems].map(inboxPuck),
          }
        : null,
    todo:
      todo?.items?.length > 0
        ? {
            count: todo.items.length,
            pucks: todo.items.map(todoPuck),
          }
        : null,
    showMachineHeaders: Boolean(showMachineHeaders),
    machines: railMachines,
    dormantCount,
  };
}

/** Find a rendered puck (Inbox, To-Do, or Session) by its id in a rail projection. */
export function findRailPuck(rail, puckId) {
  if (!rail || !puckId) return null;
  for (const puck of rail.inbox?.pucks ?? []) if (puck.id === puckId) return { puck, workspace: null };
  for (const puck of rail.todo?.pucks ?? []) if (puck.id === puckId) return { puck, workspace: null };
  for (const m of rail.machines ?? []) {
    for (const ws of m.workspaces) {
      for (const puck of ws.sessions) if (puck.id === puckId) return { puck, workspace: ws };
    }
  }
  return null;
}
