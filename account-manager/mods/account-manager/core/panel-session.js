// Deep Panel Session module for Account Manager (GPUI-free).
// Owns panel orchestration, cold-start/check-safe lifecycle, unified async action
// runner with callback-scoped progress notifications, unified 3-second fast-poll
// reconciliation (Sign-in Terminal + Set-key Terminal), transient floating/modal
// UI state (Machine Selector menu, Link Override editor, API Endpoint Account
// form, armed two-step Remove confirmation, clipboard copy feedback), capture-
// dismiss guards, the authoritative 5-step Escape stack, and the unified
// view-model snapshot.
// Zero gpui-kit / gpui-base / herdr imports.

import {
  DEFAULT_HARNESS,
  validateProfileName,
  createArgs,
  syncArgs,
  useArgs,
  removeArgs,
  parseCreateOutcome,
  parseSyncOutcome,
  parseUseOutcome,
  parseRemoveOutcome,
} from "./contract.js";
import { createTerminalFlows, TERMINAL_POLL_MS, TERMINAL_TIMEOUT_MS } from "./terminal-flows.js";
import { QUOTA_TTL_MS, formatRelativeAge } from "./quota-format.js";
import {
  STATUS_POLL_MS,
  RATE_LIMIT_BACKOFF_MS,
  machineKey,
  createMachineStore,
} from "./machine-store.js";
import { projectHarnessCards, liveSessionCountOf } from "./cards.js";
import { createMagpieLinks, orphanAsAccount } from "./magpie-link.js";
import { createRouting } from "./routing.js";
import { restoreNativeSettings as runRestoreNativeSettings } from "./native-override.js";
import { createInstallActions } from "./install-actions.js";
import { ENDPOINT_EFFORTS, emptyEndpointDraft, draftFromAccount, saveEndpoint as runSaveEndpoint } from "./endpoint.js";
import { TIERS } from "./tiers.js";
import { formatSyncNotice } from "./sync-notice.js";
import { projectSuggestion } from "./switch-suggestion.js";
import { createSettingsStore, createDismissalsStore } from "./persistence.js";
import { COPY_FEEDBACK_MS, resolvePanelShell } from "./view-helpers.js";
import { createTranslator, msg } from "./i18n.js";

const DEFAULT_TR = createTranslator("en");
const NOOP = () => {};

export { QUOTA_TTL_MS, STATUS_POLL_MS, RATE_LIMIT_BACKOFF_MS, COPY_FEEDBACK_MS };
export { TERMINAL_POLL_MS, TERMINAL_TIMEOUT_MS } from "./terminal-flows.js";

export const TICK_MS = 5_000;
export const FAST_POLL_MS = TERMINAL_POLL_MS;
export const CONFIRM_REMOVE_MS = 3_500;

// Text fields backed by host input states for the API Endpoint form, in tab order.
export const ENDPOINT_TEXT_FIELDS = Object.freeze([
  "id",
  "displayName",
  "baseUrl",
  ...TIERS.map((t) => `model.${t.key}`),
  "keyEnv",
]);

export const ENDPOINT_FORM_CREATE_ANCHOR = "am-endpoint-new";

function safeCancel(task) {
  try {
    task?.cancel?.();
  } catch {}
}

function safeRelease(handle) {
  try {
    handle?.release?.();
  } catch {}
}

function isCx(value) {
  return Boolean(
    value &&
      typeof value === "object" &&
      (typeof value.spawn === "function" ||
        typeof value.notify === "function" ||
        typeof value.timer?.after === "function"),
  );
}

function readEndpointField(draft, field) {
  if (field.startsWith("model.")) return draft.models[field.slice(6)] ?? "";
  return draft[field] ?? "";
}

function writeEndpointField(draft, field, value) {
  if (field.startsWith("model.")) draft.models[field.slice(6)] = value;
  else draft[field] = value;
}

function createCaptureDismissGuard() {
  const closedInCapture = new Set();
  const resetTasks = new Map();

  return {
    consume(surface) {
      if (!closedInCapture.has(surface)) return false;
      closedInCapture.delete(surface);
      return true;
    },
    mark(surface, cx) {
      closedInCapture.add(surface);
      safeCancel(resetTasks.get(surface));
      const task =
        cx?.timer?.after?.(0, () => {
          resetTasks.delete(surface);
          closedInCapture.delete(surface);
        }) ?? null;
      if (task) resetTasks.set(surface, task);
    },
    clear(surface) {
      closedInCapture.delete(surface);
      safeCancel(resetTasks.get(surface));
      resetTasks.delete(surface);
    },
    close() {
      for (const task of resetTasks.values()) safeCancel(task);
      resetTasks.clear();
      closedInCapture.clear();
    },
  };
}

