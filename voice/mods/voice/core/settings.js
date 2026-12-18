// Voice settings: setup and the speech models, the shortcut, the Capsule, the languages Voice follows
// and the Vocabulary. GPUI-free and I/O-free: it talks to the world only through `host` ports, and
// every text it shows is an i18n message descriptor (`msg`), translated when the view renders (voice
// ADR 0003). Mirrored into voice-settings, which draws it (mirrors.json, voice ADR 0005).
//
// host ports:
//   paths: { settings, keys }        settings.json in Voice's data folder, and Herdr's keys.json
//   readText(path) -> text | null; writeText(path, text, expected)   compare-and-swap on `expected`
//   keys() -> [{ section, keys, action }]   Herdr's live bindings
//   store.get(key) / store.set(key, value)  shared `herdr-works.voice.*` state
//   notify({ title, body, level })          a toast
//   languages() -> macOS AppleLanguages, most preferred first
//   engine.running() -> boolean; engine.stop()
//   models.downloaded() -> [MODEL_CHOICES id] in Voice's models folder; models.remove(id) deletes one
//   models.scan() -> [{ path, bytes }]      ggml-*.bin files elsewhere on this Mac (core/models.js)
//   models.hash(path) -> SHA-256 hex        read only for a file whose size matches a catalog model
//   setup.inspect() / setup.run(...)        first-run setup, as core/setup.js describes them

import { CAPSULE_ACTION, TOGGLE_ACTION, capsuleSize, chordLabel, shortcutLabel } from "./capsule.js";
import { msg } from "./i18n.js";
import { DEFAULT_CAPSULE_SHORTCUT, DEFAULT_SHORTCUT, normalizeChord, shortcutProblem, withShortcut } from "./keys.js";
import { MODEL_CHOICES, megabytes, modelChoice, modelOfSize } from "./models.js";
import { ENGINE_STOPS_KEY, createSetup, missingSteps, setupSize } from "./setup.js";
import { scriptTransform } from "./text.js";

export const SHOW_WHEN_IDLE_KEY = "showWhenIdle";
export const SHORTCUT_OFFERED_KEY = "shortcutOffered";
// The chord Voice settings just wrote to keys.json, until Herdr's keys() reflects it. Shared, so every
// Capsule shows the new chord at once (a shared write re-renders every copy).
export const PENDING_SHORTCUT_KEY = "pendingShortcut";
// The same three for the show-or-hide shortcut (voice.capsule).
export const CAPSULE_SHORTCUT_OFFERED_KEY = "capsuleShortcutOffered";
export const PENDING_CAPSULE_SHORTCUT_KEY = "pendingCapsuleShortcut";
// Voice settings' Capsule size, mirrored from settings.json into shared state.
export const CAPSULE_SIZE_KEY = "capsuleSize";

// Each Voice shortcut: its action, its default and the shared keys that track it.
export const SHORTCUTS = Object.freeze({
  dictate: { action: TOGGLE_ACTION, chord: DEFAULT_SHORTCUT, offered: SHORTCUT_OFFERED_KEY, pending: PENDING_SHORTCUT_KEY },
  capsule: { action: CAPSULE_ACTION, chord: DEFAULT_CAPSULE_SHORTCUT, offered: CAPSULE_SHORTCUT_OFFERED_KEY, pending: PENDING_CAPSULE_SHORTCUT_KEY },
});

/**
 * The Voice shortcut as a label ("⇧⌘Space"), from Herdr's live `keys`, the `pending` chord Voice
 * settings just wrote, and whether Voice has `offered` its default yet. `isDefault` is true when no
 * binding exists yet and the label is the default the Capsule adds when it first opens; `applied` is
 * true once `pending` shows in `keys` (the pending chord can then be forgotten). `action` is
 * voice.toggle unless the show-or-hide shortcut (voice.capsule) is asked for.
 */
export function shownShortcut({ keys, pending = null, offered = false, action = TOGGLE_ACTION }) {
  const live = keys ?? [];
  const fallback = action === CAPSULE_ACTION ? DEFAULT_CAPSULE_SHORTCUT : DEFAULT_SHORTCUT;
  if (pending) {
    const applied = live.some((k) => k?.action === action && normalizeChord(k.keys) === pending);
    if (!applied) return { label: chordLabel(pending), isDefault: false, applied: false };
  }
  const label = shortcutLabel(live, action);
  if (label) return { label, isDefault: false, applied: Boolean(pending) };
  if (!offered) return { label: chordLabel(fallback), isDefault: true, applied: Boolean(pending) };
  return { label: null, isDefault: false, applied: Boolean(pending) };
}

