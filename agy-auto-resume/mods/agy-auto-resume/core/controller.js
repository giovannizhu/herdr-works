// Pure GPUI-free multi-machine controller for Agy Auto Resume.
// Discovers local + remote machines via injected ports, builds HostTarget
// descriptors once per host, stores parsed & compatibility-evaluated Host Daemon
// domain snapshots, evaluates action eligibility directly on domain state, and
// dispatches Host Toggle, Incident cancellation, setup completion, one-click
// install/upgrade, retry, and daemon restart commands through the CLI gateway.

import {
  EXPECTED_BINARY_VERSION,
  LOCAL_MACHINE_KEY,
  MOD_VERSION,
  REPO_SLUG,
  createHostCliGateway,
  createHostTarget,
  isConfiguredHostState,
  normalizeMachineKey,
} from "./protocol.js";
import { installOrUpgradeHost } from "./installer.js";
import { isMessage, msg } from "./i18n.js";

// Keeps i18n message descriptors intact for render-time translation; trims raw text.
function messageOrText(value) {
  return isMessage(value) ? value : String(value ?? "").trim();
}

export const STATUS_POLL_INTERVAL_MS = 30_000;
export const COUNTDOWN_TICK_MS = 1_000;

export function shouldPollStatus({ window, refreshing, lastRefreshAt, now }) {
  if (!window || window.visible === false || refreshing) return false;
  return now - lastRefreshAt >= STATUS_POLL_INTERVAL_MS;
}

export function shouldTickCountdown({ window, hosts }) {
  if (!window || window.visible === false) return false;
  return (
    Array.isArray(hosts) &&
    hosts.some(
      (host) =>
        host?.state === "ready_queued" &&
        Array.isArray(host?.snapshot?.queue) &&
        host.snapshot.queue.length > 0,
    )
  );
}

export function discoverMachines(rawMachines) {
  const list = Array.isArray(rawMachines) ? rawMachines : [];
  let localEntry = null;
  const remotes = [];
  const seen = new Set();

  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const rawName = typeof item.name === "string" ? item.name.trim() : "";
    const layout = item.layout === "unavailable" || item.layout === "loading" ? item.layout : "ready";
    if (!rawName) {
      if (!localEntry) {
        localEntry = { key: LOCAL_MACHINE_KEY, name: null, layout };
      }
      continue;
    }
    if (seen.has(rawName)) continue;
    seen.add(rawName);
    remotes.push({ key: rawName, name: rawName, layout });
  }

  if (!localEntry) {
    localEntry = { key: LOCAL_MACHINE_KEY, name: null, layout: "ready" };
  }
  return [localEntry, ...remotes];
}

function computeMachineSignature(discovered) {
  return discovered.map((m) => `${m.key}:${m.layout}`).join("|");
}

// Pure domain-state derivation from HostTarget + layout + parsed probe snapshot +
// in-flight action + action error. Zero JSON parsing or card-slot projection.
export function deriveHostDomainState({
  target,
  layout = "ready",
  probe = null,
  busy = null,
  actionError = null,
} = {}) {
  const resolvedTarget = target || createHostTarget();
  const busyState = busy?.action
    ? { action: String(busy.action), detail: messageOrText(busy.detail) }
    : null;
  const isBusy = Boolean(busyState);
  const errorMessage = messageOrText(actionError?.message);
  const manualCommand = String(actionError?.manualCommand ?? "").trim();

  let state = "loading";
  let loadingReason = null;
  let offlineReason = null;
  let offlineError = "";
  let snapshot = null;

  if (layout === "unavailable") {
    state = "offline";
    offlineReason = "unavailable";
  } else if (layout === "loading" || !probe) {
    state = "loading";
    loadingReason = layout === "loading" ? "connecting" : "checking";
  } else if (probe.kind === "timeout") {
    state = "offline";
    offlineReason = "timeout";
  } else if (probe.kind === "unreachable") {
    state = "offline";
    offlineReason = "unreachable";
  } else if (probe.kind === "missing") {
    state = "not_installed";
  } else if (probe.kind === "snapshot" && probe.snapshot) {
    snapshot = probe.snapshot;
    state = snapshot.state;
  } else {
    state = "offline";
    offlineReason = "error";
    offlineError = typeof probe.error === "string" ? probe.error.trim() : (probe.error ?? "");
  }

  const isConfigured = isConfiguredHostState(state);
  const compat = snapshot?.compat ?? null;

  const capabilities = {
    canRetry: !isBusy && state === "offline" && (offlineReason === "timeout" || offlineReason === "error"),
    canInstall: !isBusy && state === "not_installed",
    canUpdate: !isBusy && (state === "incompatible" || isConfigured) && compat?.outdatedSide === "host",
    canCompleteSetup: !isBusy && state === "setup_incomplete" && Boolean(compat?.compatible),
    canToggle: !isBusy && isConfigured && Boolean(compat?.compatible),
    canCancel: !isBusy && isConfigured && Boolean(snapshot?.enabled) && Boolean(compat?.compatible),
    canRestartDaemon:
      !isBusy && isConfigured && Boolean(compat?.restartRequired) && Boolean(compat?.compatible),
  };

  return {
    target: resolvedTarget,
    key: resolvedTarget.key,
    machine: resolvedTarget.machine,
    label: resolvedTarget.label,
    isLocal: resolvedTarget.isLocal,
    layout,
    state,
    loadingReason,
    offlineReason,
    offlineError,
    snapshot,
    busy: busyState,
    actionError: errorMessage,
    manualCommand,
    capabilities,
  };
}

