// The one-click installer ladder (core/installer.js) with fake shells, plus
// the POSIX scripts it runs (core/installer-posix.js) against a real /bin/sh.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { installOrUpgradeCli, describeMissingRelease } from "../mods/account-manager/core/installer.js";
import { createPosixShell, parsePlatformOutput, checkoutManualCommand } from "../mods/account-manager/core/installer-posix.js";
import { safeExec } from "../mods/account-manager/core/installer.js";
import { EXPECTED_CLI_VERSION, INSTALL_COMMAND, REMOTE_INSTALL_COMMAND } from "../mods/account-manager/core/contract.js";
import { compareSemver, isCliOutdated } from "../mods/account-manager/core/cli-version.js";
import { localizeMessage } from "../mods/account-manager/core/i18n.js";

const en = (value) => localizeMessage("en", value);

const GOOD_SHA = "a".repeat(64);
const REPO = "owner/kit";

function createFakeShell({
  machine = null,
  platform = { os: "darwin", arch: "arm64" },
  cliDir = "",
  tools = {},
  buildResult = { ok: true, error: "" },
  downloads = {},
  releasePages = {},
  sumsText = null,
  shaResult = { ok: true, hash: GOOD_SHA },
  ghArchiveResult = { ok: false, error: "not configured" },
  uploadResult = { ok: true, error: "" },
} = {}) {
  const calls = { built: [], downloadedUrls: [], fetchedUrls: [], deployed: false, uploaded: [], finalized: false, removedTmp: [] };
  const defaultInstallCommand = machine ? REMOTE_INSTALL_COMMAND : INSTALL_COMMAND;
  const shell = {
    machine,
    calls,
    defaultInstallCommand,
    execOpts: (timeout) => (machine ? { on: machine, timeout } : { timeout }),
    joinPath: (...parts) => parts.filter(Boolean).join("/").replace(/\/{2,}/g, "/"),
    checkoutManualCommand: (dir) => checkoutManualCommand(dir, defaultInstallCommand),
    detectPlatform: async () => ({ ok: true, target: platform }),
    createTempDir: async () => ({ ok: true, path: "/tmp/am-inst" }),
    removeTempDir: async (p) => calls.removedTmp.push(p),
    makeDir: async () => ({ ok: true }),
    findSourceCheckout: async () => cliDir,
    findTool: async (name) => tools[name] || "",
    buildGoBinary: async (opts) => {
      calls.built.push(opts);
      return buildResult;
    },
    copyLocalBinary: async () => ({ ok: false }),
    downloadFile: async (url) => {
      calls.downloadedUrls.push(url);
      return downloads[url] || { ok: false, error: "curl: (22) The requested URL returned error: 404" };
    },
    fetchText: async (url) => {
      calls.fetchedUrls.push(url);
      return releasePages[url] || { ok: true, stdout: "[]", error: "" };
    },
    readText: async (p) => (p.endsWith("SHA256SUMS") ? sumsText : null),
    sha256: async () => shaResult,
    extractBinary: async () => ({ ok: true }),
    fetchGhSourceArchive: async () => ghArchiveResult,
    deployLocalBinary: async () => {
      calls.deployed = true;
      return { ok: true, executable: machine ? "~/.local/bin/herdr-accounts" : "/Users/dev/.local/bin/herdr-accounts", reported: "herdr-accounts 0.1.0" };
    },
    uploadToRemote: async (opts) => {
      calls.uploaded.push(opts);
      return uploadResult;
    },
    finalizeRemoteBinary: async () => {
      calls.finalized = true;
      return { ok: true, executable: "~/.local/bin/herdr-accounts", reported: "herdr-accounts 0.1.0" };
    },
  };
  return shell;
}

const ghUnavailable = async () => ({ code: 1, stdout: "", stderr: "not logged in" });
const releasesUrl = `https://api.github.com/repos/${REPO}/releases?per_page=100&page=1`;

