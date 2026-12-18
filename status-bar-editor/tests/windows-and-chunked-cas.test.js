import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";

import { createTempHostPorts } from "./helpers/temp-host-ports.js";
import * as hostScripts from "../mods/status-bar-editor/core/host-scripts.js";
import {
  MAX_CAS_PAYLOAD_BYTES,
  contractHomePath,
  createHostPortsWithRuntime,
  createRemoteHostPortsWithRuntime,
  dirnameOf,
  editorDataPaths,
  getRuntimeDir,
  isWindowsHost,
  isWindowsPath,
  makeCasError,
  resolveNodeRuntime,
  resolveRuntimeTestPaths,
  stripTrailingSlash,
  writeTextFileCas,
} from "../mods/status-bar-editor/core/host-scripts.js";
import { claudeAdapter } from "../mods/status-bar-editor/core/adapters/claude.js";
import { antigravityAdapter } from "../mods/status-bar-editor/core/adapters/antigravity.js";
import { runRealTestForTarget } from "../mods/status-bar-editor/core/real-test.js";
import { buildManagedRunnerSource } from "../mods/status-bar-editor/core/runtime-bundle.js";
import { buildPiExtensionSource } from "../mods/status-bar-editor/core/pi-extension-bundle.js";
import {
  createDefaultSpec,
  createSegment,
} from "../mods/status-bar-editor/core/schema.js";
import {
  formatSegment,
  normalizePayload,
  stripAnsi,
} from "../mods/status-bar-editor/core/renderer.js";
import { formatCodexPreviewItem } from "../mods/status-bar-editor/core/codex-items.js";

const WINDOWS_EXEC_SAFE_CMDLINE_CHARS = 8191;

function serializeWinCmdlineLength(cmd, args = []) {
  let total = String(cmd || "").length;
  for (const arg of args || []) {
    const s = String(arg ?? "");
    const escapes = (s.match(/["\\]/g) || []).length;
    total += s.length + escapes + 3;
  }
  return total;
}

/**
 * Simulates a remote Linux SSH machine invoked from a Windows desktop host:
 * enforces Windows CreateProcessW / cmd.exe 8,191-char command-line cap
 * (throwing os error 206 if exceeded), executes real POSIX /bin/sh on a temp dir,
 * and records every exec call for assertions.
 */
async function createWindowsToRemotePosixEnv(t, { machine = "linux-ssh", failOnCall = null } = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "sbe-win-ssh-"));
  const remoteHomeDir = path.join(root, "home");
  await fs.mkdir(remoteHomeDir, { recursive: true });
  t.after(async () => {
    await fs.rm(root, { recursive: true, force: true });
  });

  const execCalls = [];
  let maxObservedCmdChars = 0;

  const runtime = {
    now: () => Date.now(),
    readTextFile: async (filePath, opts) => {
      assert.equal(opts?.on, machine, "remote readTextFile must pass { on: machine }");
      try {
        return await fs.readFile(filePath, "utf8");
      } catch (err) {
        if (err && err.code === "ENOENT") return null;
        throw err;
      }
    },
    exec: async (cmd, args = [], execOpts = {}) => {
      assert.equal(execOpts?.on, machine, "remote exec must pass { on: machine }");
      const cmdChars = serializeWinCmdlineLength(cmd, args);
      if (cmdChars > maxObservedCmdChars) maxObservedCmdChars = cmdChars;
      execCalls.push({ cmd, args, execOpts, cmdChars });

      if (cmdChars > WINDOWS_EXEC_SAFE_CMDLINE_CHARS) {
        const err = new Error(
          `The filename or extension is too long. (os error 206) [cmdline=${cmdChars} > ${WINDOWS_EXEC_SAFE_CMDLINE_CHARS}]`
        );
        err.code = "ERROR_FILENAME_EXCED_RANGE";
        throw err;
      }

      if (typeof failOnCall === "function") {
        const injected = await failOnCall(execCalls.length, cmd, args, execOpts);
        if (injected !== undefined) return injected;
      }

      return new Promise((resolve, reject) => {
        const child = spawn(cmd, args, {
          cwd: remoteHomeDir,
          env: { ...process.env, HOME: remoteHomeDir },
          stdio: ["ignore", "pipe", "pipe"],
        });
        let stdout = "";
        let stderr = "";
        child.stdout.on("data", (d) => {
          stdout += d.toString("utf8");
        });
        child.stderr.on("data", (d) => {
          stderr += d.toString("utf8");
        });
        child.on("error", reject);
        child.on("close", (code) => resolve({ code: code ?? 1, stdout, stderr }));
      });
    },
  };

  const ports = createRemoteHostPortsWithRuntime(runtime, {
    machine,
    remoteHome: remoteHomeDir,
  });

  return {
    root,
    remoteHomeDir,
    runtime,
    ports,
    execCalls,
    getMaxObservedCmdChars: () => maxObservedCmdChars,
  };
}

/**
 * Simulates the Windows PowerShell 5.1 operations emitted by writeTextFileCas / mkdir / unlink
 * against a real temp filesystem directory (mapping virtual Windows paths like C:\Users\alice\...
 * into rootDir) while strictly enforcing the 8,191-char command-line cap and rejecting any POSIX commands.
 */
async function createSimulatedWindowsPowerShellEnv(t, { failOnCall = null } = {}) {
  const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), "sbe-win11-ps-"));
  t.after(async () => {
    await fs.rm(rootDir, { recursive: true, force: true });
  });

  function mapVirtualPath(winPath) {
    const normalized = String(winPath).replace(/^[A-Za-z]:[\\/]/, "").replace(/\\/g, "/");
    return path.join(rootDir, normalized);
  }

  const execCalls = [];
  let maxObservedCmdChars = 0;

  async function executeMockPowerShell(psCommand) {
    const decodeVar = (varName) => {
      const re = new RegExp(
        `\\${varName}=\\[System\\.Text\\.Encoding\\]::UTF8\\.GetString\\(\\[System\\.Convert\\]::FromBase64String\\('([A-Za-z0-9+/=]*)'\\)\\)`
      );
      const m = psCommand.match(re);
      return m ? Buffer.from(m[1], "base64").toString("utf8") : null;
    };

    const payloadMatch = psCommand.match(/\$b=\[System\.Convert\]::FromBase64String\('([A-Za-z0-9+/=]*)'\)/);
    const payloadBuf = payloadMatch ? Buffer.from(payloadMatch[1], "base64") : null;

    const targetWinPath = decodeVar("$f");
    const tmpWinPath = decodeVar("$t");
    const dirWinPath = decodeVar("$d");

    // 1. Standalone mkdir fallback
    if (dirWinPath && !targetWinPath && !tmpWinPath) {
      await fs.mkdir(mapVirtualPath(dirWinPath), { recursive: true });
      return { code: 0, stdout: "", stderr: "" };
    }

    // 2. Standalone unlink fallback
    if (targetWinPath && !tmpWinPath && psCommand.includes("[System.IO.File]::Delete($f)")) {
      await fs.rm(mapVirtualPath(targetWinPath), { force: true });
      return { code: 0, stdout: "", stderr: "" };
    }

    const targetReal = targetWinPath ? mapVirtualPath(targetWinPath) : null;
    const tmpReal = tmpWinPath ? mapVirtualPath(tmpWinPath) : null;

    const runCasCheck = async (cleanupTmp) => {
      const lenMatch = psCommand.match(/if\(\$cur\.Length -ne (\d+)\)/);
      const shaMatch = psCommand.match(/if\(\$h -ne '([0-9a-f]{64})'\)/);
      if (lenMatch && shaMatch) {
        let curBuf;
        try {
          curBuf = await fs.readFile(targetReal);
        } catch {
          if (cleanupTmp && tmpReal) await fs.rm(tmpReal, { force: true });
          return false;
        }
        const curSha = crypto.createHash("sha256").update(curBuf).digest("hex");
        if (curBuf.length !== Number(lenMatch[1]) || curSha !== shaMatch[1]) {
          if (cleanupTmp && tmpReal) await fs.rm(tmpReal, { force: true });
          return false;
        }
        return true;
      }
      if (psCommand.includes("exit 3")) {
        let exists = false;
        try {
          await fs.access(targetReal);
          exists = true;
        } catch {
          exists = false;
        }
        if (exists) {
          if (cleanupTmp && tmpReal) await fs.rm(tmpReal, { force: true });
          return false;
        }
      }
      return true;
    };

    // 3. Single-shot write ($f + $t + $b + atomic move)
    if (targetReal && tmpReal && payloadBuf !== null) {
      const ok = await runCasCheck(false);
      if (!ok) return { code: 3, stdout: "", stderr: "" };
      await fs.mkdir(path.dirname(targetReal), { recursive: true });
      await fs.writeFile(tmpReal, payloadBuf);
      await fs.rename(tmpReal, targetReal);
      return { code: 0, stdout: "", stderr: "" };
    }

    // 4. Multi-chunk stage create ($t + WriteAllBytes, no $f)
    if (tmpReal && !targetReal && payloadBuf !== null && psCommand.includes("WriteAllBytes($t,$b)")) {
      await fs.mkdir(path.dirname(tmpReal), { recursive: true });
      await fs.writeFile(tmpReal, payloadBuf);
      return { code: 0, stdout: "", stderr: "" };
    }

    // 5. Multi-chunk stage append ($t + FileStream Append)
    if (tmpReal && !targetReal && payloadBuf !== null && psCommand.includes("FileMode]::Append")) {
      await fs.appendFile(tmpReal, payloadBuf);
      return { code: 0, stdout: "", stderr: "" };
    }

    // 6. Multi-chunk commit ($f + $t, no $b)
    if (targetReal && tmpReal && payloadBuf === null) {
      try {
        await fs.access(tmpReal);
      } catch {
        return { code: 1, stdout: "", stderr: "temp file missing" };
      }
      const ok = await runCasCheck(true);
      if (!ok) return { code: 3, stdout: "", stderr: "" };
      await fs.mkdir(path.dirname(targetReal), { recursive: true });
      await fs.rename(tmpReal, targetReal);
      return { code: 0, stdout: "", stderr: "" };
    }

    return { code: 1, stdout: "", stderr: `Unrecognized mock PowerShell command: ${psCommand.slice(0, 120)}` };
  }

  const runtime = {
    platform: "win32",
    home: () => "C:\\Users\\alice",
    appHome: () => "C:\\Users\\alice\\AppData\\Roaming\\herdr-app",
    now: () => Date.now(),
    readTextFile: async (winPath) => {
      try {
        return await fs.readFile(mapVirtualPath(winPath), "utf8");
      } catch (err) {
        if (err && err.code === "ENOENT") return null;
        throw err;
      }
    },
    writeTextFile: async () => {
      throw new Error("EACCES: sandbox outside appHome");
    },
    fsMkdir: async () => {
      throw new Error("EACCES: sandbox outside appHome");
    },
    fsReaddir: async (winPath) => fs.readdir(mapVirtualPath(winPath), { withFileTypes: true }),
    fsUnlink: async () => {
      throw new Error("EACCES: sandbox outside appHome");
    },
    exec: async (cmd, args = [], execOpts = {}) => {
      assert.notEqual(cmd, "sh", "Windows host must NEVER invoke POSIX sh");
      assert.notEqual(cmd, "mkdir", "Windows host must NEVER invoke POSIX mkdir");
      assert.notEqual(cmd, "rm", "Windows host must NEVER invoke POSIX rm");

      const cmdChars = serializeWinCmdlineLength(cmd, args);
      if (cmdChars > maxObservedCmdChars) maxObservedCmdChars = cmdChars;
      execCalls.push({ cmd, args, execOpts, cmdChars });

      if (cmdChars > WINDOWS_EXEC_SAFE_CMDLINE_CHARS) {
        const err = new Error(`os error 206: cmdline ${cmdChars} > ${WINDOWS_EXEC_SAFE_CMDLINE_CHARS}`);
        err.code = "ERROR_FILENAME_EXCED_RANGE";
        throw err;
      }

      if (typeof failOnCall === "function") {
        const injected = await failOnCall(execCalls.length, cmd, args, execOpts);
        if (injected !== undefined) return injected;
      }

      assert.equal(cmd, "powershell.exe");
      assert.equal(args[0], "-NoProfile");
      assert.equal(args[1], "-NonInteractive");
      assert.equal(args[2], "-Command");
      return executeMockPowerShell(args[3]);
    },
  };

  const ports = createHostPortsWithRuntime(runtime);

  return {
    rootDir,
    mapVirtualPath,
    runtime,
    ports,
    execCalls,
    getMaxObservedCmdChars: () => maxObservedCmdChars,
  };
}

