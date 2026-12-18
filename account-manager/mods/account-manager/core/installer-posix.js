// POSIX shell adapter for the one-click herdr-accounts installer
// (core/installer.js). Runs `/bin/sh` (falling back to `sh` only when
// `/bin/sh` is missing) on the local macOS/Linux host or on a remote
// `{ on: machine }` host. Mirrors agy-auto-resume's installer adapter; pieces
// stay self-contained, so this is a copy adapted to herdr-accounts.
// Pure GPUI-free module (zero gpui-kit / gpui-base / herdr imports).

import { INSTALL_COMMAND, REMOTE_INSTALL_COMMAND } from "./contract.js";
import { msg } from "./i18n.js";

export const DEFAULT_EXEC_TIMEOUT_MS = 10_000;
export const CONTROL_EXEC_TIMEOUT_MS = 15_000;
export const INSTALL_EXEC_TIMEOUT_MS = 180_000;

const SUPPORTED_POSIX_PLATFORMS = new Set(["darwin-arm64", "darwin-amd64", "linux-amd64", "linux-arm64"]);

const PLATFORM_SCRIPT = "uname -s; uname -m; sysctl -n sysctl.proc_translated 2>/dev/null || echo 0";

const MKTEMP_SCRIPT = 'mktemp -d "${TMPDIR:-/tmp}/herdr-accounts-inst.XXXXXX"';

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

// Source-checkout discovery, the same tiers as agy-auto-resume.
// Positional args: $1=appHome, $2=savedSourceDir, $3..=explicitDirs
//   1. Explicit dirs (props.sourceDir, props.sourceDirs[machine])
//   2. Installed mod symlinked into a checkout ($appHome/mods/account-manager -> ../../cli)
//   3. Saved source.json ($savedSourceDir, else $appHome/data/herdr-works/account-manager/source.json)
//   4. $HERDR_KIT_DIR/account-manager/cli
//   5. Newest Herdr worktree checkout ($HOME/.herdr/worktrees/*/*/account-manager/cli)
const FIND_SOURCE_SCRIPT = [
  "check_cli_dir() {",
  '  d="$1"',
  '  [ -n "$d" ] || return 1',
  '  if [ -f "$d/go.mod" ] && [ -f "$d/cmd/herdr-accounts/main.go" ]; then (cd -P "$d" 2>/dev/null && pwd); return 0; fi',
  '  if [ -f "$d/cli/go.mod" ] && [ -f "$d/cli/cmd/herdr-accounts/main.go" ]; then (cd -P "$d/cli" 2>/dev/null && pwd); return 0; fi',
  "  return 1",
  "}",
  'app_home="$1"',
  'saved_dir="$2"',
  "shift 2 2>/dev/null || true",
  'for explicit in "$@"; do',
  '  if check_cli_dir "$explicit"; then exit 0; fi',
  "done",
  'if [ -z "$app_home" ]; then app_home="${HERDR_APP_HOME:-$HOME/.config/herdr-app}"; fi',
  'if [ -n "$app_home" ] && [ -d "$app_home/mods/account-manager" ]; then',
  '  real_mod="$(cd -P "$app_home/mods/account-manager" 2>/dev/null && pwd || true)"',
  '  if [ -n "$real_mod" ] && check_cli_dir "$real_mod/../../cli"; then exit 0; fi',
  "fi",
  'if check_cli_dir "$saved_dir"; then exit 0; fi',
  'src_json="$app_home/data/herdr-works/account-manager/source.json"',
  'if [ -n "$app_home" ] && [ -f "$src_json" ]; then',
  '  file_saved="$(sed -n \'s/.*"sourceDir"[[:space:]]*:[[:space:]]*"\\([^"]*\\)".*/\\1/p\' "$src_json" | head -n 1)"',
  '  if [ -n "$file_saved" ] && check_cli_dir "$file_saved"; then exit 0; fi',
  "fi",
  'if [ -n "${HERDR_KIT_DIR:-}" ] && check_cli_dir "$HERDR_KIT_DIR/account-manager/cli"; then exit 0; fi',
  'best=""',
  'for d in "$HOME/.herdr/worktrees"/*/*/account-manager/cli; do',
  '  if [ -f "$d/go.mod" ] && [ -f "$d/cmd/herdr-accounts/main.go" ]; then',
  '    if [ -z "$best" ] || [ "$d" -nt "$best" ]; then best="$d"; fi',
  "  fi",
  "done",
  'if [ -n "$best" ] && check_cli_dir "$best"; then exit 0; fi',
  "exit 1",
].join("\n");

