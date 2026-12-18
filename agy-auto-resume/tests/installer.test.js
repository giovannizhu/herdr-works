import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as installerModule from "../mods/agy-auto-resume/core/installer.js";
import { installOrUpgradeHost } from "../mods/agy-auto-resume/core/installer.js";
import { INSTALL_COMMAND } from "../mods/agy-auto-resume/core/protocol.js";
import { RADIUS, SPACE, TYPE, hexAlpha, readyInk, warnInk } from "../mods/agy-auto-resume/core/scale.js";
import { localizeMessage } from "../mods/agy-auto-resume/core/i18n.js";

// Core modules emit i18n message descriptors; assert on their English rendering.
const en = (value) => localizeMessage("en", value);

const GOOD_SHA = "a".repeat(64);
const BAD_SHA = "b".repeat(64);

function createFakePosixShell({
  machine = null,
  platform = { os: "linux", arch: "amd64" },
  platformError = "",
  tmpPath = "/tmp/herdr-agy-resume-inst.test",
  tmpError = "",
  cliDir = "",
  tools = {},
  buildResult = { ok: true, error: "" },
  copyResult = { ok: true, error: "" },
  downloads = {},
  releasePages = {},
  sumsText = null,
  shaResult = { ok: true, hash: GOOD_SHA },
  extractResult = { ok: true, error: "" },
  ghArchiveResult = { ok: false, error: "not configured" },
  deployResult = null,
  uploadResult = { ok: true, error: "" },
  finalizeResult = { ok: true, executable: ".local/bin/herdr-agy-resume", error: "" },
  setupResult = { ok: true, stdout: JSON.stringify({ ok: true, command: "install" }), stderr: "", code: 0, error: "" },
} = {}) {
  const calls = {
    removedTmp: [],
    downloadedUrls: [],
    fetchedUrls: [],
    extracted: false,
    built: [],
    uploaded: [],
    deployed: false,
    setupRun: false,
    findSourceArgs: [],
  };

  const shell = {
    kind: "posix",
    isWindows: false,
    machine,
    defaultInstallCommand: INSTALL_COMMAND,
    execOpts: (timeout) => (machine ? { on: machine, timeout } : { timeout }),
    joinPath: (...parts) => parts.filter(Boolean).join("/").replace(/\/{2,}/g, "/"),
    checkoutManualCommand(dir) {
      const clean = String(dir ?? "").trim().replace(/[\\/]+$/, "");
      if (!clean || !clean.endsWith("/cli")) return INSTALL_COMMAND;
      const pieceDir = clean.slice(0, -4);
      return pieceDir ? `bash '${pieceDir.replace(/'/g, "'\\''")}/install.sh' --from-source` : INSTALL_COMMAND;
    },
    async detectPlatform() {
      if (platformError) return { ok: false, error: platformError };
      return { ok: true, target: platform };
    },
    async createTempDir() {
      if (tmpError) return { ok: false, error: tmpError };
      return { ok: true, path: tmpPath };
    },
    async removeTempDir(p) {
      calls.removedTmp.push(p);
    },
    async makeDir() {
      return { ok: true, error: "" };
    },
    async findSourceCheckout(opts) {
      calls.findSourceArgs.push(opts);
      return cliDir;
    },
    async findTool(name) {
      return tools[name] || "";
    },
    async buildGoBinary(opts) {
      calls.built.push(opts);
      return typeof buildResult === "function" ? buildResult(opts) : buildResult;
    },
    async copyLocalBinary(opts) {
      return typeof copyResult === "function" ? copyResult(opts) : copyResult;
    },
    async downloadFile(url) {
      calls.downloadedUrls.push(url);
      if (typeof downloads === "function") return downloads(url);
      if (url in downloads) return downloads[url];
      return { ok: false, error: "HTTP 404 Not Found" };
    },
    async fetchText(url) {
      calls.fetchedUrls.push(url);
      if (typeof releasePages === "function") return releasePages(url);
      if (url in releasePages) return releasePages[url];
      return { ok: true, stdout: "[]", error: "" };
    },
    async readText(filePath) {
      if (filePath.endsWith("SHA256SUMS")) return sumsText;
      return null;
    },
    async sha256() {
      return shaResult;
    },
    async extractBinary(opts) {
      calls.extracted = true;
      return typeof extractResult === "function" ? extractResult(opts) : extractResult;
    },
    async fetchGhSourceArchive(opts) {
      return typeof ghArchiveResult === "function" ? ghArchiveResult(opts) : ghArchiveResult;
    },
    async deployLocalBinary({ home = "" }) {
      calls.deployed = true;
      if (deployResult) return deployResult;
      const cleanHome = String(home || "").trim().replace(/[\\/]+$/, "");
      const executable = machine
        ? ".local/bin/herdr-agy-resume"
        : cleanHome
          ? `${cleanHome}/.local/bin/herdr-agy-resume`
          : ".local/bin/herdr-agy-resume";
      return { ok: true, executable };
    },
    async uploadToRemote(opts) {
      calls.uploaded.push(opts);
      return typeof uploadResult === "function" ? uploadResult(opts) : uploadResult;
    },
    async finalizeRemoteBinary() {
      return finalizeResult;
    },
    async runSetup(exe) {
      calls.setupRun = true;
      return typeof setupResult === "function" ? setupResult(exe) : setupResult;
    },
  };

  return { shell, calls };
}

