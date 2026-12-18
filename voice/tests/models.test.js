// The model manager in Voice settings: every catalog model with its own state (not installed,
// installed, found on this Mac, in use), Install / Use / Remove, the confirm before removing the
// model in use, the fall back to no model, and models found elsewhere on this Mac used in place.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createDictationController } from "../mods/voice/core/dictation.js";
import { createSettingsController } from "../mods/voice/core/settings.js";
import { CLAUDE, READY_MAC, SETTINGS_PATH, createFakeClock, createFakeHost } from "./helpers/fake-host.js";

const settle = () => new Promise((resolve) => setImmediate(resolve));

const Q5 = "large-v3-turbo-q5_0";
const Q8 = "large-v3-turbo-q8_0";
const SMALL = "small-q5_1";
const SMALL_BYTES = 190_085_487;
const SMALL_SHA = "ae85e4a935d7a567bd102fe55afc16bb595bdb618e11b2fc7591bc08120411bb";

function world(options) {
  const w = createFakeHost(options);
  const clock = createFakeClock();
  const settings = createSettingsController({ host: w.settingsHost, clock });
  const capsule = createDictationController({ host: w.host, clock });
  return { w, clock, settings, capsule };
}

// A Dictation start and stop, so the Engine is (re)started on the model in use.
async function dictate({ w, capsule }) {
  w.focus(CLAUDE);
  await capsule.tick();
  await capsule.shortcut();
  await capsule.shortcut();
}

const row = (settings, id) => settings.snapshot().models.find((m) => m.id === id);
const saved = (w) => JSON.parse(w.file(SETTINGS_PATH) ?? "{}");

test("every catalog model shows its own state, and the one in use is marked", async () => {
  const { settings } = world({ mac: READY_MAC });
  await settings.load();

  const snap = settings.snapshot();
  assert.equal(snap.model, Q5);
  assert.deepEqual(
    snap.models.map((m) => [m.id, m.state, m.inUse]),
    [
      [Q5, "installed", true],
      [Q8, "missing", false],
      [SMALL, "missing", false],
    ],
  );
  assert.equal(row(settings, SMALL).size, "190 MB");
});

test("Install downloads a model through the Setup Run with progress, and keeps the model in use", async () => {
  const { w, settings, capsule } = world({ mac: READY_MAC });
  await settings.load();
  await dictate({ w, capsule });

  const installing = settings.installModel(SMALL);
  await settle();
  assert.deepEqual(w.setupStep(), { id: "model", packages: [], model: SMALL });
  w.progress(0.25);
  assert.equal(settings.snapshot().setup.progress, 0.25);
  assert.equal(capsule.snapshot().setup.progress, 0.25, "the Capsule shows the same run");
  w.finishStep();
  await installing;

  assert.equal(row(settings, SMALL).state, "installed");
  assert.equal(row(settings, SMALL).inUse, false);
  assert.equal(settings.snapshot().model, Q5);
  assert.equal(w.engineModel(), Q5, "installing alone does not restart the Engine");
});

test("Install is locked while a Setup Run is going on", async () => {
  const { w, settings } = world({ mac: READY_MAC });
  await settings.load();
  settings.installModel(SMALL);
  await settle();
  await settings.installModel(Q8);
  assert.deepEqual(w.setupStep(), { id: "model", packages: [], model: SMALL });
});

test("Use on an installed model saves it and restarts the Engine on it, downloading nothing", async () => {
  const { w, settings, capsule } = world({ mac: READY_MAC, models: [Q5, SMALL] });
  await settings.load();
  await dictate({ w, capsule });
  assert.equal(w.engineModel(), Q5);

  await settings.useModel(SMALL);
  assert.equal(w.setupStep(), null);
  assert.equal(saved(w).model, SMALL);
  assert.equal(row(settings, SMALL).inUse, true);
  assert.equal(row(settings, Q5).inUse, false);

  await dictate({ w, capsule });
  assert.equal(w.engineModel(), SMALL);
});

test("Remove on a model that is not in use deletes it at once", async () => {
  const { w, settings } = world({ mac: READY_MAC, models: [Q5, SMALL] });
  await settings.load();

  await settings.removeModel(SMALL);
  assert.deepEqual(w.downloadedModels(), [Q5]);
  assert.equal(row(settings, SMALL).state, "missing");
  assert.equal(settings.snapshot().model, Q5);
});

test("removing the model in use asks first; Cancel keeps it", async () => {
  const { w, settings } = world({ mac: READY_MAC });
  await settings.load();

  await settings.removeModel(Q5);
  assert.equal(settings.snapshot().confirmRemove, Q5);
  assert.deepEqual(w.downloadedModels(), [Q5]);

  settings.cancelRemove();
  assert.equal(settings.snapshot().confirmRemove, null);
  assert.deepEqual(w.downloadedModels(), [Q5]);
});

