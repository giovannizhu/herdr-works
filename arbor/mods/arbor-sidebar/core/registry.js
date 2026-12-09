// Pure GPUI-free Workspace Registry and Settings lifecycle manager.
// Tracks canonical Workspaces (`active` | `dormant` | `archived`), deduplicates
// linked worktrees under their main repo root, synchronizes live changes across
// Herdr window/overlay instances via `shared("herdr-works.arbor.*")`, and persists via storage.

import { normalizePath, splitDisplayPath } from "./path-tree.js";
import {
  canonicalPathIdentity,
  mergeColorOverrideMaps,
  normalizeAccentColor,
  normalizeColorOverride,
} from "./accent.js";
import {
  DEFAULT_ARBOR_SETTINGS,
  SHARED_KEYS,
  mergeCanopySettings,
  normalizeRegistryDoc,
  normalizeSettings,
} from "./storage.js";
import { normalizePinList } from "./pin-store.js";
import {
  addTodoEntry,
  hasTodoEntry,
  mergeTodoMaps,
  reconcileTodoEntries,
  removeTodoEntry,
  toggleTodoEntry,
} from "./session-todo.js";

export function canonicalWorkspaceKey(machine, folder) {
  return `${machine ?? "local"}:${normalizePath(folder)}`;
}

function cloneJson(value) {
  return JSON.parse(JSON.stringify(value));
}

function stableStringify(value) {
  return JSON.stringify(value);
}

function arraysEqual(a = [], b = []) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

