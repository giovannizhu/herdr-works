// Account Restart: which Account the Session menu's "Restart agent" relaunches an agent under,
// what "Restart with account" offers, and the command line both type. Pure GPUI-free module.
//
// With an account manager on the Session's machine, a restart goes through its host executable's
// explicit per-Account launch (`<absolute path>/herdr-accounts run --harness <harness> <account>
// -- <resume args>`), so it never depends on where the Active Pointer points now. The Accounts
// come from asking that executable on the machine (cached per machine for a minute), else from the
// Account Bridge's shared state. With neither, a restart types the plain resume command as before;
// so does an agent started through a custom resume runner.
// A restart never falls back silently and never ends an agent it cannot relaunch: before ending
// it, the executable checks on the machine that the launch would proceed (`run --check`). When
// the session's own Account is gone, cannot be told, or is refused, the menu explains it and lets
// the user choose.

import { DEFAULT_ACCOUNT_ID, machineAccounts } from "./account-bridge.js";
import { ACCOUNT_RESTART_PROGRAMS } from "./dock-menu.js";
import { shellCommandLine } from "./session-menu.js";

// Harnesses an account manager launches per Account (its `--harness` selector values).
export const ACCOUNT_HARNESSES = ACCOUNT_RESTART_PROGRAMS;
const ACCOUNT_QUERY_TIMEOUT_MS = 10_000;
const ACCOUNT_CHECK_TIMEOUT_MS = 10_000;
// How long one machine's host query answers later Session menus (found or not). A stale list is
// harmless: every restart re-checks its Account on the machine before ending anything.
export const ACCOUNT_QUERY_TTL_MS = 60_000;

// $1 = harness id. Prints the executable's absolute path, then its status JSON. Exit 127 when
// the machine has no executable (a shell function or alias found by `command -v` does not count:
// the restart line is typed into the pane's shell, so it must name a file).
const ACCOUNT_QUERY_SCRIPT = [
  'b=$(command -v herdr-accounts 2>/dev/null) || b=""',
  'case "$b" in /*) ;; *) b="" ;; esac',
  'for c in "$HOME/.local/bin/herdr-accounts" /opt/homebrew/bin/herdr-accounts /usr/local/bin/herdr-accounts; do',
  '  [ -n "$b" ] && break',
  '  [ -x "$c" ] && b="$c"',
  'done',
  '[ -n "$b" ] || exit 127',
  'printf "%s\\n" "$b"',
  'exec "$b" status --harness "$1" --json',
].join("\n");

/**
 * The Accounts and Live Session owners in a host status report, in the Account Bridge's shape,
 * plus the engine's `profilesRoot` (where its isolated Accounts live), or null when unreadable.
 */
export function parseStatusAccounts(text, harnessId) {
  let doc = null;
  try {
    doc = JSON.parse(String(text ?? ""));
  } catch {
    return null;
  }
  const harness = doc?.harnesses?.[harnessId];
  if (!harness || !Array.isArray(harness.accounts)) return null;
  const state = {
    byMachine: {
      local: {
        harnesses: {
          [harnessId]: {
            accounts: harness.accounts,
            liveSessions: harness.accounts.flatMap((a) =>
              (Array.isArray(a?.liveSessions) ? a.liveSessions : []).map((s) => ({ pid: s?.pid, accountId: a?.id })),
            ),
          },
        },
      },
    },
  };
  const listed = machineAccounts(state, { machine: null, harnessId });
  if (!listed) return null;
  const root = typeof harness.profilesRoot === "string" ? harness.profilesRoot.trim() : "";
  return { ...listed, profilesRoot: root || null };
}

/**
 * Per-Machine memory of host queries, so opening a Session menu does not ask the machine every
 * time. `get(key, now)` returns the cached answer or undefined; `forget(key)` drops one.
 */
export function createAccountQueryCache({ ttlMs = ACCOUNT_QUERY_TTL_MS } = {}) {
  const entries = new Map();
  return {
    get(key, now = Date.now()) {
      const hit = entries.get(key);
      if (!hit) return undefined;
      if (now - hit.at >= ttlMs || hit.at - now > ttlMs) {
        entries.delete(key);
        return undefined;
      }
      return hit.value;
    },
    set(key, value, now = Date.now()) {
      entries.set(key, { at: now, value });
    },
    forget(key) {
      entries.delete(key);
    },
  };
}

const machineKeyOf = (machine) => (typeof machine === "string" && machine ? machine : "local");

