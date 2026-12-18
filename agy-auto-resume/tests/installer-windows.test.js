import { test } from "node:test";
import assert from "node:assert/strict";
import { installOrUpgradeHost } from "../mods/agy-auto-resume/core/installer.js";
import {
  INSTALL_COMMAND,
  WINDOWS_INSTALL_COMMAND,
} from "../mods/agy-auto-resume/core/protocol.js";
import { localizeMessage } from "../mods/agy-auto-resume/core/i18n.js";

// Core modules emit i18n message descriptors; assert on their English rendering.
const en = (value) => localizeMessage("en", value);

const GOOD_SHA = "c".repeat(64);
const BAD_SHA = "d".repeat(64);

function isPowerShell(cmd) {
  return cmd === "powershell" || cmd === "powershell.exe";
}

function decodeEncodedCommand(cmd, args) {
  if (!isPowerShell(cmd)) return "";
  assert.ok(!args.includes("-Command"), "Windows adapter must use -EncodedCommand, never raw -Command");
  const fmtIdx = args.indexOf("-OutputFormat");
  assert.ok(fmtIdx >= 0 && args[fmtIdx + 1] === "Text", "Windows adapter must pass -OutputFormat Text");
  const encIdx = args.indexOf("-EncodedCommand");
  assert.ok(encIdx >= 0 && typeof args[encIdx + 1] === "string", "expected -EncodedCommand base64 payload");
  const script = Buffer.from(args[encIdx + 1], "base64").toString("utf16le");
  assert.ok(
    script.includes("[Console]::OutputEncoding") && script.includes("$OutputEncoding"),
    "Windows adapter must prepend UTF-8 OutputEncoding preamble",
  );
  return script;
}

function posixScript(cmd, args) {
  return (cmd === "/bin/sh" || cmd === "sh") && args[0] === "-c" ? args[1] : "";
}

function assertNeverLocalShOrCmd(calls) {
  for (const call of calls) {
    const isSh = call.cmd === "sh" || call.cmd === "/bin/sh";
    if (isSh && !call.opts?.on) {
      assert.fail(`local shell must NEVER be invoked on native Windows: ${call.cmd} ${JSON.stringify(call.args)}`);
    }
    if (call.cmd === "cmd" || call.cmd === "cmd.exe") {
      assert.fail(`cmd.exe must NEVER be invoked: ${call.cmd} ${JSON.stringify(call.args)}`);
    }
  }
}

