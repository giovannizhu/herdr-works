// Herdr runtime Dual-Port HostPorts adapters:
// - createLocalStoragePorts(): always targets the local machine appHome() for backups & snapshots.
// - createHostPorts({ machine, remoteHome }): targets Local (machine === null) or a remote SSH machine ({ on: machine }).
// - listMachines(): merges herdr.machines() + `hc machine ls --json` safely without throwing.

import * as herdr from "herdr";
import * as fs from "fs/promises";
import * as os from "os";
import {
  createHostPortsWithRuntime,
  createRemoteHostPortsWithRuntime,
} from "./core/host-scripts.js";
import {
  isLocalMachine,
  listMachinesWithRuntime,
  normalizeMachineId,
} from "./core/machines.js";

const remoteHomeCache = new Map();

function detectLocalPlatform() {
  try {
    const plat = typeof os.platform === "function" ? os.platform() : os.platform;
    if (typeof plat === "string" && plat.trim()) {
      return plat.trim();
    }
  } catch {
    // Fallback to herdr.window().platform when os.platform is unavailable
  }
  try {
    return herdr.window?.()?.platform === "windows" ? "win32" : "posix";
  } catch {
    return "posix";
  }
}

function buildLocalRuntime() {
  return {
    platform: detectLocalPlatform(),
    home: () => herdr.home(),
    appHome: () => herdr.appHome(),
    now: () => Date.now(),
    readTextFile: (filePath, opts) => (opts ? herdr.readTextFile(filePath, opts) : herdr.readTextFile(filePath)),
    writeTextFile: (filePath, text, expected) => herdr.writeTextFile(filePath, text, expected),
    fsMkdir: (dirPath, opts) => fs.mkdir(dirPath, opts),
    fsReaddir: (dirPath, opts) => fs.readdir(dirPath, opts),
    fsUnlink: (filePath) => fs.unlink(filePath),
    exec: (cmd, args, opts) => herdr.exec(cmd, args, opts),
  };
}

export function createLocalStoragePorts() {
  return createHostPortsWithRuntime(buildLocalRuntime());
}

export function createHostPorts({ machine = null, remoteHome = null } = {}) {
  if (isLocalMachine(machine)) {
    return createLocalStoragePorts();
  }
  const normalized = normalizeMachineId(machine);
  return createRemoteHostPortsWithRuntime(buildLocalRuntime(), {
    machine: normalized,
    remoteHome,
    homeCache: remoteHomeCache,
  });
}

export async function listMachines() {
  return listMachinesWithRuntime({
    machines: () => herdr.machines?.(),
    hc: (args) => herdr.hc?.(args),
  });
}

export function listSpaces() {
  try {
    const spaces = herdr.spaces?.();
    return Array.isArray(spaces) ? spaces : [];
  } catch {
    return [];
  }
}