// Positional args: $1=cliDir, $2=GOOS, $3=GOARCH, $4=goBin, $5=version, $6=outBin
const GO_BUILD_SCRIPT =
  'cd "$1" && CGO_ENABLED=0 GOOS="$2" GOARCH="$3" "$4" build -trimpath -buildvcs=false ' +
  '-ldflags "-s -w -buildid= -X main.version=$5" -o "$6" ./cmd/herdr-accounts';

// Positional args: $1=localExecutable, $2=homeDir, $3=outBin
const COPY_LOCAL_BIN_SCRIPT = [
  'exe="$1"',
  'if [ "$exe" = "herdr-accounts" ]; then',
  '  found="$(command -v herdr-accounts 2>/dev/null || true)"',
  '  if [ -z "$found" ] && [ -n "$2" ] && [ -x "$2/.local/bin/herdr-accounts" ]; then found="$2/.local/bin/herdr-accounts"; fi',
  '  exe="$found"',
  "fi",
  '[ -n "$exe" ] && [ -x "$exe" ] || exit 1',
  '"$exe" --version >/dev/null 2>&1 || exit 1',
  'cp "$exe" "$3" && chmod 755 "$3"',
].join("\n");

// Positional args: $1=url, $2=destFile
const CURL_DOWNLOAD_SCRIPT = 'curl --proto "=https" --tlsv1.2 -fsSL -o "$2" "$1"';

// Positional args: $1=url
const CURL_GET_SCRIPT = 'curl --proto "=https" --tlsv1.2 -fsSL "$1"';

// Positional args: $1=filePath
const SHA256_SCRIPT =
  'if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1" | awk \'{print $1}\'; ' +
  'elif command -v shasum >/dev/null 2>&1; then shasum -a 256 "$1" | awk \'{print $1}\'; ' +
  "else exit 1; fi";

// Positional args: $1=archivePath, $2=outBin, $3=archiveKind, $4=extractDir
// A release ships plain executables (scripts/release.sh); a .tar.gz is also accepted.
const EXTRACT_SCRIPT = [
  'if [ "$3" = "binary" ]; then cp "$1" "$2" && chmod 755 "$2"; exit $?; fi',
  'rm -rf "$4" && mkdir -p "$4" && tar -xzf "$1" -C "$4" || exit 1',
  'for n in herdr-accounts "$(basename "$1" .tar.gz)"; do',
  '  if [ -f "$4/$n" ] && [ ! -L "$4/$n" ]; then mv "$4/$n" "$2" && chmod 755 "$2"; exit $?; fi',
  "done",
  "exit 1",
].join("\n");

// Positional args: $1=ghBin, $2=repoSlug, $3=ref, $4=tarballPath, $5=extractDir
const GH_SOURCE_TARBALL_SCRIPT = [
  '"$1" api "repos/$2/tarball/$3" > "$4" &&',
  'rm -rf "$5" && mkdir -p "$5" &&',
  'tar -xzf "$4" -C "$5" || exit 2',
  'for d in "$5"/*/account-manager/cli; do',
  '  if [ -f "$d/go.mod" ] && [ -f "$d/cmd/herdr-accounts/main.go" ]; then printf "%s\\n" "$d"; exit 0; fi',
  "done",
  "exit 3",
].join("\n");

// Positional args: $1=tmpBin, $2=stageName. Prints the installed `--version`.
const DEPLOY_LOCAL_SCRIPT = [
  'reported="$("$1" --version 2>/dev/null)" || exit 1',
  'mkdir -p "$HOME/.local/bin"',
  'stage="$HOME/.local/bin/$2"',
  'dest="$HOME/.local/bin/herdr-accounts"',
  'cp "$1" "$stage" && chmod 755 "$stage" && mv -f "$stage" "$dest" || { rm -f "$stage"; exit 1; }',
  'printf "%s\\n" "$reported"',
].join("\n");