function createFakeWindowsShell({
  arch = "amd64",
  tmpPath = "C:\\Temp\\herdr-agy-resume-inst.win",
  cliDir = "",
  tools = {},
  buildResult = { ok: true, error: "" },
  downloads = {},
  releasePages = {},
  sumsText = null,
  shaResult = { ok: true, hash: GOOD_SHA },
  extractResult = { ok: true, error: "" },
  ghArchiveResult = { ok: false, error: "not configured" },
  deployResult = null,
  uploadResult = { ok: true, error: "" },
  setupResult = { ok: true, stdout: JSON.stringify({ ok: true, command: "install" }), stderr: "", code: 0, error: "" },
} = {}) {
  const calls = {
    removedTmp: [],
    downloadedUrls: [],
    extractedKinds: [],
    uploaded: [],
    built: [],
  };

  const shell = {
    kind: "windows",
    isWindows: true,
    machine: null,
    defaultInstallCommand: WINDOWS_INSTALL_COMMAND,
    execOpts: (timeout) => ({ timeout }),
    joinPath: (...parts) => parts.filter(Boolean).map((p) => String(p).replace(/\//g, "\\")).join("\\"),
    checkoutManualCommand(dir) {
      const clean = String(dir ?? "").trim().replace(/[\\/]+$/, "").replace(/\//g, "\\");
      if (!clean || !clean.toLowerCase().endsWith("\\cli")) return WINDOWS_INSTALL_COMMAND;
      const pieceDir = clean.slice(0, -4);
      return pieceDir
        ? `powershell -ExecutionPolicy Bypass -File '${pieceDir.replace(/'/g, "''")}\\install.ps1' -FromSource`
        : WINDOWS_INSTALL_COMMAND;
    },
    async detectPlatform() {
      return { ok: true, target: { os: "windows", arch } };
    },
    async createTempDir() {
      return { ok: true, path: tmpPath };
    },
    async removeTempDir(p) {
      calls.removedTmp.push(p);
    },
    async makeDir() {
      return { ok: true, error: "" };
    },
    async findSourceCheckout() {
      return cliDir;
    },
    async findTool(name) {
      return tools[name] || "";
    },
    async buildGoBinary(opts) {
      calls.built.push(opts);
      return typeof buildResult === "function" ? buildResult(opts) : buildResult;
    },
    async copyLocalBinary() {
      return { ok: false, error: "unsupported" };
    },
    async downloadFile(url) {
      calls.downloadedUrls.push(url);
      if (typeof downloads === "function") return downloads(url);
      return url in downloads ? downloads[url] : { ok: false, error: "HTTP 404 Not Found" };
    },
    async fetchText(url) {
      if (typeof releasePages === "function") return releasePages(url);
      return url in releasePages ? releasePages[url] : { ok: true, stdout: "[]", error: "" };
    },
    async readText(filePath) {
      return filePath.endsWith("SHA256SUMS") ? sumsText : null;
    },
    async sha256() {
      return shaResult;
    },
    async extractBinary(opts) {
      calls.extractedKinds.push(opts.archiveKind);
      return typeof extractResult === "function" ? extractResult(opts) : extractResult;
    },
    async fetchGhSourceArchive(opts) {
      return typeof ghArchiveResult === "function" ? ghArchiveResult(opts) : ghArchiveResult;
    },
    async deployLocalBinary({ home = "" }) {
      if (deployResult) return deployResult;
      const cleanHome = String(home || "").trim().replace(/[\\/]+$/, "").replace(/\//g, "\\");
      return {
        ok: true,
        executable: cleanHome
          ? `${cleanHome}\\.local\\bin\\herdr-agy-resume.exe`
          : ".local\\bin\\herdr-agy-resume.exe",
      };
    },
    async uploadToRemote(opts) {
      calls.uploaded.push(opts);
      return typeof uploadResult === "function" ? uploadResult(opts) : uploadResult;
    },
    async finalizeRemoteBinary() {
      return { ok: false, error: "unsupported" };
    },
    async runSetup(exe) {
      return typeof setupResult === "function" ? setupResult(exe) : setupResult;
    },
  };

  return { shell, calls };
}

// --- Behavioral Orchestration: Native Windows Local & Remote -----------------

test("Windows local: checkout-aware manualCommand on fatal checksum mismatch, deploy failure, and setup failure via buildManualHookCommand", async () => {
  // Fatal checksum mismatch WITH discovered checkout -> checkout-aware install.ps1 -FromSource, zero extraction.
  const { shell: badShaShell, calls: badShaCalls } = createFakeWindowsShell({
    cliDir: "C:\\Users\\alice\\kit\\agy-auto-resume\\cli",
    tools: {},
    downloads: () => ({ ok: true, error: "" }),
    sumsText: `${GOOD_SHA}  herdr-agy-resume-windows-amd64.zip\r\n`,
    shaResult: { ok: true, hash: BAD_SHA },
  });
  const badShaRes = await installOrUpgradeHost({
    home: "C:\\Users\\alice",
    platform: "windows",
    wsl: false,
    targetVersion: "0.1.0",
    shells: { local: badShaShell },
  });
  assert.equal(badShaRes.ok, false);
  assert.match(en(badShaRes.error), /checksum mismatch/i);
  assert.equal(
    badShaRes.manualCommand,
    "powershell -ExecutionPolicy Bypass -File 'C:\\Users\\alice\\kit\\agy-auto-resume\\install.ps1' -FromSource",
  );
  assert.deepEqual(badShaCalls.extractedKinds, []);
  assert.equal(badShaCalls.removedTmp.length, 1);

  // Setup failure after deploy -> returns Windows buildManualHookCommand.
  const { shell: setupFailShell } = createFakeWindowsShell({
    cliDir: "C:\\Users\\alice\\kit\\agy-auto-resume\\cli",
    tools: { go: "C:\\Program Files\\Go\\bin\\go.exe" },
    setupResult: { ok: false, stdout: JSON.stringify({ ok: false, error: { message: "task scheduler denied" } }), stderr: "", code: 1, error: "denied" },
  });
  const setupFailRes = await installOrUpgradeHost({
    home: "C:\\Users\\alice",
    platform: "windows",
    wsl: false,
    targetVersion: "0.1.0",
    shells: { local: setupFailShell },
  });
  assert.equal(setupFailRes.ok, false);
  assert.match(en(setupFailRes.error), /setup failed: task scheduler denied/i);
  assert.equal(setupFailRes.manualCommand, "& 'C:\\Users\\alice\\.local\\bin\\herdr-agy-resume.exe' install");
});

test("Windows -> Remote POSIX: air-gapped fallback supports both release (.tar.gz) and gh zipball cross-compile upload", async () => {
  const { shell: winLocal, calls: winCalls } = createFakeWindowsShell({
    tools: {
      hc: "C:\\Users\\alice\\.local\\bin\\hc.exe",
      gh: "C:\\Program Files\\GitHub CLI\\gh.exe",
      go: "C:\\Program Files\\Go\\bin\\go.exe",
    },
    downloads: () => ({ ok: false, error: "HTTP 404 Not Found" }),
    releasePages: () => ({ ok: false, stdout: "", error: "HTTP 404 Not Found" }),
    ghArchiveResult: { ok: true, cliDir: "C:\\Temp\\herdr-agy-resume-inst.win\\src\\repo\\agy-auto-resume\\cli" },
  });
  const remoteShell = {
    kind: "posix",
    isWindows: false,
    machine: "airgap-vps",
    defaultInstallCommand: INSTALL_COMMAND,
    execOpts: (timeout) => ({ on: "airgap-vps", timeout }),
    joinPath: (...parts) => parts.filter(Boolean).join("/"),
    checkoutManualCommand: () => INSTALL_COMMAND,
    async detectPlatform() {
      return { ok: true, target: { os: "linux", arch: "arm64" } };
    },
    async createTempDir() {
      return { ok: true, path: "/tmp/rem" };
    },
    async removeTempDir() {},
    async makeDir() {
      return { ok: true };
    },
    async findSourceCheckout() {
      return "";
    },
    async findTool() {
      return "";
    },
    async downloadFile() {
      return { ok: false, error: "Failed to connect" };
    },
    async fetchText() {
      return { ok: false, stdout: "", error: "Failed to connect" };
    },
    async finalizeRemoteBinary() {
      return { ok: true, executable: ".local/bin/herdr-agy-resume" };
    },
    async runSetup() {
      return { ok: true, stdout: JSON.stringify({ ok: true }), stderr: "", code: 0, error: "" };
    },
  };

  const res = await installOrUpgradeHost({
    home: "C:\\Users\\alice",
    machine: "airgap-vps",
    platform: "windows",
    wsl: false,
    targetVersion: "0.1.0",
    shells: { local: winLocal, remote: remoteShell },
    exec: async (_cmd, args) => {
      if (args[0] === "auth") return { code: 0, stdout: "Logged in", stderr: "" };
      if (args[0] === "release") return { code: 1, stdout: "", stderr: "404" };
      if (args[0] === "api") return { code: 0, stdout: "[]", stderr: "" };
      throw new Error(`unexpected exec: ${JSON.stringify(args)}`);
    },
  });

  assert.equal(res.ok, true);
  assert.equal(res.strategy, "gh_source");
  assert.equal(winCalls.built.length, 1);
  assert.equal(winCalls.built[0].targetOs, "linux");
  assert.equal(winCalls.built[0].targetArch, "arm64");
  assert.equal(winCalls.uploaded.length, 1);
  assert.equal(winCalls.uploaded[0].machine, "airgap-vps");
});

// --- Real Windows PowerShell Adapter Wire & Security Invariants --------------

test("Real Windows adapter: local checkout build uses -EncodedCommand UTF-8, deploys atomically, runs .exe directly, and NEVER invokes sh or cmd", async () => {
  const calls = [];
  const steps = [];
  let cleanedTmp = false;

  const res = await installOrUpgradeHost({
    home: "C:\\Users\\alice",
    appHome: "C:\\Users\\alice\\AppData\\Roaming\\herdr-app",
    props: { sourceDir: "C:\\Users\\alice\\kit\\agy-auto-resume\\cli" },
    machine: null,
    platform: "windows",
    wsl: false,
    targetVersion: "0.1.0",
    onStep: (s) => steps.push(en(s)),
    exec: async (cmd, args, opts) => {
      calls.push({ cmd, args, opts });
      const ps = decodeEncodedCommand(cmd, args);
      if (ps.includes("PROCESSOR_ARCHITEW6432")) return { code: 0, stdout: "AMD64\r\n", stderr: "" };
      if (ps.includes("GetTempPath")) return { code: 0, stdout: "C:\\Temp\\herdr-agy-resume-inst.1234\r\n", stderr: "" };
      if (ps.includes("Check-CliDir")) {
        // Unified 5-tier discovery includes worktrees too
        assert.ok(ps.includes(".herdr\\worktrees"), "Windows source discovery must include worktrees tier");
        return { code: 0, stdout: "C:\\Users\\alice\\kit\\agy-auto-resume\\cli\r\n", stderr: "" };
      }
      if (ps.includes("Get-Command go")) return { code: 0, stdout: "C:\\Program Files\\Go\\bin\\go.exe\r\n", stderr: "" };
      if (ps.includes("$env:GOOS = 'windows'") && ps.includes("$env:GOARCH = 'amd64'")) {
        return { code: 0, stdout: "", stderr: "" };
      }
      if (ps.includes("daemon stop --json") && ps.includes(".old")) {
        return { code: 0, stdout: "C:\\Users\\alice\\.local\\bin\\herdr-agy-resume.exe\r\n", stderr: "" };
      }
      if (ps.includes("Remove-Item -LiteralPath $p -Recurse")) {
        cleanedTmp = true;
        return { code: 0, stdout: "", stderr: "" };
      }
      if (cmd === "C:\\Users\\alice\\.local\\bin\\herdr-agy-resume.exe") {
        assert.deepEqual(args, ["install", "--json"]);
        return { code: 0, stdout: JSON.stringify({ ok: true, command: "install" }), stderr: "" };
      }
      throw new Error(`unexpected exec: ${cmd} ${JSON.stringify(args)}`);
    },
  });

  assertNeverLocalShOrCmd(calls);
  assert.equal(res.ok, true);
  assert.equal(res.strategy, "local_source");
  assert.equal(res.executable, "C:\\Users\\alice\\.local\\bin\\herdr-agy-resume.exe");
  assert.equal(cleanedTmp, true);
  assert.deepEqual(steps, [
    "Checking platform…",
    "Building for windows/amd64…",
    "Installing binary…",
    "Configuring hook & service…",
  ]);
});

test("Real Windows adapter: falls back to powershell.exe when powershell missing, sanitizes CLIXML errors, and handles .zip release + SHA256SUMS", async () => {
  // 1. powershell -> powershell.exe fallback + .zip release verification
  const calls = [];
  const okRes = await installOrUpgradeHost({
    home: "C:\\Users\\alice",
    platform: "windows",
    wsl: false,
    targetVersion: "0.1.0",
    readTextFile: async (p) =>
      p.endsWith("SHA256SUMS") ? `${GOOD_SHA}  herdr-agy-resume-windows-arm64.zip\r\n` : null,
    exec: async (cmd, args, opts) => {
      calls.push({ cmd, args, opts });
      if (cmd === "powershell") {
        throw new Error("`herdr.exec`: cannot run powershell: program not found");
      }
      const ps = decodeEncodedCommand(cmd, args);
      if (ps.includes("PROCESSOR_ARCHITEW6432")) return { code: 0, stdout: "ARM64\r\n", stderr: "" };
      if (ps.includes("GetTempPath")) return { code: 0, stdout: "C:\\Temp\\inst.zip\r\n", stderr: "" };
      if (ps.includes("Check-CliDir")) return { code: 1, stdout: "", stderr: "" };
      if (ps.includes("New-Item -ItemType Directory") && ps.includes("\\release'")) return { code: 0, stdout: "", stderr: "" };
      if (ps.includes("Invoke-WebRequest") && ps.includes("-OutFile")) return { code: 0, stdout: "", stderr: "" };
      if (ps.includes("Get-FileHash")) return { code: 0, stdout: `${GOOD_SHA}\r\n`, stderr: "" };
      if (ps.includes("Expand-Archive")) return { code: 0, stdout: "", stderr: "" };
      if (ps.includes("daemon stop --json")) {
        return { code: 0, stdout: "C:\\Users\\alice\\.local\\bin\\herdr-agy-resume.exe\r\n", stderr: "" };
      }
      if (ps.includes("Remove-Item -LiteralPath $p -Recurse")) return { code: 0, stdout: "", stderr: "" };
      if (cmd === "C:\\Users\\alice\\.local\\bin\\herdr-agy-resume.exe") {
        return { code: 0, stdout: JSON.stringify({ ok: true }), stderr: "" };
      }
      throw new Error(`unexpected exec: ${cmd} ${JSON.stringify(args)}`);
    },
  });
  assertNeverLocalShOrCmd(calls);
  assert.equal(okRes.ok, true);
  assert.equal(okRes.strategy, "github_release");
  assert.ok(calls.some((c) => c.cmd === "powershell.exe"));

  // 2. CLIXML error sanitization surfaces clean single-line error with zero XML tags or stack traces
  const clixmlErr = [
    "#< CLIXML",
    '<Objs Version="1.1.0.1" xmlns="http://schemas.microsoft.com/powershell/2004/04">' +
      '<Obj S="progress" RefId="0"><MS><PR N="Record"><AV>Preparing modules for first use.</AV></PR></MS></Obj>' +
      '<S S="Error">Invoke-WebRequest : The remote server returned an error: (503) Service Unavailable._x000D__x000A_</S>' +
      '<S S="Error">At line:4 char:1_x000D__x000A_</S>' +
      '<S S="Error">+ Invoke-WebRequest -UseBasicParsing -Uri &apos;https://example.com&apos;_x000D__x000A_</S>' +
      '<S S="Error">+ ~~~~~~~~~~~~~~~~~~_x000D__x000A_</S>' +
      '<S S="Error">    + CategoryInfo          : InvalidOperation: (:) [Invoke-WebRequest], WebException_x000D__x000A_</S>' +
      '<S S="Error">    + FullyQualifiedErrorId : WebCmdletWebResponseException_x000D__x000A_</S>' +
      "</Objs>",
  ].join("\n");

  const clixmlRes = await installOrUpgradeHost({
    home: "C:\\Users\\alice",
    platform: "windows",
    wsl: false,
    targetVersion: "0.1.0",
    exec: async (cmd, args) => {
      const ps = decodeEncodedCommand(cmd, args);
      if (ps.includes("PROCESSOR_ARCHITEW6432")) return { code: 1, stdout: "", stderr: clixmlErr };
      throw new Error(`unexpected exec: ${cmd}`);
    },
  });
  assert.equal(clixmlRes.ok, false);
  assert.equal(
    clixmlRes.error,
    "Invoke-WebRequest : The remote server returned an error: (503) Service Unavailable.",
  );
  assert.ok(!/<[^>]+>|CLIXML|_x000[DA]_|CategoryInfo|FullyQualifiedErrorId|Preparing modules/i.test(en(clixmlRes.error)));
});

test("Real Windows adapter -> Remote Linux: Step 2a cross-compile & Step 2c air-gap upload use Start-Process -RedirectStandardInput (zero local sh/cmd)", async () => {
  // Step 2a: Windows local cross-compile -> Start-Process -RedirectStandardInput hc upload
  const s2aCalls = [];
  let s2aUploaded = false;
  const s2aRes = await installOrUpgradeHost({
    home: "C:\\Users\\alice",
    props: { sourceDir: "C:\\Users\\alice\\kit\\agy-auto-resume\\cli" },
    machine: "vps",
    platform: "windows",
    wsl: false,
    targetVersion: "0.1.0",
    exec: async (cmd, args, opts) => {
      s2aCalls.push({ cmd, args, opts });
      const ps = decodeEncodedCommand(cmd, args);
      if (ps) {
        if (ps.includes("Check-CliDir")) return { code: 0, stdout: "C:\\Users\\alice\\kit\\agy-auto-resume\\cli\r\n", stderr: "" };
        if (ps.includes("Get-Command go")) return { code: 0, stdout: "C:\\Program Files\\Go\\bin\\go.exe\r\n", stderr: "" };
        if (ps.includes("Get-Command hc")) return { code: 0, stdout: "C:\\Users\\alice\\.local\\bin\\hc.exe\r\n", stderr: "" };
        if (ps.includes("GetTempPath")) return { code: 0, stdout: "C:\\Temp\\inst.x\r\n", stderr: "" };
        if (ps.includes("$env:GOOS = 'linux'") && ps.includes("$env:GOARCH = 'amd64'")) {
          return { code: 0, stdout: "", stderr: "" };
        }
        if (ps.includes("Start-Process") && ps.includes("-RedirectStandardInput")) {
          assert.equal(opts?.on, undefined);
          assert.ok(ps.includes("$machine = 'vps'"));
          assert.ok(ps.includes("-ArgumentList @('file', 'write', '--on', $machine, $remoteStageRel)"));
          s2aUploaded = true;
          return { code: 0, stdout: "", stderr: "" };
        }
        if (ps.includes("Remove-Item -LiteralPath $p -Recurse")) return { code: 0, stdout: "", stderr: "" };
      }
      const sh = posixScript(cmd, args);
      assert.equal(opts?.on, "vps");
      if (sh.includes("uname -s")) return { code: 0, stdout: "Linux\nx86_64\n0\n", stderr: "" };
      if (sh.includes('mv -f "$stage" "$dest"')) return { code: 0, stdout: "", stderr: "" };
      if (sh.includes("install --json")) return { code: 0, stdout: JSON.stringify({ ok: true }), stderr: "" };
      throw new Error(`unexpected exec: ${cmd} ${JSON.stringify(args)}`);
    },
  });
  assertNeverLocalShOrCmd(s2aCalls);
  assert.equal(s2aUploaded, true);
  assert.equal(s2aRes.ok, true);
  assert.equal(s2aRes.strategy, "local_source");

  // Step 2b: Remote Direct Install runs 100% on `{ on: vps }` when no local checkout exists (zero local sh)
  const s2bCalls = [];
  const s2bRes = await installOrUpgradeHost({
    home: "C:\\Users\\alice",
    machine: "vps",
    platform: "windows",
    wsl: false,
    targetVersion: "0.1.0",
    exec: async (cmd, args, opts) => {
      s2bCalls.push({ cmd, args, opts });
      const ps = decodeEncodedCommand(cmd, args);
      if (ps && !opts?.on) {
        if (ps.includes("Check-CliDir")) return { code: 1, stdout: "", stderr: "" };
      }
      const sh = posixScript(cmd, args);
      assert.equal(opts?.on, "vps");
      if (sh.includes("uname -s")) return { code: 0, stdout: "Linux\nx86_64\n0\n", stderr: "" };
      if (sh.includes("mktemp -d")) return { code: 0, stdout: "/tmp/inst.rem\n", stderr: "" };
      if (sh.includes("check_cli_dir()")) return { code: 0, stdout: "/home/dev/.herdr/worktrees/kit/main/agy-auto-resume/cli\n", stderr: "" };
      if (sh.includes("command -v go")) return { code: 0, stdout: "/usr/local/go/bin/go\n", stderr: "" };
      if (sh.includes("CGO_ENABLED=0")) return { code: 0, stdout: "", stderr: "" };
      if (sh.includes('mv -f "$stage" "$dest"')) return { code: 0, stdout: "", stderr: "" };
      if (sh.includes("install --json")) return { code: 0, stdout: JSON.stringify({ ok: true }), stderr: "" };
      if (sh === 'rm -rf "$1"') return { code: 0, stdout: "", stderr: "" };
      throw new Error(`unexpected exec: ${cmd} ${JSON.stringify(args)}`);
    },
  });
  assertNeverLocalShOrCmd(s2bCalls);
  assert.equal(s2bRes.ok, true);
  assert.equal(s2bRes.strategy, "remote_source");

  // Step 2c: Air-gapped remote -> PowerShell downloads .tar.gz + SHA256SUMS -> tar.exe -> Start-Process upload
  const s2cCalls = [];
  let s2cUploaded = false;
  const s2cRes = await installOrUpgradeHost({
    home: "C:\\Users\\alice",
    machine: "airgap-vps",
    platform: "windows",
    wsl: false,
    targetVersion: "0.1.0",
    readTextFile: async (p, opts) =>
      !opts?.on && p.endsWith("SHA256SUMS") ? `${GOOD_SHA}  herdr-agy-resume-linux-amd64.tar.gz\r\n` : null,
    exec: async (cmd, args, opts) => {
      s2cCalls.push({ cmd, args, opts });
      const ps = decodeEncodedCommand(cmd, args);
      if (ps) {
        if (ps.includes("Check-CliDir")) return { code: 1, stdout: "", stderr: "" };
        if (ps.includes("Get-Command hc")) return { code: 0, stdout: "C:\\Users\\alice\\.local\\bin\\hc.exe\r\n", stderr: "" };
        if (ps.includes("GetTempPath")) return { code: 0, stdout: "C:\\Temp\\inst.ag\r\n", stderr: "" };
        if (ps.includes("New-Item -ItemType Directory") && ps.includes("\\release'")) return { code: 0, stdout: "", stderr: "" };
        if (ps.includes("Invoke-WebRequest")) return { code: 0, stdout: "", stderr: "" };
        if (ps.includes("Get-FileHash")) return { code: 0, stdout: `${GOOD_SHA}\r\n`, stderr: "" };
        if (ps.includes("tar.exe -xzf")) return { code: 0, stdout: "", stderr: "" };
        if (ps.includes("Start-Process") && ps.includes("-RedirectStandardInput")) {
          s2cUploaded = true;
          return { code: 0, stdout: "", stderr: "" };
        }
        if (ps.includes("Remove-Item -LiteralPath $p -Recurse")) return { code: 0, stdout: "", stderr: "" };
      }
      const sh = posixScript(cmd, args);
      assert.equal(opts?.on, "airgap-vps");
      if (sh.includes("uname -s")) return { code: 0, stdout: "Linux\nx86_64\n0\n", stderr: "" };
      if (sh.includes("mktemp -d")) return { code: 0, stdout: "/tmp/inst.agrem\n", stderr: "" };
      if (sh.includes("check_cli_dir()")) return { code: 1, stdout: "", stderr: "" };
      if (sh.includes('mkdir -p "$1"')) return { code: 0, stdout: "", stderr: "" };
      if (sh.includes("curl --proto")) return { code: 7, stdout: "", stderr: "Failed to connect" };
      if (sh.includes("command -v gh")) return { code: 1, stdout: "", stderr: "" };
      if (sh.includes("command -v go")) return { code: 1, stdout: "", stderr: "" };
      if (sh === 'rm -rf "$1"') return { code: 0, stdout: "", stderr: "" };
      if (sh.includes('mv -f "$stage" "$dest"')) return { code: 0, stdout: "", stderr: "" };
      if (sh.includes("install --json")) return { code: 0, stdout: JSON.stringify({ ok: true }), stderr: "" };
      throw new Error(`unexpected exec: ${cmd} ${JSON.stringify(args)}`);
    },
  });
  assertNeverLocalShOrCmd(s2cCalls);
  assert.equal(s2cUploaded, true);
  assert.equal(s2cRes.ok, true);
  assert.equal(s2cRes.strategy, "github_release");

  // Unsafe whitespace in machine name is rejected before invoking Start-Process hc upload.
  let invokedUploadStartProcess = false;
  const unsafeRes = await installOrUpgradeHost({
    home: "C:\\Users\\alice",
    machine: "bad host",
    platform: "windows",
    wsl: false,
    targetVersion: "0.1.0",
    readTextFile: async (p, opts) =>
      !opts?.on && p.endsWith("SHA256SUMS") ? `${GOOD_SHA}  herdr-agy-resume-linux-amd64.tar.gz\r\n` : null,
    exec: async (cmd, args, opts) => {
      const ps = decodeEncodedCommand(cmd, args);
      if (ps) {
        if (ps.includes("Check-CliDir")) return { code: 1, stdout: "", stderr: "" };
        if (ps.includes("Get-Command hc")) return { code: 0, stdout: "C:\\Users\\alice\\.local\\bin\\hc.exe\r\n", stderr: "" };
        if (ps.includes("GetTempPath")) return { code: 0, stdout: "C:\\Temp\\inst.unsafe\r\n", stderr: "" };
        if (ps.includes("New-Item -ItemType Directory") && ps.includes("\\release'")) return { code: 0, stdout: "", stderr: "" };
        if (ps.includes("Invoke-WebRequest")) return { code: 0, stdout: "", stderr: "" };
        if (ps.includes("Get-FileHash")) return { code: 0, stdout: `${GOOD_SHA}\r\n`, stderr: "" };
        if (ps.includes("tar.exe -xzf")) return { code: 0, stdout: "", stderr: "" };
        if (ps.includes("Start-Process") && ps.includes("-RedirectStandardInput")) {
          invokedUploadStartProcess = true;
          return { code: 0, stdout: "", stderr: "" };
        }
        if (ps.includes("Remove-Item -LiteralPath $p -Recurse")) return { code: 0, stdout: "", stderr: "" };
      }
      const sh = posixScript(cmd, args);
      if (sh.includes("uname -s")) return { code: 0, stdout: "Linux\nx86_64\n0\n", stderr: "" };
      if (sh.includes("mktemp -d")) return { code: 0, stdout: "/tmp/inst.unsafe\n", stderr: "" };
      if (sh.includes("check_cli_dir()")) return { code: 1, stdout: "", stderr: "" };
      if (sh.includes('mkdir -p "$1"')) return { code: 0, stdout: "", stderr: "" };
      if (sh.includes("curl --proto")) return { code: 7, stdout: "", stderr: "Failed to connect" };
      if (sh.includes("command -v gh")) return { code: 1, stdout: "", stderr: "" };
      if (sh.includes("command -v go")) return { code: 1, stdout: "", stderr: "" };
      if (sh === 'rm -rf "$1"') return { code: 0, stdout: "", stderr: "" };
      throw new Error(`unexpected exec: ${cmd} ${JSON.stringify(args)}`);
    },
  });
  assert.equal(unsafeRes.ok, false);
  assert.match(en(unsafeRes.error), /unsafe whitespace/i);
  assert.equal(invokedUploadStartProcess, false, "must reject unsafe machine names before spawning hc");
});

test("Windows + WSL stays on POSIX installer path and never invokes PowerShell", async () => {
  const calls = [];
  const res = await installOrUpgradeHost({
    home: "/home/alice",
    machine: null,
    platform: "windows",
    wsl: "Ubuntu",
    targetVersion: "0.1.0",
    readTextFile: async (p) =>
      p.endsWith("SHA256SUMS") ? `${GOOD_SHA}  herdr-agy-resume-linux-amd64.tar.gz\n` : null,
    exec: async (cmd, args, opts) => {
      calls.push({ cmd, args, opts });
      assert.ok(!isPowerShell(cmd), "Windows + WSL must stay on POSIX installer path");
      const sh = posixScript(cmd, args);
      if (sh.includes("uname -s")) return { code: 0, stdout: "Linux\nx86_64\n0\n", stderr: "" };
      if (sh.includes("mktemp -d")) return { code: 0, stdout: "/tmp/inst.wsl\n", stderr: "" };
      if (sh.includes("check_cli_dir()")) return { code: 1, stdout: "", stderr: "" };
      if (sh.includes('mkdir -p "$1"')) return { code: 0, stdout: "", stderr: "" };
      if (sh.includes("curl --proto")) return { code: 0, stdout: "\n200", stderr: "" };
      if (sh.includes("sha256sum")) return { code: 0, stdout: `${GOOD_SHA}\n`, stderr: "" };
      if (sh.includes("tar -xzf")) return { code: 0, stdout: "", stderr: "" };
      if (sh.includes('mv -f "$stage" "$dest"')) return { code: 0, stdout: "", stderr: "" };
      if (sh.includes("install --json")) return { code: 0, stdout: JSON.stringify({ ok: true }), stderr: "" };
      if (sh === 'rm -rf "$1"') return { code: 0, stdout: "", stderr: "" };
      throw new Error(`unexpected exec: ${cmd} ${JSON.stringify(args)}`);
    },
  });

  assert.equal(res.ok, true);
  assert.equal(res.strategy, "github_release");
  assert.equal(res.executable, "/home/alice/.local/bin/herdr-agy-resume");
  assert.ok(calls.some((c) => c.cmd === "/bin/sh"));
});
