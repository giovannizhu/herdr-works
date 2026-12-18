import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  HOOK_INSTALL_COMMAND,
  INSTALL_COMMAND,
  LOCAL_MACHINE_KEY,
  LOCAL_MACHINE_LABEL,
  MOD_VERSION,
  REPO_SLUG,
  SUPPORTED_PROTOCOL_VERSION,
  UPGRADE_COMMAND,
  WINDOWS_HOOK_INSTALL_COMMAND,
  WINDOWS_INSTALL_COMMAND,
  buildManualHookCommand,
  createHostCliGateway,
  createHostTarget,
  evaluateCompatibility,
  hasFullStatusPayload,
  isConfiguredHostState,
  isNativeWindowsHost,
  parseStatusSnapshot,
  unwrapCliEnvelope,
} from "../mods/agy-auto-resume/core/protocol.js";
import {
  formatCountdown,
  formatTargetTime,
} from "../mods/agy-auto-resume/core/countdown.js";
import { isMessage, localizeMessage } from "../mods/agy-auto-resume/core/i18n.js";

// Core modules emit i18n message descriptors; assert on their English rendering.
const en = (value) => localizeMessage("en", value);

const fixturesDir = fileURLToPath(new URL("./fixtures/", import.meta.url));
const loadFixture = (name) => readFileSync(`${fixturesDir}${name}.json`, "utf8");
const parseFixture = (name) => JSON.parse(loadFixture(name));

// --- HostTarget Descriptor ---------------------------------------------------

test("createHostTarget derives identity, exec routing, candidates, and OS-aware commands once per host", () => {
  assert.equal(REPO_SLUG, "giovannizhu/herdr-works");
  assert.equal(LOCAL_MACHINE_KEY, "local");
  assert.equal(LOCAL_MACHINE_LABEL, "Local");

  const localPosix = createHostTarget({ machine: null, home: "/Users/alice", platform: "macos", wsl: false });
  assert.equal(localPosix.key, "local");
  assert.equal(localPosix.label, "Local");
  assert.equal(localPosix.machine, null);
  assert.equal(localPosix.isLocal, true);
  assert.equal(localPosix.isWindows, false);
  assert.deepEqual(localPosix.candidates, ["herdr-agy-resume", "/Users/alice/.local/bin/herdr-agy-resume"]);
  assert.deepEqual(localPosix.execOptions(8000), { timeout: 8000 });
  assert.equal(localPosix.installCommand, INSTALL_COMMAND);
  assert.equal(localPosix.upgradeCommand, UPGRADE_COMMAND);
  assert.equal(localPosix.hookCommand(""), HOOK_INSTALL_COMMAND);
  assert.equal(localPosix.hookCommand("herdr-agy-resume"), HOOK_INSTALL_COMMAND);
  assert.equal(localPosix.hookCommand(".local/bin/herdr-agy-resume"), "~/.local/bin/herdr-agy-resume install");
  assert.equal(
    localPosix.hookCommand("/Users/alice/my tools/herdr-agy-resume"),
    "'/Users/alice/my tools/herdr-agy-resume' install",
  );

  // Remote host never receives local HOME paths or local executable overrides.
  const remoteFromMac = createHostTarget({
    machine: "linux-box",
    home: "/Users/alice",
    props: { executable: "/custom/local/bin/herdr-agy-resume" },
    platform: "macos",
  });
  assert.equal(remoteFromMac.key, "linux-box");
  assert.equal(remoteFromMac.label, "linux-box");
  assert.equal(remoteFromMac.machine, "linux-box");
  assert.equal(remoteFromMac.isLocal, false);
  assert.equal(remoteFromMac.isWindows, false);
  assert.deepEqual(remoteFromMac.candidates, ["herdr-agy-resume", ".local/bin/herdr-agy-resume"]);
  assert.deepEqual(remoteFromMac.execOptions(9000), { on: "linux-box", timeout: 9000 });
  assert.equal(remoteFromMac.installCommand, INSTALL_COMMAND);

  // Explicit per-host and local executable props overrides.
  const localCustom = createHostTarget({
    machine: null,
    home: "/Users/alice",
    props: { executable: "/custom/bin/herdr-agy-resume" },
  });
  assert.deepEqual(localCustom.candidates, ["/custom/bin/herdr-agy-resume"]);

  const remoteCustom = createHostTarget({
    machine: "eu-vps",
    props: { executables: { "eu-vps": "/opt/agy/herdr-agy-resume" } },
  });
  assert.deepEqual(remoteCustom.candidates, ["/opt/agy/herdr-agy-resume"]);
});

