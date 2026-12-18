import { test } from "node:test";
import assert from "node:assert/strict";
import { createDictationController } from "../mods/voice/core/dictation.js";
import { CLAUDE, FRESH_MAC, READY_MAC, createFakeClock, createFakeHost } from "./helpers/fake-host.js";

function setup(options) {
  const world = createFakeHost(options);
  const clock = createFakeClock();
  const voice = createDictationController({ host: world.host, clock });
  return { world, clock, voice };
}

// Lets the controller's pending promise steps run.
const settle = () => new Promise((resolve) => setImmediate(resolve));

test("on a Mac that never had Voice, the shortcut offers setup instead of recording", async () => {
  const { world, voice } = setup({ focus: CLAUDE, mac: FRESH_MAC });

  await voice.shortcut();

  assert.equal(voice.snapshot().phase, "idle");
  assert.equal(voice.snapshot().setup.status, "offer");
  assert.equal(voice.snapshot().setup.size, "575 MB");
  assert.equal(world.isRecording(), false);
  assert.deepEqual(world.toasts, []);
});

test("one click installs the programs, then downloads both models, showing each step's progress", async () => {
  const { world, voice } = setup({ focus: CLAUDE, mac: FRESH_MAC });
  await voice.shortcut();

  const done = voice.setUp();
  await settle();
  assert.deepEqual(world.setupStep(), { id: "programs", packages: ["whisper.cpp", "ffmpeg"] });
  assert.deepEqual(voice.snapshot().setup, {
    status: "running",
    size: "575 MB",
    step: "programs",
    index: 1,
    total: 3,
    progress: null,
    packages: ["whisper.cpp", "ffmpeg"],
  });
  assert.equal(world.isRecording(), false);

  world.finishStep();
  await settle();
  assert.equal(world.setupStep().id, "model");
  world.progress(0.42);
  assert.deepEqual(voice.snapshot().setup, { status: "running", size: "575 MB", step: "model", index: 2, total: 3, progress: 0.42 });
  world.progress(0.9);
  assert.equal(voice.snapshot().setup.progress, 0.9);

  world.finishStep();
  await settle();
  assert.equal(voice.snapshot().setup.step, "vad");
  assert.equal(voice.snapshot().setup.index, 3);
  world.finishStep();
  await done;

  assert.equal(voice.snapshot().setup, null);
  assert.equal(world.toasts.length, 1);
  assert.equal(world.toasts[0].level, "success");
  assert.match(world.toasts[0].title, /ready/i);

  await voice.shortcut();
  assert.equal(voice.snapshot().phase, "listening");
  world.say("hello from a fresh Mac");
  await voice.shortcut();
  assert.equal(world.input(CLAUDE), "hello from a fresh Mac");
});

test("setup skips what the Mac already has: with ffmpeg present, Homebrew installs only whisper.cpp", async () => {
  const { world, voice } = setup({ focus: CLAUDE, mac: { ...FRESH_MAC, ffmpeg: true, vad: true } });
  await voice.shortcut();

  const done = voice.setUp();
  await settle();
  assert.deepEqual(world.setupStep(), { id: "programs", packages: ["whisper.cpp"] });
  assert.equal(voice.snapshot().setup.total, 2);
  world.finishStep();
  await settle();
  assert.equal(world.setupStep().id, "model");
  world.finishStep();
  await done;
  assert.equal(world.setupStep(), null);
  assert.equal(voice.snapshot().setup, null);
});

test("without Homebrew, setup shows the manual steps instead of failing", async () => {
  const { world, voice } = setup({ focus: CLAUDE, mac: { ...FRESH_MAC, brew: false } });
  await voice.shortcut();

  await voice.setUp();

  assert.equal(voice.snapshot().setup.status, "no-homebrew");
  assert.equal(world.setupStep(), null);
  assert.deepEqual(world.toasts, []);
  assert.equal(world.isRecording(), false);
});

test("without Homebrew but with whisper.cpp and ffmpeg installed by hand, setup still downloads the models", async () => {
  const { world, voice } = setup({ focus: CLAUDE, mac: { ...FRESH_MAC, brew: false, whisper: true, ffmpeg: true } });
  await voice.shortcut();

  const done = voice.setUp();
  await settle();
  assert.equal(world.setupStep().id, "model");
  world.finishStep();
  await settle();
  world.finishStep();
  await done;
  assert.equal(voice.snapshot().setup, null);
});