function toProbeRecord(gatewayResult) {
  if (!gatewayResult) return null;
  if (gatewayResult.ok && gatewayResult.snapshot) {
    return { kind: "snapshot", snapshot: gatewayResult.snapshot };
  }
  if (gatewayResult.kind === "missing") {
    return { kind: "missing", error: gatewayResult.error || "" };
  }
  if (gatewayResult.kind === "timeout") {
    return { kind: "timeout", error: gatewayResult.error || "" };
  }
  if (gatewayResult.kind === "unreachable") {
    return { kind: "unreachable", error: gatewayResult.error || "" };
  }
  return {
    kind: "error",
    code: typeof gatewayResult.code === "number" ? gatewayResult.code : null,
    error: gatewayResult.error || msg("offline.queryFailed"),
  };
}

export function createAutoResumeController(ports = {}) {
  const execPort = ports.exec;
  const readTextFilePort = typeof ports.readTextFile === "function" ? ports.readTextFile : null;
  const readAppHome = typeof ports.appHome === "function" ? ports.appHome : () => "";
  const readMachines = typeof ports.machines === "function" ? ports.machines : () => [];
  const readHome = typeof ports.home === "function" ? ports.home : () => "";
  const readProps = typeof ports.props === "function" ? ports.props : () => ({});
  const readPlatform =
    typeof ports.platform === "function"
      ? ports.platform
      : () => (typeof ports.platform === "string" ? ports.platform : "");
  const readWsl =
    typeof ports.wsl === "function"
      ? ports.wsl
      : () => (typeof ports.wsl === "string" ? ports.wsl.trim().length > 0 : Boolean(ports.wsl));
  const readNow = typeof ports.now === "function" ? ports.now : () => Date.now();
  const installerFn = typeof ports.installHost === "function" ? ports.installHost : installOrUpgradeHost;
  const modVersion = ports.modVersion || MOD_VERSION;
  const expectedBinaryVersion = ports.expectedBinaryVersion || EXPECTED_BINARY_VERSION;
  const repoSlug = ports.repoSlug || REPO_SLUG;

  const gateway = createHostCliGateway({
    exec: execPort,
    modVersion,
    expectedBinaryVersion,
  });

  const probeByKey = new Map();
  const busyByKey = new Map();
  const actionErrorByKey = new Map();
  const epochByKey = new Map();
  let epochSeq = 0;
  let machineList = [];
  let lastSyncedSignature = "";
  let refreshing = false;
  let lastRefreshAt = 0;
  let refreshGen = 0;

  function bumpEpoch(key) {
    const next = ++epochSeq;
    epochByKey.set(key, next);
    return next;
  }

  function activeKeySet() {
    return new Set(machineList.map((entry) => entry.target.key));
  }

  function isMutationCurrent(key, expectedEpoch) {
    return Boolean(findEntry(key)) && epochByKey.get(key) === expectedEpoch;
  }

  function pruneIfRemoved(key) {
    if (!findEntry(key)) {
      gateway.pruneHosts(activeKeySet());
    }
  }

  function syncMachinesInternal({ force = false } = {}) {
    const discovered = discoverMachines(readMachines());
    const nextSignature = computeMachineSignature(discovered);
    const changed = nextSignature !== lastSyncedSignature;
    if (!force && !changed && machineList.length > 0) {
      return { changed: false, entries: machineList };
    }

    const home = readHome();
    const props = readProps();
    const platform = readPlatform();
    const wsl = readWsl();

    machineList = discovered.map((m) => ({
      target: createHostTarget({
        machine: m.name,
        isLocal: m.name === null,
        platform,
        wsl,
        home,
        props,
      }),
      layout: m.layout,
    }));
    lastSyncedSignature = nextSignature;

    const activeKeys = activeKeySet();
    for (const key of activeKeys) {
      if (!epochByKey.has(key)) {
        epochByKey.set(key, ++epochSeq);
      }
    }
    for (const map of [probeByKey, busyByKey, actionErrorByKey, epochByKey]) {
      for (const key of map.keys()) {
        if (!activeKeys.has(key)) {
          map.delete(key);
        }
      }
    }
    gateway.pruneHosts(activeKeys);
    return { changed, entries: machineList };
  }

  function syncMachines() {
    return syncMachinesInternal({ force: false }).changed;
  }

  syncMachinesInternal({ force: true });

  function buildHostState(entry) {
    const key = entry.target.key;
    return deriveHostDomainState({
      target: entry.target,
      layout: entry.layout,
      probe: probeByKey.get(key) ?? null,
      busy: busyByKey.get(key) ?? null,
      actionError: actionErrorByKey.get(key) ?? null,
    });
  }

  function getState() {
    return {
      hosts: machineList.map((entry) => buildHostState(entry)),
      refreshing,
      lastRefreshAt,
    };
  }

  function findEntry(targetKey) {
    const clean = normalizeMachineKey(targetKey);
    return machineList.find((entry) => entry.target.key === clean) ?? null;
  }

  async function probeOne(entry, shouldCache = null) {
    if (entry.layout !== "ready") return null;
    const res = await gateway.status(entry.target, shouldCache ? { shouldCache } : undefined);
    return toProbeRecord(res);
  }

  async function applySnapshotOrReprobe(entry, key, snapshot, isCurrent) {
    if (snapshot) {
      probeByKey.set(key, { kind: "snapshot", snapshot });
      return true;
    }
    const fresh = await probeOne(entry, isCurrent);
    if (!isCurrent()) return false;
    if (fresh !== null) {
      probeByKey.set(key, fresh);
    }
    return true;
  }

  async function refresh({ onProgress } = {}) {
    const gen = ++refreshGen;
    refreshing = true;
    onProgress?.();

    try {
      const { entries: current } = syncMachinesInternal({ force: true });
      const epochsBefore = new Map(
        current.map((entry) => [entry.target.key, epochByKey.get(entry.target.key) ?? 0]),
      );
      const results = await Promise.all(
        current.map(async (entry) => {
          const key = entry.target.key;
          const expectedEpoch = epochsBefore.get(key);
          return {
            key,
            probe: await probeOne(
              entry,
              () =>
                gen === refreshGen &&
                Boolean(findEntry(key)) &&
                !busyByKey.has(key) &&
                epochByKey.get(key) === expectedEpoch,
            ),
          };
        }),
      );

      if (gen !== refreshGen) return getState();

      for (const { key, probe } of results) {
        if (!findEntry(key)) continue;
        if (busyByKey.has(key)) continue;
        if (epochByKey.get(key) !== epochsBefore.get(key)) continue;
        if (probe !== null) {
          probeByKey.set(key, probe);
        }
        actionErrorByKey.delete(key);
      }
      lastRefreshAt = readNow();
      return getState();
    } finally {
      gateway.pruneHosts(activeKeySet());
      if (gen === refreshGen) {
        refreshing = false;
        onProgress?.();
      }
    }
  }

  async function withHostMutation(
    targetKey,
    { canRun, resolveAction, busyDetail = "", onProgress, run },
  ) {
    const entry = findEntry(targetKey);
    if (!entry) return getState();
    const domain = buildHostState(entry);
    if (domain.busy || !canRun(domain)) return getState();

    const key = entry.target.key;
    const actionName = typeof resolveAction === "function" ? resolveAction(domain) : resolveAction;
    const myEpoch = bumpEpoch(key);
    const isCurrent = () => isMutationCurrent(key, myEpoch);
    const setBusyDetail = (detail) => {
      if (!isCurrent()) return;
      busyByKey.set(key, {
        action: actionName,
        detail: typeof detail === "string" ? detail.trim() : (detail ?? ""),
      });
      onProgress?.();
    };

    busyByKey.set(key, { action: actionName, detail: busyDetail });
    actionErrorByKey.delete(key);
    onProgress?.();

    try {
      await run({ entry, key, domain, actionName, isCurrent, setBusyDetail });
      return getState();
    } finally {
      if (isCurrent()) {
        bumpEpoch(key);
        busyByKey.delete(key);
      } else {
        pruneIfRemoved(key);
      }
      onProgress?.();
    }
  }

  async function retryHost(targetKey, { onProgress } = {}) {
    return withHostMutation(targetKey, {
      canRun: (domain) => domain.capabilities.canRetry,
      resolveAction: "retry",
      busyDetail: msg("panel.checking"),
      onProgress,
      run: async ({ entry, key, isCurrent }) => {
        const fresh = await probeOne(entry, isCurrent);
        if (!isCurrent()) return;
        if (fresh !== null) {
          probeByKey.set(key, fresh);
        }
        lastRefreshAt = readNow();
      },
    });
  }

  async function runHostMutation(
    targetKey,
    actionName,
    capabilityKey,
    invokeGateway,
    { busyDetail = "", onProgress } = {},
  ) {
    return withHostMutation(targetKey, {
      canRun: (domain) => domain.capabilities[capabilityKey],
      resolveAction: actionName,
      busyDetail,
      onProgress,
      run: async ({ entry, key, isCurrent }) => {
        const res = await invokeGateway(entry.target);
        if (!isCurrent()) return;
        if (!res.ok) {
          actionErrorByKey.set(key, {
            message:
              res.kind === "timeout"
                ? msg("error.commandTimedOut")
                : res.error || msg("error.commandFailed"),
            manualCommand: "",
          });
          return;
        }

        // Cross-seam full-status optimization: apply the parsed snapshot directly
        // with zero extra SSH round-trip whenever the daemon returned full status
        // fields; fall back to an immediate re-probe only for older partial binaries.
        if (await applySnapshotOrReprobe(entry, key, res.snapshot, isCurrent)) {
          lastRefreshAt = readNow();
        }
      },
    });
  }

  async function toggleHost(targetKey, nextEnabled, opts) {
    return runHostMutation(
      targetKey,
      "toggle",
      "canToggle",
      (target) => gateway.toggle(target, Boolean(nextEnabled)),
      opts,
    );
  }

  async function cancelIncident(targetKey, terminalId, opts) {
    return runHostMutation(
      targetKey,
      "cancel",
      "canCancel",
      (target) => gateway.cancel(target, terminalId),
      opts,
    );
  }

  async function completeSetup(targetKey, opts) {
    return runHostMutation(
      targetKey,
      "setup",
      "canCompleteSetup",
      (target) => gateway.install(target),
      {
        ...opts,
        busyDetail: msg("step.configuring"),
      },
    );
  }

  async function restartDaemon(targetKey, opts) {
    return runHostMutation(
      targetKey,
      "restart",
      "canRestartDaemon",
      (target) => gateway.daemonRestart(target),
      {
        ...opts,
        busyDetail: msg("step.restartingService"),
      },
    );
  }

  async function installHost(targetKey, { onProgress } = {}) {
    return withHostMutation(targetKey, {
      canRun: (domain) => domain.capabilities.canInstall || domain.capabilities.canUpdate,
      resolveAction: (domain) => (domain.capabilities.canInstall ? "install" : "update"),
      busyDetail: msg("step.checkingPlatform"),
      onProgress,
      run: async ({ entry, key, isCurrent, setBusyDetail }) => {
        try {
          const res = await installerFn({
            exec: execPort,
            readTextFile: readTextFilePort,
            appHome: readAppHome(),
            home: readHome(),
            props: readProps(),
            machine: entry.target.machine,
            localExecutable: gateway.getCachedExecutable(LOCAL_MACHINE_KEY),
            platform: readPlatform(),
            wsl: readWsl(),
            targetVersion: expectedBinaryVersion,
            repoSlug,
            onStep: setBusyDetail,
          });

          if (!isCurrent()) return;

          if (!res || res.ok !== true) {
            actionErrorByKey.set(key, {
              message: res?.error || msg("error.installFailed"),
              manualCommand:
                typeof res?.manualCommand === "string" ? res.manualCommand.trim() : "",
            });
            return;
          }

          actionErrorByKey.delete(key);
          if (res.executable) {
            gateway.setCachedExecutable(key, res.executable);
          }

          const inlineSnapshot = res.payload
            ? gateway.parseSnapshot(res.payload, {
                target: entry.target,
                executable: res.executable || "",
              })
            : null;
          if (await applySnapshotOrReprobe(entry, key, inlineSnapshot, isCurrent)) {
            lastRefreshAt = readNow();
          }
        } catch (err) {
          if (isCurrent()) {
            actionErrorByKey.set(key, {
              message:
                String(err?.message ?? err ?? "").trim() || msg("error.installFailedShort"),
              manualCommand: "",
            });
          }
        }
      },
    });
  }

  async function runHostAction(action, targetKey, opts) {
    switch (action) {
      case "install":
      case "update":
        return installHost(targetKey, opts);
      case "setup":
        return completeSetup(targetKey, opts);
      case "retry":
        return retryHost(targetKey, opts);
      case "restart":
        return restartDaemon(targetKey, opts);
      default:
        return getState();
    }
  }

  function clearActionError(targetKey) {
    const key = normalizeMachineKey(targetKey);
    actionErrorByKey.delete(key);
    return getState();
  }

  return {
    getState,
    syncMachines,
    refresh,
    runHostAction,
    retryHost,
    toggleHost,
    cancelIncident,
    completeSetup,
    restartDaemon,
    installHost,
    clearActionError,
  };
}