test("a source checkout with Go builds the expected version and installs it", async () => {
  const local = createFakeShell({ cliDir: "/src/kit/account-manager/cli", tools: { go: "/usr/local/go/bin/go" } });
  const steps = [];
  const res = await installOrUpgradeCli({ exec: ghUnavailable, repoSlug: REPO, shells: { local }, onStep: (s) => steps.push(s) });
  assert.equal(res.ok, true);
  assert.equal(res.strategy, "local_source");
  assert.equal(local.calls.built[0].version, EXPECTED_CLI_VERSION);
  assert.equal(local.calls.built[0].targetOs, "darwin");
  assert.equal(local.calls.deployed, true);
  assert.deepEqual(local.calls.removedTmp, ["/tmp/am-inst"]);
  assert.ok(steps.map(en).includes("Building herdr-accounts for darwin/arm64"));
});

test("with nothing published, the failure names the tag and workflow to publish", async () => {
  const local = createFakeShell({ releasePages: { [releasesUrl]: { ok: true, stdout: JSON.stringify([{ tag_name: "herdr-agy-resume-v0.2.0" }]) } } });
  const res = await installOrUpgradeCli({ exec: ghUnavailable, repoSlug: REPO, shells: { local } });
  assert.equal(res.ok, false);
  assert.match(en(res.error), /No herdr-accounts release is published in owner\/kit yet/);
  assert.match(en(res.error), new RegExp(`account-manager-v${EXPECTED_CLI_VERSION.replace(/\./g, "\\.")}`));
  assert.match(en(res.error), /account-manager-release\.yml/);
  assert.equal(res.manualCommand, INSTALL_COMMAND);
  assert.equal(local.calls.deployed, false);
});

test("an unreadable release list points at a private repository and gh", async () => {
  const local = createFakeShell({ releasePages: { [releasesUrl]: { ok: false, error: "curl: (22) The requested URL returned error: 404" } } });
  const res = await installOrUpgradeCli({ exec: ghUnavailable, repoSlug: REPO, shells: { local } });
  assert.equal(res.ok, false);
  assert.match(en(res.error), /may be private/);
  assert.match(en(res.error), /gh auth login/);
});

test("a published release is verified against SHA256SUMS before install", async () => {
  const base = `https://github.com/${REPO}/releases/download/account-manager-v${EXPECTED_CLI_VERSION}`;
  const downloads = { [`${base}/SHA256SUMS`]: { ok: true }, [`${base}/herdr-accounts-darwin-arm64`]: { ok: true } };
  const good = createFakeShell({ downloads, sumsText: `${GOOD_SHA}  herdr-accounts-darwin-arm64\n` });
  const ok = await installOrUpgradeCli({ exec: ghUnavailable, repoSlug: REPO, shells: { local: good } });
  assert.equal(ok.ok, true);
  assert.equal(ok.strategy, "github_release");

  const bad = createFakeShell({ downloads, sumsText: `${"b".repeat(64)}  herdr-accounts-darwin-arm64\n` });
  const mismatch = await installOrUpgradeCli({ exec: ghUnavailable, repoSlug: REPO, shells: { local: bad } });
  assert.equal(mismatch.ok, false);
  assert.match(en(mismatch.error), /Checksum mismatch/);
  assert.equal(bad.calls.deployed, false);
});

test("building from the repository says when main lacks the piece", async () => {
  const local = createFakeShell({ tools: { go: "/go", gh: "/gh" }, ghArchiveResult: { ok: false, missingPiece: true } });
  const exec = async (cmd, args) => (cmd === "/gh" && args[0] === "auth" ? { code: 0, stdout: "", stderr: "" } : { code: 1, stdout: "", stderr: "HTTP 404" });
  const res = await installOrUpgradeCli({ exec, repoSlug: REPO, shells: { local } });
  assert.equal(res.ok, false);
  assert.match(en(res.error), /owner\/kit@main does not contain account-manager\/cli yet/);
});

test("a remote Machine gets a local build uploaded with hc", async () => {
  const local = createFakeShell({ cliDir: "/src/kit/account-manager/cli", tools: { go: "/go", hc: "/hc" } });
  const remote = createFakeShell({ machine: "vps", platform: { os: "linux", arch: "amd64" } });
  const res = await installOrUpgradeCli({ exec: ghUnavailable, machine: "vps", repoSlug: REPO, shells: { local, remote } });
  assert.equal(res.ok, true);
  assert.equal(local.calls.built[0].targetOs, "linux");
  assert.equal(local.calls.uploaded[0].machine, "vps");
  assert.equal(remote.calls.finalized, true);
  assert.equal(res.executable, "~/.local/bin/herdr-accounts");
});

