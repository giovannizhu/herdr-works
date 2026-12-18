// Pure GPUI-free native Windows PowerShell adapter for the Host Daemon installer.
// Uses PowerShell (-EncodedCommand with UTF-8 output, Start-Process -RedirectStandardInput)
// and direct executables; NEVER invokes `sh`, `/bin/sh`, or `cmd.exe`.

import {
  CONTROL_EXEC_TIMEOUT_MS,
  DEFAULT_EXEC_TIMEOUT_MS,
  INSTALL_EXEC_TIMEOUT_MS,
  WINDOWS_INSTALL_COMMAND,
  classifyExecError,
} from "./protocol.js";
import { msg } from "./i18n.js";

const B64_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const UNSAFE_UPLOAD_ARG_RE = /[\s\x00-\x1f\x7f"']/;
const PS_UTF8_PREAMBLE =
  "try { [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false) } catch {}; $OutputEncoding = [System.Text.UTF8Encoding]::new($false)";
const MAX_PS_ERROR_LEN = 220;

const WIN_HTTP_CATCH_BLOCK = [
  "} catch {",
  "  $code = $null",
  "  try {",
  "    if ($_.Exception.Response -and $_.Exception.Response.StatusCode) {",
  "      $rawCode = $_.Exception.Response.StatusCode",
  "      $code = if ($null -ne $rawCode.value__) { [int]$rawCode.value__ } else { [int]$rawCode }",
  "    }",
  "  } catch {}",
  "  $msg = if ($_.Exception -and $_.Exception.Message) { ($_.Exception.Message -replace '[\\r\\n]+', ' ').Trim() } else { 'request failed' }",
  "  if ($code -and $code -gt 0) {",
  "    [Console]::Error.WriteLine(\"HTTP $code ($msg)\")",
  "  } else {",
  "    [Console]::Error.WriteLine($msg)",
  "  }",
  "  exit 1",
  "}",
];

const WIN_DETECT_ARCH_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  "$arch = $env:PROCESSOR_ARCHITEW6432",
  "if (-not $arch) { $arch = $env:PROCESSOR_ARCHITECTURE }",
  "if (-not $arch) {",
  "  try { $arch = [System.Runtime.InteropServices.RuntimeInformation]::OSArchitecture.ToString() } catch {}",
  "}",
  "Write-Output $arch",
].join("\n");

const WIN_MKTEMP_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  "$d = Join-Path ([IO.Path]::GetTempPath()) ('herdr-agy-resume-inst.' + [Guid]::NewGuid().ToString('N').Substring(0, 8))",
  "New-Item -ItemType Directory -Path $d -Force | Out-Null",
  "Write-Output $d",
].join("\n");

