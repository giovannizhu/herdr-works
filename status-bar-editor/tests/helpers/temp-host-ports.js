import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";

import {
  getRuntimeDir,
  makeCasError,
} from "../../mods/status-bar-editor/core/host-scripts.js";

function parsePosixMode(mode) {
  if (mode === null || mode === undefined || mode === "") return 0o644;
  if (typeof mode === "number" && Number.isInteger(mode) && mode >= 0 && mode <= 0o7777) {
    return mode;
  }
  const raw = String(mode).trim();
  if (/^0?[0-7]{3,4}$/.test(raw)) {
    return parseInt(raw, 8);
  }
  throw new Error(`Invalid POSIX file mode: ${String(mode)}`);
}

export async function createTempHostPorts(t, options = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "sbe-host-test-"));
  const homeDir = path.join(root, "home");
  const appHomeDir = path.join(homeDir, ".config", "herdr-app");
  await fs.mkdir(homeDir, { recursive: true });
  await fs.mkdir(appHomeDir, { recursive: true });

  t.after(async () => {
    await fs.rm(root, { recursive: true, force: true });
  });

  const machine = options.machine ?? null;
  const isRemote = options.isRemote ?? Boolean(machine);
  const platform = options.platform ?? (isRemote ? "posix" : os.platform());
  let nowValue = options.nowStart ?? Date.now();
  const customEnv = options.env || null;

  async function readTextFile(filePath) {
    try {
      return await fs.readFile(filePath, "utf8");
    } catch (err) {
      if (err && err.code === "ENOENT") return null;
      throw err;
    }
  }

  async function writeTextFile(filePath, text, expected, writeOpts = {}) {
    const requestedMode =
      writeOpts && writeOpts.mode !== undefined && writeOpts.mode !== null
        ? parsePosixMode(writeOpts.mode)
        : null;
    const current = await readTextFile(filePath);
    if ((current ?? null) !== (expected ?? null)) {
      throw makeCasError(filePath);
    }

    let existingMode = null;
    if (current !== null) {
      try {
        const st = await fs.stat(filePath);
        existingMode = st.mode & 0o777;
      } catch {
        existingMode = null;
      }
    }

    await fs.mkdir(path.dirname(filePath), { recursive: true });
    const tmp = `${filePath}.tmp.${process.pid}.${Math.random().toString(36).slice(2, 8)}`;
    await fs.writeFile(tmp, text, "utf8");
    if (platform !== "win32" && process.platform !== "win32") {
      const targetMode = existingMode !== null ? existingMode : (requestedMode ?? 0o644);
      await fs.chmod(tmp, targetMode);
    }
    await fs.rename(tmp, filePath);
    return null;
  }

  async function exec(command, args = [], execOpts = {}) {
    if (options.execOverride) {
      return options.execOverride(command, args, execOpts);
    }
    return new Promise((resolve, reject) => {
      const child = spawn(command, args, {
        cwd: execOpts.cwd || homeDir,
        env: customEnv ? { ...customEnv, HOME: homeDir } : { ...process.env, HOME: homeDir },
        stdio: ["ignore", "pipe", "pipe"],
      });
      let stdout = "";
      let stderr = "";
      let timedOut = false;
      const timer = execOpts.timeout
        ? setTimeout(() => {
            timedOut = true;
            child.kill("SIGKILL");
          }, execOpts.timeout)
        : null;

      child.stdout.on("data", (d) => {
        stdout += d.toString("utf8");
      });
      child.stderr.on("data", (d) => {
        stderr += d.toString("utf8");
      });
      child.on("error", (err) => {
        if (timer) clearTimeout(timer);
        reject(err);
      });
      child.on("close", (code) => {
        if (timer) clearTimeout(timer);
        if (timedOut) {
          reject(new Error(`exec timed out: ${command}`));
          return;
        }
        resolve({ code: code ?? 1, stdout, stderr });
      });
    });
  }

  const getHomeDir = () => homeDir;
  const resolveHostRuntimeDir = () => getRuntimeDir(appHomeDir);

  return {
    root,
    machine,
    isRemote,
    platform,
    home: getHomeDir,
    getHomeDir,
    appHome: () => appHomeDir,
    getRuntimeDir: resolveHostRuntimeDir,
    resolveRemoteHome: async () => homeDir,
    now: () => {
      nowValue += 1;
      return nowValue;
    },
    readTextFile,
    writeTextFile,
    mkdir: (dir, opts) => fs.mkdir(dir, opts),
    readdir: (dir, opts) => fs.readdir(dir, opts),
    unlink: async (filePath) => {
      try {
        await fs.unlink(filePath);
      } catch (err) {
        if (err && err.code === "ENOENT") return;
        throw err;
      }
    },
    exec,
  };
}
