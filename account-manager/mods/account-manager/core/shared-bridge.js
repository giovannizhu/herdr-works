// Sanitized, diff-only cross-mod state publisher for `shared("herdr-works.account-manager.state")`.
// Pure GPUI-free module (zero gpui-kit / gpui-base / herdr imports).

import { sanitizeReadingSource } from "./provider-quota.js";
import { accountKind } from "./cards.js";

export const SHARED_STATE_KEY = "herdr-works.account-manager.state";
export const LOCAL_MACHINE_KEY = "local";

export function machineKey(machine) {
  return typeof machine === "string" && machine.length > 0 ? machine : LOCAL_MACHINE_KEY;
}

function projectCapabilities(raw) {
  return {
    canSetDefault: Boolean(raw?.canSetDefault),
    canLaunchTab: Boolean(raw?.canLaunchTab),
    canSignIn: Boolean(raw?.canSignIn),
    canSync: Boolean(raw?.canSync),
    canRemove: Boolean(raw?.canRemove),
    canProbeQuota: Boolean(raw?.canProbeQuota),
  };
}

function projectWindows(list) {
  if (!Array.isArray(list)) return [];
  return list
    .filter((w) => w && typeof w === "object")
    .map((w) => ({
      id: String(w.id ?? w.label ?? "quota"),
      label: String(w.label ?? w.id ?? "quota"),
      usedPct: Number.isFinite(Number(w.usedPct)) ? Math.round(Number(w.usedPct)) : 0,
      resetsAt: typeof w.resetsAt === "number" && Number.isFinite(w.resetsAt) ? w.resetsAt : null,
      ...(w.group ? { group: String(w.group) } : {}),
    }));
}

function projectQuota(raw) {
  if (!raw || typeof raw !== "object") return null;
  const windows = Array.isArray(raw.windows) && raw.windows.length > 0
    ? projectWindows(raw.windows)
    : projectWindows(raw.lastValidWindows);
  const { source, provider, balance } = sanitizeReadingSource(raw);
  const lastBalance = raw.status === "ok" ? null : sanitizeReadingSource({ balance: raw.lastValidBalance }).balance;
  return {
    source,
    provider,
    balance: balance ?? lastBalance,
    status: String(raw.status || "unavailable"),
    plan: String(raw.plan || raw.lastValidPlan || ""),
    fetchedAt: typeof raw.fetchedAt === "number" && Number.isFinite(raw.fetchedAt) ? raw.fetchedAt : null,
    retryAfterMs: typeof raw.retryAfterMs === "number" && Number.isFinite(raw.retryAfterMs) ? raw.retryAfterMs : null,
    backoffUntil: typeof raw.backoffUntil === "number" && Number.isFinite(raw.backoffUntil) ? raw.backoffUntil : null,
    errorCode: raw.errorCode ? String(raw.errorCode) : null,
    windows,
  };
}

// Display label for any kind: the label status reports, else the Magpie Preset
// (status from builds before labels), else the id. Consumers key on this, never on kind names.
function accountLabel(acc) {
  if (acc.label) return String(acc.label);
  if (acc.isDefault) return "Default";
  return String(acc.magpie?.preset || acc.id || "");
}

// Live Sessions of every Account in one list, each naming its owner. The session
// folder stays out: consumers match a session by process id.
function projectLiveSessions(accounts) {
  const out = [];
  for (const acc of accounts) {
    if (!Array.isArray(acc?.liveSessions)) continue;
    for (const s of acc.liveSessions) {
      const pid = Number(s?.pid);
      if (!Number.isInteger(pid) || pid <= 0) continue;
      out.push({ pid, sessionId: String(s.sessionId ?? ""), accountId: String(acc.id || "") });
    }
  }
  return out;
}

function projectAccount(acc, quotaEntry) {
  return {
    id: String(acc.id || ""),
    kind: accountKind(acc),
    label: accountLabel(acc),
    isDefault: Boolean(acc.isDefault),
    status: String(acc.status || "needs_auth"),
    loggedIn: Boolean(acc.loggedIn),
    email: String(acc.email || ""),
    org: String(acc.org || ""),
    plan: String(acc.plan || quotaEntry?.plan || quotaEntry?.lastValidPlan || ""),
    identitySubtitle: String(acc.identitySubtitle || ""),
    capabilities: projectCapabilities(acc.capabilities),
    liveSessionCount: Array.isArray(acc.liveSessions) ? acc.liveSessions.length : 0,
    quota: projectQuota(quotaEntry),
  };
}

export function projectSharedState(state) {
  const byMachine = {};
  const map = state?.machinesState && typeof state.machinesState === "object" ? state.machinesState : {};

  for (const key of Object.keys(map).sort()) {
    const entry = map[key];
    const env = entry?.statusEnvelope;
    if (!env || !env.harnesses || typeof env.harnesses !== "object") continue;

    const harnesses = {};
    for (const hId of Object.keys(env.harnesses).sort()) {
      const h = env.harnesses[hId];
      if (!h || typeof h !== "object") continue;
      const quotaMap = entry.quotaByHarness?.[hId] ?? {};
      harnesses[hId] = {
        id: String(h.id || hId),
        displayName: String(h.displayName || hId),
        // A broken Active Pointer names no Account; never report it as Default.
        activeAccount: h.activePointer?.state === "unresolved" ? "" : String(h.activeAccount || "default"),
        routing: {
          mode: String(h.routing?.mode || "explicit-only"),
          healthy: h.routing?.healthy !== false,
          warningCode: h.routing?.warningCode ? String(h.routing.warningCode) : null,
        },
        accounts: Array.isArray(h.accounts)
          ? h.accounts.map((acc) => projectAccount(acc, quotaMap[acc.id] ?? null))
          : [],
        liveSessions: projectLiveSessions(Array.isArray(h.accounts) ? h.accounts : []),
      };
    }

    byMachine[key] = {
      machine: entry.machine ?? null,
      platform: String(env.platform || ""),
      updatedAt: typeof entry.lastStatusAt === "number" ? entry.lastStatusAt : 0,
      harnesses,
    };
  }

  return {
    schemaVersion: 1,
    selectedMachine: state?.selectedMachine ?? null,
    byMachine,
  };
}

export function createSharedBridge(host) {
  let lastSerialized = null;

  return {
    publish(state) {
      if (typeof host?.setShared !== "function") return false;
      const payload = projectSharedState(state);
      const serialized = JSON.stringify(payload);
      if (serialized === lastSerialized) return false;
      lastSerialized = serialized;
      host.setShared(SHARED_STATE_KEY, payload);
      return true;
    },
    reset() {
      lastSerialized = null;
    },
  };
}
