// Pure GPUI-free JSON persistence for Arbor under `${appHome()}/data/herdr-works/arbor/`.
// Zero gpui-kit / gpui-base / herdr / setTimeout dependencies; all I/O and scheduling arrive via host port.

import { normalizeAccentColor, normalizeColorOverrideMap } from "./accent.js";
import { DEFAULT_LOCALE, normalizeLocale } from "./i18n.js";
import { normalizePinList } from "./pin-store.js";
import { normalizeTodoMap } from "./session-todo.js";
import { CANOPY_SHARED_KEY } from "./canopy-schema.js";

export const ARBOR_DATA_SUBDIR = "data/herdr-works/arbor";

/**
 * The `localStorage` keys where Child Terminal folds persist: explicit collapses and expands for
 * Sessions (keyed by Session id) and for Split Panes (keyed by the pane's terminal address).
 * `legacy` holds the Session keys stored before Child Terminals were renamed; they are
 * read only as a fallback, so existing fold state survives the upgrade, and never written.
 */
export const CHILD_TERMINAL_FOLD_KEYS = Object.freeze({
  collapsed: "arbor.collapsedChildTerminals",
  expanded: "arbor.expandedChildTerminals",
  paneCollapsed: "arbor.collapsedPaneChildTerminals",
  paneExpanded: "arbor.expandedPaneChildTerminals",
  legacy: Object.freeze({
    collapsed: "arbor.collapsedSubAgents",
    expanded: "arbor.expandedSubAgents",
  }),
});

/** The `registry.json` field that held folded Sessions earlier; read once, never written. */
export const LEGACY_COLLAPSED_CHILD_TERMINALS_FIELD = "collapsedSubAgents";

export const SHARED_KEYS = Object.freeze({
  SETTINGS: "herdr-works.arbor.settings",
  CANOPY: CANOPY_SHARED_KEY,
  REGISTRY: "herdr-works.arbor.registry",
  PINS: "herdr-works.arbor.pins",
  HISTORY: "herdr-works.arbor.history",
  KNOWN_AGENTS: "herdr-works.arbor.knownAgents",
  DOCK_CONTEXT: "herdr-works.arbor.dockContext",
  MACHINE_HOMES: "herdr-works.arbor.machineHomes",
  REVEAL: "herdr-works.arbor.reveal",
  SYSTEM_NOTIFY_TEST_STATUS: "herdr-works.arbor.systemNotifyTestStatus",
  // `{ id, at }` while a sidebar menu popup is open: it holds the Session order (order-hold.js).
  MENU_OPEN: "herdr-works.arbor.menuOpen",
});

export const DEFAULT_ARBOR_SETTINGS = Object.freeze({
  locale: DEFAULT_LOCALE,
  showInbox: true,
  showDormantWorkspaces: true,
  systemNotifications: true,
  dockMode: "single-row",
  dockRecentLimit: 3,
  // Right zone of the Focus Dock: "tabs" (Dock Tabs, kept until closed) or "recent".
  dockRightZone: "tabs",
  defaultAgent: null,
});

export const DEFAULT_REGISTRY_DOC = Object.freeze({
  version: 1,
  workspaces: Object.freeze({}),
});

export function normalizeSettings(raw) {
  const src = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  const locale = normalizeLocale(src.locale);
  const dockMode =
    src.dockMode === "multi-row" || src.dockMode === "single-row"
      ? src.dockMode
      : DEFAULT_ARBOR_SETTINGS.dockMode;
  const dockRecentLimit =
    typeof src.dockRecentLimit === "number" && Number.isFinite(src.dockRecentLimit)
      ? Math.max(0, Math.min(8, Math.round(src.dockRecentLimit)))
      : DEFAULT_ARBOR_SETTINGS.dockRecentLimit;
  // Right zone is permanently locked to Dock Tabs ("tabs"); legacy persisted "recent" normalizes cleanly.
  const dockRightZone = "tabs";
  const defaultAgent =
    typeof src.defaultAgent === "string" && src.defaultAgent.trim()
      ? src.defaultAgent.trim()
      : null;

  return {
    locale,
    showInbox:
      typeof src.showInbox === "boolean" ? src.showInbox : DEFAULT_ARBOR_SETTINGS.showInbox,
    showDormantWorkspaces:
      typeof src.showDormantWorkspaces === "boolean"
        ? src.showDormantWorkspaces
        : DEFAULT_ARBOR_SETTINGS.showDormantWorkspaces,
    systemNotifications:
      typeof src.systemNotifications === "boolean"
        ? src.systemNotifications
        : DEFAULT_ARBOR_SETTINGS.systemNotifications,
    dockMode,
    dockRecentLimit,
    dockRightZone,
    defaultAgent,
    // Legacy Canopy settings (ADR 0019): the Canopy Store seeds its own file from this field once.
    // Arbor Settings passes it through verbatim, never edits or drops it, and never adds one.
    ...("canopy" in src ? { canopy: src.canopy } : {}),
  };
}

