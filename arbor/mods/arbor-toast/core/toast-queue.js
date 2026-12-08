// Pure GPUI-free Arbor Toast stack queue manager.
// Handles target deduplication, 4-card stack cap, newest-first ordering,
// hover-pause lifetime freezing, >=1500ms pointer-exit grace windows, and expiry pruning.

const LOGIN_BODY_RE = /^([a-z0-9][a-z0-9_.-]{0,31}) needs login; run hc machine login \1$/;
export const ALLOWED_SESSION_FOCUS_ACTIONS = Object.freeze(
  new Set(["pane.focus", "agent.focus", "tab.select", "space.select"]),
);

// Inbound notifications from Herdr may carry legacy `terminal.peek` actions;
// recognize them solely for session classification & deduplication, never invocation.
const LEGACY_INBOUND_PEEK_ACTION = "terminal.peek";

export function isSessionFocusAction(actionName, args = null) {
  if (typeof actionName !== "string" || !actionName) return false;
  if (ALLOWED_SESSION_FOCUS_ACTIONS.has(actionName)) return true;
  return (
    actionName === LEGACY_INBOUND_PEEK_ACTION &&
    typeof args?.terminal === "string" &&
    args.terminal.length > 0
  );
}

export const MAX_VISIBLE_TOASTS = 4;
export const DEFAULT_URGENT_TIMEOUT_MS = 8_000;
export const DEFAULT_STANDARD_TIMEOUT_MS = 5_000;
export const MIN_HOVER_RESUME_MS = 1_500;

// Vertical clearance lifting the bottom-right toast stack above the 28px Status Bar
// and Herdr's bottom-right update banner (12px floating edge inset + 48px stack offset = 60px).
export const TOAST_FLOATING_EDGE_INSET_PX = 12;
export const TOAST_STACK_BOTTOM_OFFSET_PX = 48;
export const TOAST_STACK_CLEARANCE_PX =
  TOAST_FLOATING_EDGE_INSET_PX + TOAST_STACK_BOTTOM_OFFSET_PX;

export function normalizeToastQueue(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const item of raw) {
    if (!item || typeof item !== "object" || typeof item.id !== "string" || !item.id) continue;
    if (!item.props || typeof item.props !== "object") continue;
    out.push({
      id: item.id,
      dedupKey: typeof item.dedupKey === "string" ? item.dedupKey : null,
      props: item.props,
      createdAt: Number.isFinite(item.createdAt) ? item.createdAt : 0,
      expiresAt: Number.isFinite(item.expiresAt) ? item.expiresAt : 0,
      paused: Boolean(item.paused),
      remainingMs: Number.isFinite(item.remainingMs) ? item.remainingMs : null,
    });
  }
  return out;
}

function capStandardItems(items, limit) {
  if (items.length <= limit) return items;
  const copy = items.slice();
  // Prefer evicting the oldest non-paused item when over capacity
  for (let i = copy.length - 1; i >= 1; i -= 1) {
    if (!copy[i].paused) {
      copy.splice(i, 1);
      if (copy.length <= limit) break;
    }
  }
  return copy.slice(0, limit);
}

export function deriveToastDedupKey(toastProps = {}) {
  const rawBody = typeof toastProps?.body === "string" ? toastProps.body : "";
  const login = LOGIN_BODY_RE.exec(rawBody);
  if (login) return `login:${login[1]}`;

  const action = toastProps?.action;
  const actionName = typeof action?.name === "string" ? action.name : "";
  const args = action?.args && typeof action.args === "object" ? action.args : null;
  if (args && isSessionFocusAction(actionName, args)) {
    const targetId = args.pane || args.terminal || args.id || args.space || null;
    if (typeof targetId === "string" && targetId) {
      return `session:${actionName}:${targetId}`;
    }
  }
  return null;
}

