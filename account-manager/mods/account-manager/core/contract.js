// CLI executable discovery, argv builders, profile validation, and schemaVersion 1
// JSON parsers for `herdr-accounts`.
// Pure GPUI-free module (zero gpui-kit / gpui-base / herdr imports).

import { sanitizeMagpieLink, sanitizeMagpieMachine } from "./magpie-link.js";
import { sanitizeReadingSource } from "./provider-quota.js";
import { sanitizeEndpoint } from "./endpoint.js";
import { sanitizeSuggestion } from "./switch-suggestion.js";
import { accountKind } from "./cards.js";
import { msg } from "./i18n.js";

export const HARNESS_CLAUDE = "claude";
export const HARNESS_ANTIGRAVITY = "antigravity";
export const DEFAULT_HARNESS = HARNESS_CLAUDE;

// Single-owner per-Harness metadata table (avoids repeated harnessId branches).
export const HARNESS_META = Object.freeze({
  [HARNESS_CLAUDE]: Object.freeze({
    id: HARNESS_CLAUDE,
    command: "claude",
    defaultShimDir: "~/.claude-profiles/bin",
    deferredSyncFile: ".claude.json",
    defaultSubtitleKey: "subscription.defaultSubtitle",
    removeConfirmKey: "subscription.removeConfirm",
    signInArgs: Object.freeze(["auth", "login"]),
    signInNoBrowserFlag: null,
    refreshIdentityOnSignInPoll: false,
  }),
  [HARNESS_ANTIGRAVITY]: Object.freeze({
    id: HARNESS_ANTIGRAVITY,
    command: "agy",
    defaultShimDir: "~/.gemini/agy-profiles/bin",
    deferredSyncFile: "settings.json",
    defaultSubtitleKey: "subscription.defaultSubtitleAntigravity",
    removeConfirmKey: "subscription.removeConfirmAntigravity",
    signInArgs: Object.freeze(["login"]),
    signInNoBrowserFlag: "--no-browser",
    refreshIdentityOnSignInPoll: true,
  }),
});

export function harnessMeta(harnessId) {
  const key = String(harnessId || DEFAULT_HARNESS);
  return Object.hasOwn(HARNESS_META, key) ? HARNESS_META[key] : HARNESS_META[DEFAULT_HARNESS];
}

export function harnessCommandName(harnessId) {
  return harnessMeta(harnessId).command;
}

export function defaultShimDirForHarness(harnessId) {
  return harnessMeta(harnessId).defaultShimDir;
}
export const REPO_SLUG = "giovannizhu/herdr-works";
// The herdr-accounts release this mod build expects. One-click Install fetches
// the release tagged `account-manager-v<EXPECTED_CLI_VERSION>`, and builds from
// source carry this version; an older semver engine offers Update.
export const EXPECTED_CLI_VERSION = "0.1.0";
export const RELEASE_TAG_PREFIX = "account-manager-v";
const INSTALL_SCRIPT_URL = `https://raw.githubusercontent.com/${REPO_SLUG}/main/account-manager/install.sh`;
// Manual fallbacks that work from any directory (no checkout needed).
export const INSTALL_COMMAND = `curl -fsSL ${INSTALL_SCRIPT_URL} | sh`;
export const REMOTE_INSTALL_COMMAND = `curl -fsSL ${INSTALL_SCRIPT_URL} | sh -s -- --cli-only`;

export const EXIT_CODES = Object.freeze({
  OK: 0,
  ERROR: 1,
  INVALID: 2,
  NOT_SIGNED_IN: 3,
  RATE_LIMITED: 4,
  ROUTING_UNHEALTHY: 5,
  POINTER_UNRESOLVED: 6,
  KEY_UNAVAILABLE: 10,
});

export const PROFILE_NAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;
export const RESERVED_PROFILE_NAMES = Object.freeze(new Set(["default", "selected", "bin"]));

const TIMEOUT_RE = /took longer than|was stopped|timed? ?out|etimedout/i;
const UNREACHABLE_RE = /unreachable|not connected|offline|connection refused|disconnected/i;

export function validateProfileName(raw) {
  const name = String(raw ?? "").trim();
  if (!name) {
    return { ok: false, code: "invalid_profile_name", message: msg("profile.nameEmpty") };
  }
  if (!PROFILE_NAME_RE.test(name)) {
    return {
      ok: false,
      code: "invalid_profile_name",
      message: msg("profile.nameInvalid"),
    };
  }
  if (RESERVED_PROFILE_NAMES.has(name.toLowerCase())) {
    return {
      ok: false,
      code: "invalid_profile_name",
      message: msg("profile.nameReserved", { name }),
    };
  }
  return { ok: true, name };
}

