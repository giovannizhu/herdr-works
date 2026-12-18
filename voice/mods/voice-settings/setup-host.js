// Host adapters both Voice mods use: the data folder, shared `herdr-works.voice.*` state, the speech
// model chosen in settings.json, first-run setup (core/setup.js's `setup` port), and the host Voice
// settings runs on. Thin wrappers over herdr; not unit-tested (tests/helpers/fake-host.js fakes the
// ports). Mirrored byte-identical into voice-settings (mirrors.json).
import * as fs from "fs/promises";
import * as herdr from "herdr";
import { ENGINE_RUNNING, ENGINE_STOP, DETACH, MODELS_REMOVE, STOP, TEXT } from "./core/host-scripts.js";
import { MODEL_CHOICES, MODEL_PLACES, VAD_MODEL, modelChoice } from "./core/models.js";
import { parseSettings, patchedSettings } from "./core/settings.js";
import { MODEL_HASH, MODELS_SCAN, SETUP_ATTACH, SETUP_INSPECT, SETUP_POLL, SETUP_STEP, parseInspect, parseScan } from "./core/setup-scripts.js";

// Voice settings: { "vocabulary": [...], "showWhenIdle": true, "model": "<MODEL_CHOICES id>" | null,
// "modelPath": "<a model file found elsewhere on this Mac, used in place>" | null }.
export const SETTINGS_FILE = "settings.json";
// A setup step longer than this (a stalled brew or download) is reported as failed.
const SETUP_STEP_MAX_MS = 60 * 60_000;
const STORE_PREFIX = "herdr-works.voice.";

export const ignore = () => {};

export function voiceDataDir() {
  return `${herdr.appHome()}/data/herdr-works/voice`;
}

export async function run(program, args, timeout) {
  const result = await herdr.exec(program, args, { timeout });
  if (result.code !== 0) {
    const error = new Error((result.stderr || result.stdout || `${program} exited ${result.code}`).trim());
    error.exitCode = result.code;
    throw error;
  }
  return result.stdout;
}

/** Writes shared state only when the value changes (every write re-renders every mod). */
export function writeShared(key, value) {
  if (JSON.stringify(herdr.shared(key) ?? null) !== JSON.stringify(value ?? null)) herdr.setShared(key, value);
}

// Shared `herdr-works.voice.*` state.
export const sharedStore = {
  get: (key) => herdr.shared(STORE_PREFIX + key) ?? null,
  set: (key, value) => writeShared(STORE_PREFIX + key, value),
};

export const languages = async () => JSON.parse(await run("osascript", ["-l", "JavaScript", "-e", TEXT, "languages"], 10_000));

// Why a setup step failed: the last line its program wrote, else its exit state.
async function lastLogLine(log, state) {
  const text = await herdr.readTextFile(log).catch(() => "");
  const line = String(text ?? "").trim().split("\n").filter(Boolean).pop();
  if (line) return line;
  return state === "gone" ? "setup was interrupted" : `setup exited ${state}`;
}

/**
 * Where a data folder keeps things: `path(name)`, the settings, the model files (the speech model
 * in use, then the VAD model, the order every script takes them in), and the Engine stop. With no
 * model in use, the speech model path names no file, so the Engine start offers Set up.
 */
export function dataPaths(dataDir) {
  const path = (name) => `${dataDir}/${name}`;
  const modelPath = (model) => path(`models/${model.file}`);
  const settings = async () => parseSettings(await herdr.readTextFile(path(SETTINGS_FILE)).catch(() => null));
  return {
    path,
    modelPath,
    settings,
    async models() {
      const { model, modelPath: external } = await settings();
      const speech = !model ? path("models/no-model-in-use") : (external ?? modelPath(modelChoice(model)));
      return [speech, modelPath(VAD_MODEL)];
    },
    stopEngine: () => run("sh", ["-c", ENGINE_STOP, "sh", path("engine.pid"), path("engine.sock")], 5000).catch(ignore),
  };
}

// What a setup step downloads (null for Homebrew), and the name setup.step records for it.
function stepFile(step) {
  if (step.id === "model") return modelChoice(step.model);
  if (step.id === "vad") return VAD_MODEL;
  return null;
}
function stepKey(step) {
  if (step.id === "model") return `model:${modelChoice(step.model).id}`;
  return step.packages ? `programs:${step.packages.join(",")}` : step.id;
}

/**
 * core/setup.js's `setup` port. Each step runs detached (brew and a 574 MB download outlast exec's
 * timeout) and is polled about once a second for the bytes written so far and its exit code. A step
 * already running (started by a surface that has since closed) is polled, not started again.
 */
