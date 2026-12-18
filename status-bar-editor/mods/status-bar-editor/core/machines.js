// GPUI-free Multi-Machine model: merges herdr.machines() + `hc machine ls --json`,
// filters temporary machines, resolves default active-space machine, and sanitizes host slugs.

export const LOCAL_MACHINE_ID = "__local__";
export const LOCAL_MACHINE_LABEL = "This computer";

const SAFE_SLUG_DIRECT_RE = /^[a-z0-9][a-z0-9_-]{0,47}$/;

/**
 * Deterministic 32-bit FNV-1a hex hash (pure JS, no node:crypto dependency).
 */
function fnv1aHex(input) {
  let hash = 0x811c9dc5;
  const s = String(input);
  for (let i = 0; i < s.length; i += 1) {
    hash ^= s.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

export function isLocalMachine(id) {
  return id === null || id === undefined || id === "" || id === LOCAL_MACHINE_ID;
}

export function normalizeMachineId(id) {
  if (isLocalMachine(id)) return null;
  const trimmed = String(id).trim();
  return !trimmed || trimmed === LOCAL_MACHINE_ID ? null : trimmed;
}

/**
 * Deterministic filesystem-safe directory slug for `hosts/<slug>/`.
 * Rejects path traversal (`..`), slashes, control characters, and hashes long/tricky names cleanly.
 * Returns null for Local machine.
 */
export function sanitizeHostSlug(machineId) {
  const normalized = normalizeMachineId(machineId);
  if (!normalized) return null;

  if (SAFE_SLUG_DIRECT_RE.test(normalized) && !normalized.includes("..")) {
    return normalized;
  }

  const hash = fnv1aHex(normalized);
  // Strip ASCII control characters, path separators, traversal dots, and unsafe chars
  const cleaned = normalized
    .toLowerCase()
    .replace(/[\x00-\x1f\x7f]/g, "-")
    .replace(/\.\.+/g, "-")
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32)
    .replace(/-+$/, "");

  const prefix = cleaned && /^[a-z0-9]/.test(cleaned) ? cleaned : (cleaned ? `h-${cleaned}` : "host");
  return `${prefix}-${hash}`;
}

export function machineBackupSlug(id) {
  return sanitizeHostSlug(id);
}

function normalizeHcState(rawState) {
  if (rawState === "connected") return "connected";
  if (rawState === "needs_login") return "needs_login";
  if (rawState === "loading") return "loading";
  return "unreachable";
}

function normalizeLiveLayout(layout) {
  if (layout === "ready") return "connected";
  if (layout === "loading") return "loading";
  return "unreachable";
}

function resolveMergedState(liveEntry, hcEntry) {
  const liveState = liveEntry ? normalizeLiveLayout(liveEntry.layout) : null;
  const hcState = hcEntry ? normalizeHcState(hcEntry.state) : null;

  if (liveState === "connected") return "connected";
  if (hcState === "needs_login") return "needs_login";
  if (liveState === "loading") return "loading";
  if (hcState === "connected" && liveState !== "unreachable") return "connected";
  if (hcState === "loading") return "loading";
  return "unreachable";
}

function createLocalMachineDescriptor() {
  return {
    id: null,
    key: LOCAL_MACHINE_ID,
    label: LOCAL_MACHINE_LABEL,
    target: "",
    via: "",
    state: "connected",
    isLocal: true,
    isReady: true,
    why: "",
  };
}

/**
 * Merges `herdr.machines()` and `hc machine ls --json` into normalized descriptors.
 * Always filters out `temporary: true` machines and always puts Local ("This computer") first.
 */
export function mergeMachineList(liveMachines = [], hcMachines = []) {
  const liveArr = Array.isArray(liveMachines) ? liveMachines : [];
  const hcArr = Array.isArray(hcMachines)
    ? hcMachines
    : Array.isArray(hcMachines?.machines)
      ? hcMachines.machines
      : [];

  const temporaryNames = new Set();
  const hcByName = new Map();
  for (const m of hcArr) {
    const name = normalizeMachineId(m?.name);
    if (!name) continue;
    if (m?.temporary) {
      temporaryNames.add(name);
      continue;
    }
    hcByName.set(name, m);
  }

  const liveByName = new Map();
  for (const m of liveArr) {
    const name = normalizeMachineId(m?.name);
    if (!name || temporaryNames.has(name)) continue;
    liveByName.set(name, m);
  }

  const allNames = new Set([...hcByName.keys(), ...liveByName.keys()]);
  const remotes = [...allNames]
    .sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }))
    .map((name) => {
      const hcEntry = hcByName.get(name) || null;
      const liveEntry = liveByName.get(name) || null;
      const state = resolveMergedState(liveEntry, hcEntry);
      return {
        id: name,
        key: name,
        label: name,
        target: typeof hcEntry?.target === "string" ? hcEntry.target : "",
        via: typeof hcEntry?.via === "string" ? hcEntry.via : "",
        state,
        isLocal: false,
        isReady: state === "connected",
        why: typeof hcEntry?.why === "string" ? hcEntry.why : "",
      };
    });

  return [createLocalMachineDescriptor(), ...remotes];
}

/**
 * Picks the active space's machine if it exists in `machines`, otherwise Local (`null`).
 */
export function resolveDefaultMachine(spaces = [], machines = []) {
  const spaceList = Array.isArray(spaces) ? spaces : [];
  const activeSpace = spaceList.find((s) => s && s.active);
  const candidate = normalizeMachineId(activeSpace?.machine);
  if (!candidate) return null;
  const machineList = Array.isArray(machines) ? machines : [];
  const found = machineList.some((m) => m && !m.isLocal && normalizeMachineId(m.id) === candidate);
  return found ? candidate : null;
}

/**
 * Runtime-injectable machine lister (GPUI-free for node --test; wrapped by host-ports.js).
 */
export async function listMachinesWithRuntime(runtime = {}) {
  let liveMachines = [];
  try {
    const live = typeof runtime.machines === "function" ? runtime.machines() : [];
    if (Array.isArray(live)) liveMachines = live;
  } catch {
    liveMachines = [];
  }

  let hcMachines = [];
  try {
    if (typeof runtime.hc === "function") {
      const res = await runtime.hc(["machine", "ls", "--json"]);
      if (res && res.code === 0 && typeof res.stdout === "string" && res.stdout.trim()) {
        const parsed = JSON.parse(res.stdout);
        hcMachines = Array.isArray(parsed?.machines)
          ? parsed.machines
          : Array.isArray(parsed)
            ? parsed
            : [];
      }
    }
  } catch {
    hcMachines = [];
  }

  return mergeMachineList(liveMachines, hcMachines);
}