function execFileAsync(cmd, args, opts = {}) {
  return new Promise((resolve) => {
    execFile(cmd, args, opts, (err, stdout, stderr) => {
      resolve({
        code: err ? (typeof err.code === "number" ? err.code : 1) : 0,
        stdout: String(stdout ?? ""),
        stderr: String(stderr ?? ""),
      });
    });
  });
}

// --- Public API Surface & Scale Helpers --------------------------------------

test("core/installer.js exposes installOrUpgradeHost as its single public export", () => {
  assert.deepEqual(Object.keys(installerModule), ["installOrUpgradeHost"]);
});

test("scale helpers expose Arbor-matched scale steps, hexAlpha scaling, and light/dark readyInk & warnInk", () => {
  assert.deepEqual(TYPE, { xs: 10.5, sm: 11.5, md: 12.5, lg: 14 });
  assert.deepEqual(RADIUS, { sm: 4, md: 6, lg: 8, pill: 999 });
  assert.deepEqual(SPACE, { s1: 2, s2: 4, s3: 6, s4: 8, s6: 12, s8: 16 });
  assert.equal(readyInk({ chrome: "#18181b" }), "#3fae6a");
  assert.equal(readyInk({ chrome: "#f5f5f5" }), "#26864e");
  assert.equal(warnInk({ chrome: "#18181b" }), "#e09f3e");
  assert.equal(warnInk({ chrome: "#f5f5f5" }), "#b45309");
  assert.equal(hexAlpha("#ffffff", "80"), "#ffffff80");
});

// --- Behavioral Orchestration: POSIX Local -----------------------------------

test("POSIX local: checkout build installs atomically, runs setup, and cleans temp dir", async () => {
  const steps = [];
  const { shell, calls } = createFakePosixShell({
    platform: { os: "darwin", arch: "arm64" },
    cliDir: "/Users/alice/kit/agy-auto-resume/cli",
    tools: { go: "/opt/homebrew/bin/go" },
  });

  const res = await installOrUpgradeHost({
    home: "/Users/alice",
    appHome: "/Users/alice/.config/herdr-app",
    targetVersion: "0.1.0",
    onStep: (s) => steps.push(en(s)),
    shells: { local: shell },
  });

  assert.equal(res.ok, true);
  assert.equal(res.strategy, "local_source");
  assert.equal(res.executable, "/Users/alice/.local/bin/herdr-agy-resume");
  assert.deepEqual(calls.removedTmp, ["/tmp/herdr-agy-resume-inst.test"]);
  assert.equal(calls.built.length, 1);
  assert.equal(calls.built[0].targetOs, "darwin");
  assert.equal(calls.built[0].targetArch, "arm64");
  assert.deepEqual(steps, [
    "Checking platform…",
    "Building for darwin/arm64…",
    "Installing binary…",
    "Configuring hook & service…",
  ]);
});