// Positional args: $1=hcBin, $2=machine, $3=remoteStageRel, $4=localTmpBin
const UPLOAD_REMOTE_SCRIPT = '"$1" file write --on "$2" "$3" < "$4"';

// Positional args: $1=remoteStageRel. Prints the installed `--version`.
const FINALIZE_REMOTE_SCRIPT = [
  'stage="$HOME/$1"',
  'dest="$HOME/.local/bin/herdr-accounts"',
  'chmod 755 "$stage" && reported="$("$stage" --version 2>/dev/null)" && mv -f "$stage" "$dest" || { rm -f "$stage"; exit 1; }',
  'printf "%s\\n" "$reported"',
].join("\n");

const RM_RF_SCRIPT = 'rm -rf "$1"';

const MISSING_RE = /enoent|not found|no such file|cannot run program/i;

export function shellQuote(raw) {
  return `'${String(raw).replace(/'/g, "'\\''")}'`;
}

export function parsePlatformOutput(stdout) {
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

  // Prefer the native Apple silicon build under Rosetta.
  if (os === "darwin" && arch === "amd64" && translated === "1") arch = "arm64";

  if (!os || !arch || !SUPPORTED_POSIX_PLATFORMS.has(`${os}-${arch}`)) return null;
  return { os, arch };
}

// The manual fallback once a checkout is known on the target host: build from
// it with this piece's install.sh (executable only; the mod is already there).
export function checkoutManualCommand(cliDir, fallback = INSTALL_COMMAND) {
  const clean = String(cliDir ?? "").trim().replace(/[\\/]+$/, "");
  if (!clean || !clean.endsWith("/cli")) return fallback;
  const pieceDir = clean.slice(0, -4);
  if (!pieceDir) return fallback;
  return `sh ${shellQuote(`${pieceDir}/install.sh`)} --from-source --cli-only`;
}

async function runPosixShell(exec, safeExec, script, args = [], opts = {}) {
  const argv = args.length > 0 ? ["-c", script, "sh", ...args] : ["-c", script];
  const first = await safeExec(exec, "/bin/sh", argv, opts);
  if (first.ok || first.code !== -1 || !MISSING_RE.test(first.error)) return first;
  return safeExec(exec, "sh", argv, opts);
}

