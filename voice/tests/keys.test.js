import test from "node:test";
import assert from "node:assert/strict";

import { isModifierOnly, normalizeChord, withDefaultShortcut } from "../mods/voice/core/keys.js";

const HERDR_DEFAULTS = [
  { section: "global", keys: "cmd-shift-d", action: "pane.split:down" },
  { section: "terminal", keys: "cmd-c", action: "terminal.copy" },
];
const FILE = `{
  "global": { "cmd-shift-d": "pane.split:down" },
  "terminal": { "cmd-c": "terminal.copy" }
}
`;

test("Voice adds ⇧⌘Space for voice.toggle to global and keeps every other binding", () => {
  const next = JSON.parse(withDefaultShortcut(FILE, HERDR_DEFAULTS));
  assert.deepEqual(next, {
    global: { "cmd-shift-d": "pane.split:down", "cmd-shift-space": "voice.toggle" },
    terminal: { "cmd-c": "terminal.copy" },
  });
});

test("a person who already bound voice.toggle anywhere keeps their own key", () => {
  const keys = [...HERDR_DEFAULTS, { section: "global", keys: "cmd-shift-v", action: "voice.toggle" }];
  assert.equal(withDefaultShortcut(FILE, keys), null);
});

test("⇧⌘Space already used in any section (a terminal binding would win) leaves the file alone", () => {
  const keys = [...HERDR_DEFAULTS, { section: "terminal", keys: "cmd-shift-space", action: "send:x" }];
  assert.equal(withDefaultShortcut(FILE, keys), null);
  assert.equal(withDefaultShortcut(`{ "layout:main": { "CMD-SHIFT-SPACE": "tab.new" } }`, []), null);
});

test("a missing or unreadable keys.json is never created or rewritten", () => {
  assert.equal(withDefaultShortcut(null, HERDR_DEFAULTS), null);
  assert.equal(withDefaultShortcut("{ // comment\n }", HERDR_DEFAULTS), null);
  assert.equal(withDefaultShortcut("[]", HERDR_DEFAULTS), null);
});

test("the shortcut recorder waits past modifier-only presses and reads chords in any spelling", () => {
  for (const stroke of ["shift", "cmd-shift", "alt-cmd", "ctrl-alt-shift-cmd", "fn"]) assert.equal(isModifierOnly(stroke), true, stroke);
  for (const stroke of ["cmd-shift-space", "alt-v", "cmd--", "f5"]) assert.equal(isModifierOnly(stroke), false, stroke);
  assert.equal(normalizeChord("shift-cmd-Space"), "cmd-shift-space");
  assert.equal(normalizeChord("cmd--"), "cmd--");
  assert.equal(normalizeChord("option-control-k"), "ctrl-alt-k");
});

test("the show-or-hide default ⌥⇧⌘Space is added beside the dictation one, each only when free", async () => {
  const { DEFAULT_CAPSULE_SHORTCUT } = await import("../mods/voice/core/keys.js");
  const { CAPSULE_ACTION } = await import("../mods/voice/core/capsule.js");
  assert.equal(DEFAULT_CAPSULE_SHORTCUT, "cmd-alt-shift-space");
  const next = JSON.parse(withDefaultShortcut(FILE, HERDR_DEFAULTS, { action: CAPSULE_ACTION, chord: DEFAULT_CAPSULE_SHORTCUT }));
  assert.equal(next.global["cmd-alt-shift-space"], "voice.capsule");
  assert.equal(next.global["cmd-shift-space"], undefined);
  const bound = [...HERDR_DEFAULTS, { section: "global", keys: "cmd-h", action: CAPSULE_ACTION }];
  assert.equal(withDefaultShortcut(FILE, bound, { action: CAPSULE_ACTION, chord: DEFAULT_CAPSULE_SHORTCUT }), null);
});

test("saving one Voice shortcut never touches the other", async () => {
  const { withShortcut } = await import("../mods/voice/core/keys.js");
  const text = `{ "global": { "cmd-shift-space": "voice.toggle", "cmd-alt-shift-space": "voice.capsule" } }`;
  const next = JSON.parse(withShortcut(text, "cmd-ctrl-h", "voice.capsule").text);
  assert.deepEqual(next.global, { "cmd-shift-space": "voice.toggle", "cmd-ctrl-h": "voice.capsule" });
});

test("the other Voice shortcut's chord counts as taken", async () => {
  const { shortcutProblem } = await import("../mods/voice/core/keys.js");
  const keys = [{ section: "global", keys: "cmd-shift-space", action: "voice.toggle" }];
  const problem = shortcutProblem("cmd-shift-space", keys, (key, args) => ({ key, args }), (c) => c, "voice.capsule");
  assert.equal(problem.key, "settings.shortcut.taken");
  assert.equal(shortcutProblem("cmd-shift-space", keys, (key) => ({ key }), (c) => c), null);
});
