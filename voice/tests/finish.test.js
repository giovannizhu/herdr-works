// Streaming finish and feedback: the tail pass, ✕, a cold Engine, the level meter,
// the ✓ after a Commit, and the 5-minute cap. Kept apart from dictation.test.js to keep merges small.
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

async function tickAfter(clock, voice, ms = 600) {
  clock.advance(ms);
  await voice.tick();
}

test("✕ throws away the Preview and stops; Segments already committed stay", async () => {
  const { world, clock, voice } = setup({ focus: CLAUDE });
  await voice.shortcut();
  world.say("keep this.", { seconds: 1 });
  world.pause(1);
  await tickAfter(clock, voice);
  world.say("no wait, scrap", { seconds: 1 });
  await tickAfter(clock, voice);
  assert.equal(voice.snapshot().preview, "no wait, scrap");

  await voice.cancel();

  assert.equal(world.input(CLAUDE), "keep this.");
  assert.equal(voice.snapshot().phase, "idle");
  assert.equal(voice.snapshot().preview, "");
  assert.equal(world.isRecording(), false);
  assert.equal(world.recordingsLeft(), 0, "the cancelled recording is deleted");
  assert.deepEqual(world.toasts, []);
});

test("✕ while a Segment is still being recognized throws it away too: nothing lands after ✕", async () => {
  const { world, clock, voice } = setup({ focus: CLAUDE });
  await voice.shortcut();
  world.say("fumbled sentence.", { seconds: 1 });
  world.pause(1);
  let cancelling = null;
  world.duringRecognition(() => {
    world.duringRecognition(null);
    cancelling = voice.cancel();
  });
  await tickAfter(clock, voice);
  await cancelling;

  assert.equal(world.input(CLAUDE), "");
  assert.equal(voice.snapshot().phase, "idle");
  assert.equal(world.recordingsLeft(), 0);
  assert.equal(world.clipsLeft(), 0);
});

test("while the Engine starts cold the Capsule says so, and the words said meanwhile are kept and committed", async () => {
  const { world, clock, voice } = setup({ focus: CLAUDE, coldStart: true });
  const starting = voice.shortcut();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(voice.snapshot().phase, "listening");
  assert.equal(voice.snapshot().engine, "starting");

  world.say("first words.", { seconds: 1 });
  world.pause(1);
  await tickAfter(clock, voice);
  world.say("then more", { seconds: 1 });
  await tickAfter(clock, voice);
  assert.equal(world.input(CLAUDE), "", "nothing is recognized before the Engine is warm");

  world.warmEngine();
  await starting;
  assert.equal(voice.snapshot().engine, "warm");
  await tickAfter(clock, voice);
  assert.equal(world.input(CLAUDE), "first words.");
  assert.equal(voice.snapshot().preview, "then more");

  await voice.shortcut();
  assert.deepEqual(world.pastes.map((p) => p.text), ["first words.", " then more"]);
});

test("stopping while the Engine is still cold waits for it and loses no words", async () => {
  const { world, voice } = setup({ focus: CLAUDE, coldStart: true });
  const starting = voice.shortcut();
  await new Promise((resolve) => setImmediate(resolve));
  world.say("quick note", { seconds: 1 });
  const stopping = voice.shortcut();
  world.warmEngine();
  await Promise.all([starting, stopping]);

  assert.equal(world.input(CLAUDE), "quick note");
  assert.equal(voice.snapshot().phase, "idle");
});

test("✕ during a cold start records nothing more and pastes nothing once the Engine is warm", async () => {
  const { world, voice } = setup({ focus: CLAUDE, coldStart: true });
  const starting = voice.shortcut();
  await new Promise((resolve) => setImmediate(resolve));
  world.say("never mind", { seconds: 1 });
  await voice.cancel();
  world.warmEngine();
  await starting;

  assert.equal(world.input(CLAUDE), "");
  assert.equal(voice.snapshot().phase, "idle");
  assert.equal(world.recordingsLeft(), 0);
  assert.deepEqual(world.toasts, []);
});