export function executables(props, homeDir, machine = null) {
  if (typeof props?.executable === "string" && props.executable.trim().length > 0) {
    return [props.executable.trim()];
  }
  if (typeof machine === "string" && machine.length > 0) {
    return ["herdr-accounts", "~/.local/bin/herdr-accounts"];
  }
  if (typeof homeDir === "string" && homeDir.trim().length > 0) {
    const cleanHome = homeDir.trim().replace(/\/+$/, "");
    return ["herdr-accounts", `${cleanHome}/.local/bin/herdr-accounts`];
  }
  return ["herdr-accounts"];
}

// Runs `herdr-accounts` using the first candidate that starts.
// - Timeouts return `{ timedOut: true, executable, error }` immediately without
//   retrying alternate candidates or misreporting CLI-missing.
// - Remote Machine connectivity failures return `{ unreachable: true, error }`.
// - Only when no candidate can be started does this return `{ missing: true, error }`.
export async function runAccountsCli(exec, candidates, args, options = {}) {
  const list = Array.isArray(candidates) && candidates.length > 0 ? candidates : ["herdr-accounts"];
  const isRemote = typeof options?.on === "string" && options.on.length > 0;
  let lastError = null;

  for (const cmd of list) {
    try {
      let res;
      if (isRemote && cmd.startsWith("~/")) {
        const suffix = cmd.slice(2);
        res = await exec(
          "sh",
          ["-c", `if [ -x "$HOME/${suffix}" ]; then exec "$HOME/${suffix}" "$@"; else exit 127; fi`, "herdr-accounts", ...args],
          options,
        );
        if (res && res.code === 127 && !String(res.stdout ?? "").trim()) {
          lastError = `cannot run ${cmd}: not found`;
          continue;
        }
      } else {
        res = await exec(cmd, args, options);
      }
      return { ...res, executable: cmd };
    } catch (err) {
      const msg = String(err?.message ?? err);
      lastError = msg;
      if (TIMEOUT_RE.test(msg)) {
        return { timedOut: true, executable: cmd, error: msg };
      }
      if (isRemote && UNREACHABLE_RE.test(msg)) {
        return { unreachable: true, error: msg };
      }
    }
  }
  return { missing: true, error: lastError };
}

// --- Argv builders ------------------------------------------------------------

export function statusArgs(harness = null, { refreshIdentity = false } = {}) {
  const args = ["status"];
  if (harness) args.push("--harness", String(harness));
  if (refreshIdentity) args.push("--refresh-identity");
  args.push("--json");
  return args;
}

// sources (e.g. ["anthropic-oauth", "none"]) keeps only Accounts read from
// those Quota Snapshot sources, so a slow source never delays the others.
export function quotaArgs({ harness = null, account = null, sources = null } = {}) {
  const args = ["quota"];
  if (harness) args.push("--harness", String(harness));
  args.push(account ? String(account) : "--all");
  if (Array.isArray(sources) && sources.length > 0) args.push("--source", sources.join(","));
  args.push("--json");
  return args;
}

export function createArgs(name, harness = DEFAULT_HARNESS) {
  return ["create", "--harness", harness || DEFAULT_HARNESS, String(name), "--json"];
}

export function syncArgs({ harness = DEFAULT_HARNESS, account = null } = {}) {
  const h = harness || DEFAULT_HARNESS;
  return account ? ["sync", "--harness", h, String(account), "--json"] : ["sync", "--harness", h, "--all", "--json"];
}

export function useArgs(target, harness = DEFAULT_HARNESS) {
  return ["use", "--harness", harness || DEFAULT_HARNESS, String(target), "--json"];
}

// F6 safety invariant: the mod NEVER passes --force to `herdr-accounts remove`.
export function removeArgs(name, { harness = DEFAULT_HARNESS, keepKeychain = false } = {}) {
  const args = ["remove", "--harness", harness || DEFAULT_HARNESS, String(name), "--yes"];
  if (keepKeychain === true) args.push("--keep-keychain");
  args.push("--json");
  return args;
}