test("createHostTarget handles native Windows Local, Windows+WSL POSIX, and Remote POSIX from Windows", () => {
  assert.equal(isNativeWindowsHost({ platform: "windows", wsl: false }), true);
  assert.equal(isNativeWindowsHost({ platform: "Windows", wsl: "" }), true);
  assert.equal(isNativeWindowsHost({ platform: "windows", wsl: true }), false);
  assert.equal(isNativeWindowsHost({ platform: "windows", wsl: "Ubuntu" }), false);
  assert.equal(isNativeWindowsHost({ platform: "macos", wsl: false }), false);
  assert.equal(isNativeWindowsHost({ platform: "linux", wsl: false }), false);

  assert.equal(
    WINDOWS_INSTALL_COMMAND,
    "irm https://raw.githubusercontent.com/giovannizhu/herdr-works/main/agy-auto-resume/install.ps1 | iex",
  );
  assert.equal(
    WINDOWS_HOOK_INSTALL_COMMAND,
    '& "$env:USERPROFILE\\.local\\bin\\herdr-agy-resume.exe" install',
  );

  const winLocal = createHostTarget({
    machine: null,
    home: "C:\\Users\\alice\\",
    platform: "windows",
    wsl: false,
  });
  assert.equal(winLocal.isWindows, true);
  assert.deepEqual(winLocal.candidates, [
    "herdr-agy-resume.exe",
    "herdr-agy-resume",
    "C:\\Users\\alice\\.local\\bin\\herdr-agy-resume.exe",
  ]);
  assert.equal(winLocal.installCommand, WINDOWS_INSTALL_COMMAND);
  assert.equal(winLocal.upgradeCommand, WINDOWS_INSTALL_COMMAND);
  assert.equal(winLocal.hookCommand(""), WINDOWS_HOOK_INSTALL_COMMAND);
  assert.equal(winLocal.hookCommand("herdr-agy-resume.exe"), WINDOWS_HOOK_INSTALL_COMMAND);
  assert.equal(winLocal.hookCommand(".local\\bin\\herdr-agy-resume.exe"), WINDOWS_HOOK_INSTALL_COMMAND);
  assert.equal(
    winLocal.hookCommand("C:\\Users\\alice\\.local\\bin\\herdr-agy-resume.exe"),
    "& 'C:\\Users\\alice\\.local\\bin\\herdr-agy-resume.exe' install",
  );
  assert.equal(
    buildManualHookCommand("C:\\Users\\O'Brien\\tools\\herdr-agy-resume.exe"),
    "& 'C:\\Users\\O''Brien\\tools\\herdr-agy-resume.exe' install",
  );

  const winLocalNoHome = createHostTarget({ machine: null, home: "", platform: "windows", wsl: false });
  assert.deepEqual(winLocalNoHome.candidates, [
    "herdr-agy-resume.exe",
    "herdr-agy-resume",
    ".local\\bin\\herdr-agy-resume.exe",
  ]);

  // Windows + WSL stays POSIX.
  const wslLocal = createHostTarget({
    machine: null,
    home: "/home/alice",
    platform: "windows",
    wsl: "Ubuntu",
  });
  assert.equal(wslLocal.isWindows, false);
  assert.deepEqual(wslLocal.candidates, ["herdr-agy-resume", "/home/alice/.local/bin/herdr-agy-resume"]);
  assert.equal(wslLocal.installCommand, INSTALL_COMMAND);

  // Remote Linux from Native Windows stays POSIX.
  const remoteFromWin = createHostTarget({
    machine: "vps",
    home: "C:\\Users\\alice",
    platform: "windows",
    wsl: false,
  });
  assert.equal(remoteFromWin.isWindows, false);
  assert.deepEqual(remoteFromWin.candidates, ["herdr-agy-resume", ".local/bin/herdr-agy-resume"]);
  assert.equal(remoteFromWin.installCommand, INSTALL_COMMAND);
});

