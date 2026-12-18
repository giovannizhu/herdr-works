// Deep Machine Store module for Account Manager (GPUI-free).
// Privately owns per-Machine records, Machine selection/pinning, canonical
// Machine identity & option helpers, CLI executable path lookup and explicit
// invalidation, serialized `fresh` status refresh, Quota Snapshot merging /
// 4-minute TTL / 10-minute 429 backoff / parallel `--source` probing with
// older-CLI fallback, and diff-only cross-mod shared-bridge publication.
// Zero gpui-kit / gpui-base / herdr imports.

import {
  DEFAULT_HARNESS,
  executables,
  runAccountsCli,
  statusArgs,
  quotaArgs,
  parseStatusOutcome,
  parseQuotaOutcome,
} from "./contract.js";
import {
  QUOTA_SOURCE_ANTHROPIC,
  QUOTA_SOURCE_ANTIGRAVITY_CLI,
  QUOTA_SOURCE_MAGPIE,
  QUOTA_SOURCE_NONE,
} from "./provider-quota.js";
import { KIND_MAGPIE_LINK, harnessesHaveKind } from "./cards.js";
import { QUOTA_TTL_MS, MIN_RATE_LIMIT_BACKOFF_MS } from "./quota-format.js";
import { LOCAL_MACHINE_KEY, machineKey, createSharedBridge } from "./shared-bridge.js";
import { createTranslator } from "./i18n.js";

const DEFAULT_TR = createTranslator("en");

export { LOCAL_MACHINE_KEY, machineKey, QUOTA_TTL_MS };
export const STATUS_POLL_MS = 60_000;
export const RATE_LIMIT_BACKOFF_MS = MIN_RATE_LIMIT_BACKOFF_MS;

export function normalizeMachine(machine) {
  return typeof machine === "string" && machine.length > 0 ? machine : null;
}

export function resolveMachineOptions(hostMachines, tr = DEFAULT_TR) {
  const list = Array.isArray(hostMachines) ? hostMachines : [];
  const localEntry = list.find((m) => m && normalizeMachine(m.name) === null);
  const options = [
    {
      key: LOCAL_MACHINE_KEY,
      machine: null,
      label: tr("machine.local"),
      layout: localEntry?.layout || "ready",
    },
  ];
  const seen = new Set([LOCAL_MACHINE_KEY]);
  for (const m of list) {
    if (!m) continue;
    const name = normalizeMachine(m.name);
    if (!name || seen.has(name)) continue;
    seen.add(name);
    options.push({
      key: name,
      machine: name,
      label: name,
      layout: m.layout || "ready",
    });
  }
  return options;
}

export function resolveDefaultMachine(spaces, focused) {
  const list = Array.isArray(spaces) ? spaces : [];
  if (focused?.space) {
    const focusedSpace = list.find((s) => s && s.id === focused.space);
    if (focusedSpace) return normalizeMachine(focusedSpace.machine);
  }
  const activeSpace = list.find((s) => s && s.active === true);
  if (activeSpace) return normalizeMachine(activeSpace.machine);
  return null;
}

// --- Internal per-Machine quota bookkeeping (ADR 0004) -----------------------

function mergeQuotaAccounts(quotaByHarness, harnessId, accounts, fetchedAt, ts) {
  if (!quotaByHarness[harnessId]) {
    quotaByHarness[harnessId] = {};
  }
  const map = quotaByHarness[harnessId];

  for (const acc of accounts) {
    const prev = map[acc.id] ?? null;
    let lastValidWindows = prev?.lastValidWindows ?? [];
    let lastValidPlan = prev?.lastValidPlan ?? "";
    let lastValidBalance = prev?.lastValidBalance ?? null;
    let backoffUntil = prev?.backoffUntil ?? null;

    if (acc.status === "ok") {
      lastValidWindows = acc.windows;
      lastValidPlan = acc.plan || lastValidPlan;
      lastValidBalance = acc.balance ?? null;
      backoffUntil = null;
    } else if (acc.status === "rate_limited") {
      const retryMs = Math.max(Number(acc.retryAfterMs) || MIN_RATE_LIMIT_BACKOFF_MS, MIN_RATE_LIMIT_BACKOFF_MS);
      backoffUntil = ts + retryMs;
    } else if (acc.status === "unavailable" || acc.status === "unsupported") {
      lastValidWindows = [];
      lastValidBalance = null;
      backoffUntil = null;
    }
    // For "stale" and "error", preserve lastValidWindows & lastValidPlan untouched (F4).

    map[acc.id] = {
      id: acc.id,
      source: acc.source,
      provider: acc.provider ?? null,
      balance: acc.balance ?? null,
      lastValidBalance,
      status: acc.status,
      plan: acc.plan || lastValidPlan,
      windows: acc.windows,
      lastValidWindows,
      lastValidPlan,
      fetchedAt: fetchedAt || ts,
      retryAfterMs: acc.retryAfterMs,
      backoffUntil,
      errorCode: acc.errorCode,
    };
  }
}

