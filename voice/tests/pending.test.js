// Focus moving away during a Dictation: Pending Segments, their flush, Discard, the refusal
// while words wait for another Target, stopping from any pane, and the dimmed Capsule.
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

// Lets the Preview interval pass, then runs one tick.
async function tickAfter(clock, voice, ms = 600) {
  clock.advance(ms);
  await voice.tick();
}

// The person clicks another pane: Herdr re-renders and the Capsule tells the controller.
async function click(world, voice, terminal) {
  world.focus(terminal);
  await voice.focusChanged();
}

test("focus moves away: words wait for the Target, never land elsewhere, and flush in order when it is focused again", async () => {
  const { world, clock, voice } = setup({ focus: CLAUDE });

  // Press the shortcut in claude, say a sentence and pause: it is committed at once.
  await voice.shortcut();
  world.say("Run the linter first.", { seconds: 2 });
  world.pause(1);
  await tickAfter(clock, voice);
  assert.equal(world.input(CLAUDE), "Run the linter first.");

  // Click zsh, say another sentence and pause: it waits for claude.
  await click(world, voice, ZSH);
  world.say("Then fix the errors.", { seconds: 2 });
  world.pause(1);
  await tickAfter(clock, voice);
  assert.equal(world.input(ZSH), "");
  assert.deepEqual(voice.snapshot().waiting, { count: 1, target: "claude · api" });

  // Click codex, another agent: still waiting, nothing pasted there.
  await click(world, voice, CODEX);
  world.say("And update the readme.", { seconds: 2 });
  // The shortcut in codex stops the Dictation; its last words wait too.
  await voice.shortcut();
  assert.equal(voice.snapshot().phase, "idle");
  assert.equal(world.isRecording(), false);
  assert.equal(world.input(CODEX), "");
  assert.deepEqual(voice.snapshot().waiting, { count: 2, target: "claude · api" });

  // The shortcut again in codex: refused with a toast, nothing recorded.
  await voice.shortcut();
  assert.equal(voice.snapshot().phase, "idle");
  assert.equal(world.isRecording(), false);
  assert.equal(world.toasts.length, 1);
  assert.match(`${world.toasts[0].title} ${world.toasts[0].body}`, /claude · api/);
  assert.match(world.toasts[0].body, /discard/i);

  // Click claude: the waiting Segments land in the order spoken.
  await click(world, voice, CLAUDE);
  assert.equal(world.input(CLAUDE), "Run the linter first. Then fix the errors. And update the readme.");
  assert.equal(world.input(CODEX), "");
  assert.equal(voice.snapshot().waiting, null);
});

test("Discard drops the waiting words: nothing lands when the Target is focused, and another agent can be dictated to", async () => {
  const { world, voice } = setup({ focus: CLAUDE });
  await voice.shortcut();
  await click(world, voice, CODEX);
  world.say("never mind this");
  await voice.shortcut();
  assert.equal(voice.snapshot().waiting.count, 1);

  await voice.discardPending();
  assert.equal(voice.snapshot().waiting, null);

  await voice.shortcut();
  assert.equal(voice.snapshot().phase, "listening");
  assert.equal(voice.snapshot().target, "codex · web");
  world.say("run the tests");
  await voice.shortcut();
  assert.equal(world.input(CODEX), "run the tests");

  await click(world, voice, CLAUDE);
  assert.equal(world.input(CLAUDE), "");
  assert.deepEqual(world.toasts, []);
});

test("Discard during a Dictation drops only the words waiting so far; later words still wait for the Target", async () => {
  const { world, clock, voice } = setup({ focus: CLAUDE });
  await voice.shortcut();
  await click(world, voice, ZSH);
  world.say("drop this", { seconds: 1 });
  world.pause(1);
  await tickAfter(clock, voice);
  assert.equal(voice.snapshot().waiting.count, 1);

  await voice.discardPending();
  assert.equal(voice.snapshot().phase, "listening", "Discard does not stop the Dictation");
  world.say("keep this", { seconds: 1 });
  await voice.shortcut();

  await click(world, voice, CLAUDE);
  assert.equal(world.input(CLAUDE), "keep this");
});

test("the shortcut in any pane stops the Dictation, even a shell or a mod, and refuses nothing", async () => {
  for (const away of [ZSH, null, { terminal: null, isAgent: false, label: "A mod", machine: null }]) {
    const { world, voice } = setup({ focus: CLAUDE });
    await voice.shortcut();
    world.say("stop from anywhere");
    world.focus(away);
    await voice.shortcut();

    assert.equal(voice.snapshot().phase, "idle");
    assert.equal(world.isRecording(), false);
    assert.deepEqual(world.toasts, []);
    await click(world, voice, CLAUDE);
    assert.equal(world.input(CLAUDE), "stop from anywhere");
  }
});

test("a tap on the Capsule's stop button stops the Dictation while a shell has focus", async () => {
  const { world, voice } = setup({ focus: CLAUDE });
  await voice.shortcut();
  world.say("tapped stop");
  await click(world, voice, ZSH);
  await voice.press();
  await voice.release();

  assert.equal(voice.snapshot().phase, "idle");
  assert.equal(world.isRecording(), false);
  assert.deepEqual(world.toasts, []);
});

test("the Capsule is dimmed while idle with focus off an agent; pressing it then only shows a toast", async () => {
  const { world, clock, voice } = setup({ focus: CLAUDE });
  assert.equal(voice.snapshot().dimmed, false);

  await click(world, voice, ZSH);
  assert.equal(voice.snapshot().dimmed, true);
  await voice.press();
  clock.advance(1000);
  await voice.release();
  assert.equal(voice.snapshot().phase, "idle");
  assert.equal(world.isRecording(), false);
  assert.equal(world.toasts.length, 1);

  await click(world, voice, CLAUDE);
  await voice.press();
  assert.equal(voice.snapshot().dimmed, false);
  await click(world, voice, ZSH);
  assert.equal(voice.snapshot().dimmed, false, "a running Dictation keeps its stop button bright");
});