// --- Host Daemon CLI Gateway & Envelope Unwrapping ---------------------------

test("unwrapCliEnvelope inspects exit codes, stderr, non-JSON output, and JSON error envelopes", () => {
  const ok = unwrapCliEnvelope({ code: 0, stdout: loadFixture("status-running-empty"), stderr: "" });
  assert.equal(ok.ok, true);
  assert.equal(ok.kind, "ok");
  assert.equal(ok.payload.command, "status");

  // Non-zero exit with non-JSON stdout must NEVER succeed and must preserve code + stderr.
  const stderrFail = unwrapCliEnvelope({ code: 1, stdout: "", stderr: "permission denied: /var/run/agy" });
  assert.equal(stderrFail.ok, false);
  assert.equal(stderrFail.kind, "error");
  assert.equal(stderrFail.code, 1);
  assert.equal(stderrFail.stderr, "permission denied: /var/run/agy");
  assert.equal(en(stderrFail.error), "permission denied: /var/run/agy");

  // Non-zero exit with empty stderr falls back to stdout or exit code message.
  const bareCodeFail = unwrapCliEnvelope({ code: 137, stdout: "", stderr: "" });
  assert.equal(bareCodeFail.ok, false);
  assert.equal(bareCodeFail.code, 137);
  assert.match(en(bareCodeFail.error), /137/);

  // Non-zero exit with JSON error envelope extracts structured error message.
  const jsonErr = unwrapCliEnvelope({ code: 2, stdout: loadFixture("error-usage"), stderr: "" });
  assert.equal(jsonErr.ok, false);
  assert.equal(jsonErr.kind, "cli_error");
  assert.equal(jsonErr.code, 2);
  assert.match(en(jsonErr.error), /cancel requires a terminal ID/i);

  // Non-zero exit even if stdout claims ok:true is rejected.
  const nonZeroWithOk = unwrapCliEnvelope({
    code: 1,
    stdout: JSON.stringify({ ok: true }),
    stderr: "daemon crashed during shutdown",
  });
  assert.equal(nonZeroWithOk.ok, false);
  assert.equal(nonZeroWithOk.code, 1);
  assert.match(en(nonZeroWithOk.error), /daemon crashed/i);

  // Failed JSON envelope with empty error.message and empty stderr degrades to a localized descriptor (no TDZ ReferenceError).
  const emptyEnvelopeErr = unwrapCliEnvelope({
    code: 3,
    stdout: JSON.stringify({ ok: false, error: { message: "   " } }),
    stderr: "",
  });
  assert.equal(emptyEnvelopeErr.ok, false);
  assert.equal(emptyEnvelopeErr.kind, "cli_error");
  assert.equal(emptyEnvelopeErr.code, 3);
  assert.equal(isMessage(emptyEnvelopeErr.error), true);
  assert.equal(en(emptyEnvelopeErr.error), "Command returned an error (exit 3).");
  assert.notEqual(localizeMessage("ja", emptyEnvelopeErr.error), en(emptyEnvelopeErr.error));

  // Non-zero exit with JSON payload and empty error/stderr degrades to a localized descriptor (no TDZ ReferenceError).
  const emptyNonZeroJson = unwrapCliEnvelope({
    code: 7,
    stdout: JSON.stringify({ ok: true }),
    stderr: "",
  });
  assert.equal(emptyNonZeroJson.ok, false);
  assert.equal(emptyNonZeroJson.kind, "cli_error");
  assert.equal(emptyNonZeroJson.code, 7);
  assert.equal(isMessage(emptyNonZeroJson.error), true);
  assert.equal(en(emptyNonZeroJson.error), "herdr-agy-resume exited with code 7.");
  assert.notEqual(localizeMessage("zh-CN", emptyNonZeroJson.error), en(emptyNonZeroJson.error));

  // Zero exit with non-JSON output returns invalid_output with a localized descriptor (ADR-0003).
  const garbage = unwrapCliEnvelope({ code: 0, stdout: "not valid json", stderr: "" });
  assert.equal(garbage.ok, false);
  assert.equal(garbage.kind, "invalid_output");
  assert.equal(isMessage(garbage.error), true);
  assert.equal(en(garbage.error), "herdr-agy-resume returned unexpected output.");
  assert.notEqual(localizeMessage("zh-CN", garbage.error), en(garbage.error));
});