const WRITE_TRIES = 3;

/** settings.json's text with `patch` applied, every other field kept; an unreadable file starts over. */
export function patchedSettings(text, patch) {
  let file = null;
  try {
    file = JSON.parse(text ?? "null");
  } catch {}
  if (!file || typeof file !== "object" || Array.isArray(file)) file = {};
  return `${JSON.stringify({ ...file, ...patch }, null, 2)}\n`;
}

/** settings.json as Voice uses it; anything missing or malformed reads as the default. */
export function parseSettings(text) {
  let file = null;
  try {
    file = JSON.parse(text ?? "null");
  } catch {}
  if (!file || typeof file !== "object" || Array.isArray(file)) file = {};
  return {
    vocabulary: vocabularyList(file.vocabulary),
    showWhenIdle: file.showWhenIdle !== false,
    capsuleSize: capsuleSize(file.capsuleSize),
    ...modelInUse(file),
  };
}

/**
 * The speech model in use from settings.json: `model` (a MODEL_CHOICES id; the default when unset,
 * null after the person removed the one in use) and `modelPath`, the file it is used from in place
 * when it was found elsewhere on this Mac (null for Voice's own copy).
 */
function modelInUse(file) {
  if (file.model === null) return { model: null, modelPath: null };
  const model = modelChoice(file.model).id;
  const modelPath = model === file.model && typeof file.modelPath === "string" && file.modelPath ? file.modelPath : null;
  return { model, modelPath };
}

/** The Vocabulary as a list: one word per line (or a list), trimmed, without blanks or repeats. */
export function vocabularyList(value) {
  const lines = Array.isArray(value) ? value : String(value ?? "").split("\n");
  const seen = new Set();
  for (const line of lines) {
    const word = String(line ?? "").trim();
    if (word) seen.add(word);
  }
  return [...seen];
}

const SCRIPTS = { "Hans-Hant": "traditional", "Hant-Hans": "simplified" };

