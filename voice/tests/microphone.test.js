import { test } from "node:test";
import assert from "node:assert/strict";
import { createDictationController } from "../mods/voice/core/dictation.js";
import { CLAUDE, ZSH, createFakeClock, createFakeHost } from "./helpers/fake-host.js";

function setup(options) {
  const world = createFakeHost(options);
  const clock = createFakeClock();
  const voice = createDictationController({ host: world.host, clock });
  return { world, clock, voice };
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

test("the first Dictation asks macOS for the microphone and waits, recording nothing yet", async () => {
  const { world, voice } = setup({ focus: CLAUDE, mic: "unknown" });

  voice.shortcut();
  await settle();

  assert.equal(world.micAsking(), true);
  assert.equal(voice.snapshot().phase, "asking");
  assert.equal(voice.snapshot().target, "claude · api");
  assert.equal(world.isRecording(), false);
});

test("allowing the microphone starts listening at once, for the Target the shortcut was pressed in", async () => {
  const { world, voice } = setup({ focus: CLAUDE, mic: "unknown" });
  const first = voice.shortcut();
  await settle();

  world.answerMic(true);
  await first;

  assert.equal(voice.snapshot().phase, "listening");
  assert.equal(world.isRecording(), true);
  world.say("allowed and talking");
  await voice.shortcut();
  assert.equal(world.input(CLAUDE), "allowed and talking");
  assert.deepEqual(world.toasts, []);
});

test("denying the microphone records nothing and says where to turn it on", async () => {
  const { world, voice } = setup({ focus: CLAUDE, mic: "unknown" });
  const first = voice.shortcut();
  await settle();

  world.answerMic(false);
  await first;

  assert.equal(voice.snapshot().phase, "idle");
  assert.equal(world.isRecording(), false);
  assert.equal(world.toasts.length, 1);
  assert.match(world.toasts[0].title, /microphone/i);
  assert.equal(world.toasts[0].body, "Turn it on in System Settings › Privacy & Security › Microphone.");
});

test("with the microphone already denied, the shortcut shows that toast without asking again", async () => {
  const { world, voice } = setup({ focus: CLAUDE, mic: "denied" });

  await voice.shortcut();

  assert.equal(world.micAsking(), false);
  assert.equal(voice.snapshot().phase, "idle");
  assert.equal(world.isRecording(), false);
  assert.equal(world.toasts[0].body, "Turn it on in System Settings › Privacy & Security › Microphone.");
});

test("the shortcut while macOS asks gives up the Dictation; allowing later starts nothing", async () => {
  const { world, voice } = setup({ focus: CLAUDE, mic: "unknown" });
  const first = voice.shortcut();
  await settle();

  await voice.shortcut();
  assert.equal(voice.snapshot().phase, "idle");

  world.answerMic(true);
  await first;
  assert.equal(voice.snapshot().phase, "idle");
  assert.equal(world.isRecording(), false);

  await voice.shortcut();
  assert.equal(voice.snapshot().phase, "listening");
});

test("on a shell, the refusal comes before any microphone prompt", async () => {
  const { world, voice } = setup({ focus: ZSH, mic: "unknown" });

  await voice.shortcut();

  assert.equal(world.micAsking(), false);
  assert.match(world.toasts[0].title, /agent/i);
});

test("letting go of the mic to answer the macOS prompt keeps the Dictation: allowing starts listening", async () => {
  const { world, clock, voice } = setup({ focus: CLAUDE, mic: "unknown" });
  const pressing = voice.press();
  await settle();
  assert.equal(voice.snapshot().phase, "asking");

  clock.advance(1_500);
  await voice.release();
  world.answerMic(true);
  await pressing;

  assert.equal(voice.snapshot().phase, "listening");
  assert.equal(world.isRecording(), true);
});

for (const [how, giveUp] of [
  ["the stop button", (voice) => voice.press()],
  ["✕", (voice) => voice.cancel()],
]) {
  test(`${how} while macOS asks gives up the Dictation; allowing later starts nothing`, async () => {
    const { world, voice } = setup({ focus: CLAUDE, mic: "unknown" });
    const first = voice.shortcut();
    await settle();

    await giveUp(voice);
    assert.equal(voice.snapshot().phase, "idle");

    world.answerMic(true);
    await first;
    assert.equal(voice.snapshot().phase, "idle");
    assert.equal(world.isRecording(), false);
    assert.deepEqual(world.toasts, []);
  });
}
