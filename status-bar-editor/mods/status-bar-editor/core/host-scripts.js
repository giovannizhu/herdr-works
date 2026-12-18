// GPUI-free Target Host transport module:
// - Cross-platform path & host predicates + runtime/ephemeral test path helpers
// - Unified chunked Base64 + SHA-256 atomic CAS writer (POSIX sh & native Windows PowerShell)
// - Target Host Node.js / Bun runtime discovery (POSIX & Windows)
// - Dual-Port HostPorts factories (local + remote SSH; injectable for node --test; zero GPUI / herdr imports)

import { normalizeMachineId } from "./machines.js";
import { msg } from "./i18n.js";

const CAS_EXEC_TIMEOUT_MS = 5000;
const WINDOWS_CAS_EXEC_TIMEOUT_MS = 10000;
const REMOTE_HOME_TIMEOUT_MS = 6000;
const REMOTE_IO_TIMEOUT_MS = 8000;
const REMOTE_EXEC_TIMEOUT_MS = 10000;
const CAS_CHUNK_RAW_BYTES = 4500;
const SINGLE_SHOT_CMDLINE_CAP = 7800;
const EDITOR_DATA_REL_DIR = "data/herdr-works/status-bar-editor";

export const MAX_CAS_PAYLOAD_BYTES = 1024 * 1024;

let tempNonceCounter = 0;

function nextTempNonce() {
  tempNonceCounter = (tempNonceCounter + 1) % 0x100000;
  const rand = Math.floor(Math.random() * 0xffffff)
    .toString(16)
    .padStart(6, "0");
  return `${Date.now().toString(36)}-${tempNonceCounter.toString(36)}-${rand}`;
}

