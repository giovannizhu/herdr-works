// No silent failures: whatever goes wrong when a Dictation starts says so in one toast and leaves the
// Capsule idle, so the next press simply tries again.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createDictationController } from "../mods/voice/core/dictation.js";
import { CLAUDE, createFakeClock, createFakeHost } from "./helpers/fake-host.js";

function setup(options) {
  const world = createFakeHost(options);
  const clock = createFakeClock();
  const voice = createDictationController({ host: world.host, clock });
  return { world, clock, voice };
}

test("a microphone check that fails shows a toast, leaves the Capsule idle, and the next press tries again", async () => {
  const { world, voice } = setup({ focus: CLAUDE, mic: "granted" });
  world.failNextMicCheck("TypeError: undefined is not an object\nmore detail");

  await voice.press();

  assert.equal(voice.snapshot().phase, "idle");
  assert.equal(world.isRecording(), false);
  assert.deepEqual(world.toasts, [{ title: "Voice could not start", body: "TypeError: undefined is not an object", level: "error" }]);

  await voice.press();
  assert.equal(voice.snapshot().phase, "listening");
  assert.equal(world.isRecording(), true);
});

test("the shortcut reports a failing setup check the same way", async () => {
  const { world, voice } = setup({ focus: CLAUDE });
  world.host.setup.inspect = async () => {
    throw new Error("sh: exec failed");
  };

  await voice.shortcut();

  assert.equal(voice.snapshot().phase, "idle");
  assert.deepEqual(world.toasts, [{ title: "Voice could not start", body: "sh: exec failed", level: "error" }]);
});

test("a recorder that cannot start says why and leaves the Capsule idle", async () => {
  const { world, voice } = setup({ focus: CLAUDE });
  world.host.recorder.start = async () => {
    throw new Error("missing ffmpeg");
  };

  await voice.shortcut();

  assert.equal(voice.snapshot().phase, "idle");
  assert.equal(world.toasts.length, 1);
  assert.equal(world.toasts[0].body, "missing ffmpeg");
});