export function routingShimArgs(action, harness = DEFAULT_HARNESS) {
  if (action !== "install" && action !== "uninstall" && action !== "status") {
    throw new Error(`Unsupported shim action: ${String(action)}`);
  }
  return ["routing", "shim", action, "--harness", harness || DEFAULT_HARNESS, "--json"];
}

// `routing hook` manages the opt-in Shell Hook block in the shell startup file
// (ADR 0003 amendment). `shell` pins the file to the shell Routing Health
// probed; empty lets the engine use $SHELL.
export function routingHookArgs(action, harness = DEFAULT_HARNESS, shell = "") {
  if (action !== "install" && action !== "uninstall" && action !== "status") {
    throw new Error(`Unsupported hook action: ${String(action)}`);
  }
  const args = ["routing", "hook", action, "--harness", harness || DEFAULT_HARNESS];
  const sh = String(shell || "").toLowerCase();
  if (sh === "bash" || sh === "zsh" || sh === "fish") args.push("--shell", sh);
  args.push("--json");
  return args;
}

// `native restore` runs Magpie's restore of the native settings.
export function nativeRestoreArgs(harness = DEFAULT_HARNESS) {
  return ["native", "restore", "--harness", harness || DEFAULT_HARNESS, "--json"];
}

export function shellInitEvalCommand(shell = "", harness = "") {
  const h = typeof harness === "string" ? harness.trim() : "";
  const harnessFlag = h ? ` --harness ${h}` : "";
  if (String(shell).toLowerCase() === "fish") {
    return `herdr-accounts routing shell-init${harnessFlag} --shell fish | source`;
  }
  return `eval "$(herdr-accounts routing shell-init${harnessFlag})"`;
}

// --- JSON parsers -------------------------------------------------------------

