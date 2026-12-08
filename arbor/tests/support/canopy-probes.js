// Drives Canopy probe adapters the way a Canopy mod does: register them on a Telemetry Hub,
// attach one mod with the given ports, then reconcile frames against a runtime state.

import { CANOPY_PROBE_FACTORIES } from "../../mods/arbor-pane/core/canopy-telemetry.js";

/**
 * Registers the catalog's probe adapters `ids` on `hub` and attaches one mod with `ports`.
 * `ports.getRuntimeState` (when given) is the live runtime state; otherwise the state passed to
 * the last `reconcile` is.
 */
export function attachProbes(hub, ports, ids = Object.keys(CANOPY_PROBE_FACTORIES)) {
  for (const id of ids) hub.registerProbe(CANOPY_PROBE_FACTORIES[id]());
  let current = null;
  const readRuntimeState = () => {
    if (typeof ports.getRuntimeState === "function") return ports.getRuntimeState();
    return current;
  };
  const link = hub.attach({ ports: { ...ports, readRuntimeState }, onChange: ports.onChange ?? null });
  return {
    link,
    /** One frame: `state` becomes the runtime state when the ports do not supply a live one. */
    reconcile(state, scheduler) {
      if (state) current = state;
      return link.reconcile(scheduler);
    },
    /** The Account Usage popup's Refresh for `machine`. */
    refresh(machine = null, state = null) {
      if (state) current = state;
      return link.probeNow("account-usage", { machine, force: true });
    },
    flush: () => hub.flush(),
    detach: () => link.detach(),
  };
}

/** A fake mod scheduler: records timers by cadence and fires them on demand. */
export function createFakeScheduler() {
  let nextId = 1;
  const timers = new Map();
  const events = [];
  return {
    timers,
    events,
    scheduleEvery(ms, fn) {
      const id = nextId++;
      const entry = { id, ms, fn, cancelled: false };
      timers.set(id, entry);
      events.push(`start:${ms}`);
      return {
        cancel() {
          if (entry.cancelled) return;
          entry.cancelled = true;
          timers.delete(id);
          events.push(`cancel:${ms}`);
        },
        isDone() {
          return entry.cancelled;
        },
      };
    },
    activeMs() {
      return [...timers.values()].map((t) => t.ms).sort((a, b) => a - b);
    },
    async fire(ms) {
      for (const entry of [...timers.values()]) {
        if (!entry.cancelled && entry.ms === ms) {
          await entry.fn();
        }
      }
    },
  };
}
