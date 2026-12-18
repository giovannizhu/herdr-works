// Pure GPUI-free owner of the Arbor To-Do follow-up queue (GLOSSARY: To-Do, ADR 0016).
// Owns record normalization, Split Pane target normalization, add/remove/toggle, newest-first
// ordering, status-progression auto-clear, remote-machine-safe pruning, trailing-slot projection,
// and localized tooltips. Zero GPUI / Herdr runtime imports.

import { normalizeStatus } from "./agent-status.js";
import { DEFAULT_LOCALE, formatCount, t } from "./i18n.js";
import { TRAILING_SLOT_PX } from "./row-geometry.js";
import { sessionStateStamp } from "./session-read.js";
import { compareLastStateChangeAt } from "./last-state-change.js";
import { hasTodoEntry, resolveTodoSessionKey } from "./todo-membership.js";

export { hasTodoEntry, resolveTodoSessionKey };

/** Compact single-line triage row height (matches Inbox Done rows). */
export const TODO_ROW_HEIGHT_PX = 26;
/** Leading Workspace Accent square size on To-Do rows. */
export const TODO_SWATCH_PX = 6;
/** Program icon size on To-Do rows. */
export const TODO_ICON_PX = 14;
/** Fixed trailing slot size (reuses Trailing Column owner). */
export const TODO_TRAILING_SLOT_PX = TRAILING_SLOT_PX;

const VALID_ADD_STATUSES = new Set(["idle", "done", "blocked", "working"]);

const TODO_TOOLTIP_STATUS_KEYS = Object.freeze({
  blocked: "common.status.blocked",
  working: "common.status.working",
  done: "common.status.done",
  idle: "common.status.idle",
});

function positiveNumber(val) {
  return typeof val === "number" && Number.isFinite(val) && val > 0 ? val : null;
}

function normalizeAddStatus(raw) {
  const normalized = normalizeStatus(raw);
  return VALID_ADD_STATUSES.has(normalized) ? normalized : "idle";
}

/** Extract the Session's state stamp (`changed_at` or lead agent `seq`), matching `session-read.js`. */
export function resolveTodoStateStamp(session) {
  if (Number.isFinite(session?.doneStamp) && session.doneStamp >= 0) return session.doneStamp;
  if (Number.isFinite(session?.stateStamp) && session.stateStamp >= 0) return session.stateStamp;
  return sessionStateStamp({
    changedAt: session?.changed_at ?? session?.changedAt ?? null,
    seq: session?.leadSeq ?? session?.seq ?? null,
  });
}

/** Extract the Session's turn `working_since` timestamp when present. */
export function resolveSessionWorkingSince(session) {
  return (
    positiveNumber(session?.tabWorkingSince) ??
    positiveNumber(session?.workingSince) ??
    positiveNumber(session?.working_since)
  );
}

/** Validate and normalize one persisted To-Do record, or return null if malformed. */
export function normalizeTodoRecord(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const addedAt =
    typeof raw.addedAt === "number" && Number.isFinite(raw.addedAt) && raw.addedAt >= 0
      ? raw.addedAt
      : null;
  if (addedAt === null) return null;
  const statusAtAdd = normalizeAddStatus(raw.statusAtAdd);
  const stateStamp =
    typeof raw.stateStamp === "number" && Number.isFinite(raw.stateStamp) && raw.stateStamp >= 0
      ? raw.stateStamp
      : 1;
  const workingSince = positiveNumber(raw.workingSince);
  const isAgent = Boolean(raw.isAgent);
  return {
    addedAt,
    statusAtAdd,
    stateStamp,
    workingSince,
    isAgent,
  };
}

/** Normalize a `{ [sessionKey]: record }` To-Do map for persistence and shared sync. */
export function normalizeTodoMap(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out = {};
  for (const [key, val] of Object.entries(raw)) {
    const cleanKey = typeof key === "string" ? key.trim() : "";
    if (!cleanKey) continue;
    const record = normalizeTodoRecord(val);
    if (record) out[cleanKey] = record;
  }
  return out;
}

/** Merge two normalized To-Do maps (for disk hydration), keeping the newer `addedAt` on conflict. */
export function mergeTodoMaps(baseRaw, overlayRaw) {
  const base = normalizeTodoMap(baseRaw);
  const overlay = normalizeTodoMap(overlayRaw);
  const merged = { ...base };
  for (const [key, rec] of Object.entries(overlay)) {
    const prev = merged[key];
    if (!prev || rec.addedAt >= prev.addedAt) {
      merged[key] = rec;
    }
  }
  return merged;
}

/** Build a new persisted To-Do record from a live Session snapshot. */
export function createTodoRecord(session, { now = Date.now() } = {}) {
  const addedAt = Number.isFinite(now) && now >= 0 ? now : Date.now();
  return {
    addedAt,
    statusAtAdd: normalizeAddStatus(session?.status),
    stateStamp: resolveTodoStateStamp(session),
    workingSince: resolveSessionWorkingSince(session),
    isAgent: Boolean(session?.isAgent),
  };
}

