// Canopy Store (ADR 0019): the one owner of Canopy settings.
// Pure and GPUI-free: every effect goes through the host port. Mirrored identically in
// arbor-sidebar, arbor-pane, and arbor-status.

import {
  CANOPY_PRESETS,
  CANOPY_SHARED_KEY,
  DEFAULT_CANOPY_SETTINGS,
  mergeCanopySettings,
  normalizeCanopySettings,
} from "./canopy-schema.js";
import { planCanopyLayoutMutations } from "./canopy-layout.js";

export const CANOPY_DATA_SUBDIR = "data/herdr-works/arbor";
export const CANOPY_FILE = "canopy.json";
// Arbor Settings' file. Its `canopy` field seeds a missing Canopy file once; the store never writes it.
export const LEGACY_SETTINGS_FILE = "settings.json";
// VM-wide (one per Herdr window): whether a store in any mod already reconciled the layout.
export const CANOPY_LAYOUT_RECONCILE_SYMBOL = Symbol.for("herdr-works.arbor.canopyLayoutReconciled");

function cloneJson(value) {
  return JSON.parse(JSON.stringify(value));
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function serialize(canopy) {
  return `${JSON.stringify(canopy, null, 2)}\n`;
}

function parseJson(text) {
  if (typeof text !== "string" || !text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/**
 * The live host port: `herdr` (the Herdr SDK module) serves files, shared keys, and the layout,
 * and `fs` (gpui-kit's `fs/promises`) creates the data folder. `onDirty` asks the view to flush soon.
 */
export function canopyStorePort(herdr, fs, { onDirty = null } = {}) {
  return {
    appHome: () => herdr.appHome(),
    readTextFile: (path) => herdr.readTextFile(path),
    writeTextFile: (path, text, expected) => herdr.writeTextFile(path, text, expected),
    mkdir: (dir, options) => fs.mkdir(dir, options),
    shared: (key) => herdr.shared(key),
    setShared: (key, value) => herdr.setShared(key, value),
    layout: () => herdr.layout(),
    run: (cmd, args) => herdr.run(cmd, args),
    ...(onDirty ? { onDirty } : {}),
  };
}

export function createCanopyStore(port = {}, { readOnly = false, root = globalThis } = {}) {
  let canopy = normalizeCanopySettings(null);
  // Whether `canopy` holds the stored settings: the file read completed, or another reader that
  // loaded them published them. Until then every edit is refused, so nothing computed from the
  // defaults can ever reach the file.
  let loaded = false;
  let loading = null;
  // The Canopy file text this store last read or wrote: the expected value of its next CAS write.
  let knownText;
  let dirEnsured = false;
  // Set by an action, cleared by the write that persists it.
  let dirty = false;
  let flushing = null;

  function dataDir() {
    const root = String(port.appHome?.() ?? "").replace(/\/+$/, "");
    return root ? `${root}/${CANOPY_DATA_SUBDIR}` : "";
  }

  function adoptShared() {
    const published = port.shared?.(CANOPY_SHARED_KEY);
    if (!isPlainObject(published)) return false;
    canopy = normalizeCanopySettings(published);
    return true;
  }

  /** Publishes the current value unless the shared key already holds the same payload. */
  function publish() {
    const json = JSON.stringify(canopy);
    if (JSON.stringify(port.shared?.(CANOPY_SHARED_KEY) ?? null) === json) return;
    port.setShared?.(CANOPY_SHARED_KEY, cloneJson(canopy));
  }

  /** The file's text, `null` when it is absent, or `undefined` when the read failed. */
  async function readFile(path) {
    try {
      return (await port.readTextFile?.(path)) ?? null;
    } catch {
      return undefined;
    }
  }

  /** Compare-and-swap write; on a stale snapshot, re-read once and overwrite (last write wins). */
  async function writeFile(text) {
    const dir = dataDir();
    if (!dir || typeof port.writeTextFile !== "function") return false;
    const path = `${dir}/${CANOPY_FILE}`;
    if (!dirEnsured) {
      try {
        await port.mkdir?.(dir, { recursive: true });
        dirEnsured = true;
      } catch {}
    }
    const expected = knownText === undefined ? await readFile(path) : knownText;
    try {
      await port.writeTextFile(path, text, expected ?? null);
    } catch {
      try {
        await port.writeTextFile(path, text, (await readFile(path)) ?? null);
      } catch {
        knownText = undefined;
        return false;
      }
    }
    knownText = text;
    return true;
  }

  async function readLegacyField(dir) {
    const settings = parseJson(await readFile(`${dir}/${LEGACY_SETTINGS_FILE}`));
    return isPlainObject(settings) && isPlainObject(settings.canopy) ? settings.canopy : null;
  }

  async function load() {
    const dir = dataDir();
    const text = dir ? await readFile(`${dir}/${CANOPY_FILE}`) : undefined;
    // Seed only when the Canopy file is known to be absent, never after a failed read.
    const legacy = dir && text === null ? await readLegacyField(dir) : null;
    // Another mod published while the file was read: its value is newer than the file.
    if (adoptShared()) {
      knownText = text;
      loaded = true;
      return;
    }
    // A failed read leaves the store unloaded: it publishes nothing (a reader that can read the
    // file still can), refuses edits, and the next hydrate() reads again.
    if (dir && text === undefined) return;
    knownText = text;
    loaded = true;
    canopy = normalizeCanopySettings(legacy ?? parseJson(text));
    publish();
    if (legacy) await writeFile(serialize(canopy));
  }

  function hydrate() {
    if (loaded || readOnly) return Promise.resolve(cloneJson(canopy));
    if (adoptShared()) {
      loaded = true;
      return Promise.resolve(cloneJson(canopy));
    }
    loading ??= load()
      .catch(() => {})
      .then(() => {
        loading = null;
        return cloneJson(canopy);
      });
    return loading;
  }

  /**
   * Applies `patch` (a partial or whole Canopy value) over the current settings. A change is
   * published at once and persisted by the next flush; an unchanged payload does nothing. Before
   * the stored settings have loaded, and in a read-only store, the edit is refused and the
   * current value returned unchanged.
   */
  function update(patch) {
    if (readOnly || !loaded) return cloneJson(canopy);
    if (!dirty) adoptShared();
    const next = mergeCanopySettings(canopy, patch);
    if (JSON.stringify(next) === JSON.stringify(canopy)) return cloneJson(canopy);
    canopy = next;
    dirty = true;
    publish();
    port.onDirty?.();
    return cloneJson(canopy);
  }

  /** Writes the pending change, if any. Edits are only accepted after the load, so none predates it. */
  async function flush() {
    if (readOnly) return;
    while (flushing) await flushing;
    if (!dirty) return;
    dirty = false;
    flushing = writeFile(serialize(canopy)).then((ok) => {
      if (!ok) dirty = true;
    });
    try {
      await flushing;
    } finally {
      flushing = null;
    }
  }

  /** Runs the diff-guarded layout commands that bring `layout` (default: the live one) in line. */
  function syncLayout(layout = null) {
    if (readOnly || typeof port.run !== "function") return [];
    const commands = planCanopyLayoutMutations(layout ?? port.layout?.() ?? null, canopy);
    for (const { cmd, args } of commands) port.run(cmd, args);
    return commands;
  }

  /**
   * Once per window, the first hydrated store reconciles the live layout with the stored settings.
   * Before its own load completes a store claims nothing, so a later call still reconciles.
   */
  function reconcileLayout() {
    if (readOnly || !loaded) return [];
    const vm = root && typeof root === "object" ? root : globalThis;
    if (vm[CANOPY_LAYOUT_RECONCILE_SYMBOL]) return [];
    const layout = port.layout?.() ?? null;
    if (!layout || typeof layout !== "object") return [];
    vm[CANOPY_LAYOUT_RECONCILE_SYMBOL] = true;
    return syncLayout(layout);
  }

  /**
   * A reader's live-runtime start: hydrates inside a `cx.spawn` task, then, while `isLive()`
   * holds, reconciles the layout (once per window) and calls `onHydrated(taskCx)` to redraw.
   */
  function hydrateInTask(cx, { isLive = () => true, onHydrated = null } = {}) {
    cx?.spawn?.(async (taskCx) => {
      try {
        await hydrate();
        if (!isLive()) return;
        reconcileLayout();
        onHydrated?.(taskCx);
      } catch {}
    });
  }

  /** An edit that can move the pane header or the status bar also brings the live layout in line. */
  function updateWithLayout(patch) {
    const next = update(patch);
    syncLayout();
    return next;
  }

  adoptShared();

  return {
    hydrate,
    hydrateInTask,
    get() {
      if (!dirty) adoptShared();
      return cloneJson(canopy);
    },
    update,
    setPaneHeader({ position, reveal } = {}) {
      const paneHeader = {};
      if (position !== undefined) paneHeader.position = position;
      if (reveal !== undefined) paneHeader.reveal = reveal;
      return updateWithLayout({ paneHeader });
    },
    setStatusBarVisible(visible) {
      return updateWithLayout({ statusBar: { visible: Boolean(visible) } });
    },
    setSystem({ dockBadge, windowTitle } = {}) {
      const system = {};
      if (dockBadge !== undefined) system.dockBadge = Boolean(dockBadge);
      if (windowTitle !== undefined) system.windowTitle = Boolean(windowTitle);
      return update({ system });
    },
    applyPreset(presetKey) {
      const preset = typeof presetKey === "string" ? CANOPY_PRESETS[presetKey] : null;
      return preset ? updateWithLayout(preset) : cloneJson(canopy);
    },
    resetDefaults() {
      return updateWithLayout(DEFAULT_CANOPY_SETTINGS);
    },
    flush,
    reconcileLayout,
  };
}
