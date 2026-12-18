// Consolidated Routing domain module for Account Manager (GPUI-free):
// - Single-source-of-truth Routing Health probe interpretation
// - Routing Health view projection & unresolved Active Pointer banner (ADR 0003)
// - Shell Hook status cache, unified context-change synchronization, and
//   enable / upgrade-in-place / disable mutations with sibling-Harness
//   invalidation on the same Machine (ADR 0003 amendment, ADR 0007)
// - Optional PATH Shim install / uninstall actions
// Zero gpui-kit / gpui-base / herdr imports.

import {
  DEFAULT_HARNESS,
  defaultShimDirForHarness,
  harnessCommandName,
  shellInitEvalCommand,
  routingHookArgs,
  routingShimArgs,
  parseHookOutcome,
  parseShimOutcome,
} from "./contract.js";
import { machineKey } from "./machine-store.js";
import { nativeOverrideNote } from "./native-override.js";
import { createTranslator, msg } from "./i18n.js";

const DEFAULT_TR = createTranslator("en");

function parentDir(filePath) {
  const s = String(filePath || "");
  const idx = s.lastIndexOf("/");
  return idx > 0 ? s.slice(0, idx) : s;
}

// Single source of truth for interpreting Routing Health probe fields across
// projection, inactive-hook reasoning, and hook upgrade/write logic.
export function interpretRoutingProbe(raw) {
  const r = raw ?? {};
  const mode = r.mode || "explicit-only";
  const warningCode = r.warningCode || null;
  const warningDetail = r.warningDetail || null;
  const shellProbed = Boolean(r.shellProbed);
  const shellHookActive = Boolean(r.shellHookActive);
  const shellHookDetected = Boolean(r.shellHookDetected);
  const shellHookNeedsUpgrade = Boolean(r.shellHookNeedsUpgrade || warningCode === "shell_hook_upgrade_needed");
  const commandType = String(r.commandType || r.claudeCommandType || "");

  return {
    mode,
    healthy: r.healthy !== false,
    shell: r.shell || "zsh",
    detectedShell: String(r.shell || ""),
    shellProbed,
    shellHookActive,
    shellHookDetected,
    shellHookNeedsUpgrade,
    hookProbedInactive: shellProbed && !shellHookActive,
    commandType,
    shimInstalled: Boolean(r.shimInstalled),
    shimPath: r.shimPath || "",
    resolvedCommand: r.resolvedCommand || "",
    warningCode,
    warningDetail,
  };
}