async function queryHost({ exec, machine, harnessId }) {
  let res = null;
  try {
    res = await exec("sh", ["-c", ACCOUNT_QUERY_SCRIPT, "arbor-accounts", harnessId], {
      ...(machine ? { on: machine } : {}),
      timeout: ACCOUNT_QUERY_TIMEOUT_MS,
    });
  } catch {
    res = null;
  }
  const lines = res?.code === 0 ? String(res.stdout ?? "").split("\n") : [];
  const launcher = lines[0]?.trim() ?? "";
  if (!launcher.startsWith("/")) return { launcher: "", status: null };
  return { launcher, status: parseStatusAccounts(lines.slice(1).join("\n"), harnessId) };
}

/**
 * The account context of a live agent on `machine`, or null when no account manager runs there:
 * `{ launcher, harnessId, accounts (launchable only), unavailable, liveOwner, profilesRoot }`.
 * `launcher` is the executable's absolute path on that machine, or "" when the shared state shows
 * an account manager there but its executable was not found (a restart then explains that).
 * `liveOwner` is the Account the listed Live Sessions attribute `pid` to. `exec(cmd, args, opts)`
 * runs on the host; `cache` (createAccountQueryCache) answers repeated menus on one machine.
 */
export async function resolveAccountContext({
  state = null,
  machine = null,
  harnessId = null,
  pid = null,
  exec = null,
  cache = null,
  now = Date.now(),
} = {}) {
  if (!ACCOUNT_HARNESSES.includes(harnessId) || typeof exec !== "function") return null;
  const key = `${machineKeyOf(machine)}\u0000${harnessId}`;
  let host = cache?.get(key, now);
  if (host === undefined) {
    host = await queryHost({ exec, machine, harnessId });
    cache?.set(key, host, now);
  }
  const shared = machineAccounts(state, { machine, harnessId });
  // The engine's own report wins; the shared state proves an account manager runs there even
  // when its executable was not found.
  const listed = host.status ?? shared;
  if (!listed) return null;
  const owner =
    listed.liveSessions.find((s) => s.pid === Number(pid)) ?? shared?.liveSessions.find((s) => s.pid === Number(pid));
  return {
    launcher: host.launcher,
    harnessId,
    accounts: listed.accounts.filter((a) => a.launchable),
    // Accounts that exist but cannot launch now (a Link whose gateway is down, an endpoint
    // without its key): the session's own one is explained, never called vanished.
    unavailable: listed.accounts.filter((a) => !a.launchable).map((a) => ({ id: a.id, label: a.label })),
    liveOwner: owner?.accountId ?? null,
    profilesRoot: host.status?.profilesRoot ?? null,
  };
}

/** Forget a machine's cached host query (after a refused restart, so the next menu asks again). */
export function forgetAccountContext(cache, { machine = null, harnessId = null } = {}) {
  cache?.forget(`${machineKeyOf(machine)}\u0000${harnessId}`);
}

/**
 * Ask the host executable whether `accountId` would launch now, without launching anything:
 * `herdr-accounts run --harness <h> <id> --check --json` on the Session's machine.
 * Resolves `{ ok: true, verified: true }`, `{ ok: true, verified: false }` (an engine too old to
 * know `--check`: the Account's capability is all there is), or `{ ok: false, code, message }`
 * with the engine's refusal (or `check_failed` when it could not be asked).
 */
export async function checkAccountLaunch({ exec = null, machine = null, launcher = "", harnessId = null, accountId = null } = {}) {
  if (typeof exec !== "function" || !launcher) return { ok: false, code: "launcher_missing", message: "" };
  let res = null;
  try {
    res = await exec(launcher, ["run", "--harness", harnessId, accountId, "--check", "--json"], {
      ...(machine ? { on: machine } : {}),
      timeout: ACCOUNT_CHECK_TIMEOUT_MS,
    });
  } catch (err) {
    return { ok: false, code: "check_failed", message: String(err?.message ?? "") };
  }
  const code = Number(res?.code);
  let doc = null;
  try {
    doc = JSON.parse(String(res?.stdout ?? ""));
  } catch {
    doc = null;
  }
  if (code === 0) {
    if (doc?.launchable === false) return { ok: false, code: "not_launchable", message: "" };
    return { ok: true, verified: true };
  }
  const error = doc?.error && typeof doc.error === "object" ? doc.error : null;
  const message = String(error?.message ?? res?.stderr ?? "").trim();
  if ((error?.code ?? "invalid_argument") === "invalid_argument" && /--check|unknown flag/.test(message)) {
    return { ok: true, verified: false };
  }
  return { ok: false, code: String(error?.code || "check_failed"), message };
}