export function createSettingsController({ host, clock = { now: () => Date.now() } }) {
  let settings = parseSettings(null);
  let vocabularyText = "";
  let languages = [];
  // The shortcut a change failed for ("dictate" or "capsule") and why.
  let shortcutError = null;
  let engine = { running: false, removing: false };
  // What this Mac has: { brew, programs, model, vad }, null until known.
  let installed = null;
  let missing = [];
  let downloaded = [];
  // Catalog models found elsewhere on this Mac: id -> path (the first match wins).
  let found = new Map();
  // SHA-256 per file already read, by `${path}:${bytes}`: a large file is hashed once.
  const hashes = new Map();
  // The model in use the person asked to remove, until they confirm or cancel.
  let confirmRemove = null;
  const setupRun = createSetup({ host, clock });

  // Read-modify-write with compare-and-swap: an edit made meanwhile (another copy, the person) is
  // read again and kept.
  async function rewrite(path, change) {
    for (let i = 0; ; i += 1) {
      const text = await host.readText(path);
      const next = change(text);
      if (next === null || typeof next === "object") return next;
      try {
        await host.writeText(path, next, text);
        return null;
      } catch (error) {
        if (i + 1 >= WRITE_TRIES) throw error;
      }
    }
  }

  async function saveSettings(patch) {
    await rewrite(host.paths.settings, (text) => patchedSettings(text, patch));
  }

  // A file elsewhere is offered only when its size and then its SHA-256 match a catalog model.
  async function identify(file) {
    const model = modelOfSize(file?.bytes);
    if (!model || typeof file.path !== "string") return null;
    const key = `${file.path}:${file.bytes}`;
    if (!hashes.has(key)) hashes.set(key, Promise.resolve(host.models.hash(file.path)).catch(() => null));
    const sha = await hashes.get(key);
    if (sha === null) hashes.delete(key);
    return sha === model.sha256 ? model.id : null;
  }

  async function scan() {
    const files = await Promise.resolve(host.models.scan?.()).catch(() => []);
    const ids = await Promise.all((Array.isArray(files) ? files : []).map(identify));
    const next = new Map();
    ids.forEach((id, i) => {
      if (id && !next.has(id)) next.set(id, files[i].path);
    });
    found = next;
  }

  // What is installed (here and elsewhere on this Mac), and whether the Engine runs. Polled while
  // Settings shows.
  async function refreshEngine() {
    const [have, running, models] = await Promise.all([
      Promise.resolve(host.setup.inspect()).catch(() => null),
      Promise.resolve(host.engine.running()).catch(() => false),
      Promise.resolve(host.models.downloaded()).catch(() => []),
      scan(),
    ]);
    if (have) {
      installed = { brew: Boolean(have.brew), programs: Boolean(have.whisper && have.ffmpeg), model: Boolean(have.model), vad: Boolean(have.vad) };
      missing = missingSteps(have);
    }
    downloaded = Array.isArray(models) ? models.map(String) : [];
    engine = { ...engine, running: Boolean(running) };
  }

  async function load() {
    settings = parseSettings(await host.readText(host.paths.settings).catch(() => null));
    vocabularyText = settings.vocabulary.join("\n");
    host.store.set(SHOW_WHEN_IDLE_KEY, settings.showWhenIdle);
    host.store.set(CAPSULE_SIZE_KEY, settings.capsuleSize);
    const [langs] = await Promise.all([Promise.resolve(host.languages()).catch(() => []), refreshEngine()]);
    languages = Array.isArray(langs) ? langs.map(String) : [];
  }

  // `which` is "dictate" (voice.toggle) or "capsule" (voice.capsule, show or hide the Capsule).
  async function recordShortcut(keystroke, which = "dictate") {
    const spec = SHORTCUTS[which] ?? SHORTCUTS.dictate;
    const chord = normalizeChord(keystroke);
    const problem = shortcutProblem(chord, host.keys(), msg, chordLabel, spec.action);
    if (problem) {
      shortcutError = { which, message: problem };
      return { ok: false };
    }
    let failure = null;
    try {
      failure = await rewrite(host.paths.keys, (text) => {
        const next = withShortcut(text, chord, spec.action);
        return next.error ? { error: next.error } : next.text;
      });
    } catch (error) {
      failure = { error: "write", detail: String(error?.message ?? error) };
    }
    if (failure) {
      const message = {
        missing: msg("settings.shortcut.keysMissing"),
        unreadable: msg("settings.shortcut.keysUnreadable"),
        write: msg("settings.shortcut.writeFailed", { error: failure.detail }),
      }[failure.error];
      shortcutError = { which, message };
      return { ok: false };
    }
    // The person chose a key: Voice never adds its default on top. Every Capsule shows it at once.
    host.store.set(spec.offered, true);
    host.store.set(spec.pending, chord);
    shortcutError = null;
    return { ok: true };
  }

  function shortcut(which = "dictate") {
    const spec = SHORTCUTS[which];
    const shown = shownShortcut({
      keys: host.keys(),
      pending: host.store.get(spec.pending),
      offered: host.store.get(spec.offered) === true,
      action: spec.action,
    });
    if (shown.applied) host.store.set(spec.pending, null);
    return shown;
  }

  async function setVocabulary(text) {
    vocabularyText = String(text ?? "");
    const vocabulary = vocabularyList(vocabularyText);
    if (JSON.stringify(vocabulary) === JSON.stringify(settings.vocabulary)) return;
    settings = { ...settings, vocabulary };
    await saveSettings({ vocabulary });
  }

  async function setShowWhenIdle(on) {
    // The file may hold what a Capsule wrote meanwhile; the patch only touches this field.
    settings = { ...settings, showWhenIdle: Boolean(on) };
    host.store.set(SHOW_WHEN_IDLE_KEY, settings.showWhenIdle);
    await saveSettings({ showWhenIdle: settings.showWhenIdle });
  }

  async function setCapsuleSize(size) {
    const next = capsuleSize(size);
    if (next === settings.capsuleSize) return;
    settings = { ...settings, capsuleSize: next };
    host.store.set(CAPSULE_SIZE_KEY, next);
    await saveSettings({ capsuleSize: next });
  }

  // Tell any open Capsule its warm Engine is gone, so its next Dictation starts it again.
  async function stopEngine() {
    await host.engine.stop();
    host.store.set(ENGINE_STOPS_KEY, (Number(host.store.get(ENGINE_STOPS_KEY)) || 0) + 1);
  }

  // The model in use as settings.json has it now (a Setup Run may have put one in use).
  async function reloadModel() {
    const fresh = parseSettings(await host.readText(host.paths.settings).catch(() => null));
    settings = { ...settings, model: fresh.model, modelPath: fresh.modelPath };
  }

  async function setModelInUse(model, modelPath) {
    settings = { ...settings, model, modelPath };
    await saveSettings({ model, modelPath });
    // Tell any open Capsule its warm Engine runs the old model, so its next Dictation restarts it.
    await stopEngine();
  }

  const known = (id) => MODEL_CHOICES.some((m) => m.id === id);

  // Remove: a model not in use goes at once; the model in use waits for confirmRemove(). Voice's
  // copy is deleted; a file found elsewhere is only forgotten, never deleted.
  async function removeModel(id = settings.model) {
    if (!known(id) || engine.removing || setupRun.busy()) return;
    if (id === settings.model) {
      confirmRemove = id;
      return;
    }
    if (downloaded.includes(id)) await remove(id, false);
  }

  async function remove(id, inUse) {
    engine = { ...engine, removing: true };
    try {
      if (inUse) {
        const external = settings.modelPath;
        // The Engine holds the model open, so it stops first; otherwise the disk space stays taken.
        // The next Dictation's Engine start finds no model and the Capsule offers Set up again.
        await setModelInUse(null, null);
        if (external) return;
      }
      await host.models.remove(id);
    } finally {
      engine = { ...engine, removing: false };
      await refreshEngine();
    }
  }

  async function confirm() {
    const id = confirmRemove;
    confirmRemove = null;
    if (id && id === settings.model && !engine.removing) await remove(id, true);
  }

  // Set up (or Try again): the one Setup Run every surface shares.
  async function setUp() {
    const done = await setupRun.run();
    await reloadModel();
    await refreshEngine();
    return done;
  }

  // Install: downloads a model through the Setup Run (put in use only when no model in use is there).
  async function installModel(id) {
    if (!known(id) || setupRun.busy() || downloaded.includes(id)) return false;
    const done = await setupRun.run({ model: id });
    await reloadModel();
    await refreshEngine();
    return done;
  }

  // Use: Voice's copy when there is one, else the file found elsewhere, used in place.
  async function useModel(id) {
    if (!known(id) || setupRun.busy()) return;
    const path = downloaded.includes(id) ? null : found.get(id);
    if (path === undefined) return;
    if (id === settings.model && path === settings.modelPath) return;
    confirmRemove = null;
    await setModelInUse(id, path);
    await refreshEngine();
  }

  function modelRows() {
    return MODEL_CHOICES.map((m) => {
      const inUse = m.id === settings.model;
      const here = downloaded.includes(m.id);
      // The file in use from elsewhere, else Voice's copy, else a match found elsewhere.
      const external = inUse && settings.modelPath ? settings.modelPath : here ? null : (found.get(m.id) ?? null);
      const state = external ? "found" : here ? "installed" : "missing";
      // Use applies to any file there that is not the one in use already (the model in use whose
      // copy is gone but which was found elsewhere is used from there).
      const canUse = state !== "missing" && !(inUse && external === settings.modelPath);
      return { id: m.id, name: m.name, size: megabytes(m.bytes), state, inUse, path: external, canUse };
    });
  }

  return {
    load,
    refreshEngine,
    recordShortcut,
    clearShortcutError() {
      shortcutError = null;
    },
    setVocabulary,
    setShowWhenIdle,
    setCapsuleSize,
    removeModel,
    confirmRemove: confirm,
    cancelRemove() {
      confirmRemove = null;
    },
    setUp,
    installModel,
    useModel,
    /** Adopts a Setup Run whose surface closed; call it on a timer. */
    watchSetup: () => setupRun.watch(),
    setupDoneAt: () => setupRun.doneAt(),
    dismissSetup: () => setupRun.dismiss(),
    close: () => setupRun.close(),
    snapshot: () => {
      const shown = shortcut();
      const toggle = shortcut("capsule");
      const model = settings.model ? modelChoice(settings.model) : null;
      return {
        shortcut: shown.label,
        shortcutIsDefault: shown.isDefault,
        shortcutError: shortcutError?.which === "dictate" ? shortcutError.message : null,
        capsuleShortcut: toggle.label,
        capsuleShortcutIsDefault: toggle.isDefault,
        capsuleShortcutError: shortcutError?.which === "capsule" ? shortcutError.message : null,
        vocabulary: vocabularyText,
        // The Capsule's − and its show-or-hide shortcut change it too, through shared state.
        showWhenIdle: host.store.get(SHOW_WHEN_IDLE_KEY) ?? settings.showWhenIdle,
        capsuleSize: settings.capsuleSize,
        languages: [...languages],
        script: SCRIPTS[scriptTransform(languages)] ?? "as-recognized",
        model: model?.id ?? null,
        models: modelRows(),
        confirmRemove,
        installed: installed && { ...installed },
        setupSize: setupSize(missing),
        setup: setupRun.projection(),
        engine: { model: model?.name ?? null, size: model ? megabytes(model.bytes) : null, installed: Boolean(installed?.model), ...engine },
      };
    },
  };
}
