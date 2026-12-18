import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";

import { createTempHostPorts } from "./helpers/temp-host-ports.js";
import {
  LOCAL_MACHINE_ID,
  LOCAL_MACHINE_LABEL,
  isLocalMachine,
  listMachinesWithRuntime,
  machineBackupSlug,
  mergeMachineList,
  resolveDefaultMachine,
  sanitizeHostSlug,
} from "../mods/status-bar-editor/core/machines.js";
import {
  MAX_CAS_PAYLOAD_BYTES,
  createRemoteHostPortsWithRuntime,
  editorDataPaths,
  resolveNodeRuntime,
  resolveRuntimeTestPaths,
  writeTextFileCas,
} from "../mods/status-bar-editor/core/host-scripts.js";
import { claudeAdapter } from "../mods/status-bar-editor/core/adapters/claude.js";
import { piAdapter } from "../mods/status-bar-editor/core/adapters/pi.js";
import { createBackupStore } from "../mods/status-bar-editor/core/backups.js";
import { WorkbenchController } from "../mods/status-bar-editor/core/controller.js";
import { createTranslator } from "../mods/status-bar-editor/core/i18n.js";

const en = createTranslator("en").msg;

/**
 * Helper: builds a realistic simulated remote machine backed by an isolated temp directory,
 * executing real POSIX `sh` commands with `{ on: machineName }` verification and zero local fs shortcuts.
 */