export function projectRoutingView(harness, tr = DEFAULT_TR) {
  const harnessId = harness?.id || DEFAULT_HARNESS;
  const command = harnessCommandName(harnessId);
  const probe = interpretRoutingProbe(harness?.routing);
  const shimDir = probe.shimPath ? parentDir(probe.shimPath) : defaultShimDirForHarness(harnessId);
  const resolvedCommand = probe.resolvedCommand || harness?.binaryPath || "";
  const shellInitCommand = shellInitEvalCommand(probe.shell);

  let healthKind = "info";
  let title = tr("routing.explicitOnly.title");
  let subtitle = tr("routing.explicitOnly.subtitle");
  let fixCommand = "";

  if (probe.mode === "shell-init" && probe.hookProbedInactive) {
    // The hook is written, but the login-shell probe found that a new shell
    // does not end up with its Harness function (an alias or a later function
    // wins, or the file is not loaded). Engines without the probe fields skip this.
    healthKind = "warning";
    title = tr("routing.shellHookInactive.title", { shell: probe.shell });
    subtitle = tr("routing.shellHookInactive.subtitle", { command });
  } else if (probe.mode === "shell-init") {
    healthKind = probe.warningCode ? "warning" : "healthy";
    title = tr("routing.shellHookActive.title", { shell: probe.shell });
    subtitle = tr("routing.shellHookActive.subtitle", { command });
  } else if (probe.mode === "shim") {
    if (probe.healthy) {
      healthKind = probe.warningCode ? "warning" : "healthy";
      title = tr("routing.shimActive.title");
      subtitle = tr("routing.shimActive.subtitle", { command });
    } else {
      healthKind = "warning";
      title = tr("routing.shimShadowed.title");
      subtitle = probe.warningDetail || tr("routing.shimShadowed.subtitle", { command });
      fixCommand = `export PATH="${shimDir}:$PATH"`;
    }
  } else if (probe.warningCode === "pointer_unresolved") {
    healthKind = "warning";
    title = tr("routing.pointerUnresolved.title");
    subtitle = probe.warningDetail || tr("routing.pointerUnresolved.subtitle");
  } else if (probe.shellHookNeedsUpgrade) {
    healthKind = "warning";
    title = tr("routing.shellHookUpgrade.title", { shell: probe.shell });
    subtitle = probe.warningDetail || tr("routing.shellHookUpgrade.subtitle", { command });
  }

  // Native settings that override the Default Account turn Routing
  // Health amber. A routing warning of its own keeps its title; the note
  // still shows below it.
  const nativeOverride = nativeOverrideNote(harness, tr);
  if (nativeOverride && healthKind !== "warning") {
    healthKind = "warning";
    title = tr("routing.nativeOverride.title");
    subtitle = tr("routing.nativeOverride.subtitle");
  }

  return {
    mode: probe.mode,
    healthy: probe.healthy,
    command,
    nativeOverride,
    healthKind,
    title,
    subtitle,
    shell: probe.shell,
    shellHookDetected: probe.shellHookDetected,
    shellHookNeedsUpgrade: probe.shellHookNeedsUpgrade,
    shimInstalled: probe.shimInstalled,
    shimPath: probe.shimPath,
    shimDir,
    resolvedCommand,
    warningCode: probe.warningCode,
    warningDetail: probe.warningDetail,
    shellInitCommand,
    fixCommand,
  };
}

// A non-empty Active Pointer that names no launchable Account makes every
// routed launch refuse (exit 6). Flag it with a one-step recovery to Default.
export function projectBrokenPointer(harness, tr = DEFAULT_TR) {
  const p = harness?.activePointer;
  if (!p || p.state !== "unresolved") return null;
  const command = harnessCommandName(harness?.id || DEFAULT_HARNESS);
  return {
    value: p.value || "",
    detail: p.detail || "",
    command,
    recovery: { accountId: "default", label: tr("routing.brokenPointer.useDefault") },
  };
}

// Why a new shell still lacks the hook's Harness function, from the Routing
// Health probe fields. null when the hook loads, nothing is written, or a
// legacy single-harness block needs an in-place upgrade instead.
export function hookInactiveReason(
  state,
  file,
  routing,
  hint = "",
  { harnessId = DEFAULT_HARNESS, needsUpgrade = false } = {},
) {
  if (state !== "installed" || !routing) return null;
  const probe = interpretRoutingProbe(routing);
  if (needsUpgrade || probe.shellHookNeedsUpgrade || probe.shellHookActive) return null;
  if (!probe.shellProbed) return msg("hook.inactive.notProbed");
  const command = harnessCommandName(harnessId);
  if (probe.commandType === "alias") {
    return msg("hook.inactive.alias", { command });
  }
  if (probe.commandType === "function") {
    return msg("hook.inactive.function", { command });
  }
  return hint || msg("hook.inactive.notLoaded", { file: file || msg("hook.startupFile") });
}

