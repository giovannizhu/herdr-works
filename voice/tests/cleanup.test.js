import { test } from "node:test";
import assert from "node:assert/strict";
import { createDictationController } from "../mods/voice/core/dictation.js";
import { CLAUDE, CODEX, createFakeClock, createFakeHost } from "./helpers/fake-host.js";

function setup(options) {
  const world = createFakeHost({ focus: CLAUDE, ...options });
  const voice = createDictationController({ host: world.host, clock: createFakeClock() });
  return { world, voice };
}

async function dictate(world, voice, words) {
  await voice.shortcut();
  world.say(words);
  await voice.shortcut();
}

test("Chinese comes out Traditional when the first Chinese language macOS prefers is zh-Hant", async () => {
  const { world, voice } = setup({ languages: ["en-US", "zh-Hant-HK", "zh-Hans-HK"] });

  await dictate(world, voice, "这个测试");

  assert.equal(world.input(CLAUDE), "這個測試");
});

test("Chinese comes out Simplified when the first Chinese language macOS prefers is zh-Hans", async () => {
  const { world, voice } = setup({ languages: ["en-GB", "zh-Hans-CN", "zh-Hant-TW"] });

  await dictate(world, voice, "這個測試");

  assert.equal(world.input(CLAUDE), "这个测试");
});

test("an old region-only tag counts: zh-TW gives Traditional", async () => {
  const { world, voice } = setup({ languages: ["zh-TW"] });

  await dictate(world, voice, "这个测试");

  assert.equal(world.input(CLAUDE), "這個測試");
});

test("with no Chinese language in the list, Chinese is left as the Engine wrote it", async () => {
  const { world, voice } = setup({ languages: ["en-US", "ja-JP"] });

  await dictate(world, voice, "这個测試");

  assert.equal(world.input(CLAUDE), "这個测試");
});

test("every Dictation follows the same script: no flipping between clips", async () => {
  const { world, voice } = setup({ languages: ["en-US", "zh-Hant-HK", "zh-Hans-HK"] });

  for (const clip of ["这个", "測試", "运行组件"]) {
    await dictate(world, voice, clip);
  }

  assert.equal(world.input(CLAUDE), "這個測試運行組件");
});

test("a space goes between Chinese and Latin letters or digits, and runs of spaces collapse", async () => {
  const { world, voice } = setup({ languages: ["zh-Hans-CN"] });

  await dictate(world, voice, "跑一下npm test,然后看3个   failing的case");

  assert.equal(world.input(CLAUDE), "跑一下 npm test,然后看 3 个 failing 的 case");
});

test("no space is added next to Chinese punctuation", async () => {
  const { world, voice } = setup({ languages: ["en-US"] });

  await dictate(world, voice, "先跑npm test，再看README。");

  assert.equal(world.input(CLAUDE), "先跑 npm test，再看 README。");
});

test("consecutive Segments join with one space between Latin words", async () => {
  const { world, voice } = setup();

  await dictate(world, voice, "Run the tests.");
  await dictate(world, voice, "Then deploy");

  assert.equal(world.input(CLAUDE), "Run the tests. Then deploy");
});

test("consecutive Segments join with no space between two Chinese characters or after Chinese punctuation", async () => {
  const { world, voice } = setup({ languages: ["zh-Hans-CN"] });

  await dictate(world, voice, "先跑测试");
  await dictate(world, voice, "然后部署。");
  await dictate(world, voice, "README 也改一下，");
  await dictate(world, voice, "OK");

  assert.equal(world.input(CLAUDE), "先跑测试然后部署。README 也改一下，OK");
});

test("a Segment between Chinese and Latin joins with one space", async () => {
  const { world, voice } = setup({ languages: ["zh-Hans-CN"] });

  await dictate(world, voice, "先跑");
  await dictate(world, voice, "npm test");
  await dictate(world, voice, "然后部署");

  assert.equal(world.input(CLAUDE), "先跑 npm test 然后部署");
});

test("Segments that waited for the Target join the same way when they land", async () => {
  const { world, voice } = setup();

  await dictate(world, voice, "fix the login bug");
  await voice.shortcut();
  world.focus(CODEX);
  world.say("and add a test");
  await voice.shortcut();
  world.focus(CLAUDE);
  await voice.shortcut();
  world.focus(CODEX);
  world.say("then open a PR");
  await voice.shortcut();
  world.focus(CLAUDE);
  await voice.focusChanged();

  assert.equal(world.input(CLAUDE), "fix the login bug and add a test then open a PR");
});

test("words for another agent in between do not change how a Target's Segments join", async () => {
  const { world, voice } = setup();

  await dictate(world, voice, "hello");
  world.focus(CODEX);
  await dictate(world, voice, "something else");
  world.focus(CLAUDE);
  await dictate(world, voice, "world");

  assert.equal(world.input(CLAUDE), "hello world");
  assert.equal(world.input(CODEX), "something else");
});

test("words dropped with Discard never decide how the next Segment joins", async () => {
  const { world, voice } = setup();

  await dictate(world, voice, "先跑");
  await voice.shortcut();
  world.focus(CODEX);
  world.say("npm test");
  await voice.shortcut();
  await voice.discardPending();
  world.focus(CLAUDE);
  await dictate(world, voice, "然后部署");

  assert.equal(world.input(CLAUDE), "先跑然后部署");
});

test("while streaming, the Preview and every Segment are cleaned up and recognized with the Hint", async () => {
  const world = createFakeHost({
    focus: CLAUDE,
    languages: ["en-US", "zh-Hant-HK"],
    repos: { [CLAUDE.terminal]: { branch: "feat/cart", files: [] } },
  });
  const clock = createFakeClock();
  const voice = createDictationController({ host: world.host, clock });
  const tick = async () => {
    clock.advance(600);
    await voice.tick();
  };

  await voice.shortcut();
  world.say("这个测试", { seconds: 2 });
  await tick();
  assert.equal(voice.snapshot().preview, "這個測試");

  world.pause(1);
  await tick();
  world.say("跑npm test", { seconds: 2 });
  await voice.shortcut();

  assert.equal(world.input(CLAUDE), "這個測試跑 npm test");
  assert.ok(world.hints.length >= 3);
  assert.ok(world.hints.every((hint) => hint.includes("feat/cart")));
  assert.equal(world.gitReads.length, 1, "git is read once per Dictation");
});