test("writeTextFileCas round-trips UTF-8, SHA-256 block boundaries, multi-byte chunk straddling, TextEncoder fallback, and real bundles on POSIX and Windows", async (t) => {
  const runnerSrc = buildManagedRunnerSource();
  const piExtSrc = buildPiExtensionSource({
    specPath: "/home/dev/.config/herdr-app/data/herdr-works/status-bar-editor/spec.json",
    liveWatch: true,
  });

  // Confirm realistic bundle sizes that triggered Windows os error 206
  assert.ok(Buffer.byteLength(runnerSrc, "utf8") > 32767, "runner.mjs exceeds Windows CreateProcessW 32,767 cap");
  assert.ok(Buffer.byteLength(piExtSrc, "utf8") > 32767, "herdr-status-bar.js exceeds Windows CreateProcessW 32,767 cap");
  assert.equal(MAX_CAS_PAYLOAD_BYTES, 1024 * 1024);

  const posixEnv = await createWindowsToRemotePosixEnv(t, { machine: "sha-posix" });
  const winEnv = await createSimulatedWindowsPowerShellEnv(t);

  const boundaryStrs = [
    "",
    "a",
    "abc",
    "x".repeat(55),
    "x".repeat(56),
    "x".repeat(63),
    "x".repeat(64),
    "x".repeat(65),
    "x".repeat(119),
    "x".repeat(120),
    "x".repeat(128),
    "Hello 世界 🚀🔥 café résumé — \u{1F468}\u200D\u{1F4BB}",
    // Multi-byte UTF-8 characters straddling the 4500-byte chunk boundary
    `${"a".repeat(4498)}🚀世界${"b".repeat(4500)}🎉`,
    runnerSrc,
    piExtSrc,
  ];

  for (let i = 0; i < boundaryStrs.length; i += 1) {
    const sample = boundaryStrs[i];
    const posixPath = path.join(posixEnv.remoteHomeDir, `sample-${i}.txt`);
    await writeTextFileCas(posixEnv.runtime, posixPath, sample, null, { on: "sha-posix" });
    assert.equal(await fs.readFile(posixPath, "utf8"), sample);
    // CAS update with expected = sample verifies pure-JS SHA-256 + byte length against real POSIX sha256sum/shasum
    await writeTextFileCas(posixEnv.runtime, posixPath, `next-${i}`, sample, { on: "sha-posix" });
    assert.equal(await fs.readFile(posixPath, "utf8"), `next-${i}`);

    const winPath = `C:\\Users\\alice\\samples\\sample-${i}.txt`;
    await writeTextFileCas(winEnv.runtime, winPath, sample, null, { platform: "win32" });
    assert.equal(await fs.readFile(winEnv.mapVirtualPath(winPath), "utf8"), sample);
    // CAS update verifies pure-JS SHA-256 against node:crypto in simulated PowerShell
    await writeTextFileCas(winEnv.runtime, winPath, `next-${i}`, sample, { platform: "win32" });
    assert.equal(await fs.readFile(winEnv.mapVirtualPath(winPath), "utf8"), `next-${i}`);
  }

  // Verify manual UTF-8 fallback when TextEncoder is unavailable (e.g. older QuickJS build)
  const savedTE = globalThis.TextEncoder;
  try {
    globalThis.TextEncoder = undefined;
    const tricky = "ASCII + é + 中 + 🚀 + lone:\uD800!";
    const expectedUtf8 = Buffer.from(tricky, "utf8").toString("utf8");
    const fallbackPosix = path.join(posixEnv.remoteHomeDir, "fallback-utf8.txt");
    await writeTextFileCas(posixEnv.runtime, fallbackPosix, tricky, null, { on: "sha-posix" });
    assert.equal(await fs.readFile(fallbackPosix, "utf8"), expectedUtf8);
    // Subsequent CAS check with expected = tricky proves manual UTF-8 + SHA-256 matches disk bytes
    await writeTextFileCas(posixEnv.runtime, fallbackPosix, "done\n", tricky, { on: "sha-posix" });
    assert.equal(await fs.readFile(fallbackPosix, "utf8"), "done\n");
  } finally {
    globalThis.TextEncoder = savedTE;
  }

  assert.ok(posixEnv.getMaxObservedCmdChars() < 8000);
  assert.ok(winEnv.getMaxObservedCmdChars() < 8000);
});

