// Pure GPUI-free OS window title and macOS Dock badge formatter + VM-singleton deduplicator (Spec §4.4).
// Mirrored identically in arbor-sidebar/core/system-chrome.js and arbor-status/core/system-chrome.js.

import { normalizeCanopySettings } from "./canopy-schema.js";
import { unreadBlockedAgents } from "./session-read.js";

export const SYSTEM_CHROME_SYMBOL = Symbol.for("herdr-works.arbor.systemChrome");

export function formatDockBadge(blockedCount, enabled = true) {
  if (!enabled) return "";
  const count = Number.isFinite(blockedCount) ? Math.max(0, Math.floor(blockedCount)) : 0;
  return count > 0 ? String(count) : "";
}

export function formatWindowTitle({
  workspaceName = "",
  branch = null,
  blockedCount = 0,
  enabled = true,
} = {}) {
  if (!enabled) return null;
  const count = Number.isFinite(blockedCount) ? Math.max(0, Math.floor(blockedCount)) : 0;
  const prefix = count > 0 ? `[!${count}] ` : "";
  const cleanName = typeof workspaceName === "string" ? workspaceName.trim() : "";
  const cleanBranch = typeof branch === "string" ? branch.trim() : "";
  if (!cleanName) {
    return `${prefix}Arbor`;
  }
  const branchSuffix = cleanBranch ? ` (${cleanBranch})` : "";
  return `${prefix}${cleanName}${branchSuffix} — Arbor`;
}

/** `acknowledged` is the Inbox mark-as-read map (`registry.dismissedDone`: session key -> stamp). */
export function resolveSystemChromeInput({
  spaces = [],
  panes = [],
  agents = [],
  focused = null,
  canopy = null,
  acknowledged = null,
} = {}) {
  const spaceList = Array.isArray(spaces) ? spaces : [];
  const paneList = Array.isArray(panes) ? panes : [];
  const agentList = Array.isArray(agents) ? agents : [];
  const cfg = normalizeCanopySettings(canopy);
  const activeSpace = spaceList.find((s) => s?.active) ?? spaceList[0] ?? null;
  const focusedPane =
    (focused?.pane ? paneList.find((p) => p?.pane === focused.pane) : null) ??
    paneList.find((p) => p?.focused) ??
    null;
  const blockedCount = unreadBlockedAgents({ agents: agentList, spaces: spaceList, readStamps: acknowledged }).length;

  return {
    workspaceName: activeSpace?.name ?? "",
    branch: focusedPane?.branch || activeSpace?.branch || null,
    blockedCount,
    dockBadgeEnabled: cfg.system.dockBadge,
    windowTitleEnabled: cfg.system.windowTitle,
  };
}

function createSyncHandle(state, host = {}) {
  return {
    sync({
      workspaceName = "",
      branch = null,
      blockedCount = 0,
      dockBadgeEnabled = true,
      windowTitleEnabled = true,
    } = {}) {
      const nextBadge = formatDockBadge(blockedCount, dockBadgeEnabled);
      const nextTitle = formatWindowTitle({
        workspaceName,
        branch,
        blockedCount,
        enabled: windowTitleEnabled,
      });

      let changed = false;
      if (nextBadge !== state.lastBadge) {
        state.lastBadge = nextBadge;
        host.setBadge?.(nextBadge);
        changed = true;
      }
      if (nextTitle !== state.lastTitle) {
        state.lastTitle = nextTitle;
        host.setWindowTitle?.(nextTitle);
        changed = true;
      }
      return { badge: nextBadge, title: nextTitle, changed };
    },

    reset() {
      state.lastBadge = undefined;
      state.lastTitle = undefined;
    },
  };
}

export function createSystemChromeSync(host = {}) {
  return createSyncHandle({ lastBadge: undefined, lastTitle: undefined }, host);
}

export function acquireSystemChromeSync(host = {}, root = globalThis) {
  if (!root || typeof root !== "object") {
    return createSystemChromeSync(host);
  }
  if (!root[SYSTEM_CHROME_SYMBOL]) {
    root[SYSTEM_CHROME_SYMBOL] = { lastBadge: undefined, lastTitle: undefined };
  }
  return createSyncHandle(root[SYSTEM_CHROME_SYMBOL], host);
}