test("removing the model in use after confirming falls back to no model, and Setup offers to install one", async () => {
  const { w, settings, capsule } = world({ mac: READY_MAC, models: [Q5, SMALL] });
  await settings.load();
  await dictate({ w, capsule });

  await settings.removeModel(Q5);
  await settings.confirmRemove();

  assert.deepEqual(w.downloadedModels(), [SMALL]);
  assert.equal(w.engineRunning(), false);
  assert.equal(saved(w).model, null);
  const snap = settings.snapshot();
  assert.equal(snap.model, null);
  assert.equal(snap.confirmRemove, null);
  assert.equal(snap.installed.model, false);
  assert.equal(snap.setupSize, "574 MB");
  assert.ok(snap.models.every((m) => !m.inUse), "another installed model is not picked behind the person's back");

  await capsule.tick();
  await capsule.shortcut();
  assert.equal(capsule.snapshot().phase, "idle");
  assert.equal(capsule.snapshot().setup?.status, "offer");

  const setUp = settings.setUp();
  await settle();
  assert.deepEqual(w.setupStep(), { id: "model", packages: [], model: Q5 });
  w.finishStep();
  await setUp;
  assert.equal(settings.snapshot().model, Q5);
  assert.equal(saved(w).model, Q5);
  await dictate({ w, capsule });
  assert.equal(w.engineModel(), Q5);
});

test("with no model in use, Install puts the new model in use", async () => {
  const { w, settings } = world({ mac: READY_MAC });
  await settings.load();
  await settings.removeModel(Q5);
  await settings.confirmRemove();

  const installing = settings.installModel(SMALL);
  await settle();
  w.finishStep();
  await installing;
  assert.equal(settings.snapshot().model, SMALL);
  assert.equal(row(settings, SMALL).inUse, true);
});

test("a catalog model found elsewhere on this Mac is offered, identified by size and then SHA-256", async () => {
  const { w, settings } = world({
    mac: READY_MAC,
    found: [
      { path: "/opt/homebrew/share/whisper-cpp/ggml-small-q5_1.bin", bytes: SMALL_BYTES, sha256: SMALL_SHA },
      { path: "/Users/alice/.cache/whisper/ggml-base.en.bin", bytes: 147_951_465, sha256: "a".repeat(64) },
      { path: "/Users/alice/.cache/whisper/ggml-small-q5_1.bin", bytes: SMALL_BYTES, sha256: "b".repeat(64) },
    ],
  });
  await settings.load();

  assert.deepEqual(row(settings, SMALL), {
    id: SMALL,
    name: "small q5_1",
    size: "190 MB",
    state: "found",
    inUse: false,
    path: "/opt/homebrew/share/whisper-cpp/ggml-small-q5_1.bin",
    canUse: true,
  });
  assert.equal(row(settings, Q8).state, "missing", "an unknown or swapped file is not offered");
  assert.deepEqual(w.hashed().sort(), ["/Users/alice/.cache/whisper/ggml-small-q5_1.bin", "/opt/homebrew/share/whisper-cpp/ggml-small-q5_1.bin"]);

  await settings.refreshEngine();
  assert.equal(w.hashed().length, 2, "a file already identified is not hashed again");
});

test("Use on a found model references the file in place, and the Engine loads it from there", async () => {
  const path = "/opt/homebrew/share/whisper-cpp/ggml-small-q5_1.bin";
  const { w, settings, capsule } = world({ mac: READY_MAC, found: [{ path, bytes: SMALL_BYTES, sha256: SMALL_SHA }] });
  await settings.load();

  await settings.useModel(SMALL);
  assert.deepEqual(saved(w), { model: SMALL, modelPath: path });
  assert.deepEqual(w.downloadedModels(), [Q5], "nothing is copied into Voice's models folder");
  assert.equal(row(settings, SMALL).inUse, true);
  assert.equal(row(settings, SMALL).state, "found");

  await dictate({ w, capsule });
  assert.equal(w.engineModelPath(), path);
});

test("Remove on a found model in use only forgets it: the file stays where it was", async () => {
  const path = "/opt/homebrew/share/whisper-cpp/ggml-small-q5_1.bin";
  const { w, settings } = world({ mac: READY_MAC, found: [{ path, bytes: SMALL_BYTES, sha256: SMALL_SHA }] });
  await settings.load();
  await settings.useModel(SMALL);

  await settings.removeModel(SMALL);
  assert.equal(settings.snapshot().confirmRemove, SMALL);
  await settings.confirmRemove();

  assert.ok(w.foundFiles().includes(path));
  assert.deepEqual(saved(w), { model: null, modelPath: null });
  assert.equal(row(settings, SMALL).state, "found");
  assert.equal(row(settings, SMALL).inUse, false);
});

test("the model in use missing from Voice's folder but found on this Mac is offered to Use in place", async () => {
  const path = "/Users/alice/voice-spike/models/ggml-large-v3-turbo-q5_0.bin";
  const Q5_SHA = "394221709cd5ad1f40c46e6031ca61bce88931e6e088c188294c6d5a55ffa7e2";
  const { w, settings } = world({ mac: { ...READY_MAC, model: false }, found: [{ path, bytes: 574_041_195, sha256: Q5_SHA }] });
  await settings.load();

  assert.deepEqual(
    (({ state, inUse, path: at, canUse }) => ({ state, inUse, path: at, canUse }))(row(settings, Q5)),
    { state: "found", inUse: true, path, canUse: true },
  );
  assert.equal(settings.snapshot().installed.model, false);

  await settings.useModel(Q5);
  assert.deepEqual(saved(w), { model: Q5, modelPath: path });
  assert.equal(row(settings, Q5).canUse, false);
  assert.equal(settings.snapshot().installed.model, true);
});