test("POSIX local: GitHub Release skips draft/prerelease entries, paginates per_page=100, and verifies SHA256SUMS", async () => {
  const page1 = [
    { tag_name: "herdr-agy-resume-v9.9.9", draft: true, prerelease: false },
    { tag_name: "herdr-agy-resume-v8.8.8", draft: false, prerelease: true },
    ...Array.from({ length: 98 }, (_, i) => ({
      tag_name: `other-tool-v0.0.${i + 1}`,
      draft: false,
      prerelease: false,
    })),
  ];
  const page2 = [
    { tag_name: "herdr-agy-resume-v0.1.5", draft: false, prerelease: false },
    { tag_name: "herdr-agy-resume-v0.3.0", draft: false, prerelease: false },
    { tag_name: "herdr-agy-resume-v0.4.0-rc1", draft: false, prerelease: false },
  ];

  const { shell, calls } = createFakePosixShell({
    platform: { os: "linux", arch: "amd64" },
    sumsText: `${GOOD_SHA}  *herdr-agy-resume-linux-amd64.tar.gz\n`,
    downloads: (url) =>
      url.includes("/herdr-agy-resume-v0.3.0/")
        ? { ok: true, error: "" }
        : { ok: false, error: "HTTP 404 Not Found" },
    releasePages: (url) => {
      if (url.includes("per_page=100&page=1")) return { ok: true, stdout: JSON.stringify(page1), error: "" };
      if (url.includes("per_page=100&page=2")) return { ok: true, stdout: JSON.stringify(page2), error: "" };
      throw new Error(`unexpected page request: ${url}`);
    },
  });

  const res = await installOrUpgradeHost({
    home: "/Users/alice",
    targetVersion: "0.1.0",
    shells: { local: shell },
  });

  assert.equal(res.ok, true);
  assert.equal(res.strategy, "github_release");
  assert.equal(calls.fetchedUrls.length, 2);
  assert.ok(calls.downloadedUrls.some((u) => u.includes("/herdr-agy-resume-v0.3.0/herdr-agy-resume-linux-amd64.tar.gz")));
  assert.ok(!calls.downloadedUrls.some((u) => u.includes("v9.9.9") || u.includes("v8.8.8")));
  assert.equal(calls.extracted, true);
  assert.equal(calls.removedTmp.length, 1);
});

test("POSIX local: private repo falls back to authenticated gh release download (filtering drafts/prereleases) and gh source build", async () => {
  const ghCalls = [];
  const { shell: ghRelShell } = createFakePosixShell({
    platform: { os: "linux", arch: "amd64" },
    tools: { gh: "/opt/homebrew/bin/gh" },
    sumsText: `${GOOD_SHA}  herdr-agy-resume-linux-amd64.tar.gz\n`,
    downloads: () => ({ ok: false, error: "curl: (22) The requested URL returned error: 404" }),
    releasePages: () => ({ ok: false, stdout: "", error: "404" }),
  });

  const ghRelRes = await installOrUpgradeHost({
    home: "/Users/alice",
    targetVersion: "0.1.0",
    shells: { local: ghRelShell },
    exec: async (cmd, args) => {
      assert.equal(cmd, "/opt/homebrew/bin/gh");
      ghCalls.push(args);
      if (args[0] === "auth") return { code: 0, stdout: "Logged in", stderr: "" };
      if (args[0] === "release" && args[2] === "herdr-agy-resume-v0.1.0") {
        return { code: 1, stdout: "", stderr: "release not found" };
      }
      if (args[0] === "api") {
        assert.match(args[1], /per_page=100&page=1$/);
        return {
          code: 0,
          stdout: JSON.stringify([
            { tag_name: "herdr-agy-resume-v1.0.0", draft: true },
            { tag_name: "herdr-agy-resume-v0.9.0", prerelease: true },
            { tag_name: "herdr-agy-resume-v0.2.0", draft: false, prerelease: false },
          ]),
          stderr: "",
        };
      }
      if (args[0] === "release" && args[2] === "herdr-agy-resume-v0.2.0") {
        return { code: 0, stdout: "", stderr: "" };
      }
      throw new Error(`unexpected gh args: ${JSON.stringify(args)}`);
    },
  });

  assert.equal(ghRelRes.ok, true);
  assert.equal(ghRelRes.strategy, "github_release_gh");
  assert.ok(ghCalls.some((a) => a[0] === "release" && a[2] === "herdr-agy-resume-v0.2.0"));

  // When no release exists, falls back to gh source archive + local Go build.
  const steps = [];
  const { shell: ghSrcShell } = createFakePosixShell({
    platform: { os: "darwin", arch: "arm64" },
    tools: { gh: "/opt/homebrew/bin/gh", go: "/usr/local/go/bin/go" },
    downloads: () => ({ ok: false, error: "404" }),
    releasePages: () => ({ ok: false, stdout: "", error: "404" }),
    ghArchiveResult: { ok: true, cliDir: "/tmp/herdr-agy-resume-inst.test/src/repo/agy-auto-resume/cli" },
  });

  const ghSrcRes = await installOrUpgradeHost({
    home: "/Users/alice",
    targetVersion: "0.1.0",
    onStep: (s) => steps.push(en(s)),
    shells: { local: ghSrcShell },
    exec: async (_cmd, args) => {
      if (args[0] === "auth") return { code: 0, stdout: "Logged in", stderr: "" };
      if (args[0] === "release") return { code: 1, stdout: "", stderr: "not found" };
      if (args[0] === "api") return { code: 0, stdout: "[]", stderr: "" };
      throw new Error(`unexpected exec: ${JSON.stringify(args)}`);
    },
  });

  assert.equal(ghSrcRes.ok, true);
  assert.equal(ghSrcRes.strategy, "gh_source");
  assert.ok(steps.includes("Building from repository…"));
});

