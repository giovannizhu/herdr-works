import { test } from "node:test";
import assert from "node:assert/strict";
import { createDictationController } from "../mods/voice/core/dictation.js";
import { CLAUDE, CODEX, ZSH, createFakeClock, createFakeHost } from "./helpers/fake-host.js";

function setup(options) {
  const world = createFakeHost(options);
  const clock = createFakeClock();
  const voice = createDictationController({ host: world.host, clock });
  return { world, clock, voice };
}

test("the shortcut on a shell refuses to start and says why in a toast", async () => {
  const { world, voice } = setup({ focus: ZSH });

  await voice.shortcut();

  assert.equal(voice.snapshot().phase, "idle");
  assert.equal(world.isRecording(), false);
  assert.equal(world.toasts.length, 1);
  assert.match(world.toasts[0].title, /agent/i);
  assert.match(world.toasts[0].body, /zsh/);
});

test("shortcut, talk, shortcut: the words land in the Target's input box", async () => {
  const { world, voice } = setup({ focus: CLAUDE });

  await voice.shortcut();
  assert.equal(voice.snapshot().phase, "listening");
  assert.equal(voice.snapshot().target, "claude · api");
  assert.equal(world.isRecording(), true);

  world.say(" Please refactor the order list component.\n");
  await voice.shortcut();

  assert.equal(world.input(CLAUDE), "Please refactor the order list component.");
  assert.equal(voice.snapshot().phase, "idle");
  assert.equal(world.isRecording(), false);
  assert.deepEqual(world.toasts, []);
});

test("words finished while another agent has focus wait for the Target and land when it is focused again", async () => {
  const { world, voice } = setup({ focus: CLAUDE });

  await voice.shortcut();
  world.focus(CODEX);
  world.say("run the tests");
  await voice.shortcut();

  assert.equal(world.input(CODEX), "");
  assert.equal(world.input(CLAUDE), "");
  assert.equal(voice.snapshot().pending, 1);

  world.focus(ZSH);
  await voice.focusChanged();
  assert.equal(world.input(ZSH), "");

  world.focus(CLAUDE);
  await voice.focusChanged();
  assert.equal(world.input(CLAUDE), "run the tests");
  assert.equal(voice.snapshot().pending, 0);
});

test("focus moving away in the instant before the paste keeps the words for the Target", async () => {
  const { world, voice } = setup({ focus: CLAUDE });

  await voice.shortcut();
  world.say("hello there");
  world.beforePaste(() => world.focus(CODEX));
  await voice.shortcut();
  world.beforePaste(null);

  assert.equal(world.input(CODEX), "");
  assert.equal(voice.snapshot().pending, 1);

  world.focus(CLAUDE);
  await voice.focusChanged();
  assert.equal(world.input(CLAUDE), "hello there");
});

test("Voice never presses Enter: line breaks the Engine returns never reach the input box", async () => {
  const { world, voice } = setup({ focus: CLAUDE });

  await voice.shortcut();
  world.say(" Fix the build.\nThen run lint.\r\n");
  await voice.shortcut();

  assert.equal(world.input(CLAUDE), "Fix the build. Then run lint.");
  assert.doesNotMatch(world.input(CLAUDE), /[\r\n]/);
});

test("a Dictation with nothing said commits nothing", async () => {
  const { world, voice } = setup({ focus: CLAUDE });

  await voice.shortcut();
  world.say("\n");
  await voice.shortcut();

  assert.equal(world.input(CLAUDE), "");
  assert.equal(voice.snapshot().pending, 0);
  assert.equal(voice.snapshot().phase, "idle");
});

test("the Engine starts on the first Dictation, while the person is still talking", async () => {
  const { world, voice } = setup({ focus: CLAUDE });
  await voice.tick();
  assert.equal(world.engineRunning(), false);

  await voice.shortcut();
  assert.equal(world.engineRunning(), true);

  world.say("one");
  await voice.shortcut();
  await voice.shortcut();
  world.say("two");
  await voice.shortcut();

  assert.equal(world.input(CLAUDE), "one two");
  assert.equal(world.engineStarts(), 1);
});

test("the Engine stops after 10 minutes without a Dictation, and starts again for the next one", async () => {
  const { world, clock, voice } = setup({ focus: CLAUDE });
  await voice.shortcut();
  world.say("hello");
  await voice.shortcut();

  clock.advance(9 * 60_000 + 59_000);
  await voice.tick();
  assert.equal(world.engineRunning(), true);

  clock.advance(1_000);
  await voice.tick();
  assert.equal(world.engineRunning(), false);

  await voice.shortcut();
  assert.equal(world.engineRunning(), true);
});

