// Pure GPUI-free VM-scoped ref-counted Telemetry Hub (ADR 0004, ADR 0014).
// Shared across all Arbor bar instances in the same Herdr JS VM via
// `globalThis[Symbol.for("herdr-works.arbor.telemetryHub")]` without periodic `setShared()` disk churn.
// The hub owns every probe adapter's lifecycle: demand gating through the Canopy schema's
// detector -> collector table, one visibility pause rule, timer scheduling on an attached mod,
// versioned replacement of stale adapters, and a bounded `allSettled` flush on detach.
// Mirrored identically in arbor-pane/core/telemetry-hub.js and arbor-status/core/telemetry-hub.js.

import { chipIdsFedBy, isAnyChipPlaced } from "./canopy-schema.js";

export const TELEMETRY_HUB_SYMBOL = Symbol.for("herdr-works.arbor.telemetryHub");
// Bumped whenever the hub's interface changes, so a stale hub left in the VM is replaced.
export const TELEMETRY_HUB_VERSION = 3;
// Detach waits at most this long for in-flight probes (Herdr's quit budget is 250ms).
export const TELEMETRY_FLUSH_BUDGET_MS = 200;
export const GIT_PROBE_VERSION = 2;
export const GIT_POLL_MS = 15_000;
export const GIT_EXEC_TIMEOUT_MS = 4_000;

export function telemetryGitPlaceKey(machine, folder) {
  const cleanFolder = typeof folder === "string" ? folder.trim().replace(/\/+$/, "") || "/" : "";
  return JSON.stringify([machine ?? "local", cleanFolder]);
}