test("POSIX local: fatal checksum mismatch and deploy/exhaustion errors return checkout-aware manualCommand when cliDir was found", async () => {
  // Checksum mismatch WITH a discovered local checkout (Go missing locally) -> refuses extract AND preserves checkout manualCommand!
  const { shell: badShaShell, calls: badShaCalls } = createFakePosixShell({
    platform: { os: "linux", arch: "amd64" },
    cliDir: "/Users/alice/kit/agy-auto-resume/cli",
    tools: {},
    downloads: () => ({ ok: true, error: "" }),
    sumsText: `${GOOD_SHA}  herdr-agy-resume-linux-amd64.tar.gz\n`,
    shaResult: { ok: true, hash: BAD_SHA },
  });

  const badShaRes = await installOrUpgradeHost({
    home: "/Users/alice",
    targetVersion: "0.1.0",
    shells: { local: badShaShell },
  });

  assert.equal(badShaRes.ok, false);
  assert.match(en(badShaRes.error), /checksum mismatch/i);
  assert.equal(badShaRes.manualCommand, "bash '/Users/alice/kit/agy-auto-resume/install.sh' --from-source");
  assert.equal(badShaCalls.extracted, false, "must never extract archive on checksum mismatch");
  assert.equal(badShaCalls.deployed, false);
  assert.equal(badShaCalls.removedTmp.length, 1);

  // Checksum mismatch WITHOUT checkout -> returns generic INSTALL_COMMAND.
  const { shell: noCheckoutShell } = createFakePosixShell({
    platform: { os: "linux", arch: "amd64" },
    downloads: () => ({ ok: true, error: "" }),
    sumsText: `${GOOD_SHA}  herdr-agy-resume-linux-amd64.tar.gz\n`,
    shaResult: { ok: true, hash: BAD_SHA },
  });
  const noCheckoutRes = await installOrUpgradeHost({
    home: "/Users/alice",
    targetVersion: "0.1.0",
    shells: { local: noCheckoutShell },
  });
  assert.equal(noCheckoutRes.ok, false);
  assert.equal(noCheckoutRes.manualCommand, INSTALL_COMMAND);

  // Missing SHA256SUMS or missing asset entry in SHA256SUMS are both fatal and preserve checkout manualCommand.
  const { shell: missingSumsShell, calls: missingSumsCalls } = createFakePosixShell({
    platform: { os: "linux", arch: "amd64" },
    cliDir: "/Users/alice/kit/agy-auto-resume/cli",
    tools: {},
    downloads: () => ({ ok: true, error: "" }),
    sumsText: null,
  });
  const missingSumsRes = await installOrUpgradeHost({
    home: "/Users/alice",
    targetVersion: "0.1.0",
    shells: { local: missingSumsShell },
  });
  assert.equal(missingSumsRes.ok, false);
  assert.match(en(missingSumsRes.error), /missing SHA256SUMS/i);
  assert.equal(missingSumsRes.manualCommand, "bash '/Users/alice/kit/agy-auto-resume/install.sh' --from-source");
  assert.equal(missingSumsCalls.extracted, false);

  const { shell: missingEntryShell } = createFakePosixShell({
    platform: { os: "linux", arch: "amd64" },
    downloads: () => ({ ok: true, error: "" }),
    sumsText: `${GOOD_SHA}  herdr-agy-resume-darwin-arm64.tar.gz\n`,
  });
  const missingEntryRes = await installOrUpgradeHost({
    home: "/Users/alice",
    targetVersion: "0.1.0",
    shells: { local: missingEntryShell },
  });
  assert.equal(missingEntryRes.ok, false);
  assert.match(en(missingEntryRes.error), /missing from SHA256SUMS/i);
  assert.equal(missingEntryRes.manualCommand, INSTALL_COMMAND);

  // Deploy failure WITH local checkout -> preserves checkout-aware manualCommand.
  const { shell: deployFailShell } = createFakePosixShell({
    platform: { os: "darwin", arch: "arm64" },
    cliDir: "/Users/alice/kit/agy-auto-resume/cli",
    tools: { go: "/opt/homebrew/bin/go" },
    deployResult: { ok: false, error: "permission denied" },
  });
  const deployFailRes = await installOrUpgradeHost({
    home: "/Users/alice",
    targetVersion: "0.1.0",
    shells: { local: deployFailShell },
  });
  assert.equal(deployFailRes.ok, false);
  assert.match(en(deployFailRes.error), /permission denied/i);
  assert.equal(deployFailRes.manualCommand, "bash '/Users/alice/kit/agy-auto-resume/install.sh' --from-source");

  // Setup failure uses buildManualHookCommand (properly quoted when home contains spaces).
  const { shell: setupFailShell } = createFakePosixShell({
    platform: { os: "darwin", arch: "arm64" },
    cliDir: "/Users/alice/kit/agy-auto-resume/cli",
    tools: { go: "/opt/homebrew/bin/go" },
    setupResult: { ok: false, stdout: JSON.stringify({ ok: false, error: { message: "hook locked" } }), stderr: "", code: 1, error: "hook locked" },
  });
  const setupFailRes = await installOrUpgradeHost({
    home: "/Users/alice smith",
    targetVersion: "0.1.0",
    shells: { local: setupFailShell },
  });
  assert.equal(setupFailRes.ok, false);
  assert.match(en(setupFailRes.error), /setup failed: hook locked/i);
  assert.equal(setupFailRes.manualCommand, "'/Users/alice smith/.local/bin/herdr-agy-resume' install");
});