test("Windows -> Remote SSH (strict 8,191-char cap): chunked POSIX CAS handles 53KB runner & 41KB Pi ext, CAS conflicts, explicit modes, cleanup, and Run Real Test", async (t) => {
  const env = await createWindowsToRemotePosixEnv(t);
  assert.equal(env.ports.platform, "posix");

  const runnerSrc = buildManagedRunnerSource();
  const piExtSrc = buildPiExtensionSource({
    specPath: `${env.remoteHomeDir}/.config/herdr-app/data/herdr-works/status-bar-editor/spec.json`,
    liveWatch: true,
  });

  // 1. Small write (<= 4500 bytes) uses single-shot fast path (1 exec call)
  const smallPath = path.join(env.remoteHomeDir, ".claude", "settings.json");
  const callsBeforeSmall = env.execCalls.length;
  await env.ports.writeTextFile(smallPath, '{"a":1}\n', null);
  assert.equal(env.execCalls.length - callsBeforeSmall, 1, "small payload should use single-shot fast path");
  assert.equal(await fs.readFile(smallPath, "utf8"), '{"a":1}\n');
  assert.equal((await fs.stat(smallPath)).mode & 0o777, 0o644);

  // 1b. Empty-file create & update via POSIX CAS works cleanly
  const emptyPath = path.join(env.remoteHomeDir, ".claude", "empty.txt");
  await env.ports.writeTextFile(emptyPath, "", null);
  assert.equal(await fs.readFile(emptyPath, "utf8"), "");
  await env.ports.writeTextFile(emptyPath, "non-empty\n", "");
  assert.equal(await fs.readFile(emptyPath, "utf8"), "non-empty\n");

  // 2. Full 52.8KB runner.mjs create + update with matching 52.8KB expected (hashed, never raw in argv!)
  const runnerPath = path.join(
    env.remoteHomeDir,
    ".config",
    "herdr-app",
    "data",
    "herdr-works",
    "status-bar-editor",
    "runtime",
    "runner.mjs"
  );
  await env.ports.writeTextFile(runnerPath, runnerSrc, null);
  assert.equal(await fs.readFile(runnerPath, "utf8"), runnerSrc);
  assert.equal((await fs.stat(runnerPath)).mode & 0o777, 0o644);

  // Set custom mode 0640 and update with matching expected -> mode 0640 preserved
  await fs.chmod(runnerPath, 0o640);
  const runnerV2 = `${runnerSrc}\n// v2 marker 世界 🚀\n`;
  await env.ports.writeTextFile(runnerPath, runnerV2, runnerSrc);
  assert.equal(await fs.readFile(runnerPath, "utf8"), runnerV2);
  assert.equal((await fs.stat(runnerPath)).mode & 0o777, 0o640, "custom 0640 mode must be preserved on multi-chunk update");

  // 3. CAS conflict on 52.8KB file -> exit 3 (CAS_CONFLICT), leaves disk intact AND deletes temp file
  await assert.rejects(
    () => env.ports.writeTextFile(runnerPath, `${runnerSrc}\n// stale write\n`, runnerSrc),
    (err) => err && err.code === "CAS_CONFLICT"
  );
  assert.equal(await fs.readFile(runnerPath, "utf8"), runnerV2);
  const runtimeDirEntries = await fs.readdir(path.dirname(runnerPath));
  assert.equal(
    runtimeDirEntries.some((n) => n.includes(".sbe.tmp.")),
    false,
    "CAS conflict must leave zero .sbe.tmp.* files behind"
  );

  // 4. Full 41.1KB Pi extension create & update
  const piExtPath = path.join(env.remoteHomeDir, ".pi", "agent", "extensions", "herdr-status-bar.js");
  await env.ports.writeTextFile(piExtPath, piExtSrc, null);
  assert.equal(await fs.readFile(piExtPath, "utf8"), piExtSrc);

  // 5. Transport enforces caller-specified { mode: "0600" } (NOT hardcoded path magic!)
  const unstyledPath = path.join(env.remoteHomeDir, ".gemini", "antigravity-cli", "default-mode.json");
  await env.ports.writeTextFile(unstyledPath, '{"default":true}\n', null);
  assert.equal((await fs.stat(unstyledPath)).mode & 0o777, 0o644, "generic transport defaults to 0644 without mode option");

  const secretPath = path.join(env.remoteHomeDir, "custom", "secret.json");
  await env.ports.writeTextFile(secretPath, '{"secret":1}\n', null, { mode: "0600" });
  assert.equal((await fs.stat(secretPath)).mode & 0o777, 0o600, "explicit { mode: '0600' } applies on new file");
  await env.ports.writeTextFile(secretPath, '{"secret":2}\n', '{"secret":1}\n');
  assert.equal((await fs.stat(secretPath)).mode & 0o777, 0o600, "existing 0600 mode preserved on update");

  const multiChunkSecretPath = path.join(env.remoteHomeDir, "custom", "large-secret.txt");
  await env.ports.writeTextFile(multiChunkSecretPath, "s".repeat(9500), null, { mode: "0600" });
  assert.equal(
    (await fs.stat(multiChunkSecretPath)).mode & 0o777,
    0o600,
    "explicit { mode: '0600' } applies on newly created multi-chunk file"
  );

  // Invalid mode rejected synchronously before exec
  const callsBeforeBadMode = env.execCalls.length;
  await assert.rejects(
    () => env.ports.writeTextFile(secretPath, '{"bad":true}\n', null, { mode: "0600;id" }),
    /Invalid POSIX file mode/i
  );
  assert.equal(env.execCalls.length, callsBeforeBadMode);

  // Antigravity adapter passes { mode: "0600" } on remote Apply -> settings.json created with 0600
  const spec = createDefaultSpec("2026-12-12T00:00:00.000Z");
  const agyPlan = await antigravityAdapter.planApply(env.ports, spec, { runtimeOverride: process.execPath });
  await antigravityAdapter.apply(env.ports, spec, agyPlan);
  const agyPath = antigravityAdapter.configPath(env.ports);
  assert.equal((await fs.stat(agyPath)).mode & 0o777, 0o600, "antigravityAdapter.apply must create settings.json with 0600");

  // 6. Full remote Run Real Test for claude, antigravity, and pi under strict 8,191-char cap!
  for (const targetId of ["claude", "antigravity", "pi"]) {
    const res = await runRealTestForTarget({
      ports: env.ports,
      spec,
      targetId,
      previewScenarioId: "working",
      previewColumns: 120,
    });
    assert.equal(res.ok, true, `${targetId} remote real test failed: ${res.error || res.stderr}`);
    assert.ok(stripAnsi(res.stdout).length > 0, `${targetId} remote real test produced empty output`);
  }

  // Every single exec invocation stayed strictly below 8,000 chars (well under 8,191 cap)!
  assert.ok(
    env.getMaxObservedCmdChars() < 8000,
    `max observed exec cmdline was ${env.getMaxObservedCmdChars()} chars (expected < 8000)`
  );

  // 7. Mid-chunk failure cleans up staged temp file on disk
  let failedChunk = false;
  const failEnv = await createWindowsToRemotePosixEnv(t, {
    machine: "flaky-ssh",
    failOnCall: (callIndex) => {
      if (callIndex === 2 && !failedChunk) {
        failedChunk = true;
        return { code: 255, stdout: "", stderr: "SSH connection reset mid-chunk" };
      }
      return undefined;
    },
  });
  const failTarget = path.join(failEnv.remoteHomeDir, "runtime", "runner.mjs");
  await assert.rejects(
    () => writeTextFileCas(failEnv.runtime, failTarget, runnerSrc, null, { on: "flaky-ssh" }),
    /SSH connection reset mid-chunk/
  );
  const leftover = await fs.readdir(path.dirname(failTarget));
  assert.equal(
    leftover.some((n) => n.includes(".sbe.tmp.")),
    false,
    "mid-chunk failure must clean up staged temp file"
  );
});

test("Native Windows 11 host: resolveNodeRuntime (where.exe .exe preference, bun.exe, PowerShell fallback) never calls sh", async () => {
  // Case 1: where.exe node returns extensionless shim before node.exe -> prefers .exe
  const calls1 = [];
  const winPorts1 = {
    platform: "win32",
    isRemote: false,
    home: () => "C:\\Users\\alice",
    exec: async (cmd, args, opts) => {
      assert.notEqual(cmd, "sh", "Windows resolveNodeRuntime must never invoke sh");
      calls1.push({ cmd, args, opts });
      if (cmd === "where.exe" && args[0] === "node") {
        return {
          code: 0,
          stdout: "C:\\nvm4w\\nodejs\\node\r\nC:\\nvm4w\\nodejs\\node.exe\r\n",
          stderr: "",
        };
      }
      return { code: 1, stdout: "", stderr: "" };
    },
  };
  const rt1 = await resolveNodeRuntime(winPorts1);
  assert.equal(rt1.runtimeName, "node");
  assert.equal(rt1.runtimePath, "C:\\nvm4w\\nodejs\\node.exe");
  assert.equal(rt1.error, null);
  assert.equal(calls1.length, 1);
  assert.equal(calls1[0].cmd, "where.exe");

  // Case 2: where.exe node fails, where.exe bun succeeds -> returns bun.exe
  const calls2 = [];
  const winPorts2 = {
    platform: "win32",
    isRemote: false,
    home: () => "C:\\Users\\alice",
    exec: async (cmd, args) => {
      assert.notEqual(cmd, "sh");
      calls2.push({ cmd, args });
      if (cmd === "where.exe" && args[0] === "bun") {
        return { code: 0, stdout: "C:\\Users\\alice\\.bun\\bin\\bun.exe\r\n", stderr: "" };
      }
      return { code: 1, stdout: "", stderr: "INFO: Could not find files for the given pattern(s)." };
    },
  };
  const rt2 = await resolveNodeRuntime(winPorts2);
  assert.equal(rt2.runtimeName, "bun");
  assert.equal(rt2.runtimePath, "C:\\Users\\alice\\.bun\\bin\\bun.exe");
  assert.equal(rt2.error, null);
  assert.deepEqual(
    calls2.map((c) => `${c.cmd} ${c.args[0]}`),
    ["where.exe node", "where.exe bun"]
  );

  // Case 3: both where.exe fail -> PowerShell fallback succeeds and probes standard Windows install locations
  const calls3 = [];
  let capturedPsScript = "";
  const winPorts3 = {
    platform: "win32",
    isRemote: false,
    home: () => "C:\\Users\\alice",
    exec: async (cmd, args) => {
      assert.notEqual(cmd, "sh");
      calls3.push({ cmd, args });
      if (cmd === "powershell.exe") {
        assert.equal(args[0], "-NoProfile");
        assert.equal(args[1], "-NonInteractive");
        assert.equal(args[2], "-Command");
        capturedPsScript = args[3];
        return { code: 0, stdout: "__SBE_RT__node|C:\\Program Files\\nodejs\\node.exe\r\n", stderr: "" };
      }
      return { code: 1, stdout: "", stderr: "" };
    },
  };
  const rt3 = await resolveNodeRuntime(winPorts3);
  assert.equal(rt3.runtimeName, "node");
  assert.equal(rt3.runtimePath, "C:\\Program Files\\nodejs\\node.exe");
  assert.equal(rt3.error, null);
  assert.equal(calls3[2].cmd, "powershell.exe");

  for (const needle of [
    "Get-Command",
    "ProgramFiles",
    "ProgramFiles(x86)",
    "LOCALAPPDATA",
    "NVM_SYMLINK",
    "C:\\nvm4w\\nodejs\\node.exe",
    "nvm\\*\\node.exe",
    "C:\\nvm4w\\v*\\node.exe",
    ".volta\\bin\\node.exe",
    "fnm",
    "scoop\\shims\\node.exe",
    "mise\\shims\\node.exe",
    ".bun\\bin\\bun.exe",
  ]) {
    assert.ok(capturedPsScript.includes(needle), `PowerShell runtime lookup script missing ${needle}`);
  }
});