// Pure-JS UTF-8 encoder (works in QuickJS & Node with TextEncoder + manual fallback).
function utf8ToBytes(str) {
  if (typeof str !== "string" || !str) return new Uint8Array(0);
  if (typeof TextEncoder !== "undefined") {
    return new TextEncoder().encode(str);
  }
  const out = [];
  for (let i = 0; i < str.length; i += 1) {
    let cp = str.charCodeAt(i);
    if (cp < 0x80) {
      out.push(cp);
    } else if (cp < 0x800) {
      out.push(0xc0 | (cp >> 6), 0x80 | (cp & 0x3f));
    } else if (cp >= 0xd800 && cp <= 0xdbff) {
      const next = i + 1 < str.length ? str.charCodeAt(i + 1) : 0;
      if (next >= 0xdc00 && next <= 0xdfff) {
        cp = 0x10000 + ((cp - 0xd800) << 10) + (next - 0xdc00);
        i += 1;
        out.push(
          0xf0 | (cp >> 18),
          0x80 | ((cp >> 12) & 0x3f),
          0x80 | ((cp >> 6) & 0x3f),
          0x80 | (cp & 0x3f)
        );
      } else {
        out.push(0xef, 0xbf, 0xbd);
      }
    } else if (cp >= 0xdc00 && cp <= 0xdfff) {
      out.push(0xef, 0xbf, 0xbd);
    } else {
      out.push(0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
    }
  }
  return Uint8Array.from(out);
}

function utf8ByteLength(str) {
  if (typeof str !== "string" || !str) return 0;
  return utf8ToBytes(str).length;
}

const B64_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function bytesToBase64(bytes) {
  if (!bytes || bytes.length === 0) return "";
  const len = bytes.length;
  let out = "";
  let i = 0;
  for (; i + 2 < len; i += 3) {
    const n = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
    out +=
      B64_ALPHABET[(n >>> 18) & 63] +
      B64_ALPHABET[(n >>> 12) & 63] +
      B64_ALPHABET[(n >>> 6) & 63] +
      B64_ALPHABET[n & 63];
  }
  const rem = len - i;
  if (rem === 1) {
    const n = bytes[i] << 16;
    out += `${B64_ALPHABET[(n >>> 18) & 63]}${B64_ALPHABET[(n >>> 12) & 63]}==`;
  } else if (rem === 2) {
    const n = (bytes[i] << 16) | (bytes[i + 1] << 8);
    out += `${B64_ALPHABET[(n >>> 18) & 63]}${B64_ALPHABET[(n >>> 12) & 63]}${B64_ALPHABET[(n >>> 6) & 63]}=`;
  }
  return out;
}

function utf8ToBase64(str) {
  return bytesToBase64(utf8ToBytes(str));
}

// Slices raw UTF-8 bytes in multiples of 3 (default 4500 raw bytes -> 6000 ASCII Base64 chars)
// so multi-byte UTF-8 code points are never corrupted and each exec argv stays well under 8,000 chars.
function chunkUtf8Base64(str, maxRawBytes = CAS_CHUNK_RAW_BYTES) {
  const bytes = utf8ToBytes(str);
  if (bytes.length === 0) return [""];
  const requested = Math.floor(Number(maxRawBytes) || CAS_CHUNK_RAW_BYTES);
  const step = Math.max(3, Math.floor(requested / 3) * 3);
  const chunks = [];
  for (let offset = 0; offset < bytes.length; offset += step) {
    chunks.push(bytesToBase64(bytes.subarray(offset, Math.min(offset + step, bytes.length))));
  }
  return chunks;
}

// Pure-JS FIPS 180-4 SHA-256 (zero external dependencies; works in QuickJS & Node).
const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function rotr32(x, n) {
  return (x >>> n) | (x << (32 - n));
}

function sha256Hex(str) {
  const bytes = utf8ToBytes(str);
  const len = bytes.length;
  const paddedLen = Math.ceil((len + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(bytes);
  padded[len] = 0x80;

  const bitLenHi = Math.floor(len / 0x20000000);
  const bitLenLo = (len << 3) >>> 0;
  padded[paddedLen - 8] = (bitLenHi >>> 24) & 0xff;
  padded[paddedLen - 7] = (bitLenHi >>> 16) & 0xff;
  padded[paddedLen - 6] = (bitLenHi >>> 8) & 0xff;
  padded[paddedLen - 5] = bitLenHi & 0xff;
  padded[paddedLen - 4] = (bitLenLo >>> 24) & 0xff;
  padded[paddedLen - 3] = (bitLenLo >>> 16) & 0xff;
  padded[paddedLen - 2] = (bitLenLo >>> 8) & 0xff;
  padded[paddedLen - 1] = bitLenLo & 0xff;

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const w = new Uint32Array(64);
  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i += 1) {
      const j = offset + i * 4;
      w[i] =
        ((padded[j] << 24) | (padded[j + 1] << 16) | (padded[j + 2] << 8) | padded[j + 3]) >>> 0;
    }
    for (let i = 16; i < 64; i += 1) {
      const s0 = rotr32(w[i - 15], 7) ^ rotr32(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr32(w[i - 2], 17) ^ rotr32(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i += 1) {
      const S1 = rotr32(e, 6) ^ rotr32(e, 11) ^ rotr32(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = rotr32(a, 2) ^ rotr32(a, 13) ^ rotr32(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  return (
    h0.toString(16).padStart(8, "0") +
    h1.toString(16).padStart(8, "0") +
    h2.toString(16).padStart(8, "0") +
    h3.toString(16).padStart(8, "0") +
    h4.toString(16).padStart(8, "0") +
    h5.toString(16).padStart(8, "0") +
    h6.toString(16).padStart(8, "0") +
    h7.toString(16).padStart(8, "0")
  );
}

// Conservative Windows CreateProcessW / cmd.exe serialized command-line character estimate.
function estimateCommandLineChars(cmd, args = []) {
  let total = String(cmd || "").length;
  for (const arg of args || []) {
    const s = String(arg ?? "");
    const escapes = (s.match(/["\\]/g) || []).length;
    total += s.length + escapes + 3;
  }
  return total;
}

function isAbsolutePath(p) {
  return typeof p === "string" && (p.startsWith("/") || /^[A-Za-z]:[\\/]/.test(p));
}

// Cross-platform path & Target Host detection helpers (Single Owner).
export function isWindowsPath(p) {
  if (typeof p !== "string") return false;
  const s = p.trim();
  return /^[A-Za-z]:(?:[\\/]|$)/.test(s) || /^\\\\[^\\]/.test(s);
}

export function isWindowsHost(portsOrRuntime) {
  if (!portsOrRuntime || typeof portsOrRuntime !== "object") return false;
  if (portsOrRuntime.isRemote === true) return false;
  const rawPlat =
    typeof portsOrRuntime.platform === "function"
      ? portsOrRuntime.platform()
      : portsOrRuntime.platform;
  if (typeof rawPlat === "string" && rawPlat.trim()) {
    const lower = rawPlat.trim().toLowerCase();
    if (lower === "win32" || lower === "windows") return true;
    if (lower !== "unknown") return false;
  }
  try {
    const home =
      typeof portsOrRuntime.home === "function"
        ? portsOrRuntime.home()
        : typeof portsOrRuntime.getHomeDir === "function"
          ? portsOrRuntime.getHomeDir()
          : portsOrRuntime.home;
    if (isWindowsPath(home)) return true;
  } catch {
    // Ignore home() lookup errors during detection
  }
  try {
    const appHome =
      typeof portsOrRuntime.appHome === "function"
        ? portsOrRuntime.appHome()
        : portsOrRuntime.appHome;
    if (isWindowsPath(appHome)) return true;
  } catch {
    // Ignore appHome() lookup errors during detection
  }
  return false;
}

export function stripTrailingSlash(p) {
  const s = String(p || "");
  if (!s) return "";
  if (/^\/+$/.test(s)) return "/";
  if (/^[A-Za-z]:[\\/]+$/.test(s)) return s.slice(0, 3);
  return s.replace(/[\\/]+$/, "");
}

export function dirnameOf(filePath) {
  const s = String(filePath || "");
  if (!s) return ".";
  if (/^\/+$/.test(s)) return "/";
  if (/^[A-Za-z]:[\\/]*$/.test(s)) return s.length >= 3 ? s.slice(0, 3) : s;
  const trimmed = s.replace(/[\\/]+$/, "");
  const idx = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  if (idx < 0) return ".";
  if (idx === 0) return "/";
  if (idx === 2 && /^[A-Za-z]:$/.test(trimmed.slice(0, 2))) {
    return trimmed.slice(0, 3);
  }
  return trimmed.slice(0, idx);
}

export function contractHomePath(filePath, homeDir) {
  const raw = String(filePath || "");
  if (!raw) return "";
  const home = stripTrailingSlash(homeDir);
  if (!home) return raw;
  const normRaw = raw.replace(/\\/g, "/");
  const normHome = home.replace(/\\/g, "/");
  const isWin = isWindowsPath(home) || isWindowsPath(raw);
  const cmpRaw = isWin ? normRaw.toLowerCase() : normRaw;
  const cmpHome = isWin ? normHome.toLowerCase() : normHome;
  if (cmpRaw === cmpHome) return "~";
  if (cmpRaw.startsWith(`${cmpHome}/`)) return `~${normRaw.slice(normHome.length)}`;
  return raw;
}

// Single owner for Target Host editor data directory, runtime root, and ephemeral Run Real Test paths.
export function getRuntimeDir(portsOrAppHome) {
  if (portsOrAppHome && typeof portsOrAppHome === "object") {
    if (typeof portsOrAppHome.getRuntimeDir === "function") {
      const explicit = portsOrAppHome.getRuntimeDir();
      if (typeof explicit === "string" && explicit.trim()) {
        return stripTrailingSlash(explicit.trim());
      }
    }
    const appHome =
      typeof portsOrAppHome.appHome === "function"
        ? portsOrAppHome.appHome()
        : portsOrAppHome.appHome;
    if (typeof appHome === "string" && appHome.trim()) {
      return `${stripTrailingSlash(appHome.trim())}/${EDITOR_DATA_REL_DIR}`;
    }
    return "";
  }
  if (typeof portsOrAppHome === "string" && portsOrAppHome.trim()) {
    return `${stripTrailingSlash(portsOrAppHome.trim())}/${EDITOR_DATA_REL_DIR}`;
  }
  return "";
}

export function editorDataPaths(portsOrAppHome) {
  const rootDir = getRuntimeDir(portsOrAppHome);
  const runtimeDir =
    rootDir.endsWith("/runtime") || rootDir.endsWith("\\runtime")
      ? rootDir
      : rootDir
        ? `${rootDir}/runtime`
        : "runtime";
  return {
    rootDir,
    specPath: rootDir ? `${rootDir}/spec.json` : "spec.json",
    runtimeDir,
    runnerPath: `${runtimeDir}/runner.mjs`,
    snapshotsDir: rootDir ? `${rootDir}/snapshots` : "snapshots",
    backupsDir: rootDir ? `${rootDir}/backups` : "backups",
  };
}

export function resolveRuntimeTestPaths(portsOrAppHome) {
  const { rootDir, runtimeDir, specPath, runnerPath } = editorDataPaths(portsOrAppHome);
  return {
    rootDir,
    runtimeDir,
    specPath,
    runnerPath,
    testRunnerPath: `${runtimeDir}/.test-runner.mjs`,
    testRunnerHarnessPath: `${runtimeDir}/.test-runner-harness.mjs`,
    testSpecPath: `${runtimeDir}/.test-spec.json`,
    testPayloadPath: `${runtimeDir}/.test-payload.json`,
    testPiExtPath: `${runtimeDir}/.test-pi-ext.mjs`,
    testPiHarnessPath: `${runtimeDir}/.test-pi-harness.mjs`,
  };
}

export function makeCasError(filePath) {
  const err = new Error(`File changed on disk while preparing write: ${filePath}`);
  err.code = "CAS_CONFLICT";
  return err;
}

function makePayloadTooLargeError(filePath, byteLength) {
  const err = new Error(
    `Payload exceeds safe shell write limit (${byteLength} bytes > ${MAX_CAS_PAYLOAD_BYTES} bytes) for ${filePath}`
  );
  err.code = "PAYLOAD_TOO_LARGE";
  return err;
}

function assertCasPayloadSize(filePath, text, expected = "") {
  const nextBytes = utf8ByteLength(text);
  if (nextBytes > MAX_CAS_PAYLOAD_BYTES) {
    throw makePayloadTooLargeError(filePath, nextBytes);
  }
  const expBytes = utf8ByteLength(expected ?? "");
  if (expBytes > MAX_CAS_PAYLOAD_BYTES) {
    throw makePayloadTooLargeError(filePath, expBytes);
  }
}

function normalizePosixMode(mode) {
  if (mode === null || mode === undefined || mode === "") return "644";
  if (typeof mode === "number" && Number.isInteger(mode) && mode >= 0 && mode <= 0o7777) {
    return mode.toString(8).padStart(3, "0");
  }
  const raw = String(mode).trim();
  if (/^0?[0-7]{3,4}$/.test(raw)) {
    return raw.replace(/^0(?=[0-7]{3}$)/, "");
  }
  throw new Error(`Invalid POSIX file mode: ${String(mode)}`);
}

// Probes once via `printf 'QQ=='` across base64 implementations so partial output is never written before fallback.
const POSIX_B64_DECODE_FN = [
  'b64d() {',
  '  [ -n "$1" ] || return 0',
  '  if [ "$(printf "QQ==" | base64 -d 2>/dev/null)" = "A" ]; then printf "%s" "$1" | base64 -d',
  '  elif [ "$(printf "QQ==" | base64 -D 2>/dev/null)" = "A" ]; then printf "%s" "$1" | base64 -D',
  '  elif [ "$(printf "QQ==" | openssl base64 -d -A 2>/dev/null)" = "A" ]; then printf "%s" "$1" | openssl base64 -d -A',
  '  elif command -v python3 >/dev/null 2>&1; then python3 -c "import base64,sys;sys.stdout.buffer.write(base64.b64decode(sys.argv[1]))" "$1"',
  '  elif command -v node >/dev/null 2>&1; then node -e "process.stdout.write(Buffer.from(process.argv[1],\'base64\'))" "$1"',
  '  else echo "no base64 decoder" >&2; return 1; fi',
  '}',
].join("\n");

const POSIX_SHA256_FN = [
  'sha256f() {',
  '  if command -v sha256sum >/dev/null 2>&1; then sha256sum < "$1" | cut -d" " -f1',
  '  elif command -v shasum >/dev/null 2>&1; then shasum -a 256 < "$1" | cut -d" " -f1',
  '  elif command -v openssl >/dev/null 2>&1; then openssl dgst -sha256 -r < "$1" | cut -d" " -f1',
  '  elif command -v python3 >/dev/null 2>&1; then python3 -c "import hashlib,sys;print(hashlib.sha256(open(sys.argv[1],\'rb\').read()).hexdigest())" "$1"',
  '  elif command -v node >/dev/null 2>&1; then node -e "const c=require(\'crypto\'),f=require(\'fs\');console.log(c.createHash(\'sha256\').update(f.readFileSync(process.argv[1])).digest(\'hex\'))" "$1"',
  '  else echo "no sha256 tool" >&2; return 1; fi',
  '}',
].join("\n");

function buildPosixCasCheck(onConflict, onErr = "exit 1") {
  return [
    'if [ "$he" = "0" ]; then',
    `  [ ! -e "$f" ] || { ${onConflict}; }`,
    'else',
    `  [ -e "$f" ] || { ${onConflict}; }`,
    '  sz=$(wc -c < "$f" | tr -d " \\t\\r\\n")',
    `  [ "$sz" = "$el" ] || { ${onConflict}; }`,
    `  h=$(sha256f "$f" | tr "A-F" "a-f") || { ${onErr}; }`,
    `  [ "$h" = "$es" ] || { ${onConflict}; }`,
    '  mode=$(stat -c "%a" -- "$f" 2>/dev/null || stat -f "%Lp" -- "$f" 2>/dev/null || true)',
    '  case "$mode" in ""|*[!0-7]*) mode="" ;; esac',
    'fi',
  ].join("\n");
}

const POSIX_CHMOD_AND_MOVE = [
  'if [ -n "$mode" ]; then chmod "$mode" -- "$t" 2>/dev/null || true',
  'else chmod "$dmode" -- "$t" 2>/dev/null || true; fi',
  'mv -f -- "$t" "$f" || { rm -f -- "$t"; exit 1; }',
].join("\n");

// Single-shot POSIX CAS write: $1=filePath, $2=b64, $3=hasExpected("0"|"1"), $4=expectedSha256, $5=expectedBytes, $6=defaultMode.
const POSIX_CAS_SINGLE_SCRIPT = [
  POSIX_B64_DECODE_FN,
  POSIX_SHA256_FN,
  'f="$1"; b="$2"; he="$3"; es="$4"; el="$5"; dmode="${6:-644}"; mode=""',
  buildPosixCasCheck("exit 3", "exit 1"),
  'd=$(dirname -- "$f"); mkdir -p -- "$d" || exit 1',
  't="$f.sbe.tmp.$$"',
  '( umask 077 && b64d "$b" > "$t" ) || { rm -f -- "$t"; exit 1; }',
  POSIX_CHMOD_AND_MOVE,
].join("\n");

// Multi-chunk stage 1 (create temp under umask 077): $1=tmpPath, $2=b64.
const POSIX_CAS_STAGE_CREATE_SCRIPT = [
  POSIX_B64_DECODE_FN,
  't="$1"; b="$2"',
  'd=$(dirname -- "$t"); mkdir -p -- "$d" || exit 1',
  '( umask 077 && b64d "$b" > "$t" ) || { rm -f -- "$t"; exit 1; }',
].join("\n");

// Multi-chunk stage 2 (append chunk): $1=tmpPath, $2=b64.
const POSIX_CAS_STAGE_APPEND_SCRIPT = [
  POSIX_B64_DECODE_FN,
  't="$1"; b="$2"',
  'b64d "$b" >> "$t" || exit 1',
].join("\n");

// Multi-chunk stage 3 (CAS check + mode preserve + atomic mv -f): $1=filePath, $2=tmpPath, $3=hasExpected, $4=expectedSha256, $5=expectedBytes, $6=defaultMode.
const POSIX_CAS_COMMIT_SCRIPT = [
  POSIX_SHA256_FN,
  'f="$1"; t="$2"; he="$3"; es="$4"; el="$5"; dmode="${6:-644}"; mode=""',
  '[ -e "$t" ] || exit 1',
  buildPosixCasCheck('rm -f -- "$t"; exit 3', 'rm -f -- "$t"; exit 1'),
  POSIX_CHMOD_AND_MOVE,
].join("\n");

const REMOTE_HOME_SCRIPT = 'printf %s "$HOME"';

// Lists immediate children of $1 returning "D\t<name>" or "F\t<name>".
// Exits 0 with empty stdout if the directory does not exist.
const REMOTE_READDIR_SCRIPT = [
  'd="$1"',
  '[ -d "$d" ] || exit 0',
  'case "$d" in',
  '  /) prefix="/" ;;',
  '  */) prefix="$d" ;;',
  '  *) prefix="$d/" ;;',
  'esac',
  'for p in "${prefix}"* "${prefix}".[!.]* "${prefix}"..?*; do',
  '  [ -e "$p" ] || [ -L "$p" ] || continue',
  '  name="${p#"$prefix"}"',
  '  if [ -d "$p" ]; then',
  '    printf "D\\t%s\\n" "$name"',
  '  else',
  '    printf "F\\t%s\\n" "$name"',
  '  fi',
  'done',
].join("\n");

function parseRemoteReaddirOutput(stdout) {
  const raw = String(stdout ?? "");
  if (!raw) return [];
  const entries = [];
  for (const line of raw.split(/\r?\n/)) {
    if (!line) continue;
    const tabIdx = line.indexOf("\t");
    if (tabIdx <= 0) continue;
    const kind = line.slice(0, tabIdx);
    const name = line.slice(tabIdx + 1);
    if (!name || name === "." || name === "..") continue;
    const isDir = kind === "D";
    entries.push({
      name,
      isDirectory: () => isDir,
    });
  }
  return entries;
}

function buildPsCasCheck(hasExpected, expectedSha256, expectedBytes, cleanupTmp = false) {
  const onConflict = cleanupTmp
    ? "if([System.IO.File]::Exists($t)){try{[System.IO.File]::Delete($t)}catch{}};exit 3"
    : "exit 3";
  if (hasExpected === "0") {
    return `if([System.IO.File]::Exists($f)){${onConflict}}`;
  }
  return [
    `if(-not [System.IO.File]::Exists($f)){${onConflict}}`,
    `$cur=[System.IO.File]::ReadAllBytes($f)`,
    `if($cur.Length -ne ${expectedBytes}){${onConflict}}`,
    `$sha=[System.Security.Cryptography.SHA256]::Create()`,
    `try{$h=([System.BitConverter]::ToString($sha.ComputeHash($cur))).Replace('-','').ToLowerInvariant()}finally{$sha.Dispose()}`,
    `if($h -ne '${expectedSha256}'){${onConflict}}`,
  ].join(";");
}

function buildPsAtomicMove() {
  return [
    `if([System.IO.File]::Exists($f)){`,
    `try{[System.IO.File]::Replace($t,$f,$null)}catch{[System.IO.File]::Copy($t,$f,$true);[System.IO.File]::Delete($t)}`,
    `}else{[System.IO.File]::Move($t,$f)}`,
  ].join("");
}

function buildPsDecodeVar(varName, b64) {
  return `${varName}=[System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String('${b64}'))`;
}

function buildWindowsPowerShellMkdirCommand(dirPath) {
  const dirB64 = utf8ToBase64(dirPath);
  return `$ErrorActionPreference='Stop';${buildPsDecodeVar("$d", dirB64)};if($d){[System.IO.Directory]::CreateDirectory($d)|Out-Null}`;
}

function buildWindowsPowerShellUnlinkCommand(filePath) {
  const fileB64 = utf8ToBase64(filePath);
  return `$ErrorActionPreference='Stop';${buildPsDecodeVar("$f", fileB64)};if([System.IO.File]::Exists($f)){[System.IO.File]::Delete($f)}`;
}

function psArgs(command) {
  return ["-NoProfile", "-NonInteractive", "-Command", command];
}

// Minimal platform-specific emitters consumed by the unified writeTextFileCas driver.
const posixCasEmitter = {
  singleShot({ filePath, chunk, hasExpected, expectedSha256, expectedBytes, defaultMode }) {
    return {
      cmd: "sh",
      args: [
        "-c",
        POSIX_CAS_SINGLE_SCRIPT,
        "sh",
        filePath,
        chunk,
        hasExpected,
        expectedSha256,
        expectedBytes,
        defaultMode,
      ],
    };
  },
  stageCreate({ tmpPath, chunk }) {
    return {
      cmd: "sh",
      args: ["-c", POSIX_CAS_STAGE_CREATE_SCRIPT, "sh", tmpPath, chunk],
    };
  },
  stageAppend({ tmpPath, chunk }) {
    return {
      cmd: "sh",
      args: ["-c", POSIX_CAS_STAGE_APPEND_SCRIPT, "sh", tmpPath, chunk],
    };
  },
  commit({ filePath, tmpPath, hasExpected, expectedSha256, expectedBytes, defaultMode }) {
    return {
      cmd: "sh",
      args: [
        "-c",
        POSIX_CAS_COMMIT_SCRIPT,
        "sh",
        filePath,
        tmpPath,
        hasExpected,
        expectedSha256,
        expectedBytes,
        defaultMode,
      ],
    };
  },
  cleanup({ tmpPath }) {
    return {
      cmd: "rm",
      args: ["-f", "--", tmpPath],
    };
  },
};

const windowsCasEmitter = {
  singleShot({ fileB64, tmpB64, chunk, hasExpected, expectedSha256, expectedBytes }) {
    const cmdText = [
      `$ErrorActionPreference='Stop'`,
      buildPsDecodeVar("$f", fileB64),
      buildPsCasCheck(hasExpected, expectedSha256, expectedBytes, false),
      `$d=[System.IO.Path]::GetDirectoryName($f);if($d){[System.IO.Directory]::CreateDirectory($d)|Out-Null}`,
      buildPsDecodeVar("$t", tmpB64),
      `try{$b=[System.Convert]::FromBase64String('${chunk}');[System.IO.File]::WriteAllBytes($t,$b);${buildPsAtomicMove()}}catch{if([System.IO.File]::Exists($t)){try{[System.IO.File]::Delete($t)}catch{}};throw}`,
    ].join(";");
    return { cmd: "powershell.exe", args: psArgs(cmdText) };
  },
  stageCreate({ tmpB64, chunk }) {
    const cmdText = [
      `$ErrorActionPreference='Stop'`,
      buildPsDecodeVar("$t", tmpB64),
      `$d=[System.IO.Path]::GetDirectoryName($t);if($d){[System.IO.Directory]::CreateDirectory($d)|Out-Null}`,
      `$b=[System.Convert]::FromBase64String('${chunk}')`,
      `[System.IO.File]::WriteAllBytes($t,$b)`,
    ].join(";");
    return { cmd: "powershell.exe", args: psArgs(cmdText) };
  },
  stageAppend({ tmpB64, chunk }) {
    const cmdText = [
      `$ErrorActionPreference='Stop'`,
      buildPsDecodeVar("$t", tmpB64),
      `$b=[System.Convert]::FromBase64String('${chunk}')`,
      `$s=New-Object System.IO.FileStream($t,[System.IO.FileMode]::Append,[System.IO.FileAccess]::Write)`,
      `try{$s.Write($b,0,$b.Length)}finally{$s.Dispose()}`,
    ].join(";");
    return { cmd: "powershell.exe", args: psArgs(cmdText) };
  },
  commit({ fileB64, tmpB64, hasExpected, expectedSha256, expectedBytes }) {
    const cmdText = [
      `$ErrorActionPreference='Stop'`,
      buildPsDecodeVar("$f", fileB64),
      buildPsDecodeVar("$t", tmpB64),
      `if(-not [System.IO.File]::Exists($t)){exit 1}`,
      buildPsCasCheck(hasExpected, expectedSha256, expectedBytes, true),
      `$d=[System.IO.Path]::GetDirectoryName($f);if($d){[System.IO.Directory]::CreateDirectory($d)|Out-Null}`,
      `try{${buildPsAtomicMove()}}catch{if([System.IO.File]::Exists($t)){try{[System.IO.File]::Delete($t)}catch{}};throw}`,
    ].join(";");
    return { cmd: "powershell.exe", args: psArgs(cmdText) };
  },
  cleanup({ tmpPath }) {
    return {
      cmd: "powershell.exe",
      args: psArgs(buildWindowsPowerShellUnlinkCommand(tmpPath)),
    };
  },
};

function buildCasExpectation(expected) {
  const hasExpected = expected !== null && expected !== undefined ? "1" : "0";
  const expectedStr = hasExpected === "1" ? String(expected) : "";
  return {
    hasExpected,
    expectedSha256: hasExpected === "1" ? sha256Hex(expectedStr) : "",
    expectedBytes: hasExpected === "1" ? String(utf8ByteLength(expectedStr)) : "0",
  };
}

// Unified chunked Base64 + SHA-256 atomic CAS write driver across POSIX sh and Windows PowerShell.
// Preserves ADR 0004 <= 8,000-char/exec budget, atomic replace/rename, exit-3 CAS conflict detection,
// best-effort temp cleanup, and explicit caller-controlled POSIX file mode on new files (preserving mode on update).
export async function writeTextFileCas(runtime, filePath, text, expected = null, options = {}) {
  const {
    on = null,
    platform = null,
    mode = null,
    timeout = null,
    chunkRawBytes = CAS_CHUNK_RAW_BYTES,
  } = options || {};
  const defaultMode = normalizePosixMode(mode);
  assertCasPayloadSize(filePath, text, expected ?? "");
  const { hasExpected, expectedSha256, expectedBytes } = buildCasExpectation(expected);

  const isRemote = Boolean(on);
  const isWin =
    !isRemote &&
    (platform
      ? isWindowsHost({ platform })
      : isWindowsHost(runtime) || isWindowsPath(filePath));
  const resolvedTimeout =
    timeout ??
    (isWin ? WINDOWS_CAS_EXEC_TIMEOUT_MS : isRemote ? REMOTE_EXEC_TIMEOUT_MS : CAS_EXEC_TIMEOUT_MS);
  const execOpts = isRemote ? { on, timeout: resolvedTimeout } : { timeout: resolvedTimeout };
  const emitter = isWin ? windowsCasEmitter : posixCasEmitter;

  const chunks = chunkUtf8Base64(text, chunkRawBytes);
  const tmpPath = `${filePath}.sbe.tmp.${nextTempNonce()}`;
  const ctx = {
    filePath,
    tmpPath,
    fileB64: isWin ? utf8ToBase64(filePath) : "",
    tmpB64: isWin ? utf8ToBase64(tmpPath) : "",
    hasExpected,
    expectedSha256,
    expectedBytes,
    defaultMode,
  };

  if (chunks.length <= 1) {
    const single = emitter.singleShot({ ...ctx, chunk: chunks[0] });
    if (estimateCommandLineChars(single.cmd, single.args) <= SINGLE_SHOT_CMDLINE_CAP) {
      const res = await runtime.exec(single.cmd, single.args, execOpts);
      if (res.code === 0) return null;
      if (res.code === 3) throw makeCasError(filePath);
      throw new Error(res.stderr || `Failed to write ${filePath} (exit ${res.code})`);
    }
  }

  let stageStarted = false;
  let committed = false;

  try {
    stageStarted = true;
    const create = emitter.stageCreate({ ...ctx, chunk: chunks[0] });
    const createRes = await runtime.exec(create.cmd, create.args, execOpts);
    if (createRes.code !== 0) {
      throw new Error(createRes.stderr || `Failed to stage ${filePath} (exit ${createRes.code})`);
    }

    for (let i = 1; i < chunks.length; i += 1) {
      const append = emitter.stageAppend({ ...ctx, chunk: chunks[i] });
      const appendRes = await runtime.exec(append.cmd, append.args, execOpts);
      if (appendRes.code !== 0) {
        throw new Error(
          appendRes.stderr || `Failed to append chunk ${i} for ${filePath} (exit ${appendRes.code})`
        );
      }
    }

    const commit = emitter.commit(ctx);
    const commitRes = await runtime.exec(commit.cmd, commit.args, execOpts);
    if (commitRes.code === 0) {
      committed = true;
      return null;
    }
    if (commitRes.code === 3) {
      throw makeCasError(filePath);
    }
    throw new Error(commitRes.stderr || `Failed to commit ${filePath} (exit ${commitRes.code})`);
  } catch (err) {
    if (stageStarted && !committed) {
      try {
        const cleanup = emitter.cleanup(ctx);
        await runtime.exec(cleanup.cmd, cleanup.args, execOpts);
      } catch {
        // Best-effort temp file cleanup
      }
    }
    throw err;
  }
}

// Target Host Node.js / Bun runtime discovery scripts (POSIX & Windows).
const RUNTIME_LOOKUP_SCRIPT = [
  'emit_if_exec() {',
  '  _name="$1"; _path="$2"',
  '  if [ -n "$_path" ] && [ -x "$_path" ] && [ ! -d "$_path" ]; then',
  '    printf "__SBE_RT__%s|%s\\n" "$_name" "$_path"',
  '    exit 0',
  '  fi',
  '}',
  'for bin in node bun; do',
  '  p=$(command -v "$bin" 2>/dev/null || true)',
  '  emit_if_exec "$bin" "$p"',
  'done',
  'for p in \\',
  '  /opt/homebrew/bin/node \\',
  '  /usr/local/bin/node \\',
  '  /usr/bin/node \\',
  '  "$HOME/.local/bin/node" \\',
  '  /snap/bin/node \\',
  '  "$HOME/.nix-profile/bin/node" \\',
  '  /nix/var/nix/profiles/default/bin/node \\',
  '  "$HOME/.volta/bin/node" \\',
  '  "$HOME/.nvm/current/bin/node" \\',
  '  "$HOME/.local/share/mise/shims/node" \\',
  '  "$HOME/.asdf/shims/node" \\',
  '  "$HOME/.local/share/fnm/aliases/default/bin/node" \\',
  '  "$HOME/Library/Application Support/fnm/aliases/default/bin/node" \\',
  '  "$HOME/.fnm/aliases/default/bin/node"; do',
  '  emit_if_exec node "$p"',
  'done',
  'best=""',
  'for p in \\',
  '  "$HOME/.nvm/versions/node"/*/bin/node \\',
  '  "$HOME/.local/share/fnm/node-versions"/*/installation/bin/node \\',
  '  "$HOME/Library/Application Support/fnm/node-versions"/*/installation/bin/node \\',
  '  "$HOME/.local/share/mise/installs/node"/*/bin/node \\',
  '  "$HOME/.asdf/installs/nodejs"/*/bin/node \\',
  '  /opt/homebrew/opt/node*/bin/node \\',
  '  /usr/local/opt/node*/bin/node; do',
  '  if [ -x "$p" ] && [ ! -d "$p" ]; then best="$p"; fi',
  'done',
  'emit_if_exec node "$best"',
  'for p in \\',
  '  "$HOME/.bun/bin/bun" \\',
  '  /opt/homebrew/bin/bun \\',
  '  /usr/local/bin/bun \\',
  '  "$HOME/.local/share/mise/shims/bun"; do',
  '  emit_if_exec bun "$p"',
  'done',
  'for shbin in /bin/zsh /usr/bin/zsh /bin/bash /usr/bin/bash; do',
  '  [ -x "$shbin" ] || continue',
  '  for bin in node bun; do',
  '    p=$("$shbin" -lc "command -v $bin 2>/dev/null" </dev/null 2>/dev/null | tail -n 1 || true)',
  '    case "$p" in /*) emit_if_exec "$bin" "$p" ;; esac',
  '  done',
  'done',
  'exit 1',
].join("\n");

const WINDOWS_RUNTIME_LOOKUP_SCRIPT = [
  "$ErrorActionPreference='SilentlyContinue'",
  "function Emit-Rt($name, $p) {",
  "  if ($p -and (Test-Path -LiteralPath $p -PathType Leaf)) {",
  '    Write-Output ("__SBE_RT__" + $name + "|" + $p)',
  "    exit 0",
  "  }",
  "}",
  "foreach ($bin in @('node','bun')) {",
  "  $cmd = Get-Command ($bin + '.exe') -CommandType Application | Select-Object -First 1",
  "  if (-not $cmd) { $cmd = Get-Command $bin -CommandType Application | Select-Object -First 1 }",
  "  if ($cmd -and $cmd.Source) { Emit-Rt $bin $cmd.Source }",
  "}",
  "$nodeFixed = @(",
  "  $(if ($env:ProgramFiles) { Join-Path $env:ProgramFiles 'nodejs\\node.exe' }),",
  "  $(if (${env:ProgramFiles(x86)}) { Join-Path ${env:ProgramFiles(x86)} 'nodejs\\node.exe' }),",
  "  $(if ($env:LOCALAPPDATA) { Join-Path $env:LOCALAPPDATA 'Programs\\nodejs\\node.exe' }),",
  "  $(if ($env:NVM_SYMLINK) { Join-Path $env:NVM_SYMLINK 'node.exe' }),",
  "  'C:\\nvm4w\\nodejs\\node.exe',",
  "  $(if ($env:USERPROFILE) { Join-Path $env:USERPROFILE '.volta\\bin\\node.exe' }),",
  "  $(if ($env:LOCALAPPDATA) { Join-Path $env:LOCALAPPDATA 'Volta\\bin\\node.exe' }),",
  "  $(if ($env:APPDATA) { Join-Path $env:APPDATA 'fnm\\aliases\\default\\node.exe' }),",
  "  $(if ($env:LOCALAPPDATA) { Join-Path $env:LOCALAPPDATA 'fnm\\aliases\\default\\node.exe' }),",
  "  $(if ($env:USERPROFILE) { Join-Path $env:USERPROFILE '.fnm\\aliases\\default\\node.exe' }),",
  "  $(if ($env:USERPROFILE) { Join-Path $env:USERPROFILE 'scoop\\shims\\node.exe' }),",
  "  $(if ($env:LOCALAPPDATA) { Join-Path $env:LOCALAPPDATA 'mise\\shims\\node.exe' }),",
  "  $(if ($env:USERPROFILE) { Join-Path $env:USERPROFILE '.local\\share\\mise\\shims\\node.exe' })",
  ")",
  "foreach ($p in $nodeFixed) { Emit-Rt 'node' $p }",
  "$globs = @(",
  "  $(if ($env:APPDATA) { Join-Path $env:APPDATA 'nvm\\*\\node.exe' }),",
  "  'C:\\nvm4w\\v*\\node.exe',",
  "  $(if ($env:APPDATA) { Join-Path $env:APPDATA 'fnm\\node-versions\\*\\installation\\node.exe' }),",
  "  $(if ($env:LOCALAPPDATA) { Join-Path $env:LOCALAPPDATA 'fnm\\node-versions\\*\\installation\\node.exe' })",
  ")",
  "$best = $null",
  "foreach ($g in $globs) {",
  "  if (-not $g) { continue }",
  "  foreach ($item in (Get-Item -Path $g | Sort-Object FullName)) {",
  "    if (-not $item.PSIsContainer) { $best = $item.FullName }",
  "  }",
  "}",
  "Emit-Rt 'node' $best",
  "$bunFixed = @(",
  "  $(if ($env:USERPROFILE) { Join-Path $env:USERPROFILE '.bun\\bin\\bun.exe' }),",
  "  $(if ($env:LOCALAPPDATA) { Join-Path $env:LOCALAPPDATA 'bun\\bin\\bun.exe' }),",
  "  $(if ($env:USERPROFILE) { Join-Path $env:USERPROFILE 'scoop\\shims\\bun.exe' }),",
  "  $(if ($env:LOCALAPPDATA) { Join-Path $env:LOCALAPPDATA 'mise\\shims\\bun.exe' })",
  ")",
  "foreach ($p in $bunFixed) { Emit-Rt 'bun' $p }",
  "exit 1",
].join("\n");

function parseTaggedRuntimeStdout(stdout) {
  const lines = String(stdout || "")
    .trim()
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const tagged = lines.find((l) => l.startsWith("__SBE_RT__"));
  const payload = tagged ? tagged.slice("__SBE_RT__".length) : lines[0] || "";
  const [name, resolved] = payload.split("|");
  if (resolved && isAbsolutePath(resolved)) {
    return {
      runtimePath: resolved,
      runtimeName: name === "bun" ? "bun" : "node",
      error: null,
    };
  }
  return null;
}

function pickWindowsWhereCandidate(stdout) {
  const lines = String(stdout || "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && isAbsolutePath(l));
  if (lines.length === 0) return null;
  const exe = lines.find((l) => /\.exe$/i.test(l));
  if (exe) return exe;
  const cmdOrBat = lines.find((l) => /\.(?:cmd|bat)$/i.test(l));
  if (cmdOrBat) return cmdOrBat;
  return lines[0];
}

export async function resolveNodeRuntime(ports) {
  if (!ports?.exec) {
    return {
      runtimePath: null,
      runtimeName: null,
      error: msg("runtime.error.noExec"),
    };
  }

  const isWin = isWindowsHost(ports);
  const timeout = ports?.isRemote || ports?.machine || isWin ? REMOTE_EXEC_TIMEOUT_MS : CAS_EXEC_TIMEOUT_MS;

  if (isWin) {
    for (const bin of ["node", "bun"]) {
      try {
        const res = await ports.exec("where.exe", [bin], { timeout });
        if (res?.code === 0) {
          const candidate = pickWindowsWhereCandidate(res.stdout);
          if (candidate) {
            return {
              runtimePath: candidate,
              runtimeName: bin,
              error: null,
            };
          }
        }
      } catch {
        // Try next candidate or PowerShell fallback
      }
    }

    try {
      const res = await ports.exec(
        "powershell.exe",
        psArgs(WINDOWS_RUNTIME_LOOKUP_SCRIPT),
        { timeout }
      );
      if (res?.code === 0) {
        const parsed = parseTaggedRuntimeStdout(res.stdout);
        if (parsed) return parsed;
      }
    } catch {
      // Fall through to actionable error
    }

    return {
      runtimePath: null,
      runtimeName: null,
      error: msg("runtime.error.notFound"),
    };
  }

  try {
    const res = await ports.exec("sh", ["-c", RUNTIME_LOOKUP_SCRIPT], { timeout });
    if (res?.code === 0) {
      const parsed = parseTaggedRuntimeStdout(res.stdout);
      if (parsed) return parsed;
    }
  } catch {
    // Fall through to actionable error
  }
  return {
    runtimePath: null,
    runtimeName: null,
    error: msg("runtime.error.notFound"),
  };
}

export function createHostPortsWithRuntime(runtime) {
  const isWindows = isWindowsHost(runtime);
  const platform = isWindows
    ? "win32"
    : typeof runtime.platform === "string" && runtime.platform.trim()
      ? runtime.platform.trim()
      : "posix";

  async function readTextFile(filePath) {
    return runtime.readTextFile(filePath);
  }

  async function writeTextFile(filePath, text, expected, options = {}) {
    const mode = options?.mode ?? null;
    const normalizedMode = mode !== null && mode !== undefined ? normalizePosixMode(mode) : null;
    const dir = dirnameOf(filePath);
    try {
      await runtime.fsMkdir(dir, { recursive: true });
      await runtime.writeTextFile(filePath, text, expected ?? null);
      if (
        normalizedMode &&
        !isWindows &&
        (expected === null || expected === undefined) &&
        typeof runtime.exec === "function"
      ) {
        try {
          await runtime.exec("chmod", [normalizedMode, "--", filePath], {
            timeout: CAS_EXEC_TIMEOUT_MS,
          });
        } catch {
          // Best-effort mode application on direct appHome writes
        }
      }
      return null;
    } catch (directErr) {
      let current = null;
      try {
        current = await runtime.readTextFile(filePath);
      } catch {
        current = null;
      }
      if ((current ?? null) !== (expected ?? null)) {
        throw makeCasError(filePath);
      }
      // Unchanged file indicates Herdr write sandbox refusal outside appHome()
      try {
        return await writeTextFileCas(runtime, filePath, text, expected ?? null, {
          platform,
          mode: normalizedMode,
          timeout: isWindows ? WINDOWS_CAS_EXEC_TIMEOUT_MS : CAS_EXEC_TIMEOUT_MS,
        });
      } catch (fallbackErr) {
        throw fallbackErr || directErr;
      }
    }
  }

  async function mkdir(dirPath, options = { recursive: true }) {
    try {
      await runtime.fsMkdir(dirPath, options);
    } catch (directErr) {
      const res = isWindows
        ? await runtime.exec("powershell.exe", psArgs(buildWindowsPowerShellMkdirCommand(dirPath)), {
            timeout: WINDOWS_CAS_EXEC_TIMEOUT_MS,
          })
        : await runtime.exec("mkdir", ["-p", "--", dirPath], {
            timeout: CAS_EXEC_TIMEOUT_MS,
          });
      if (res.code !== 0) {
        throw new Error(
          res.stderr || directErr?.message || `Failed to create directory ${dirPath} (exit ${res.code})`
        );
      }
    }
  }

  async function unlink(filePath) {
    try {
      await runtime.fsUnlink(filePath);
    } catch (directErr) {
      const res = isWindows
        ? await runtime.exec("powershell.exe", psArgs(buildWindowsPowerShellUnlinkCommand(filePath)), {
            timeout: WINDOWS_CAS_EXEC_TIMEOUT_MS,
          })
        : await runtime.exec("rm", ["-f", "--", filePath], {
            timeout: CAS_EXEC_TIMEOUT_MS,
          });
      if (res.code !== 0) {
        throw new Error(
          res.stderr || directErr?.message || `Failed to remove ${filePath} (exit ${res.code})`
        );
      }
    }
  }

  const getHomeDir = () => runtime.home();
  const resolveHostRuntimeDir = () => getRuntimeDir(runtime.appHome());

  return {
    machine: null,
    isRemote: false,
    platform,
    home: getHomeDir,
    getHomeDir,
    appHome: () => runtime.appHome(),
    getRuntimeDir: resolveHostRuntimeDir,
    resolveRemoteHome: async () => runtime.home(),
    now: () => (runtime.now ? runtime.now() : Date.now()),
    readTextFile,
    writeTextFile,
    mkdir,
    readdir: (dirPath, opts) => runtime.fsReaddir(dirPath, opts),
    unlink,
    exec: (cmd, args, opts) => runtime.exec(cmd, args, opts),
  };
}

export function createRemoteHostPortsWithRuntime(runtime, { machine, remoteHome = null, homeCache = null } = {}) {
  const normalizedMachine = normalizeMachineId(machine);
  if (!normalizedMachine) {
    throw new Error("Remote host ports require a non-empty remote machine identifier.");
  }

  let resolvedHome = null;
  if (typeof remoteHome === "string" && remoteHome.trim().startsWith("/")) {
    resolvedHome = stripTrailingSlash(remoteHome.trim());
    if (homeCache instanceof Map) homeCache.set(normalizedMachine, resolvedHome);
  } else if (homeCache instanceof Map && homeCache.has(normalizedMachine)) {
    resolvedHome = homeCache.get(normalizedMachine);
  }

  async function resolveRemoteHome({ force = false } = {}) {
    if (resolvedHome && !force) return resolvedHome;
    let res;
    try {
      res = await runtime.exec("sh", ["-c", REMOTE_HOME_SCRIPT], {
        on: normalizedMachine,
        timeout: REMOTE_HOME_TIMEOUT_MS,
      });
    } catch (err) {
      throw new Error(
        `Cannot reach remote machine "${normalizedMachine}" to resolve $HOME: ${err?.message || String(err)}`
      );
    }
    if (!res || res.code !== 0) {
      const detail = String(res?.stderr || "").trim() || `exit ${res?.code ?? "unknown"}`;
      throw new Error(`Cannot resolve $HOME on remote machine "${normalizedMachine}": ${detail}`);
    }
    const homeVal = String(res.stdout ?? "").trim();
    if (!homeVal || !homeVal.startsWith("/")) {
      throw new Error(
        `Remote machine "${normalizedMachine}" returned an empty or invalid $HOME path.`
      );
    }
    resolvedHome = stripTrailingSlash(homeVal);
    if (homeCache instanceof Map) homeCache.set(normalizedMachine, resolvedHome);
    return resolvedHome;
  }

  const getHomeDir = () => resolvedHome || "";
  const getAppHome = () => (resolvedHome ? `${stripTrailingSlash(resolvedHome)}/.config/herdr-app` : "");
  const resolveHostRuntimeDir = () => (resolvedHome ? getRuntimeDir(getAppHome()) : "");

  async function readTextFile(filePath) {
    return runtime.readTextFile(filePath, { on: normalizedMachine });
  }

  async function writeTextFile(filePath, text, expected, options = {}) {
    return writeTextFileCas(runtime, filePath, text, expected ?? null, {
      on: normalizedMachine,
      platform: "posix",
      mode: options?.mode ?? null,
      timeout: REMOTE_EXEC_TIMEOUT_MS,
    });
  }

  async function readdir(dirPath) {
    const res = await runtime.exec("sh", ["-c", REMOTE_READDIR_SCRIPT, "sh", dirPath], {
      on: normalizedMachine,
      timeout: REMOTE_IO_TIMEOUT_MS,
    });
    if (res.code !== 0) {
      throw new Error(res.stderr || `Failed to read remote directory ${dirPath} (exit ${res.code})`);
    }
    return parseRemoteReaddirOutput(res.stdout);
  }

  async function mkdir(dirPath) {
    const res = await runtime.exec("mkdir", ["-p", "--", dirPath], {
      on: normalizedMachine,
      timeout: REMOTE_IO_TIMEOUT_MS,
    });
    if (res.code !== 0) {
      throw new Error(res.stderr || `Failed to create remote directory ${dirPath} (exit ${res.code})`);
    }
  }

  async function unlink(filePath) {
    const res = await runtime.exec("rm", ["-f", "--", filePath], {
      on: normalizedMachine,
      timeout: REMOTE_IO_TIMEOUT_MS,
    });
    if (res.code !== 0) {
      throw new Error(res.stderr || `Failed to remove remote file ${filePath} (exit ${res.code})`);
    }
  }

  async function exec(cmd, args, opts = {}) {
    return runtime.exec(cmd, args, {
      ...opts,
      on: normalizedMachine,
      timeout: opts?.timeout ?? REMOTE_EXEC_TIMEOUT_MS,
    });
  }

  return {
    machine: normalizedMachine,
    isRemote: true,
    platform: "posix",
    home: getHomeDir,
    getHomeDir,
    appHome: getAppHome,
    getRuntimeDir: resolveHostRuntimeDir,
    resolveRemoteHome,
    now: () => (runtime.now ? runtime.now() : Date.now()),
    readTextFile,
    writeTextFile,
    mkdir,
    readdir,
    unlink,
    exec,
  };
}