test("createHostCliGateway owns candidate fallback, executable caching, cache invalidation, and pruning", async () => {
  const calls = [];
  let cachedDisappeared = false;
  const gateway = createHostCliGateway({
    exec: async (cmd, args, opts) => {
      calls.push({ cmd, args, opts });
      if (cmd === "herdr-agy-resume" && !cachedDisappeared) {
        throw new Error("`herdr.exec`: cannot run herdr-agy-resume: No such file or directory (os error 2)");
      }
      if (cmd === ".local/bin/herdr-agy-resume" && cachedDisappeared) {
        throw new Error("`herdr.exec`: cannot run .local/bin/herdr-agy-resume: No such file or directory (os error 2)");
      }
      if (args[0] === "status") {
        return { code: 0, stdout: loadFixture("status-running-queued"), stderr: "" };
      }
      if (args[0] === "cancel") {
        return { code: 0, stdout: loadFixture("cancel"), stderr: "" };
      }
      if (args[0] === "disable") {
        return { code: 0, stdout: loadFixture("disable"), stderr: "" };
      }
      throw new Error(`unexpected ${args.join(" ")}`);
    },
  });

  const target = createHostTarget({ machine: "vps" });
  const statusRes = await gateway.status(target);
  assert.equal(statusRes.ok, true);
  assert.equal(statusRes.executable, ".local/bin/herdr-agy-resume");
  assert.equal(statusRes.snapshot.state, "ready_queued");
  assert.equal(calls.length, 2);
  assert.equal(calls[0].opts.on, "vps");
  assert.equal(gateway.getCachedExecutable("vps"), ".local/bin/herdr-agy-resume");

  // Subsequent mutation hits cached executable directly (1 call, no fallback probe).
  calls.length = 0;
  const cancelRes = await gateway.cancel(target, "t84");
  assert.equal(cancelRes.ok, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].cmd, ".local/bin/herdr-agy-resume");
  assert.deepEqual(calls[0].args, ["cancel", "t84", "--json"]);
  assert.deepEqual(
    cancelRes.snapshot.queue.map((e) => e.terminalId),
    ["t80", "t91"],
  );

  // Empty terminalId is rejected immediately without invoking exec.
  assert.throws(() => gateway.cancel(target, "   "), /terminal/i);

  // If cached executable disappears later, gateway invalidates cache and falls back cleanly.
  calls.length = 0;
  cachedDisappeared = true;
  const disableRes = await gateway.toggle(target, false);
  assert.equal(disableRes.ok, true);
  assert.equal(disableRes.executable, "herdr-agy-resume");
  assert.equal(gateway.getCachedExecutable("vps"), "herdr-agy-resume");
  assert.deepEqual(
    calls.map((c) => c.cmd),
    [".local/bin/herdr-agy-resume", "herdr-agy-resume"],
  );

  // Pruning removed hosts drops their cached executable, and shouldCache: () => false prevents stale resurrection.
  gateway.pruneHosts(new Set(["local"]));
  assert.equal(gateway.getCachedExecutable("vps"), null);
  const uncachedStatus = await gateway.status(target, { shouldCache: () => false });
  assert.equal(uncachedStatus.ok, true);
  assert.equal(gateway.getCachedExecutable("vps"), null);

  // Configured host state predicate matches disabled, ready_empty, and ready_queued only.
  for (const state of ["disabled", "ready_empty", "ready_queued"]) {
    assert.equal(isConfiguredHostState(state), true, `${state} must be configured`);
  }
  for (const state of ["loading", "offline", "not_installed", "setup_incomplete", "incompatible", ""]) {
    assert.equal(isConfiguredHostState(state), false, `${state} must not be configured`);
  }

  // Unused shallow gateway wrappers stay removed.
  assert.equal("enable" in gateway, false);
  assert.equal("disable" in gateway, false);
  assert.equal("invalidateExecutable" in gateway, false);
});