test("a step that fails says why, and trying again resumes from that step", async () => {
  const { world, voice } = setup({ focus: CLAUDE, mac: FRESH_MAC });
  await voice.shortcut();

  const first = voice.setUp();
  await settle();
  world.finishStep();
  await settle();
  world.failStep("curl: (6) Could not resolve host\nmore detail");
  await first;

  assert.equal(voice.snapshot().setup.status, "failed");
  assert.equal(voice.snapshot().setup.step, "model");
  assert.equal(world.toasts.length, 1);
  assert.equal(world.toasts[0].level, "error");
  assert.equal(world.toasts[0].body, "curl: (6) Could not resolve host");

  const again = voice.setUp();
  await settle();
  assert.equal(world.setupStep().id, "model");
  assert.equal(voice.snapshot().setup.total, 2);
  world.finishStep();
  await settle();
  world.finishStep();
  await again;
  assert.equal(voice.snapshot().setup, null);
});

test("Not now hides the setup offer until the next Dictation asks again", async () => {
  const { voice } = setup({ focus: CLAUDE, mac: FRESH_MAC });
  await voice.shortcut();

  voice.dismissSetup();
  assert.equal(voice.snapshot().setup, null);

  await voice.shortcut();
  assert.equal(voice.snapshot().setup.status, "offer");
});

test("the shortcut during setup neither records nor interrupts the progress", async () => {
  const { world, voice } = setup({ focus: CLAUDE, mac: FRESH_MAC });
  await voice.shortcut();
  voice.setUp();
  await settle();

  await voice.shortcut();

  assert.equal(world.isRecording(), false);
  assert.equal(voice.snapshot().setup.status, "running");
  assert.equal(voice.snapshot().setup.step, "programs");
});

test("a model deleted after setup brings the setup offer back instead of a failed Dictation", async () => {
  const { world, voice } = setup({ focus: CLAUDE, mac: READY_MAC });
  await voice.shortcut();
  world.say("first");
  await voice.shortcut();
  assert.equal(world.input(CLAUDE), "first");

  world.remove("model");
  await voice.shortcut();

  assert.equal(voice.snapshot().phase, "idle");
  assert.equal(voice.snapshot().setup.status, "offer");
  assert.equal(world.isRecording(), false);
  assert.deepEqual(world.toasts, []);
});

test("on a set-up Mac, once the Capsule has opened, a press shows listening at once", async () => {
  const { world, voice } = setup({ focus: CLAUDE, mac: READY_MAC });
  await voice.resume();

  const pressing = voice.press();
  assert.equal(voice.snapshot().phase, "listening");
  await pressing;
  assert.equal(world.isRecording(), true);
});

test("a Homebrew step that leaves a program missing stops setup and says which", async () => {
  const { world, voice } = setup({ focus: CLAUDE, mac: { ...FRESH_MAC, whisper: false, ffmpeg: true, model: true, vad: true } });
  await voice.shortcut();

  const done = voice.setUp();
  await settle();
  assert.deepEqual(world.setupStep(), { id: "programs", packages: ["whisper.cpp"] });
  // brew reports success, yet whisper-vad-speech-segments is still not there (an old whisper.cpp).
  world.finishStep({ installs: false });
  await done;

  assert.equal(voice.snapshot().setup.status, "failed");
  assert.equal(voice.snapshot().setup.step, "programs");
  assert.match(voice.snapshot().setup.error, /whisper.cpp/);
  assert.equal(world.toasts.length, 1);
  assert.equal(world.toasts[0].level, "error");
  assert.equal(world.isRecording(), false);
});

test("setup that ends with everything in place is checked once more before Voice says it is ready", async () => {
  const { world, voice } = setup({ focus: CLAUDE, mac: { ...FRESH_MAC, ffmpeg: true, whisper: true, model: true } });
  await voice.shortcut();

  const done = voice.setUp();
  await settle();
  assert.equal(world.setupStep().id, "vad");
  world.finishStep();
  await done;

  assert.equal(voice.snapshot().setup, null);
  assert.match(world.toasts[0].title, /ready/i);
});

test("the Set up button counts only the downloads still missing", async () => {
  const cases = [
    [{ ...READY_MAC, vad: false }, "1 MB"],
    [{ ...READY_MAC, model: false }, "574 MB"],
    [{ ...READY_MAC, model: false, vad: false, whisper: false }, "575 MB"],
  ];
  for (const [mac, size] of cases) {
    const { voice } = setup({ focus: CLAUDE, mac });
    await voice.shortcut();
    assert.equal(voice.snapshot().setup.size, size);
  }
});

test("with only programs missing, the Set up button names no download size", async () => {
  const { voice } = setup({ focus: CLAUDE, mac: { ...READY_MAC, whisper: false } });
  await voice.shortcut();
  assert.equal(voice.snapshot().setup.status, "offer");
  assert.equal(voice.snapshot().setup.size, null);
});