test("Windows path helpers, runtime/test path helpers, shell quoting, managed runner detection, and renderer/Codex cwd formatting", async () => {
  // isWindowsPath & isWindowsHost
  assert.equal(isWindowsPath("C:\\Users\\alice"), true);
  assert.equal(isWindowsPath("D:/Projects/my-app"), true);
  assert.equal(isWindowsPath("\\\\server\\share\\file.json"), true);
  assert.equal(isWindowsPath("/Users/alice/.claude"), false);
  assert.equal(isWindowsHost({ platform: "win32" }), true);
  assert.equal(isWindowsHost({ platform: "windows" }), true);
  assert.equal(isWindowsHost({ platform: "win32", isRemote: true }), false);
  assert.equal(isWindowsHost({ platform: "darwin" }), false);
  assert.equal(isWindowsHost({ home: () => "C:\\Users\\alice" }), true);
  assert.equal(isWindowsHost({ home: () => "/Users/alice" }), false);

  // stripTrailingSlash & dirnameOf
  assert.equal(stripTrailingSlash("/"), "/");
  assert.equal(stripTrailingSlash("/Users/alice/"), "/Users/alice");
  assert.equal(stripTrailingSlash("C:\\"), "C:\\");
  assert.equal(stripTrailingSlash("C:/"), "C:/");
  assert.equal(stripTrailingSlash("C:\\Users\\alice\\"), "C:\\Users\\alice");
  assert.equal(dirnameOf("/a/b/c"), "/a/b");
  assert.equal(dirnameOf("/a"), "/");
  assert.equal(dirnameOf("/"), "/");
  assert.equal(dirnameOf("C:\\Users\\alice\\.claude\\settings.json"), "C:\\Users\\alice\\.claude");
  assert.equal(dirnameOf("C:\\Users\\alice/.claude/settings.json"), "C:\\Users\\alice/.claude");
  assert.equal(dirnameOf("C:\\foo"), "C:\\");
  assert.equal(dirnameOf("C:/foo"), "C:/");
  assert.equal(dirnameOf("C:\\"), "C:\\");

  // getRuntimeDir, resolveRuntimeTestPaths & makeCasError
  assert.equal(
    getRuntimeDir("/Users/alice/.config/herdr-app/"),
    "/Users/alice/.config/herdr-app/data/herdr-works/status-bar-editor"
  );
  assert.equal(
    getRuntimeDir({ appHome: () => "C:\\Users\\alice\\AppData\\Roaming\\herdr-app\\" }),
    "C:\\Users\\alice\\AppData\\Roaming\\herdr-app/data/herdr-works/status-bar-editor"
  );
  const testPaths = resolveRuntimeTestPaths({ getRuntimeDir: () => "/home/dev/.config/herdr-app/data/herdr-works/status-bar-editor/" });
  assert.equal(testPaths.runtimeDir, "/home/dev/.config/herdr-app/data/herdr-works/status-bar-editor/runtime");
  assert.equal(testPaths.testRunnerPath, `${testPaths.runtimeDir}/.test-runner.mjs`);
  assert.equal(testPaths.testRunnerHarnessPath, `${testPaths.runtimeDir}/.test-runner-harness.mjs`);
  assert.equal(testPaths.testSpecPath, `${testPaths.runtimeDir}/.test-spec.json`);
  assert.equal(testPaths.testPayloadPath, `${testPaths.runtimeDir}/.test-payload.json`);
  assert.equal(testPaths.testPiExtPath, `${testPaths.runtimeDir}/.test-pi-ext.mjs`);
  assert.equal(testPaths.testPiHarnessPath, `${testPaths.runtimeDir}/.test-pi-harness.mjs`);
  const casErr = makeCasError("/tmp/a.json");
  assert.equal(casErr.code, "CAS_CONFLICT");
  assert.match(casErr.message, /\/tmp\/a\.json/);

  // contractHomePath
  assert.equal(
    contractHomePath("C:\\Users\\alice\\.claude\\settings.json", "C:\\Users\\alice"),
    "~/.claude/settings.json"
  );
  assert.equal(
    contractHomePath("c:\\users\\alice/.codex/config.toml", "C:\\Users\\alice\\"),
    "~/.codex/config.toml"
  );
  assert.equal(contractHomePath("C:\\Users\\alice", "C:\\Users\\alice\\"), "~");
  assert.equal(contractHomePath("D:\\work\\repo", "C:\\Users\\alice"), "D:\\work\\repo");

  // editorDataPaths handles trailing backslash on Windows appHome and omits dead test*Path fields
  const winData = editorDataPaths("C:\\Users\\alice\\AppData\\Roaming\\herdr-app\\");
  assert.deepEqual(Object.keys(winData).sort(), [
    "backupsDir",
    "rootDir",
    "runnerPath",
    "runtimeDir",
    "snapshotsDir",
    "specPath",
  ]);
  assert.equal(
    winData.runnerPath,
    "C:\\Users\\alice\\AppData\\Roaming\\herdr-app/data/herdr-works/status-bar-editor/runtime/runner.mjs"
  );

  // Claude & Antigravity planApply / inspect verify Windows and POSIX shell quoting + managed runner detection
  const spec = createDefaultSpec("2026-12-13T00:00:00.000Z");
  const makeWinPorts = ({
    home = "C:\\Users\\alice",
    appHome = "C:\\Users\\alice\\AppData\\Roaming\\herdr-app",
    rawText = null,
  } = {}) => ({
    platform: "win32",
    home: () => home,
    appHome: () => appHome,
    readTextFile: async () => rawText,
  });

  // Claude on Windows normalizes \ -> / (no doubled backslashes!) and inspects as managed
  const claudeWinPlan = await claudeAdapter.planApply(makeWinPorts(), spec, {
    runtimeOverride: "C:\\Program Files\\nodejs\\node.exe",
  });
  const claudeCmd = JSON.parse(claudeWinPlan.nextRawText).statusLine.command;
  assert.equal(
    claudeCmd,
    '"C:/Program Files/nodejs/node.exe" "C:/Users/alice/AppData/Roaming/herdr-app/data/herdr-works/status-bar-editor/runtime/runner.mjs" --agent=claude'
  );
  assert.equal(claudeCmd.includes("\\\\"), false, "Windows command must not double-escape backslashes");
  assert.equal(
    (
      await claudeAdapter.inspect(
        makeWinPorts({ rawText: JSON.stringify({ statusLine: { type: "command", command: claudeCmd } }) })
      )
    ).adoptionState,
    "managed"
  );

  // Claude on POSIX escapes shell metacharacters ($ in runtime path)
  const claudePosixPlan = await claudeAdapter.planApply(
    {
      platform: "darwin",
      home: () => "/Users/alice",
      appHome: () => "/Users/alice/.config/herdr-app",
      readTextFile: async () => null,
    },
    spec,
    { runtimeOverride: "/Users/alice/my $dir/node" }
  );
  assert.equal(
    JSON.parse(claudePosixPlan.nextRawText).statusLine.command,
    '"/Users/alice/my \\$dir/node" "/Users/alice/.config/herdr-app/data/herdr-works/status-bar-editor/runtime/runner.mjs" --agent=claude'
  );

  // Antigravity on Windows emits quote-free pure-backslash .cmd path and detects it case-insensitively
  const agyWinPlan = await antigravityAdapter.planApply(makeWinPorts(), spec, {
    runtimeOverride: "C:\\nvm4w\\nodejs\\node.exe",
  });
  const agyCmd = JSON.parse(agyWinPlan.nextRawText).statusLine.command;
  assert.equal(
    agyCmd,
    "C:\\Users\\alice\\AppData\\Roaming\\herdr-app\\data\\herdr-works\\status-bar-editor\\runtime\\antigravity.cmd"
  );
  assert.equal(agyCmd.includes('"'), false, "Windows Antigravity command must be quote-free for Go cmd /c");
  assert.equal(agyCmd.includes("/"), false, "Windows Antigravity command must use pure backslashes");
  assert.equal(
    (
      await antigravityAdapter.inspect(
        makeWinPorts({ rawText: JSON.stringify({ statusLine: { type: "command", command: agyCmd } }) })
      )
    ).adoptionState,
    "managed"
  );
  assert.equal(
    (
      await antigravityAdapter.inspect(
        makeWinPorts({ rawText: JSON.stringify({ statusLine: { type: "command", command: agyCmd.toUpperCase() } }) })
      )
    ).adoptionState,
    "managed",
    "Windows .cmd needle detection must be case-insensitive"
  );

  // POSIX Antigravity command stays unchanged (quoted runner command) and inspects as managed
  const posixAgyPorts = {
    platform: "darwin",
    home: () => "/Users/alice",
    appHome: () => "/Users/alice/.config/herdr-app",
    readTextFile: async () => null,
  };
  const posixAgyPlan = await antigravityAdapter.planApply(posixAgyPorts, spec, {
    runtimeOverride: "/usr/local/bin/node",
  });
  const posixAgyCmd = JSON.parse(posixAgyPlan.nextRawText).statusLine.command;
  assert.equal(
    posixAgyCmd,
    '"/usr/local/bin/node" "/Users/alice/.config/herdr-app/data/herdr-works/status-bar-editor/runtime/runner.mjs" --agent=antigravity'
  );
  assert.equal(
    (
      await antigravityAdapter.inspect({
        ...posixAgyPorts,
        readTextFile: async () => JSON.stringify({ statusLine: { type: "command", command: posixAgyCmd } }),
      })
    ).adoptionState,
    "managed"
  );

  // claudeAdapter & antigravityAdapter inspect classify legacy Windows backslash runner commands as managed
  const backslashCmd =
    '"C:\\nvm4w\\nodejs\\node.exe" "C:\\Users\\alice\\AppData\\Roaming\\herdr-app\\data\\herdr-works\\status-bar-editor\\runtime\\runner.mjs" --agent=claude';
  const legacyBackslashPorts = makeWinPorts({
    rawText: JSON.stringify({ statusLine: { type: "command", command: backslashCmd } }),
  });
  assert.equal((await claudeAdapter.inspect(legacyBackslashPorts)).adoptionState, "managed");
  assert.equal((await antigravityAdapter.inspect(legacyBackslashPorts)).adoptionState, "managed");

  // Renderer formatPath (cwd segment) & Codex items with Windows paths
  const state = normalizePayload("claude", {
    workspace: {
      current_dir: "C:\\Users\\alice\\Projects\\my-app\\",
      project_dir: "C:\\Users\\alice\\Projects\\my-app",
    },
  });
  const baseSeg = formatSegment(createSegment("cwd", { options: { mode: "basename" } }), state, {});
  const shortSeg = formatSegment(createSegment("cwd", { options: { mode: "short" } }), state, {});
  const fullSeg = formatSegment(createSegment("cwd", { options: { mode: "full" } }), state, {});
  assert.equal(baseSeg.text, "my-app");
  assert.equal(shortSeg.text, "…/Projects/my-app");
  assert.equal(fullSeg.text, "C:\\Users\\alice\\Projects\\my-app");

  const rootState = normalizePayload("claude", { cwd: "C:\\" });
  assert.equal(formatSegment(createSegment("cwd", { options: { mode: "full" } }), rootState, {}).text, "C:\\");
  assert.equal(formatSegment(createSegment("cwd", { options: { mode: "basename" } }), rootState, {}).text, "C:");

  assert.equal(formatCodexPreviewItem("current-dir", state, "working").text, "~/Projects/my-app");
  assert.equal(formatCodexPreviewItem("project-name", state, "working").text, "my-app");
});

