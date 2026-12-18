// One-click Install / Update of herdr-accounts for the selected Machine: the
// snapshot's `install` block and the `installCli` action. The installer runs
// behind the `host.installCli` port (core/installer.js in the live mod), so
// this module only tracks progress, failure, and the re-probe after success.
// Pure GPUI-free module (zero gpui-kit / gpui-base / herdr imports).

import { EXPECTED_CLI_VERSION, INSTALL_COMMAND, REMOTE_INSTALL_COMMAND } from "./contract.js";
import { isCliOutdated } from "./cli-version.js";
import { machineKey } from "./machine-store.js";
import { msg } from "./i18n.js";

export function defaultManualCommand(machine) {
  return machine ? REMOTE_INSTALL_COMMAND : INSTALL_COMMAND;
}

export function createInstallActions({
  host,
  setNotice,
  isClosed,
  getSelectedMachine,
  getMachineInfo,
  invalidateExecutable,
  refreshAll,
}) {
  const byMachine = {}; // { [machineKey]: { busy, step, error, manualCommand } }

  const stateFor = (machine) => {
    const key = machineKey(machine);
    if (!byMachine[key]) byMachine[key] = { busy: false, step: null, error: null, manualCommand: null };
    return byMachine[key];
  };
  const canRun = () => typeof host?.installCli === "function";

  function kindOf(info) {
    if (info.statusKind === "missing") return "missing";
    const installed = info.cliVersion;
    if (info.statusKind === "ok" && isCliOutdated(installed)) return "outdated";
    return null;
  }

  function snapshot(machine) {
    const info = getMachineInfo(machine);
    const st = stateFor(machine);
    const kind = kindOf(info);
    return {
      kind,
      canInstall: kind === "missing" && canRun() && !st.busy,
      canUpdate: kind === "outdated" && canRun() && !st.busy,
      busy: st.busy,
      step: st.step,
      error: st.error,
      manualCommand: st.manualCommand || defaultManualCommand(machine),
      installedVersion: info.cliVersion || null,
      expectedVersion: EXPECTED_CLI_VERSION,
    };
  }

  async function installCli({ onProgress = null } = {}) {
    const emit = () => {
      if (!isClosed() && typeof onProgress === "function") onProgress();
    };
    const machine = getSelectedMachine();
    const st = stateFor(machine);
    if (st.busy || !canRun()) return false;
    const updating = kindOf(getMachineInfo(machine)) === "outdated";
    Object.assign(st, { busy: true, step: msg("installer.step.starting"), error: null, manualCommand: null });
    setNotice(null);
    emit();

    let result;
    try {
      result = await host.installCli({
        machine,
        localExecutable: machine ? getMachineInfo(null).resolvedExecutable : null,
        targetVersion: EXPECTED_CLI_VERSION,
        onStep: (text) => {
          st.step = text;
          emit();
        },
      });
    } catch (err) {
      result = { ok: false, error: String(err?.message ?? err ?? "").trim() || msg("install.failed") };
    }
    if (isClosed()) return false;

    if (!result?.ok) {
      Object.assign(st, {
        busy: false,
        step: null,
        error: result?.error || msg("install.failed"),
        manualCommand: result?.manualCommand || defaultManualCommand(machine),
      });
      emit();
      return false;
    }

    st.step = msg("installer.step.checkingInstalled");
    emit();
    invalidateExecutable(machine);
    await refreshAll({ machine, onProgress });
    if (isClosed()) return false;

    const after = getMachineInfo(machine);
    if (after.statusKind === "missing") {
      Object.assign(st, {
        busy: false,
        step: null,
        error: msg("install.postVerifyFailed", { path: result.executable || "~/.local/bin/herdr-accounts" }),
        manualCommand: defaultManualCommand(machine),
      });
      emit();
      return false;
    }
    Object.assign(st, { busy: false, step: null, error: null, manualCommand: null });
    const version = after.cliVersion || result.reported || "";
    const noticeText = updating
      ? version
        ? msg("notice.cliUpdatedVersion", { version })
        : msg("notice.cliUpdated")
      : version
        ? msg("notice.cliInstalledVersion", { version })
        : msg("notice.cliInstalled");
    setNotice({ level: "success", text: noticeText });
    emit();
    return true;
  }

  return { snapshot, actions: { installCli } };
}
