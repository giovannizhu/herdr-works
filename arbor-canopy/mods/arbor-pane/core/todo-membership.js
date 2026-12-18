// Pure GPUI-free To-Do membership and Split Pane kind predicates.
// Mirrored byte-for-byte in arbor-sidebar, arbor-dock, and arbor-pane (mirrors.json), and
// re-exported by the To-Do owner (`core/session-todo.js`) and Session rename (`core/session-rename.js`).

/** True for expanded Split Pane child rows (both `"split-pane"` and legacy `"split-agent"`). */
export function isSplitPaneKind(kind) {
  return kind === "split-pane" || kind === "split-agent";
}

/**
 * Resolve the canonical enclosing Session tab id for any target (Session row, Split Pane row,
 * To-Do item, Inbox item, Focus Dock pill, or raw string id).
 */
export function resolveTodoSessionKey(target) {
  if (typeof target === "string") {
    const trimmed = target.trim();
    return trimmed || null;
  }
  if (!target || typeof target !== "object") return null;
  if (typeof target.tabId === "string" && target.tabId.trim()) {
    return target.tabId.trim();
  }
  if (typeof target.sessionKey === "string" && target.sessionKey.trim()) {
    return target.sessionKey.trim();
  }
  if (!isSplitPaneKind(target.kind) && typeof target.key === "string" && target.key.trim()) {
    return target.key.trim();
  }
  return null;
}

/** True when the target's enclosing Session is currently queued in `todoMap`. */
export function hasTodoEntry(todoMap, target) {
  const key = resolveTodoSessionKey(target);
  return Boolean(key && todoMap && typeof todoMap === "object" && Object.prototype.hasOwnProperty.call(todoMap, key));
}