/** Add a Session to `todoMap` (deduplicating; returns `changed: false` if already queued). */
export function addTodoEntry(todoMap, target, { now = Date.now(), session = null } = {}) {
  const prev = normalizeTodoMap(todoMap);
  const key = resolveTodoSessionKey(target);
  if (!key) return { map: prev, changed: false, key: null };
  if (Object.prototype.hasOwnProperty.call(prev, key)) {
    return { map: prev, changed: false, key };
  }
  const source = session ?? (typeof target === "object" && target !== null ? target : {});
  const next = { ...prev, [key]: createTodoRecord(source, { now }) };
  return { map: next, changed: true, key };
}

/** Remove a Session from `todoMap`. */
export function removeTodoEntry(todoMap, target) {
  const prev = normalizeTodoMap(todoMap);
  const key = resolveTodoSessionKey(target);
  if (!key || !Object.prototype.hasOwnProperty.call(prev, key)) {
    return { map: prev, changed: false, key };
  }
  const next = { ...prev };
  delete next[key];
  return { map: next, changed: true, key };
}

/** Toggle a Session in `todoMap`, returning `{ map, changed, inTodo, key }`. */
export function toggleTodoEntry(todoMap, target, opts = {}) {
  if (hasTodoEntry(todoMap, target)) {
    const res = removeTodoEntry(todoMap, target);
    return { ...res, inTodo: false };
  }
  const res = addTodoEntry(todoMap, target, opts);
  return { ...res, inTodo: Boolean(res.key && Object.prototype.hasOwnProperty.call(res.map, res.key)) };
}

function hasNewerAgentTurn(entry, liveSession) {
  const liveWorkingSince = resolveSessionWorkingSince(liveSession);
  if (
    liveWorkingSince !== null &&
    (entry.workingSince === null || liveWorkingSince > entry.workingSince)
  ) {
    return true;
  }
  const liveStamp = resolveTodoStateStamp(liveSession);
  if (Number.isFinite(liveStamp) && liveStamp > entry.stateStamp) {
    return true;
  }
  return false;
}

/**
 * Decide whether a queued To-Do entry should auto-clear given its live Session state (ADR 0016):
 * - Plain terminal (no agent at add time): never auto-clears from status transitions.
 * - Added while `blocked`: clears once no longer `blocked`.
 * - Added while `working`: clears once no longer `working`, or when a newer `working_since` starts.
 * - Added while `idle` or `done`: survives `done -> idle` view settlement; clears on `working`
 *   or when advancing to a newer `blocked`/`done` agent turn.
 */
export function shouldAutoClearTodoEntry(rawEntry, liveSession) {
  const entry = normalizeTodoRecord(rawEntry);
  if (!entry || !liveSession) return false;
  if (!entry.isAgent) return false;

  const liveStatus = normalizeStatus(liveSession.status);

  if (entry.statusAtAdd === "blocked") {
    return liveStatus !== "blocked";
  }

  if (entry.statusAtAdd === "working") {
    if (liveStatus !== "working") return true;
    const liveWorkingSince = resolveSessionWorkingSince(liveSession);
    if (
      liveWorkingSince !== null &&
      entry.workingSince !== null &&
      liveWorkingSince > entry.workingSince
    ) {
      return true;
    }
    return false;
  }

  // Added while `idle` or `done`
  if (liveStatus === "working") return true;
  if (liveStatus === "idle") return false;
  if (liveStatus === "blocked" || liveStatus === "done") {
    return hasNewerAgentTurn(entry, liveSession);
  }
  return false;
}

/**
 * Reconcile persisted To-Do entries against live Sessions:
 * - Auto-clears entries whose agent status progressed per ADR 0016.
 * - Prunes entries whose Session closed, preserving entries whose remote machine is still loading
 *   or unready (`shouldPreserve(sessionKey) === true`).
 */
export function reconcileTodoEntries(todoMap, liveSessionsByKey, { shouldPreserve = null } = {}) {
  const prev = normalizeTodoMap(todoMap);
  const entries = Object.entries(prev);
  if (entries.length === 0) {
    return { map: {}, changed: false, cleared: [], pruned: [] };
  }

  const next = {};
  const cleared = [];
  const pruned = [];
  let changed = false;

  const hasLive = (key) =>
    liveSessionsByKey instanceof Map
      ? liveSessionsByKey.has(key)
      : Boolean(liveSessionsByKey && Object.prototype.hasOwnProperty.call(liveSessionsByKey, key));
  const getLive = (key) =>
    liveSessionsByKey instanceof Map ? liveSessionsByKey.get(key) : liveSessionsByKey?.[key];

  for (const [key, entry] of entries) {
    if (hasLive(key)) {
      const liveSession = getLive(key);
      if (shouldAutoClearTodoEntry(entry, liveSession)) {
        cleared.push(key);
        changed = true;
      } else {
        next[key] = entry;
      }
    } else if (typeof shouldPreserve === "function" && shouldPreserve(key)) {
      next[key] = entry;
    } else {
      pruned.push(key);
      changed = true;
    }
  }

  return { map: next, changed, cleared, pruned };
}