test("Native Windows 11 host: writeTextFileCas & PowerShell mkdir/unlink fallbacks chunk safely (< 8,000 chars), handle special paths, enforce CAS, and clean temp files", async (t) => {
  const env = await createSimulatedWindowsPowerShellEnv(t);
  assert.equal(env.ports.platform, "win32");

  // 1. Tricky path with spaces, CJK, $, &, quotes, and semicolon (Base64-encoded so PS never misparses)
  const trickyPath = "C:\\Users\\alice 世界\\My $App & 'Docs';1\\.claude\\settings.json";
  const initialJson = '{"statusLine":{"type":"command","command":"\\"C:/nvm4w/nodejs/node.exe\\""}}\n';
  const callsBeforeSingle = env.execCalls.length;
  await env.ports.writeTextFile(trickyPath, initialJson, null, { mode: "0600" });
  assert.equal(env.execCalls.length - callsBeforeSingle, 1, "small Windows write should use single-shot");

  const writtenBytes = await fs.readFile(env.mapVirtualPath(trickyPath));
  assert.equal(writtenBytes.toString("utf8"), initialJson);
  // Verify UTF-8 NO BOM
  assert.notDeepEqual(Array.from(writtenBytes.subarray(0, 3)), [0xef, 0xbb, 0xbf]);

  // 1b. Empty-file create & update via Windows PowerShell CAS works cleanly with NO BOM
  const emptyWinPath = "C:\\Users\\alice\\empty.txt";
  await env.ports.writeTextFile(emptyWinPath, "", null);
  assert.equal((await fs.readFile(env.mapVirtualPath(emptyWinPath))).length, 0);
  await env.ports.writeTextFile(emptyWinPath, "ok\n", "");
  assert.equal(await fs.readFile(env.mapVirtualPath(emptyWinPath), "utf8"), "ok\n");

  // 2. Multi-chunk 52.8KB runner.mjs write + matching CAS update
  const runnerSrc = buildManagedRunnerSource();
  const winRunnerPath = "C:\\Users\\alice\\AppData\\Roaming\\herdr-app\\data\\herdr-works\\status-bar-editor\\runtime\\runner.mjs";
  await env.ports.writeTextFile(winRunnerPath, runnerSrc, null);
  assert.equal(await fs.readFile(env.mapVirtualPath(winRunnerPath), "utf8"), runnerSrc);

  const runnerV2 = `${runnerSrc}\n// win-v2 世界\n`;
  await env.ports.writeTextFile(winRunnerPath, runnerV2, runnerSrc);
  assert.equal(await fs.readFile(env.mapVirtualPath(winRunnerPath), "utf8"), runnerV2);

  // 3. CAS conflict (exit 3) leaves disk intact and deletes staged temp file
  await assert.rejects(
    () => writeTextFileCas(env.runtime, winRunnerPath, `${runnerSrc}\n// stale\n`, runnerSrc, { platform: "win32" }),
    (err) => err && err.code === "CAS_CONFLICT"
  );
  assert.equal(await fs.readFile(env.mapVirtualPath(winRunnerPath), "utf8"), runnerV2);
  const winRuntimeFiles = await fs.readdir(path.dirname(env.mapVirtualPath(winRunnerPath)));
  assert.equal(winRuntimeFiles.some((n) => n.includes(".sbe.tmp.")), false);

  // 4. mkdir & unlink fallbacks use PowerShell with Base64 paths (never POSIX mkdir/rm)
  const extraDir = "C:\\Users\\alice 世界\\extra $dir";
  await env.ports.mkdir(extraDir, { recursive: true });
  assert.equal((await fs.stat(env.mapVirtualPath(extraDir))).isDirectory(), true);
  await env.ports.unlink(trickyPath);
  await assert.rejects(() => fs.access(env.mapVirtualPath(trickyPath)));

  // Every PowerShell exec call stayed strictly below 8,000 chars!
  assert.ok(
    env.getMaxObservedCmdChars() < 8000,
    `max Windows PowerShell cmdline was ${env.getMaxObservedCmdChars()} chars (expected < 8000)`
  );

  // 5. Mid-chunk failure cleans up staged temp file on Windows
  let failedChunk = false;
  const failEnv = await createSimulatedWindowsPowerShellEnv(t, {
    failOnCall: (callIndex) => {
      if (callIndex === 2 && !failedChunk) {
        failedChunk = true;
        return { code: 1, stdout: "", stderr: "disk full" };
      }
      return undefined;
    },
  });
  const failPath = "C:\\Users\\alice\\AppData\\Roaming\\herdr-app\\runtime\\runner.mjs";
  await assert.rejects(
    () => writeTextFileCas(failEnv.runtime, failPath, runnerSrc, null, { platform: "win32" }),
    /disk full/
  );
  const failFiles = await fs.readdir(path.dirname(failEnv.mapVirtualPath(failPath)));
  assert.equal(failFiles.some((n) => n.includes(".sbe.tmp.")), false);
});