function normalizeStringList(raw) {
  if (!Array.isArray(raw)) return [];
  return [...new Set(raw.filter((s) => typeof s === "string" && s.trim()).map((s) => s.trim()))].sort();
}

function normalizeMachineList(raw) {
  if (!Array.isArray(raw)) return [];
  const hasLocal = raw.includes(null);
  const remotes = [
    ...new Set(raw.filter((m) => typeof m === "string" && m.trim()).map((m) => m.trim())),
  ].sort();
  return hasLocal ? [null, ...remotes] : remotes;
}

function normalizeDismissedDone(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out = {};
  for (const [key, val] of Object.entries(raw)) {
    if (typeof key === "string" && key.trim() && typeof val === "number" && Number.isFinite(val) && val >= 0) {
      out[key.trim()] = val;
    }
  }
  return out;
}

export function normalizeRegistryDoc(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { version: 1, workspaces: {} };
  }
  const workspacesRaw =
    raw.workspaces && typeof raw.workspaces === "object" && !Array.isArray(raw.workspaces)
      ? raw.workspaces
      : {};
  const workspaces = {};
  for (const [key, entry] of Object.entries(workspacesRaw)) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const folder = typeof entry.folder === "string" && entry.folder.trim() ? entry.folder.trim() : null;
    if (!folder) continue;
    const machine = typeof entry.machine === "string" && entry.machine.trim() ? entry.machine.trim() : null;
    const canonicalKey = typeof entry.key === "string" && entry.key.trim() ? entry.key.trim() : key;
    const lifecycle =
      entry.lifecycle === "active" || entry.lifecycle === "dormant" || entry.lifecycle === "archived"
        ? entry.lifecycle
        : "dormant";
    const worktrees = Array.isArray(entry.worktrees)
      ? [...new Set(entry.worktrees.filter((w) => typeof w === "string" && w.trim()))]
      : [];
    const archivedSpaceIds = Array.isArray(entry.archivedSpaceIds)
      ? [...new Set(entry.archivedSpaceIds.filter((id) => typeof id === "string" && id))]
      : [];
    const collapsed = Boolean(entry.collapsed);
    const collapsedBranches = normalizeStringList(entry.collapsedBranches);
    const accentColor = normalizeAccentColor(entry.accentColor);
    const accentIdentity =
      typeof entry.accentIdentity === "string" && entry.accentIdentity.trim()
        ? entry.accentIdentity.trim()
        : null;
    const isGit = Boolean(entry.isGit);
    workspaces[canonicalKey] = {
      key: canonicalKey,
      machine,
      folder,
      name: typeof entry.name === "string" && entry.name.trim() ? entry.name.trim() : folder.split("/").pop() || folder,
      worktrees,
      lifecycle,
      updateTime: Number.isFinite(entry.updateTime) ? entry.updateTime : 0,
      pinnedOrder: Number.isFinite(entry.pinnedOrder) ? entry.pinnedOrder : null,
      archivedAt: Number.isFinite(entry.archivedAt) ? entry.archivedAt : null,
      ...(isGit ? { isGit: true } : {}),
      ...(accentColor ? { accentColor } : {}),
      ...(accentIdentity ? { accentIdentity } : {}),
      ...(collapsed ? { collapsed: true } : {}),
      ...(collapsedBranches.length > 0 ? { collapsedBranches } : {}),
      ...(archivedSpaceIds.length > 0 ? { archivedSpaceIds } : {}),
    };
  }
  const collapsedGroups = normalizeStringList(raw.collapsedGroups);
  const collapsedMachines = normalizeMachineList(raw.collapsedMachines);
  // Sessions whose Child Terminals are folded; a registry written earlier stored them under
  // the legacy field, merged in here so the next write carries them under the new name only.
  const legacyCollapsed = raw[LEGACY_COLLAPSED_CHILD_TERMINALS_FIELD];
  const collapsedChildTerminals = normalizeStringList([
    ...(Array.isArray(raw.collapsedChildTerminals) ? raw.collapsedChildTerminals : []),
    ...(Array.isArray(legacyCollapsed) ? legacyCollapsed : []),
  ]);
  const dismissedDone = normalizeDismissedDone(raw.dismissedDone);
  const todo = normalizeTodoMap(raw.todo);
  // Local registry cache of last-write-wins Workspace Accent overrides keyed by canonical identity.
  const workspaceColors = normalizeColorOverrideMap(raw.workspaceColors);
  return {
    version: 1,
    workspaces,
    ...(collapsedGroups.length > 0 ? { collapsedGroups } : {}),
    ...(collapsedMachines.length > 0 ? { collapsedMachines } : {}),
    ...(collapsedChildTerminals.length > 0 ? { collapsedChildTerminals } : {}),
    ...(Object.keys(dismissedDone).length > 0 ? { dismissedDone } : {}),
    ...(Object.keys(todo).length > 0 ? { todo } : {}),
    ...(Object.keys(workspaceColors).length > 0 ? { workspaceColors } : {}),
    // The one durable pin list (ADR 0011); absent in registries written before it existed.
    ...(Array.isArray(raw.pins) ? { pins: normalizePinList(raw.pins) } : {}),
  };
}