/**
 * Fixed 20px trailing slot of a To-Do row: live Agent Status pill at rest, `✓` complete/remove
 * button on hover (same fixed width so zero layout jitter).
 */
export function todoTrailingSlot(item, { hovered = false } = {}) {
  if (hovered) return { kind: "complete" };
  return { kind: "status", status: item?.status ?? null };
}

/** Localized one-line tooltip for a To-Do row. */
export function formatTodoTooltip(item, locale = DEFAULT_LOCALE) {
  if (!item) return "";
  const statusKey = TODO_TOOLTIP_STATUS_KEYS[normalizeStatus(item.status)] ?? "common.status.idle";
  const parts = [
    item.title || t(locale, "sidebar.session.defaultTitle"),
    t(locale, statusKey),
  ];
  if (item.workspaceName) parts.push(item.workspaceName);
  if (item.branch) parts.push(`⎇ ${item.branch}`);
  parts.push(item.machine || t(locale, "common.host.local"));
  return parts.join(" · ");
}

/** Localized count tooltip for the To-Do header badge. */
export function formatTodoCountTooltip(count, locale = DEFAULT_LOCALE) {
  return formatCount(locale, "todo.countTooltip", count);
}

/**
 * Project the Sidebar To-Do section view model from live active Workspaces and stored `todoMap`.
 * Self-hiding (`visible: items.length > 0`), ordered newest-added first, completely independent
 * of Inbox visibility or read stamps.
 */
export function buildTodo(activeWorkspaces = [], { todoMap = {}, locale = DEFAULT_LOCALE } = {}) {
  const normalizedMap = normalizeTodoMap(todoMap);
  const items = [];
  const seen = new Set();

  for (const ws of activeWorkspaces) {
    const groups =
      ws.branchGroups?.length > 0
        ? ws.branchGroups.map((bg) => ({ branch: bg.branch, sessions: bg.sessions ?? [] }))
        : [{ branch: ws.inlineBranch ?? null, sessions: ws.sessions ?? [] }];

    for (const group of groups) {
      for (const session of group.sessions) {
        const sessionKey = resolveTodoSessionKey(session);
        if (!sessionKey || seen.has(sessionKey)) continue;
        const entry = normalizedMap[sessionKey];
        if (!entry) continue;
        seen.add(sessionKey);
        items.push({
          kind: "todo-item",
          key: `todo:${sessionKey}`,
          sessionKey,
          workspaceKey: ws.key,
          workspaceName: ws.name,
          accentKey: ws.accentKey ?? null,
          accentCustom: Boolean(ws.accentCustom),
          machine: ws.machine ?? null,
          branch: session.branch ?? group.branch ?? null,
          folder: session.folder ?? ws.folder ?? null,
          displayPath: session.displayPath ?? ws.displayPath ?? null,
          cwd: session.cwd ?? ws.folder ?? null,
          spaceId: session.spaceId,
          tabId: session.tabId ?? sessionKey,
          paneId: session.paneId ?? null,
          terminal: session.terminal ?? null,
          address: session.agentAddress ?? session.terminal ?? null,
          agentAddress: session.agentAddress ?? null,
          paneCount: session.paneCount ?? 1,
          title: session.title,
          program: session.program,
          status: session.status,
          blockedSnippet: session.blockedSnippet ?? null,
          isAgent: Boolean(session.isAgent),
          focused: Boolean(session.focused),
          doneStamp: resolveTodoStateStamp(session),
          leadSeq: session.leadSeq ?? 0,
          workingSince: resolveSessionWorkingSince(session),
          addedAt: entry.addedAt,
          lastStateChangeAt: session.lastStateChangeAt ?? null,
          elapsedMs: Number.isFinite(session.elapsedMs) ? session.elapsedMs : null,
          relativeAge: session.relativeAge ?? "",
          elapsedLabel: session.elapsedLabel ?? "",
          tooltip: formatTodoTooltip(
            {
              title: session.title,
              status: session.status,
              workspaceName: ws.name,
              branch: session.branch ?? group.branch ?? null,
              machine: ws.machine ?? null,
            },
            locale,
          ),
        });
      }
    }
  }

  items.sort(
    (a, b) =>
      b.addedAt - a.addedAt ||
      compareLastStateChangeAt(a, b) ||
      a.workspaceName.localeCompare(b.workspaceName, undefined, { sensitivity: "base" }) ||
      a.title.localeCompare(b.title, undefined, { sensitivity: "base" }) ||
      a.sessionKey.localeCompare(b.sessionKey),
  );

  return {
    visible: items.length > 0,
    count: items.length,
    items,
  };
}
