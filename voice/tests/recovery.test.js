// Recovering from the world changing under a running Dictation: focus that
// leaves and returns while a paste is tried, an Engine that died while Voice thought it warm, and a
// paste that fails outright. Words are never lost and the Dictation goes on where it can.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createDictationController } from "../mods/voice/core/dictation.js";
import { createSettingsController } from "../mods/voice/core/settings.js";
import { CLAUDE, ZSH, createFakeClock, createFakeHost } from "./helpers/fake-host.js";

function setup(options) {
  const world = createFakeHost(options);
  const clock = createFakeClock();
  const voice = createDictationController({ host: world.host, clock });
  return { world, clock, voice };
}

// Voice settings, open next to the Capsule: they share its state, its Engine and its model files.
// Voice settings removing the model in use (confirmed), beside the Capsule.
async function removeModelInUse(world) {
  const settings = createSettingsController({ host: world.settingsHost });
  await settings.load();
  await settings.removeModel();
  await settings.confirmRemove();
}

async function tickAfter(clock, voice, ms = 600) {
  clock.advance(ms);
  await voice.tick();
}

test("focus that leaves and comes back while a Segment is being pasted still gets that Segment, and the next ones", async () => {
  const { world, clock, voice } = setup({ focus: CLAUDE });
  await voice.shortcut();
  world.say("Run the tests.", { seconds: 2 });
  world.pause(1);

  // The person clicks zsh just as the paste is tried, and claude again before Voice notices.
  let once = true;
  world.beforePaste(() => {
    if (!once) return;
    once = false;
    world.focus(ZSH);
    queueMicrotask(() => {
      world.focus(CLAUDE);
      voice.focusChanged();
    });
  });
  await tickAfter(clock, voice);
  assert.equal(world.input(CLAUDE), "Run the tests.");
  assert.equal(voice.snapshot().waiting, null);

  // Later Segments land at once too; none of them waits.
  world.say("Then commit.", { seconds: 2 });
  world.pause(1);
  await tickAfter(clock, voice);
  assert.equal(world.input(CLAUDE), "Run the tests. Then commit.");
  assert.equal(voice.snapshot().pending, 0);
});

test("a paste that fails keeps its Segment waiting, says so, and the Dictation goes on", async () => {
  const { world, clock, voice } = setup({ focus: CLAUDE });
  await voice.shortcut();
  world.say("Check the logs.", { seconds: 2 });
  world.pause(1);
  world.failNextPaste("osascript: the pasteboard is busy");
  await tickAfter(clock, voice);

  assert.equal(voice.snapshot().phase, "listening");
  assert.equal(world.input(CLAUDE), "");
  assert.deepEqual(voice.snapshot().waiting, { count: 1, target: "claude · api" });
  assert.equal(world.toasts.length, 1);
  assert.match(world.toasts[0].title, /paste/i);
  assert.doesNotMatch(world.toasts[0].title, /recognize/i);

  // Focusing the Target again pastes the waiting words, then the next ones, in order.
  world.focus(ZSH);
  await voice.focusChanged();
  world.focus(CLAUDE);
  await voice.focusChanged();
  world.say("Then retry.", { seconds: 2 });
  await voice.shortcut();
  assert.equal(world.input(CLAUDE), "Check the logs. Then retry.");
  assert.equal(voice.snapshot().waiting, null);
});

test("an Engine that died while Voice thought it warm is started again, and no words are lost", async () => {
  const { world, clock, voice } = setup({ focus: CLAUDE });
  await voice.shortcut();
  world.say("First part.", { seconds: 2 });
  world.pause(1);
  await tickAfter(clock, voice);
  assert.equal(world.input(CLAUDE), "First part.");

  world.crashEngine();
  world.say("Second part.", { seconds: 2 });
  world.pause(1);
  await tickAfter(clock, voice);
  // Still listening, no toast: the Capsule shows the Engine starting, as on a cold start.
  assert.equal(voice.snapshot().phase, "listening");
  assert.equal(world.toasts.length, 0);
  assert.equal(world.engineStarts(), 2);

  world.say("Third part.", { seconds: 2 });
  await voice.shortcut();
  assert.equal(world.input(CLAUDE), "First part. Second part. Third part.");
  assert.equal(world.toasts.length, 0);
});

test("an Engine stopped elsewhere (Voice settings removing the model) is known to be off at once", async () => {
  const { world, clock, voice } = setup({ focus: CLAUDE });
  await voice.shortcut();
  world.say("hello");
  await voice.shortcut();
  assert.equal(voice.snapshot().engine, "warm");

  await removeModelInUse(world);
  await voice.tick();
  assert.equal(voice.snapshot().engine, "off");
});

test("the model removed in the middle of a Dictation offers Set up instead of a recognition error", async () => {
  const { world, clock, voice } = setup({ focus: CLAUDE });
  await voice.shortcut();
  world.say("Before.", { seconds: 2 });
  world.pause(1);
  await tickAfter(clock, voice);
  assert.equal(world.input(CLAUDE), "Before.");

  await removeModelInUse(world);
  world.say("After.", { seconds: 2 });
  world.pause(1);
  await tickAfter(clock, voice);
  assert.equal(voice.snapshot().phase, "idle");
  assert.equal(voice.snapshot().setup?.status, "offer");
  assert.equal(world.toasts.length, 0);
});