const WIN_FIND_TOOL_SCRIPTS = {
  go: [
    "$ErrorActionPreference = 'SilentlyContinue'",
    "$cmd = Get-Command go -ErrorAction SilentlyContinue",
    "if ($cmd -and $cmd.Source -and (Test-Path -LiteralPath $cmd.Source)) { Write-Output $cmd.Source; exit 0 }",
    "$candidates = @(",
    "  'C:\\Program Files\\Go\\bin\\go.exe',",
    "  (Join-Path $env:USERPROFILE 'scoop\\shims\\go.exe'),",
    "  (Join-Path $env:LOCALAPPDATA 'Programs\\Go\\bin\\go.exe')",
    ")",
    "foreach ($p in $candidates) {",
    "  if ($p -and (Test-Path -LiteralPath $p)) { Write-Output $p; exit 0 }",
    "}",
    "exit 1",
  ].join("\n"),
  gh: [
    "$ErrorActionPreference = 'SilentlyContinue'",
    "$cmd = Get-Command gh -ErrorAction SilentlyContinue",
    "if ($cmd -and $cmd.Source -and (Test-Path -LiteralPath $cmd.Source)) { Write-Output $cmd.Source; exit 0 }",
    "$candidates = @(",
    "  'C:\\Program Files\\GitHub CLI\\gh.exe',",
    "  (Join-Path $env:LOCALAPPDATA 'Programs\\GitHub CLI\\gh.exe'),",
    "  (Join-Path $env:USERPROFILE 'scoop\\shims\\gh.exe')",
    ")",
    "foreach ($p in $candidates) {",
    "  if ($p -and (Test-Path -LiteralPath $p)) { Write-Output $p; exit 0 }",
    "}",
    "exit 1",
  ].join("\n"),
  hc: [
    "$ErrorActionPreference = 'SilentlyContinue'",
    "$cmd = Get-Command hc -ErrorAction SilentlyContinue",
    "if ($cmd -and $cmd.Source -and (Test-Path -LiteralPath $cmd.Source)) { Write-Output $cmd.Source; exit 0 }",
    "$candidates = @(",
    "  (Join-Path $env:USERPROFILE '.local\\bin\\hc.exe'),",
    "  (Join-Path $env:LOCALAPPDATA 'Programs\\Herdr\\hc.exe'),",
    "  'C:\\Program Files\\Herdr\\hc.exe'",
    ")",
    "foreach ($p in $candidates) {",
    "  if ($p -and (Test-Path -LiteralPath $p)) { Write-Output $p; exit 0 }",
    "}",
    "exit 1",
  ].join("\n"),
};

function psQuote(value) {
  return `'${String(value ?? "").replace(/'/g, "''")}'`;
}

// Pure-JS UTF-16LE -> Base64 encoder (no Node `Buffer`; QuickJS/GPUI-safe)
// for `powershell -EncodedCommand`.
function encodePowerShellBase64(script) {
  const text = String(script ?? "");
  const bytes = new Uint8Array(text.length * 2);
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    bytes[i * 2] = code & 0xff;
    bytes[i * 2 + 1] = (code >>> 8) & 0xff;
  }
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i];
    const has1 = i + 1 < bytes.length;
    const has2 = i + 2 < bytes.length;
    const b1 = has1 ? bytes[i + 1] : 0;
    const b2 = has2 ? bytes[i + 2] : 0;
    const triple = (b0 << 16) | (b1 << 8) | b2;
    out += B64_ALPHABET[(triple >>> 18) & 0x3f];
    out += B64_ALPHABET[(triple >>> 12) & 0x3f];
    out += has1 ? B64_ALPHABET[(triple >>> 6) & 0x3f] : "=";
    out += has2 ? B64_ALPHABET[triple & 0x3f] : "=";
  }
  return out;
}