test("Native Windows 11 host: runRealTestForTarget runs Claude & Antigravity via .test-runner-harness.mjs (zero sh calls) and cleans up all temp files", async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "sbe-win-realtest-"));
  const homeDir = path.join(root, "home");
  const appHomeDir = path.join(root, "appHome");
  await fs.mkdir(homeDir, { recursive: true });
  await fs.mkdir(appHomeDir, { recursive: true });
  t.after(async () => {
    await fs.rm(root, { recursive: true, force: true });
  });

  const execCalls = [];
  const winPorts = {
    machine: null,
    isRemote: false,
    platform: "win32",
    home: () => homeDir,
    getHomeDir: () => homeDir,
    appHome: () => appHomeDir,
    getRuntimeDir: () => `${appHomeDir}/data/herdr-works/status-bar-editor`,
    now: () => Date.now(),
    readTextFile: async (filePath) => {
      try {
        return await fs.readFile(filePath, "utf8");
      } catch (err) {
        if (err && err.code === "ENOENT") return null;
        throw err;
      }
    },
    writeTextFile: async (filePath, text) => {
      await fs.mkdir(path.dirname(filePath), { recursive: true });
      await fs.writeFile(filePath, text, "utf8");
      return null;
    },
    mkdir: async (dirPath, opts) => fs.mkdir(dirPath, opts),
    readdir: async (dirPath, opts) => fs.readdir(dirPath, opts),
    unlink: async (filePath) => fs.rm(filePath, { force: true }),
    exec: async (cmd, args = [], opts = {}) => {
      assert.notEqual(cmd, "sh", "Windows Run Real Test must NEVER call POSIX sh");
      execCalls.push({ cmd, args, opts });
      if (cmd === "where.exe" && args[0] === "node") {
        // Return real Node binary so the harness actually executes end-to-end!
        return { code: 0, stdout: `${process.execPath}\r\n`, stderr: "" };
      }
      return new Promise((resolve, reject) => {
        const child = spawn(cmd, args, {
          stdio: ["ignore", "pipe", "pipe"],
        });
        let stdout = "";
        let stderr = "";
        child.stdout.on("data", (d) => {
          stdout += d.toString("utf8");
        });
        child.stderr.on("data", (d) => {
          stderr += d.toString("utf8");
        });
        child.on("error", reject);
        child.on("close", (code) => resolve({ code: code ?? 1, stdout, stderr }));
      });
    },
  };

  const spec = createDefaultSpec("2026-12-12T00:00:00.000Z");
  const runtimeDir = path.join(appHomeDir, "data", "herdr-works", "status-bar-editor", "runtime");

  for (const targetId of ["claude", "antigravity"]) {
    const res = await runRealTestForTarget({
      ports: winPorts,
      spec,
      targetId,
      previewScenarioId: "working",
      previewColumns: 120,
    });
    assert.equal(res.ok, true, `${targetId} Windows real test failed: ${res.error || res.stderr}`);
    assert.ok(stripAnsi(res.stdout).length > 0, `${targetId} Windows real test returned empty stdout`);
    assert.equal(res.runtimeName, "node");
    assert.equal(res.runtimePath, process.execPath);

    // Verify all ephemeral files including .test-runner-harness.mjs were cleaned up
    const remaining = await fs.readdir(runtimeDir);
    assert.deepEqual(
      remaining.filter((f) => f.startsWith(".test-")),
      [],
      `${targetId} must clean up all .test-* ephemeral files including .test-runner-harness.mjs`
    );
  }

  // Confirm harness was executed directly via Node (not sh)
  const harnessExecs = execCalls.filter(
    (c) => c.cmd === process.execPath && c.args.some((a) => String(a).endsWith(".test-runner-harness.mjs"))
  );
  assert.equal(harnessExecs.length, 2, "both claude and antigravity should run via .test-runner-harness.mjs");
  assert.equal(execCalls.some((c) => c.cmd === "sh"), false);
});

test("Target Host transport seam invariant: narrowed export surface, zero Target path hardcoding, and full temp-host-ports HostPorts parity", async (t) => {
  // 1. Narrowed export surface of core/host-scripts.js (14 genuine transport & path symbols)
  assert.deepEqual(Object.keys(hostScripts).sort(), [
    "MAX_CAS_PAYLOAD_BYTES",
    "contractHomePath",
    "createHostPortsWithRuntime",
    "createRemoteHostPortsWithRuntime",
    "dirnameOf",
    "editorDataPaths",
    "getRuntimeDir",
    "isWindowsHost",
    "isWindowsPath",
    "makeCasError",
    "resolveNodeRuntime",
    "resolveRuntimeTestPaths",
    "stripTrailingSlash",
    "writeTextFileCas",
  ]);

  // 2. No Target-specific path hardcoding in transport; no dead createHerdrHostPorts in host-ports.js
  const hostScriptsSrc = await fs.readFile(
    new URL("../mods/status-bar-editor/core/host-scripts.js", import.meta.url),
    "utf8"
  );
  assert.equal(hostScriptsSrc.includes("antigravity-cli"), false, "host-scripts.js must not hardcode Target paths");
  assert.equal(hostScriptsSrc.includes("CAS_WRITE_SCRIPT"), false, "dead CAS_WRITE_SCRIPT must be removed");

  const hostPortsSrc = await fs.readFile(
    new URL("../mods/status-bar-editor/host-ports.js", import.meta.url),
    "utf8"
  );
  assert.equal(hostPortsSrc.includes("createHerdrHostPorts"), false, "unused createHerdrHostPorts must be removed");

  // 3. temp-host-ports.js implements the complete HostPorts contract matching createHostPortsWithRuntime
  const liveShape = createHostPortsWithRuntime({
    platform: "posix",
    home: () => "/Users/alice",
    appHome: () => "/Users/alice/.config/herdr-app",
    readTextFile: async () => null,
    writeTextFile: async () => null,
    fsMkdir: async () => {},
    fsReaddir: async () => [],
    fsUnlink: async () => {},
    exec: async () => ({ code: 0, stdout: "", stderr: "" }),
  });
  const tempPorts = await createTempHostPorts(t);
  for (const key of Object.keys(liveShape)) {
    assert.ok(key in tempPorts, `temp-host-ports.js missing HostPorts field "${key}"`);
    assert.equal(typeof tempPorts[key], typeof liveShape[key], `temp-host-ports.js type mismatch for "${key}"`);
  }
  assert.equal(tempPorts.machine, null);
  assert.equal(tempPorts.isRemote, false);
  assert.equal(tempPorts.getHomeDir(), tempPorts.home());
  assert.equal(tempPorts.getRuntimeDir(), getRuntimeDir(tempPorts.appHome()));
  assert.equal(await tempPorts.resolveRemoteHome(), tempPorts.home());

  // temp-host-ports.js honors { mode: "0600" } on new file creation and preserves existing mode on update
  const modeFile = path.join(tempPorts.home(), "secret-temp.json");
  await tempPorts.writeTextFile(modeFile, '{"v":1}\n', null, { mode: "0600" });
  assert.equal((await fs.stat(modeFile)).mode & 0o777, 0o600);
  await tempPorts.writeTextFile(modeFile, '{"v":2}\n', '{"v":1}\n');
  assert.equal((await fs.stat(modeFile)).mode & 0o777, 0o600);
});

/**
 * Exact JavaScript port of Go 1.27 `syscall/exec_windows.go` `appendEscapeArg` + `makeCmdLine`.
 */
function goAppendEscapeArg(s) {
  if (s.length === 0) return '""';
  let needsBackslash = false;
  let hasSpace = false;
  for (let i = 0; i < s.length; i += 1) {
    const c = s[i];
    if (c === '"' || c === "\\") needsBackslash = true;
    if (c === " " || c === "\t") hasSpace = true;
  }
  if (!needsBackslash && !hasSpace) return s;
  if (!needsBackslash) return `"${s}"`;
  let out = hasSpace ? '"' : "";
  let slashes = 0;
  for (let i = 0; i < s.length; i += 1) {
    const c = s[i];
    if (c === "\\") {
      slashes += 1;
    } else if (c === '"') {
      out += "\\".repeat(slashes) + "\\";
      slashes = 0;
    } else {
      slashes = 0;
    }
    out += c;
  }
  if (hasSpace) {
    out += "\\".repeat(slashes) + '"';
  }
  return out;
}

function goMakeCmdLine(args) {
  return args.map(goAppendEscapeArg).join(" ");
}