function accountsEligibleForAutoQuota(quotaByHarness, harnessesMap, ts) {
  const eligible = [];
  let anyBackedOff = false;

  for (const [hId, harness] of Object.entries(harnessesMap ?? {})) {
    if (!harness) continue;
    const qMap = quotaByHarness[hId] ?? {};
    for (const acc of harness.accounts ?? []) {
      // An Account without sign-in (a Magpie Link) needs none to be read.
      const signedInOrNoSignIn = acc.loggedIn || !acc.capabilities?.canSignIn;
      if (!signedInOrNoSignIn || acc.status !== "ready" || !acc.capabilities?.canProbeQuota) continue;
      const entry = qMap[acc.id];
      if (entry && typeof entry.backoffUntil === "number" && ts < entry.backoffUntil) {
        anyBackedOff = true;
        continue;
      }
      eligible.push({ harness: hId, account: acc.id });
    }
  }
  return { eligible, anyBackedOff };
}

function createMachineState(machine) {
  return {
    machine,
    statusEnvelope: null,
    statusKind: "idle", // idle | loading | ok | missing | timed_out | unreachable | error
    statusError: null,
    lastStatusAt: 0,
    resolvedExecutable: null,
    quotaByHarness: {}, // { [harnessId]: { [accountId]: QuotaEntry } }
    suggestionByHarness: {}, // { [harnessId]: engine-named switch suggestion | null }
    quotaSourceFilter: true, // false once the engine rejects `quota --source`
    lastQuotaAt: 0,
    statusInFlight: false,
    quotaInFlight: false,
  };
}

// --- Deep Machine Store factory ----------------------------------------------