// --- Behavioral Orchestration: POSIX Remote & Air-Gapped Fallback ------------

test("POSIX remote: Step 2a cross-compile & same-platform binary copy upload atomically via hc", async () => {
  // Step 2a: Local source cross-compile -> hc upload
  const steps = [];
  const { shell: localShell, calls: localCalls } = createFakePosixShell({
    platform: { os: "darwin", arch: "arm64" },
    cliDir: "/Users/alice/kit/agy-auto-resume/cli",
    tools: { go: "/opt/homebrew/bin/go", hc: "/Users/alice/.local/bin/hc" },
  });
  const { shell: remoteShell } = createFakePosixShell({
    machine: "prod-vps",
    platform: { os: "linux", arch: "amd64" },
  });

  const res = await installOrUpgradeHost({
    home: "/Users/alice",
    machine: "prod-vps",
    targetVersion: "0.1.0",
    onStep: (s) => steps.push(en(s)),
    shells: { local: localShell, remote: remoteShell },
  });

  assert.equal(res.ok, true);
  assert.equal(res.strategy, "local_source");
  assert.equal(res.executable, ".local/bin/herdr-agy-resume");
  assert.equal(localCalls.uploaded.length, 1);
  assert.equal(localCalls.uploaded[0].machine, "prod-vps");
  assert.equal(localCalls.removedTmp.length, 1);
  assert.deepEqual(steps, [
    "Checking platform…",
    "Building for linux/amd64…",
    "Uploading to prod-vps…",
    "Configuring hook & service…",
  ]);

  // Step 2a: Same-platform local binary reuse when no local checkout exists
  const copySteps = [];
  const { shell: copyLocal } = createFakePosixShell({
    platform: { os: "darwin", arch: "arm64" },
    tools: { hc: "/opt/homebrew/bin/hc" },
  });
  const { shell: copyRemote } = createFakePosixShell({
    machine: "mac-mini",
    platform: { os: "darwin", arch: "arm64" },
  });

  const copyRes = await installOrUpgradeHost({
    home: "/Users/alice",
    machine: "mac-mini",
    localExecutable: "/Users/alice/.local/bin/herdr-agy-resume",
    targetVersion: "0.1.0",
    onStep: (s) => copySteps.push(en(s)),
    shells: { local: copyLocal, remote: copyRemote },
  });

  assert.equal(copyRes.ok, true);
  assert.equal(copyRes.strategy, "local_binary");
  assert.deepEqual(copySteps, [
    "Checking platform…",
    "Preparing binary…",
    "Uploading to mac-mini…",
    "Configuring hook & service…",
  ]);
});