function joinPath(base, rel) {
  const cleanBase = String(base ?? "").replace(/\/+$/, "");
  const cleanRel = String(rel ?? "").replace(/^\/+/, "");
  return cleanBase ? `${cleanBase}/${cleanRel}` : cleanRel;
}

const SETTINGS_FILE = "settings.json";

function parseJsonText(text) {
  if (typeof text !== "string" || !text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/**
 * Arbor Settings' legacy `canopy` field (ADR 0019) mirrors the file on disk: a settings save
 * carries the field the file holds now, verbatim, and never adds one. So no in-memory copy
 * (a save made before the load, or by an overlay that never loads) can drop or replace it.
 */
function withDiskLegacyCanopy(text, diskText) {
  const payload = parseJsonText(text);
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return text;
  const disk = parseJsonText(diskText);
  const diskHasField = Boolean(disk) && typeof disk === "object" && !Array.isArray(disk) && "canopy" in disk;
  if (!diskHasField && !("canopy" in payload)) return text;
  const { canopy: _inMemory, ...own } = payload;
  return `${JSON.stringify(diskHasField ? { ...own, canopy: disk.canopy } : own, null, 2)}\n`;
}

export function createArborStorage(port = {}, options = {}) {
  const readOnly = Boolean(options.readOnly);
  const debounceMs = Math.max(0, options.debounceMs ?? 250);
  const lastKnownText = new Map();
  const pendingWrites = new Map();
  let scheduledCancel = null;
  let flushPromise = null;
  let dirEnsured = false;

  function dataDir() {
    const root = typeof port.appHome === "function" ? port.appHome() : "";
    return root ? joinPath(root, ARBOR_DATA_SUBDIR) : "";
  }

  function filePath(filename) {
    const dir = dataDir();
    return dir ? joinPath(dir, filename) : "";
  }

  async function readJsonFile(filename, normalize) {
    if (readOnly || !port.readTextFile) {
      return normalize(null);
    }
    const path = filePath(filename);
    if (!path) return normalize(null);
    try {
      const raw = await port.readTextFile(path);
      lastKnownText.set(filename, raw);
      if (!raw || typeof raw !== "string") {
        return normalize(null);
      }
      const parsed = JSON.parse(raw);
      return normalize(parsed);
    } catch {
      return normalize(null);
    }
  }

  async function writeTextAtomic(filename, payloadText) {
    if (readOnly) return false;
    const textOver = (diskText) =>
      filename === SETTINGS_FILE ? withDiskLegacyCanopy(payloadText, diskText) : payloadText;
    let text = payloadText;
    const dir = dataDir();
    const path = filePath(filename);
    if (!dir || !path) return false;
    if (!port.writeTextFile && !port.writeFile) return false;

    if (!dirEnsured && port.mkdir) {
      await port.mkdir(dir, { recursive: true });
      dirEnsured = true;
    }

    if (port.writeTextFile) {
      let expected = lastKnownText.has(filename) ? lastKnownText.get(filename) : null;
      if (!lastKnownText.has(filename) && port.readTextFile) {
        try {
          expected = await port.readTextFile(path);
        } catch {
          expected = null;
        }
      }
      try {
        text = textOver(expected);
        await port.writeTextFile(path, text, expected);
        lastKnownText.set(filename, text);
        return true;
      } catch {
        // Retry once after refreshing expected content for CAS recovery.
        if (port.readTextFile) {
          let current = null;
          try {
            current = await port.readTextFile(path);
          } catch {
            current = null;
          }
          try {
            text = textOver(current);
            await port.writeTextFile(path, text, current);
            lastKnownText.set(filename, text);
            return true;
          } catch {
            // Fall through to writeFile fallback if provided
          }
        }
      }
    }

    if (port.writeFile) {
      await port.writeFile(path, text);
      lastKnownText.set(filename, text);
      return true;
    }
    return false;
  }

  function scheduleFlush() {
    if (readOnly) return;
    if (scheduledCancel) {
      try {
        scheduledCancel();
      } catch {}
      scheduledCancel = null;
    }
    if (typeof port.schedule === "function") {
      scheduledCancel = port.schedule(debounceMs, () => {
        scheduledCancel = null;
        flush().catch(() => {});
      });
    } else if (typeof port.onDirty === "function") {
      port.onDirty();
    }
  }

  function scheduleSaveJson(filename, payload) {
    if (readOnly) return;
    const text = `${JSON.stringify(payload, null, 2)}\n`;
    const known = lastKnownText.get(filename);
    const onDisk =
      filename === SETTINGS_FILE && lastKnownText.has(filename) ? withDiskLegacyCanopy(text, known) : text;
    if (known === onDisk) {
      pendingWrites.delete(filename);
      return;
    }
    pendingWrites.set(filename, text);
    scheduleFlush();
  }

  async function flush({ isolated = false } = {}) {
    if (readOnly) {
      pendingWrites.clear();
      return;
    }
    if (scheduledCancel) {
      try {
        scheduledCancel();
      } catch {}
      scheduledCancel = null;
    }

    if (isolated) {
      const batch = [...pendingWrites.entries()];
      pendingWrites.clear();
      for (const [filename, text] of batch) {
        try {
          await writeTextAtomic(filename, text);
        } catch {
          // Best-effort cleanup within close() budget
        }
      }
      return;
    }

    if (flushPromise) {
      await flushPromise;
      if (pendingWrites.size === 0) return;
    }

    flushPromise = (async () => {
      while (pendingWrites.size > 0) {
        const batch = [...pendingWrites.entries()];
        pendingWrites.clear();
        for (const [filename, text] of batch) {
          try {
            await writeTextAtomic(filename, text);
          } catch {
            // Keep runtime resilient even if disk is temporarily unavailable
          }
        }
      }
    })();

    try {
      await flushPromise;
    } finally {
      flushPromise = null;
    }
  }

  async function load() {
    const [registry, settings] = await Promise.all([
      readJsonFile("registry.json", normalizeRegistryDoc),
      readJsonFile("settings.json", normalizeSettings),
    ]);
    return { registry, settings };
  }

  return {
    dataDir,
    filePath,
    load,
    readJsonFile,
    scheduleSaveJson,
    scheduleSaveRegistry(registryDoc) {
      scheduleSaveJson("registry.json", normalizeRegistryDoc(registryDoc));
    },
    scheduleSaveSettings(settingsDoc) {
      scheduleSaveJson("settings.json", normalizeSettings(settingsDoc));
    },
    hasPendingWrites(filename = null) {
      if (typeof filename === "string" && filename) {
        return pendingWrites.has(filename);
      }
      return pendingWrites.size > 0;
    },
    flush,
  };
}
