// GPUI-free model of the Focus Dock's Session pill right-click menu, shared by arbor-dock
// (which opens the popup and owns Dock Tabs / Recent state) and arbor-sidebar (which hosts
// and renders the popup). Kept byte-for-byte identical in both mods.
//
//   Pin / Unpin | Close tab · Close other tabs · Close tabs to the right · Close all tabs |
//   Peek · Copy ▸ · Add/Remove To-Do · Restart agent · [Restart with account ▸] | End session
//
// In Recent mode the close rows read Dismiss…; a Pinned pill shows only Close all tabs.
// Closing a Dock Tab or dismissing a Recent pill never ends a Session; End session does.
// Restart with account is offered on a pill whose agent an account manager can launch
// (ACCOUNT_RESTART_PROGRAMS): the dock opens the popup tall enough for it, and the sidebar
// drops the row (and shrinks the popup) when the Session's machine has no Accounts.
// Rows that change dock state travel back to the dock as one command in shared
// `herdr-works.arbor.dockCommand`, which the dock consumes on its next render.

export const DOCK_COMMAND_KEY = "herdr-works.arbor.dockCommand";
// A command older than this is stale (e.g. left over from a previous run) and is ignored.
export const DOCK_COMMAND_TTL_MS = 5000;

// Same metrics as the sidebar's Session menu (SESSION_MENU_LAYOUT).
export const DOCK_MENU_LAYOUT = Object.freeze({
  WIDTH: 224,
  PADDING: 6,
  ROW_HEIGHT: 30,
  ROW_GAP: 2,
  SEPARATOR_HEIGHT: 9,
});

// Agents an account manager can relaunch under a chosen Account (core/account-restart.js).
export const ACCOUNT_RESTART_PROGRAMS = Object.freeze(["claude"]);

const SEP = "separator";
const CLOSE_ROWS = ["dock-close", "dock-close-others", "dock-close-right", "dock-close-all"];

/**
 * Ordered row ids of the dock Session menu (`"separator"` marks a divider). `accounts`: show
 * Restart with account after Restart agent.
 */
export function dockSessionMenuRows(dock = {}, { accounts = false } = {}) {
  const rows = ["dock-pin", SEP];
  if (dock?.zone === "pinned") rows.push("dock-close-all");
  else rows.push(...CLOSE_ROWS);
  rows.push(SEP, "peek", "copy", "todo", "restart");
  if (accounts) rows.push("restart-account");
  rows.push(SEP, "end-session");
  return rows;
}

/** Explicit popup height for the dock Session menu. */
export function dockSessionMenuHeight(dock = {}, { accounts = false } = {}) {
  const L = DOCK_MENU_LAYOUT;
  const rows = dockSessionMenuRows(dock, { accounts });
  const body = rows.reduce((sum, id) => sum + (id === SEP ? L.SEPARATOR_HEIGHT : L.ROW_HEIGHT), 0);
  return 2 * L.PADDING + body + (rows.length - 1) * L.ROW_GAP;
}

/**
 * Tab ids a close row acts on. `dock.tabIds` lists the right zone's Sessions in order;
 * `tabId` is the right-clicked pill.
 */
export function dockCloseTabIds(row, tabId, dock = {}) {
  const ids = Array.isArray(dock?.tabIds) ? dock.tabIds.filter((id) => typeof id === "string" && id) : [];
  const at = ids.indexOf(tabId);
  if (row === "dock-close") return tabId && at >= 0 ? [tabId] : [];
  if (row === "dock-close-others") return at >= 0 ? ids.filter((id) => id !== tabId) : [];
  if (row === "dock-close-right") return at >= 0 ? ids.slice(at + 1) : [];
  if (row === "dock-close-all") return ids;
  return [];
}

/** i18n key of a close row's label: "Close …" in Dock Tabs mode, "Dismiss …" in Recent mode. */
export function dockCloseLabelKey(row, mode = "tabs") {
  const recent = mode === "recent";
  if (row === "dock-close") return recent ? "menu.dock.dismiss" : "menu.dock.closeTab";
  if (row === "dock-close-others") return recent ? "menu.dock.dismissOthers" : "menu.dock.closeOthers";
  if (row === "dock-close-right") return recent ? "menu.dock.dismissRight" : "menu.dock.closeRight";
  if (row === "dock-close-all") return recent ? "menu.dock.dismissAll" : "menu.dock.closeAll";
  return null;
}

/** Build a dock command (`action`: "toggle-pin" | "close" | "end-session"). */
export function makeDockCommand(action, { tabId = null, tabIds = [], pin = null } = {}, now = Date.now()) {
  return {
    id: `${now.toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    at: now,
    action,
    tabId,
    tabIds: Array.isArray(tabIds) ? [...tabIds] : [],
    pin,
  };
}

/** True when a shared value is a fresh, well-formed dock command not yet handled. */
export function isFreshDockCommand(cmd, lastId = null, now = Date.now()) {
  if (!cmd || typeof cmd !== "object" || typeof cmd.id !== "string" || cmd.id === lastId) return false;
  if (!["toggle-pin", "close", "end-session"].includes(cmd.action)) return false;
  return Number.isFinite(cmd.at) && now - cmd.at >= 0 && now - cmd.at <= DOCK_COMMAND_TTL_MS;
}