function parseWindowsArchOutput(stdout) {
  const firstLine = String(stdout ?? "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find(Boolean);
  if (!firstLine) return null;
  const norm = firstLine.toLowerCase();
  if (norm === "amd64" || norm === "x86_64" || norm === "x64") return "amd64";
  if (norm === "arm64" || norm === "aarch64") return "arm64";
  return null;
}

function buildCheckoutManualCommand(cliDir) {
  const clean = String(cliDir ?? "").trim().replace(/[\\/]+$/, "").replace(/\//g, "\\");
  if (!clean || !clean.toLowerCase().endsWith("\\cli")) return WINDOWS_INSTALL_COMMAND;
  const pieceDir = clean.slice(0, -4);
  if (!pieceDir) return WINDOWS_INSTALL_COMMAND;
  return `powershell -ExecutionPolicy Bypass -File ${psQuote(`${pieceDir}\\install.ps1`)} -FromSource`;
}

function decodeXmlEntities(text) {
  return text
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

function decodeClixmlEscapes(text) {
  return text
    .replace(/_x000D__x000A_/gi, "\n")
    .replace(/_x000A_/gi, "\n")
    .replace(/_x000D_/gi, "\n")
    .replace(/_x0009_/gi, " ");
}

function stripPowerShellTraceLines(text) {
  const rawLines = text.split(/\r?\n/);
  const kept = [];
  let inSourceEcho = false;
  for (const rawLine of rawLines) {
    const line = rawLine.trim();
    if (!line) continue;
    if (
      /^At\s+(?:line:\d+|.+?:\d+\s+char:\d+)/i.test(line) ||
      (!/https?:\/\//i.test(line) && /:\d+\s+[^\s:]+:\s*\d+\s*$/.test(line))
    ) {
      inSourceEcho = true;
      continue;
    }
    if (/^\+\s*(?:CategoryInfo|FullyQualifiedErrorId)\s*:/i.test(line)) {
      inSourceEcho = true;
      continue;
    }
    if (/^\+\s*~+\s*$/.test(line)) {
      continue;
    }
    if (inSourceEcho && /^\+\s+/.test(line)) {
      continue;
    }
    inSourceEcho = false;
    kept.push(line);
  }
  return kept.join(" ");
}

function sanitizePowerShellError(raw) {
  let out = String(raw ?? "").trim();
  if (!out) return "";

  const isClixml = /^#<\s*CLIXML/i.test(out) || /<Objs\b[^>]*>/i.test(out);
  if (isClixml) {
    out = out.replace(/#<\s*CLIXML\r?\n?/gi, "");
    out = out.replace(/<Obj\b[^>]*\bS="progress"[^>]*>[\s\S]*?<\/Obj>/gi, "");

    const errorChunks = [];
    const errRe = /<S\b[^>]*\bS="Error"[^>]*>([\s\S]*?)<\/S>/gi;
    let match;
    while ((match = errRe.exec(out)) !== null) {
      errorChunks.push(match[1]);
    }
    if (errorChunks.length > 0) {
      out = errorChunks.join("\n").replace(/<[^>]+>/g, " ");
    } else {
      out = out.replace(/<[^>]+>/g, " ");
    }
    out = decodeXmlEntities(out);
  }

  out = decodeClixmlEscapes(out);
  const filtered = stripPowerShellTraceLines(out);
  let cleaned = (filtered || out).replace(/\s+/g, " ").trim();

  if (cleaned.length > MAX_PS_ERROR_LEN) {
    cleaned = `${cleaned.slice(0, MAX_PS_ERROR_LEN - 1).trimEnd()}…`;
  }
  return cleaned;
}

async function runPowerShell(exec, safeExec, script, opts = {}) {
  const wrappedScript = `${PS_UTF8_PREAMBLE}\n${String(script ?? "")}`;
  const argv = [
    "-NoProfile",
    "-NonInteractive",
    "-OutputFormat",
    "Text",
    "-ExecutionPolicy",
    "Bypass",
    "-EncodedCommand",
    encodePowerShellBase64(wrappedScript),
  ];
  let res = await safeExec(exec, "powershell", argv, opts);
  if (!res.ok && res.code === -1 && classifyExecError(res.error) === "missing") {
    res = await safeExec(exec, "powershell.exe", argv, opts);
  }
  if (res.ok) return res;
  const cleanedError =
    sanitizePowerShellError(res.error) ||
    sanitizePowerShellError(res.stdout) ||
    `exit code ${res.code}`;
  return {
    ...res,
    error: cleanedError,
  };
}

// Unified source-checkout discovery matching the POSIX adapter's 5-tier priority:
//   1. Explicit props overrides
//   2. Installed mod checkout link ($appHome\mods\agy-auto-resume -> ..\..\cli)
//   3. Saved source.json ($savedDir or $appHome\data\herdr-works\agy-auto-resume\source.json)
//   4. $env:HERDR_KIT_DIR\agy-auto-resume\cli
//   5. Newest Herdr worktree checkout ($env:USERPROFILE\.herdr\worktrees\*\*\agy-auto-resume\cli)
function buildFindWindowsSourceScript({ appHome, savedSourceDir, explicitDirs }) {
  const quotedExplicit = explicitDirs.map((d) => psQuote(d)).join(", ");
  return [
    "$ErrorActionPreference = 'Stop'",
    "function Check-CliDir([string]$d) {",
    "  if ([string]::IsNullOrWhiteSpace($d)) { return $null }",
    "  if ((Test-Path -LiteralPath (Join-Path $d 'go.mod')) -and (Test-Path -LiteralPath (Join-Path $d 'cmd\\herdr-agy-resume\\main.go'))) {",
    "    return (Resolve-Path -LiteralPath $d).Path",
    "  }",
    "  $sub = Join-Path $d 'cli'",
    "  if ((Test-Path -LiteralPath (Join-Path $sub 'go.mod')) -and (Test-Path -LiteralPath (Join-Path $sub 'cmd\\herdr-agy-resume\\main.go'))) {",
    "    return (Resolve-Path -LiteralPath $sub).Path",
    "  }",
    "  return $null",
    "}",
    `$appHome = ${psQuote(appHome)}`,
    `$savedDir = ${psQuote(savedSourceDir)}`,
    `$explicitDirs = @(${quotedExplicit})`,
    "$found = $null",
    "foreach ($d in $explicitDirs) {",
    "  $found = Check-CliDir $d",
    "  if ($found) { break }",
    "}",
    "if (-not $appHome) {",
    "  if ($env:HERDR_APP_HOME) { $appHome = $env:HERDR_APP_HOME }",
    "  elseif ($env:APPDATA) { $appHome = Join-Path $env:APPDATA 'herdr-app' }",
    "}",
    "if (-not $found -and $appHome) {",
    "  $modPath = Join-Path $appHome 'mods\\agy-auto-resume'",
    "  if (Test-Path -LiteralPath $modPath) {",
    "    $item = Get-Item -LiteralPath $modPath -Force",
    "    $target = if ($item.Target) {",
    "      if ($item.Target -is [array]) { $item.Target[0] } else { [string]$item.Target }",
    "    } else {",
    "      $item.FullName",
    "    }",
    "    if ($target -and -not [IO.Path]::IsPathRooted($target)) {",
    "      $target = [IO.Path]::GetFullPath((Join-Path (Split-Path -Parent $modPath) $target))",
    "    }",
    "    if ($target) {",
    "      $cand = [IO.Path]::GetFullPath((Join-Path $target '..\\..\\cli'))",
    "      $found = Check-CliDir $cand",
    "    }",
    "  }",
    "}",
    "if (-not $found) { $found = Check-CliDir $savedDir }",
    "if (-not $found -and $appHome) {",
    "  $srcJson = Join-Path $appHome 'data\\herdr-works\\agy-auto-resume\\source.json'",
    "  if (Test-Path -LiteralPath $srcJson) {",
    "    try {",
    "      $parsed = Get-Content -LiteralPath $srcJson -Raw | ConvertFrom-Json",
    "      if ($parsed.sourceDir) { $found = Check-CliDir ([string]$parsed.sourceDir) }",
    "    } catch {}",
    "  }",
    "}",
    "if (-not $found -and $env:HERDR_KIT_DIR) {",
    "  $found = Check-CliDir (Join-Path $env:HERDR_KIT_DIR 'agy-auto-resume\\cli')",
    "}",
    "if (-not $found -and $env:USERPROFILE) {",
    "  $wtRoot = Join-Path $env:USERPROFILE '.herdr\\worktrees'",
    "  if (Test-Path -LiteralPath $wtRoot) {",
    "    $wtDirs = Get-ChildItem -Path (Join-Path $wtRoot '*\\*\\agy-auto-resume\\cli') -Directory -ErrorAction SilentlyContinue | Sort-Object LastWriteTimeUtc -Descending",
    "    foreach ($dir in $wtDirs) {",
    "      $found = Check-CliDir $dir.FullName",
    "      if ($found) { break }",
    "    }",
    "  }",
    "}",
    "if ($found) { Write-Output $found; exit 0 }",
    "exit 1",
  ].join("\n");
}

function buildGoBuildScript({ cliDir, targetOs, targetArch, goBin, version, outBin }) {
  return [
    "$ErrorActionPreference = 'Stop'",
    `Set-Location -LiteralPath ${psQuote(cliDir)}`,
    "$env:CGO_ENABLED = '0'",
    `$env:GOOS = ${psQuote(targetOs)}`,
    `$env:GOARCH = ${psQuote(targetArch)}`,
    `& ${psQuote(goBin)} build -trimpath -buildvcs=false -ldflags ${psQuote(`-s -w -buildid= -X main.version=${version}`)} -o ${psQuote(outBin)} ./cmd/herdr-agy-resume`,
    "if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }",
  ].join("\n");
}

function buildDownloadScript(url, destFile) {
  return [
    "$ErrorActionPreference = 'Stop'",
    "$ProgressPreference = 'SilentlyContinue'",
    "[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12",
    "try {",
    `  Invoke-WebRequest -UseBasicParsing -Headers @{ 'User-Agent' = 'herdr-agy-resume' } -Uri ${psQuote(url)} -OutFile ${psQuote(destFile)}`,
    ...WIN_HTTP_CATCH_BLOCK,
  ].join("\n");
}

function buildGetTextScript(url) {
  return [
    "$ErrorActionPreference = 'Stop'",
    "$ProgressPreference = 'SilentlyContinue'",
    "[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12",
    "try {",
    `  Write-Output (Invoke-WebRequest -UseBasicParsing -Headers @{ 'User-Agent' = 'herdr-agy-resume' } -Uri ${psQuote(url)}).Content`,
    ...WIN_HTTP_CATCH_BLOCK,
  ].join("\n");
}

function buildSha256Script(filePath) {
  return [
    "$ErrorActionPreference = 'Stop'",
    `(Get-FileHash -LiteralPath ${psQuote(filePath)} -Algorithm SHA256).Hash.ToLowerInvariant()`,
  ].join("\n");
}

function buildExtractZipScript({ extractDir, archivePath, outBin, binaryName }) {
  return [
    "$ErrorActionPreference = 'Stop'",
    `$extractDir = ${psQuote(extractDir)}`,
    `$archivePath = ${psQuote(archivePath)}`,
    `$outBin = ${psQuote(outBin)}`,
    `$binaryName = ${psQuote(binaryName)}`,
    "if (Test-Path -LiteralPath $extractDir) { Remove-Item -LiteralPath $extractDir -Recurse -Force }",
    "New-Item -ItemType Directory -Path $extractDir -Force | Out-Null",
    "Expand-Archive -LiteralPath $archivePath -DestinationPath $extractDir -Force",
    "$bin = Join-Path $extractDir $binaryName",
    "if (-not (Test-Path -LiteralPath $bin)) {",
    "  $found = Get-ChildItem -LiteralPath $extractDir -Filter $binaryName -Recurse -File | Select-Object -First 1",
    "  if ($found) { $bin = $found.FullName }",
    "}",
    "if (-not (Test-Path -LiteralPath $bin)) { throw ('Archive does not contain ' + $binaryName) }",
    "Move-Item -LiteralPath $bin -Destination $outBin -Force",
  ].join("\n");
}

function buildExtractTarGzScript({ extractDir, archivePath, outBin, binaryName }) {
  return [
    "$ErrorActionPreference = 'Stop'",
    `$extractDir = ${psQuote(extractDir)}`,
    `$archivePath = ${psQuote(archivePath)}`,
    `$outBin = ${psQuote(outBin)}`,
    `$binaryName = ${psQuote(binaryName)}`,
    "if (Test-Path -LiteralPath $extractDir) { Remove-Item -LiteralPath $extractDir -Recurse -Force }",
    "New-Item -ItemType Directory -Path $extractDir -Force | Out-Null",
    "& tar.exe -xzf $archivePath -C $extractDir",
    "if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }",
    "$bin = Join-Path $extractDir $binaryName",
    "if (-not (Test-Path -LiteralPath $bin)) { throw ('Archive does not contain ' + $binaryName) }",
    "Move-Item -LiteralPath $bin -Destination $outBin -Force",
  ].join("\n");
}

function buildGhZipballScript({ ghBin, repo, zipPath, extractDir }) {
  return [
    "$ErrorActionPreference = 'Stop'",
    `$ghBin = ${psQuote(ghBin)}`,
    `$repo = ${psQuote(repo)}`,
    `$zipPath = ${psQuote(zipPath)}`,
    `$extractDir = ${psQuote(extractDir)}`,
    "$proc = Start-Process -FilePath $ghBin -ArgumentList @('api', ('repos/' + $repo + '/zipball/HEAD')) -RedirectStandardOutput $zipPath -NoNewWindow -Wait -PassThru",
    "if ($proc.ExitCode -ne 0) { exit $proc.ExitCode }",
    "if (Test-Path -LiteralPath $extractDir) { Remove-Item -LiteralPath $extractDir -Recurse -Force }",
    "New-Item -ItemType Directory -Path $extractDir -Force | Out-Null",
    "Expand-Archive -LiteralPath $zipPath -DestinationPath $extractDir -Force",
    "$dirs = Get-ChildItem -LiteralPath $extractDir -Directory",
    "foreach ($d in $dirs) {",
    "  $cand = Join-Path $d.FullName 'agy-auto-resume\\cli'",
    "  if ((Test-Path -LiteralPath (Join-Path $cand 'go.mod')) -and (Test-Path -LiteralPath (Join-Path $cand 'cmd\\herdr-agy-resume\\main.go'))) {",
    "    Write-Output $cand",
    "    exit 0",
    "  }",
    "}",
    "exit 1",
  ].join("\n");
}

function buildDeployScript({ tmpBin, stageName, homeOverride }) {
  return [
    "$ErrorActionPreference = 'Stop'",
    `$tmpBin = ${psQuote(tmpBin)}`,
    `$stageName = ${psQuote(stageName)}`,
    `$homeOverride = ${psQuote(homeOverride)}`,
    "& $tmpBin --version | Out-Null",
    "if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }",
    "$baseHome = if ($homeOverride) { $homeOverride } else { $env:USERPROFILE }",
    "$binDir = Join-Path $baseHome '.local\\bin'",
    "New-Item -ItemType Directory -Path $binDir -Force | Out-Null",
    "$dest = Join-Path $binDir 'herdr-agy-resume.exe'",
    "if (Test-Path -LiteralPath $dest) {",
    "  try { & $dest daemon stop --json | Out-Null } catch {}",
    "}",
    "$stage = Join-Path $binDir $stageName",
    "Copy-Item -LiteralPath $tmpBin -Destination $stage -Force",
    "$old = $dest + '.old'",
    "if (Test-Path -LiteralPath $old) { Remove-Item -LiteralPath $old -Force -ErrorAction SilentlyContinue }",
    "if (Test-Path -LiteralPath $dest) { Move-Item -LiteralPath $dest -Destination $old -Force }",
    "try {",
    "  Move-Item -LiteralPath $stage -Destination $dest -Force",
    "} catch {",
    "  if ((Test-Path -LiteralPath $old) -and -not (Test-Path -LiteralPath $dest)) {",
    "    Move-Item -LiteralPath $old -Destination $dest -Force -ErrorAction SilentlyContinue",
    "  }",
    "  Remove-Item -LiteralPath $stage -Force -ErrorAction SilentlyContinue",
    "  throw",
    "}",
    "if (Test-Path -LiteralPath $old) { Remove-Item -LiteralPath $old -Force -ErrorAction SilentlyContinue }",
    "Write-Output $dest",
  ].join("\n");
}

function buildHcUploadScript({ hcBin, targetMachine, remoteStageRel, localBin }) {
  return [
    "$ErrorActionPreference = 'Stop'",
    `$hcBin = ${psQuote(hcBin)}`,
    `$machine = ${psQuote(targetMachine)}`,
    `$remoteStageRel = ${psQuote(remoteStageRel)}`,
    `$tmpBin = ${psQuote(localBin)}`,
    "$proc = Start-Process -FilePath $hcBin -ArgumentList @('file', 'write', '--on', $machine, $remoteStageRel) -RedirectStandardInput $tmpBin -NoNewWindow -Wait -PassThru",
    "if ($proc.ExitCode -ne 0) { exit $proc.ExitCode }",
  ].join("\n");
}

function buildRmRfScript(tmpDir) {
  return [
    `$p = ${psQuote(tmpDir)}`,
    "if ($p -and (Test-Path -LiteralPath $p)) {",
    "  Remove-Item -LiteralPath $p -Recurse -Force -ErrorAction SilentlyContinue",
    "}",
  ].join("\n");
}

export function createWindowsShell({ exec, readTextFile = null, safeExec }) {
  const execOpts = (timeout = DEFAULT_EXEC_TIMEOUT_MS) => ({ timeout });
  const ps = (script, timeout = DEFAULT_EXEC_TIMEOUT_MS) =>
    runPowerShell(exec, safeExec, script, execOpts(timeout));

  return {
    kind: "windows",
    isWindows: true,
    machine: null,
    defaultInstallCommand: WINDOWS_INSTALL_COMMAND,
    execOpts,
    joinPath: (...parts) =>
      parts
        .filter(Boolean)
        .map((p) => String(p).replace(/\//g, "\\").replace(/\\+$/, ""))
        .join("\\"),
    checkoutManualCommand: buildCheckoutManualCommand,

    async detectPlatform() {
      const res = await ps(WIN_DETECT_ARCH_SCRIPT);
      if (!res.ok) {
        return { ok: false, error: res.error || msg("install.detectWindowsArchFailed") };
      }
      const arch = parseWindowsArchOutput(res.stdout);
      if (!arch) {
        return {
          ok: false,
          error: msg("install.unsupportedWindowsArch", {
            arch: res.stdout.trim() || msg("compat.protocolUnknown"),
          }),
        };
      }
      return { ok: true, target: { os: "windows", arch } };
    },

    async createTempDir() {
      const res = await ps(WIN_MKTEMP_SCRIPT);
      const path = res.ok ? res.stdout.trim() : "";
      if (!path) {
        return { ok: false, error: res.error || msg("install.tempDirFailed") };
      }
      return { ok: true, path };
    },

    async removeTempDir(tmpDir) {
      if (!tmpDir) return;
      await ps(buildRmRfScript(tmpDir));
    },

    async makeDir(dirPath) {
      return ps(
        `$ErrorActionPreference = 'Stop'\nNew-Item -ItemType Directory -Path ${psQuote(dirPath)} -Force | Out-Null`,
      );
    },

    async findSourceCheckout({ appHome = "", savedSourceDir = "", explicitDirs = [] } = {}) {
      const cleanExplicit = (Array.isArray(explicitDirs) ? explicitDirs : [])
        .map((d) => String(d ?? "").trim())
        .filter(Boolean);
      const res = await ps(
        buildFindWindowsSourceScript({
          appHome: String(appHome || ""),
          savedSourceDir: String(savedSourceDir || ""),
          explicitDirs: cleanExplicit,
        }),
      );
      return res.ok ? res.stdout.trim() : "";
    },

    async findTool(toolName) {
      const script = WIN_FIND_TOOL_SCRIPTS[toolName];
      if (!script) return "";
      const res = await ps(script);
      return res.ok ? res.stdout.trim() : "";
    },

    async buildGoBinary({ cliDir, targetOs, targetArch, goBin, version, outBin }) {
      return ps(
        buildGoBuildScript({ cliDir, targetOs, targetArch, goBin, version, outBin }),
        INSTALL_EXEC_TIMEOUT_MS,
      );
    },

    async copyLocalBinary() {
      return { ok: false, error: msg("install.binaryReusePosixOnly") };
    },

    async downloadFile(url, destFile, timeout = INSTALL_EXEC_TIMEOUT_MS) {
      return ps(buildDownloadScript(url, destFile), timeout);
    },

    async fetchText(url, timeout = CONTROL_EXEC_TIMEOUT_MS) {
      return ps(buildGetTextScript(url), timeout);
    },

    async readText(filePath) {
      if (typeof readTextFile === "function") {
        try {
          const content = await readTextFile(filePath);
          if (typeof content === "string") return content;
        } catch {
          // Fall back to PowerShell Get-Content when temp path sits outside readTextFile scope.
        }
      }
      const res = await ps(
        `$ErrorActionPreference = 'Stop'\nGet-Content -LiteralPath ${psQuote(filePath)} -Raw`,
      );
      return res.ok ? res.stdout : null;
    },

    async sha256(filePath) {
      const res = await ps(buildSha256Script(filePath), CONTROL_EXEC_TIMEOUT_MS);
      const hash = res.stdout.trim().toLowerCase();
      if (!res.ok || !/^[0-9a-f]{64}$/.test(hash)) {
        return {
          ok: false,
          error: msg("install.sha256WindowsFailed"),
        };
      }
      return { ok: true, hash };
    },

    async extractBinary({ archivePath, archiveKind, extractDir, outBin, binaryName }) {
      const script =
        archiveKind === "tar.gz"
          ? buildExtractTarGzScript({ extractDir, archivePath, outBin, binaryName })
          : buildExtractZipScript({ extractDir, archivePath, outBin, binaryName });
      return ps(script, CONTROL_EXEC_TIMEOUT_MS);
    },

    async fetchGhSourceArchive({ ghBin, repo, tmpDir }) {
      const res = await ps(
        buildGhZipballScript({
          ghBin,
          repo,
          zipPath: `${tmpDir}\\repo.zip`,
          extractDir: `${tmpDir}\\src`,
        }),
        INSTALL_EXEC_TIMEOUT_MS,
      );
      const cliDir = res.ok ? res.stdout.trim() : "";
      return cliDir ? { ok: true, cliDir } : { ok: false, error: res.error };
    },

    async deployLocalBinary({ tmpBin, stageName, home = "" }) {
      const cleanWinHome = String(home || "").trim().replace(/[\\/]+$/, "").replace(/\//g, "\\");
      const winStageName = stageName.endsWith(".exe") ? stageName : `${stageName}.exe`;
      const res = await ps(
        buildDeployScript({ tmpBin, stageName: winStageName, homeOverride: cleanWinHome }),
        CONTROL_EXEC_TIMEOUT_MS,
      );
      if (!res.ok) {
        return { ok: false, error: res.error || msg("install.genericInstallError") };
      }
      const deployedPath = res.stdout.trim();
      const executable =
        deployedPath ||
        (cleanWinHome
          ? `${cleanWinHome}\\.local\\bin\\herdr-agy-resume.exe`
          : ".local\\bin\\herdr-agy-resume.exe");
      return { ok: true, executable };
    },

    async uploadToRemote({ hcBin, machine: targetMachine, remoteStageRel, localBin }) {
      if (
        !hcBin ||
        !targetMachine ||
        !remoteStageRel ||
        !localBin ||
        UNSAFE_UPLOAD_ARG_RE.test(targetMachine) ||
        UNSAFE_UPLOAD_ARG_RE.test(remoteStageRel)
      ) {
        return {
          ok: false,
          error: msg("install.unsafeUploadArgs"),
        };
      }
      return ps(
        buildHcUploadScript({ hcBin, targetMachine, remoteStageRel, localBin }),
        INSTALL_EXEC_TIMEOUT_MS,
      );
    },

    async finalizeRemoteBinary() {
      return { ok: false, error: msg("install.remoteWindowsUnsupported") };
    },

    async runSetup(installedExecutable) {
      return safeExec(
        exec,
        installedExecutable,
        ["install", "--json"],
        execOpts(CONTROL_EXEC_TIMEOUT_MS),
      );
    },
  };
}