test("createHostCliGateway never retries timeout, unreachable, or non-zero exit failures across candidates", async () => {
  const target = createHostTarget({ machine: "slow-vps" });

  const timeoutCalls = [];
  const timeoutGw = createHostCliGateway({
    exec: async (cmd) => {
      timeoutCalls.push(cmd);
      throw new Error("`herdr.exec`: herdr-agy-resume took longer than 10 s and was stopped");
    },
  });
  const timeoutRes = await timeoutGw.status(target);
  assert.equal(timeoutRes.ok, false);
  assert.equal(timeoutRes.kind, "timeout");
  assert.deepEqual(timeoutCalls, ["herdr-agy-resume"]);

  const offlineCalls = [];
  const offlineGw = createHostCliGateway({
    exec: async (cmd) => {
      offlineCalls.push(cmd);
      throw new Error("`herdr.exec`: machine slow-vps is unreachable: connection refused");
    },
  });
  const offlineRes = await offlineGw.status(target);
  assert.equal(offlineRes.ok, false);
  assert.equal(offlineRes.kind, "unreachable");
  assert.deepEqual(offlineCalls, ["herdr-agy-resume"]);

  // Non-zero exit with stderr fails cleanly on the first candidate and surfaces stderr.
  const exitCalls = [];
  const exitGw = createHostCliGateway({
    exec: async (cmd) => {
      exitCalls.push(cmd);
      return { code: 1, stdout: "", stderr: "state file locked by another process" };
    },
  });
  const exitRes = await exitGw.status(target);
  assert.equal(exitRes.ok, false);
  assert.equal(exitRes.kind, "error");
  assert.equal(exitRes.code, 1);
  assert.equal(exitRes.stderr, "state file locked by another process");
  assert.match(en(exitRes.error), /state file locked/i);
  assert.deepEqual(exitCalls, ["herdr-agy-resume"]);

  // Missing on all candidates returns missing.
  const missingGw = createHostCliGateway({
    exec: async () => {
      throw new Error("`herdr.exec`: cannot run herdr-agy-resume: No such file or directory (os error 2)");
    },
  });
  const missingRes = await missingGw.status(createHostTarget({ machine: null, home: "/Users/alice" }));
  assert.equal(missingRes.ok, false);
  assert.equal(missingRes.kind, "missing");
  assert.equal(
    INSTALL_COMMAND,
    "curl -fsSL https://raw.githubusercontent.com/giovannizhu/herdr-works/main/agy-auto-resume/install.sh | bash",
  );
});

// --- Version & Protocol Compatibility + Full Status Parsing ------------------

