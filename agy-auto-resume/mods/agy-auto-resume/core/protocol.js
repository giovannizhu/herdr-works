// Pure GPUI-free owner of Host Target descriptors, Host Daemon CLI gateway
// (executable discovery/caching, command execution, exit-code/stderr & JSON
// envelope unwrapping), and version/protocol compatibility evaluation.

import { msg } from "./i18n.js";

export const REPO_SLUG = "giovannizhu/herdr-works";

export const MOD_VERSION = "0.1.0";
export const EXPECTED_BINARY_VERSION = "0.1.0";
export const SUPPORTED_PROTOCOL_VERSION = 1;
export const MIN_PROTOCOL_VERSION = 1;
export const MAX_PROTOCOL_VERSION = 1;

export const DEFAULT_EXEC_TIMEOUT_MS = 10_000;
export const CONTROL_EXEC_TIMEOUT_MS = 15_000;
export const INSTALL_EXEC_TIMEOUT_MS = 180_000;

export const LOCAL_MACHINE_KEY = "local";
export const LOCAL_MACHINE_LABEL = "Local";

export const INSTALL_COMMAND =
  `curl -fsSL https://raw.githubusercontent.com/${REPO_SLUG}/main/agy-auto-resume/install.sh | bash`;
export const UPGRADE_COMMAND = INSTALL_COMMAND;
export const DEFAULT_LOCAL_BIN_PATH = "~/.local/bin/herdr-agy-resume";
export const HOOK_INSTALL_COMMAND = `${DEFAULT_LOCAL_BIN_PATH} install`;

export const WINDOWS_INSTALL_COMMAND =
  `irm https://raw.githubusercontent.com/${REPO_SLUG}/main/agy-auto-resume/install.ps1 | iex`;
export const DEFAULT_WINDOWS_BIN_PATH = "$env:USERPROFILE\\.local\\bin\\herdr-agy-resume.exe";
export const WINDOWS_HOOK_INSTALL_COMMAND = `& "${DEFAULT_WINDOWS_BIN_PATH}" install`;

const TIMEOUT_RE = /took longer than|was stopped|timed?\s*out/i;
const UNREACHABLE_RE =
  /unreachable|offline|unavailable|connection\s+(?:refused|reset|closed|failed)|broken\s+pipe|disconnected|not\s+connected|transport|ssh\b|machine\s+\S+\s+(?:is\s+)?(?:offline|unavailable|disconnected|unknown|not\s+found)/i;
const MISSING_RE =
  /no such file|not found|enoent|cannot run|os error 2|executable file not found/i;

export function isNativeWindowsHost({ platform, wsl } = {}) {
  const normPlatform = typeof platform === "string" ? platform.trim().toLowerCase() : "";
  const hasWsl = typeof wsl === "string" ? wsl.trim().length > 0 : Boolean(wsl);
  return normPlatform === "windows" && !hasWsl;
}

export function normalizeMachineKey(machine) {
  const clean = typeof machine === "string" ? machine.trim() : "";
  if (!clean || clean === LOCAL_MACHINE_KEY) return LOCAL_MACHINE_KEY;
  return clean;
}

function quoteShellPath(raw) {
  return /^[a-zA-Z0-9_@%+=:,./~-]+$/.test(raw)
    ? raw
    : `'${raw.replace(/'/g, "'\\''")}'`;
}

function quotePowerShellSingle(raw) {
  return `'${String(raw).replace(/'/g, "''")}'`;
}