export function resolveToastTimeoutMs(toastProps = {}) {
  const raw = toastProps?.timeout;
  if (Number.isFinite(raw) && raw > 0) {
    return Math.min(Math.round(raw), 600_000);
  }
  const rawBody = typeof toastProps?.body === "string" ? toastProps.body : "";
  if (LOGIN_BODY_RE.test(rawBody)) {
    return DEFAULT_URGENT_TIMEOUT_MS;
  }
  const level = toastProps?.level;
  const hasSessionAction = isSessionFocusAction(
    toastProps?.action?.name ?? "",
    toastProps?.action?.args ?? null,
  );
  if (hasSessionAction && (level === "error" || level === "warning")) {
    return DEFAULT_URGENT_TIMEOUT_MS;
  }
  return DEFAULT_STANDARD_TIMEOUT_MS;
}

/**
 * Resolve the terminal a session toast points at: `terminal` args directly, or a `pane` target
 * through the live `panes` snapshot. Non-session toasts (remote login, general alerts) and
 * tab/space-level actions resolve to null.
 */
export function resolveToastTargetTerminal(toastProps = {}, panes = null) {
  const action = toastProps?.action;
  const actionName = typeof action?.name === "string" ? action.name : "";
  const args = action?.args && typeof action.args === "object" ? action.args : null;
  if (!args || !isSessionFocusAction(actionName, args)) return null;
  if (typeof args.terminal === "string" && args.terminal.trim()) return args.terminal.trim();
  if (typeof args.pane === "string" && args.pane && Array.isArray(panes)) {
    const pane = panes.find((p) => p?.pane === args.pane);
    if (typeof pane?.terminal === "string" && pane.terminal.trim()) return pane.terminal.trim();
  }
  return null;
}

/**
 * Enqueue a toast. `options.openPeekTerminals` (the shared open-Peek registry) suppresses any
 * toast whose session target has an open Peek Window: the Peek already shows that state, so the
 * queue is returned unchanged. `options.panes` resolves pane-targeted toasts to their terminal.
 */
export function enqueueToastPayload(queue, toastProps = {}, options = {}) {
  if (Array.isArray(options.openPeekTerminals) && options.openPeekTerminals.length > 0) {
    const target = resolveToastTargetTerminal(toastProps, options.panes);
    if (target && options.openPeekTerminals.includes(target)) {
      return normalizeToastQueue(queue);
    }
  }
  const now = Number.isFinite(options.now) ? options.now : Date.now();
  const seq = Number.isFinite(options.seq) ? options.seq : 0;
  const maxItems =
    Number.isFinite(options.maxItems) && options.maxItems > 0
      ? options.maxItems
      : MAX_VISIBLE_TOASTS;

  const cleanProps = {
    title: typeof toastProps.title === "string" ? toastProps.title : "",
    body: typeof toastProps.body === "string" ? toastProps.body : "",
    level: typeof toastProps.level === "string" ? toastProps.level : "info",
    icon: typeof toastProps.icon === "string" && toastProps.icon ? toastProps.icon : null,
    action:
      toastProps.action && typeof toastProps.action === "object" ? toastProps.action : null,
    fitHeight: Boolean(toastProps.fitHeight),
    timeout: Number.isFinite(toastProps.timeout) ? toastProps.timeout : null,
    previewSession:
      toastProps.previewSession && typeof toastProps.previewSession === "object"
        ? toastProps.previewSession
        : null,
  };

  const timeoutMs = resolveToastTimeoutMs(cleanProps);
  const dedupKey = deriveToastDedupKey(cleanProps);
  const current = pruneExpiredToasts(normalizeToastQueue(queue), now);

  if (dedupKey) {
    const existingIdx = current.findIndex((item) => item.dedupKey === dedupKey);
    if (existingIdx !== -1) {
      const prev = current[existingIdx];
      const updated = {
        ...prev,
        props: cleanProps,
        createdAt: now,
        expiresAt: now + timeoutMs,
        remainingMs: prev.paused ? timeoutMs : null,
      };
      const rest = current.filter((_, idx) => idx !== existingIdx);
      return capStandardItems([updated, ...rest], maxItems);
    }
  }

  const nextEntry = {
    id: `toast-${now}-${seq}`,
    dedupKey,
    props: cleanProps,
    createdAt: now,
    expiresAt: now + timeoutMs,
    paused: false,
    remainingMs: null,
  };

  return capStandardItems([nextEntry, ...current], maxItems);
}