test("evaluateCompatibility handles current, restartRequired, minor skew, dev, Windows target, and incompatible protocols", () => {
  assert.equal(SUPPORTED_PROTOCOL_VERSION, 1);

  const currentPayload = parseFixture("status-running-empty");
  const current = evaluateCompatibility({
    cliVersion: currentPayload.version,
    cliProtocolVersion: currentPayload.protocolVersion,
    daemon: currentPayload.daemon,
    modVersion: MOD_VERSION,
    expectedBinaryVersion: "0.1.0",
  });
  assert.equal(current.compatible, true);
  assert.equal("canMutate" in current, false, "redundant canMutate field must be absent");
  assert.equal(current.restartRequired, false);
  assert.equal(current.updateAvailable, false);
  assert.equal(current.versionLabel, "v0.1.0");
  assert.equal("daemonVersionLabel" in current, false, "dead daemonVersionLabel field must be absent");

  const restartPayload = parseFixture("status-restart-required");
  const restart = evaluateCompatibility({
    cliVersion: restartPayload.version,
    cliProtocolVersion: restartPayload.protocolVersion,
    daemon: restartPayload.daemon,
    modVersion: "0.2.0",
    expectedBinaryVersion: "0.2.0",
  });
  assert.equal(restart.compatible, true);
  assert.equal("canMutate" in restart, false);
  assert.equal(restart.restartRequired, true);
  assert.equal(restart.versionLabel, "v0.2.0");

  // Compatible minor skew: host binary behind expected mod version
  const hostBehind = evaluateCompatibility({
    cliVersion: currentPayload.version,
    cliProtocolVersion: 1,
    daemon: currentPayload.daemon,
    modVersion: "0.2.0",
    expectedBinaryVersion: "0.2.0",
  });
  assert.equal(hostBehind.compatible, true);
  assert.equal(hostBehind.updateAvailable, true);
  assert.equal(hostBehind.outdatedSide, "host");
  assert.equal(en(hostBehind.updateHint), "Update available");
  assert.equal(hostBehind.upgradeCommand, UPGRADE_COMMAND);

  // Windows target drives PowerShell upgradeCommand without threading raw isWindows everywhere
  const winTarget = createHostTarget({ machine: null, platform: "windows", wsl: false });
  const winOlder = evaluateCompatibility({
    cliVersion: "0.0.1",
    cliProtocolVersion: 0,
    target: winTarget,
  });
  assert.equal(winOlder.compatible, false);
  assert.equal(winOlder.upgradeCommand, WINDOWS_INSTALL_COMMAND);

  // Compatible minor skew: host binary ahead of mod on same protocol v1
  const hostAhead = evaluateCompatibility({
    cliVersion: "0.3.0",
    cliProtocolVersion: 1,
    daemon: { running: true, version: "0.3.0", protocolVersion: 1, restartRequired: false },
    modVersion: "0.1.0",
    expectedBinaryVersion: "0.1.0",
  });
  assert.equal(hostAhead.compatible, true);
  assert.equal(hostAhead.updateAvailable, true);
  assert.equal(hostAhead.outdatedSide, "mod");
  assert.equal(en(hostAhead.updateHint), "Mod update available");

  // Incompatible protocol: host binary newer (v2 > v1)
  const protoNewer = evaluateCompatibility({
    cliVersion: "1.0.0",
    cliProtocolVersion: 2,
    daemon: { running: true, version: "1.0.0", protocolVersion: 2, restartRequired: false },
    modVersion: "0.1.0",
    expectedBinaryVersion: "0.1.0",
  });
  assert.equal(protoNewer.compatible, false);
  assert.equal("canMutate" in protoNewer, false);
  assert.equal(protoNewer.outdatedSide, "mod");
  assert.match(en(protoNewer.reason), /Agy Auto Resume.*mod/i);

  // Dev build on compatible protocol stays interactive without noisy update prompts
  const devBuild = evaluateCompatibility({
    cliVersion: "dev",
    cliProtocolVersion: 1,
    daemon: { running: true, version: "dev", protocolVersion: 1, restartRequired: false },
    modVersion: "0.1.0",
    expectedBinaryVersion: "0.1.0",
  });
  assert.equal(devBuild.compatible, true);
  assert.equal(devBuild.updateAvailable, false);
  assert.equal(devBuild.versionLabel, "dev");
});