test("stopping mid-sentence runs one more pass on the unfinished tail and commits all of it", async () => {
  const { world, clock, voice } = setup({ focus: CLAUDE });
  await voice.shortcut();
  world.say("rename the order service", { seconds: 2, early: "rename the" });
  await tickAfter(clock, voice);
  assert.equal(voice.snapshot().preview, "rename the order service");
  world.say("to checkout service", { seconds: 1, early: "to check" });

  await voice.shortcut();

  assert.equal(world.input(CLAUDE), "rename the order service to checkout service");
});

test("stopping right after a Preview with nothing new said commits that Preview without asking the Engine again", async () => {
  const { world, clock, voice } = setup({ focus: CLAUDE });
  await voice.shortcut();
  world.say("add a loading state", { seconds: 2 });
  await tickAfter(clock, voice);
  assert.equal(voice.snapshot().preview, "add a loading state");
  const asked = world.transcriptions();

  world.pause(0.3);
  await voice.shortcut();

  assert.equal(world.input(CLAUDE), "add a loading state");
  assert.equal(world.transcriptions(), asked, "the tail held no new speech");
});

test("a Dictation stops on its own after 5 minutes, commits what was said and says why", async () => {
  const { world, clock, voice } = setup({ focus: CLAUDE });
  await voice.shortcut();
  world.say("forgot to stop", { seconds: 1 });
  clock.advance(5 * 60_000 - 601);
  await tickAfter(clock, voice);
  assert.equal(voice.snapshot().phase, "listening", "still listening just before 5 minutes");

  await tickAfter(clock, voice, 1);

  assert.equal(voice.snapshot().phase, "idle");
  assert.equal(world.isRecording(), false);
  assert.equal(world.input(CLAUDE), "forgot to stop");
  assert.equal(world.toasts.length, 1);
  assert.match(world.toasts[0].title, /5 minutes/);
});

test("the Capsule shows ✓ for about 600 ms after each Commit", async () => {
  const { world, clock, voice } = setup({ focus: CLAUDE });
  await voice.shortcut();
  world.say("first.", { seconds: 1 });
  await tickAfter(clock, voice);
  assert.equal(voice.snapshot().committed, false, "a Preview is not a Commit");

  world.pause(1);
  await tickAfter(clock, voice);
  assert.equal(world.input(CLAUDE), "first.");
  assert.equal(voice.snapshot().committed, true);
  clock.advance(599);
  assert.equal(voice.snapshot().committed, true);
  clock.advance(1);
  assert.equal(voice.snapshot().committed, false);
});

test("a Pending Segment landing when its Target gets focus also shows ✓", async () => {
  const { world, clock, voice } = setup({ focus: CLAUDE });
  await voice.shortcut();
  world.focus(null);
  world.say("later.", { seconds: 1 });
  await voice.shortcut();
  assert.equal(voice.snapshot().committed, false, "nothing was pasted");

  clock.advance(5_000);
  world.focus(CLAUDE);
  await voice.focusChanged();
  assert.equal(world.input(CLAUDE), "later.");
  assert.equal(voice.snapshot().committed, true);
});

test("the level meter rises while the person talks and drops in a pause", async () => {
  const { world, clock, voice } = setup({ focus: CLAUDE, coldStart: true });
  assert.equal(voice.snapshot().level, 0);
  const starting = voice.shortcut();
  await new Promise((resolve) => setImmediate(resolve));

  world.say("hello", { seconds: 1 });
  await tickAfter(clock, voice, 150);
  assert.ok(voice.snapshot().level > 0.5, "the meter moves even before the Engine is warm");

  world.pause(0.5);
  await tickAfter(clock, voice, 150);
  assert.ok(voice.snapshot().level < 0.2);

  world.warmEngine();
  await starting;
  await voice.shortcut();
  assert.equal(voice.snapshot().level, 0, "no meter once the Dictation is over");
});

test("✕ keeps words already waiting for the Target; they land once it is focused", async () => {
  const { world, clock, voice } = setup({ focus: CLAUDE });
  await voice.shortcut();
  world.focus(null);
  world.say("held.", { seconds: 1 });
  world.pause(1);
  await tickAfter(clock, voice);
  world.say("scrap", { seconds: 1 });
  await tickAfter(clock, voice);

  await voice.cancel();
  assert.equal(voice.snapshot().pending, 1);

  world.focus(CLAUDE);
  await voice.focusChanged();
  assert.equal(world.input(CLAUDE), "held.");
});