export function createRouting({
  isClosed = () => false,
  execCli,
  runCliMutation,
  refreshStatus,
  getTab = () => "routing",
  getSelectedMachine = () => null,
  getHarness = () => DEFAULT_HARNESS,
  routingFor = () => null,
  isMachineReady = null,
} = {}) {
  // Keyed by `${machineKey}::${harnessId}` so multi-harness Machines track
  // per-Harness hook coverage (including legacy Claude-only upgrade state).
  const byMachineHarness = {};

  const harnessOf = (harness, machine = getSelectedMachine()) =>
    String(harness || getHarness(machine) || DEFAULT_HARNESS);
  const stateKey = (machine, harness) => `${machineKey(machine)}::${harnessOf(harness, machine)}`;

  const stateFor = (machine, harness = null) => {
    const key = stateKey(machine, harness);
    if (!byMachineHarness[key]) {
      byMachineHarness[key] = {
        result: null,
        supported: true,
        loading: false,
        busy: false,
        error: null,
        message: null,
      };
    }
    return byMachineHarness[key];
  };

  const invalidateSiblingHarnesses = (machine, keepHarness) => {
    const prefix = `${machineKey(machine)}::`;
    const keepKey = stateKey(machine, keepHarness);
    for (const key of Object.keys(byMachineHarness)) {
      if (key.startsWith(prefix) && key !== keepKey) {
        byMachineHarness[key].result = null;
        byMachineHarness[key].message = null;
        byMachineHarness[key].error = null;
      }
    }
  };

  const hookArgs = (action, machine, harness) => {
    const h = harnessOf(harness, machine);
    const probe = interpretRoutingProbe(routingFor(machine, h));
    return routingHookArgs(action, h, probe.detectedShell);
  };

  async function loadHookState(machine, harness, onProgress = null) {
    const h = harnessOf(harness, machine);
    const st = stateFor(machine, h);
    if (st.loading || st.busy) return null;
    st.loading = true;
    onProgress?.();
    try {
      const parsed = parseHookOutcome(await execCli(machine, hookArgs("status", machine, h)));
      if (isClosed()) return null;
      if (parsed.ok) {
        // A message from an earlier click is stale once the file changed elsewhere.
        if (
          st.result &&
          (st.result.state !== parsed.result.state || st.result.needsUpgrade !== parsed.result.needsUpgrade)
        ) {
          st.message = null;
        }
        Object.assign(st, { result: parsed.result, supported: true, error: null });
      } else if (parsed.kind === "unsupported") {
        Object.assign(st, { result: null, supported: false, error: null });
      } else {
        st.error = parsed.error.message;
      }
      return parsed;
    } finally {
      st.loading = false;
      onProgress?.();
    }
  }

  // Single context-change synchronization hook. Keeps Shell Hook state aligned
  // when entering the Routing tab or switching Harnesses on Routing
  // (`refresh: true`), changing Machines, ticking, or running an explicit
  // Refresh (`force: true`). Cached errors are always retried on sync.
  async function sync({
    tab = getTab(),
    machine = getSelectedMachine(),
    harness = null,
    refresh = false,
    force = false,
    onProgress = null,
  } = {}) {
    if (isClosed() || tab !== "routing") return null;
    if (!force && typeof isMachineReady === "function" && !isMachineReady(machine)) return null;
    const h = harnessOf(harness, machine);
    const st = stateFor(machine, h);
    if (st.loading || st.busy) return null;
    if (!force && !st.supported) return null;
    if (!force && !refresh && st.result && !st.error) return null;
    return loadHookState(machine, h, onProgress);
  }

  async function writeHook(action, { upgrading = false, onProgress = null } = {}) {
    const machine = getSelectedMachine();
    const h = harnessOf(null, machine);
    const st = stateFor(machine, h);
    if (st.busy || !st.supported) return false;
    const probeBefore = interpretRoutingProbe(routingFor(machine, h));
    const wasUpgrade = upgrading || Boolean(st.result?.needsUpgrade || probeBefore.shellHookNeedsUpgrade);
    Object.assign(st, { busy: true, error: null, message: null });
    onProgress?.();
    try {
      const parsed = parseHookOutcome(await execCli(machine, hookArgs(action, machine, h)));
      if (isClosed()) return false;
      if (!parsed.ok) {
        st.error = parsed.error.message;
        return false;
      }
      const r = parsed.result;
      st.result = r;
      invalidateSiblingHarnesses(machine, h);
      // Routing Health re-probes a fresh login shell, so the reason below
      // reflects the file just written.
      await refreshStatus({ machine, onProgress });
      if (isClosed()) return false;
      if (r.state === "manual") {
        st.message = {
          level: "info",
          text: msg("hook.message.manual", {
            command: harnessCommandName(h),
            file: r.manualFile || r.file || msg("hook.startupFile"),
          }),
        };
      } else if (action === "install") {
        const reason = hookInactiveReason(r.state, r.file, routingFor(machine, h), r.hint, {
          harnessId: h,
          needsUpgrade: Boolean(r.needsUpgrade),
        });
        st.message = {
          level: reason ? "warning" : "success",
          text: wasUpgrade
            ? msg("hook.message.upgraded", { file: r.file })
            : msg("hook.message.added", { file: r.file }),
        };
      } else {
        st.message = { level: "success", text: msg("hook.message.removed", { file: r.file }) };
      }
      return true;
    } finally {
      st.busy = false;
      onProgress?.();
    }
  }

  function installShim({ machine = getSelectedMachine(), harness = null, onProgress = null } = {}) {
    const hId = harnessOf(harness, machine);
    return runCliMutation(
      "shim",
      routingShimArgs("install", hId),
      parseShimOutcome,
      (parsed) => ({
        level: parsed.result.precedesInPath ? "success" : "warning",
        text: parsed.result.precedesInPath
          ? msg("notice.shimInstalled", { path: parsed.result.shimPath })
          : msg("notice.shimInstalledShadowed", { command: harnessCommandName(hId) }),
      }),
      { machine, onProgress },
    );
  }

  function uninstallShim({ machine = getSelectedMachine(), harness = null, onProgress = null } = {}) {
    const hId = harnessOf(harness, machine);
    return runCliMutation(
      "shim",
      routingShimArgs("uninstall", hId),
      parseShimOutcome,
      () => ({ level: "success", text: msg("notice.shimRemoved") }),
      { machine, onProgress },
    );
  }

  function hookSnapshot(machine = getSelectedMachine(), harness = null) {
    const h = harnessOf(harness, machine);
    const st = stateFor(machine, h);
    const r = st.result;
    const state = r?.state ?? null;
    const needsUpgrade = Boolean(state === "installed" && r?.needsUpgrade);
    const idle = st.supported && !st.busy && !st.loading;
    const hint = r?.hint || "";
    const inactiveReason = hookInactiveReason(state, r?.file, routingFor(machine, h), hint, {
      harnessId: h,
      needsUpgrade,
    });
    return {
      supported: st.supported,
      loading: st.loading,
      busy: st.busy,
      state,
      needsUpgrade,
      shell: r?.shell || "",
      file: r?.file || "",
      block: r?.block || "",
      manualFile: r?.manualFile || "",
      hint: inactiveReason === hint ? "" : hint,
      canEnable: idle && state === "absent",
      canUpgrade: idle && needsUpgrade,
      canDisable: idle && state === "installed",
      inactiveReason,
      message: st.message,
      error: st.error,
    };
  }

  function snapshot({
    machine = getSelectedMachine(),
    harness = null,
    harnessId = harness?.id || getHarness(machine),
    tr = DEFAULT_TR,
  } = {}) {
    const hId = harnessOf(harnessId, machine);
    return {
      routing: harness ? projectRoutingView(harness, tr) : null,
      brokenPointer: projectBrokenPointer(harness, tr),
      shellHook: hookSnapshot(machine, hId),
    };
  }

  return {
    sync,
    snapshot,
    actions: {
      enableShellHook: (opts) => writeHook("install", opts),
      upgradeShellHook: (opts) => writeHook("install", { ...opts, upgrading: true }),
      disableShellHook: (opts) => writeHook("uninstall", opts),
      installShim,
      uninstallShim,
    },
  };
}
