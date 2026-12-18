// Pure GPUI-free two-step inline Confirm Guard, mirrored byte-for-byte in `arbor-sidebar`,
// `arbor-pane`, and `arbor-status` (guarded by arbor/mirrors.json). It is the one owner of the whole two-step
// lifecycle every destructive Arbor click goes through (Session / Split Pane `×`, the pane
// header `×`, Archived Workspace `Forget`, Canopy Reset Defaults):
//   - whether a target is guarded at all (agent-close targets ask Agent Status; the others
//     always are),
//   - arming ("End?" / "Confirm?") and confirming on the second click,
//   - the single pending reset timer, through a timer port the caller hands it once,
//   - hover enter/leave disarm, and disarm when a target stops being guarded,
//   - the End? pill geometry both close surfaces draw.

import { isLiveStatus } from "./agent-status.js";

export const CONFIRM_RESET_MS = 3500;

/** One trailing action slot on a Session row or the pane header. */
export const END_PILL_SLOT_PX = 20;
/** Gap between the two trailing action slots. */
export const END_PILL_SLOT_GAP_PX = 2;
/** The armed End? pill covers the two trailing slots and the gap between them. */
export const END_PILL_WIDTH_PX = END_PILL_SLOT_PX * 2 + END_PILL_SLOT_GAP_PX;
/** The End? pill is as tall as one slot. */
export const END_PILL_HEIGHT_PX = END_PILL_SLOT_PX;

/**
 * Closing a terminal whose agent shows `status`. Guarded only while Agent Status calls the
 * status live (Working or Needs you); idle, done, unknown and plain-shell targets close at once.
 */
export function agentCloseTarget(key, status) {
  return { kind: "agent-close", key: key || null, status: status ?? null };
}

/** The sidebar Session row `×` for `session` (`{ key, status }`). */
export function sessionRowCloseTarget(session) {
  return agentCloseTarget(session?.key ? `session:${session.key}` : null, session?.status);
}

/** The sidebar Split Pane row `×` for `pane` (`{ key, status }`, key `<tab>:<pane>`). */
export function splitPaneCloseTarget(pane) {
  return agentCloseTarget(pane?.key ? `split:${pane.key}` : null, pane?.status);
}

/** The sidebar Child Terminal row `×` for `child` (`{ address, status }`). */
export function childTerminalCloseTarget(child) {
  return agentCloseTarget(child?.address ? `child:${child.address}` : null, child?.status);
}

/** The pane header `×` for a Herdr pane (`{ pane, status }`). */
export function paneCloseTarget(pane) {
  return agentCloseTarget(pane?.pane ? `pane:${pane.pane}` : null, pane?.status);
}

/** A destructive action that always needs a second click (Forget, Reset Defaults). */
export function alwaysGuardedTarget(key) {
  return { kind: "always", key: key || null };
}

/** Whether `target` needs a second click right now. */
export function isGuardedTarget(target) {
  if (target?.kind === "always") return true;
  if (target?.kind === "agent-close") return isLiveStatus(target.status);
  return false;
}

/**
 * The timer port and redraw hook for a guard owned by a view, from the `cx` its `init` receives
 * (an AsyncContext, which may be held). The reset redraws through the timer callback's own `cx`.
 */
export function viewGuardPorts(initCx) {
  return {
    timer: { after: (ms, fn) => initCx.timer.after(ms, (timerCx) => fn(timerCx)) },
    onReset: (timerCx) => {
      try {
        timerCx?.notify?.();
      } catch {}
    },
  };
}

/**
 * Create a Confirm Guard. It holds at most one armed key.
 *
 * @param {{
 *   timer?: { after(ms: number, fn: (...args: any[]) => void): { cancel?(): void } | null | undefined } | null,
 *   onReset?: ((...args: any[]) => void) | null,
 *   timeoutMs?: number,
 * }} [opts]
 *   `timer`: the port the guard schedules its one reset on; `after` returns a cancellable handle.
 *   `onReset`: called with the timer callback's arguments when an expiry disarms the guard, so
 *   the surface can redraw.
 */
export function createConfirmGuard({ timer = null, onReset = null, timeoutMs = CONFIRM_RESET_MS } = {}) {
  let armedKey = null;
  let pending = null;
  let disposed = false;

  function cancelPending() {
    const handle = pending;
    pending = null;
    try {
      handle?.cancel?.();
    } catch {}
  }

  function disarm() {
    cancelPending();
    if (!armedKey) return false;
    armedKey = null;
    return true;
  }

  function arm(key) {
    cancelPending();
    armedKey = key;
    if (typeof timer?.after !== "function") return;
    const token = {};
    pending = token;
    const handle = timer.after(timeoutMs, (...args) => {
      if (disposed || pending !== token) return;
      pending = null;
      armedKey = null;
      onReset?.(...args);
    });
    if (pending === token) token.cancel = () => handle?.cancel?.();
  }

  return {
    /** The armed key, or null. */
    get armedKey() {
      return armedKey;
    },

    /**
     * One click on `target`'s destructive control. Unguarded targets run `onConfirm` at once.
     * @returns {"closed" | "armed" | "confirmed" | "ignored"}
     */
    step(target, { onConfirm = null } = {}) {
      if (disposed || !target) return "ignored";
      if (!isGuardedTarget(target)) {
        disarm();
        onConfirm?.();
        return "closed";
      }
      if (!target.key) return "ignored";
      if (armedKey === target.key) {
        disarm();
        onConfirm?.();
        return "confirmed";
      }
      arm(target.key);
      return "armed";
    },

    /**
     * Whether the armed pill shows for `target` now. A target that is no longer guarded (its
     * agent left Working / Needs you) disarms here, so a later return needs a fresh first click.
     */
    isArmed(target) {
      if (!target?.key || armedKey !== target.key) return false;
      if (isGuardedTarget(target)) return true;
      disarm();
      return false;
    },

    /**
     * Pointer entered (`hovered`) or left a target's surface. Leaving disarms that key; entering
     * a different key disarms the armed one. Returns true when it disarmed.
     */
    hover(key, hovered) {
      if (!armedKey || !key) return false;
      if (hovered ? armedKey !== key : armedKey === key) return disarm();
      return false;
    },

    /** Disarm `key` (or whatever is armed when `key` is null). Returns true when it disarmed. */
    clear(key = null) {
      if (!armedKey) return false;
      if (key !== null && armedKey !== key) return false;
      return disarm();
    },

    /** Disarm, cancel the pending reset, and ignore any expiry that still arrives. */
    dispose() {
      disposed = true;
      disarm();
    },
  };
}