test("a remote failure falls back to the remote manual command", async () => {
  const local = createFakeShell();
  const remote = createFakeShell({ machine: "vps", platform: { os: "linux", arch: "amd64" } });
  const res = await installOrUpgradeCli({ exec: ghUnavailable, machine: "vps", repoSlug: REPO, shells: { local, remote } });
  assert.equal(res.ok, false);
  assert.match(en(res.error), /on vps/);
  assert.equal(res.manualCommand, REMOTE_INSTALL_COMMAND);
});

test("native Windows is refused with a pointer to WSL", async () => {
  const res = await installOrUpgradeCli({ exec: ghUnavailable, platform: "windows" });
  assert.equal(res.ok, false);
  assert.match(en(res.error), /WSL/);
});

test("describeMissingRelease separates an empty list from a failed download", () => {
  assert.match(en(describeMissingRelease({ repo: REPO, version: "0.1.0", listed: true, newest: "account-manager-v0.0.9" })), /account-manager-v0\.0\.9 .* could not be downloaded/);
});

test("version comparison flags only older release builds", () => {
  assert.equal(compareSemver("0.1.0", "0.1.0"), 0);
  assert.equal(compareSemver("v0.0.9", "0.1.0"), -1);
  assert.equal(compareSemver("dev", "0.1.0"), null);
  assert.equal(isCliOutdated("0.0.9", "0.1.0"), true);
  assert.equal(isCliOutdated("0.2.0", "0.1.0"), false);
  assert.equal(isCliOutdated("dev", "0.1.0"), false);
});

test("platform output maps Rosetta to the native arm64 build and rejects others", () => {
  assert.deepEqual(parsePlatformOutput("Darwin\nx86_64\n1\n"), { os: "darwin", arch: "arm64" });
  assert.deepEqual(parsePlatformOutput("Linux\naarch64\n0\n"), { os: "linux", arch: "arm64" });
  assert.equal(parsePlatformOutput("FreeBSD\namd64\n0\n"), null);
});

test("the checkout manual command builds only the executable from that checkout", () => {
  assert.equal(checkoutManualCommand("/src/kit/account-manager/cli"), "sh '/src/kit/account-manager/install.sh' --from-source --cli-only");
  assert.equal(checkoutManualCommand(""), INSTALL_COMMAND);
});

// --- Real /bin/sh: the source discovery script -------------------------------

function nodeExec(cmd, args, opts = {}) {
  return new Promise((resolve) => {
    execFile(cmd, args, { env: { ...process.env, ...(opts.env || {}) } }, (err, stdout, stderr) => {
      resolve({ code: err ? (typeof err.code === "number" ? err.code : 1) : 0, stdout, stderr });
    });
  });
}

function makeCheckout(root) {
  const cli = join(root, "account-manager", "cli");
  mkdirSync(join(cli, "cmd", "herdr-accounts"), { recursive: true });
  writeFileSync(join(cli, "go.mod"), "module x\n");
  writeFileSync(join(cli, "cmd", "herdr-accounts", "main.go"), "package main\n");
  mkdirSync(join(root, "account-manager", "mods", "account-manager"), { recursive: true });
  return cli;
}

test("source discovery finds an explicit dir, a symlinked mod, and source.json", async () => {
  const tmp = mkdtempSync(join(tmpdir(), "am-find-"));
  try {
    const cli = makeCheckout(join(tmp, "kit"));
    const shell = createPosixShell({ exec: nodeExec, safeExec });
    assert.equal(await shell.findSourceCheckout({ appHome: join(tmp, "nohome"), explicitDirs: [join(tmp, "kit", "account-manager")] }), cli);

    const appHome = join(tmp, "app");
    mkdirSync(join(appHome, "mods"), { recursive: true });
    symlinkSync(join(tmp, "kit", "account-manager", "mods", "account-manager"), join(appHome, "mods", "account-manager"));
    assert.equal(await shell.findSourceCheckout({ appHome }), cli);

    const appHome2 = join(tmp, "app2");
    mkdirSync(join(appHome2, "data", "herdr-works", "account-manager"), { recursive: true });
    writeFileSync(join(appHome2, "data", "herdr-works", "account-manager", "source.json"), JSON.stringify({ sourceDir: join(tmp, "kit", "account-manager", "cli") }));
    assert.equal(await shell.findSourceCheckout({ appHome: appHome2 }), cli);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