export function createWorkspaceRegistry(host = {}, storage = null) {
  let registry = { version: 1, workspaces: {} };
  let settings = normalizeSettings(DEFAULT_ARBOR_SETTINGS);
  let lastSharedRegistryJson = null;
  let lastSharedSettingsJson = null;
  let lastSharedCanopyJson = null;
  let diskLoaded = false;

  // Seed from live shared state if already present in this window (e.g., overlay View instance).
  adoptFromShared();

  function publishCanopy(canopy) {
    const json = stableStringify(canopy);
    if (json !== lastSharedCanopyJson) {
      lastSharedCanopyJson = json;
      host.setShared?.(SHARED_KEYS.CANOPY, cloneJson(canopy));
    }
  }

  function publishSettings({ persist = true } = {}) {
    const normalized = normalizeSettings(settings);
    settings = normalized;
    const json = stableStringify(normalized);
    if (json !== lastSharedSettingsJson) {
      lastSharedSettingsJson = json;
      host.setShared?.(SHARED_KEYS.SETTINGS, cloneJson(normalized));
    }
    publishCanopy(normalized.canopy);
    if (persist) {
      storage?.scheduleSaveSettings(normalized);
    }
  }

  function publishRegistry({ persist = true } = {}) {
    const normalized = normalizeRegistryDoc(registry);
    registry = normalized;
    const json = stableStringify(normalized);
    if (json !== lastSharedRegistryJson) {
      lastSharedRegistryJson = json;
      host.setShared?.(SHARED_KEYS.REGISTRY, cloneJson(normalized));
    }
    if (persist) {
      storage?.scheduleSaveRegistry(normalized);
    }
  }

  function adoptFromShared() {
    const sharedSettings = host.shared?.(SHARED_KEYS.SETTINGS);
    if (sharedSettings && typeof sharedSettings === "object") {
      const normalized = normalizeSettings(sharedSettings);
      const json = stableStringify(normalized);
      if (json !== lastSharedSettingsJson) {
        settings = normalized;
        lastSharedSettingsJson = json;
        lastSharedCanopyJson = stableStringify(normalized.canopy);
      }
    }

    const sharedRegistry = host.shared?.(SHARED_KEYS.REGISTRY);
    if (sharedRegistry && typeof sharedRegistry === "object") {
      const normalized = normalizeRegistryDoc(sharedRegistry);
      const json = stableStringify(normalized);
      if (json !== lastSharedRegistryJson) {
        registry = normalized;
        lastSharedRegistryJson = json;
      }
    }
  }

  async function load() {
    if (!storage) {
      diskLoaded = true;
      return { registry: cloneJson(registry), settings: cloneJson(settings) };
    }
    const loaded = await storage.load();
    diskLoaded = true;

    // Merge disk registry with any runtime entries already registered before load resolved.
    const mergedWorkspaces = { ...loaded.registry.workspaces };
    for (const [key, liveEntry] of Object.entries(registry.workspaces)) {
      if (!mergedWorkspaces[key]) {
        mergedWorkspaces[key] = liveEntry;
      } else {
        const diskEntry = mergedWorkspaces[key];
        const worktrees = [...new Set([...(diskEntry.worktrees ?? []), ...(liveEntry.worktrees ?? [])])];
        const collapsedBranches = [
          ...new Set([...(diskEntry.collapsedBranches ?? []), ...(liveEntry.collapsedBranches ?? [])]),
        ].sort();
        const accentColor = liveEntry.accentColor ?? diskEntry.accentColor ?? null;
        const accentIdentity = liveEntry.accentIdentity ?? diskEntry.accentIdentity ?? null;
        const isGit = Boolean(liveEntry.isGit || diskEntry.isGit);
        mergedWorkspaces[key] = {
          ...diskEntry,
          ...(accentIdentity ? { accentIdentity } : {}),
          worktrees,
          lifecycle: liveEntry.lifecycle === "active" && diskEntry.lifecycle !== "archived"
            ? "active"
            : diskEntry.lifecycle,
          updateTime: Math.max(diskEntry.updateTime ?? 0, liveEntry.updateTime ?? 0),
          ...(isGit ? { isGit: true } : {}),
          ...(accentColor ? { accentColor } : {}),
          ...(diskEntry.collapsed || liveEntry.collapsed ? { collapsed: true } : {}),
          ...(collapsedBranches.length > 0 ? { collapsedBranches } : {}),
        };
      }
    }

    const mergedCollapsedGroups = [
      ...new Set([...(loaded.registry.collapsedGroups ?? []), ...(registry.collapsedGroups ?? [])]),
    ];
    const mergedCollapsedMachines = [
      ...new Set([...(loaded.registry.collapsedMachines ?? []), ...(registry.collapsedMachines ?? [])]),
    ];
    const mergedCollapsedChildTerminals = [
      ...new Set([...(loaded.registry.collapsedChildTerminals ?? []), ...(registry.collapsedChildTerminals ?? [])]),
    ];
    const mergedDismissedDone = {
      ...(loaded.registry.dismissedDone ?? {}),
      ...(registry.dismissedDone ?? {}),
    };
    const mergedTodo = mergeTodoMaps(loaded.registry.todo, registry.todo);
    const mergedWorkspaceColors = mergeColorOverrideMaps(
      loaded.registry.workspaceColors,
      registry.workspaceColors,
    );

    const hadPendingRegistry = Boolean(storage.hasPendingWrites?.("registry.json"));
    const hadPendingSettings = Boolean(storage.hasPendingWrites?.("settings.json"));
    const mergedRegistry = normalizeRegistryDoc({
      version: 1,
      workspaces: mergedWorkspaces,
      collapsedGroups: mergedCollapsedGroups,
      collapsedMachines: mergedCollapsedMachines,
      collapsedChildTerminals: mergedCollapsedChildTerminals,
      dismissedDone: mergedDismissedDone,
      todo: mergedTodo,
      workspaceColors: mergedWorkspaceColors,
      ...(Array.isArray(loaded.registry.pins) ? { pins: loaded.registry.pins } : {}),
    });
    const registryChanged = stableStringify(mergedRegistry) !== stableStringify(loaded.registry);
    const loadedSettings = normalizeSettings(loaded.settings);

    registry = mergedRegistry;
    if (!hadPendingSettings) {
      settings = loadedSettings;
    }

    // Publish loaded state to shared; never overwrite settings.json unless settings itself had a pending mutation.
    publishSettings({ persist: hadPendingSettings });
    publishRegistry({ persist: registryChanged || hadPendingRegistry });

    return { registry: cloneJson(registry), settings: cloneJson(settings), pins: durablePins() };
  }

  /**
   * Register a folder explicitly (e.g. via Add Folder / pickFolder) before spaces() echoes it.
   * Automatically unarchives if the folder was previously archived.
   */
  function registerFolder({ machine = null, folder, name = null, now = Date.now() }) {
    adoptFromShared();
    const normFolder = normalizePath(folder);
    if (!normFolder) return null;
    const key = canonicalWorkspaceKey(machine, normFolder);
    const existing = registry.workspaces[key];
    const fallbackName = splitDisplayPath(normFolder).basename;
    const entry = {
      key,
      machine: machine ?? null,
      folder: normFolder,
      name: (typeof name === "string" && name.trim()) || existing?.name || fallbackName,
      worktrees: existing?.worktrees ? [...existing.worktrees] : [],
      lifecycle: existing?.lifecycle === "active" ? "active" : "dormant",
      updateTime: Math.max(existing?.updateTime ?? 0, now),
      pinnedOrder: existing?.pinnedOrder ?? null,
      archivedAt: null,
      ...(existing?.isGit ? { isGit: true } : {}),
      ...(existing?.accentColor ? { accentColor: existing.accentColor } : {}),
      ...(existing?.accentIdentity ? { accentIdentity: existing.accentIdentity } : {}),
      ...(existing?.collapsed ? { collapsed: true } : {}),
      ...(existing?.collapsedBranches?.length ? { collapsedBranches: [...existing.collapsedBranches] } : {}),
    };
    registry.workspaces[key] = entry;
    publishRegistry({ persist: true });
    return entry;
  }

  /**
   * Reconcile the live snapshot's workspace buckets with the persistent registry:
   * - Auto-registers every live folder under canonical `<machine || "local">:<repoRootOrFolder>`.
   * - Deduplicates any stale linked-worktree entry once Git affiliates it under `mainRoot`.
   * - Re-opening an archived Workspace (via a new space ID) automatically unarchives it to `active`.
   * - Workspaces with zero live spaces transition in-place from `active` -> `dormant`.
   */
  function reconcileLive(liveBuckets, { now = Date.now() } = {}) {
    adoptFromShared();

    let dirty = false;
    const activeKeys = new Set();

    for (const bucket of liveBuckets) {
      const key = bucket.key;
      const spaceIds = (bucket.spaceRecords ?? []).map((r) => r.space.id).filter(Boolean);
      const linkedFolders = (bucket.spaceRecords ?? [])
        .filter((r) => r.gitInfo?.linked)
        .map((r) => normalizePath(r.gitInfo.toplevel || r.folder))
        .filter((p) => p && p !== bucket.folder);

      // Remove any pre-Git-probe duplicate registry entry that belonged to a linked worktree
      // or symlinked/subdirectory path (e.g. macOS /tmp/... vs /private/tmp/...) before affiliation.
      const dedupeFolders = new Set(linkedFolders);
      for (const r of bucket.spaceRecords ?? []) {
        const rawFolder = normalizePath(r.folder);
        if (rawFolder && rawFolder !== bucket.folder) {
          dedupeFolders.add(rawFolder);
        }
        const resolvedTop = normalizePath(r.gitInfo?.toplevel);
        if (resolvedTop && resolvedTop !== bucket.folder) {
          dedupeFolders.add(resolvedTop);
        }
      }

      let inheritedPin = null;
      let inheritedUpdateTime = 0;
      let inheritedCollapsed = false;
      let inheritedAccentColor = null;
      let inheritedIsGit = false;
      const inheritedCollapsedBranches = [];
      for (const wtFolder of dedupeFolders) {
        const dupKey = canonicalWorkspaceKey(bucket.machine, wtFolder);
        if (dupKey !== key && registry.workspaces[dupKey]) {
          const dup = registry.workspaces[dupKey];
          if (inheritedPin === null && Number.isFinite(dup.pinnedOrder)) {
            inheritedPin = dup.pinnedOrder;
          }
          if (inheritedAccentColor === null && dup.accentColor) {
            inheritedAccentColor = dup.accentColor;
          }
          if (dup.isGit) inheritedIsGit = true;
          if (dup.collapsed) inheritedCollapsed = true;
          if (Array.isArray(dup.collapsedBranches)) {
            inheritedCollapsedBranches.push(...dup.collapsedBranches);
          }
          inheritedUpdateTime = Math.max(inheritedUpdateTime, dup.updateTime ?? 0);
          delete registry.workspaces[dupKey];
          dirty = true;
        }
      }

      const prev = registry.workspaces[key];
      const nextWorktrees = [
        ...new Set([...(prev?.worktrees ?? []), ...linkedFolders]),
      ].sort();
      const nextIsGit =
        bucket.isGit === true
          ? true
          : bucket.isGit === false
            ? false
            : Boolean(prev?.isGit || inheritedIsGit || nextWorktrees.length > 0);
      const nextCollapsed = Boolean(prev?.collapsed || inheritedCollapsed);
      const nextAccentColor = prev?.accentColor ?? inheritedAccentColor ?? null;
      const nextAccentIdentity = bucket.accentIdentity ?? prev?.accentIdentity ?? null;
      const nextCollapsedBranches = [
        ...new Set([...(prev?.collapsedBranches ?? []), ...inheritedCollapsedBranches]),
      ].sort();
      const nextName =
        bucket.explicitName ||
        (prev?.name && prev.name !== bucket.defaultBasename ? prev.name : bucket.name);

      if (prev?.lifecycle === "archived") {
        // Stay archived ONLY if every live space ID was already open when archived;
        // opening any new space for this folder auto-unarchives it to active!
        const archivedSet = new Set(prev.archivedSpaceIds ?? []);
        const hasNewSpace =
          archivedSet.size === 0 || spaceIds.some((id) => !archivedSet.has(id));
        if (!hasNewSpace) {
          // Prune closed archivedSpaceIds if any closed while staying archived
          const remaining = spaceIds.filter((id) => archivedSet.has(id));
          if (!arraysEqual(remaining, prev.archivedSpaceIds ?? [])) {
            prev.archivedSpaceIds = remaining;
            dirty = true;
          }
          continue;
        }
      }

      activeKeys.add(key);

      const nextEntry = {
        key,
        machine: bucket.machine ?? null,
        folder: bucket.folder,
        name: nextName,
        worktrees: nextWorktrees,
        lifecycle: "active",
        updateTime: Math.max(prev?.updateTime ?? 0, inheritedUpdateTime, bucket.updateTime ?? 0, now),
        pinnedOrder: prev?.pinnedOrder ?? inheritedPin ?? null,
        archivedAt: null,
        ...(nextIsGit ? { isGit: true } : {}),
        ...(nextAccentColor ? { accentColor: nextAccentColor } : {}),
        ...(nextAccentIdentity ? { accentIdentity: nextAccentIdentity } : {}),
        ...(nextCollapsed ? { collapsed: true } : {}),
        ...(nextCollapsedBranches.length > 0 ? { collapsedBranches: nextCollapsedBranches } : {}),
      };

      if (
        !prev ||
        prev.lifecycle !== nextEntry.lifecycle ||
        prev.name !== nextEntry.name ||
        prev.folder !== nextEntry.folder ||
        prev.pinnedOrder !== nextEntry.pinnedOrder ||
        prev.archivedAt !== nextEntry.archivedAt ||
        Boolean(prev.isGit) !== nextIsGit ||
        (prev.accentColor ?? null) !== nextAccentColor ||
        (prev.accentIdentity ?? null) !== nextAccentIdentity ||
        Boolean(prev.collapsed) !== nextCollapsed ||
        !arraysEqual(prev.collapsedBranches ?? [], nextCollapsedBranches) ||
        (prev.archivedSpaceIds?.length ?? 0) > 0 ||
        !arraysEqual(prev.worktrees ?? [], nextEntry.worktrees)
      ) {
        registry.workspaces[key] = nextEntry;
        dirty = true;
      } else if (nextEntry.updateTime > (prev.updateTime ?? 0)) {
        // Track fresher activity without spamming disk writes on every render tick when nothing structural changed
        prev.updateTime = nextEntry.updateTime;
      }
    }

    // Transition previously active Workspaces with zero live spaces -> dormant in-place.
    for (const [key, entry] of Object.entries(registry.workspaces)) {
      if (activeKeys.has(key)) continue;
      if (entry.lifecycle === "active") {
        entry.lifecycle = "dormant";
        dirty = true;
      } else if (entry.lifecycle === "archived" && entry.archivedSpaceIds?.length) {
        // Once all spaces that were open at archive time have closed, clear archivedSpaceIds
        // so any subsequent space open will automatically unarchive the Workspace.
        delete entry.archivedSpaceIds;
        dirty = true;
      }
    }

    if (dirty) {
      publishRegistry({ persist: diskLoaded || !storage });
    }

    return activeKeys;
  }

  function archiveWorkspace(workspaceKey, { openSpaceIds = [], now = Date.now() } = {}) {
    adoptFromShared();
    const entry = registry.workspaces[workspaceKey];
    if (!entry) return false;
    entry.lifecycle = "archived";
    entry.pinnedOrder = null;
    entry.archivedAt = now;
    if (openSpaceIds.length > 0) {
      entry.archivedSpaceIds = [...new Set(openSpaceIds)];
    } else {
      delete entry.archivedSpaceIds;
    }
    publishRegistry({ persist: true });
    return true;
  }

  function unarchiveWorkspace(workspaceKey, { isCurrentlyOpen = false, now = Date.now() } = {}) {
    adoptFromShared();
    const entry = registry.workspaces[workspaceKey];
    if (!entry) return false;
    entry.lifecycle = isCurrentlyOpen ? "active" : "dormant";
    entry.archivedAt = null;
    delete entry.archivedSpaceIds;
    if (isCurrentlyOpen) {
      entry.updateTime = Math.max(entry.updateTime ?? 0, now);
    }
    publishRegistry({ persist: true });
    return true;
  }

  function forgetWorkspace(workspaceKey) {
    adoptFromShared();
    if (!registry.workspaces[workspaceKey]) return false;
    delete registry.workspaces[workspaceKey];
    publishRegistry({ persist: true });
    return true;
  }

  function updateSettings(patch = {}) {
    adoptFromShared();
    const mergedPatch =
      patch && typeof patch === "object" && "canopy" in patch
        ? { ...patch, canopy: mergeCanopySettings(settings.canopy, patch.canopy) }
        : patch;
    const next = normalizeSettings({ ...settings, ...mergedPatch });
    if (stableStringify(next) === stableStringify(settings)) {
      return cloneJson(settings);
    }
    settings = next;
    publishSettings({ persist: true });
    return cloneJson(settings);
  }

  function getSettings() {
    adoptFromShared();
    return cloneJson(settings);
  }

  function getWorkspace(workspaceKey) {
    adoptFromShared();
    const entry = registry.workspaces[workspaceKey];
    return entry ? cloneJson(entry) : null;
  }

  function getEntries() {
    adoptFromShared();
    return Object.values(registry.workspaces).map((e) => cloneJson(e));
  }

  function getArchivedWorkspaces() {
    adoptFromShared();
    return Object.values(registry.workspaces)
      .filter((e) => e.lifecycle === "archived")
      .sort(
        (a, b) =>
          a.name.localeCompare(b.name, undefined, { sensitivity: "base" }) ||
          a.key.localeCompare(b.key, undefined, { sensitivity: "base" }),
      )
      .map((e) => cloneJson(e));
  }

  /**
   * The durable pin list (ADR 0011): the registry's own `pins`, or, for a registry written before
   * it existed, the Workspace pins its legacy per-entry `pinnedOrder` recorded.
   */
  function durablePins() {
    if (Array.isArray(registry.pins)) return cloneJson(registry.pins);
    return Object.values(registry.workspaces)
      .filter((e) => e.lifecycle !== "archived" && Number.isFinite(e.pinnedOrder))
      .sort(
        (a, b) =>
          a.pinnedOrder - b.pinnedOrder ||
          a.key.localeCompare(b.key, undefined, { sensitivity: "base" }),
      )
      .map((e) => ({ kind: "workspace", key: e.key }));
  }

  /**
   * Record the Pin Store's list as the durable pin list. Only the Pin Store calls this. Before the
   * disk registry has loaded it stays in memory, so it never overwrites pins still on disk; the
   * legacy `pinnedOrder` fields are cleared so the list is the one durable record.
   */
  function persistPins(list) {
    adoptFromShared();
    const next = normalizePinList(list);
    let changed = stableStringify(registry.pins ?? null) !== stableStringify(next);
    registry.pins = next;
    for (const entry of Object.values(registry.workspaces)) {
      if (entry.pinnedOrder != null) {
        entry.pinnedOrder = null;
        changed = true;
      }
    }
    if (changed) publishRegistry({ persist: diskLoaded || !storage });
    return changed;
  }

  /**
   * Record a manual Workspace Accent (or an `Auto` reset tombstone when null) as a
   * last-write-wins `{ color, updatedAt }` keyed by the entry's canonical identity.
   * Returns `{ identity, record, machine }`, or null when nothing changed.
   */
  function setWorkspaceColor(workspaceKey, colorOrNull, { now = Date.now(), home = "" } = {}) {
    adoptFromShared();
    const entry = registry.workspaces[workspaceKey];
    if (!entry) return null;
    const next = colorOrNull == null ? null : normalizeAccentColor(colorOrNull);
    if (colorOrNull != null && !next) return null;
    const identity = entry.accentIdentity ?? canonicalPathIdentity(entry.folder, home);
    const colors = registry.workspaceColors ?? {};
    const prevRecord = normalizeColorOverride(colors[identity]);
    const prevColor = prevRecord ? prevRecord.color : (entry.accentColor ?? null);
    if (prevColor === next) return null;
    const record = { color: next, updatedAt: Math.max(now, (prevRecord?.updatedAt ?? -1) + 1) };
    registry.workspaceColors = { ...colors, [identity]: record };
    delete entry.accentColor;
    publishRegistry({ persist: true });
    return { identity, record, machine: entry.machine ?? null };
  }

  function getWorkspaceColors() {
    adoptFromShared();
    return { ...(registry.workspaceColors ?? {}) };
  }

  /** LWW-merge override records from shared channels into the local registry cache. */
  function mergeWorkspaceColors(incoming) {
    adoptFromShared();
    const merged = mergeColorOverrideMaps(registry.workspaceColors, incoming);
    if (stableStringify(merged) === stableStringify(registry.workspaceColors ?? {})) return false;
    registry.workspaceColors = merged;
    publishRegistry({ persist: true });
    return true;
  }

  function getDismissedDone() {
    adoptFromShared();
    return { ...(registry.dismissedDone ?? {}) };
  }

  function dismissDoneSessions(stamps = {}) {
    adoptFromShared();
    const prev = registry.dismissedDone ?? {};
    const next = { ...prev };
    let changed = false;
    for (const [sessionKey, stamp] of Object.entries(stamps)) {
      if (!sessionKey || !Number.isFinite(stamp) || stamp < 0) continue;
      if (next[sessionKey] !== stamp) {
        next[sessionKey] = stamp;
        changed = true;
      }
    }
    if (!changed) return false;
    registry.dismissedDone = next;
    publishRegistry({ persist: true });
    return true;
  }

  function pruneDismissedDone(liveDoneStamps, { shouldPreserve = null } = {}) {
    adoptFromShared();
    const prev = registry.dismissedDone;
    if (!prev || Object.keys(prev).length === 0) return false;
    const next = {};
    let changed = false;
    for (const [sessionKey, dismissedStamp] of Object.entries(prev)) {
      const hasLive = liveDoneStamps instanceof Map
        ? liveDoneStamps.has(sessionKey)
        : Object.prototype.hasOwnProperty.call(liveDoneStamps ?? {}, sessionKey);
      const liveStamp = liveDoneStamps instanceof Map
        ? liveDoneStamps.get(sessionKey)
        : liveDoneStamps?.[sessionKey];
      if (Number.isFinite(liveStamp) && dismissedStamp >= liveStamp) {
        next[sessionKey] = dismissedStamp;
      } else if (!hasLive && typeof shouldPreserve === "function" && shouldPreserve(sessionKey)) {
        next[sessionKey] = dismissedStamp;
      } else {
        changed = true;
      }
    }
    if (!changed) return false;
    if (Object.keys(next).length > 0) registry.dismissedDone = next;
    else delete registry.dismissedDone;
    publishRegistry({ persist: true });
    return true;
  }

  function getTodo() {
    adoptFromShared();
    return cloneJson(registry.todo ?? {});
  }

  function hasTodo(target) {
    adoptFromShared();
    return hasTodoEntry(registry.todo ?? {}, target);
  }

  function addTodo(target, opts = {}) {
    adoptFromShared();
    const res = addTodoEntry(registry.todo ?? {}, target, opts);
    if (!res.changed) return false;
    registry.todo = res.map;
    publishRegistry({ persist: true });
    return true;
  }

  function removeTodo(target) {
    adoptFromShared();
    const res = removeTodoEntry(registry.todo ?? {}, target);
    if (!res.changed) return false;
    if (Object.keys(res.map).length > 0) registry.todo = res.map;
    else delete registry.todo;
    publishRegistry({ persist: true });
    return true;
  }

  function toggleTodo(target, opts = {}) {
    adoptFromShared();
    const res = toggleTodoEntry(registry.todo ?? {}, target, opts);
    if (res.changed) {
      if (Object.keys(res.map).length > 0) registry.todo = res.map;
      else delete registry.todo;
      publishRegistry({ persist: true });
    }
    return res.inTodo;
  }

  function reconcileTodo(liveSessionsByKey, { shouldPreserve = null } = {}) {
    adoptFromShared();
    if (!registry.todo || Object.keys(registry.todo).length === 0) return false;
    const res = reconcileTodoEntries(registry.todo, liveSessionsByKey, { shouldPreserve });
    if (!res.changed) return false;
    if (Object.keys(res.map).length > 0) registry.todo = res.map;
    else delete registry.todo;
    publishRegistry({ persist: diskLoaded || !storage });
    return true;
  }

  function setWorkspaceCollapsed(workspaceKey, collapsed) {
    adoptFromShared();
    const entry = registry.workspaces[workspaceKey];
    if (!entry) return false;
    const next = Boolean(collapsed);
    if (Boolean(entry.collapsed) === next) return false;
    if (next) entry.collapsed = true;
    else delete entry.collapsed;
    publishRegistry({ persist: true });
    return true;
  }

  function setBranchCollapsed(workspaceKey, branchKey, collapsed) {
    adoptFromShared();
    const entry = registry.workspaces[workspaceKey];
    if (!entry || !branchKey) return false;
    const cur = new Set(entry.collapsedBranches ?? []);
    const next = Boolean(collapsed);
    if (cur.has(branchKey) === next) return false;
    if (next) cur.add(branchKey);
    else cur.delete(branchKey);
    const sorted = [...cur].sort();
    if (sorted.length > 0) entry.collapsedBranches = sorted;
    else delete entry.collapsedBranches;
    publishRegistry({ persist: true });
    return true;
  }

  function setUiCollapsed({ groups, machines, childTerminals } = {}) {
    adoptFromShared();
    const nextDoc = {
      ...registry,
      ...(groups !== undefined ? { collapsedGroups: [...groups] } : {}),
      ...(machines !== undefined ? { collapsedMachines: [...machines] } : {}),
      ...(childTerminals !== undefined ? { collapsedChildTerminals: [...childTerminals] } : {}),
    };
    const normalized = normalizeRegistryDoc(nextDoc);
    if (stableStringify(normalized) === stableStringify(registry)) return false;
    registry = normalized;
    publishRegistry({ persist: true });
    return true;
  }

  function getCollapsedState() {
    adoptFromShared();
    const workspaces = new Set();
    const branches = new Set();
    for (const entry of Object.values(registry.workspaces)) {
      if (entry.collapsed) workspaces.add(entry.key);
      for (const bgKey of entry.collapsedBranches ?? []) {
        branches.add(bgKey);
      }
    }
    return {
      workspaces,
      branches,
      groups: new Set(registry.collapsedGroups ?? []),
      machines: new Set(registry.collapsedMachines ?? []),
      childTerminals: new Set(registry.collapsedChildTerminals ?? []),
    };
  }

  return {
    load,
    isLoaded: () => diskLoaded,
    adoptFromShared,
    registerFolder,
    reconcileLive,
    archiveWorkspace,
    unarchiveWorkspace,
    forgetWorkspace,
    setWorkspaceColor,
    getWorkspaceColors,
    mergeWorkspaceColors,
    getDismissedDone,
    dismissDoneSessions,
    pruneDismissedDone,
    getTodo,
    hasTodo,
    addTodo,
    removeTodo,
    toggleTodo,
    reconcileTodo,
    setWorkspaceCollapsed,
    setBranchCollapsed,
    setUiCollapsed,
    getCollapsedState,
    updateSettings,
    getSettings,
    publishCanopyIfNeeded() {
      publishCanopy(settings.canopy);
    },
    getWorkspace,
    getEntries,
    getArchivedWorkspaces,
    durablePins,
    persistPins,
  };
}
