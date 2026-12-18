// Canopy side of the Telemetry Hub (ADR 0004, ADR 0014): the probe adapter catalog, the runtime
// state every collector reads, the `cx.timer` scheduler, and the one attach call each Canopy mod
// (arbor-pane, arbor-status) makes. GPUI-free: the mod passes its `herdr` module and `cx` in.
// Mirrored identically in arbor-pane/core/canopy-telemetry.js and arbor-status/core/canopy-telemetry.js.

import { CANOPY_SHARED_KEY } from "./canopy-schema.js";
import { acquireTelemetryHub, createGitProbe } from "./telemetry-hub.js";
import { createMachineProbe } from "./machine-collector.js";
import { createSessionClockProbe, createSessionProbe, createSessionProcProbe } from "./session-collector.js";
import { createAccountUsageProbe } from "./account-usage-collector.js";
import { ACCOUNT_STATE_KEY } from "./account-bridge.js";

/** Probe adapters the hub runs, keyed by their collector name in `DETECTOR_COLLECTORS`. */
export const CANOPY_PROBE_FACTORIES = Object.freeze({
  git: createGitProbe,
  machine: createMachineProbe,
  session: createSessionProbe,
  "session-proc": createSessionProcProbe,
  "session-clock": createSessionClockProbe,
  "account-usage": createAccountUsageProbe,
});

/** The runtime state every probe reads, from one Herdr host call. */
export function readCanopyRuntimeState(herdr) {
  const win = herdr.window();
  return {
    home: herdr.home?.() ?? "",
    platform: win?.platform ?? "macos",
    wsl: Boolean(herdr.settings?.()?.wsl),
    visible: win ? win.visible !== false : false,
    canopy: herdr.shared(CANOPY_SHARED_KEY),
    machines: herdr.machines(),
    spaces: herdr.spaces(),
    panes: herdr.panes(),
    terminals: herdr.terminals(),
    focused: herdr.focused(),
  };
}

/** Timer scheduler over a callback `cx`; timers outlive the view so the hub can cancel them. */
export function makeTimerScheduler(cx) {
  return {
    scheduleEvery(ms, fn) {
      const task = cx.timer.every(ms, () => fn(), { owner: null });
      return {
        cancel: () => task.cancel(),
        isDone: () => Boolean(task.is_done?.()),
      };
    },
    after(ms, fn) {
      const task = cx.timer.after(ms, () => fn(), { owner: null });
      return {
        cancel: () => task.cancel(),
        isDone: () => Boolean(task.is_done?.()),
      };
    },
  };
}

function hostPorts(herdr, fs = null) {
  return {
    exec: (cmd, args, opts) => herdr.exec(cmd, args, opts),
    hc: (args) => herdr.hc(args),
    readTextFile: (filePath, opts) =>
      opts !== undefined ? herdr.readTextFile(filePath, opts) : herdr.readTextFile(filePath),
    ...(typeof fs?.readdir === "function" ? { readdir: (dir, opts) => fs.readdir(dir, opts) } : {}),
    settings: () => herdr.settings?.() ?? {},
    now: () => Date.now(),
    // Account Bridge: an account manager's shared state, or undefined when none is installed.
    readAccountState: () => herdr.shared?.(ACCOUNT_STATE_KEY),
    readRuntimeState: () => readCanopyRuntimeState(herdr),
  };
}

/**
 * Attaches one Canopy mod to the VM-wide Telemetry Hub. Registers every probe adapter (a newer
 * version replaces a stale one); the hub decides when each runs. A mod that never reconciles
 * (a status popup) still reads the snapshot, probes on demand, and keeps timers alive for the
 * other Canopy mods if it outlives them.
 * Returns `{ hub, reconcile(cx), probeNow(id), refreshAccountUsage(machine), detach(cx) }`.
 */
export function attachCanopyTelemetry(herdr, cx, { fs = null, onChange = null } = {}) {
  const hub = acquireTelemetryHub(globalThis);
  for (const create of Object.values(CANOPY_PROBE_FACTORIES)) {
    const adapter = create();
    if (hub.probeAdapter(adapter.id)?.version !== adapter.version) hub.registerProbe(adapter);
  }
  const link = hub.attach({ ports: hostPorts(herdr, fs), scheduler: makeTimerScheduler(cx), onChange });

  return {
    hub,
    reconcile: (reconcileCx) => link.reconcile(makeTimerScheduler(reconcileCx)),
    probeNow: (id) => link.probeNow(id),
    /** The Account Usage popup's Refresh: bypasses the TTL cache and 429 backoff for `machine`. */
    refreshAccountUsage: (machine) => link.probeNow("account-usage", { machine: machine ?? null, force: true }),
    detach: (closeCx) => link.detach(closeCx ? makeTimerScheduler(closeCx) : null),
  };
}
