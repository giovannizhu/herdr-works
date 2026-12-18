// Account Bridge: Arbor's optional, read-only view of the state an account manager mod
// publishes to `shared("herdr-works.account-manager.state")`. Pure GPUI-free module.
// Mirrored identically in arbor-pane, arbor-status, and arbor-sidebar (core/account-bridge.js).
//
// Arbor never depends on that state: every reader here returns null when it is absent, malformed,
// or stale, and the caller then behaves exactly as it did without it. Readers key only on generic
// fields (`label`, `isDefault`, `liveSessions[].accountId`), never on Account kind names, so a new
// kind needs no Arbor change.

export const ACCOUNT_STATE_KEY = "herdr-works.account-manager.state";

// A shared quota reading counts as fresh for one Account Usage TTL window (4 minutes).
export const ACCOUNT_STATE_FRESH_MS = 240_000;

// The Default Account's id in the shared state and in the host executable's commands.
export const DEFAULT_ACCOUNT_ID = "default";

function harnessOn(state, machine, harnessId) {
  if (!state || typeof state !== "object" || !harnessId) return null;
  const entry = state.byMachine?.[machine ?? "local"];
  const harness = entry?.harnesses?.[harnessId];
  return harness && typeof harness === "object" ? harness : null;
}

function accountsOf(harness) {
  return Array.isArray(harness?.accounts) ? harness.accounts.filter((a) => a && typeof a === "object") : [];
}

/**
 * The Account whose Live Session runs in a pane: `{ id, label, isDefault }`, or null.
 * `pids` are the pane terminal's foreground and own process ids. `ownerId` is the Account whose
 * private session registry holds the process, as Arbor's session locator found it; it covers a
 * session the shared state has not listed yet, but only when the shared state lists that Account.
 * The shared state's own Live Session wins. A Machine with only one Account shows nothing, since
 * there is nothing to tell apart; without any shared state only an isolated owner (never the
 * Default Account) is shown, by its id (the locator names one only beside the account manager's
 * `profile.json` ownership marker).
 * `defaultLabel` is Arbor's localized name for the Default Account.
 */
export function paneAccount(
  state,
  { machine = null, harnessId = null, pids = [], defaultLabel = "Default", ownerId = null } = {},
) {
  const harness = harnessOn(state, machine, harnessId);
  const owner = typeof ownerId === "string" && ownerId ? ownerId : null;
  if (!harness) {
    return owner && owner !== DEFAULT_ACCOUNT_ID ? { id: owner, label: owner, isDefault: false } : null;
  }
  const accounts = accountsOf(harness);
  if (accounts.length < 2) return null;
  const wanted = new Set(pids.filter((p) => Number.isInteger(p) && p > 0));
  const session = Array.isArray(harness.liveSessions)
    ? harness.liveSessions.find((s) => wanted.has(Number(s?.pid)))
    : null;
  const id = session ? String(session.accountId) : owner;
  if (!id) return null;
  // The shared state lists the machine's Accounts: an owner it does not list is not one of them.
  const acc = accounts.find((a) => String(a.id) === id);
  if (!acc) return null;
  const isDefault = Boolean(acc.isDefault);
  const label = isDefault ? defaultLabel : String(acc.label || id);
  return label ? { id, label, isDefault } : null;
}

/**
 * The Accounts the shared state lists for `harnessId` on `machine`:
 * `{ accounts: [{ id, label, isDefault, launchable }], liveSessions: [{ pid, accountId }] }`, or
 * null when it does not cover that machine and harness. `launchable` follows the Account's
 * `canLaunchTab` capability (assumed when the capability is absent).
 */
export function machineAccounts(state, { machine = null, harnessId = null } = {}) {
  const harness = harnessOn(state, machine, harnessId);
  if (!harness) return null;
  const accounts = accountsOf(harness)
    .filter((a) => a.id)
    .map((a) => ({
      id: String(a.id),
      label: String(a.label || a.id),
      isDefault: Boolean(a.isDefault),
      launchable: a.capabilities?.canLaunchTab !== false,
    }));
  const liveSessions = (Array.isArray(harness.liveSessions) ? harness.liveSessions : [])
    .filter((s) => Number.isInteger(Number(s?.pid)) && Number(s.pid) > 0 && s.accountId)
    .map((s) => ({ pid: Number(s.pid), accountId: String(s.accountId) }));
  return { accounts, liveSessions };
}

/**
 * A fresh Default Account quota reading for `machine` in Account Usage's provider shape
 * (`source: "account-manager"`), or null when absent, not ok, or older than
 * ACCOUNT_STATE_FRESH_MS.
 */
export function sharedDefaultUsage(state, { machine = null, harnessId = "claude", now = Date.now() } = {}) {
  const def = accountsOf(harnessOn(state, machine, harnessId)).find((a) => a.isDefault);
  const quota = def?.quota;
  if (!quota || quota.status !== "ok") return null;
  const fetchedAt = Number(quota.fetchedAt);
  if (!Number.isFinite(fetchedAt) || fetchedAt <= 0) return null;
  if (now - fetchedAt >= ACCOUNT_STATE_FRESH_MS || fetchedAt - now > ACCOUNT_STATE_FRESH_MS) return null;
  const windows = (Array.isArray(quota.windows) ? quota.windows : [])
    .filter((w) => w && Number.isFinite(Number(w.usedPct)))
    .map((w) => ({
      id: String(w.id ?? w.label ?? "quota"),
      label: String(w.label ?? w.id ?? "quota"),
      usedPct: Math.max(0, Math.min(100, Math.round(Number(w.usedPct)))),
      resetsAt: typeof w.resetsAt === "number" && Number.isFinite(w.resetsAt) ? w.resetsAt : null,
    }));
  if (windows.length === 0) return null;
  return {
    provider: harnessId,
    status: "ok",
    plan: quota.plan ? String(quota.plan) : null,
    windows,
    groups: null,
    error: null,
    fetchedAt,
    source: "account-manager",
  };
}