test("idle time counts from the end of the last Dictation, not its start", async () => {
  const { world, clock, voice } = setup({ focus: CLAUDE });
  await voice.shortcut();
  world.say("first");
  await voice.shortcut();

  clock.advance(8 * 60_000);
  await voice.shortcut();
  clock.advance(4 * 60_000);
  await voice.tick();
  assert.equal(world.engineRunning(), true);
  world.say("second");
  await voice.shortcut();

  clock.advance(9 * 60_000);
  await voice.tick();
  assert.equal(world.engineRunning(), true);
  assert.equal(world.input(CLAUDE), "first second");
});

test("a layout switch mid-Dictation stops the recording, and the next Capsule copy finishes it", async () => {
  const { world, clock, voice } = setup({ focus: CLAUDE });
  await voice.shortcut();
  world.say("keep my words");

  await voice.close();
  assert.equal(world.isRecording(), false);
  assert.equal(world.input(CLAUDE), "");
  assert.equal(world.engineRunning(), true, "a layout switch keeps the Engine warm");

  clock.advance(800);
  const next = createDictationController({ host: world.host, clock });
  await next.resume();

  assert.equal(world.input(CLAUDE), "keep my words");
  assert.equal(next.snapshot().phase, "idle");

  await next.resume();
  assert.equal(world.input(CLAUDE), "keep my words", "a handed-over recording is finished once");
});

test("a handed-over recording whose Target lost focus waits for it", async () => {
  const { world, clock, voice } = setup({ focus: CLAUDE });
  await voice.shortcut();
  world.say("later please");
  await voice.close();

  world.focus(ZSH);
  const next = createDictationController({ host: world.host, clock });
  await next.resume();
  assert.equal(world.input(ZSH), "");
  assert.equal(next.snapshot().pending, 1);

  world.focus(CLAUDE);
  await next.focusChanged();
  assert.equal(world.input(CLAUDE), "later please");
});

test("a recording handed over long ago (Herdr quit mid-Dictation) is dropped, not pasted", async () => {
  const { world, clock, voice } = setup({ focus: CLAUDE });
  await voice.shortcut();
  world.say("stale words");
  await voice.close();

  clock.advance(60 * 60_000);
  const next = createDictationController({ host: world.host, clock });
  await next.resume();

  assert.equal(world.input(CLAUDE), "");
  assert.equal(next.snapshot().pending, 0);
});

test("a recording left behind without a handoff (Herdr quit before it was stored) is deleted by the next copy", async () => {
  const { world, clock, voice } = setup({ focus: CLAUDE });
  await voice.shortcut();
  world.say("orphan words");
  await voice.close();
  world.host.store.set("handoff", null);

  const next = createDictationController({ host: world.host, clock });
  await next.resume();

  assert.equal(world.recordingsLeft(), 0);
  assert.equal(world.input(CLAUDE), "");
});

// Streaming: while listening, each tick (about every 0.6 s) looks at the audio since the last
// Segment boundary. A pause ends the Segment and commits it; otherwise the Preview is refreshed.

// Lets the Preview interval pass, then runs one tick.
async function tickAfter(clock, voice, ms = 600) {
  clock.advance(ms);
  await voice.tick();
}

test("while the person talks, the Preview shows the words heard so far and grows", async () => {
  const { world, clock, voice } = setup({ focus: CLAUDE });
  await voice.shortcut();
  assert.equal(voice.snapshot().preview, "");

  world.say("please open the order list", { seconds: 2 });
  await tickAfter(clock, voice);
  assert.equal(voice.snapshot().preview, "please open the order list");

  world.say("component and add a spinner", { seconds: 2 });
  await tickAfter(clock, voice);
  assert.equal(voice.snapshot().preview, "please open the order list component and add a spinner");
  assert.equal(world.input(CLAUDE), "", "the Preview is never typed into the Target");
});

test("each pause commits the finished Segment at once, while the person keeps talking", async () => {
  const { world, clock, voice } = setup({ focus: CLAUDE });
  await voice.shortcut();

  world.say("Open the order list.", { seconds: 2 });
  world.pause(0.8);
  await tickAfter(clock, voice);
  assert.deepEqual(world.pastes.map((p) => p.text), ["Open the order list."]);
  assert.equal(voice.snapshot().phase, "listening");
  assert.equal(voice.snapshot().preview, "");

  world.say("Add a spinner.", { seconds: 2 });
  await tickAfter(clock, voice);
  assert.equal(voice.snapshot().preview, "Add a spinner.");
  assert.equal(world.pastes.length, 1, "no Commit while the person is still talking");

  world.pause(1);
  await tickAfter(clock, voice);
  await tickAfter(clock, voice);
  assert.deepEqual(world.pastes.map((p) => p.text), ["Open the order list.", " Add a spinner."]);
});

test("a pause shorter than 0.7 s does not end the Segment", async () => {
  const { world, clock, voice } = setup({ focus: CLAUDE });
  await voice.shortcut();

  world.say("run the", { seconds: 1 });
  world.pause(0.5);
  world.say("tests", { seconds: 1 });
  await tickAfter(clock, voice);

  assert.equal(world.pastes.length, 0);
  assert.equal(voice.snapshot().preview, "run the tests");
});