// Always produces an executable-path command that works even when ~/.local/bin
// is absent from interactive PATH (never bare `herdr-agy-resume install`).
export function buildManualHookCommand(executable, { isWindows = false } = {}) {
  const clean = typeof executable === "string" ? executable.trim() : "";
  const useWindows = Boolean(isWindows) || /\.exe$/i.test(clean) || clean.includes("\\");

  if (useWindows) {
    if (!clean || /^herdr-agy-resume(?:\.exe)?$/i.test(clean)) {
      return WINDOWS_HOOK_INSTALL_COMMAND;
    }
    const normWin = clean.replace(/\//g, "\\");
    if (/^\.local\\/.test(normWin)) {
      const escapedDouble = normWin.replace(/[`"$]/g, "`$&");
      return `& "$env:USERPROFILE\\${escapedDouble}" install`;
    }
    return `& ${quotePowerShellSingle(normWin)} install`;
  }

  if (!clean || clean === "herdr-agy-resume") {
    return HOOK_INSTALL_COMMAND;
  }
  if (clean.startsWith(".local/")) {
    return `${quoteShellPath(`~/${clean}`)} install`;
  }
  return `${quoteShellPath(clean)} install`;
}

function resolveCandidateExecutables({ props, home, isLocal, machine, isWindows }) {
  if (isLocal && typeof props?.executable === "string" && props.executable.trim()) {
    return [props.executable.trim()];
  }
  if (!isLocal) {
    const perHost = props?.executables?.[machine];
    if (typeof perHost === "string" && perHost.trim()) {
      return [perHost.trim()];
    }
    // `herdr.exec(..., { on: machine })` runs with the remote machine's home as cwd,
    // so `.local/bin/herdr-agy-resume` resolves without leaking local HOME paths.
    return ["herdr-agy-resume", ".local/bin/herdr-agy-resume"];
  }
  if (isWindows) {
    const cleanWinHome =
      typeof home === "string" ? home.trim().replace(/[\\/]+$/, "").replace(/\//g, "\\") : "";
    const winFallback = cleanWinHome
      ? `${cleanWinHome}\\.local\\bin\\herdr-agy-resume.exe`
      : ".local\\bin\\herdr-agy-resume.exe";
    return ["herdr-agy-resume.exe", "herdr-agy-resume", winFallback];
  }
  const cleanHome = typeof home === "string" ? home.trim().replace(/[\\/]+$/, "") : "";
  const localFallback = cleanHome
    ? `${cleanHome}/.local/bin/herdr-agy-resume`
    : ".local/bin/herdr-agy-resume";
  return ["herdr-agy-resume", localFallback];
}

// Derived once per discovered host; owns identity, exec routing, executable
// candidates, and OS-aware manual recovery commands.
export function createHostTarget({
  machine = null,
  isLocal,
  platform = "",
  wsl = false,
  home = "",
  props = {},
} = {}) {
  const rawMachine = typeof machine === "string" ? machine.trim() : "";
  const resolvedLocal = typeof isLocal === "boolean" ? isLocal : !rawMachine;
  const resolvedMachine = resolvedLocal ? null : rawMachine;
  const key = resolvedLocal ? LOCAL_MACHINE_KEY : resolvedMachine;
  const label = resolvedLocal ? LOCAL_MACHINE_LABEL : resolvedMachine;
  const isWindows = resolvedLocal && isNativeWindowsHost({ platform, wsl });
  const candidates = Object.freeze(
    resolveCandidateExecutables({
      props,
      home,
      isLocal: resolvedLocal,
      machine: resolvedMachine,
      isWindows,
    }),
  );
  const installCommand = isWindows ? WINDOWS_INSTALL_COMMAND : INSTALL_COMMAND;
  const upgradeCommand = isWindows ? WINDOWS_INSTALL_COMMAND : UPGRADE_COMMAND;

  return Object.freeze({
    key,
    label,
    machine: resolvedMachine,
    isLocal: resolvedLocal,
    isWindows,
    candidates,
    installCommand,
    upgradeCommand,
    execOptions(timeout = DEFAULT_EXEC_TIMEOUT_MS) {
      return resolvedMachine ? { on: resolvedMachine, timeout } : { timeout };
    },
    hookCommand(executable = "") {
      return buildManualHookCommand(executable, { isWindows });
    },
  });
}

export function classifyExecError(rawError) {
  const message = String(rawError?.message ?? rawError ?? "").trim();
  if (TIMEOUT_RE.test(message)) return "timeout";
  if (UNREACHABLE_RE.test(message)) return "unreachable";
  if (MISSING_RE.test(message)) return "missing";
  return "error";
}

function tryParseJsonObject(raw) {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = JSON.parse(trimmed);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

// Single owner of CLI exit-code, stderr, and JSON `{ ok, error }` envelope unwrapping.
export function unwrapCliEnvelope(outcome) {
  const code = typeof outcome?.code === "number" ? outcome.code : 0;
  const stdout = typeof outcome?.stdout === "string" ? outcome.stdout : "";
  const stderr = typeof outcome?.stderr === "string" ? outcome.stderr.trim() : "";
  const fallbackError = typeof outcome?.error === "string" ? outcome.error.trim() : "";
  const payload = tryParseJsonObject(stdout);

  if (payload) {
    if (payload.ok === false) {
      const detail =
        String(payload.error?.message ?? "").trim() ||
        stderr ||
        fallbackError ||
        msg("error.commandExit", { code });
      return { ok: false, kind: "cli_error", code, stderr, payload, error: detail };
    }
    if (code !== 0) {
      const detail =
        String(payload.error?.message ?? "").trim() ||
        stderr ||
        fallbackError ||
        msg("error.cliExit", { code });
      return { ok: false, kind: "cli_error", code, stderr, payload, error: detail };
    }
    if (payload.ok !== true) {
      return {
        ok: false,
        kind: "invalid_output",
        code: 0,
        stderr,
        payload,
        error: stderr || msg("error.cliUnexpectedOutput"),
      };
    }
    return { ok: true, kind: "ok", code: 0, stderr, payload, error: "" };
  }

  if (code !== 0) {
    const detail =
      stderr ||
      fallbackError ||
      stdout.trim() ||
      msg("error.cliExit", { code });
    return { ok: false, kind: "error", code, stderr, payload: null, error: detail };
  }

  return {
    ok: false,
    kind: "invalid_output",
    code: 0,
    stderr,
    payload: null,
    error: stderr || msg("error.cliUnexpectedOutput"),
  };
}

function parseSemver(raw) {
  const text = String(raw ?? "").trim();
  if (!text) return null;
  const match = /^v?(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/.exec(text);
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    raw: `${match[1]}.${match[2]}.${match[3]}`,
  };
}

export function compareSemver(a, b) {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) return null;
  if (pa.major !== pb.major) return pa.major < pb.major ? -1 : 1;
  if (pa.minor !== pb.minor) return pa.minor < pb.minor ? -1 : 1;
  if (pa.patch !== pb.patch) return pa.patch < pb.patch ? -1 : 1;
  return 0;
}

function formatVersionLabel(raw) {
  const text = String(raw ?? "").trim();
  if (!text) return "";
  if (text.toLowerCase() === "dev") return "dev";
  return text.startsWith("v") ? text : `v${text}`;
}

export function evaluateCompatibility({
  cliVersion,
  cliProtocolVersion,
  daemon = null,
  modVersion = MOD_VERSION,
  expectedBinaryVersion = EXPECTED_BINARY_VERSION,
  minProtocol = MIN_PROTOCOL_VERSION,
  maxProtocol = MAX_PROTOCOL_VERSION,
  target = null,
  isWindows = false,
} = {}) {
  const defaultUpgradeCommand =
    target?.upgradeCommand || (isWindows ? WINDOWS_INSTALL_COMMAND : UPGRADE_COMMAND);
  const versionLabel = formatVersionLabel(cliVersion);
  const proto =
    typeof cliProtocolVersion === "number" && Number.isFinite(cliProtocolVersion)
      ? cliProtocolVersion
      : null;

  if (proto === null || proto < minProtocol) {
    const reported = proto === null ? msg("compat.protocolUnknown") : `v${proto}`;
    return {
      compatible: false,
      restartRequired: false,
      updateAvailable: false,
      outdatedSide: "host",
      versionLabel,
      protocolVersion: proto,
      updateHint: "",
      upgradeCommand: defaultUpgradeCommand,
      reason: msg("compat.hostProtocolUnsupported", { reported, required: SUPPORTED_PROTOCOL_VERSION }),
    };
  }

  if (proto > maxProtocol) {
    return {
      compatible: false,
      restartRequired: false,
      updateAvailable: false,
      outdatedSide: "mod",
      versionLabel,
      protocolVersion: proto,
      updateHint: "",
      upgradeCommand: null,
      reason: msg("compat.hostProtocolNewer", { reported: proto, required: SUPPORTED_PROTOCOL_VERSION }),
    };
  }

  const restartRequired = Boolean(daemon?.running && daemon?.restartRequired);
  const targetVersion = expectedBinaryVersion || modVersion;
  const isDev = String(cliVersion ?? "").trim().toLowerCase() === "dev";
  let updateAvailable = false;
  let outdatedSide = null;
  let updateHint = "";
  let upgradeCommand = null;

  if (!isDev) {
    const cmp = compareSemver(cliVersion, targetVersion);
    if (cmp !== null && cmp < 0) {
      updateAvailable = true;
      outdatedSide = "host";
      updateHint = msg("compat.updateAvailable");
      upgradeCommand = defaultUpgradeCommand;
    } else if (cmp !== null && cmp > 0) {
      updateAvailable = true;
      outdatedSide = "mod";
      updateHint = msg("compat.modUpdateAvailable");
      upgradeCommand = null;
    }
  }

  return {
    compatible: true,
    restartRequired,
    updateAvailable,
    outdatedSide,
    versionLabel,
    protocolVersion: proto,
    updateHint,
    upgradeCommand,
    reason: "",
  };
}

export function isConfiguredHostState(state) {
  return state === "disabled" || state === "ready_empty" || state === "ready_queued";
}

export function hasFullStatusPayload(payload) {
  return Boolean(
    payload &&
      typeof payload === "object" &&
      !Array.isArray(payload) &&
      payload.ok === true &&
      typeof payload.enabled === "boolean" &&
      payload.daemon &&
      typeof payload.daemon === "object" &&
      payload.hook &&
      typeof payload.hook === "object" &&
      typeof payload.hook.installed === "boolean" &&
      payload.config &&
      typeof payload.config === "object" &&
      Array.isArray(payload.queue),
  );
}

function normalizeQueueEntry(entry) {
  const terminalId = String(entry?.terminalId ?? "").trim();
  const title = String(entry?.title ?? "").trim();
  const where = String(entry?.where ?? "").trim() || String(entry?.cwd ?? "").trim();
  const model = String(entry?.model ?? "").trim();
  const attempt =
    typeof entry?.attempt === "number" && Number.isFinite(entry.attempt)
      ? Math.max(0, Math.floor(entry.attempt))
      : 0;

  return Object.freeze({
    terminalId,
    title,
    where,
    model,
    resumeAt: entry?.resumeAt ?? "",
    timingSource: String(entry?.timingSource ?? ""),
    attempt,
    turn: typeof entry?.turn === "number" ? entry.turn : null,
  });
}

function normalizeNotices(rawNotices) {
  if (!rawNotices || typeof rawNotices !== "object" || Array.isArray(rawNotices)) return [];
  return Object.entries(rawNotices)
    .map(([terminalId, message]) => ({
      terminalId: String(terminalId ?? "").trim(),
      message: String(message ?? "").trim(),
    }))
    .filter((item) => item.terminalId && item.message)
    .sort((a, b) => (a.terminalId < b.terminalId ? -1 : a.terminalId > b.terminalId ? 1 : 0));
}

// Parses and compatibility-evaluates a CLI JSON payload ONCE into a normalized
// Host Daemon domain snapshot (or null when a mutating command returned a legacy
// partial payload without full status fields).
export function parseStatusSnapshot(
  payload,
  {
    target = null,
    executable = "",
    modVersion = MOD_VERSION,
    expectedBinaryVersion = EXPECTED_BINARY_VERSION,
    allowProtocolOnlyIncompatible = false,
  } = {},
) {
  if (!payload || typeof payload !== "object" || payload.ok !== true) return null;

  const hasProto =
    typeof payload.protocolVersion === "number" && Number.isFinite(payload.protocolVersion);
  const isFull = hasFullStatusPayload(payload);

  // Partial success envelopes from older binaries (e.g. legacy `install` or
  // `daemon restart` without full status fields) return null so callers fall
  // back to an immediate `status` re-probe.
  if (!isFull && !hasProto && !allowProtocolOnlyIncompatible) {
    return null;
  }

  const compat = evaluateCompatibility({
    cliVersion: payload.version,
    cliProtocolVersion: payload.protocolVersion,
    daemon: payload.daemon,
    modVersion,
    expectedBinaryVersion,
    target,
  });

  if (!compat.compatible) {
    return Object.freeze({
      state: "incompatible",
      executable: String(executable || "").trim(),
      version: String(payload.version ?? ""),
      protocolVersion: compat.protocolVersion,
      compat,
      hookInstalled: false,
      daemonRunning: false,
      enabled: false,
      retryCap: 3,
      queue: [],
      notices: [],
    });
  }

  if (!isFull) {
    return null;
  }

  const daemonRunning = Boolean(payload.daemon?.running);
  const hookInstalled = payload.hook?.installed === true;
  const enabled = Boolean(payload.enabled);
  const retryCap =
    typeof payload.config?.retryCap === "number" && Number.isFinite(payload.config.retryCap)
      ? payload.config.retryCap
      : 3;
  const notices = normalizeNotices(payload.notices);
  const queue =
    hookInstalled && daemonRunning && enabled
      ? payload.queue.map(normalizeQueueEntry)
      : [];

  let state;
  if (!hookInstalled || !daemonRunning) {
    state = "setup_incomplete";
  } else if (!enabled) {
    state = "disabled";
  } else if (queue.length > 0) {
    state = "ready_queued";
  } else {
    state = "ready_empty";
  }

  return Object.freeze({
    state,
    executable: String(executable || "").trim(),
    version: String(payload.version ?? ""),
    protocolVersion: compat.protocolVersion,
    compat,
    hookInstalled,
    daemonRunning,
    enabled,
    retryCap,
    queue,
    notices,
  });
}

// Deep Host Daemon CLI gateway: owns executable discovery & per-host caching,
// candidate fallback, exit-code + stderr inspection, JSON envelope unwrapping,
// and status snapshot parsing in one place.
export function createHostCliGateway({
  exec,
  modVersion = MOD_VERSION,
  expectedBinaryVersion = EXPECTED_BINARY_VERSION,
} = {}) {
  const executableByKey = new Map();

  function candidatesFor(target, { lookup = false } = {}) {
    const base = Array.isArray(target?.candidates) ? target.candidates.filter(Boolean) : [];
    if (lookup) return base;
    const cached = executableByKey.get(target.key);
    if (!cached) return base;
    return [cached, ...base.filter((cmd) => cmd !== cached)];
  }

  async function execute(
    target,
    args,
    { timeout, lookup = false, requireFullSnapshot = false, shouldCache = null },
  ) {
    const canCache = () => (typeof shouldCache === "function" ? Boolean(shouldCache()) : true);
    const candidates = candidatesFor(target, { lookup });
    const cached = executableByKey.get(target.key) ?? null;
    let lastError = "";

    for (const cmd of candidates) {
      let res;
      try {
        res = await exec(cmd, args, target.execOptions(timeout));
      } catch (err) {
        const message = String(err?.message ?? err ?? "").trim();
        lastError = message;
        const errKind = classifyExecError(message);
        if (errKind === "missing") {
          if (cached === cmd && canCache()) {
            executableByKey.delete(target.key);
          }
          continue;
        }
        return { ok: false, kind: errKind, executable: cmd, error: message };
      }

      const env = unwrapCliEnvelope({
        code: typeof res?.code === "number" ? res.code : 0,
        stdout: typeof res?.stdout === "string" ? res.stdout : "",
        stderr: typeof res?.stderr === "string" ? res.stderr : "",
      });

      if (!env.ok) {
        return {
          ok: false,
          kind: env.kind,
          executable: cmd,
          code: env.code,
          stderr: env.stderr,
          payload: env.payload,
          error: env.error,
        };
      }

      if (canCache()) {
        executableByKey.set(target.key, cmd);
      }
      const snapshot = parseStatusSnapshot(env.payload, {
        target,
        executable: cmd,
        modVersion,
        expectedBinaryVersion,
        allowProtocolOnlyIncompatible: requireFullSnapshot,
      });

      if (requireFullSnapshot && !snapshot) {
        return {
          ok: false,
          kind: "invalid_output",
          executable: cmd,
          code: 0,
          stderr: env.stderr,
          payload: env.payload,
          error: msg("error.cliUnexpectedOutput"),
        };
      }

      return {
        ok: true,
        kind: "ok",
        executable: cmd,
        code: 0,
        payload: env.payload,
        snapshot,
      };
    }

    if (canCache()) {
      executableByKey.delete(target.key);
    }
    return { ok: false, kind: "missing", error: lastError };
  }

  return {
    status(target, { shouldCache = null } = {}) {
      return execute(target, ["status", "--json"], {
        timeout: DEFAULT_EXEC_TIMEOUT_MS,
        lookup: true,
        requireFullSnapshot: true,
        shouldCache,
      });
    },

    toggle(target, enabled) {
      return execute(target, [enabled ? "enable" : "disable", "--json"], {
        timeout: CONTROL_EXEC_TIMEOUT_MS,
      });
    },

    cancel(target, terminalId) {
      const clean = String(terminalId ?? "").trim();
      if (!clean) {
        throw new Error("cancel requires a non-empty terminal ID");
      }
      return execute(target, ["cancel", clean, "--json"], { timeout: CONTROL_EXEC_TIMEOUT_MS });
    },

    install(target) {
      return execute(target, ["install", "--json"], { timeout: CONTROL_EXEC_TIMEOUT_MS });
    },

    daemonRestart(target) {
      return execute(target, ["daemon", "restart", "--json"], {
        timeout: CONTROL_EXEC_TIMEOUT_MS,
      });
    },

    parseSnapshot(payload, { target, executable = "" }) {
      return parseStatusSnapshot(payload, {
        target,
        executable,
        modVersion,
        expectedBinaryVersion,
      });
    },

    getCachedExecutable(key) {
      return executableByKey.get(normalizeMachineKey(key)) ?? null;
    },

    setCachedExecutable(key, executable) {
      const normKey = normalizeMachineKey(key);
      const cleanExe = typeof executable === "string" ? executable.trim() : "";
      if (cleanExe) {
        executableByKey.set(normKey, cleanExe);
      } else {
        executableByKey.delete(normKey);
      }
    },

    pruneHosts(activeKeys) {
      const keep = activeKeys instanceof Set ? activeKeys : new Set(activeKeys ?? []);
      for (const key of executableByKey.keys()) {
        if (!keep.has(key)) {
          executableByKey.delete(key);
        }
      }
    },
  };
}
