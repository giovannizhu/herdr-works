// Deep Terminal Flows module for Account Manager (GPUI-free).
// Owns deterministic launch planning (`tab.new` / `space.new` for Account tabs,
// Sign-in Terminals, Magpie's terminal interface, and echo-off Set-key Terminals)
// and the shared 3-second / 5-minute watcher state machine covering both
// Sign-in Terminal and Set-key Terminal flows behind a compact port set.
// Zero gpui-kit / gpui-base / herdr imports.

import { DEFAULT_HARNESS, harnessMeta } from "./contract.js";
import { normalizeMachine } from "./machine-store.js";
import { createTranslator, msg } from "./i18n.js";

const DEFAULT_TR = createTranslator("en");
const DEFAULT_EXECUTABLE = "herdr-accounts";

export const TERMINAL_POLL_MS = 3_000;
export const TERMINAL_TIMEOUT_MS = 300_000;

// --- Pure launch planning ----------------------------------------------------

export function findSpaceForMachine(spaces, focused, machine) {
  const target = normalizeMachine(machine);
  const list = Array.isArray(spaces) ? spaces : [];
  const onMachine = list.filter((s) => s && normalizeMachine(s.machine) === target);
  if (onMachine.length === 0) return null;

  if (focused?.space) {
    const focusedMatch = onMachine.find((s) => s.id === focused.space);
    if (focusedMatch) return focusedMatch;
  }
  const activeMatch = onMachine.find((s) => s.active === true);
  return activeMatch ?? onMachine[0];
}

function resolveLaunchFolder(space, focused) {
  if (!space) return "";
  if (focused?.space === space.id && typeof focused.cwd === "string" && focused.cwd.length > 0) {
    return focused.cwd;
  }
  return typeof space.folder === "string" ? space.folder : "";
}

function buildLaunchPlan({ argv, machine, spaces, focused, name, focus }) {
  const target = normalizeMachine(machine);
  const space = findSpaceForMachine(spaces, focused, target);
  const folder = resolveLaunchFolder(space, focused);

  if (space) {
    const args = {
      space: space.id,
      folder,
      argv,
      focus: focus !== false,
    };
    if (name) args.name = name;
    return { command: "tab.new", args };
  }

  // Pass explicit machine: "" for Local so space.new never inherits a remote focused space.
  const args = {
    folder,
    machine: target ?? "",
    argv,
    focus: focus !== false,
  };
  if (name) args.name = name;
  return { command: "space.new", args };
}

export function planAccountTabLaunch({
  executable = DEFAULT_EXECUTABLE,
  harness = DEFAULT_HARNESS,
  accountId,
  machine = null,
  spaces = [],
  focused = null,
  name = null,
  focus = true,
}) {
  const bin = executable || DEFAULT_EXECUTABLE;
  const argv = [bin, "run", "--harness", harness || DEFAULT_HARNESS, String(accountId)];
  return buildLaunchPlan({ argv, machine, spaces, focused, name, focus });
}

// ADR 0007: `--no-browser` is driven purely by remote Machine status and the
// CLI `headless` output (never a platform heuristic).
function signInArgsForHarness({ harness, machine, headless = false }) {
  const meta = harnessMeta(harness);
  const args = [...meta.signInArgs];
  if (meta.signInNoBrowserFlag && (normalizeMachine(machine) !== null || Boolean(headless))) {
    args.push(meta.signInNoBrowserFlag);
  }
  return args;
}

export function planSignInLaunch({
  executable = DEFAULT_EXECUTABLE,
  harness = DEFAULT_HARNESS,
  accountId,
  machine = null,
  headless = false,
  spaces = [],
  focused = null,
  focus = true,
  tr = DEFAULT_TR,
}) {
  const bin = executable || DEFAULT_EXECUTABLE;
  const h = harness || DEFAULT_HARNESS;
  const id = String(accountId);
  const loginArgs = signInArgsForHarness({ harness: h, machine, headless });
  const argv = [bin, "run", "--harness", h, id, "--", ...loginArgs];
  return buildLaunchPlan({
    argv,
    machine,
    spaces,
    focused,
    name: tr("launch.signInTab", { id }),
    focus,
  });
}

// "Open in Magpie": Magpie's own terminal interface in a Herdr terminal on the
// Machine. Account Manager edits nothing in Magpie; the user does.
export function planMagpieInterfaceLaunch({ machine = null, spaces = [], focused = null, focus = true } = {}) {
  return buildLaunchPlan({ argv: ["magpie", "tui"], machine, spaces, focused, name: "Magpie", focus });
}