test("the Preview refreshes about every 0.6 s, not on every tick", async () => {
  const { world, clock, voice } = setup({ focus: CLAUDE });
  await voice.shortcut();

  world.say("run the tests", { seconds: 2 });
  await tickAfter(clock, voice, 300);
  assert.equal(voice.snapshot().preview, "");
  await tickAfter(clock, voice, 300);
  assert.equal(voice.snapshot().preview, "run the tests");

  world.say("again", { seconds: 1 });
  await tickAfter(clock, voice, 200);
  assert.equal(voice.snapshot().preview, "run the tests");
  await tickAfter(clock, voice, 400);
  assert.equal(voice.snapshot().preview, "run the tests again");
});

test("the Engine's correction mid-sentence happens only in the Preview; the Target gets only the final words", async () => {
  const { world, clock, voice } = setup({ focus: CLAUDE });
  await voice.shortcut();

  world.say("跑一下 npm test", { seconds: 2, early: "跑到这个中央" });
  // A pass while the sentence is still being spoken hears only its start.
  const { host } = world;
  const read = host.recorder.read;
  host.recorder.read = (audio, from, to) => read(audio, from, to ?? from + 1);
  await tickAfter(clock, voice);
  assert.equal(voice.snapshot().preview, "跑到这个中央");
  host.recorder.read = read;

  await tickAfter(clock, voice);
  assert.equal(voice.snapshot().preview, "跑一下 npm test");
  world.pause(1);
  await tickAfter(clock, voice);
  assert.deepEqual(world.pastes.map((p) => p.text), ["跑一下 npm test"]);
});

test("silence produces no text at all", async () => {
  const { world, clock, voice } = setup({ focus: CLAUDE });
  await voice.shortcut();

  for (let i = 0; i < 5; i += 1) {
    world.pause(0.6);
    await tickAfter(clock, voice);
    assert.equal(voice.snapshot().preview, "");
  }
  await voice.shortcut();

  assert.equal(world.input(CLAUDE), "", "silence never reaches the Engine, which would make words up");
  assert.equal(world.pastes.length, 0);
  assert.equal(voice.snapshot().pending, 0);
});

test("Segments are committed in the order they were spoken, even when one pass finds several pauses", async () => {
  const { world, clock, voice } = setup({ focus: CLAUDE });
  await voice.shortcut();

  world.say("one.", { seconds: 1 });
  world.pause(1);
  world.say("two.", { seconds: 1 });
  world.pause(1);
  world.say("three.", { seconds: 1 });
  world.pause(1);
  world.say("four", { seconds: 1 });
  await tickAfter(clock, voice);
  assert.deepEqual(world.pastes.map((p) => p.text), ["one.", " two.", " three."]);
  assert.equal(voice.snapshot().preview, "four");

  await voice.shortcut();
  assert.deepEqual(world.pastes.map((p) => p.text), ["one.", " two.", " three.", " four"]);
  assert.equal(world.clipsLeft(), 0, "every clip a pass cut is deleted");
  assert.equal(world.recordingsLeft(), 0);
});

test("stopping commits the words after the last pause once, never the committed ones again", async () => {
  const { world, clock, voice } = setup({ focus: CLAUDE });
  await voice.shortcut();
  world.say("first part.", { seconds: 1 });
  world.pause(1);
  await tickAfter(clock, voice);
  world.say("second part", { seconds: 1 });

  await voice.shortcut();

  assert.deepEqual(world.pastes.map((p) => p.text), ["first part.", " second part"]);
  assert.equal(voice.snapshot().phase, "idle");
  assert.equal(voice.snapshot().preview, "");
});

test("a layout switch after some Commits hands over only the words not yet committed", async () => {
  const { world, clock, voice } = setup({ focus: CLAUDE });
  await voice.shortcut();
  world.say("already in.", { seconds: 1 });
  world.pause(1);
  await tickAfter(clock, voice);
  world.say("still to come", { seconds: 1 });

  await voice.close();
  const next = createDictationController({ host: world.host, clock });
  await next.resume();

  assert.deepEqual(world.pastes.map((p) => p.text), ["already in.", " still to come"]);
});

test("a layout switch while a pass is recognizing a Segment still commits that Segment exactly once", async () => {
  const { world, clock, voice } = setup({ focus: CLAUDE });
  await voice.shortcut();
  world.say("only once.", { seconds: 1 });
  world.pause(1);
  let closing = null;
  world.duringRecognition(() => {
    world.duringRecognition(null);
    closing = voice.close();
  });
  await tickAfter(clock, voice);
  await closing;

  const next = createDictationController({ host: world.host, clock });
  await next.resume();

  assert.deepEqual(world.pastes.map((p) => p.text), ["only once."]);
});