// Engine refusal codes Arbor names in its own words (catalog keys); any other code shows the
// engine's message.
const REFUSAL_REASON_KEYS = Object.freeze({
  launcher_missing: "accountRestart.reason.launcher",
  magpie_gateway_unreachable: "accountRestart.reason.gateway",
  magpie_preset_missing: "accountRestart.reason.magpieSetup",
  magpie_launch_settings_missing: "accountRestart.reason.magpieSetup",
  endpoint_secret_missing: "accountRestart.reason.apiKey",
  endpoint_key_env_missing: "accountRestart.reason.apiKey",
  account_not_found: "accountRestart.reason.notFound",
  custom_runner: "accountRestart.reason.customRunner",
});

/**
 * The localized note for a refused restart: "Can't restart under <account>: <reason>".
 * `refusal` is `{ accountLabel, code, message }`; `tr(key, params)` is Arbor's translator.
 */
export function accountRefusalNote(tr, refusal = {}) {
  const key = REFUSAL_REASON_KEYS[refusal?.code];
  const reason = key ? tr(key) : String(refusal?.message || "").trim() || tr("accountRestart.reason.unknown");
  return tr("accountRestart.note.refused", { account: refusal?.accountLabel || refusal?.accountId || "", reason });
}

/** True when `argv` starts the harness itself (not a custom runner wrapping it). */
export function startsHarness(argv, harnessId) {
  if (!Array.isArray(argv) || argv.length === 0) return false;
  return String(argv[0] ?? "").split("/").pop() === harnessId;
}

const trimSlashes = (p) => String(p ?? "").replace(/[\\/]+$/, "");

// The locator's owner counts only when it was found under the engine's own profiles root: an
// isolated profile under any other root is not that engine's Account, whatever its name.
function ownerUnderEngineRoot(resume, context) {
  if (!resume?.accountId) return false;
  if (resume.accountId === DEFAULT_ACCOUNT_ID || !resume.accountRoot || !context?.profilesRoot) return true;
  return trimSlashes(resume.accountRoot) === trimSlashes(context.profilesRoot);
}

/**
 * What "Restart agent" does: `{ mode: "plain" }` (no account manager: type the resume command),
 * `{ mode: "account", accountId, ownerId }` (relaunch under the session's own Account), or
 * `{ mode: "choose", reason: "missing" | "unavailable" | "unknown", ownerId }` (explain and let the
 * user choose; "unavailable" also carries `ownerLabel`: the Account exists but cannot launch now).
 * `resume.accountId` is the owner the session locator found (`resume.accountRoot` the profiles
 * root it was found under).
 */
export function planAccountRestart(resume, context) {
  if (!context) return { mode: "plain" };
  // A custom resume runner cannot go through the account manager: restart it as before.
  if (Array.isArray(resume?.argv) && !startsHarness(resume.argv, context.harnessId)) return { mode: "plain" };
  const ownerId = (ownerUnderEngineRoot(resume, context) ? resume.accountId : null) || context.liveOwner || null;
  if (!ownerId) return { mode: "choose", reason: "unknown", ownerId: null };
  if (!context.accounts.some((a) => a.id === ownerId)) {
    const unavailable = (context.unavailable ?? []).find((a) => a.id === ownerId);
    if (unavailable) return { mode: "choose", reason: "unavailable", ownerId, ownerLabel: unavailable.label || ownerId };
    return { mode: "choose", reason: "missing", ownerId };
  }
  return { mode: "account", accountId: ownerId, ownerId };
}

/**
 * The shell line relaunching `argv` (the agent's resume command) under `accountId`, or "" when
 * that Account is not launchable here or `argv` does not start the harness itself.
 */
export function accountRestartLine(context, accountId, argv) {
  if (!context || !context.accounts.some((a) => a.id === accountId)) return "";
  // An id the executable would read as a flag never reaches it.
  if (typeof accountId !== "string" || !accountId || accountId.startsWith("-")) return "";
  if (!context.launcher?.startsWith("/") || !startsHarness(argv, context.harnessId)) return "";
  return shellCommandLine([context.launcher, "run", "--harness", context.harnessId, accountId, "--", ...argv.slice(1)]);
}

/** True when the Session menu may offer Restart with account for this target (any origin). */
export function offersAccountRestart(target = {}) {
  const key = target?.program?.key ?? (typeof target?.program === "string" ? target.program : null);
  return ACCOUNT_HARNESSES.includes(key);
}

/** The label a menu shows for an Account: the Default Account through Arbor's catalog. */
export function accountMenuLabel(account, defaultLabel) {
  if (!account) return "";
  return account.isDefault || account.id === DEFAULT_ACCOUNT_ID ? defaultLabel : account.label || account.id;
}