export function parseJsonStdout(outcome) {
  const raw = typeof outcome?.stdout === "string" ? outcome.stdout.trim() : "";
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

export function parseErrorEnvelope(outcome) {
  const doc = parseJsonStdout(outcome);
  if (doc && doc.error && typeof doc.error === "object") {
    return {
      code: String(doc.error.code || "error"),
      message: doc.error.message ? String(doc.error.message) : msg("error.cliCommandFailed"),
      exitCode: Number.isInteger(doc.error.exitCode) ? doc.error.exitCode : Number(outcome?.code ?? EXIT_CODES.ERROR),
    };
  }
  return null;
}

export function classifyTransportFailure(outcome, fallbackTitle) {
  if (!outcome || typeof outcome !== "object") {
    return {
      kind: "error",
      error: {
        code: "internal",
        message: msg("error.noResult", { title: fallbackTitle ?? "" }),
        exitCode: EXIT_CODES.ERROR,
      },
    };
  }
  if (outcome.missing) {
    return {
      kind: "missing",
      error: {
        code: "cli_missing",
        message: msg("error.cliMissing"),
        exitCode: EXIT_CODES.ERROR,
      },
    };
  }
  if (outcome.timedOut) {
    return {
      kind: "timed_out",
      error: {
        code: "timed_out",
        message: msg("error.timedOut"),
        exitCode: EXIT_CODES.ERROR,
      },
    };
  }
  if (outcome.unreachable) {
    return {
      kind: "unreachable",
      error: {
        code: "machine_unreachable",
        message: msg("error.unreachable"),
        exitCode: EXIT_CODES.ERROR,
      },
    };
  }
  return null;
}

export function fallbackCliError(outcome, fallbackTitle) {
  const env = parseErrorEnvelope(outcome);
  if (env) return env;
  const text = String(outcome?.stderr || outcome?.stdout || "").trim();
  return {
    code: "internal",
    message: text || msg("error.withExitCode", { title: fallbackTitle ?? "", code: outcome?.code ?? 1 }),
    exitCode: Number(outcome?.code ?? EXIT_CODES.ERROR),
  };
}

function sanitizeCapabilities(raw) {
  return {
    canSetDefault: Boolean(raw?.canSetDefault),
    canLaunchTab: Boolean(raw?.canLaunchTab),
    canSignIn: Boolean(raw?.canSignIn),
    canSync: Boolean(raw?.canSync),
    canRemove: Boolean(raw?.canRemove),
    canProbeQuota: Boolean(raw?.canProbeQuota),
  };
}

function sanitizeLiveSessions(raw) {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((s) => s && typeof s === "object")
    .map((s) => ({
      pid: Number(s.pid) || 0,
      sessionId: String(s.sessionId ?? ""),
      cwd: String(s.cwd ?? ""),
    }));
}

function sanitizeRouting(raw) {
  const commandType = String(raw?.commandType || raw?.claudeCommandType || "");
  return {
    mode: String(raw?.mode || "explicit-only"),
    healthy: raw?.healthy !== false,
    shell: String(raw?.shell || ""),
    shellHookDetected: Boolean(raw?.shellHookDetected),
    // Whether a fresh login shell ends up with the hook's Harness function;
    // absent on engines that predate the probe fields.
    shellHookActive: Boolean(raw?.shellHookActive),
    shellProbed: Boolean(raw?.shellProbed),
    claudeCommandType: String(raw?.claudeCommandType || ""),
    commandType,
    shellHookNeedsUpgrade: Boolean(raw?.shellHookNeedsUpgrade),
    shimInstalled: Boolean(raw?.shimInstalled),
    shimPath: String(raw?.shimPath || ""),
    resolvedCommand: String(raw?.resolvedCommand || ""),
    warningCode: raw?.warningCode ? String(raw.warningCode) : null,
    warningDetail: raw?.warningDetail ? String(raw.warningDetail) : null,
  };
}

// `nativeOverride.restore` when Magpie's own command can restore the native settings.
export const NATIVE_RESTORE_MAGPIE = "magpie";

// Routing keys in the Default Account's native settings.json (names only).
// null when absent, from an engine that predates it, or with no keys; only
// the Default Account carries one (see sanitizeAccount).
function sanitizeNativeOverride(raw) {
  if (!raw || typeof raw !== "object" || !Array.isArray(raw.keys)) return null;
  const keys = raw.keys.filter((k) => typeof k === "string" && k).map(String);
  if (keys.length === 0) return null;
  return {
    settingsFile: String(raw.settingsFile || ""),
    keys,
    restore: raw.restore === NATIVE_RESTORE_MAGPIE ? NATIVE_RESTORE_MAGPIE : "",
  };
}

function sanitizeAccount(raw) {
  return {
    id: String(raw?.id || ""),
    kind: accountKind(raw),
    label: String(raw?.label || ""),
    isDefault: Boolean(raw?.isDefault),
    status: String(raw?.status || "needs_auth"),
    configDir: String(raw?.configDir || ""),
    loggedIn: Boolean(raw?.loggedIn),
    credentialSource: String(raw?.credentialSource || ""),
    email: String(raw?.email || ""),
    org: String(raw?.org || ""),
    plan: String(raw?.plan || ""),
    identitySubtitle: String(raw?.identitySubtitle || ""),
    syncState: String(raw?.syncState || ""),
    capabilities: sanitizeCapabilities(raw?.capabilities),
    liveSessions: sanitizeLiveSessions(raw?.liveSessions),
    lastLaunchedAt: String(raw?.lastLaunchedAt || ""),
    magpie: sanitizeMagpieLink(raw?.magpie),
    nativeOverride: raw?.isDefault ? sanitizeNativeOverride(raw?.nativeOverride) : null,
    duplicateOf: Array.isArray(raw?.duplicateOf) ? raw.duplicateOf.filter(Boolean).map(String) : [],
    warningCode: raw?.warningCode ? String(raw.warningCode) : "",
    warningDetail: raw?.warningDetail ? String(raw.warningDetail) : "",
    ...(raw?.endpoint ? { endpoint: sanitizeEndpoint(raw.endpoint) } : {}),
  };
}

// A non-empty Active Pointer that names no launchable Account is "unresolved":
// routed launches refuse (exit 6) and no Account is active. Status from an
// older herdr-accounts without activePointer reads as resolved.
function sanitizeActivePointer(raw) {
  const unresolved = raw?.state === "unresolved";
  return {
    state: unresolved ? "unresolved" : "ok",
    value: String(raw?.value || (unresolved ? "" : "default")),
    detail: unresolved ? String(raw?.detail || "") : "",
  };
}

function sanitizeCompatibility(raw) {
  if (!raw || typeof raw !== "object") return null;
  return {
    compatible: Boolean(raw.compatible),
    code: String(raw.code || ""),
    detail: String(raw.detail || ""),
  };
}

function sanitizeHarness(raw) {
  const id = String(raw?.id || DEFAULT_HARNESS);
  const activePointer = sanitizeActivePointer(raw?.activePointer);
  return {
    id,
    displayName: String(raw?.displayName || raw?.id || "Claude Code"),
    installed: Boolean(raw?.installed),
    binaryPath: String(raw?.binaryPath || ""),
    defaultHome: String(raw?.defaultHome || ""),
    profilesRoot: String(raw?.profilesRoot || ""),
    pointerPath: String(raw?.pointerPath || ""),
    activeAccount: activePointer.state === "unresolved" ? "" : String(raw?.activeAccount || "default"),
    activePointer,
    capabilities: {
      quota: Boolean(raw?.capabilities?.quota),
      shellInit: Boolean(raw?.capabilities?.shellInit),
      shim: Boolean(raw?.capabilities?.shim),
      loginPty: Boolean(raw?.capabilities?.loginPty),
      liveSessions: Boolean(raw?.capabilities?.liveSessions),
      magpieLinks: Boolean(raw?.capabilities?.magpieLinks),
      apiEndpoints:
        typeof raw?.capabilities?.apiEndpoints === "boolean"
          ? raw.capabilities.apiEndpoints
          : id === DEFAULT_HARNESS,
    },
    routing: sanitizeRouting(raw?.routing),
    accounts: Array.isArray(raw?.accounts) ? raw.accounts.map(sanitizeAccount) : [],
    magpie: sanitizeMagpieMachine(raw?.magpie),
    compatibility: sanitizeCompatibility(raw?.compatibility),
    suggestion: sanitizeSuggestion(raw?.suggestion),
  };
}

export function parseStatusOutcome(outcome) {
  const transport = classifyTransportFailure(outcome, msg("error.title.status"));
  if (transport) return { ok: false, kind: transport.kind, status: null, error: transport.error };

  const doc = parseJsonStdout(outcome);
  if (outcome.code !== EXIT_CODES.OK || !doc || !doc.harnesses || typeof doc.harnesses !== "object") {
    return { ok: false, kind: "error", status: null, error: fallbackCliError(outcome, msg("error.title.status")) };
  }

  const harnesses = {};
  for (const [id, rawH] of Object.entries(doc.harnesses)) {
    if (rawH && typeof rawH === "object") {
      harnesses[id] = sanitizeHarness(rawH);
    }
  }
  return {
    ok: true,
    kind: "ok",
    status: {
      schemaVersion: Number(doc.schemaVersion) || 1,
      cliVersion: String(doc.cliVersion || ""),
      platform: String(doc.platform || ""),
      headless: typeof doc.headless === "boolean" ? doc.headless : null,
      harnesses,
    },
    error: null,
  };
}

function sanitizeQuotaAccount(raw) {
  return {
    id: String(raw?.id || ""),
    ...sanitizeReadingSource(raw),
    status: String(raw?.status || "error"),
    plan: String(raw?.plan || ""),
    windows: Array.isArray(raw?.windows)
      ? raw.windows
          .filter((w) => w && typeof w === "object")
          .map((w) => ({
            id: String(w.id ?? w.label ?? "quota"),
            label: String(w.label ?? w.id ?? "quota"),
            usedPct: Number(w.usedPct),
            resetsAt: typeof w.resetsAt === "number" && Number.isFinite(w.resetsAt) ? w.resetsAt : null,
            ...(w.group ? { group: String(w.group) } : {}),
          }))
      : [],
    retryAfterMs: typeof raw?.retryAfterMs === "number" && Number.isFinite(raw.retryAfterMs) ? raw.retryAfterMs : null,
    errorCode: raw?.errorCode ? String(raw.errorCode) : null,
  };
}

export function parseQuotaOutcome(outcome) {
  const transport = classifyTransportFailure(outcome, msg("error.title.quota"));
  if (transport) return { ok: false, kind: transport.kind, quota: null, error: transport.error };

  const doc = parseJsonStdout(outcome);
  // Single-account not_signed_in (exit 3) and HTTP 429 (exit 4) still emit a valid QuotaEnvelope.
  const validExit =
    outcome.code === EXIT_CODES.OK ||
    outcome.code === EXIT_CODES.NOT_SIGNED_IN ||
    outcome.code === EXIT_CODES.RATE_LIMITED;
  if (!validExit || !doc || !doc.harnesses || typeof doc.harnesses !== "object") {
    return { ok: false, kind: "error", quota: null, error: fallbackCliError(outcome, msg("error.title.quota")) };
  }

  const harnesses = {};
  for (const [id, rawH] of Object.entries(doc.harnesses)) {
    if (rawH && typeof rawH === "object") {
      harnesses[id] = {
        accounts: Array.isArray(rawH.accounts) ? rawH.accounts.map(sanitizeQuotaAccount) : [],
        suggestion: sanitizeSuggestion(rawH.suggestion),
      };
    }
  }
  return {
    ok: true,
    kind: "ok",
    quota: {
      schemaVersion: Number(doc.schemaVersion) || 1,
      fetchedAt: Number(doc.fetchedAt) || 0,
      harnesses,
    },
    error: null,
  };
}

function sanitizeSyncResult(raw) {
  return {
    account: String(raw?.account || ""),
    linked: Array.isArray(raw?.linked) ? raw.linked.map(String) : [],
    unshared: Array.isArray(raw?.unshared) ? raw.unshared.map(String) : [],
    overwritten: Array.isArray(raw?.overwritten) ? raw.overwritten.map(String) : [],
    deferred: String(raw?.deferred || ""),
  };
}

export function parseCreateOutcome(outcome) {
  const transport = classifyTransportFailure(outcome, msg("error.title.create"));
  if (transport) return { ok: false, kind: transport.kind, result: null, error: transport.error };

  const doc = parseJsonStdout(outcome);
  if (outcome.code !== EXIT_CODES.OK || !doc || typeof doc.account !== "string") {
    return { ok: false, kind: "error", result: null, error: fallbackCliError(outcome, msg("error.title.create")) };
  }
  return {
    ok: true,
    kind: "ok",
    result: {
      schemaVersion: Number(doc.schemaVersion) || 1,
      harness: String(doc.harness || DEFAULT_HARNESS),
      account: doc.account,
      configDir: String(doc.configDir || ""),
      sync: sanitizeSyncResult(doc.sync),
    },
    error: null,
  };
}

export function parseSyncOutcome(outcome) {
  const transport = classifyTransportFailure(outcome, msg("error.title.sync"));
  if (transport) return { ok: false, kind: transport.kind, results: [], error: transport.error };

  const doc = parseJsonStdout(outcome);
  if (outcome.code !== EXIT_CODES.OK || !doc) {
    return { ok: false, kind: "error", results: [], error: fallbackCliError(outcome, msg("error.title.sync")) };
  }
  if (Array.isArray(doc.results)) {
    return {
      ok: true,
      kind: "ok",
      results: doc.results.map(sanitizeSyncResult),
      error: null,
    };
  }
  if (typeof doc.account === "string") {
    return {
      ok: true,
      kind: "ok",
      results: [sanitizeSyncResult(doc)],
      error: null,
    };
  }
  return { ok: false, kind: "error", results: [], error: fallbackCliError(outcome, msg("error.title.sync")) };
}

export function parseUseOutcome(outcome) {
  const transport = classifyTransportFailure(outcome, msg("error.title.use"));
  if (transport) return { ok: false, kind: transport.kind, result: null, error: transport.error };

  const doc = parseJsonStdout(outcome);
  if (outcome.code !== EXIT_CODES.OK || !doc || typeof doc.activeAccount !== "string") {
    return { ok: false, kind: "error", result: null, error: fallbackCliError(outcome, msg("error.title.use")) };
  }
  return {
    ok: true,
    kind: "ok",
    result: {
      schemaVersion: Number(doc.schemaVersion) || 1,
      harness: String(doc.harness || DEFAULT_HARNESS),
      activeAccount: doc.activeAccount,
      pointerPath: String(doc.pointerPath || ""),
      created: Boolean(doc.created),
    },
    error: null,
  };
}

export function parseRemoveOutcome(outcome) {
  const transport = classifyTransportFailure(outcome, msg("error.title.remove"));
  if (transport) return { ok: false, kind: transport.kind, result: null, error: transport.error };

  const doc = parseJsonStdout(outcome);
  if (outcome.code !== EXIT_CODES.OK || !doc || typeof doc.removed !== "string") {
    return { ok: false, kind: "error", result: null, error: fallbackCliError(outcome, msg("error.title.remove")) };
  }
  return {
    ok: true,
    kind: "ok",
    result: {
      schemaVersion: Number(doc.schemaVersion) || 1,
      harness: String(doc.harness || DEFAULT_HARNESS),
      removed: doc.removed,
      pointerCleared: Boolean(doc.pointerCleared),
      keychainDeleted: Boolean(doc.keychainDeleted),
      secretDeleted: Boolean(doc.secretDeleted ?? doc.keychainDeleted),
    },
    error: null,
  };
}

export function parseShimOutcome(outcome) {
  const transport = classifyTransportFailure(outcome, msg("error.title.shim"));
  if (transport) return { ok: false, kind: transport.kind, result: null, error: transport.error };

  const doc = parseJsonStdout(outcome);
  if (outcome.code !== EXIT_CODES.OK || !doc || typeof doc.action !== "string") {
    return { ok: false, kind: "error", result: null, error: fallbackCliError(outcome, msg("error.title.shim")) };
  }
  return {
    ok: true,
    kind: "ok",
    result: {
      schemaVersion: Number(doc.schemaVersion) || 1,
      harness: String(doc.harness || DEFAULT_HARNESS),
      action: doc.action,
      installed: Boolean(doc.installed),
      managed: Boolean(doc.managed),
      removed: Boolean(doc.removed),
      shimDir: String(doc.shimDir || ""),
      shimPath: String(doc.shimPath || ""),
      precedesInPath: Boolean(doc.precedesInPath),
      resolvedCommand: String(doc.resolvedCommand || ""),
      realBinaryPath: String(doc.realBinaryPath || ""),
      pathExportHint: String(doc.pathExportHint || ""),
    },
    error: null,
  };
}

// `endpoint create|edit|set-key --json`. The result never holds a key.
export function parseEndpointOutcome(outcome) {
  const transport = classifyTransportFailure(outcome, msg("error.title.endpoint"));
  if (transport) return { ok: false, kind: transport.kind, result: null, error: transport.error };

  const doc = parseJsonStdout(outcome);
  if (outcome.code !== EXIT_CODES.OK || !doc || typeof doc.account !== "string") {
    return { ok: false, kind: "error", result: null, error: fallbackCliError(outcome, msg("error.title.endpoint")) };
  }
  return {
    ok: true,
    kind: "ok",
    result: {
      account: doc.account,
      created: Boolean(doc.created),
      keyReplaced: Boolean(doc.keyReplaced),
      endpoint: sanitizeEndpoint(doc.endpoint),
    },
    error: null,
  };
}

// `routing hook --json`. An engine that predates the subcommand answers
// unknown_command, which the Routing tab treats as "not supported".
export function parseHookOutcome(outcome) {
  const transport = classifyTransportFailure(outcome, msg("error.title.hook"));
  if (transport) return { ok: false, kind: transport.kind, result: null, error: transport.error };

  const doc = parseJsonStdout(outcome);
  if (outcome.code !== EXIT_CODES.OK || !doc || typeof doc.state !== "string") {
    const envelope = parseErrorEnvelope(outcome);
    const kind = envelope?.code === "unknown_command" ? "unsupported" : "error";
    return { ok: false, kind, result: null, error: fallbackCliError(outcome, msg("error.title.hook")) };
  }
  return {
    ok: true,
    kind: "ok",
    result: {
      harness: String(doc.harness || DEFAULT_HARNESS),
      action: String(doc.action || ""),
      shell: String(doc.shell || ""),
      state: doc.state === "installed" || doc.state === "manual" ? doc.state : "absent",
      file: String(doc.file || ""),
      block: String(doc.block || "").replace(/\n+$/, ""),
      changed: Boolean(doc.changed),
      needsUpgrade: Boolean(doc.needsUpgrade),
      backupPath: String(doc.backupPath || ""),
      manualFile: String(doc.manualFile || ""),
      hint: String(doc.hint || ""),
    },
  };
}

// `native restore --json`. The result never holds a settings value.
export function parseNativeRestoreOutcome(outcome) {
  const transport = classifyTransportFailure(outcome, msg("error.title.nativeRestore"));
  if (transport) return { ok: false, kind: transport.kind, result: null, error: transport.error };

  const doc = parseJsonStdout(outcome);
  if (outcome.code !== EXIT_CODES.OK || !doc || typeof doc.restoredBy !== "string") {
    return { ok: false, kind: "error", result: null, error: fallbackCliError(outcome, msg("error.title.nativeRestore")) };
  }
  return {
    ok: true,
    kind: "ok",
    result: { restoredBy: doc.restoredBy, nativeOverride: sanitizeNativeOverride(doc.nativeOverride) },
    error: null,
  };
}
