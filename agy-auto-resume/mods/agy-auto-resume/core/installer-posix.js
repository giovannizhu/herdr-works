// Pure GPUI-free POSIX shell adapter for the Host Daemon installer.
// Executes via `/bin/sh` (falling back to `sh` only if `/bin/sh` is missing)
// on local macOS/Linux/WSL hosts or remote `{ on: machine }` hosts.
// NEVER invoked locally on native Windows hosts.

import {
  CONTROL_EXEC_TIMEOUT_MS,
  DEFAULT_EXEC_TIMEOUT_MS,
  INSTALL_COMMAND,
  INSTALL_EXEC_TIMEOUT_MS,
  classifyExecError,
} from "./protocol.js";
import { msg } from "./i18n.js";

const SUPPORTED_POSIX_PLATFORMS = new Set([
  "darwin-arm64",
  "darwin-amd64",
  "linux-amd64",
  "linux-arm64",
]);

const PLATFORM_SCRIPT =
  "uname -s; uname -m; sysctl -n sysctl.proc_translated 2>/dev/null || echo 0";

const MKTEMP_SCRIPT =
  'mktemp -d "${TMPDIR:-/tmp}/herdr-agy-resume-inst.XXXXXX"';

const FIND_TOOL_SCRIPTS = {
  go:
    'for p in "$(command -v go 2>/dev/null || true)" /usr/local/go/bin/go /opt/homebrew/bin/go /usr/local/bin/go "$HOME/go/bin/go" "$HOME/.local/bin/go" "$HOME/.local/share/mise/shims/go" "$HOME/.local/share/mise/installs/go"/*/bin/go "$HOME/.asdf/shims/go"; do ' +
    'if [ -n "$p" ] && [ -x "$p" ]; then printf "%s\\n" "$p"; exit 0; fi; ' +
    "done; exit 1",
  gh:
    'for p in "$(command -v gh 2>/dev/null || true)" /opt/homebrew/bin/gh /usr/local/bin/gh /usr/bin/gh "$HOME/.local/bin/gh" "$HOME/.local/share/mise/shims/gh" "$HOME/.asdf/shims/gh"; do ' +
    'if [ -n "$p" ] && [ -x "$p" ]; then printf "%s\\n" "$p"; exit 0; fi; ' +
    "done; exit 1",
  hc:
    'for p in "$(command -v hc 2>/dev/null || true)" "$HOME/.local/bin/hc" "$HOME/.local/share/mise/shims/hc" /opt/homebrew/bin/hc /usr/local/bin/hc; do ' +
    'if [ -n "$p" ] && [ -x "$p" ]; then printf "%s\\n" "$p"; exit 0; fi; ' +
    "done; exit 1",
};

// Unified source-checkout discovery across local and remote POSIX hosts.
// Positional args: $1=appHome, $2=savedSourceDir, $3..=explicitDirs
// Priority:
//   1. Explicit props overrides ($3..)
//   2. Installed mod checkout link ($appHome/mods/agy-auto-resume -> ../../cli)
//   3. Saved source.json ($savedSourceDir or $appHome/data/herdr-works/agy-auto-resume/source.json)
//   4. $HERDR_KIT_DIR/agy-auto-resume/cli
//   5. Newest Herdr worktree checkout ($HOME/.herdr/worktrees/*/*/agy-auto-resume/cli)
const FIND_SOURCE_SCRIPT = [
  "check_cli_dir() {",
  '  d="$1"',
  '  [ -n "$d" ] || return 1',
  '  if [ -f "$d/go.mod" ] && [ -f "$d/cmd/herdr-agy-resume/main.go" ]; then (cd -P "$d" 2>/dev/null && pwd); return 0; fi',
  '  if [ -f "$d/cli/go.mod" ] && [ -f "$d/cli/cmd/herdr-agy-resume/main.go" ]; then (cd -P "$d/cli" 2>/dev/null && pwd); return 0; fi',
  "  return 1",
  "}",
  'app_home="$1"',
  'saved_dir="$2"',
  "shift 2 2>/dev/null || true",
  'for explicit in "$@"; do',
  '  if check_cli_dir "$explicit"; then exit 0; fi',
  "done",
  'if [ -z "$app_home" ]; then app_home="${HERDR_APP_HOME:-$HOME/.config/herdr-app}"; fi',
  'if [ -n "$app_home" ] && [ -d "$app_home/mods/agy-auto-resume" ]; then',
  '  real_mod="$(cd -P "$app_home/mods/agy-auto-resume" 2>/dev/null && pwd || true)"',
  '  if [ -n "$real_mod" ] && check_cli_dir "$real_mod/../../cli"; then exit 0; fi',
  "fi",
  'if check_cli_dir "$saved_dir"; then exit 0; fi',
  'src_json="$app_home/data/herdr-works/agy-auto-resume/source.json"',
  'if [ -n "$app_home" ] && [ -f "$src_json" ]; then',
  '  file_saved="$(sed -n \'s/.*"sourceDir"[[:space:]]*:[[:space:]]*"\\([^"]*\\)".*/\\1/p\' "$src_json" | head -n 1)"',
  '  if [ -n "$file_saved" ] && check_cli_dir "$file_saved"; then exit 0; fi',
  "fi",
  'if [ -n "${HERDR_KIT_DIR:-}" ] && check_cli_dir "$HERDR_KIT_DIR/agy-auto-resume/cli"; then exit 0; fi',
  'best=""',
  'for d in "$HOME/.herdr/worktrees"/*/*/agy-auto-resume/cli; do',
  '  if [ -f "$d/go.mod" ] && [ -f "$d/cmd/herdr-agy-resume/main.go" ]; then',
  '    if [ -z "$best" ] || [ "$d" -nt "$best" ]; then best="$d"; fi',
  "  fi",
  "done",
  'if [ -n "$best" ] && check_cli_dir "$best"; then exit 0; fi',
  "exit 1",
].join("\n");

