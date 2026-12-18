// Pure GPUI-free owner of "Mark as read" (GLOSSARY: Mark as read). Every surface that counts or lists
// Sessions needing attention (Inbox, Session menu, Narrow Rail, Dock badge, window title, the
// `global.agents` detector) decides read / unread here, so marking a Session as read reaches all of
// them at once. Mirrored identically in arbor-sidebar, arbor-pane, and arbor-status (mirrors.json).

import { normalizeStatus } from "./agent-status.js";

/**
 * A Session's state stamp: Herdr's tab `changed_at`, else its lead agent's `seq`, else 1. A read mark
 * holds while the stamp it recorded is still current; any later state change makes it unread again.
 */
export function sessionStateStamp({ changedAt = null, seq = null } = {}) {
  if (Number.isFinite(changedAt)) return changedAt;
  if (Number.isFinite(seq) && seq > 0) return seq;
  return 1;
}

/** `readStamps` is the registry's `dismissedDone` map: Session key (tab id) -> stamp when marked read. */
export function isMarkedRead(readStamps, sessionKey, stamp) {
  const seen = sessionKey ? readStamps?.[sessionKey] : undefined;
  return Number.isFinite(seen) && seen >= stamp;
}

/** Raw Herdr agents that are Needs you (Agent Status) and whose Session is not marked as read. */
export function unreadBlockedAgents({ agents = [], spaces = [], readStamps = null } = {}) {
  const tabsById = new Map();
  for (const space of Array.isArray(spaces) ? spaces : []) {
    for (const tab of space?.tabs ?? []) {
      if (tab?.id) tabsById.set(tab.id, tab);
    }
  }
  return (Array.isArray(agents) ? agents : []).filter((agent) => {
    if (normalizeStatus(agent?.status) !== "blocked") return false;
    const stamp = sessionStateStamp({ changedAt: tabsById.get(agent.tab)?.changed_at, seq: agent.seq });
    return !isMarkedRead(readStamps, agent.tab, stamp);
  });
}