async function createSimulatedRemoteEnv(t, machineName, options = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), `sbe-remote-${machineName}-`));
  const remoteHomeDir = path.join(root, "home");
  await fs.mkdir(remoteHomeDir, { recursive: true });
  t.after(async () => {
    await fs.rm(root, { recursive: true, force: true });
  });

  const calls = {
    readTextFile: [],
    exec: [],
    localWriteAttempted: false,
    localMkdirAttempted: false,
  };

  let nowValue = options.nowStart ?? 1710000000000;

  const runtime = {
    now: () => {
      nowValue += 1;
      return nowValue;
    },
    readTextFile: async (filePath, opts) => {
      calls.readTextFile.push({ filePath, opts });
      assert.equal(opts?.on, machineName, "remote readTextFile must pass { on: machine }");
      if (options.delayMs) {
        await new Promise((r) => setTimeout(r, options.delayMs));
      }
      try {
        return await fs.readFile(filePath, "utf8");
      } catch (err) {
        if (err && err.code === "ENOENT") return null;
        throw err;
      }
    },
    writeTextFile: async () => {
      calls.localWriteAttempted = true;
      throw new Error("Remote ports must never call local runtime.writeTextFile");
    },
    fsMkdir: async () => {
      calls.localMkdirAttempted = true;
      throw new Error("Remote ports must never call local runtime.fsMkdir");
    },
    exec: async (cmd, args = [], execOpts = {}) => {
      calls.exec.push({ cmd, args, execOpts });
      assert.equal(execOpts?.on, machineName, "remote exec must pass { on: machine }");
      if (options.delayMs) {
        await new Promise((r) => setTimeout(r, options.delayMs));
      }
      if (options.execOverride) {
        const overridden = await options.execOverride(cmd, args, execOpts);
        if (overridden !== undefined) return overridden;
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

  const homeCache = options.homeCache ?? new Map();
  const ports = createRemoteHostPortsWithRuntime(runtime, {
    machine: machineName,
    remoteHome: options.presetRemoteHome ?? null,
    homeCache,
  });

  return { root, remoteHomeDir, ports, calls, homeCache };
}

test("machines.js: merges live + hc machines, filters temporary entries, resolves default space machine, and sanitizes host slugs", async () => {
  const merged = mergeMachineList(
    [
      { name: null, layout: "ready" },
      { name: "prod-eu", layout: "ready" },
      { name: "staging-box", layout: "loading" },
      { name: "auth-host", layout: "unavailable" },
      { name: "ephemeral-temp", layout: "ready" },
    ],
    {
      machines: [
        { name: "prod-eu", target: "ubuntu@10.0.0.1", state: "connected" },
        { name: "staging-box", target: "dev@10.0.0.2", state: "connected" },
        { name: "auth-host", target: "root@10.0.0.3", state: "needs_login", why: "SSH key passphrase required" },
        { name: "offline-box", target: "dev@10.0.0.4", state: "unreachable", why: "Connection timed out" },
        { name: "ephemeral-temp", target: "tmp@10.0.0.9", state: "connected", temporary: true },
      ],
    }
  );

  // Local always first
  assert.equal(merged[0].id, null);
  assert.equal(merged[0].key, LOCAL_MACHINE_ID);
  assert.equal(merged[0].label, LOCAL_MACHINE_LABEL);
  assert.equal(merged[0].isLocal, true);
  assert.equal(merged[0].isReady, true);
  assert.equal(merged[0].state, "connected");

  // Temporary machine excluded from both hc and live
  assert.equal(merged.some((m) => m.id === "ephemeral-temp"), false);

  // Alphabetical remote order
  assert.deepEqual(
    merged.slice(1).map((m) => m.id),
    ["auth-host", "offline-box", "prod-eu", "staging-box"]
  );

  const authHost = merged.find((m) => m.id === "auth-host");
  assert.equal(authHost.state, "needs_login");
  assert.equal(authHost.isReady, false);
  assert.equal(authHost.why, "SSH key passphrase required");

  const prod = merged.find((m) => m.id === "prod-eu");
  assert.equal(prod.state, "connected");
  assert.equal(prod.isReady, true);
  assert.equal(prod.target, "ubuntu@10.0.0.1");

  const staging = merged.find((m) => m.id === "staging-box");
  assert.equal(staging.state, "loading");
  assert.equal(staging.isReady, false);

  const offline = merged.find((m) => m.id === "offline-box");
  assert.equal(offline.state, "unreachable");
  assert.equal(offline.isReady, false);

  // resolveDefaultMachine picks active space machine if present in machines, else null
  assert.equal(
    resolveDefaultMachine(
      [
        { id: "s1", active: false, machine: "staging-box" },
        { id: "s2", active: true, machine: "prod-eu" },
      ],
      merged
    ),
    "prod-eu"
  );
  assert.equal(
    resolveDefaultMachine([{ id: "s1", active: true, machine: "missing-host" }], merged),
    null
  );
  assert.equal(
    resolveDefaultMachine([{ id: "s1", active: true, machine: null }], merged),
    null
  );

  // Local helpers + slug sanitization safety
  assert.equal(isLocalMachine(null), true);
  assert.equal(isLocalMachine(undefined), true);
  assert.equal(isLocalMachine(LOCAL_MACHINE_ID), true);
  assert.equal(isLocalMachine("dev-vps"), false);
  assert.equal(machineBackupSlug(null), null);
  assert.equal(machineBackupSlug("dev-vps"), "dev-vps");

  const traversalSlug = sanitizeHostSlug("../etc/passwd");
  assert.ok(/^[a-z0-9][a-z0-9_-]{0,63}$/.test(traversalSlug));
  assert.equal(traversalSlug.includes(".."), false);
  assert.equal(traversalSlug.includes("/"), false);

  const dotDotOnly = sanitizeHostSlug("../..");
  assert.ok(/^host-[0-9a-f]{8}$/.test(dotDotOnly));

  const ctrlSlug = sanitizeHostSlug("box\x00\nname");
  assert.ok(/^[a-z0-9][a-z0-9_-]{0,63}$/.test(ctrlSlug));

  const longName = "a".repeat(80);
  const longSlug = sanitizeHostSlug(longName);
  assert.ok(longSlug.length <= 48);
  assert.equal(longSlug, sanitizeHostSlug(longName)); // deterministic

  assert.notEqual(sanitizeHostSlug("team/dev"), sanitizeHostSlug("team_dev"));

  // listMachinesWithRuntime handles missing/failing hc cleanly
  const fallbackList = await listMachinesWithRuntime({
    machines: () => [{ name: "box-1", layout: "ready" }],
    hc: async () => {
      throw new Error("hc not installed");
    },
  });
  assert.equal(fallbackList.length, 2);
  assert.equal(fallbackList[0].isLocal, true);
  assert.equal(fallbackList[1].id, "box-1");
  assert.equal(fallbackList[1].state, "connected");
});

test("host-scripts: remote readdir, payload size guard, and Linux Node lookup paths work on POSIX sh", async (t) => {
  const remote = await createSimulatedRemoteEnv(t, "readdir-box", { presetRemoteHome: null });
  const dir = path.join(remote.remoteHomeDir, "ext-dir");
  await fs.mkdir(path.join(dir, "nested-ext"), { recursive: true });
  await fs.writeFile(path.join(dir, "plain.js"), "export default 1;\n", "utf8");
  await fs.writeFile(path.join(dir, "file with spaces.ts"), "export default 2;\n", "utf8");
  await fs.writeFile(path.join(dir, ".hidden"), "secret\n", "utf8");

  const entries = await remote.ports.readdir(dir);
  const byName = new Map(entries.map((e) => [e.name, e.isDirectory()]));
  assert.equal(byName.get("nested-ext"), true);
  assert.equal(byName.get("plain.js"), false);
  assert.equal(byName.get("file with spaces.ts"), false);
  assert.equal(byName.get(".hidden"), false);

  // Missing directory exits 0 with empty array
  const missingEntries = await remote.ports.readdir(path.join(dir, "no-such-dir"));
  assert.deepEqual(missingEntries, []);

  // Remote payload guard rejects > MAX_CAS_PAYLOAD_BYTES before invoking exec
  let execInvoked = false;
  const remotePorts = createRemoteHostPortsWithRuntime(
    {
      readTextFile: async () => null,
      exec: async () => {
        execInvoked = true;
        return { code: 0, stdout: "", stderr: "" };
      },
    },
    { machine: "linux-box", remoteHome: "/home/dev" }
  );
  const oversized = "x".repeat(MAX_CAS_PAYLOAD_BYTES + 1);
  await assert.rejects(
    () => remotePorts.writeTextFile("/home/dev/big.json", oversized, null),
    (err) => err && err.code === "PAYLOAD_TOO_LARGE"
  );
  assert.equal(execInvoked, false);

  // resolveNodeRuntime discovers Linux paths ($HOME/.local/bin/node and $HOME/.nix-profile/bin/node)
  for (const rel of [".local/bin/node", ".nix-profile/bin/node"]) {
    const fakeHome = await fs.mkdtemp(path.join(os.tmpdir(), "sbe-linux-rt-"));
    t.after(() => fs.rm(fakeHome, { recursive: true, force: true }));
    const binPath = path.join(fakeHome, rel);
    await fs.mkdir(path.dirname(binPath), { recursive: true });
    await fs.writeFile(binPath, "#!/bin/sh\necho ok\n", { mode: 0o755 });

    const maskedPorts = {
      platform: "posix",
      isRemote: true,
      home: () => fakeHome,
      exec: async (cmd, args) => {
        assert.equal(cmd, "sh");
        const sandboxedScript = String(args[1])
          .replaceAll("/opt/homebrew/bin/node", "/nonexistent-hb/node")
          .replaceAll("/usr/local/bin/node", "/nonexistent-ul/node")
          .replaceAll("/usr/bin/node", "/nonexistent-ub/node")
          .replaceAll("/snap/bin/node", "/nonexistent-snap/node")
          .replaceAll("/nix/var/nix/profiles/default/bin/node", "/nonexistent-nix/node")
          .replaceAll("/opt/homebrew/opt/node*/bin/node", "/nonexistent-hbo/node*/bin/node")
          .replaceAll("/usr/local/opt/node*/bin/node", "/nonexistent-ulo/node*/bin/node")
          .replaceAll("/opt/homebrew/bin/bun", "/nonexistent-hb/bun")
          .replaceAll("/usr/local/bin/bun", "/nonexistent-ul/bun");
        const res = spawnSync("/bin/sh", ["-c", sandboxedScript], {
          encoding: "utf8",
          env: { HOME: fakeHome, PATH: "/nonexistent" },
        });
        return { code: res.status ?? 1, stdout: res.stdout, stderr: res.stderr };
      },
    };
    const resolved = await resolveNodeRuntime(maskedPorts);
    assert.equal(resolved.error, null, `${rel} lookup failed: ${resolved.error}`);
    assert.equal(resolved.runtimeName, "node");
    assert.equal(resolved.runtimePath, binPath);
  }
});

test("Remote HostPorts: resolves & caches $HOME, detects remote Pi competing setFooter() extensions via REMOTE_READDIR_SCRIPT", async (t) => {
  const remote = await createSimulatedRemoteEnv(t, "linux-box");

  // Resolve remote $HOME and verify caching
  const home1 = await remote.ports.resolveRemoteHome();
  assert.equal(home1, remote.remoteHomeDir);
  assert.equal(remote.ports.getHomeDir(), remote.remoteHomeDir);
  assert.equal(
    remote.ports.getRuntimeDir(),
    `${remote.remoteHomeDir}/.config/herdr-app/data/herdr-works/status-bar-editor`
  );
  const execCountAfterFirst = remote.calls.exec.length;
  const home2 = await remote.ports.resolveRemoteHome();
  assert.equal(home2, remote.remoteHomeDir);
  assert.equal(remote.calls.exec.length, execCountAfterFirst, "resolveRemoteHome should be cached");

  // Seed remote Pi extensions: one flat file + one nested directory extension that call setFooter()
  const extDir = piAdapter.extensionsDir(remote.ports);
  await fs.mkdir(path.join(extDir, "team-footer"), { recursive: true });
  await fs.writeFile(
    path.join(extDir, "other-ext.js"),
    'export default function(pi) { ctx.ui.setFooter(() => ({ render: () => [] })); }\n',
    "utf8"
  );
  await fs.writeFile(
    path.join(extDir, "team-footer", "index.ts"),
    'export default function(pi) { ctx.ui.setFooter(() => ({ render: () => [] })); }\n',
    "utf8"
  );

  const piInspect = await piAdapter.inspect(remote.ports);
  assert.equal(piInspect.adoptionState, "conflict");
  assert.deepEqual(piInspect.competingExtensions, ["other-ext.js", "team-footer/index.ts"]);
  assert.equal(remote.calls.localWriteAttempted, false);
  assert.equal(remote.calls.localMkdirAttempted, false);

  // Empty/unreachable $HOME throws an actionable error
  const brokenPorts = createRemoteHostPortsWithRuntime(
    {
      readTextFile: async () => null,
      exec: async () => ({ code: 0, stdout: "", stderr: "" }),
    },
    { machine: "broken-box" }
  );
  await assert.rejects(() => brokenPorts.resolveRemoteHome(), /invalid \$HOME|empty/i);
});

test("Dual-Port Controller: applies to remote host while isolating backups on local hosts/<slug>/backups/ and sharing global snapshots", async (t) => {
  const localPorts = await createTempHostPorts(t, { nowStart: 1710001000000 });
  const remote = await createSimulatedRemoteEnv(t, "dev-vps", { nowStart: 1710002000000 });

  // Seed distinct initial Claude configs on Local vs Remote
  const localClaudeCfg = claudeAdapter.configPath(localPorts);
  await fs.mkdir(path.dirname(localClaudeCfg), { recursive: true });
  const origLocalClaude = `${JSON.stringify({ statusLine: { type: "command", command: "~/.claude/local-legacy.sh" } }, null, 2)}\n`;
  await fs.writeFile(localClaudeCfg, origLocalClaude, "utf8");

  const remoteClaudeCfg = path.join(remote.remoteHomeDir, ".claude", "settings.json");
  await fs.mkdir(path.dirname(remoteClaudeCfg), { recursive: true });
  const origRemoteClaude = `${JSON.stringify({ permissions: { allow: ["Read"] }, statusLine: { type: "command", command: "~/.claude/remote-legacy.sh" } }, null, 2)}\n`;
  await fs.writeFile(remoteClaudeCfg, origRemoteClaude, "utf8");

  const machines = mergeMachineList(
    [{ name: "dev-vps", layout: "ready" }],
    [{ name: "dev-vps", target: "dev@10.0.0.5", state: "connected" }]
  );

  const ctrl = new WorkbenchController({
    ports: localPorts,
    localStoragePorts: localPorts,
    listMachines: async () => machines,
    createTargetPorts: async (machineId) => (machineId === "dev-vps" ? remote.ports : localPorts),
  });

  await ctrl.hydrate();
  assert.equal(ctrl.activeMachine, null);
  assert.equal(ctrl.machineStatus, "ready");
  assert.equal(ctrl.inspections.claude.externalCommand, "~/.claude/local-legacy.sh");

  // Save a global snapshot on Local and apply on Local
  ctrl.loadPreset("minimal");
  const globalSnap = await ctrl.saveNamedSnapshot({ name: "Shared Minimal", note: "Cross-host" });
  await ctrl.openApplyModal("claude");
  assert.equal((await ctrl.confirmApply()).ok, true);
  assert.equal(ctrl.backupSummaries.claude.hasOriginal, true);

  // Switch to remote host "dev-vps"
  const switchRes = await ctrl.switchMachine("dev-vps");
  assert.equal(switchRes.ok, true);
  assert.equal(ctrl.activeMachine, "dev-vps");
  assert.equal(ctrl.machineStatus, "ready");
  assert.equal(ctrl.inspections.claude.externalCommand, "~/.claude/remote-legacy.sh");

  // Global snapshot from Local is immediately visible on Remote, while Remote backups start empty!
  assert.equal(ctrl.snapshots.length, 1);
  assert.equal(ctrl.snapshots[0].id, globalSnap.id);
  assert.equal(ctrl.backupSummaries.claude.hasOriginal, false);

  // Load global snapshot into draft and apply to Remote Claude + Pi
  await ctrl.loadSnapshotIntoDraft(globalSnap.id);
  await ctrl.openApplyModal(["claude", "pi"]);
  const applyRes = await ctrl.confirmApply();
  assert.equal(applyRes.ok, true, applyRes.error);

  // Remote target config, remote spec.json, remote runner.mjs, and remote Pi extension were written on Remote
  const remotePaths = editorDataPaths(remote.ports.appHome());
  const writtenRemoteClaude = JSON.parse(await fs.readFile(remoteClaudeCfg, "utf8"));
  assert.ok(writtenRemoteClaude.statusLine.command.includes(remotePaths.runnerPath));
  assert.ok(await fs.readFile(remotePaths.specPath, "utf8"));
  assert.ok(await fs.readFile(remotePaths.runnerPath, "utf8"));
  const remotePiExt = await fs.readFile(piAdapter.configPath(remote.ports), "utf8");
  assert.ok(remotePiExt.includes(remotePaths.specPath));

  // Remote backups are stored on LOCAL appHome under hosts/dev-vps/backups/, NOT on remote disk!
  const localStore = createBackupStore(localPorts);
  const remoteStore = localStore.forHost("dev-vps");
  const remoteBackupLoc = remoteStore.backupPaths("claude");
  assert.ok(remoteBackupLoc.originalPath.includes("/hosts/dev-vps/backups/claude/original.json"));
  const remoteOrig = await remoteStore.readOriginalBackup("claude");
  assert.equal(remoteOrig.content, origRemoteClaude);
  // Local backups remain untouched with Local's original config!
  const localOrig = await localStore.readOriginalBackup("claude");
  assert.equal(localOrig.content, origLocalClaude);
  // Remote machine never had local fs writes or backup files created on it
  assert.equal(remote.calls.localWriteAttempted, false);
  assert.equal(remote.calls.localMkdirAttempted, false);
  await assert.rejects(() => fs.access(path.join(remotePaths.rootDir, "backups")));

  // Run Real Test on remote executes with 10000ms timeout and auto-switches realTestViewMode to "live"
  const rtRes = await ctrl.runRealTest("claude");
  assert.equal(rtRes.ok, true, rtRes.error || rtRes.stderr);
  assert.equal(ctrl.realTestViewMode, "live");
  const rtExec = remote.calls.exec.find((c) => c.args.some((a) => String(a).includes(".test-runner.mjs")));
  assert.ok(rtExec);
  assert.equal(rtExec.execOpts.timeout, 10000);
  // Ephemeral test files cleaned up on remote
  await assert.rejects(() => fs.access(resolveRuntimeTestPaths(remote.ports).testRunnerPath));

  // Restore Original on Remote reads from local hosts/dev-vps/backups and restores remote file verbatim!
  const restoreModal = await ctrl.openRestoreOriginalModal("claude");
  assert.equal(restoreModal.plan.canConfirm, true);
  assert.equal((await ctrl.confirmApply()).ok, true);
  assert.equal(await fs.readFile(remoteClaudeCfg, "utf8"), origRemoteClaude);

  // Scoped createBackupStore also works cleanly
  const store = createBackupStore(localPorts, { hostSlug: "dev-vps" });
  assert.equal((await store.readOriginalBackup("claude")).content, origRemoteClaude);
  assert.equal((await store.listSnapshots()).length, 1);
});

test("Dual-Port Controller: offline / needs_login guard keeps local backups readable and disables remote actions; rapid switch cancels stale hydration", async (t) => {
  const localPorts = await createTempHostPorts(t, { nowStart: 1710003000000 });
  const slowRemote = await createSimulatedRemoteEnv(t, "slow-host", { delayMs: 40 });
  const fastRemote = await createSimulatedRemoteEnv(t, "fast-host", { delayMs: 0 });

  // Pre-seed a remote backup for "login-host" on local storage so we can verify it remains readable while offline!
  const loginBackupDir = createBackupStore(localPorts, { hostSlug: "login-host" }).backupPaths("claude");
  await fs.mkdir(loginBackupDir.historyDir, { recursive: true });
  await fs.writeFile(
    loginBackupDir.originalPath,
    JSON.stringify({
      version: 1,
      kind: "original",
      target: "claude",
      path: "/home/dev/.claude/settings.json",
      existed: true,
      content: '{"statusLine":{"type":"command","command":"~/old.sh"}}\n',
      adoptionState: "external",
      capturedAt: "2026-01-01T00:00:00.000Z",
    }),
    "utf8"
  );

  // Distinct remote Claude configs for race-cancellation check
  const slowClaudeCfg = path.join(slowRemote.remoteHomeDir, ".claude", "settings.json");
  await fs.mkdir(path.dirname(slowClaudeCfg), { recursive: true });
  await fs.writeFile(
    slowClaudeCfg,
    JSON.stringify({ statusLine: { type: "command", command: "~/slow-host.sh" } }),
    "utf8"
  );
  const fastClaudeCfg = path.join(fastRemote.remoteHomeDir, ".claude", "settings.json");
  await fs.mkdir(path.dirname(fastClaudeCfg), { recursive: true });
  await fs.writeFile(
    fastClaudeCfg,
    JSON.stringify({ statusLine: { type: "command", command: "~/fast-host.sh" } }),
    "utf8"
  );

  const machines = mergeMachineList(
    [
      { name: "slow-host", layout: "ready" },
      { name: "fast-host", layout: "ready" },
      { name: "login-host", layout: "unavailable" },
    ],
    [
      { name: "slow-host", target: "dev@10.0.1.1", state: "connected" },
      { name: "fast-host", target: "dev@10.0.1.2", state: "connected" },
      { name: "login-host", target: "dev@10.0.1.3", state: "needs_login", why: "Run ssh login" },
    ]
  );

  const ctrl = new WorkbenchController({
    ports: localPorts,
    localStoragePorts: localPorts,
    listMachines: async () => machines,
    createTargetPorts: async (id) => {
      if (id === "slow-host") return slowRemote.ports;
      if (id === "fast-host") return fastRemote.ports;
      return localPorts;
    },
  });

  await ctrl.hydrate();

  // Switch to needs_login host -> does not crash, surfaces clear state + error, loads local backups!
  const loginSwitch = await ctrl.switchMachine("login-host");
  assert.equal(loginSwitch.ok, false);
  assert.equal(ctrl.activeMachine, "login-host");
  assert.equal(ctrl.machineStatus, "needs_login");
  assert.match(en(ctrl.machineError), /Run ssh login|authentication/i);
  assert.equal(ctrl.backupSummaries.claude.hasOriginal, true);
  assert.equal(ctrl.backupSummaries.claude.original.path, "/home/dev/.claude/settings.json");

  // Remote mutating/test operations are guarded cleanly while offline
  await assert.rejects(() => ctrl.openApplyModal("claude"), /Run ssh login|authentication/i);
  const rtOffline = await ctrl.runRealTest("claude");
  assert.equal(rtOffline.ok, false);
  assert.match(en(rtOffline.error), /Run ssh login|authentication/i);
  await assert.rejects(() => ctrl.openResetTargetModal("claude"), /Run ssh login|authentication/i);

  // Local snapshots drawer still opens safely without throwing
  await ctrl.openSnapshotsDrawer();
  assert.equal(ctrl.snapshotsDrawerOpen, true);
  ctrl.closeSnapshotsDrawer();

  // Rapid race cancellation: start slow-host switch, immediately switch to fast-host!
  const slowPromise = ctrl.switchMachine("slow-host");
  const fastPromise = ctrl.switchMachine("fast-host");
  const [slowOut, fastOut] = await Promise.all([slowPromise, fastPromise]);

  assert.equal(slowOut.cancelled, true);
  assert.equal(fastOut.ok, true);
  assert.equal(ctrl.activeMachine, "fast-host");
  assert.equal(ctrl.machineStatus, "ready");
  assert.equal(ctrl.inspections.claude.externalCommand, "~/fast-host.sh");
});

test("writeTextFileCas preserves existing 0644 file mode on Linux, honors explicit { mode: '0600' }, and rejects CAS conflicts", async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "sbe-cas-mode-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));

  const posixRuntime = {
    platform: "posix",
    exec: async (cmd, args) => {
      const res = spawnSync(cmd, args, { encoding: "utf8" });
      return { code: res.status ?? 1, stdout: res.stdout, stderr: res.stderr };
    },
  };

  const cfgPath = path.join(dir, "settings.json");
  const initial = '{"hello":1}\n';
  const updated = '{"hello":2}\n';
  await fs.writeFile(cfgPath, initial, { encoding: "utf8", mode: 0o644 });
  await fs.chmod(cfgPath, 0o644);

  await writeTextFileCas(posixRuntime, cfgPath, updated, initial);
  assert.equal(await fs.readFile(cfgPath, "utf8"), updated);
  assert.equal((await fs.stat(cfgPath)).mode & 0o777, 0o644, "existing 0644 file mode must be preserved on Linux");

  // Explicit { mode: "0600" } sets 0600 on new file creation and preserves 0600 on subsequent update
  const secretPath = path.join(dir, ".gemini", "antigravity-cli", "settings.json");
  await writeTextFileCas(posixRuntime, secretPath, '{"statusLine":{}}\n', null, { mode: "0600" });
  assert.equal((await fs.stat(secretPath)).mode & 0o777, 0o600);
  await writeTextFileCas(posixRuntime, secretPath, '{"statusLine":{"enabled":true}}\n', '{"statusLine":{}}\n');
  assert.equal((await fs.stat(secretPath)).mode & 0o777, 0o600);

  // Stale expected content must fail with CAS_CONFLICT without touching file
  await assert.rejects(
    () => writeTextFileCas(posixRuntime, cfgPath, '{"hello":3}\n', '{"wrong":true}\n'),
    (err) => err && err.code === "CAS_CONFLICT"
  );
  assert.equal(await fs.readFile(cfgPath, "utf8"), updated);
});

test("Dual-Port Controller: _hydrationSeq guards cancel stale apply modal plans, refreshApplyModal respects busy, and Pi Run Real Test matches Sim for agent_state", async (t) => {
  const localPorts = await createTempHostPorts(t, { nowStart: 1710004000000 });
  const slowRemote = await createSimulatedRemoteEnv(t, "slow-plan", { delayMs: 35 });

  const machines = mergeMachineList(
    [{ name: "slow-plan", layout: "ready" }],
    [{ name: "slow-plan", target: "dev@10.0.2.1", state: "connected" }]
  );

  const ctrl = new WorkbenchController({
    ports: localPorts,
    localStoragePorts: localPorts,
    listMachines: async () => machines,
    createTargetPorts: async (id) => (id === "slow-plan" ? slowRemote.ports : localPorts),
  });

  await ctrl.hydrate();
  await ctrl.switchMachine("slow-plan");

  // Start slow openApplyModal on slow-plan, then immediately switch back to local -> stale modal must NOT open
  const staleModalPromise = ctrl.openApplyModal("claude");
  await ctrl.switchMachine(null);
  const staleOut = await staleModalPromise;
  assert.equal(staleOut, null);
  assert.equal(ctrl.applyModal, null);
  assert.equal(ctrl.activeMachine, null);

  // refreshApplyModal and closeApplyModal must no-op while a real Apply transaction is in-flight
  let releaseWrite = null;
  let notifyWriteStarted = null;
  const writeStarted = new Promise((resolve) => {
    notifyWriteStarted = resolve;
  });
  ctrl.beforeWriteHook = async () => {
    notifyWriteStarted?.();
    await new Promise((resolve) => {
      releaseWrite = resolve;
    });
  };
  const modal = await ctrl.openApplyModal("claude");
  assert.ok(modal);
  const inFlightApply = ctrl.confirmApply();
  await writeStarted;
  assert.equal(ctrl.applyModal.busy, true);
  assert.equal(await ctrl.refreshApplyModal(), null);
  ctrl.closeApplyModal();
  assert.ok(ctrl.applyModal, "closeApplyModal must no-op while Apply is in-flight");
  releaseWrite?.();
  const applyRes = await inFlightApply;
  assert.equal(applyRes.ok, true);
  assert.equal(ctrl.applyModal, null);
  ctrl.beforeWriteHook = null;

  // Pi Run Real Test passes isIdle/hasPendingMessages/hasUI/mode + returns runtimePath
  ctrl.setActiveTab("pi");
  ctrl.setPreviewScenario("working");
  ctrl.addSegment(0, "left", "agent_state");
  const simLines = ctrl.getPreviewProjection().rows.map((r) => r.map((s) => s.text).join("").trimEnd());
  const piLive = await ctrl.runRealTest("pi");
  assert.equal(piLive.ok, true, piLive.error || piLive.stderr);
  assert.ok(piLive.runtimePath && piLive.runtimePath.length > 0, "runtimePath must be returned");
  const liveLines = piLive.spans.map((r) => r.map((s) => s.text).join("").trimEnd());
  assert.deepEqual(liveLines, simLines, "Pi live harness stdout must match simulated preview with agent_state");

  // No-op moveSegmentToSlot(same list, srcIdx + 1) must return false and preserve realTestResult
  const leftList = ctrl.getActiveProfile().rows[0].left;
  assert.ok(leftList.length >= 2);
  const moved = ctrl.moveSegmentToSlot(0, "left", leftList[0].id, 0, "left", 1);
  assert.equal(moved, false);
  assert.ok(ctrl.realTestResult, "no-op moveSegmentToSlot must not clear realTestResult");
});

test("Dual-Port Controller: backupStore tracks active host slug with strict per-host isolation, shared Snapshots, offline draft-reset parity, and stale-seq cancellation across all recovery modes", async (t) => {
  const localPorts = await createTempHostPorts(t, { nowStart: 1710040000000 });
  const hostA = await createSimulatedRemoteEnv(t, "host-a", { delayMs: 25 });
  const hostB = await createSimulatedRemoteEnv(t, "host-b", { delayMs: 0 });

  const localCfg = path.join(localPorts.home(), ".claude", "settings.json");
  const hostACfg = path.join(hostA.remoteHomeDir, ".claude", "settings.json");
  const hostBCfg = path.join(hostB.remoteHomeDir, ".claude", "settings.json");
  await fs.mkdir(path.dirname(localCfg), { recursive: true });
  await fs.mkdir(path.dirname(hostACfg), { recursive: true });
  await fs.mkdir(path.dirname(hostBCfg), { recursive: true });
  await fs.writeFile(localCfg, `${JSON.stringify({ statusLine: { type: "command", command: "~/local-cmd.sh" } }, null, 2)}\n`, "utf8");
  await fs.writeFile(hostACfg, `${JSON.stringify({ statusLine: { type: "command", command: "~/host-a-cmd.sh" } }, null, 2)}\n`, "utf8");
  await fs.writeFile(hostBCfg, `${JSON.stringify({ statusLine: { type: "command", command: "~/host-b-cmd.sh" } }, null, 2)}\n`, "utf8");

  const machines = mergeMachineList(
    [
      { name: "host-a", layout: "ready" },
      { name: "host-b", layout: "ready" },
      { name: "broken-host", layout: "ready" },
    ],
    [
      { name: "host-a", target: "dev@10.0.3.1", state: "connected" },
      { name: "host-b", target: "dev@10.0.3.2", state: "connected" },
      { name: "broken-host", target: "dev@10.0.3.3", state: "connected" },
    ]
  );

  const ctrl = new WorkbenchController({
    ports: localPorts,
    localStoragePorts: localPorts,
    listMachines: async () => machines,
    createTargetPorts: async (id) => {
      if (id === "host-a") return hostA.ports;
      if (id === "host-b") return hostB.ports;
      if (id === "broken-host") throw new Error("SSH tunnel failed");
      return localPorts;
    },
  });

  await ctrl.hydrate();
  assert.equal(ctrl.backupStore.hostSlug, null);

  // Save a named Snapshot on Local, apply on Local
  const sharedSnap = await ctrl.saveNamedSnapshot({ name: "Multi-Host Layout" });
  await ctrl.openApplyModal("claude");
  assert.equal((await ctrl.confirmApply()).ok, true);
  assert.equal(ctrl.backupSummaries.claude.hasOriginal, true);

  // Switch to host-a: backupStore tracks "host-a", backups start clean, shared Snapshot visible
  await ctrl.switchMachine("host-a");
  assert.equal(ctrl.backupStore.hostSlug, "host-a");
  assert.equal(ctrl.backupSummaries.claude.hasOriginal, false);
  assert.equal(ctrl.snapshots.some((s) => s.id === sharedSnap.id), true);

  // Apply on host-a -> creates host-a backup only
  await ctrl.openApplyModal("claude");
  assert.equal((await ctrl.confirmApply()).ok, true);
  assert.equal(ctrl.backupSummaries.claude.hasOriginal, true);
  assert.equal(ctrl.backupSummaries.claude.original.content.includes("~/host-a-cmd.sh"), true);

  // Switch to host-b: backupStore tracks "host-b", zero host-a backups leak, shared Snapshot visible
  await ctrl.switchMachine("host-b");
  assert.equal(ctrl.backupStore.hostSlug, "host-b");
  assert.equal(ctrl.backupSummaries.claude.hasOriginal, false);
  assert.equal(ctrl.snapshots.some((s) => s.id === sharedSnap.id), true);

  // Connection-failure offline host resets dirty draft cleanly while keeping shared Snapshots readable
  ctrl.loadPreset("powerline");
  assert.equal(ctrl.isDirty(), true);
  const brokenOut = await ctrl.switchMachine("broken-host");
  assert.equal(brokenOut.ok, false);
  assert.equal(ctrl.machineStatus, "unreachable");
  assert.equal(ctrl.backupStore.hostSlug, "broken-host");
  assert.equal(ctrl.isDirty(), false);
  assert.deepEqual(ctrl.inspections, {});
  assert.equal(ctrl.snapshots.some((s) => s.id === sharedSnap.id), true);

  // Stale hydration-sequence cancellation across Target Host switch for every recovery modal, refresh, and target toggle
  const staleOps = [
    () => ctrl.openUndoLastApplyModal("claude"),
    () => ctrl.openRestoreOriginalModal("claude"),
    () => ctrl.openResetTargetModal("claude"),
    () => ctrl.openRestoreAllOriginalsModal(),
    () => ctrl.openRestoreAndApplySnapshot(sharedSnap.id, ["claude"]),
  ];

  for (const startOp of staleOps) {
    await ctrl.switchMachine("host-a");
    const pending = startOp();
    await ctrl.switchMachine("host-b");
    const result = await pending;
    assert.equal(result, null, "stale modal open must return null after host switch");
    assert.equal(ctrl.applyModal, null, "stale modal open must not populate applyModal on new host");
    assert.equal(ctrl.activeMachine, "host-b");
  }

  // Stale refreshApplyModal & toggleApplyTarget cancellation across host switch
  await ctrl.switchMachine("host-a");
  await ctrl.openApplyModal("claude");
  const staleRefresh = ctrl.refreshApplyModal();
  await ctrl.switchMachine("host-b");
  assert.equal(await staleRefresh, null);
  assert.equal(ctrl.applyModal, null);

  await ctrl.switchMachine("host-a");
  await ctrl.openApplyModal("claude");
  const staleToggle = ctrl.toggleApplyTarget("pi");
  await ctrl.switchMachine("host-b");
  assert.equal(await staleToggle, null);
  assert.equal(ctrl.applyModal, null);
});