// Positional args: $1=cliDir, $2=GOOS, $3=GOARCH, $4=goBin, $5=version, $6=outBin
const GO_BUILD_SCRIPT =
  'cd "$1" && CGO_ENABLED=0 GOOS="$2" GOARCH="$3" "$4" build -trimpath -buildvcs=false ' +
  '-ldflags "-s -w -buildid= -X main.version=$5" -o "$6" ./cmd/herdr-agy-resume';

// Positional args: $1=localExecutable, $2=homeDir, $3=outBin
const COPY_LOCAL_BIN_SCRIPT = [
  'exe="$1"',
  'if [ "$exe" = "herdr-agy-resume" ]; then',
  '  found="$(command -v herdr-agy-resume 2>/dev/null || true)"',
  '  if [ -z "$found" ] && [ -n "$2" ] && [ -x "$2/.local/bin/herdr-agy-resume" ]; then found="$2/.local/bin/herdr-agy-resume"; fi',
  '  exe="$found"',
  "fi",
  '[ -n "$exe" ] && [ -x "$exe" ] || exit 1',
  '"$exe" --version >/dev/null 2>&1 || exit 1',
  'cp "$exe" "$3" && chmod 755 "$3"',
].join("\n");

// Positional args: $1=url, $2=destFile
const CURL_DOWNLOAD_SCRIPT =
  'curl --proto "=https" --tlsv1.2 -fsSL -w "\\n%{http_code}" -o "$2" "$1"';

// Positional args: $1=url
const CURL_GET_SCRIPT = 'curl --proto "=https" --tlsv1.2 -fsSL "$1"';

// Positional args: $1=filePath
const SHA256_SCRIPT =
  'if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1" | awk \'{print $1}\'; ' +
  'elif command -v shasum >/dev/null 2>&1; then shasum -a 256 "$1" | awk \'{print $1}\'; ' +
  "else exit 1; fi";

// Positional args: $1=extractDir, $2=archivePath, $3=outBin, $4=binaryName
const EXTRACT_TAR_SCRIPT =
  'rm -rf "$1" && mkdir -p "$1" && tar -xzf "$2" -C "$1" && [ -f "$1/$4" ] && mv "$1/$4" "$3" && chmod 755 "$3"';

// Positional args: $1=ghBin, $2=repoSlug, $3=tarballPath, $4=extractDir
const GH_SOURCE_TARBALL_SCRIPT = [
  '"$1" api "repos/$2/tarball/HEAD" > "$3" &&',
  'rm -rf "$4" && mkdir -p "$4" &&',
  'tar -xzf "$3" -C "$4" &&',
  'for d in "$4"/*/agy-auto-resume/cli; do',
  '  if [ -f "$d/go.mod" ] && [ -f "$d/cmd/herdr-agy-resume/main.go" ]; then printf "%s\\n" "$d"; exit 0; fi',
  "done",
  "exit 1",
].join("\n");

// Positional args: $1=tmpBin, $2=stageName
const DEPLOY_LOCAL_SCRIPT = [
  '"$1" --version >/dev/null 2>&1 || exit 1',
  'mkdir -p "$HOME/.local/bin"',
  'stage="$HOME/.local/bin/$2"',
  'dest="$HOME/.local/bin/herdr-agy-resume"',
  'cp "$1" "$stage" && chmod 755 "$stage" && mv -f "$stage" "$dest" || { rm -f "$stage"; exit 1; }',
].join("\n");