// Set-key Terminal (ADR 0004 Amendment): `endpoint set-key` prompts for
// the key with echo off, so the key goes from keyboard to herdr-accounts and
// never enters mod state, shared state, or argv.
export function planEndpointKeyLaunch({
  executable = DEFAULT_EXECUTABLE,
  harness = DEFAULT_HARNESS,
  accountId,
  machine = null,
  spaces = [],
  focused = null,
  focus = true,
  tr = DEFAULT_TR,
}) {
  const bin = executable || DEFAULT_EXECUTABLE;
  const id = String(accountId);
  const argv = [bin, "endpoint", "set-key", "--harness", harness || DEFAULT_HARNESS, id];
  return buildLaunchPlan({ argv, machine, spaces, focused, name: tr("launch.setKeyTab", { id }), focus });
}

// --- Shared 3-second / 5-minute terminal watcher state machine ---------------

function createTerminalWatcher({ timeoutNotice, check, now, isClosed, isVisible, setNotice }) {
  let state = null;
  let seq = 0;
  let inFlight = false;

  function start(fields) {
    const ts = now();
    seq += 1;
    state = { ...fields, startedAt: ts, lastPollAt: ts };
  }

  function clear() {
    seq += 1;
    state = null;
  }

  async function poll() {
    if (!state || isClosed()) return;
    const ts = now();
    if (ts - state.startedAt >= TERMINAL_TIMEOUT_MS) {
      const timedOutId = state.accountId;
      clear();
      setNotice({ level: "info", text: timeoutNotice(timedOutId) });
      return;
    }
    if (!isVisible() || inFlight || ts - state.lastPollAt < TERMINAL_POLL_MS) return;

    state = { ...state, lastPollAt: ts };
    const token = seq;
    const isCurrent = () => !isClosed() && state !== null && seq === token;
    const update = (patch) => {
      if (isCurrent()) state = { ...state, ...patch };
    };
    const complete = (notice) => {
      if (!isCurrent()) return false;
      clear();
      if (notice) setNotice(notice);
      return true;
    };

    inFlight = true;
    try {
      await check(state, { isCurrent, update, complete });
    } finally {
      inFlight = false;
    }
  }

  function pendingAccountId(machine, harness) {
    const target = normalizeMachine(machine);
    return state && state.machine === target && state.harness === harness ? state.accountId : null;
  }

  function snapshot() {
    return state ? { ...state } : null;
  }

  return {
    start,
    clear,
    poll,
    isActive: () => state !== null,
    pendingAccountId,
    snapshot,
  };
}

// --- Deep Terminal Flows factory ---------------------------------------------