export function dismissToastById(queue, id) {
  return normalizeToastQueue(queue).filter((item) => item.id !== id);
}

export function pauseToastHover(queue, id, now = Date.now()) {
  return normalizeToastQueue(queue).map((item) => {
    if (item.id !== id || item.paused) return item;
    const remaining = Math.max(0, (item.expiresAt ?? now) - now);
    return {
      ...item,
      paused: true,
      remainingMs: remaining,
    };
  });
}

export function resumeToastHover(queue, id, now = Date.now()) {
  return normalizeToastQueue(queue).map((item) => {
    if (item.id !== id || !item.paused) return item;
    const grace = Math.max(MIN_HOVER_RESUME_MS, item.remainingMs ?? 0);
    return {
      ...item,
      paused: false,
      remainingMs: null,
      expiresAt: now + grace,
    };
  });
}

export function pruneExpiredToasts(queue, now = Date.now()) {
  return normalizeToastQueue(queue).filter(
    (item) => item.paused || item.expiresAt > now,
  );
}

export function computeNextExpiryDelayMs(queue, now = Date.now()) {
  let earliest = Infinity;
  for (const item of normalizeToastQueue(queue)) {
    if (item.paused) continue;
    if (item.expiresAt < earliest) {
      earliest = item.expiresAt;
    }
  }
  if (!Number.isFinite(earliest)) return null;
  return Math.max(16, earliest - now);
}

export function buildPreviewToastPayloads(snapshot = {}, mode = "stack") {
  const panes = Array.isArray(snapshot?.panes) ? snapshot.panes : [];
  const primaryPane = panes[0] ?? null;
  const secondaryPane = panes[1] ?? primaryPane;

  const blockedAction = primaryPane?.pane
    ? { name: "pane.focus", args: { pane: primaryPane.pane } }
    : { name: "pane.focus", args: { pane: "preview-p1" } };

  const doneAction =
    secondaryPane && secondaryPane !== primaryPane && secondaryPane.pane
      ? { name: "pane.focus", args: { pane: secondaryPane.pane } }
      : secondaryPane?.tab
        ? { name: "tab.select", args: { id: secondaryPane.tab } }
        : { name: "pane.focus", args: { pane: "preview-p2" } };

  const blockedCard = {
    title: "Claude Code",
    body: "Run database migration on staging?",
    level: "warning",
    timeout: 30_000,
    action: blockedAction,
    previewSession: {
      status: "blocked",
      oscKindLabel: "Approval",
      workspaceName: "my-app",
      accentKey: "emerald",
      branch: "feat/arbor-toast",
      machine: null,
      sessionTitle: "Fix capsule toast stack proportions",
      program: { key: "claude", name: "Claude Code" },
      terminal: primaryPane?.terminal ?? "t1",
      paneId: primaryPane?.pane ?? null,
    },
  };

  if (mode === "single") {
    return [blockedCard];
  }

  const doneCard = {
    title: "Codex",
    body: "All 14 test suites passed",
    level: "success",
    timeout: 30_000,
    action: doneAction,
    previewSession: {
      status: "done",
      durationMs: 184_000,
      workspaceName: "herdr-core",
      accentKey: "cobalt",
      branch: "main",
      machine: "devbox",
      sessionTitle: "Audit remote session sync",
      program: { key: "codex", name: "Codex" },
      terminal: secondaryPane?.terminal ?? primaryPane?.terminal ?? "t2",
      paneId: secondaryPane?.pane ?? null,
    },
  };

  const loginCard = {
    title: "Remote login",
    body: "devbox needs login; run hc machine login devbox",
    level: "warning",
    timeout: 30_000,
  };

  const genericCard = {
    title: "Config sync",
    body: "Pulled 3 layouts and 2 themes.",
    level: "info",
    timeout: 30_000,
  };

  // Returned oldest-to-newest so `blockedCard` lands at index 0 (top of stack)
  return [genericCard, loginCard, doneCard, blockedCard];
}
