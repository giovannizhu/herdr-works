// Voice settings as the first place to start: setup and the shortcut, sharing one Setup Run (and its
// progress) with the Capsule. The model manager is in models.test.js.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createDictationController } from "../mods/voice/core/dictation.js";
import { PENDING_SHORTCUT_KEY, createSettingsController, shownShortcut } from "../mods/voice/core/settings.js";
import { CLAUDE, FRESH_MAC, READY_MAC, SETTINGS_PATH, createFakeClock, createFakeHost } from "./helpers/fake-host.js";

const settle = () => new Promise((resolve) => setImmediate(resolve));

function world(options) {
  const w = createFakeHost(options);
  const clock = createFakeClock();
  const settings = createSettingsController({ host: w.settingsHost, clock });
  const capsule = createDictationController({ host: w.host, clock });
  return { w, clock, settings, capsule };
}

test("on a Mac that never had Voice, Settings lists what is missing and what Set up downloads", async () => {
  const { settings } = world({ mac: FRESH_MAC });
  await settings.load();

  const snap = settings.snapshot();
  assert.deepEqual(snap.installed, { brew: true, programs: false, model: false, vad: false });
  assert.equal(snap.setupSize, "575 MB");
  assert.equal(snap.model, "large-v3-turbo-q5_0");
  assert.equal(snap.setup, null);
});

test("Set up in Settings is the one Setup Run: the Capsule shows its progress and its own Set up starts nothing new", async () => {
  const { w, settings, capsule } = world({ mac: FRESH_MAC });
  await settings.load();

  const run = settings.setUp();
  await settle();
  assert.equal(w.setupStep().id, "programs");
  assert.equal(capsule.snapshot().setup.status, "running");
  assert.equal(capsule.snapshot().setup.index, 1);

  await capsule.setUp();
  await capsule.shortcut();
  assert.equal(capsule.snapshot().phase, "idle");
  assert.equal(capsule.snapshot().setup.status, "running");

  w.finishStep();
  await settle();
  w.progress(0.5);
  assert.deepEqual(settings.snapshot().setup, capsule.snapshot().setup);
  assert.equal(capsule.snapshot().setup.progress, 0.5);
  w.finishStep();
  await settle();
  w.finishStep();
  await run;

  assert.equal(settings.snapshot().setup, null);
  assert.equal(capsule.snapshot().setup, null);
  assert.equal(w.toasts.filter((t) => t.title === "Voice is ready").length, 1);
  assert.ok(settings.setupDoneAt() !== null);

  w.focus(CLAUDE);
  await capsule.shortcut();
  assert.equal(capsule.snapshot().phase, "listening");
});

test("a Setup Run whose Settings dialog closed is picked up by the Capsule and finishes", async () => {
  const { w, clock, settings, capsule } = world({ mac: { ...FRESH_MAC, whisper: true, ffmpeg: true } });
  await settings.load();
  settings.setUp();
  await settle();
  assert.equal(w.setupStep().id, "model");

  settings.close();
  w.finishStep();
  await settle();
  assert.equal(w.setupStep(), null, "nothing drives the run once Settings closed");

  clock.advance(6000);
  capsule.watchSetup();
  await settle();
  assert.equal(w.setupStep().id, "vad");
  w.finishStep();
  await settle();
  await settle();
  assert.equal(capsule.snapshot().setup, null);
  assert.equal(w.toasts.at(-1).title, "Voice is ready");
});

test("before any Voice binding exists, Settings shows the default shortcut the Capsule will add", async () => {
  const { settings } = world({ mac: READY_MAC });
  await settings.load();
  assert.equal(settings.snapshot().shortcut, "⇧⌘Space");
  assert.equal(settings.snapshot().shortcutIsDefault, true);
});

test("a shortcut saved in Settings shows on every Capsule at once, before Herdr's keys() catch up", async () => {
  const { w, settings } = world({ mac: READY_MAC, keysFile: '{ "global": { "cmd-shift-space": "voice.toggle" } }' });
  await settings.load();
  const stale = w.settingsHost.keys();
  await settings.recordShortcut("cmd-alt-v");

  // What a Capsule renders: Herdr's keys() still list the old chord, the shared pending one wins.
  const pending = w.host.store.get(PENDING_SHORTCUT_KEY);
  assert.equal(shownShortcut({ keys: stale, pending, offered: true }).label, "⌥⌘V");
  const caughtUp = shownShortcut({ keys: w.settingsHost.keys(), pending, offered: true });
  assert.deepEqual(caughtUp, { label: "⌥⌘V", isDefault: false, applied: true });

  settings.snapshot();
  assert.equal(w.host.store.get(PENDING_SHORTCUT_KEY), null, "forgotten once keys() reflect it");
});