test("POSIX remote: Step 2a upload failure recovers via Step 2b remote direct install, and remote setup error uses buildManualHookCommand", async () => {
  const { shell: localShell } = createFakePosixShell({
    platform: { os: "darwin", arch: "arm64" },
    cliDir: "/Users/alice/kit/agy-auto-resume/cli",
    tools: { go: "/opt/homebrew/bin/go", hc: "/Users/alice/.local/bin/hc" },
    uploadResult: { ok: false, error: "hc transport reset" },
  });
  const { shell: remoteShell } = createFakePosixShell({
    machine: "prod-vps",
    platform: { os: "linux", arch: "amd64" },
    cliDir: "/home/dev/kit/agy-auto-resume/cli",
    tools: { go: "/usr/local/go/bin/go" },
    setupResult: { ok: false, stdout: JSON.stringify({ ok: false, error: { message: "systemd unavailable" } }), stderr: "", code: 1, error: "systemd unavailable" },
  });

  const res = await installOrUpgradeHost({
    home: "/Users/alice",
    machine: "prod-vps",
    targetVersion: "0.1.0",
    shells: { local: localShell, remote: remoteShell },
  });

  assert.equal(res.ok, false);
  assert.match(en(res.error), /setup failed: systemd unavailable/i);
  assert.equal(res.manualCommand, "~/.local/bin/herdr-agy-resume install");

  // Remote Step 2b fatal checksum mismatch refuses Step 2c air-gapped fallback and preserves remote checkout manualCommand.
  const { shell: localUnused, calls: localUnusedCalls } = createFakePosixShell({
    platform: { os: "darwin", arch: "arm64" },
    tools: { hc: "/opt/homebrew/bin/hc" },
  });
  const { shell: remoteBadSha, calls: remoteBadShaCalls } = createFakePosixShell({
    machine: "prod-vps",
    platform: { os: "linux", arch: "amd64" },
    cliDir: "/home/dev/kit/agy-auto-resume/cli",
    tools: {},
    downloads: () => ({ ok: true, error: "" }),
    sumsText: `${GOOD_SHA}  herdr-agy-resume-linux-amd64.tar.gz\n`,
    shaResult: { ok: true, hash: BAD_SHA },
  });

  const remoteBadShaRes = await installOrUpgradeHost({
    home: "/Users/alice",
    machine: "prod-vps",
    targetVersion: "0.1.0",
    shells: { local: localUnused, remote: remoteBadSha },
  });
  assert.equal(remoteBadShaRes.ok, false);
  assert.match(en(remoteBadShaRes.error), /checksum mismatch/i);
  assert.equal(remoteBadShaRes.manualCommand, "bash '/home/dev/kit/agy-auto-resume/install.sh' --from-source");
  assert.equal(remoteBadShaCalls.extracted, false);
  assert.equal(localUnusedCalls.uploaded.length, 0, "fatal remote checksum mismatch must not fall back to Step 2c upload");
});

test("POSIX remote: Step 2c air-gapped fallback uploads locally acquired release/gh_source and preserves remote checkout manualCommand on exhaustion", async () => {
  // Air-gapped remote -> local downloads release and uploads via hc
  const { shell: localAirgap, calls: localAirgapCalls } = createFakePosixShell({
    platform: { os: "darwin", arch: "arm64" },
    tools: { hc: "/opt/homebrew/bin/hc" },
    downloads: () => ({ ok: true, error: "" }),
    sumsText: `${GOOD_SHA}  herdr-agy-resume-linux-amd64.tar.gz\n`,
  });
  const { shell: remoteAirgap } = createFakePosixShell({
    machine: "airgap-vps",
    platform: { os: "linux", arch: "amd64" },
    downloads: () => ({ ok: false, error: "Failed to connect" }),
    releasePages: () => ({ ok: false, stdout: "", error: "Failed to connect" }),
  });

  const airgapRes = await installOrUpgradeHost({
    home: "/Users/alice",
    machine: "airgap-vps",
    targetVersion: "0.1.0",
    shells: { local: localAirgap, remote: remoteAirgap },
  });

  assert.equal(airgapRes.ok, true);
  assert.equal(airgapRes.strategy, "github_release");
  assert.equal(localAirgapCalls.uploaded.length, 1);

  // When all steps fail: remote checkout manualCommand is used (never local checkout path).
  const { shell: localFail } = createFakePosixShell({
    platform: { os: "darwin", arch: "arm64" },
    cliDir: "/Users/alice/local-only-kit/agy-auto-resume/cli",
    tools: {},
  });
  const { shell: remoteFail } = createFakePosixShell({
    machine: "airgap-vps",
    platform: { os: "linux", arch: "amd64" },
    cliDir: "/home/dev/remote-kit/agy-auto-resume/cli",
    tools: {},
    downloads: () => ({ ok: false, error: "Failed to connect" }),
    releasePages: () => ({ ok: false, stdout: "", error: "Failed to connect" }),
  });

  const failRes = await installOrUpgradeHost({
    home: "/Users/alice",
    machine: "airgap-vps",
    targetVersion: "0.1.0",
    shells: { local: localFail, remote: remoteFail },
  });

  assert.equal(failRes.ok, false);
  assert.equal(failRes.manualCommand, "bash '/home/dev/remote-kit/agy-auto-resume/install.sh' --from-source");
});