export function createMachineStore({
  host,
  now = () => (typeof host?.now === "function" ? host.now() : Date.now()),
  isClosed = () => false,
  isVisible = () => true,
  getPreferredHarness = () => DEFAULT_HARNESS,
  onSuggestion = null,
} = {}) {
  const bridge = createSharedBridge(host);
  let pinnedMachine; // undefined until explicitly pinned via pin()
  const machinesState = {};
  // Status reads in flight, by Machine key. Kept out of machinesState, which
  // the shared bridge reads.
  const statusRuns = new Map();

  function isChecking() {
    return Boolean(typeof host?.checking === "function" && host.checking());
  }

  function selected() {
    if (pinnedMachine !== undefined) return pinnedMachine;
    const spaces = typeof host?.spaces === "function" ? host.spaces() : [];
    const focused = typeof host?.focused === "function" ? host.focused() : null;
    return resolveDefaultMachine(spaces, focused);
  }

  function options(tr = DEFAULT_TR) {
    return resolveMachineOptions(typeof host?.machines === "function" ? host.machines() : [], tr);
  }

  function layout(machine = selected()) {
    const target = normalizeMachine(machine);
    const found = options().find((m) => m.machine === target);
    return found ? found.layout : "ready";
  }

  function ensure(machine) {
    const target = normalizeMachine(machine);
    const key = machineKey(target);
    if (!machinesState[key]) {
      machinesState[key] = createMachineState(target);
    }
    return machinesState[key];
  }

  function publishShared() {
    bridge.publish({
      selectedMachine: selected(),
      machinesState,
    });
  }

  function pin(machine) {
    pinnedMachine = normalizeMachine(machine);
    publishShared();
    return pinnedMachine;
  }

  function resolveHarness(machine = selected(), preferred = getPreferredHarness()) {
    const mState = ensure(machine);
    const harnessesMap = mState.statusEnvelope?.harnesses ?? {};
    if (preferred && harnessesMap[preferred]) return preferred;
    return Object.keys(harnessesMap)[0] || preferred || DEFAULT_HARNESS;
  }

  function harnessStatus(machine = selected(), harnessId = resolveHarness(machine)) {
    return ensure(machine).statusEnvelope?.harnesses?.[harnessId] ?? null;
  }

  function routingFor(machine = selected(), harnessId = resolveHarness(machine)) {
    return ensure(machine).statusEnvelope?.harnesses?.[harnessId]?.routing;
  }

  function suggestionFor(machine = selected(), harnessId = resolveHarness(machine)) {
    return ensure(machine).suggestionByHarness[harnessId] ?? null;
  }

  function isHeadless(machine = selected()) {
    const target = normalizeMachine(machine);
    const mState = ensure(target);
    if (typeof mState.statusEnvelope?.headless === "boolean") {
      return mState.statusEnvelope.headless;
    }
    return target !== null;
  }

  function installInfo(machine = selected()) {
    const mState = ensure(machine);
    return {
      statusKind: mState.statusKind,
      cliVersion: mState.statusEnvelope?.cliVersion || null,
      resolvedExecutable: mState.resolvedExecutable,
    };
  }

  function view(machine = selected(), preferredHarness = getPreferredHarness()) {
    const target = normalizeMachine(machine);
    const mState = ensure(target);
    const harnesses = mState.statusEnvelope?.harnesses ?? {};
    const harnessIds = Object.keys(harnesses);
    const activeHarnessId =
      preferredHarness && harnesses[preferredHarness]
        ? preferredHarness
        : harnessIds[0] || preferredHarness || DEFAULT_HARNESS;
    return {
      machine: target,
      key: machineKey(target),
      layout: layout(target),
      statusKind: mState.statusKind,
      statusError: mState.statusError,
      statusInFlight: mState.statusInFlight,
      quotaInFlight: mState.quotaInFlight,
      lastStatusAt: mState.lastStatusAt,
      lastQuotaAt: mState.lastQuotaAt,
      harnesses,
      harnessIds,
      activeHarnessId,
      activeHarness: harnesses[activeHarnessId] ?? null,
      quotaMap: mState.quotaByHarness[activeHarnessId] ?? {},
      suggestion: mState.suggestionByHarness[activeHarnessId] ?? null,
    };
  }

  // --- CLI execution & executable path cache ---------------------------------

  function candidatesFor(machine, { lookup = false } = {}) {
    const mState = ensure(machine);
    if (!lookup && mState.resolvedExecutable) {
      return [mState.resolvedExecutable];
    }
    const props = typeof host?.props === "function" ? host.props() : {};
    const home = typeof host?.home === "function" ? host.home() : "";
    return executables(props, home, machine);
  }

  async function execCli(machine, args, { lookup = false } = {}) {
    const target = normalizeMachine(machine);
    const execOpts = target ? { on: target } : {};
    const out = await runAccountsCli(host.exec, candidatesFor(target, { lookup }), args, execOpts);
    if (lookup && out.executable && !out.missing) {
      ensure(target).resolvedExecutable = out.executable;
    }
    return out;
  }

  function invalidateExecutable(machine = selected()) {
    ensure(machine).resolvedExecutable = null;
  }

  function launchExecutable(machine = selected()) {
    const mState = ensure(machine);
    const props = typeof host?.props === "function" ? host.props() : {};
    if (props?.executable) return props.executable;
    if (mState.resolvedExecutable && !mState.resolvedExecutable.startsWith("~/")) {
      return mState.resolvedExecutable;
    }
    return "herdr-accounts";
  }

  // --- Serialized status refresh & demand-gated quota probing ----------------

  function noteSuggestion(mState, harnessId, suggestion) {
    const value = suggestion ?? null;
    mState.suggestionByHarness[harnessId] = value;
    if (typeof onSuggestion === "function") {
      onSuggestion({
        machine: mState.machine,
        machineKey: machineKey(mState.machine),
        harness: harnessId,
        suggestion: value,
      });
    }
  }

  function applyQuota(mState, parsed) {
    for (const [hId, hq] of Object.entries(parsed.quota.harnesses)) {
      mergeQuotaAccounts(mState.quotaByHarness, hId, hq.accounts, parsed.quota.fetchedAt, now());
      noteSuggestion(mState, hId, hq.suggestion);
    }
  }

  // lookup: false reuses the executable a call just ran (after a mutation), so
  // a remote Machine skips a failed round-trip for a candidate not on PATH.
  // fresh: true waits out a read already in flight and reads again, because
  // that read may predate the mutation the caller just made.
  // refreshIdentity: true passes `--refresh-identity` so Sign-in Terminal
  // polling bypasses cached negative identity TTLs on the target Machine.
  async function refreshStatus({
    machine = selected(),
    harness = null,
    lookup = true,
    fresh = false,
    refreshIdentity = false,
    onProgress = null,
  } = {}) {
    if (isClosed() || isChecking()) return null;
    const target = normalizeMachine(machine);
    const mState = ensure(target);
    const currentLayout = layout(target);
    if (currentLayout === "loading") {
      mState.statusKind = "loading";
      onProgress?.();
      return null;
    }
    const key = machineKey(target);
    if (mState.statusInFlight) {
      if (!fresh) return null;
      while (mState.statusInFlight) await statusRuns.get(key);
      if (isClosed() || isChecking()) return null;
    }

    mState.statusInFlight = true;
    onProgress?.();
    const run = readStatus(target, mState, harness, lookup, refreshIdentity, onProgress).finally(() => {
      if (statusRuns.get(key) === run) statusRuns.delete(key);
    });
    statusRuns.set(key, run);
    return run;
  }

  async function readStatus(target, mState, harness, lookup, refreshIdentity, onProgress) {
    try {
      let out = await execCli(target, statusArgs(harness, { refreshIdentity }), { lookup });
      let parsed = parseStatusOutcome(out);
      if (!parsed.ok && refreshIdentity && parsed.error?.code === "invalid_argument") {
        // Older herdr-accounts engines predate `--refresh-identity`; fall back cleanly.
        out = await execCli(target, statusArgs(harness), { lookup });
        parsed = parseStatusOutcome(out);
      }
      mState.lastStatusAt = now();
      if (parsed.ok) {
        mState.statusEnvelope = parsed.status;
        mState.statusKind = "ok";
        mState.statusError = null;
        for (const [hId, h] of Object.entries(parsed.status.harnesses ?? {})) {
          noteSuggestion(mState, hId, h.suggestion);
        }
      } else {
        // Preserve mState.statusEnvelope so cached Accounts survive offline/timeout states.
        mState.statusKind = parsed.kind;
        mState.statusError = parsed.error;
      }
      publishShared();
      return parsed;
    } finally {
      mState.statusInFlight = false;
      onProgress?.();
    }
  }

  async function refreshQuota({
    machine = selected(),
    harness = null,
    account = null,
    force = false,
    onProgress = null,
  } = {}) {
    // ADR 0004: zero quota probes when closed, hidden, or checking().
    if (isClosed() || isChecking() || !isVisible()) return null;
    const target = normalizeMachine(machine);
    const mState = ensure(target);
    if (mState.quotaInFlight) return null;
    if (mState.statusKind !== "ok" || !mState.statusEnvelope) return null;

    const harnessesMap = mState.statusEnvelope.harnesses ?? {};
    const targetHarness = harness ?? resolveHarness(target);
    if (account && !harnessesMap[targetHarness]) return null;
    if (!account && Object.keys(harnessesMap).length === 0) return null;

    mState.quotaInFlight = true;
    onProgress?.();

    try {
      if (account) {
        const out = await execCli(target, quotaArgs({ harness: targetHarness, account }));
        const parsed = parseQuotaOutcome(out);
        if (parsed.ok) {
          applyQuota(mState, parsed);
          mState.lastQuotaAt = now();
          publishShared();
        }
        return parsed;
      }

      if (!force) {
        const { eligible, anyBackedOff } = accountsEligibleForAutoQuota(mState.quotaByHarness, harnessesMap, now());
        if (eligible.length === 0) {
          mState.lastQuotaAt = now();
          return null;
        }
        if (anyBackedOff) {
          // Exclude accounts in 10m 429 backoff while refreshing healthy siblings.
          let lastParsed = null;
          for (const item of eligible) {
            if (isClosed() || isChecking() || !isVisible()) break;
            const out = await execCli(target, quotaArgs({ harness: item.harness, account: item.account }));
            const parsed = parseQuotaOutcome(out);
            lastParsed = parsed;
            if (parsed.ok) {
              applyQuota(mState, parsed);
            }
          }
          mState.lastQuotaAt = now();
          publishShared();
          return lastParsed;
        }
      }

      const readAll = async (args) => {
        const parsed = parseQuotaOutcome(await execCli(target, args));
        if (parsed.ok) {
          applyQuota(mState, parsed);
          mState.lastQuotaAt = now();
          publishShared();
          onProgress?.();
        }
        return parsed;
      };
      if (!mState.quotaSourceFilter || !harnessesHaveKind(harnessesMap, KIND_MAGPIE_LINK)) {
        return await readAll(quotaArgs());
      }
      // Magpie takes seconds; subscription and Antigravity readings must not wait for it.
      const fastSources = [QUOTA_SOURCE_ANTHROPIC, QUOTA_SOURCE_NONE];
      if (harnessesMap.antigravity) fastSources.push(QUOTA_SOURCE_ANTIGRAVITY_CLI);
      const [fast, slow] = await Promise.all([
        readAll(quotaArgs({ sources: fastSources })),
        readAll(quotaArgs({ sources: [QUOTA_SOURCE_MAGPIE] })),
      ]);
      if (!fast.ok && fast.error?.code === "invalid_argument") {
        // An engine that predates `quota --source`.
        mState.quotaSourceFilter = false;
        return await readAll(quotaArgs());
      }
      return fast.ok ? slow : fast;
    } finally {
      mState.quotaInFlight = false;
      onProgress?.();
    }
  }

  async function pollIfDue({
    machine = selected(),
    autoQuota = true,
    statusPollMs = STATUS_POLL_MS,
    quotaTtlMs = QUOTA_TTL_MS,
    onProgress = null,
  } = {}) {
    if (isClosed() || isChecking() || !isVisible()) return;
    const target = normalizeMachine(machine);
    const currentLayout = layout(target);
    if (currentLayout === "loading" || currentLayout === "unavailable") return;

    const mState = ensure(target);
    const ts = now();
    if (!mState.statusInFlight && ts - mState.lastStatusAt >= statusPollMs) {
      await refreshStatus({ machine: target, onProgress });
    }
    if (
      !isClosed() &&
      !isChecking() &&
      isVisible() &&
      autoQuota &&
      mState.statusKind === "ok" &&
      !mState.quotaInFlight &&
      now() - mState.lastQuotaAt >= quotaTtlMs
    ) {
      await refreshQuota({ machine: target, force: false, onProgress });
    }
  }

  // Ensures a newly-selected Machine has status/quota hydrated when idle or stale.
  // Returns false when the Machine layout is `loading` or `unavailable`.
  async function ensureFresh({
    machine = selected(),
    autoQuota = true,
    statusPollMs = STATUS_POLL_MS,
    quotaTtlMs = QUOTA_TTL_MS,
    onProgress = null,
  } = {}) {
    const target = normalizeMachine(machine);
    const currentLayout = layout(target);
    if (currentLayout === "loading" || currentLayout === "unavailable") return false;

    const mState = ensure(target);
    if (mState.statusKind === "idle" || now() - mState.lastStatusAt >= statusPollMs) {
      const st = await refreshStatus({ machine: target, onProgress });
      if (st?.ok && autoQuota && now() - mState.lastQuotaAt >= quotaTtlMs) {
        await refreshQuota({ machine: target, force: false, onProgress });
      }
    }
    return true;
  }

  return {
    selected,
    pin,
    options,
    layout,
    resolveHarness,
    view,
    harnessStatus,
    routingFor,
    suggestionFor,
    isHeadless,
    installInfo,
    execCli,
    invalidateExecutable,
    launchExecutable,
    refreshStatus,
    refreshQuota,
    pollIfDue,
    ensureFresh,
  };
}