export function parseGitPorcelainV2Branch(stdout = "") {
  const lines = String(stdout ?? "").split(/\r?\n/);
  let branch = null;
  let ahead = null;
  let behind = null;
  let dirty = false;

  for (const line of lines) {
    if (!line) continue;
    if (line.startsWith("# branch.head ")) {
      const val = line.slice("# branch.head ".length).trim();
      if (val && val !== "(detached)") {
        branch = val;
      }
      continue;
    }
    if (line.startsWith("# branch.ab ")) {
      const m = line.match(/# branch\.ab \+(\d+) -(\d+)/);
      if (m) {
        ahead = Number(m[1]);
        behind = Number(m[2]);
      }
      continue;
    }
    if (!line.startsWith("#")) {
      dirty = true;
    }
  }

  return { branch, ahead, behind, dirty };
}

function normalizeTimerHandle(handle) {
  if (!handle) return null;
  let done = false;
  const cancelFn =
    typeof handle === "function" ? handle : typeof handle.cancel === "function" ? () => handle.cancel() : null;
  if (!cancelFn) return null;
  return {
    cancel() {
      if (done) return;
      done = true;
      try {
        cancelFn();
      } catch {}
    },
    isDone() {
      if (done) return true;
      try {
        if (typeof handle.isDone === "function") return Boolean(handle.isDone());
        if (typeof handle.is_done === "function") return Boolean(handle.is_done());
      } catch {}
      return false;
    },
  };
}

// Settles every promise in `pending`, including ones added while waiting.
async function settleAll(pending) {
  while (pending.size > 0) {
    await Promise.allSettled([...pending]);
  }
}

export function createTelemetryHub(options = {}) {
  const root = options.root ?? null;
  const subscribers = new Set();
  // Probe adapters by id: { adapter, timer, timerLink }.
  const probes = new Map();
  // Attached Canopy mods, in attach order: { ports, scheduler, unsubscribe }.
  const links = new Set();
  const inflight = new Set();
  const state = {
    machines: {},
    agents: {},
    git: {},
    quotas: {},
    updatedAt: 0,
  };
  let running = false;
  let visible = true;

  function notify() {
    for (const listener of [...subscribers]) {
      try {
        listener(state);
      } catch {
        // Isolate subscriber errors so one closing view never breaks sibling bars
      }
    }
  }

  function updateBucket(bucketName, key, patch) {
    if (!key || !patch || typeof patch !== "object") return false;
    const bucket = state[bucketName];
    const prev = bucket[key] ?? null;
    const next = prev ? { ...prev, ...patch } : { ...patch };
    if (JSON.stringify(prev) === JSON.stringify(next)) {
      return false;
    }
    bucket[key] = next;
    state.updatedAt = Date.now();
    notify();
    return true;
  }

  function stop() {
    if (!running) return;
    running = false;
    for (const entry of probes.values()) cancelTimer(entry);
  }

  function readLinkState(link) {
    try {
      const s = link?.ports?.readRuntimeState?.();
      return s && typeof s === "object" ? s : null;
    } catch {
      return null;
    }
  }

  // The one visibility rule: a window that is not presented pauses every probe.
  function isStateVisible(runtimeState) {
    return Boolean(runtimeState) && runtimeState.visible !== false;
  }

  // The one demand gate: a probe runs only while a chip it feeds is placed on a visible bar, and
  // (when the adapter says so) while the runtime state gives it something to do.
  function isDemanded(entry, runtimeState) {
    const feeds = entry.adapter.feeds ?? entry.adapter.id;
    if (!isAnyChipPlaced(runtimeState?.canopy, chipIdsFedBy(feeds))) return false;
    if (typeof entry.adapter.hasWork !== "function") return true;
    try {
      return Boolean(entry.adapter.hasWork(runtimeState));
    } catch {
      return false;
    }
  }

  function shouldRun(entry, runtimeState) {
    return running && isStateVisible(runtimeState) && isDemanded(entry, runtimeState);
  }

  function cancelTimer(entry) {
    entry.timer?.cancel();
    entry.timer = null;
    entry.timerLink = null;
  }

  function isCurrent(entry) {
    return running && visible && probes.get(entry.adapter.id) === entry;
  }

  function publisher(entry) {
    const gate = (fn) => (key, patch) => (isCurrent(entry) ? fn(key, patch) : false);
    return {
      machine: gate((k, p) => hub.updateMachine(k, p)),
      agent: gate((k, p) => hub.updateAgent(k, p)),
      git: gate((k, p) => hub.updateGit(k, p)),
      quota: gate((k, p) => hub.updateQuota(k, p)),
    };
  }

  function runProbe(entry, link, runtimeState, reason, request = null) {
    let task;
    try {
      task = entry.adapter.probe({
        state: runtimeState,
        ports: link.ports,
        reason,
        request,
        isCurrent: () => isCurrent(entry),
        publish: entry.publish,
        snapshot: () => state,
        // Wakes the bars without new data (e.g. a ticking turn clock); dropped once replaced.
        notify: () => {
          if (isCurrent(entry)) notify();
        },
      });
    } catch (err) {
      task = Promise.reject(err);
    }
    if (!task || typeof task.then !== "function") return Promise.resolve();
    const tracked = Promise.resolve(task).catch(() => {});
    inflight.add(tracked);
    tracked.finally(() => inflight.delete(tracked));
    return tracked;
  }

  function armTimer(entry, link) {
    if (entry.timer && !entry.timer.isDone()) return;
    entry.timer = null;
    entry.timerLink = null;
    const scheduler = link?.scheduler;
    if (!scheduler || typeof scheduler.scheduleEvery !== "function") return;
    let handle = null;
    try {
      handle = scheduler.scheduleEvery(entry.adapter.cadenceMs, () => onTimer(entry));
    } catch {
      // The scheduler's cx has expired; the next reconcile arms the timer with a fresh one.
      return;
    }
    entry.timer = normalizeTimerHandle(handle);
    entry.timerLink = entry.timer ? link : null;
  }

  function onTimer(entry) {
    const link = entry.timerLink;
    if (!link || probes.get(entry.adapter.id) !== entry) {
      cancelTimer(entry);
      return;
    }
    const runtimeState = readLinkState(link);
    if (runtimeState) visible = isStateVisible(runtimeState);
    if (!shouldRun(entry, runtimeState)) {
      cancelTimer(entry);
      return;
    }
    runProbe(entry, link, runtimeState, "timer");
  }

  function reconcileLink(link, runtimeState) {
    for (const entry of probes.values()) {
      if (!shouldRun(entry, runtimeState)) {
        cancelTimer(entry);
        continue;
      }
      armTimer(entry, link);
      runProbe(entry, link, runtimeState, "reconcile");
    }
  }

  function flushWithin(scheduler, budgetMs) {
    const done = settleAll(inflight);
    if (!scheduler || typeof scheduler.after !== "function") return done;
    return new Promise((resolve) => {
      let finished = false;
      const finish = () => {
        if (finished) return;
        finished = true;
        resolve();
      };
      done.then(finish, finish);
      try {
        scheduler.after(budgetMs, finish);
      } catch {
        finish();
      }
    });
  }

  const hub = {
    version: TELEMETRY_HUB_VERSION,

    subscribe(listener) {
      if (typeof listener !== "function") {
        return () => {};
      }
      let active = true;
      const wasEmpty = subscribers.size === 0;
      subscribers.add(listener);
      if (wasEmpty) {
        running = true;
      }
      return () => {
        if (!active) return;
        active = false;
        subscribers.delete(listener);
        if (subscribers.size === 0) {
          stop();
          if (root && root[TELEMETRY_HUB_SYMBOL] === hub) {
            delete root[TELEMETRY_HUB_SYMBOL];
          }
        }
      };
    },

    subscriberCount() {
      return subscribers.size;
    },

    isRunning() {
      return running;
    },

    isVisible() {
      return visible;
    },

    setVisible(nextVisible) {
      const normalized = Boolean(nextVisible);
      if (normalized === visible) return false;
      visible = normalized;
      if (!visible) {
        for (const entry of probes.values()) cancelTimer(entry);
      }
      return true;
    },

    /**
     * Registers a probe adapter `{ id, version, feeds?, cadenceMs, hasWork?(state), probe(ctx) }`.
     * `feeds` names the collector in the Canopy schema's detector -> collector table (defaults to
     * `id`); optional `hasWork` narrows demand to runtime states that give the probe something to
     * do. `probe(ctx)` receives `{ state, ports, reason: "reconcile" | "timer" | "manual", request,
     * isCurrent, publish, snapshot, notify }` and returns a promise the hub flushes. An adapter
     * of a newer version replaces a stale one (its timer is cancelled and its late results are
     * dropped); an equal or older version keeps the registered one. Returns the active adapter.
     */
    registerProbe(adapter) {
      if (!adapter || typeof adapter !== "object" || !adapter.id || typeof adapter.probe !== "function") {
        return null;
      }
      const existing = probes.get(adapter.id);
      if (existing && Number(existing.adapter.version) >= Number(adapter.version)) {
        return existing.adapter;
      }
      if (existing) cancelTimer(existing);
      const entry = { adapter, timer: null, timerLink: null };
      entry.publish = publisher(entry);
      probes.set(adapter.id, entry);
      return adapter;
    },

    probeAdapter(id) {
      return probes.get(id)?.adapter ?? null;
    },

    /**
     * Attaches one Canopy mod. `ports` must offer `readRuntimeState()` plus whatever the probes
     * use (`exec`, `readTextFile`, `now`, ...); `scheduler` offers `scheduleEvery(ms, fn)` and
     * optionally `after(ms, fn)`. The hub keeps every attached mod's ports and moves probe
     * timers to another attached mod when the driving one detaches.
     */
    attach({ ports = {}, scheduler = null, onChange = null } = {}) {
      const link = { ports, scheduler, unsubscribe: null };
      links.add(link);
      link.unsubscribe = hub.subscribe(typeof onChange === "function" ? onChange : () => {});
      let attached = true;

      return {
        hub,

        readRuntimeState: () => readLinkState(link),

        /** Re-evaluates every probe against the current runtime state; pass a fresh scheduler. */
        reconcile(nextScheduler = null) {
          if (!attached) return null;
          if (nextScheduler) link.scheduler = nextScheduler;
          const runtimeState = readLinkState(link);
          if (!runtimeState) return null;
          hub.setVisible(isStateVisible(runtimeState));
          reconcileLink(link, runtimeState);
          return runtimeState;
        },

        /**
         * Runs one probe now (a popup opening with no sample yet, a manual Refresh), if it may run;
         * `request` reaches the probe as `ctx.request`. Resolves once that probe settles.
         */
        probeNow(id, request = null) {
          const entry = probes.get(id);
          const runtimeState = readLinkState(link);
          if (!attached || !entry || !running || !isStateVisible(runtimeState)) return Promise.resolve();
          return runProbe(entry, link, runtimeState, "manual", request);
        },

        /** Releases this mod; resolves once in-flight probes settle or the budget runs out. */
        detach(budgetScheduler = null) {
          if (!attached) return Promise.resolve();
          attached = false;
          links.delete(link);
          for (const entry of probes.values()) {
            if (entry.timerLink !== link) continue;
            cancelTimer(entry);
            for (const other of links) {
              const runtimeState = readLinkState(other);
              if (!shouldRun(entry, runtimeState)) break;
              armTimer(entry, other);
              if (entry.timer) break;
            }
          }
          try {
            link.unsubscribe?.();
          } catch {}
          return flushWithin(budgetScheduler ?? link.scheduler, TELEMETRY_FLUSH_BUDGET_MS);
        },
      };
    },

    attachedCount() {
      return links.size;
    },

    /** Settles every in-flight probe; one rejecting probe never blocks the others. */
    flush() {
      return settleAll(inflight);
    },

    updateMachine(machineKey, patch) {
      return updateBucket("machines", machineKey ?? "local", patch);
    },

    updateAgent(address, patch) {
      return updateBucket("agents", address, patch);
    },

    updateGit(placeKey, patch) {
      return updateBucket("git", placeKey, patch);
    },

    updateQuota(machineKey, patch) {
      return updateBucket("quotas", machineKey ?? "local", patch);
    },

    getSnapshot() {
      return state;
    },

    notify,
  };

  return hub;
}

// Collector names a hub from before the probe-adapter lifecycle (version 1 and 2) may still hold
// in the VM; a stale hub without `unregisterCollector` has none to stop.
const LEGACY_COLLECTOR_NAMES = Object.freeze(["git", "machine", "session", "account-usage"]);

// Replaces a hub left in the VM by an older kit: stops its collectors (and their timers) and
// carries its published snapshot over, so chips keep their last values across the upgrade.
function replaceStaleTelemetryHub(root, stale) {
  const hub = createTelemetryHub({ root });
  try {
    for (const name of LEGACY_COLLECTOR_NAMES) stale.unregisterCollector?.(name);
  } catch {}
  try {
    const snap = stale.getSnapshot?.();
    const next = hub.getSnapshot();
    for (const bucket of ["machines", "agents", "git", "quotas"]) {
      if (snap?.[bucket] && typeof snap[bucket] === "object") next[bucket] = { ...snap[bucket] };
    }
  } catch {}
  root[TELEMETRY_HUB_SYMBOL] = hub;
  return hub;
}

export function acquireTelemetryHub(root = globalThis) {
  if (!root || typeof root !== "object") {
    return createTelemetryHub();
  }
  const existing = root[TELEMETRY_HUB_SYMBOL];
  if (!existing) {
    root[TELEMETRY_HUB_SYMBOL] = createTelemetryHub({ root });
  } else if (existing.version !== TELEMETRY_HUB_VERSION) {
    return replaceStaleTelemetryHub(root, existing);
  }
  return root[TELEMETRY_HUB_SYMBOL];
}

export function collectActiveGitTargets(state = {}) {
  const spaces = Array.isArray(state?.spaces) ? state.spaces : [];
  const panes = Array.isArray(state?.panes) ? state.panes : [];
  const runtimeMachines = Array.isArray(state?.machines) ? state.machines : [];
  const machineLayout = new Map(runtimeMachines.map((m) => [m?.name ?? null, m?.layout ?? "ready"]));
  const tabToMachine = new Map();
  const targets = [];
  const seen = new Set();

  const add = (machine, folder) => {
    if (!folder || typeof folder !== "string" || folder.startsWith("~")) return;
    if (machine !== null && machineLayout.get(machine) !== "ready") return;
    const key = telemetryGitPlaceKey(machine, folder);
    if (seen.has(key)) return;
    seen.add(key);
    targets.push({ key, machine, folder });
  };

  for (const sp of spaces) {
    const m = sp?.machine ?? null;
    for (const tab of sp?.tabs ?? []) {
      if (tab?.id) tabToMachine.set(tab.id, m);
    }
    if (sp?.active && sp?.folder) {
      add(m, sp.folder);
    }
  }

  const activeTabIds = new Set();
  for (const sp of spaces) {
    if (!sp?.active) continue;
    for (const tab of sp?.tabs ?? []) {
      if (tab?.active && tab?.id) activeTabIds.add(tab.id);
    }
  }
  for (const p of panes) {
    if (!p?.cwd || !activeTabIds.has(p.tab)) continue;
    add(tabToMachine.get(p.tab) ?? null, p.cwd);
  }

  return targets;
}

/**
 * Git probe adapter: feeds `pane.branch` dirty `*` and `global.git_sync` from
 * `git status --porcelain=v2 --branch` in the active Space's folder and active-tab pane cwds.
 * Timer ticks always probe; a reconcile probes only when the target set changed.
 */
export function createGitProbe() {
  let probing = false;
  let lastTargetSig = "";

  return {
    id: "git",
    version: GIT_PROBE_VERSION,
    cadenceMs: GIT_POLL_MS,

    async probe({ state, ports, reason, isCurrent, publish }) {
      const exec = ports?.exec;
      if (typeof exec !== "function" || probing) return;
      const targets = collectActiveGitTargets(state);
      if (targets.length === 0) return;
      const sig = targets.map((t) => t.key).join("|");
      if (reason === "reconcile" && sig === lastTargetSig) return;
      lastTargetSig = sig;

      probing = true;
      try {
        for (const target of targets) {
          if (!isCurrent()) break;
          try {
            const res = await exec(
              "git",
              ["--no-optional-locks", "status", "--porcelain=v2", "--branch"],
              { cwd: target.folder, on: target.machine, timeout: GIT_EXEC_TIMEOUT_MS },
            );
            if (res?.code === 0) {
              publish.git(target.key, parseGitPorcelainV2Branch(res.stdout));
            }
          } catch {
            // Non-Git folder or unreachable remote host: fail silently
          }
        }
      } finally {
        probing = false;
      }
    },
  };
}
