// GPUI-free dual-channel Workspace Accent override sync (ADR 0006).
// Last-write-wins `{ color, updatedAt }` records keyed by canonical identity travel across:
//   1. the local registry cache (`registry.json` `workspaceColors`, shared as `herdr-works.arbor.registry`),
//   2. each target host's sidecar (`~/.config/herdr-core/herdr-works-arbor.json`, `workspaceColors`),
//   3. Herdr's `settings.json` top-level `"herdr-works.arbor.workspaceColors"` (carried across devices by any settings sync tool).
// settings.json is edited with a compare-and-swap write that splices only that member,
// leaving every other byte of the file intact.

import {
  WORKSPACE_COLORS_SETTING_KEY,
  mergeColorOverrideMaps,
  normalizeColorOverrideMap,
  pickLatestOverride,
} from "./accent.js";
import { compareAndSwapText, createHostSidecar } from "./host-sidecar.js";


function skipWs(text, i) {
  while (i < text.length && /\s/.test(text[i])) i += 1;
  return i;
}

function skipString(text, i) {
  for (let j = i + 1; j < text.length; j += 1) {
    if (text[j] === "\\") j += 1;
    else if (text[j] === '"') return j + 1;
  }
  return -1;
}

function skipValue(text, i) {
  if (text[i] === '"') return skipString(text, i);
  if (text[i] === "{" || text[i] === "[") {
    let depth = 0;
    for (let j = i; j < text.length; j += 1) {
      const ch = text[j];
      if (ch === '"') {
        j = skipString(text, j) - 1;
        if (j < 0) return -1;
      } else if (ch === "{" || ch === "[") depth += 1;
      else if (ch === "}" || ch === "]") {
        depth -= 1;
        if (depth === 0) return j + 1;
      }
    }
    return -1;
  }
  let j = i;
  while (j < text.length && !/[\s,}\]]/.test(text[j])) j += 1;
  return j;
}

function scanTopLevelMembers(text) {
  let i = skipWs(text, 0);
  if (text[i] !== "{") return null;
  const open = i;
  const members = [];
  i = skipWs(text, i + 1);
  while (i < text.length) {
    if (text[i] === "}") return { open, close: i, members };
    if (text[i] !== '"') return null;
    const keyEnd = skipString(text, i);
    if (keyEnd < 0) return null;
    const key = JSON.parse(text.slice(i, keyEnd));
    const keyStart = i;
    i = skipWs(text, keyEnd);
    if (text[i] !== ":") return null;
    const valueStart = skipWs(text, i + 1);
    const valueEnd = skipValue(text, valueStart);
    if (valueEnd < 0) return null;
    members.push({ key, keyStart, valueStart, valueEnd });
    i = skipWs(text, valueEnd);
    if (text[i] === ",") i = skipWs(text, i + 1);
  }
  return null;
}

/**
 * Replace (or append) one top-level member of a JSON object document, keeping every
 * other byte unchanged. Returns null when `text` is not a JSON object.
 */
export function spliceTopLevelJsonMember(text, key, value) {
  const source = typeof text === "string" && text.trim() ? text : "{}\n";
  try {
    const parsed = JSON.parse(source);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  } catch {
    return null;
  }
  const scan = scanTopLevelMembers(source);
  if (!scan) return null;
  const first = scan.members[0];
  let indent = "  ";
  if (first) {
    const lineStart = source.lastIndexOf("\n", first.keyStart - 1) + 1;
    const lead = source.slice(lineStart, first.keyStart);
    if (/^[ \t]+$/.test(lead)) indent = lead;
  }
  const valueText = JSON.stringify(value, null, indent.length || 2).replace(/\n/g, `\n${indent}`);
  const existing = [...scan.members].reverse().find((m) => m.key === key);
  if (existing) {
    return source.slice(0, existing.valueStart) + valueText + source.slice(existing.valueEnd);
  }
  const member = `${JSON.stringify(key)}: ${valueText}`;
  const last = scan.members[scan.members.length - 1];
  if (last) {
    return `${source.slice(0, last.valueEnd)},\n${indent}${member}${source.slice(last.valueEnd)}`;
  }
  return `${source.slice(0, scan.open + 1)}\n${indent}${member}\n${source.slice(scan.close)}`;
}

