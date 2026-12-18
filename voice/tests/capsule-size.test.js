import test from "node:test";
import assert from "node:assert/strict";

import {
  CAPSULE_ACTION,
  DEFAULT_CAPSULE_SIZE,
  capsuleSize,
  keepRightEdge,
  pillWidth,
  shortcutLabel,
} from "../mods/voice/core/capsule.js";
import { parseSettings, patchedSettings, shownShortcut } from "../mods/voice/core/settings.js";

test("the Capsule size is one of mini, narrow, standard or wide; anything else reads as standard", () => {
  for (const size of ["mini", "narrow", "standard", "wide"]) assert.equal(capsuleSize(size), size);
  assert.equal(capsuleSize("huge"), DEFAULT_CAPSULE_SIZE);
  assert.equal(capsuleSize(undefined), "standard");
  assert.equal(parseSettings(null).capsuleSize, "standard");
  assert.equal(parseSettings(`{"capsuleSize":"mini"}`).capsuleSize, "mini");
  assert.equal(parseSettings(`{"capsuleSize":42}`).capsuleSize, "standard");
});

test("each size draws its own pill width; Mini is just the button", () => {
  assert.deepEqual(pillWidth({ size: "narrow" }), { mini: false, width: 280 });
  assert.deepEqual(pillWidth({ size: "standard" }), { mini: false, width: 360 });
  assert.deepEqual(pillWidth({ size: "wide" }), { mini: false, width: 480 });
  assert.deepEqual(pillWidth({ size: "mini" }), { mini: true, width: null });
});

test("setup, and words waiting in Mini, show the pill at least standard width so their buttons fit", () => {
  assert.deepEqual(pillWidth({ size: "mini", setup: { status: "offer" } }), { mini: false, width: 360 });
  assert.deepEqual(pillWidth({ size: "narrow", setup: { status: "running" } }), { mini: false, width: 360 });
  assert.deepEqual(pillWidth({ size: "wide", setup: { status: "offer" } }), { mini: false, width: 480 });
  assert.deepEqual(pillWidth({ size: "mini", waiting: { count: 1, target: "claude" } }), { mini: false, width: 360 });
  // Narrow keeps its width with words waiting: the strip cuts the Target's name.
  assert.deepEqual(pillWidth({ size: "narrow", waiting: { count: 1, target: "claude" } }), { mini: false, width: 280 });
});

test("a Capsule that changes width keeps its right edge where it was", () => {
  assert.deepEqual(keepRightEdge({ spot: { x: 900, y: 700 }, from: 368, to: 74 }), { x: 1194, y: 700 });
  assert.deepEqual(keepRightEdge({ spot: { x: 900, y: 700 }, from: 368, to: 488 }), { x: 780, y: 700 });
  // Never past the window's left edge.
  assert.deepEqual(keepRightEdge({ spot: { x: 20, y: 700 }, from: 288, to: 488 }), { x: 0, y: 700 });
  assert.equal(keepRightEdge({ spot: { x: 900, y: 700 }, from: 368, to: 368 }), null);
  assert.equal(keepRightEdge({ spot: null, from: 368, to: 74 }), null);
  assert.equal(keepRightEdge({ spot: { x: 900, y: 700 }, from: null, to: 74 }), null);
});

test("the show-or-hide shortcut is its own voice.capsule binding", () => {
  const keys = [
    { section: "global", keys: "cmd-shift-space", action: "voice.toggle" },
    { section: "global", keys: "cmd-alt-shift-space", action: CAPSULE_ACTION },
  ];
  assert.equal(shortcutLabel(keys), "⇧⌘Space");
  assert.equal(shortcutLabel(keys, CAPSULE_ACTION), "⌥⇧⌘Space");
  assert.equal(shownShortcut({ keys: keys.slice(0, 1), action: CAPSULE_ACTION }).label, "⌥⇧⌘Space");
  assert.equal(shownShortcut({ keys: keys.slice(0, 1), action: CAPSULE_ACTION }).isDefault, true);
  assert.equal(shownShortcut({ keys, action: CAPSULE_ACTION, pending: "cmd-ctrl-h", offered: true }).label, "⌃⌘H");
});

test("a settings patch keeps every other field and survives an unreadable file", () => {
  assert.deepEqual(JSON.parse(patchedSettings(`{"vocabulary":["Herdr"],"showWhenIdle":true}`, { showWhenIdle: false })), {
    vocabulary: ["Herdr"],
    showWhenIdle: false,
  });
  assert.deepEqual(JSON.parse(patchedSettings("not json", { capsuleSize: "mini" })), { capsuleSize: "mini" });
});