export function createSetupPort(dataDir) {
  const { path, modelPath, settings, models } = dataPaths(dataDir);
  const ready = () => fs.mkdir(path("models"), { recursive: true }).catch(ignore);
  return {
    async inspect() {
      await ready();
      const { model } = await settings();
      return { ...parseInspect(await run("sh", ["-c", SETUP_INSPECT, "sh", ...(await models())], 10_000)), selected: model };
    },
    // Puts a model Setup downloaded in use (Voice's copy), keeping the rest of settings.json.
    async use(id) {
      const file = path(SETTINGS_FILE);
      for (let i = 0; ; i += 1) {
        const text = await herdr.readTextFile(file).catch(() => null);
        let current = null;
        try {
          current = JSON.parse(text ?? "null");
        } catch {}
        if (!current || typeof current !== "object" || Array.isArray(current)) current = {};
        try {
          await herdr.writeTextFile(file, `${JSON.stringify({ ...current, model: id, modelPath: null }, null, 2)}\n`, text);
          return;
        } catch (error) {
          if (i >= 2) throw error;
        }
      }
    },
    async run(step, onProgress, { stopped = () => false } = {}) {
      await ready();
      const status = path("setup.status");
      const pidfile = path("setup.pid");
      const stepfile = path("setup.step");
      const log = path("setup.log");
      const file = stepFile(step);
      const part = file ? `${modelPath(file)}.part` : path("setup.none");
      const key = stepKey(step);
      const attached = await run("sh", ["-c", SETUP_ATTACH, "sh", pidfile, stepfile, key], 5000).then(() => true, () => false);
      if (!attached) {
        // Another step left running would write the same files: end it first (a download resumes).
        await run("sh", ["-c", STOP, "sh", pidfile, "sh"], 5000).catch(ignore);
        await fs.writeFile(stepfile, key);
        const args = file ? ["download", file.url, part, modelPath(file), String(file.bytes), file.sha256] : ["brew", ...step.packages];
        await run("sh", ["-c", DETACH, "sh", pidfile, log, "sh", "-c", SETUP_STEP, "sh", status, ...args], 10_000);
      }
      const startedAt = Date.now();
      for (;;) {
        if (stopped()) return;
        const [bytes, state] = (await run("sh", ["-c", SETUP_POLL, "sh", status, part, pidfile], 10_000)).trim().split(" ");
        onProgress(file ? Math.min(1, Number(bytes) / file.bytes) || 0 : null);
        if (state === "0") return;
        if (state !== "running" || Date.now() - startedAt > SETUP_STEP_MAX_MS) {
          if (state === "running") await run("sh", ["-c", STOP, "sh", pidfile, "sh"], 5000).catch(ignore);
          throw new Error(await lastLogLine(log, state));
        }
      }
    },
  };
}

// The host for Voice settings (core/settings.js). It stops the Engine with the same script the
// Capsule uses, so removing or switching the model works whether or not a Capsule is open.
export function createSettingsHost({ dataDir = voiceDataDir() } = {}) {
  const { path, modelPath, stopEngine } = dataPaths(dataDir);
  return {
    paths: { settings: path(SETTINGS_FILE), keys: `${herdr.appHome()}/keys.json` },
    readText: (file) => herdr.readTextFile(file),
    async writeText(file, text, expected) {
      if (file.startsWith(`${dataDir}/`)) await fs.mkdir(dataDir, { recursive: true }).catch(ignore);
      await herdr.writeTextFile(file, text, expected);
    },
    keys: () => herdr.keys() ?? [],
    store: sharedStore,
    notify: (toast) => herdr.notify(toast),
    languages,
    engine: {
      running: () => run("sh", ["-c", ENGINE_RUNNING, "sh", path("engine.sock")], 5000).then(() => true, () => false),
      stop: stopEngine,
    },
    models: {
      async downloaded() {
        const have = await Promise.all(MODEL_CHOICES.map((m) => fs.exists(modelPath(m)).catch(() => false)));
        return MODEL_CHOICES.filter((_, i) => have[i]).map((m) => m.id);
      },
      remove: (id) => run("sh", ["-c", MODELS_REMOVE, "sh", modelPath(modelChoice(id))], 5000),
      scan: async () => parseScan(await run("sh", ["-c", MODELS_SCAN, "sh", ...MODEL_PLACES], 10_000)),
      hash: async (file) => (await run("sh", ["-c", MODEL_HASH, "sh", file], 120_000)).trim(),
    },
    setup: createSetupPort(dataDir),
  };
}

/**
 * Applies `patch` to settings.json with compare-and-swap, read again on a clash (the Capsule's own
 * writes: its − button and the show-or-hide shortcut).
 */
export async function saveSettings(patch, { dataDir = voiceDataDir() } = {}) {
  const host = createSettingsHost({ dataDir });
  for (let i = 0; ; i += 1) {
    const text = await host.readText(host.paths.settings).catch(() => null);
    try {
      await host.writeText(host.paths.settings, patchedSettings(text, patch), text);
      return;
    } catch (error) {
      if (i >= 2) throw error;
    }
  }
}