function sameMap(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** Records of `source` that are strictly newer than (or missing from) `target`. */
function newerRecords(source, target, identities = null) {
  const out = {};
  for (const [identity, record] of Object.entries(source)) {
    if (identities && !identities.has(identity)) continue;
    const current = target[identity];
    if (!current || (!sameMap(current, record) && sameMap(pickLatestOverride(current, record), record))) {
      out[identity] = record;
    }
  }
  return out;
}

export function createAccentSync(host = {}, { registry, readOnly = false, sidecar = null } = {}) {
  const hostSidecar = sidecar ?? createHostSidecar(host);
  // machine ("" = local) -> { identity: record } awaiting a reachable host.
  const pendingSidecar = new Map();
  let pendingSettings = {};
  let connected = null; // Set of machine names (null = local) when known
  let chain = Promise.resolve();

  function settingsPath() {
    const root = String(host.appHome?.() ?? "").replace(/\/+$/, "");
    return root ? `${root}/settings.json` : "";
  }

  function isReachable(machine) {
    if (!machine) return true;
    return connected === null || connected.has(machine);
  }

  async function readSettingsColors() {
    const path = settingsPath();
    if (!path || !host.readTextFile) return {};
    const text = await host.readTextFile(path);
    if (!text) return {};
    try {
      return normalizeColorOverrideMap(JSON.parse(text)?.[WORKSPACE_COLORS_SETTING_KEY]);
    } catch {
      return {};
    }
  }

  async function writeSettingsColors(records) {
    const path = settingsPath();
    if (!path || !host.readTextFile || !host.writeTextFile) return false;
    return compareAndSwapText({
      read: () => host.readTextFile(path),
      next: (text) => {
        let current = {};
        try {
          current = text ? normalizeColorOverrideMap(JSON.parse(text)?.[WORKSPACE_COLORS_SETTING_KEY]) : {};
        } catch {
          return null; // never clobber a settings.json we cannot parse
        }
        const merged = mergeColorOverrideMaps(current, records);
        if (sameMap(current, merged)) return null;
        return spliceTopLevelJsonMember(text, WORKSPACE_COLORS_SETTING_KEY, merged);
      },
      write: async (next, expected) => {
        try {
          await host.writeTextFile(path, next, expected);
          return true;
        } catch {
          return false; // stale snapshot: re-read and retry
        }
      },
    });
  }

  async function writeSidecarColors(machine, records) {
    return hostSidecar.update(machine, (doc) => {
      const current = normalizeColorOverrideMap(doc.workspaceColors);
      const merged = mergeColorOverrideMaps(current, records);
      if (sameMap(current, merged)) return null;
      return { ...doc, version: doc.version ?? 1, workspaceColors: merged };
    });
  }

  function queueSidecar(machine, records) {
    const id = machine ?? "";
    pendingSidecar.set(id, mergeColorOverrideMaps(pendingSidecar.get(id), records));
  }

  async function drain({ localOnly = false } = {}) {
    if (Object.keys(pendingSettings).length > 0) {
      const batch = pendingSettings;
      pendingSettings = {};
      try {
        await writeSettingsColors(batch);
      } catch {
        pendingSettings = mergeColorOverrideMaps(batch, pendingSettings);
      }
    }
    for (const [id, records] of [...pendingSidecar.entries()]) {
      const machine = id || null;
      if (machine && (localOnly || !isReachable(machine))) continue;
      pendingSidecar.delete(id);
      try {
        await writeSidecarColors(machine, records);
      } catch {
        // Unreachable host: keep the records for the next reachable refresh.
        queueSidecar(machine, records);
      }
    }
  }

  function flush(opts = {}) {
    if (readOnly) return Promise.resolve();
    if (opts.localOnly) {
      // close(): never queue behind the in-flight chain (a remote CAS write can take
      // 3 x 5 s). Local channels only; remote records stay in the registry cache and the
      // next refresh writes them back to their host.
      return drain({ localOnly: true }).catch(() => {});
    }
    chain = chain.then(() => drain(opts)).catch(() => {});
    return chain;
  }

  /** A manual pick or `Auto` reset: fan the record out to settings.json and the target host. */
  function publish(identity, record, machine = null) {
    if (readOnly || !identity || !record) return Promise.resolve();
    pendingSettings = mergeColorOverrideMaps(pendingSettings, { [identity]: record });
    queueSidecar(machine, { [identity]: record });
    return flush();
  }

  function setConnectedMachines(machines) {
    connected = machines ? new Set(machines) : null;
  }

  /**
   * Pull settings.json and every reachable host sidecar into the registry cache (LWW),
   * then write back newer records: all of them to settings.json, and to each sidecar
   * only the identities its machine's Workspaces use. Resolves true when the cache changed.
   */
  async function refresh({ machines = [null], identitiesByMachine = new Map() } = {}) {
    if (readOnly || !registry) return false;
    const fromSettings = await readSettingsColors().catch(() => ({}));
    const sidecars = new Map();
    for (const machine of machines) {
      if (!isReachable(machine)) continue;
      try {
        const doc = await hostSidecar.read(machine);
        if (doc) sidecars.set(machine ?? "", normalizeColorOverrideMap(doc.workspaceColors));
      } catch {
        // unreachable: skip this round
      }
    }
    const changed = registry.mergeWorkspaceColors(
      mergeColorOverrideMaps(fromSettings, ...sidecars.values()),
    );
    const cache = registry.getWorkspaceColors();
    pendingSettings = mergeColorOverrideMaps(pendingSettings, newerRecords(cache, fromSettings));
    for (const [id, current] of sidecars.entries()) {
      const wanted = identitiesByMachine.get(id || null);
      const newer = newerRecords(cache, current, wanted ?? new Set());
      if (Object.keys(newer).length > 0) queueSidecar(id || null, newer);
    }
    await flush();
    return changed;
  }

  return { publish, flush, refresh, setConnectedMachines };
}