export function createPosixShell({ exec, readTextFile = null, safeExec, machine = null }) {
  const cleanMachine = typeof machine === "string" && machine.trim() ? machine.trim() : null;
  const execOpts = (timeout = DEFAULT_EXEC_TIMEOUT_MS) => (cleanMachine ? { on: cleanMachine, timeout } : { timeout });
  const sh = (script, args = [], timeout = DEFAULT_EXEC_TIMEOUT_MS) =>
    runPosixShell(exec, safeExec, script, args, execOpts(timeout));
  const defaultInstallCommand = cleanMachine ? REMOTE_INSTALL_COMMAND : INSTALL_COMMAND;

  return {
    machine: cleanMachine,
    defaultInstallCommand,
    execOpts,
    joinPath: (...parts) => parts.filter(Boolean).join("/").replace(/\/{2,}/g, "/"),
    checkoutManualCommand: (cliDir) => checkoutManualCommand(cliDir, defaultInstallCommand),

    async detectPlatform() {
      const res = await sh(PLATFORM_SCRIPT);
      if (!res.ok) return { ok: false, error: res.error || msg("install.detectPlatformFailed") };
      const target = parsePlatformOutput(res.stdout);
      if (!target) {
        const raw = res.stdout.trim().replace(/\s+/g, " ") || msg("install.unknownPlatform");
        return { ok: false, error: msg("install.unsupportedPlatform", { platform: raw }) };
      }
      return { ok: true, target };
    },

    async createTempDir() {
      const res = await sh(MKTEMP_SCRIPT);
      const path = res.ok ? res.stdout.trim() : "";
      if (!path) return { ok: false, error: res.error || msg("install.tempDirFailed") };
      return { ok: true, path };
    },

    async removeTempDir(tmpDir) {
      if (tmpDir) await sh(RM_RF_SCRIPT, [tmpDir]);
    },

    async makeDir(dirPath) {
      return sh('mkdir -p "$1"', [dirPath]);
    },

    async findSourceCheckout({ appHome = "", savedSourceDir = "", explicitDirs = [] } = {}) {
      const dirs = (Array.isArray(explicitDirs) ? explicitDirs : []).map((d) => String(d ?? "").trim()).filter(Boolean);
      const res = await sh(FIND_SOURCE_SCRIPT, [String(appHome || ""), String(savedSourceDir || ""), ...dirs]);
      return res.ok ? res.stdout.trim() : "";
    },

    async findTool(toolName) {
      const script = FIND_TOOL_SCRIPTS[toolName];
      if (!script) return "";
      const res = await sh(script);
      return res.ok ? res.stdout.trim() : "";
    },

    async buildGoBinary({ cliDir, targetOs, targetArch, goBin, version, outBin }) {
      return sh(GO_BUILD_SCRIPT, [cliDir, targetOs, targetArch, goBin, version, outBin], INSTALL_EXEC_TIMEOUT_MS);
    },

    async copyLocalBinary({ executable, home = "", outBin }) {
      return sh(COPY_LOCAL_BIN_SCRIPT, [String(executable || "").trim(), String(home || ""), outBin], CONTROL_EXEC_TIMEOUT_MS);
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
          const content = cleanMachine ? await readTextFile(filePath, { on: cleanMachine }) : await readTextFile(filePath);
          if (typeof content === "string") return content;
        } catch {
          // The temp dir may sit outside readTextFile's scope; fall back to cat.
        }
      }
      const res = await sh('cat "$1"', [filePath]);
      return res.ok ? res.stdout : null;
    },

    async sha256(filePath) {
      const res = await sh(SHA256_SCRIPT, [filePath], CONTROL_EXEC_TIMEOUT_MS);
      const hash = res.stdout.trim().toLowerCase();
      if (!res.ok || !/^[0-9a-f]{64}$/.test(hash)) {
        return { ok: false, error: msg("install.sha256Missing") };
      }
      return { ok: true, hash };
    },

    async extractBinary({ archivePath, archiveKind, extractDir, outBin }) {
      return sh(EXTRACT_SCRIPT, [archivePath, outBin, archiveKind, extractDir], CONTROL_EXEC_TIMEOUT_MS);
    },

    // { ok, cliDir } or { ok: false, missingPiece } when the ref has no account-manager/cli.
    async fetchGhSourceArchive({ ghBin, repo, ref, tmpDir }) {
      const res = await sh(
        GH_SOURCE_TARBALL_SCRIPT,
        [ghBin, repo, ref, `${tmpDir}/repo.tar.gz`, `${tmpDir}/src`],
        INSTALL_EXEC_TIMEOUT_MS,
      );
      const cliDir = res.ok ? res.stdout.trim() : "";
      if (cliDir) return { ok: true, cliDir };
      return { ok: false, missingPiece: res.code === 3, error: res.error };
    },

    async deployLocalBinary({ tmpBin, stageName, home = "" }) {
      const res = await sh(DEPLOY_LOCAL_SCRIPT, [tmpBin, stageName], CONTROL_EXEC_TIMEOUT_MS);
      if (!res.ok) return { ok: false, error: res.error || msg("install.deployLocalFailed") };
      const reported = res.stdout.trim();
      if (cleanMachine) return { ok: true, executable: "~/.local/bin/herdr-accounts", reported };
      const cleanHome = String(home || "").trim().replace(/[\\/]+$/, "");
      const executable = cleanHome ? `${cleanHome}/.local/bin/herdr-accounts` : "herdr-accounts";
      return { ok: true, executable, reported };
    },

    async uploadToRemote({ hcBin, machine: targetMachine, remoteStageRel, localBin }) {
      return sh(UPLOAD_REMOTE_SCRIPT, [hcBin, targetMachine, remoteStageRel, localBin], INSTALL_EXEC_TIMEOUT_MS);
    },

    async finalizeRemoteBinary({ remoteStageRel }) {
      const res = await sh(FINALIZE_REMOTE_SCRIPT, [remoteStageRel], CONTROL_EXEC_TIMEOUT_MS);
      if (!res.ok) return { ok: false, error: res.error || msg("install.finalizeRemoteFailed") };
      return { ok: true, executable: "~/.local/bin/herdr-accounts", reported: res.stdout.trim() };
    },
  };
}