/**
 * Simulates Go `exec.Command("cmd", "/c", commandStr)` + Microsoft `cmd /c` Rule 1 / Rule 2
 * quote processing and first command token extraction (`cmd.exe` does NOT treat `\"` as an escape).
 */
function simulateGoCmdSlashC(commandStr, existingExecutables = new Set()) {
  const cmdLine = goMakeCmdLine(["cmd", "/c", commandStr]);
  const payload = cmdLine.slice("cmd /c ".length);

  const quoteIndices = [];
  for (let i = 0; i < payload.length; i += 1) {
    if (payload[i] === '"') quoteIndices.push(i);
  }

  let effective = payload;
  let rule = "rule2-noop";

  // Microsoft cmd /c Rule 1:
  // Preserve quotes iff: no /S, exactly 2 quotes, no &<>()@^| between them,
  // at least one whitespace char between them, and inner string names an executable.
  if (quoteIndices.length === 2 && quoteIndices[0] === 0 && quoteIndices[1] === payload.length - 1) {
    const inner = payload.slice(1, -1);
    const hasSpecial = /[&<>()@^|]/.test(inner);
    const hasSpace = /[ \t]/.test(inner);
    if (!hasSpecial && hasSpace && existingExecutables.has(inner)) {
      rule = "rule1-preserve";
      effective = payload;
    }
  }

  // Microsoft cmd /c Rule 2:
  // If first char is `"`, strip leading `"` and last `"`.
  if (rule !== "rule1-preserve" && payload.startsWith('"')) {
    const lastQ = payload.lastIndexOf('"');
    if (lastQ > 0) {
      effective = payload.slice(1, lastQ) + payload.slice(lastQ + 1);
      rule = "rule2-strip";
    }
  }

  // Extract first command token as cmd.exe does (no backslash escape; unquoted space or `/` delimits)
  let firstToken = "";
  let inQuotes = false;
  let i = 0;
  while (i < effective.length && (effective[i] === " " || effective[i] === "\t")) i += 1;
  for (; i < effective.length; i += 1) {
    const c = effective[i];
    if (c === '"') {
      inQuotes = !inQuotes;
      firstToken += c;
      continue;
    }
    if (!inQuotes && (c === " " || c === "\t" || c === "/")) break;
    firstToken += c;
  }

  const resolvedExecutable =
    firstToken.startsWith('"') && firstToken.endsWith('"') && firstToken.length >= 2
      ? firstToken.slice(1, -1)
      : firstToken;

  return { cmdLine, payload, rule, effective, firstToken, resolvedExecutable };
}

test("Windows Antigravity CLI (agy) Go cmd /c launcher: reproduces legacy quote failure and verifies quote-free .cmd across spaces, CJK, % escaping, and injection guards", async () => {
  const spec = createDefaultSpec("2026-12-13T00:00:00.000Z");
  const planWinAgy = async ({ home, appHome, runtimeOverride }) =>
    antigravityAdapter.planApply(
      {
        platform: "win32",
        home: () => home,
        appHome: () => appHome,
        readTextFile: async () => null,
      },
      spec,
      { runtimeOverride }
    );

  // 1. Legacy quoted command fails under Go syscall.EscapeArg + cmd /c Rule 2 with exact reported token
  const legacyBrokenCmd =
    '"C:/nvm4w/nodejs/node.exe" "C:/Users/Administrator/AppData/Roaming/herdr-app/data/herdr-works/status-bar-editor/runtime/runner.mjs" --agent=antigravity';
  const legacySim = simulateGoCmdSlashC(legacyBrokenCmd);
  assert.equal(legacySim.rule, "rule2-strip");
  assert.equal(
    legacySim.firstToken,
    '\\"C:/nvm4w/nodejs/node.exe\\"',
    "legacy quoted command must reproduce the exact Go cmd /c failure token"
  );

  // 2. Standard path: C:\nvm4w\nodejs\node.exe + C:\Users\Administrator\...
  const adminHome = "C:\\Users\\Administrator";
  const adminAppHome = "C:\\Users\\Administrator\\AppData\\Roaming\\herdr-app";
  const plan1 = await planWinAgy({
    home: adminHome,
    appHome: adminAppHome,
    runtimeOverride: "C:\\nvm4w\\nodejs\\node.exe",
  });
  const cmd1 = JSON.parse(plan1.nextRawText).statusLine.command;
  const expectedCmd1 =
    "C:\\Users\\Administrator\\AppData\\Roaming\\herdr-app\\data\\herdr-works\\status-bar-editor\\runtime\\antigravity.cmd";
  assert.equal(cmd1, expectedCmd1);
  assert.equal(plan1.extraManagedFiles[0].path, expectedCmd1);
  const sim1 = simulateGoCmdSlashC(cmd1, new Set([cmd1]));
  assert.equal(sim1.rule, "rule2-noop");
  assert.equal(sim1.resolvedExecutable, expectedCmd1);
  const bat1 = plan1.extraManagedFiles[0].content;
  assert.equal(bat1, '@echo off\r\n"C:\\nvm4w\\nodejs\\node.exe" "%~dp0runner.mjs" --agent=antigravity\r\n');
  assert.equal(bat1.includes("call "), false, "launcher must not use `call`");

  // 3. Space in Node path: C:\Program Files\nodejs\node.exe + C:\Users\Administrator\...
  const plan2 = await planWinAgy({
    home: adminHome,
    appHome: adminAppHome,
    runtimeOverride: "C:\\Program Files\\nodejs\\node.exe",
  });
  const cmd2 = JSON.parse(plan2.nextRawText).statusLine.command;
  assert.equal(cmd2, expectedCmd1);
  const sim2 = simulateGoCmdSlashC(cmd2, new Set([cmd2]));
  assert.equal(sim2.resolvedExecutable, expectedCmd1);
  const bat2 = plan2.extraManagedFiles[0].content;
  assert.equal(
    bat2,
    '@echo off\r\n"C:\\Program Files\\nodejs\\node.exe" "%~dp0runner.mjs" --agent=antigravity\r\n'
  );

  // 4. Space in BOTH Node path and user profile: C:\Program Files\nodejs\node.exe + C:\Users\John Doe\...
  const plan3 = await planWinAgy({
    home: "C:\\Users\\John Doe",
    appHome: "C:\\Users\\John Doe\\AppData\\Roaming\\herdr-app",
    runtimeOverride: "C:\\Program Files\\nodejs\\node.exe",
  });
  const cmd3 = JSON.parse(plan3.nextRawText).statusLine.command;
  const expectedCmd3 =
    "C:\\Users\\John Doe\\AppData\\Roaming\\herdr-app\\data\\herdr-works\\status-bar-editor\\runtime\\antigravity.cmd";
  assert.equal(cmd3, expectedCmd3);
  const sim3 = simulateGoCmdSlashC(cmd3, new Set([cmd3]));
  assert.equal(
    sim3.payload,
    `"${expectedCmd3}"`,
    "Go EscapeArg adds exactly 1 pair of outer quotes when .cmd path contains spaces"
  );
  assert.equal(sim3.rule, "rule1-preserve", "cmd /c Rule 1 preserves the single outer quote pair");
  assert.equal(sim3.resolvedExecutable, expectedCmd3);

  // 5. CJK username path: pure ASCII .cmd via %USERPROFILE% + "%~dp0runner.mjs"
  const cjkHome = "C:\\Users\\张三";
  const cjkAppHome = "C:\\Users\\张三\\AppData\\Roaming\\herdr-app";
  const cjkRuntime = "C:\\Users\\张三\\.volta\\bin\\node.exe";
  const plan4 = await planWinAgy({ home: cjkHome, appHome: cjkAppHome, runtimeOverride: cjkRuntime });
  const cmd4 = JSON.parse(plan4.nextRawText).statusLine.command;
  const expectedCmd4 =
    "C:\\Users\\张三\\AppData\\Roaming\\herdr-app\\data\\herdr-works\\status-bar-editor\\runtime\\antigravity.cmd";
  assert.equal(cmd4, expectedCmd4);
  const sim4 = simulateGoCmdSlashC(cmd4, new Set([cmd4]));
  assert.equal(sim4.resolvedExecutable, expectedCmd4);

  const bat4 = plan4.extraManagedFiles[0].content;
  assert.equal(
    bat4,
    '@echo off\r\n"%USERPROFILE%\\.volta\\bin\\node.exe" "%~dp0runner.mjs" --agent=antigravity\r\n'
  );
  assert.match(bat4, /^[\x00-\x7f]+$/, "CJK-home launcher must be 100% pure ASCII for CP936/CP932/CP949");

  // Also works when CJK runtime uses forward slashes and homeDir has trailing backslash + % in suffix
  const plan4b = await planWinAgy({
    home: "C:\\Users\\张三\\",
    appHome: cjkAppHome,
    runtimeOverride: "c:/users/张三/100%tools/node.exe",
  });
  assert.equal(
    plan4b.extraManagedFiles[0].content,
    '@echo off\r\n"%USERPROFILE%\\100%%tools\\node.exe" "%~dp0runner.mjs" --agent=antigravity\r\n'
  );

  // 6. Percent escaping in ASCII runtimePath
  const plan5 = await planWinAgy({
    home: adminHome,
    appHome: adminAppHome,
    runtimeOverride: "C:\\tools\\100%node\\bin\\node.exe",
  });
  assert.equal(
    plan5.extraManagedFiles[0].content,
    '@echo off\r\n"C:\\tools\\100%%node\\bin\\node.exe" "%~dp0runner.mjs" --agent=antigravity\r\n'
  );

  // 7. Rejects ", \r, \n in runtimePath to prevent batch injection
  for (const badPath of [
    'C:\\nvm4w\\"evil"\\node.exe',
    "C:\\nvm4w\\node.exe\rcalc.exe",
    "C:\\nvm4w\\node.exe\ncalc.exe",
    "C:\\nvm4w\\node.exe\r\ncalc.exe",
  ]) {
    await assert.rejects(
      () => planWinAgy({ home: adminHome, appHome: adminAppHome, runtimeOverride: badPath }),
      /Invalid runtimePath/
    );
  }
});