export function createTerminalFlows({
  host,
  machineStore,
  getHarness = () => DEFAULT_HARNESS,
  getLocale = () => "en",
  isClosed = () => false,
  isVisible = () => true,
  setNotice = () => {},
} = {}) {
  const now = () => (typeof host?.now === "function" ? host.now() : Date.now());
  const launchContext = () => ({
    spaces: typeof host?.spaces === "function" ? host.spaces() : [],
    focused: typeof host?.focused === "function" ? host.focused() : null,
  });
  const runOnHost = (command, args) => {
    if (typeof host?.run === "function") host.run(command, args);
  };
  const findAccount = (machine, harness, accountId) =>
    machineStore.harnessStatus(machine, harness)?.accounts?.find((a) => a.id === accountId) ?? null;

  const signInWatcher = createTerminalWatcher({
    timeoutNotice: (account) => msg("notice.signInTimeout", { account }),
    now,
    isClosed,
    isVisible,
    setNotice,
    async check(entry, { isCurrent, update, complete }) {
      const refreshIdentity = harnessMeta(entry.harness).refreshIdentityOnSignInPoll;
      const st = await machineStore.refreshStatus({ machine: entry.machine, refreshIdentity });
      if (!isCurrent()) return;

      const acc = st?.status?.harnesses?.[entry.harness]?.accounts?.find((a) => a.id === entry.accountId);
      if (!acc) return;

      if (!entry.startedLoggedIn) {
        if (acc.loggedIn === true) {
          complete({ level: "success", text: msg("notice.signedIn", { account: entry.accountId }) });
          await machineStore.refreshQuota({
            machine: entry.machine,
            harness: entry.harness,
            account: entry.accountId,
            force: true,
          });
        }
        return;
      }

      // Re-signing into an auth_expired Account that already had loggedIn === true:
      // if credentials are cleared mid-flow, wait for a false -> true transition;
      // otherwise require quota recovery (ok / rate_limited) before clearing pending state.
      if (acc.loggedIn !== true) {
        update({ startedLoggedIn: false });
        return;
      }
      const qRes = await machineStore.refreshQuota({
        machine: entry.machine,
        harness: entry.harness,
        account: entry.accountId,
        force: true,
      });
      if (!isCurrent()) return;
      const qAcc = qRes?.quota?.harnesses?.[entry.harness]?.accounts?.find((a) => a.id === entry.accountId);
      if (qAcc && (qAcc.status === "ok" || qAcc.status === "rate_limited")) {
        complete({ level: "success", text: msg("notice.signedIn", { account: entry.accountId }) });
      }
    },
  });

  const setKeyWatcher = createTerminalWatcher({
    timeoutNotice: (account) => msg("notice.setKeyTimeout", { account }),
    now,
    isClosed,
    isVisible,
    setNotice,
    async check(entry, { isCurrent, complete }) {
      const st = await machineStore.refreshStatus({ machine: entry.machine });
      if (!isCurrent()) return;
      const acc = st?.status?.harnesses?.[entry.harness]?.accounts?.find((a) => a.id === entry.accountId);
      if (acc?.endpoint?.keyState === "stored") {
        complete({ level: "success", text: msg("notice.setKeyStored", { account: entry.accountId }) });
      }
    },
  });

  function launchAccountTab(accountId) {
    const machine = machineStore.selected();
    const { spaces, focused } = launchContext();
    const plan = planAccountTabLaunch({
      executable: machineStore.launchExecutable(machine),
      harness: getHarness(machine),
      accountId,
      machine,
      spaces,
      focused,
      focus: true,
    });
    runOnHost(plan.command, plan.args);
    return { ok: true, plan };
  }

  function launchMagpieInterface() {
    const { spaces, focused } = launchContext();
    const plan = planMagpieInterfaceLaunch({
      machine: machineStore.selected(),
      spaces,
      focused,
      focus: true,
    });
    runOnHost(plan.command, plan.args);
    return { ok: true, plan };
  }

  function startSignIn(accountId) {
    const machine = normalizeMachine(machineStore.selected());
    const harness = getHarness(machine);
    const { spaces, focused } = launchContext();
    const plan = planSignInLaunch({
      executable: machineStore.launchExecutable(machine),
      harness,
      accountId,
      machine,
      headless: machineStore.isHeadless(machine),
      spaces,
      focused,
      focus: true,
      tr: createTranslator(getLocale()),
    });
    runOnHost(plan.command, plan.args);
    const acc = findAccount(machine, harness, accountId);
    signInWatcher.start({
      machine,
      harness,
      accountId: String(accountId),
      startedLoggedIn: Boolean(acc?.loggedIn),
    });
    return { ok: true, plan };
  }

  // Opens a Set-key Terminal running `endpoint set-key`, which reads the key
  // from a hidden prompt. When the Account had no key yet, status is polled
  // until one is stored; a replacement cannot be observed (status never
  // reveals keys), so it is not watched.
  function startSetEndpointKey(accountId) {
    const machine = normalizeMachine(machineStore.selected());
    const harness = getHarness(machine);
    const { spaces, focused } = launchContext();
    const plan = planEndpointKeyLaunch({
      executable: machineStore.launchExecutable(machine),
      harness,
      accountId,
      machine,
      spaces,
      focused,
      focus: true,
      tr: createTranslator(getLocale()),
    });
    runOnHost(plan.command, plan.args);
    const acc = findAccount(machine, harness, accountId);
    if (acc?.endpoint?.keyState !== "stored") {
      setKeyWatcher.start({ machine, harness, accountId: String(accountId) });
    } else {
      setNotice({ level: "info", text: msg("notice.setKeyReplace", { account: accountId }) });
    }
    return { ok: true, plan };
  }

  async function poll() {
    await signInWatcher.poll();
    await setKeyWatcher.poll();
  }

  function hasActiveWatcher() {
    return signInWatcher.isActive() || setKeyWatcher.isActive();
  }

  function pendingAccountId(flow, machine, harness) {
    if (flow === "signIn") return signInWatcher.pendingAccountId(machine, harness);
    if (flow === "setKey") return setKeyWatcher.pendingAccountId(machine, harness);
    return null;
  }

  function snapshot() {
    return {
      signingIn: signInWatcher.snapshot(),
      settingKey: setKeyWatcher.snapshot(),
    };
  }

  function close() {
    signInWatcher.clear();
    setKeyWatcher.clear();
  }

  return {
    launchAccountTab,
    launchMagpieInterface,
    startSignIn,
    startSetEndpointKey,
    poll,
    hasActiveWatcher,
    pendingAccountId,
    snapshot,
    close,
  };
}
