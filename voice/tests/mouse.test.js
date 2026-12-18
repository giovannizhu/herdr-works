// Mouse hold-to-talk and tap on the Capsule's mic button, through the Dictation controller.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createDictationController } from "../mods/voice/core/dictation.js";
import { CLAUDE, ZSH, createFakeClock, createFakeHost } from "./helpers/fake-host.js";

// Each test starts with the Capsule open (it resumes on its first render) on a set-up Mac.
async function setup(options) {
  const world = createFakeHost(options);
  const clock = createFakeClock();
  const voice = createDictationController({ host: world.host, clock });
  await voice.resume();
  return { world, clock, voice };
}

test("hold the mic, talk, release: the words land in the Target", async () => {
  const { world, clock, voice } = await setup({ focus: CLAUDE });

  const pressing = voice.press();
  assert.equal(voice.snapshot().phase, "listening");
  await pressing;
  assert.equal(world.isRecording(), true);

  world.say("open the router file");
  clock.advance(2_000);
  await voice.release();

  assert.equal(world.input(CLAUDE), "open the router file");
  assert.equal(voice.snapshot().phase, "idle");
  assert.equal(world.isRecording(), false);
});

test("a tap (under 350 ms) keeps listening after the release", async () => {
  const { world, clock, voice } = await setup({ focus: CLAUDE });

  await voice.press();
  clock.advance(120);
  await voice.release();

  assert.equal(voice.snapshot().phase, "listening");
  assert.equal(world.isRecording(), true);
  assert.equal(world.input(CLAUDE), "");
});

test("tap, talk, tap again: the second tap stops and the words land", async () => {
  const { world, clock, voice } = await setup({ focus: CLAUDE });

  await voice.press();
  clock.advance(100);
  await voice.release();
  world.say("add a loading state");
  clock.advance(4_000);

  await voice.press();
  clock.advance(90);
  await voice.release();

  assert.equal(world.input(CLAUDE), "add a loading state");
  assert.equal(voice.snapshot().phase, "idle");
  assert.equal(world.isRecording(), false);
  assert.equal(world.toasts.length, 0);
});

test("the 350 ms boundary: 349 ms is a tap, 350 ms is a hold", async () => {
  const tap = await setup({ focus: CLAUDE });
  await tap.voice.press();
  tap.clock.advance(349);
  await tap.voice.release();
  assert.equal(tap.voice.snapshot().phase, "listening");

  const hold = await setup({ focus: CLAUDE });
  await hold.voice.press();
  hold.world.say("rename the hook");
  hold.clock.advance(350);
  await hold.voice.release();
  assert.equal(hold.voice.snapshot().phase, "idle");
  assert.equal(hold.world.input(CLAUDE), "rename the hook");
});

test("a tap then the shortcut stops the Dictation, and the shortcut can start one a tap stops", async () => {
  const { world, clock, voice } = await setup({ focus: CLAUDE });

  await voice.press();
  clock.advance(80);
  await voice.release();
  world.say("first");
  await voice.shortcut();
  assert.equal(voice.snapshot().phase, "idle");
  assert.equal(world.input(CLAUDE), "first");

  await voice.shortcut();
  world.say(" second");
  await voice.press();
  await voice.release();
  assert.equal(voice.snapshot().phase, "idle");
  assert.equal(world.input(CLAUDE), "first second");
});

test("the shortcut during a hold stops it, and the later release starts nothing", async () => {
  const { world, clock, voice } = await setup({ focus: CLAUDE });

  await voice.press();
  world.say("check the logs");
  clock.advance(1_000);
  await voice.shortcut();
  clock.advance(1_000);
  await voice.release();

  assert.equal(world.input(CLAUDE), "check the logs");
  assert.equal(voice.snapshot().phase, "idle");
  assert.equal(world.isRecording(), false);
});

test("a hold on a shell refuses once, and its release starts nothing", async () => {
  const { world, clock, voice } = await setup({ focus: ZSH });

  await voice.press();
  clock.advance(800);
  await voice.release();

  assert.equal(voice.snapshot().phase, "idle");
  assert.equal(world.isRecording(), false);
  assert.equal(world.toasts.length, 1);
});

test("a release with no press on the mic (a drag let go over it) starts nothing", async () => {
  const { world, voice } = await setup({ focus: CLAUDE });

  await voice.release();

  assert.equal(voice.snapshot().phase, "idle");
  assert.equal(world.isRecording(), false);
  assert.deepEqual(world.toasts, []);
});

test("a hold the shortcut ended does not stop the next Dictation when it is finally released", async () => {
  const { world, clock, voice } = await setup({ focus: CLAUDE });

  await voice.press();
  clock.advance(1_000);
  await voice.shortcut();
  await voice.shortcut();
  clock.advance(1_000);
  await voice.release();

  assert.equal(voice.snapshot().phase, "listening");
  assert.equal(world.isRecording(), true);
});
