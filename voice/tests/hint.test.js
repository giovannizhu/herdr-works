import { test } from "node:test";
import assert from "node:assert/strict";
import { createDictationController } from "../mods/voice/core/dictation.js";
import { CLAUDE, REMOTE, createFakeClock, createFakeHost } from "./helpers/fake-host.js";

function setup(options) {
  const world = createFakeHost({ focus: CLAUDE, ...options });
  const voice = createDictationController({ host: world.host, clock: createFakeClock() });
  return { world, voice };
}

async function dictate(world, voice, words = "ok") {
  await voice.shortcut();
  world.say(words);
  await voice.shortcut();
}

// Where each part starts in the Hint, or -1.
const at = (hint, part) => hint.indexOf(part);

test("the Hint gives the Engine a bilingual lead-in, the branch, recent file names, then the Vocabulary", async () => {
  const { world, voice } = setup({
    repos: { t1: { branch: "feat/order-list", files: ["OrderList.tsx", "useOrders.ts"] } },
    vocabulary: ["Herdr", "Zustand"],
  });

  await dictate(world, voice);

  const [hint] = world.hints;
  assert.match(hint, /\p{Script=Han}/u, "the lead-in has Chinese");
  assert.match(hint, /[A-Za-z]{4,}.*[A-Za-z]{4,}/, "and English");
  const parts = ["feat/order-list", "OrderList.tsx", "useOrders.ts", "Herdr", "Zustand"].map((p) => at(hint, p));
  assert.ok(parts.every((i) => i > 0), `every part is in ${hint}`);
  assert.deepEqual([...parts].sort((a, b) => a - b), parts, "in that order");
});

test("outside a git repo the Hint is the lead-in and the Vocabulary", async () => {
  const { world, voice } = setup({ vocabulary: ["Herdr"] });

  await dictate(world, voice);

  assert.ok(at(world.hints[0], "Herdr") > 0);
  assert.doesNotMatch(world.hints[0], /undefined|null/);
});

test("git facts are read on the Target's machine and folder, once per Dictation", async () => {
  const { world, voice } = setup({ focus: REMOTE, repos: { "devbox/t9": { branch: "fix/remote-cart" } } });

  await voice.shortcut();
  world.say("check the cart");
  await voice.shortcut();

  assert.deepEqual(world.gitReads, [{ terminal: "devbox/t9", machine: "devbox", folder: "/home/dev/shop" }]);
  assert.ok(at(world.hints[0], "fix/remote-cart") > 0);
  assert.equal(world.input(REMOTE), "check the cart");
});

const manyFiles = Array.from({ length: 40 }, (_, i) => `checkout-flow-step-${i}.component.tsx`);

test("a long Hint drops file names first, the latest-changed last, and keeps the branch and Vocabulary", async () => {
  const { world, voice } = setup({
    repos: { t1: { branch: "feat/checkout", files: manyFiles } },
    vocabulary: ["Herdr", "Zustand"],
  });

  await dictate(world, voice);

  const [hint] = world.hints;
  assert.ok(at(hint, "feat/checkout") > 0);
  assert.ok(at(hint, "Herdr") > 0 && at(hint, "Zustand") > 0);
  assert.ok(at(hint, manyFiles[0]) > 0, "the most recently changed file stays");
  assert.equal(at(hint, manyFiles[39]), -1, "the oldest is dropped");
});

const longVocabulary = Array.from({ length: 120 }, (_, i) => `Vocabword${i}`);

test("when the Vocabulary alone fills the Hint, the files go, then the branch, and the Vocabulary is cut last", async () => {
  const { world, voice } = setup({
    repos: { t1: { branch: "feat/checkout", files: ["cart.ts"] } },
    vocabulary: longVocabulary,
  });

  await dictate(world, voice);

  const [hint] = world.hints;
  assert.equal(at(hint, "cart.ts"), -1);
  assert.equal(at(hint, "feat/checkout"), -1);
  assert.ok(at(hint, "Vocabword0") > 0, "the first Vocabulary words stay");
  assert.equal(at(hint, "Vocabword119"), -1, "the last are cut");
});

test("a Vocabulary that fits keeps the branch, dropping only the files", async () => {
  const vocabulary = longVocabulary.slice(0, 25);
  const { world, voice } = setup({ repos: { t1: { branch: "feat/checkout", files: manyFiles } }, vocabulary });

  await dictate(world, voice);

  const [hint] = world.hints;
  assert.ok(at(hint, "feat/checkout") > 0);
  assert.ok(at(hint, "Vocabword24") > 0);
});