// --- Real POSIX Shell Adapter Contract & Live `/bin/sh` Execution Tests ------

test("Real POSIX adapter: unified source-discovery script enforces 5-tier priority and requires cmd/herdr-agy-resume/main.go", async () => {
  const root = mkdtempSync(join(tmpdir(), "herdr-src-discover-"));
  const makeCheckout = (dir, { withMainGo = true } = {}) => {
    mkdirSync(join(dir, "cmd/herdr-agy-resume"), { recursive: true });
    writeFileSync(join(dir, "go.mod"), "module example.com/test\n");
    if (withMainGo) writeFileSync(join(dir, "cmd/herdr-agy-resume/main.go"), "package main\n");
  };

  try {
    const fakeHome = join(root, "home");
    const appHome = join(fakeHome, ".config/herdr-app");
    const explicitPiece = join(root, "tier1-explicit");
    const modRepo = join(root, "tier2-mod-repo/agy-auto-resume");
    const savedCli = join(root, "tier3-saved/cli");
    const kitDir = join(root, "tier4-kit");
    const wtOld = join(fakeHome, ".herdr/worktrees/kit/old/agy-auto-resume/cli");
    const wtNew = join(fakeHome, ".herdr/worktrees/kit/new/agy-auto-resume/cli");
    const bogusGoModOnly = join(root, "bogus-no-main");

    makeCheckout(join(explicitPiece, "cli"));
    makeCheckout(join(modRepo, "cli"));
    mkdirSync(join(modRepo, "mods/agy-auto-resume"), { recursive: true });
    mkdirSync(join(appHome, "mods"), { recursive: true });
    symlinkSync(join(modRepo, "mods/agy-auto-resume"), join(appHome, "mods/agy-auto-resume"));
    makeCheckout(savedCli);
    mkdirSync(join(appHome, "data/herdr-works/agy-auto-resume"), { recursive: true });
    writeFileSync(
      join(appHome, "data/herdr-works/agy-auto-resume/source.json"),
      JSON.stringify({ sourceDir: savedCli }),
    );
    makeCheckout(join(kitDir, "agy-auto-resume/cli"));
    makeCheckout(wtOld);
    makeCheckout(wtNew);
    makeCheckout(bogusGoModOnly, { withMainGo: false });
    const oldTime = new Date(Date.now() - 60_000);
    const newTime = new Date();
    utimesSync(wtOld, oldTime, oldTime);
    utimesSync(wtNew, newTime, newTime);

    const runDiscovery = async ({ propsSourceDir = "", useAppHome = appHome, envKitDir = kitDir }) => {
      const discovered = [];
      await installOrUpgradeHost({
        home: fakeHome,
        appHome: useAppHome,
        props: propsSourceDir ? { sourceDir: propsSourceDir } : {},
        exec: async (cmd, args) => {
          // Run the real source-discovery script via /bin/sh; short-circuit platform/mktemp/go/etc.
          const script = args[0] === "-c" ? args[1] : "";
          if (script.startsWith("uname -s")) return { code: 0, stdout: "Linux\nx86_64\n0\n", stderr: "" };
          if (script.startsWith("mktemp -d")) return { code: 0, stdout: join(root, "stage") + "\n", stderr: "" };
          if (script.startsWith("check_cli_dir()")) {
            const realRes = await execFileAsync(cmd, args, {
              env: { PATH: process.env.PATH, HOME: fakeHome, HERDR_KIT_DIR: envKitDir },
            });
            if (realRes.code === 0) discovered.push(realRes.stdout.trim());
            return realRes;
          }
          if (script === 'rm -rf "$1"') return { code: 0, stdout: "", stderr: "" };
          return { code: 1, stdout: "", stderr: "stopped for discovery test" };
        },
      });
      return discovered[0] || "";
    };

    // Bogus dir with go.mod but missing cmd/herdr-agy-resume/main.go is ignored -> falls through to tier 2 (mod symlink).
    assert.equal(await runDiscovery({ propsSourceDir: bogusGoModOnly }), join(modRepo, "cli"));

    // Tier 1 (explicit props.sourceDir) beats Tier 2..5.
    assert.equal(await runDiscovery({ propsSourceDir: explicitPiece }), join(explicitPiece, "cli"));

    // Remove Tier 2 symlink -> Tier 3 (source.json on disk) wins over Tier 4 & 5.
    rmSync(join(appHome, "mods/agy-auto-resume"));
    assert.equal(await runDiscovery({}), savedCli);

    // Remove Tier 3 source.json -> Tier 4 (HERDR_KIT_DIR) wins over Tier 5.
    rmSync(join(appHome, "data/herdr-works/agy-auto-resume/source.json"));
    assert.equal(await runDiscovery({}), join(kitDir, "agy-auto-resume/cli"));

    // Clear Tier 4 HERDR_KIT_DIR -> Tier 5 picks newest worktree checkout.
    assert.equal(await runDiscovery({ envKitDir: "" }), wtNew);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("Real POSIX adapter: /bin/sh falls back to sh only when missing, maps Rosetta Apple Silicon, and passes machine as positional arg", async () => {
  const shellCmds = [];
  let sawRosettaArm64Build = false;
  let uploadArgCheck = false;

  const res = await installOrUpgradeHost({
    home: "/Users/alice",
    appHome: "/Users/alice/.config/herdr-app",
    props: { sourceDir: "/Users/alice/kit/agy-auto-resume/cli" },
    machine: "prod-vps",
    targetVersion: "0.1.0",
    exec: async (cmd, args, opts) => {
      shellCmds.push({ cmd, on: opts?.on ?? null });
      if (cmd === "/bin/sh" && !opts?.on && shellCmds.length === 2) {
        // Simulate missing /bin/sh on a single local call -> adapter must retry via bare `sh`.
        throw new Error("`herdr.exec`: cannot run /bin/sh: No such file or directory (os error 2)");
      }
      const script = args[0] === "-c" ? args[1] : "";
      if (script.startsWith("uname -s")) {
        // Remote reports macOS under Rosetta -> must cross-compile for darwin/arm64.
        return { code: 0, stdout: "Darwin\nx86_64\n1\n", stderr: "" };
      }
      if (script.startsWith("check_cli_dir()")) {
        return { code: 0, stdout: "/Users/alice/kit/agy-auto-resume/cli\n", stderr: "" };
      }
      if (script.includes("command -v go")) {
        return { code: 0, stdout: "/Users/alice/.local/share/mise/shims/go\n", stderr: "" };
      }
      if (script.includes("command -v hc")) {
        return { code: 0, stdout: "/Users/alice/.local/bin/hc\n", stderr: "" };
      }
      if (script.startsWith("mktemp -d")) {
        return { code: 0, stdout: "/tmp/herdr-inst.wire\n", stderr: "" };
      }
      if (script.includes("CGO_ENABLED=0")) {
        assert.equal(args[4], "darwin");
        assert.equal(args[5], "arm64");
        sawRosettaArm64Build = true;
        return { code: 0, stdout: "", stderr: "" };
      }
      if (script.includes("file write --on")) {
        // Machine name must be passed as positional arg, never interpolated into script text.
        assert.ok(!script.includes("prod-vps"));
        assert.equal(opts?.on, undefined);
        assert.equal(args[4], "prod-vps");
        uploadArgCheck = true;
        return { code: 0, stdout: "", stderr: "" };
      }
      if (script.includes('mv -f "$stage" "$dest"')) {
        assert.equal(opts?.on, "prod-vps");
        return { code: 0, stdout: "", stderr: "" };
      }
      if (script.includes("install --json")) {
        assert.equal(opts?.on, "prod-vps");
        return { code: 0, stdout: JSON.stringify({ ok: true }), stderr: "" };
      }
      if (script === 'rm -rf "$1"') return { code: 0, stdout: "", stderr: "" };
      throw new Error(`unexpected exec: ${cmd} ${JSON.stringify(args)}`);
    },
  });

  assert.equal(res.ok, true);
  assert.equal(sawRosettaArm64Build, true);
  assert.equal(uploadArgCheck, true);
  assert.ok(shellCmds.some((c) => c.cmd === "sh"), "missing /bin/sh must fall back to bare sh");

  // Non-zero exit from /bin/sh must NOT retry via bare sh; unsupported kernel returns error.
  const unsupportedCmds = [];
  const badPlat = await installOrUpgradeHost({
    home: "/Users/alice",
    exec: async (cmd) => {
      unsupportedCmds.push(cmd);
      return { code: 0, stdout: "MINGW64_NT\nx86_64\n0\n", stderr: "" };
    },
  });
  assert.equal(badPlat.ok, false);
  assert.match(en(badPlat.error), /unsupported target platform/i);
  assert.deepEqual(unsupportedCmds, ["/bin/sh"]);
});