test("Native Windows 11 host: antigravityAdapter end-to-end planApply -> apply -> inspect -> legacy upgrade -> reset writes CRLF UTF-8 no-BOM antigravity.cmd while Claude Windows & POSIX Antigravity stay untouched", async (t) => {
  const env = await createSimulatedWindowsPowerShellEnv(t);
  const spec = createDefaultSpec("2026-12-13T00:00:00.000Z");
  const nodeExe = "C:\\Program Files\\nodejs\\node.exe";
  const expectedCmdPath =
    "C:\\Users\\alice\\AppData\\Roaming\\herdr-app\\data\\herdr-works\\status-bar-editor\\runtime\\antigravity.cmd";

  // 1. Fresh Windows Antigravity planApply includes launcher in plan.files right before target-config
  const plan1 = await antigravityAdapter.planApply(env.ports, spec, { runtimeOverride: nodeExe });
  assert.equal(plan1.canConfirm, true);
  assert.deepEqual(
    plan1.files.map((f) => f.role),
    ["spec", "runner", "launcher", "target-config"]
  );
  assert.equal(plan1.files[2].path, expectedCmdPath);
  assert.equal(plan1.files[2].action, "write");
  assert.equal(plan1.extraManagedFiles.length, 1);
  assert.equal(plan1.extraManagedFiles[0].path, expectedCmdPath);

  // 2. Apply writes spec.json, runner.mjs, antigravity.cmd (before settings.json), and settings.json
  const res1 = await antigravityAdapter.apply(env.ports, spec, plan1, {
    timestamp: "2026-12-13T00:00:00.000Z",
  });
  assert.equal(res1.inspection.adoptionState, "managed");
  assert.deepEqual(res1.writtenFiles, [
    plan1.specPath,
    plan1.runnerPath,
    expectedCmdPath,
    plan1.configPath,
  ]);

  // Verify antigravity.cmd on disk: UTF-8 no BOM, CRLF (\r\n), exact batch content
  const cmdBytes = await fs.readFile(env.mapVirtualPath(expectedCmdPath));
  assert.notDeepEqual(Array.from(cmdBytes.subarray(0, 3)), [0xef, 0xbb, 0xbf], "antigravity.cmd must have no UTF-8 BOM");
  const cmdText = cmdBytes.toString("utf8");
  assert.equal(
    cmdText,
    '@echo off\r\n"C:\\Program Files\\nodejs\\node.exe" "%~dp0runner.mjs" --agent=antigravity\r\n'
  );

  // Verify settings.json has quote-free pure-backslash command pointing to antigravity.cmd
  const agySettings = JSON.parse(await fs.readFile(env.mapVirtualPath(plan1.configPath), "utf8"));
  assert.equal(agySettings.statusLine.type, "command");
  assert.equal(agySettings.statusLine.command, expectedCmdPath);
  assert.equal(agySettings.statusLine.command.includes('"'), false);
  assert.equal(agySettings.statusLine.command.includes("/"), false);

  // Inspect confirms managed
  const inspManaged = await antigravityAdapter.inspect(env.ports);
  assert.equal(inspManaged.adoptionState, "managed");
  assert.equal(inspManaged.externalCommand, null);

  // 3. Upgrade from legacy broken quoted command (still classified as managed, no external warning)
  const legacyBrokenSettings = `${JSON.stringify(
    {
      theme: "graphite",
      statusLine: {
        type: "command",
        command:
          '"C:/nvm4w/nodejs/node.exe" "C:/Users/alice/AppData/Roaming/herdr-app/data/herdr-works/status-bar-editor/runtime/runner.mjs" --agent=antigravity',
        enabled: true,
      },
    },
    null,
    2
  )}\n`;
  await fs.writeFile(env.mapVirtualPath(plan1.configPath), legacyBrokenSettings, "utf8");
  await fs.rm(env.mapVirtualPath(expectedCmdPath), { force: true });

  const inspLegacy = await antigravityAdapter.inspect(env.ports);
  assert.equal(inspLegacy.adoptionState, "managed", "legacy broken quoted command must still inspect as managed");

  const upgradePlan = await antigravityAdapter.planApply(env.ports, spec, {
    runtimeOverride: "C:\\nvm4w\\nodejs\\node.exe",
  });
  assert.equal(upgradePlan.canConfirm, true);
  assert.equal(upgradePlan.warnings.length, 0, "upgrading legacy managed command must not warn as external");
  await antigravityAdapter.apply(env.ports, spec, upgradePlan, {
    timestamp: "2026-12-13T00:01:00.000Z",
  });

  const upgradedSettings = JSON.parse(await fs.readFile(env.mapVirtualPath(plan1.configPath), "utf8"));
  assert.equal(upgradedSettings.theme, "graphite", "unrelated settings preserved on upgrade");
  assert.equal(upgradedSettings.statusLine.command, expectedCmdPath);
  assert.equal(
    await fs.readFile(env.mapVirtualPath(expectedCmdPath), "utf8"),
    '@echo off\r\n"C:\\nvm4w\\nodejs\\node.exe" "%~dp0runner.mjs" --agent=antigravity\r\n'
  );

  // 4. planReset -> reset removes managed keys cleanly and preserves unrelated settings
  const resetPlan = await antigravityAdapter.planReset(env.ports);
  assert.equal(resetPlan.canConfirm, true);
  const resetRes = await antigravityAdapter.reset(env.ports, resetPlan);
  assert.equal(resetRes.inspection.adoptionState, "default");
  const afterReset = JSON.parse(await fs.readFile(env.mapVirtualPath(plan1.configPath), "utf8"));
  assert.equal(afterReset.theme, "graphite");
  assert.equal("statusLine" in afterReset, false);

  // 5. Claude Code on Windows still emits Git-Bash-safe quoted "C:/..." and writes NO .cmd launcher
  await fs.rm(env.mapVirtualPath(expectedCmdPath), { force: true });
  const claudePlan = await claudeAdapter.planApply(env.ports, spec, { runtimeOverride: nodeExe });
  assert.equal(claudePlan.canConfirm, true);
  assert.deepEqual(claudePlan.extraManagedFiles, []);
  assert.deepEqual(
    claudePlan.files.map((f) => f.role),
    ["spec", "runner", "target-config"]
  );
  await claudeAdapter.apply(env.ports, spec, claudePlan, {
    timestamp: "2026-12-13T00:02:00.000Z",
  });
  const claudeSettings = JSON.parse(await fs.readFile(env.mapVirtualPath(claudePlan.configPath), "utf8"));
  assert.equal(
    claudeSettings.statusLine.command,
    '"C:/Program Files/nodejs/node.exe" "C:/Users/alice/AppData/Roaming/herdr-app/data/herdr-works/status-bar-editor/runtime/runner.mjs" --agent=claude'
  );
  await assert.rejects(() => fs.access(env.mapVirtualPath(expectedCmdPath)), "Claude apply must not create antigravity.cmd");

  // 6. POSIX Antigravity stays untouched (quoted command, zero extraManagedFiles, no .cmd)
  const posixPorts = await createTempHostPorts(t);
  const posixPlan = await antigravityAdapter.planApply(posixPorts, spec, {
    runtimeOverride: "/usr/local/bin/node",
  });
  assert.deepEqual(posixPlan.extraManagedFiles, []);
  assert.deepEqual(
    posixPlan.files.map((f) => f.role),
    ["spec", "runner", "target-config"]
  );
  await antigravityAdapter.apply(posixPorts, spec, posixPlan, {
    timestamp: "2026-12-13T00:03:00.000Z",
  });
  const posixSettings = JSON.parse(await fs.readFile(posixPlan.configPath, "utf8"));
  assert.equal(
    posixSettings.statusLine.command,
    `"/usr/local/bin/node" "${posixPlan.runnerPath}" --agent=antigravity`
  );
  await assert.rejects(() =>
    fs.access(path.join(path.dirname(posixPlan.runnerPath), "antigravity.cmd"))
  );
});