test("hasFullStatusPayload and parseStatusSnapshot distinguish full status responses from legacy partial payloads", () => {
  const full = parseFixture("status-running-queued");
  const legacyRestart = parseFixture("daemon-restart");

  assert.equal(hasFullStatusPayload(full), true);
  assert.equal(hasFullStatusPayload(legacyRestart), false);
  assert.equal(hasFullStatusPayload({ ok: true, command: "install" }), false);

  const parsedFull = parseStatusSnapshot(full, {
    target: createHostTarget({ machine: "vps" }),
    executable: ".local/bin/herdr-agy-resume",
  });
  assert.equal(parsedFull.state, "ready_queued");
  assert.equal(parsedFull.retryCap, 3);
  assert.equal(parsedFull.queue.length, 3);
  assert.deepEqual(parsedFull.queue[0], {
    terminalId: "t84",
    title: "Database migration",
    where: "billing-api",
    model: "claude-sonnet-4",
    resumeAt: "2026-04-01T10:03:00Z",
    timingSource: "transient_backoff",
    attempt: 2,
    turn: 14,
  });
  assert.equal("retryLabel" in parsedFull.queue[0], false, "protocol queue entry must not carry presentation retryLabel");
  assert.equal("folder" in parsedFull.queue[0], false, "protocol queue entry must not carry deduplicated presentation folder");
  assert.deepEqual(parsedFull.notices, [
    { terminalId: "t72", message: "auto-resume paused after 3 consecutive failures" },
  ]);

  // Empty raw title stays empty and cwd falls through intact as `where` without basename extraction.
  const rawCwdPayload = {
    ...full,
    queue: [
      {
        terminalId: "t99",
        title: "   ",
        cwd: "/Users/dev/projects/my-app",
        where: "",
        model: "gemini-3-pro",
        resumeAt: "2026-04-01T10:15:00Z",
        timingSource: "explicit_reset",
        attempt: -2,
        turn: 5,
      },
    ],
  };
  const parsedRawCwd = parseStatusSnapshot(rawCwdPayload, {
    target: createHostTarget({ machine: "vps" }),
    executable: ".local/bin/herdr-agy-resume",
  });
  assert.deepEqual(parsedRawCwd.queue[0], {
    terminalId: "t99",
    title: "",
    where: "/Users/dev/projects/my-app",
    model: "gemini-3-pro",
    resumeAt: "2026-04-01T10:15:00Z",
    timingSource: "explicit_reset",
    attempt: 0,
    turn: 5,
  });

  // Legacy partial daemon-restart returns null snapshot (signaling fallback re-probe).
  const parsedPartial = parseStatusSnapshot(legacyRestart, {
    target: createHostTarget({ machine: "vps" }),
    executable: "herdr-agy-resume",
  });
  assert.equal(parsedPartial, null);
});

// --- Countdown & Target Wall-Clock Formatting --------------------------------

test("formatCountdown handles seconds, minutes, hours, multi-day 7d+ resets, and due entries", () => {
  const now = Date.parse("2026-04-01T10:00:00Z");
  assert.equal(formatCountdown("2026-04-01T10:00:00Z", now), "Due now");
  assert.equal(formatCountdown("2026-04-01T09:59:30Z", now), "Due now");
  assert.equal(formatCountdown("2026-04-01T10:00:42Z", now), "42s");
  assert.equal(formatCountdown("2026-04-01T10:03:00Z", now), "3m 00s");
  assert.equal(formatCountdown("2026-04-01T10:14:08Z", now), "14m 08s");
  assert.equal(formatCountdown("2026-04-01T12:20:22Z", now), "2h 20m");
  assert.equal(formatCountdown("2026-04-08T14:30:00Z", now), "7d 4h");
  assert.equal(formatCountdown("2026-04-03T10:15:00Z", now), "2d 15m");
  assert.equal(formatCountdown("2026-04-08T10:00:00Z", now), "7d");
  assert.equal(formatCountdown("not-a-date", now), "—");
});

test("formatTargetTime formats same-day HH:MM and multi-day MMM D, HH:MM", () => {
  const now = Date.parse("2026-04-01T10:00:00Z");
  assert.equal(formatTargetTime("2026-04-01T12:20:22Z", now, { utc: true }), "12:20");
  assert.equal(formatTargetTime("2026-04-08T14:30:00Z", now, { utc: true }), "Apr 8, 14:30");
  assert.equal(formatTargetTime("", now, { utc: true }), "");
});