export function createPanelSession(host, options = {}) {
  const getLocale =
    typeof options.getLocale === "function"
      ? options.getLocale
      : typeof host?.getLocale === "function"
        ? host.getLocale
        : () => "en";
  const profileInput = options.profileInput ?? host?.profileInput ?? null;
  const rootFocus = options.rootFocus ?? host?.rootFocus ?? null;
  const machineMenuFocus = options.machineMenuFocus ?? host?.machineMenuFocus ?? null;
  const endpointFormFocus = options.endpointFormFocus ?? host?.endpointFormFocus ?? null;
  const linkEditorFocus = options.linkEditorFocus ?? host?.linkEditorFocus ?? null;
  const scrollHandle = options.scrollHandle ?? host?.scrollHandle ?? null;
  const endpointInputs = options.endpointInputs ?? host?.endpointInputs ?? {};

  function focusRoot() {
    try {
      rootFocus?.focus?.();
    } catch {}
  }

  function focusFirstEndpointInput(mode) {
    const firstField = mode === "edit" ? "displayName" : "id";
    const input = endpointInputs?.[firstField];
    if (typeof input?.focus === "function") {
      try {
        input.focus();
        return true;
      } catch {}
    }
    focusRoot();
    return false;
  }

  const captureDismiss = createCaptureDismissGuard();

  // Session lifecycle & orchestration state (single source of truth).
  let closed = false;
  let liveRuntimeStarted = false;
  let tab = "accounts"; // accounts | routing
  let selectedHarness = DEFAULT_HARNESS;
  let busy = null;
  let notice = null;
  let removeConfirm = null; // { machine, harness, accountId, armedAt, expiresAt }

  // Transient panel UI state (unified into getSnapshot().ui).
  let machineMenuOpen = false;
  let profileInputFocused = false;
  let copiedId = null;
  let installManualOpen = false;
  let endpointFormSession = null; // { mode, accountId, original, effort, keySource, errors, submitting }

  // Owned GPUI task & timer handles (released synchronously on close()).
  let startTask = null;
  let mainTickTask = null;
  let commandLoopTask = null;
  let fastPollTask = null;
  let removeDisarmTask = null;
  let copyClearTask = null;

  const now = () => (typeof host?.now === "function" ? host.now() : Date.now());
  const isClosed = () => closed;
  const isLiveRuntimeStarted = () => liveRuntimeStarted;

  function notify(cx) {
    if (!closed) cx?.notify?.();
  }

  const settingsStore = createSettingsStore({ host, isClosed });
  const dismissalsStore = createDismissalsStore({ host, isClosed, now });
  const autoQuotaOn = () => settingsStore.get().autoQuota !== false;

  function isVisible() {
    const w = typeof host?.window === "function" ? host.window() : null;
    return Boolean(w && w.visible !== false);
  }

  const machineStore = createMachineStore({
    host,
    now,
    isClosed,
    isVisible,
    getPreferredHarness: () => selectedHarness,
    onSuggestion: ({ machineKey: key, harness, suggestion }) => {
      dismissalsStore.release({ machine: key, harness, suggestion });
    },
  });

  const resolveActiveHarnessId = (machine = machineStore.selected()) =>
    machineStore.resolveHarness(machine, selectedHarness);

  async function runRefreshAll({ machine = machineStore.selected(), onProgress = null } = {}) {
    if (closed) return;
    const st = await machineStore.refreshStatus({ machine, onProgress });
    if (st?.ok) {
      await machineStore.refreshQuota({ machine, force: true, onProgress });
      await routingDomain.sync({ machine, force: true, onProgress });
    }
  }

  async function runCliMutation(
    busyTag,
    args,
    parseOutcome,
    buildNotice,
    { machine = machineStore.selected(), onProgress = null } = {},
  ) {
    const progress = () => {
      if (!closed && typeof onProgress === "function") onProgress();
    };
    busy = busyTag;
    notice = null;
    progress();
    try {
      const out = await machineStore.execCli(machine, args);
      const parsed = parseOutcome(out);
      if (!parsed.ok) {
        notice = { level: "error", text: parsed.error.message };
        return parsed;
      }
      notice = buildNotice(parsed);
      progress();
      await machineStore.refreshStatus({ machine, lookup: false, fresh: true, onProgress });
      return parsed;
    } finally {
      busy = null;
    }
  }

  function findAccount(machine, accountId) {
    const hId = resolveActiveHarnessId(machine);
    const h = machineStore.harnessStatus(machine, hId);
    return h?.accounts?.find((a) => a.id === accountId) ?? orphanAsAccount(h?.magpie, accountId);
  }

  const magpieLinks = createMagpieLinks({
    runCliMutation,
    execCli: machineStore.execCli,
    getSelectedMachine: machineStore.selected,
    getHarness: () => resolveActiveHarnessId(),
  });

  const setNotice = (next) => {
    notice = next;
  };

  const terminalFlows = createTerminalFlows({
    host,
    machineStore,
    getHarness: (machine) => resolveActiveHarnessId(machine),
    getLocale,
    isClosed,
    isVisible,
    setNotice,
  });

  const installActions = createInstallActions({
    host,
    setNotice,
    isClosed,
    getSelectedMachine: machineStore.selected,
    getMachineInfo: machineStore.installInfo,
    invalidateExecutable: machineStore.invalidateExecutable,
    refreshAll: runRefreshAll,
  });
  const routingDomain = createRouting({
    isClosed,
    execCli: machineStore.execCli,
    runCliMutation,
    refreshStatus: machineStore.refreshStatus,
    getTab: () => tab,
    getSelectedMachine: machineStore.selected,
    getHarness: (machine) => resolveActiveHarnessId(machine),
    routingFor: (machine, harnessId = resolveActiveHarnessId(machine)) =>
      machineStore.routingFor(machine, harnessId),
    isMachineReady: (machine) => {
      const currentLayout = machineStore.layout(machine);
      return currentLayout !== "loading" && currentLayout !== "unavailable";
    },
  });

  // --- Unified 3s fast-poll reconciliation & async action runner -------------

  function hasActiveFastPollWatcher() {
    return terminalFlows.hasActiveWatcher();
  }

  function stopFastPoll() {
    safeCancel(fastPollTask);
    fastPollTask = null;
  }

  function reconcileFastPoll(cx) {
    if (closed || !hasActiveFastPollWatcher()) {
      stopFastPoll();
      return;
    }
    if (fastPollTask || typeof cx?.timer?.every !== "function") return;
    fastPollTask = cx.timer.every(FAST_POLL_MS, (tickCx) => {
      if (closed || !hasActiveFastPollWatcher()) {
        stopFastPoll();
        return;
      }
      runAsync(tickCx, (onProgress) => tick({ onProgress }));
    });
  }

  // Runs async work under callback-scoped `cx` (when provided) with progress
  // repaints, automatic fast-poll reconciliation, and final notification; or as
  // a plain Promise when invoked directly without `cx`.
  function runAsync(cx, work) {
    if (isCx(cx) && typeof cx.spawn === "function") {
      return cx.spawn(async (spawnCx) => {
        const onProgress = () => notify(spawnCx);
        try {
          return await work(onProgress, spawnCx);
        } finally {
          reconcileFastPoll(spawnCx);
          notify(spawnCx);
        }
      });
    }
    return Promise.resolve().then(() => work(NOOP, null));
  }

  function clearRemoveConfirm() {
    safeCancel(removeDisarmTask);
    removeDisarmTask = null;
    removeConfirm = null;
  }

  function dismissLinkEditor() {
    magpieLinks.actions.closeLinkEditor();
    captureDismiss.clear("linkEditor");
  }

  // --- Startup, periodic tick & live runtime ---------------------------------

  async function start({ onProgress = null } = {}) {
    if (closed) return;
    await Promise.all([settingsStore.hydrate(), dismissalsStore.hydrate()]);
    if (closed) return;
    const machine = machineStore.selected();
    const st = await machineStore.refreshStatus({ machine, onProgress });
    if (closed) return;
    if (st?.ok) {
      if (isVisible() && autoQuotaOn()) {
        await machineStore.refreshQuota({ machine, force: false, onProgress });
      }
      await routingDomain.sync({ machine, onProgress });
    }
  }

  async function tick({ onProgress = null } = {}) {
    if (closed) return;
    const ts = now();

    // Auto-disarm Remove? after 3.5s regardless of visibility.
    if (removeConfirm && ts >= removeConfirm.expiresAt) {
      clearRemoveConfirm();
    }

    // Check Sign-in & Set-key Terminal timeouts even if hidden; poll status only while visible.
    await terminalFlows.poll();

    if (!isVisible()) return;

    const machine = machineStore.selected();
    await machineStore.pollIfDue({ machine, autoQuota: autoQuotaOn(), onProgress });
    await routingDomain.sync({ machine, onProgress });
  }

  function startLiveRuntime(cx) {
    if (liveRuntimeStarted || closed) return false;
    if (host?.checking?.() || !host?.window?.()) return false;
    liveRuntimeStarted = true;

    if (resolvePanelShell(host?.props?.()).escapeOverlayId) {
      focusRoot();
    }

    startTask = runAsync(cx, (onProgress) => start({ onProgress }));

    mainTickTask = cx.timer.every(TICK_MS, (tickCx) => {
      if (closed) return;
      runAsync(tickCx, (onProgress) => tick({ onProgress }));
    });

    if (typeof host?.nextCommand === "function") {
      commandLoopTask = cx.spawn(async (cmdCx) => {
        for (;;) {
          const cmd = await host.nextCommand();
          if (closed) return;
          if (cmd === "refresh") {
            machineMenuOpen = false;
            await runRefreshAll({ onProgress: () => notify(cmdCx) });
          } else if (cmd === "routing") {
            machineMenuOpen = false;
            await selectTab("routing");
          }
          reconcileFastPoll(cmdCx);
          notify(cmdCx);
        }
      });
    }

    return true;
  }

  // --- Navigation, Machine & Refresh actions ---------------------------------

  function syncRouting(cx = null, opts = {}) {
    if (tab !== "routing") return Promise.resolve(null);
    return runAsync(cx, (onProgress) => routingDomain.sync({ ...opts, onProgress }));
  }

  function selectTab(nextTab, cx = null) {
    if (nextTab !== "accounts" && nextTab !== "routing") return Promise.resolve(null);
    machineMenuOpen = false;
    dismissLinkEditor();
    tab = nextTab;
    notify(cx);
    return syncRouting(cx, { refresh: true });
  }

  function selectHarness(harnessId, cx = null) {
    if (!harnessId) return Promise.resolve(null);
    selectedHarness = String(harnessId);
    clearRemoveConfirm();
    dismissLinkEditor();
    notify(cx);
    return syncRouting(cx, { refresh: true });
  }

  function toggleMachineMenu(cx = null) {
    if (captureDismiss.consume("machineMenu")) return;
    machineMenuOpen = !machineMenuOpen;
    if (machineMenuOpen) focusRoot();
    notify(cx);
  }

  function closeMachineMenu(cx = null, { fromCapture = false } = {}) {
    if (!machineMenuOpen) return;
    machineMenuOpen = false;
    if (fromCapture) captureDismiss.mark("machineMenu", cx);
    else focusRoot();
    notify(cx);
  }

  function selectMachine(machine, cx = null) {
    machineMenuOpen = false;
    captureDismiss.clear("machineMenu");
    dismissLinkEditor();
    focusRoot();
    const target = machineStore.pin(machine);
    clearRemoveConfirm();
    notice = null;
    notify(cx);

    return runAsync(cx, async (onProgress) => {
      const available = await machineStore.ensureFresh({
        machine: target,
        autoQuota: autoQuotaOn(),
        onProgress,
      });
      if (!available) return;
      await routingDomain.sync({ machine: target, onProgress });
    });
  }

  function refreshAll(cxOrOpts = null) {
    if (isCx(cxOrOpts)) {
      machineMenuOpen = false;
      return runAsync(cxOrOpts, (onProgress) => runRefreshAll({ onProgress }));
    }
    return runRefreshAll(cxOrOpts ?? {});
  }

  function retryQuota(accountId, cx = null) {
    return runAsync(cx, (onProgress) => machineStore.refreshQuota({ account: accountId, force: true, onProgress }));
  }

  function installCli(cx = null) {
    machineMenuOpen = false;
    return runAsync(cx, (onProgress) => installActions.actions.installCli({ onProgress }));
  }

  function toggleInstallManual(cx = null) {
    installManualOpen = !installManualOpen;
    notify(cx);
  }

  // --- Account & Routing actions ---------------------------------------------

  async function runCreateProfile(rawName, { onProgress = null } = {}) {
    const check = validateProfileName(rawName);
    if (!check.ok) {
      notice = { level: "error", text: check.message };
      return { ok: false, error: check };
    }
    return runCliMutation(
      "create",
      createArgs(check.name, resolveActiveHarnessId()),
      parseCreateOutcome,
      (parsed) => ({ level: "success", text: msg("notice.profileCreated", { account: parsed.result.account }) }),
      { onProgress },
    );
  }

  function createProfile(rawName, cx = null) {
    return runAsync(cx, (onProgress) => runCreateProfile(rawName, { onProgress }));
  }

  function submitCreateProfile(cx = null) {
    return runAsync(cx, async (onProgress) => {
      const raw = profileInput ? String(profileInput.value() ?? "") : "";
      const res = await runCreateProfile(raw, { onProgress });
      if (!closed && res?.ok && profileInput) {
        profileInput.set_value("");
      }
      return res;
    });
  }

  function runSyncProfile(accountId, { onProgress = null } = {}) {
    const hId = resolveActiveHarnessId();
    return runCliMutation(
      "sync",
      syncArgs({ harness: hId, account: accountId }),
      parseSyncOutcome,
      (parsed) => formatSyncNotice(parsed.results, { harness: hId }),
      { onProgress },
    );
  }

  function syncProfile(accountId, cxOrOpts = null) {
    if (isCx(cxOrOpts)) {
      return runAsync(cxOrOpts, (onProgress) => runSyncProfile(accountId, { onProgress }));
    }
    return runSyncProfile(accountId, cxOrOpts ?? {});
  }

  function syncAll(cxOrOpts = null) {
    return syncProfile(null, cxOrOpts);
  }

  function useAccount(accountId, cx = null) {
    return runAsync(cx, (onProgress) =>
      runCliMutation(
        "use",
        useArgs(accountId, resolveActiveHarnessId()),
        parseUseOutcome,
        (parsed) => ({ level: "success", text: msg("notice.activeAccountSet", { account: parsed.result.activeAccount }) }),
        { onProgress },
      ),
    );
  }

  function dismissSuggestion(cx = null) {
    return runAsync(cx, async () => {
      await dismissalsStore.hydrate();
      const machine = machineStore.selected();
      const harnessId = resolveActiveHarnessId(machine);
      const suggestion = machineStore.suggestionFor(machine, harnessId);
      if (!suggestion) return false;
      return dismissalsStore.add({ machine: machineKey(machine), harness: harnessId, suggestion });
    });
  }

  // F6: Refuse to arm Remove while Live Sessions exist or capability is false.
  function armRemove(accountId, cx = null) {
    const machine = machineStore.selected();
    const hId = resolveActiveHarnessId(machine);
    const acc = findAccount(machine, accountId);
    if (!acc || !acc.capabilities?.canRemove) return false;
    if (liveSessionCountOf(acc) > 0) return false;
    const ts = now();
    safeCancel(removeDisarmTask);
    removeConfirm = {
      machine,
      harness: hId,
      accountId: acc.id,
      armedAt: ts,
      expiresAt: ts + CONFIRM_REMOVE_MS,
    };
    if (typeof cx?.timer?.after === "function") {
      removeDisarmTask = cx.timer.after(CONFIRM_REMOVE_MS, (timerCx) => {
        removeDisarmTask = null;
        if (closed) return;
        removeConfirm = null;
        notify(timerCx);
      });
    }
    notify(cx);
    return true;
  }

  function disarmRemove(cx = null) {
    const hadConfirm = Boolean(removeConfirm || removeDisarmTask);
    clearRemoveConfirm();
    if (hadConfirm || cx) notify(cx);
  }

  function confirmRemove(accountId, cx = null) {
    safeCancel(removeDisarmTask);
    removeDisarmTask = null;
    return runAsync(cx, async (onProgress) => {
      const machine = machineStore.selected();
      const hId = resolveActiveHarnessId(machine);
      const ts = now();
      if (
        !removeConfirm ||
        removeConfirm.accountId !== accountId ||
        removeConfirm.machine !== machine ||
        removeConfirm.harness !== hId
      ) {
        return { ok: false, error: { code: "not_armed", message: msg("remove.notArmed") } };
      }
      if (ts >= removeConfirm.expiresAt) {
        removeConfirm = null;
        return { ok: false, error: { code: "expired", message: msg("remove.expired") } };
      }
      const acc = findAccount(machine, accountId);
      if (!acc || liveSessionCountOf(acc) > 0) {
        removeConfirm = null;
        return { ok: false, error: { code: "profile_in_use", message: msg("remove.inUse") } };
      }

      removeConfirm = null;
      // NEVER passes --force (F6 safety invariant).
      return runCliMutation(
        "remove",
        removeArgs(accountId, { harness: hId }),
        parseRemoveOutcome,
        (parsed) => ({ level: "success", text: msg("notice.profileRemoved", { account: parsed.result.removed }) }),
        { machine, onProgress },
      );
    });
  }

  function launchNewTab(accountId, cx = null) {
    const res = terminalFlows.launchAccountTab(accountId);
    notify(cx);
    return res;
  }

  function startSignIn(accountId, cx = null) {
    const res = terminalFlows.startSignIn(accountId);
    reconcileFastPoll(cx);
    notify(cx);
    return res;
  }

  function startSetEndpointKey(accountId, cx = null) {
    const res = terminalFlows.startSetEndpointKey(accountId);
    reconcileFastPoll(cx);
    notify(cx);
    return res;
  }

  function setAutoQuota(enabled, cx = null) {
    return runAsync(cx, () => settingsStore.setAutoQuota(enabled));
  }

  function installShim(cx = null) {
    return runAsync(cx, (onProgress) => routingDomain.actions.installShim({ onProgress }));
  }

  function uninstallShim(cx = null) {
    return runAsync(cx, (onProgress) => routingDomain.actions.uninstallShim({ onProgress }));
  }

  function enableShellHook(cx = null) {
    return runAsync(cx, (onProgress) => routingDomain.actions.enableShellHook({ onProgress }));
  }

  function upgradeShellHook(cx = null) {
    return runAsync(cx, (onProgress) => routingDomain.actions.upgradeShellHook({ onProgress }));
  }

  function disableShellHook(cx = null) {
    return runAsync(cx, (onProgress) => routingDomain.actions.disableShellHook({ onProgress }));
  }

  function restoreNativeSettings(cx = null) {
    return runAsync(cx, (onProgress) =>
      runRestoreNativeSettings({ runCliMutation, harness: resolveActiveHarnessId(), onProgress }),
    );
  }

  function dismissNotice(cx = null) {
    notice = null;
    notify(cx);
  }

  // --- Magpie Link actions & editor ------------------------------------------

  function toggleHiddenLinks(cx = null) {
    magpieLinks.actions.toggleHiddenLinks();
    notify(cx);
  }

  function hideLink(accountId, cx = null) {
    return runAsync(cx, (onProgress) => magpieLinks.actions.hideLink(accountId, { onProgress }));
  }

  function unhideLink(accountId, cx = null) {
    return runAsync(cx, (onProgress) => magpieLinks.actions.unhideLink(accountId, { onProgress }));
  }

  function setLinkOverride(accountId, tier, model, cx = null) {
    return runAsync(cx, (onProgress) => magpieLinks.actions.setLinkOverride(accountId, tier, model, { onProgress }));
  }

  function clearLinkOverride(accountId, tier = null, cx = null) {
    return runAsync(cx, (onProgress) => magpieLinks.actions.clearLinkOverride(accountId, tier, { onProgress }));
  }

  function openLinkEditor(accountId, cx = null) {
    machineMenuOpen = false;
    focusRoot();
    notify(cx);
    return runAsync(cx, (onProgress) => magpieLinks.actions.openLinkEditor(accountId, { onProgress }));
  }

  function toggleLinkEditor(accountId, cx = null) {
    if (captureDismiss.consume("linkEditor")) return;
    if (getSnapshot().magpie?.editor?.accountId === accountId) {
      closeLinkEditor(cx);
      return;
    }
    openLinkEditor(accountId, cx);
  }

  function selectLinkEditorTier(tier, cx = null) {
    magpieLinks.actions.selectLinkEditorTier(tier);
    notify(cx);
  }

  function closeLinkEditor(cx = null, { fromCapture = false } = {}) {
    if (!magpieLinks.actions.closeLinkEditor()) return false;
    if (fromCapture) captureDismiss.mark("linkEditor", cx);
    else focusRoot();
    notify(cx);
    return true;
  }

  function pickLinkEditorModel(model, cx = null) {
    return runAsync(cx, (onProgress) => magpieLinks.actions.pickLinkEditorModel(model, { onProgress }));
  }

  function resetLinkEditorTier(cx = null) {
    return runAsync(cx, (onProgress) => magpieLinks.actions.resetLinkEditorTier({ onProgress }));
  }

  function resetLinkEditorAll(cx = null) {
    return runAsync(cx, (onProgress) => magpieLinks.actions.resetLinkEditorAll({ onProgress }));
  }

  function openInMagpie(cx = null) {
    const res = terminalFlows.launchMagpieInterface();
    notify(cx);
    return res;
  }

  // --- API Endpoint Account form session -------------------------------------

  function fillEndpointInputs(draft) {
    for (const field of ENDPOINT_TEXT_FIELDS) {
      try {
        endpointInputs[field]?.set_value?.(readEndpointField(draft, field));
      } catch {}
    }
  }

  function currentEndpointDraft() {
    const draft = emptyEndpointDraft();
    for (const field of ENDPOINT_TEXT_FIELDS) {
      let v = "";
      try {
        v = String(endpointInputs[field]?.value?.() ?? "");
      } catch {}
      writeEndpointField(draft, field, v);
    }
    if (endpointFormSession) {
      draft.effort = endpointFormSession.effort;
      draft.keySource = endpointFormSession.keySource;
      if (endpointFormSession.mode === "edit") draft.id = endpointFormSession.accountId;
    }
    return draft;
  }

  function getEndpointFormState() {
    if (!endpointFormSession) return { open: false, anchorId: null };
    const anchorId =
      endpointFormSession.mode === "edit"
        ? `am-endpoint-edit-${endpointFormSession.accountId}`
        : ENDPOINT_FORM_CREATE_ANCHOR;
    return {
      open: true,
      anchorId,
      mode: endpointFormSession.mode,
      accountId: endpointFormSession.accountId,
      effort: endpointFormSession.effort,
      keySource: endpointFormSession.keySource,
      errors: { ...endpointFormSession.errors },
      submitting: endpointFormSession.submitting,
    };
  }

  function openEndpointForm(mode, card = null, cx = null) {
    machineMenuOpen = false;
    dismissLinkEditor();
    const original = mode === "edit" && card ? draftFromAccount(card) : null;
    const draft = original ?? emptyEndpointDraft();
    endpointFormSession = {
      mode: original ? "edit" : "create",
      accountId: original ? original.id : null,
      original,
      effort: draft.effort,
      keySource: draft.keySource,
      errors: {},
      submitting: false,
    };
    fillEndpointInputs(draft);
    focusFirstEndpointInput(endpointFormSession.mode);
    notify(cx);
    return endpointFormSession;
  }

  function closeEndpointForm(cx = null) {
    endpointFormSession = null;
    focusRoot();
    notify(cx);
  }

  function setEndpointEffort(effort, cx = null) {
    if (endpointFormSession && ENDPOINT_EFFORTS.includes(effort)) {
      endpointFormSession.effort = effort;
      notify(cx);
    }
  }

  function setEndpointKeySource(source, cx = null) {
    if (endpointFormSession && (source === "stored" || source === "env")) {
      endpointFormSession.keySource = source;
      delete endpointFormSession.errors.keyEnv;
      notify(cx);
    }
  }

  function executeSaveEndpoint(mode, draft, original = null, { onProgress = null } = {}) {
    const machine = machineStore.selected();
    const harness = resolveActiveHarnessId(machine);
    const h = machineStore.harnessStatus(machine, harness);
    return runSaveEndpoint({
      mode,
      draft,
      original,
      harness,
      existingIds: mode === "create" ? (h?.accounts ?? []).map((a) => a.id) : [],
      runCliMutation,
      onNeedsSetKey: (accountId) => terminalFlows.startSetEndpointKey(accountId),
      onProgress,
    });
  }

  function saveEndpoint(mode, draft, original = null, cx = null) {
    return runAsync(cx, (onProgress) => executeSaveEndpoint(mode, draft, original, { onProgress }));
  }

  function submitEndpointForm(cx = null) {
    return runAsync(cx, async (onProgress) => {
      if (!endpointFormSession || endpointFormSession.submitting) return { ok: false, errors: {} };
      const s = endpointFormSession;
      s.submitting = true;
      onProgress();
      try {
        const res = await executeSaveEndpoint(s.mode, currentEndpointDraft(), s.original, { onProgress });
        if (endpointFormSession !== s) return res;
        if (res?.ok) {
          endpointFormSession = null;
          focusRoot();
        } else {
          s.errors = { ...(res?.errors ?? {}) };
          if (res?.error?.message) s.errors._form = res.error.message;
        }
        return res;
      } finally {
        s.submitting = false;
      }
    });
  }

  // --- Clipboard, focus & authoritative 5-step Escape stack ------------------

  function copyText(id, text, cx = null) {
    if (!text) return;
    cx?.write_to_clipboard?.(String(text));
    copiedId = id;
    safeCancel(copyClearTask);
    if (typeof cx?.timer?.after === "function") {
      copyClearTask = cx.timer.after(COPY_FEEDBACK_MS, (timerCx) => {
        copyClearTask = null;
        if (closed) return;
        if (copiedId === id) {
          copiedId = null;
          notify(timerCx);
        }
      });
    }
    notify(cx);
  }

  function setProfileInputFocused(focused, cx = null) {
    if (profileInputFocused === Boolean(focused)) return;
    profileInputFocused = Boolean(focused);
    if (cx) notify(cx);
  }

  // Authoritative 5-step Escape priority order across the entire panel:
  // 1. API Endpoint Account form
  // 2. Link Override editor
  // 3. Profile input clear & blur
  // 4. Machine Selector menu
  // 5. Overlay dialog close (skipped when docked or embedded in Arbor Settings)
  function handleEscape(cx = null) {
    if (endpointFormSession !== null) {
      cx?.stop_propagation?.();
      closeEndpointForm(cx);
      return { kind: "close_endpoint_form", stopPropagation: true };
    }
    const linkEditorVisible = tab === "accounts" && Boolean(getSnapshot().magpie?.editor);
    if (linkEditorVisible && magpieLinks.actions.closeLinkEditor()) {
      cx?.stop_propagation?.();
      focusRoot();
      notify(cx);
      return { kind: "close_link_editor", stopPropagation: true };
    }
    if (!linkEditorVisible) {
      magpieLinks.actions.closeLinkEditor();
    }
    if (profileInputFocused) {
      cx?.stop_propagation?.();
      if (profileInput) {
        if (profileInput.value()) profileInput.set_value("");
        profileInput.blur();
      }
      profileInputFocused = false;
      focusRoot();
      notify(cx);
      return { kind: "blur_input", stopPropagation: true };
    }
    if (machineMenuOpen) {
      cx?.stop_propagation?.();
      machineMenuOpen = false;
      focusRoot();
      notify(cx);
      return { kind: "close_machine_menu", stopPropagation: true };
    }
    const overlayId = resolvePanelShell(host?.props?.()).escapeOverlayId;
    if (overlayId) {
      cx?.stop_propagation?.();
      host?.closeOverlay?.(overlayId);
      return { kind: "close_overlay", overlayId, stopPropagation: true };
    }
    return { kind: "none", stopPropagation: false };
  }

  // Bounded synchronous cleanup (< 1ms, well within Herdr's 250ms quit budget).
  function close() {
    closed = true;
    safeCancel(startTask);
    safeCancel(mainTickTask);
    safeCancel(commandLoopTask);
    stopFastPoll();
    safeCancel(removeDisarmTask);
    safeCancel(copyClearTask);
    captureDismiss.close();
    startTask = null;
    mainTickTask = null;
    commandLoopTask = null;
    removeDisarmTask = null;
    copyClearTask = null;
    terminalFlows.close();
    removeConfirm = null;
    endpointFormSession = null;
    safeRelease(profileInput);
    for (const input of Object.values(endpointInputs ?? {})) safeRelease(input);
    safeRelease(rootFocus);
    safeRelease(machineMenuFocus);
    safeRelease(endpointFormFocus);
    safeRelease(linkEditorFocus);
    safeRelease(scrollHandle);
  }

  // --- Unified Immutable View-Model Snapshot ---------------------------------

  function getSnapshot(tr = DEFAULT_TR) {
    const activeTr = typeof tr === "function" ? tr : DEFAULT_TR;
    const ts = now();
    const machine = machineStore.selected();
    const machineOptions = machineStore.options(activeTr);
    const mv = machineStore.view(machine, selectedHarness);
    const machineLayout = mv.layout;

    const harnessesMap = mv.harnesses;
    const harnessIds = mv.harnessIds;
    const activeHarnessId = mv.activeHarnessId;
    const harness = mv.activeHarness;
    const quotaMap = mv.quotaMap;

    const armedId =
      removeConfirm &&
      removeConfirm.machine === machine &&
      removeConfirm.harness === activeHarnessId &&
      ts < removeConfirm.expiresAt
        ? removeConfirm.accountId
        : null;

    const cards = projectHarnessCards(harness, {
      quotaMap,
      now: ts,
      signingInAccountId: terminalFlows.pendingAccountId("signIn", machine, activeHarnessId),
      armedRemoveId: armedId,
      settingKeyAccountId: terminalFlows.pendingAccountId("setKey", machine, activeHarnessId),
      tr: activeTr,
    });

    const suggestion = projectSuggestion(harness, mv.suggestion, {
      machine: mv.key,
      dismissals: dismissalsStore.list(),
      now: ts,
      tr: activeTr,
    });
    const { routing, brokenPointer, shellHook } = routingDomain.snapshot({
      machine,
      harness,
      harnessId: activeHarnessId,
      tr: activeTr,
    });
    const magpie = magpieLinks.snapshot(harness, cards, {
      machine,
      armedRemoveId: armedId,
      tr: activeTr,
    });

    const terminalSnapshot = terminalFlows.snapshot();
    return {
      tab,
      selectedMachine: machine,
      machineOptions,
      machineLayout,
      cliState: mv.statusKind,
      statusError: mv.statusError,
      install: installActions.snapshot(machine),
      shellHook,
      busy: busy || (mv.statusInFlight ? "status" : mv.quotaInFlight ? "quota" : null),
      harnesses: harnessIds.map((id) => ({
        id,
        displayName: harnessesMap[id].displayName,
        accountCount: harnessesMap[id].accounts.length,
      })),
      activeHarness: harness
        ? {
            id: harness.id,
            displayName: harness.displayName,
            activeAccount: harness.activeAccount,
            accountCount: harness.accounts.length,
            capabilities: { ...harness.capabilities },
            compatibility: harness.compatibility ? { ...harness.compatibility } : null,
          }
        : null,
      showHarnessFilter: harnessIds.length > 1,
      suggestion,
      brokenPointer,
      cards,
      magpie,
      routing,
      settings: { ...settingsStore.get() },
      notice,
      lastQuotaAt: mv.lastQuotaAt || null,
      lastQuotaAge: formatRelativeAge(mv.lastQuotaAt, ts, activeTr),
      signingIn: terminalSnapshot.signingIn,
      settingKey: terminalSnapshot.settingKey,
      removeConfirm: removeConfirm ? { ...removeConfirm } : null,
      ui: {
        closed,
        liveRuntimeStarted,
        machineMenuOpen,
        profileInputFocused,
        copiedId,
        installManualOpen,
        endpointForm: getEndpointFormState(),
      },
    };
  }

  return {
    // Lifecycle & view model
    isClosed,
    isLiveRuntimeStarted,
    startLiveRuntime,
    start,
    tick,
    close,
    getSnapshot,
    // Refresh & navigation
    refreshStatus: machineStore.refreshStatus,
    refreshQuota: machineStore.refreshQuota,
    refreshAll,
    retryQuota,
    selectTab,
    selectHarness,
    toggleMachineMenu,
    closeMachineMenu,
    selectMachine,
    installCli,
    toggleInstallManual,
    // Accounts & profiles
    createProfile,
    submitCreateProfile,
    syncProfile,
    syncAll,
    useAccount,
    dismissSuggestion,
    armRemove,
    disarmRemove,
    confirmRemove,
    launchNewTab,
    startSignIn,
    dismissNotice,
    // Routing & settings
    setAutoQuota,
    installShim,
    uninstallShim,
    enableShellHook,
    upgradeShellHook,
    disableShellHook,
    restoreNativeSettings,
    // Magpie Links & override editor
    toggleHiddenLinks,
    hideLink,
    unhideLink,
    setLinkOverride,
    clearLinkOverride,
    openLinkEditor,
    toggleLinkEditor,
    selectLinkEditorTier,
    closeLinkEditor,
    pickLinkEditorModel,
    resetLinkEditorTier,
    resetLinkEditorAll,
    openInMagpie,
    // API Endpoint Accounts & form
    saveEndpoint,
    openEndpointForm,
    closeEndpointForm,
    setEndpointEffort,
    setEndpointKeySource,
    submitEndpointForm,
    startSetEndpointKey,
    // Clipboard, focus & Escape
    copyText,
    setProfileInputFocused,
    handleEscape,
  };
}