// Positional args: $1=hcBin, $2=machine, $3=remoteStageRel, $4=localTmpBin
const UPLOAD_REMOTE_SCRIPT = '"$1" file write --on "$2" "$3" < "$4"';

// Positional args: $1=remoteStageRel
const FINALIZE_REMOTE_SCRIPT = [
  'stage="$HOME/$1"',
  'dest="$HOME/.local/bin/herdr-agy-resume"',
  'chmod 755 "$stage" && "$stage" --version >/dev/null 2>&1 && mv -f "$stage" "$dest" || { rm -f "$stage"; exit 1; }',
].join("\n");

const RUN_INSTALL_SCRIPT = '"$HOME/.local/bin/herdr-agy-resume" install --json';
const RM_RF_SCRIPT = 'rm -rf "$1"';

function shellQuote(raw) {
  return `'${String(raw).replace(/'/g, "'\\''")}'`;
}

function parsePlatformOutput(stdout) {
  const lines = String(stdout ?? "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const kernel = lines[0] || "";
  const machine = lines[1] || "";
  const translated = lines[2] || "0";

  let os = "";
  if (kernel === "Darwin") os = "darwin";
  else if (kernel === "Linux") os = "linux";

  let arch = "";
  if (machine === "x86_64" || machine === "amd64") arch = "amd64";
  else if (machine === "arm64" || machine === "aarch64") arch = "arm64";

  if (os === "darwin" && arch === "amd64" && translated === "1") {
    arch = "arm64";
  }

  if (!os || !arch || !SUPPORTED_POSIX_PLATFORMS.has(`${os}-${arch}`)) {
    return null;
  }
  return { os, arch };
}

function buildCheckoutManualCommand(cliDir) {
  const clean = String(cliDir ?? "").trim().replace(/[\\/]+$/, "");
  if (!clean || !clean.endsWith("/cli")) return INSTALL_COMMAND;
  const pieceDir = clean.slice(0, -4);
  if (!pieceDir) return INSTALL_COMMAND;
  return `bash ${shellQuote(`${pieceDir}/install.sh`)} --from-source`;
}

// Prefers `/bin/sh` so stripped PATH environments on macOS/Linux still work,
// falling back to bare `sh` only when `/bin/sh` itself is missing.
async function runPosixShell(exec, safeExec, script, args = [], opts = {}) {
  const argv = args.length > 0 ? ["-c", script, "sh", ...args] : ["-c", script];
  const first = await safeExec(exec, "/bin/sh", argv, opts);
  if (first.ok || first.code !== -1 || classifyExecError(first.error) !== "missing") {
    return first;
  }
  return safeExec(exec, "sh", argv, opts);
}

export function createPosixShell({ exec, readTextFile = null, safeExec, machine = null }) {
  const cleanMachine = typeof machine === "string" && machine.trim() ? machine.trim() : null;
  const execOpts = (timeout = DEFAULT_EXEC_TIMEOUT_MS) =>
    cleanMachine ? { on: cleanMachine, timeout } : { timeout };
  const sh = (script, args = [], timeout = DEFAULT_EXEC_TIMEOUT_MS) =>
    runPosixShell(exec, safeExec, script, args, execOpts(timeout));

  return {
    kind: "posix",
    isWindows: false,
    machine: cleanMachine,
    defaultInstallCommand: INSTALL_COMMAND,
    execOpts,
    joinPath: (...parts) => parts.filter(Boolean).join("/").replace(/\/{2,}/g, "/"),
    checkoutManualCommand: buildCheckoutManualCommand,

    async detectPlatform() {
      const res = await sh(PLATFORM_SCRIPT);
      if (!res.ok) {
        return { ok: false, error: res.error || msg("install.detectPlatformFailed") };
      }
      const target = parsePlatformOutput(res.stdout);
      if (!target) {
        const raw = res.stdout.trim().replace(/\s+/g, " ") || "unknown";
        return { ok: false, error: msg("install.unsupportedPlatform", { platform: raw }) };
      }
      return { ok: true, target };
    },

    async createTempDir() {
      const res = await sh(MKTEMP_SCRIPT);
      const path = res.ok ? res.stdout.trim() : "";
      if (!path) {
        return { ok: false, error: res.error || msg("install.tempDirFailed") };
      }
      return { ok: true, path };
    },

    async removeTempDir(tmpDir) {
      if (!tmpDir) return;
      await sh(RM_RF_SCRIPT, [tmpDir]);
    },

    async makeDir(dirPath) {
      return sh('mkdir -p "$1"', [dirPath]);
    },

    async findSourceCheckout({ appHome = "", savedSourceDir = "", explicitDirs = [] } = {}) {
      const cleanExplicit = (Array.isArray(explicitDirs) ? explicitDirs : [])
        .map((d) => String(d ?? "").trim())
        .filter(Boolean);
      const res = await sh(FIND_SOURCE_SCRIPT, [
        String(appHome || ""),
        String(savedSourceDir || ""),
        ...cleanExplicit,
      ]);
      return res.ok ? res.stdout.trim() : "";
    },

    async findTool(toolName) {
      const script = FIND_TOOL_SCRIPTS[toolName];
      if (!script) return "";
      const res = await sh(script);
      return res.ok ? res.stdout.trim() : "";
    },

    async buildGoBinary({ cliDir, targetOs, targetArch, goBin, version, outBin }) {
      return sh(
        GO_BUILD_SCRIPT,
        [cliDir, targetOs, targetArch, goBin, version, outBin],
        INSTALL_EXEC_TIMEOUT_MS,
      );
    },

    async copyLocalBinary({ executable, home = "", outBin }) {
      return sh(
        COPY_LOCAL_BIN_SCRIPT,
        [String(executable || "").trim(), String(home || ""), outBin],
        CONTROL_EXEC_TIMEOUT_MS,
      );
    },

    async downloadFile(url, destFile, timeout = INSTALL_EXEC_TIMEOUT_MS) {
      return sh(CURL_DOWNLOAD_SCRIPT, [url, destFile], timeout);
    },

    async fetchText(url, timeout = CONTROL_EXEC_TIMEOUT_MS) {
      return sh(CURL_GET_SCRIPT, [url], timeout);
    },

    async readText(filePath) {
      if (typeof readTextFile === "function") {
        try {
          const content = cleanMachine
            ? await readTextFile(filePath, { on: cleanMachine })
            : await readTextFile(filePath);
          if (typeof content === "string") return content;
        } catch {
          // Fall back to `cat` when temp path sits outside readTextFile's scope.
        }
      }
      const res = await sh('cat "$1"', [filePath]);
      return res.ok ? res.stdout : null;
    },

    async sha256(filePath) {
      const res = await sh(SHA256_SCRIPT, [filePath], CONTROL_EXEC_TIMEOUT_MS);
      const hash = res.stdout.trim().toLowerCase();
      if (!res.ok || !/^[0-9a-f]{64}$/.test(hash)) {
        return {
          ok: false,
          error: msg("install.sha256Missing"),
        };
      }
      return { ok: true, hash };
    },

    async extractBinary({ archivePath, extractDir, outBin, binaryName }) {
      return sh(
        EXTRACT_TAR_SCRIPT,
        [extractDir, archivePath, outBin, binaryName],
        CONTROL_EXEC_TIMEOUT_MS,
      );
    },

    async fetchGhSourceArchive({ ghBin, repo, tmpDir }) {
      const res = await sh(
        GH_SOURCE_TARBALL_SCRIPT,
        [ghBin, repo, `${tmpDir}/repo.tar.gz`, `${tmpDir}/src`],
        INSTALL_EXEC_TIMEOUT_MS,
      );
      const cliDir = res.ok ? res.stdout.trim() : "";
      return cliDir ? { ok: true, cliDir } : { ok: false, error: res.error };
    },

    async deployLocalBinary({ tmpBin, stageName, home = "" }) {
      const res = await sh(DEPLOY_LOCAL_SCRIPT, [tmpBin, stageName], CONTROL_EXEC_TIMEOUT_MS);
      if (!res.ok) {
        return { ok: false, error: res.error || msg("install.genericInstallError") };
      }
      if (cleanMachine) {
        return { ok: true, executable: ".local/bin/herdr-agy-resume" };
      }
      const cleanHome = String(home || "").trim().replace(/[\\/]+$/, "");
      const executable = cleanHome
        ? `${cleanHome}/.local/bin/herdr-agy-resume`
        : ".local/bin/herdr-agy-resume";
      return { ok: true, executable };
    },

    async uploadToRemote({ hcBin, machine: targetMachine, remoteStageRel, localBin }) {
      return sh(
        UPLOAD_REMOTE_SCRIPT,
        [hcBin, targetMachine, remoteStageRel, localBin],
        INSTALL_EXEC_TIMEOUT_MS,
      );
    },

    async finalizeRemoteBinary({ remoteStageRel }) {
      const res = await sh(FINALIZE_REMOTE_SCRIPT, [remoteStageRel], CONTROL_EXEC_TIMEOUT_MS);
      if (!res.ok) {
        return { ok: false, error: res.error || msg("install.genericVerifyError") };
      }
      return { ok: true, executable: ".local/bin/herdr-agy-resume" };
    },

    async runSetup() {
      return sh(RUN_INSTALL_SCRIPT, [], CONTROL_EXEC_TIMEOUT_MS);
    },
  };
}
