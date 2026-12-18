import test from "node:test";
import assert from "node:assert/strict";

import {
  actsOnCommands,
  bottomRightAt,
  chordLabel,
  CAPSULE_TALL_HEIGHT,
  insideAt,
  rememberedSpot,
  currentSpot,
  capsuleHidden,
  capsuleKey,
  movedCapsule,
  capsuleOverlay,
  isStaleCopy,
  receiverOnClose,
  receiverOnOpen,
  receiverOnRender,
  shortcutLabel,
  shouldReopenOnClose,
} from "../mods/voice/core/capsule.js";

test("the Capsule hint shows the person's voice.toggle binding in Mac key symbols", () => {
  const keys = [
    { section: "global", keys: "cmd-shift-p", action: "app.palette" },
    { section: "global", keys: "cmd-shift-space", action: "voice.toggle" },
  ];
  assert.equal(shortcutLabel(keys), "⇧⌘Space");
});

test("a binding with ctrl and alt reads in macOS modifier order", () => {
  assert.equal(shortcutLabel([{ section: "global", keys: "alt-ctrl-space", action: "voice.toggle" }]), "⌃⌥Space");
});

test("chords read in Apple's menu order, Shift before Command, as Herdr writes ⇧⌘P", () => {
  assert.equal(chordLabel("cmd-shift-alt-ctrl-k"), "⌃⌥⇧⌘K");
  assert.equal(chordLabel("cmd-shift-p"), "⇧⌘P");
});

test("without a voice.toggle binding there is no shortcut to show", () => {
  assert.equal(shortcutLabel([{ section: "global", keys: "cmd-d", action: "pane.split:right" }]), null);
  assert.equal(shortcutLabel(undefined), null);
});

// `size` is the Capsule window: the 360x44 pill plus a 4 px shadow gutter on every side.
test("the Capsule first sits 16 px from the right edge with the Pending strip's room above the 48 px margin", () => {
  // Window at (1128, 690) puts the pill at (1132, 694): right edge 1492 = 1508 - 16. The strip, 4 px
  // under the pill and 30 px tall, would end at 772 = 820 - 48, so it never covers the status bar.
  assert.deepEqual(bottomRightAt({ viewport: { width: 1508, height: 820 }, zoom: 1, size: { width: 368, height: 52 } }), { x: 1128, y: 690 });
});

test("the strip's room is not counted twice when the Capsule reports its size with the strip showing", () => {
  assert.equal(CAPSULE_TALL_HEIGHT, 86);
  const viewport = { width: 1508, height: 820 };
  const pill = bottomRightAt({ viewport, zoom: 1, size: { width: 368, height: 52 } });
  const withStrip = bottomRightAt({ viewport, zoom: 1, size: { width: 368, height: 86 } });
  assert.deepEqual(withStrip, pill);
  assert.deepEqual(insideAt({ spot: { x: 1128, y: 780 }, viewport, zoom: 1, size: { width: 368, height: 86 } }), withStrip);
});

// on_size_change reports window pixels (seen live: at zoom 1.2 the 368 px Capsule window reports 442),
// so only the margin is scaled by zoom.
test("at zoom 1.25 the margin scales into window pixels and the reported size is used as it is", () => {
  assert.deepEqual(bottomRightAt({ viewport: { width: 1500, height: 800 }, zoom: 1.25, size: { width: 260, height: 60 } }), { x: 1225, y: 637 });
});

test("without a window size there is no spot to compute", () => {
  assert.equal(bottomRightAt({ viewport: null, zoom: 1, size: { width: 200, height: 40 } }), null);
});

// Copies are named by their overlay id (props().overlay); a docked copy has none.
test("only the Capsule that opened last acts on voice.toggle", () => {
  let claim = null;
  claim = receiverOnOpen(claim, "o1");
  claim = receiverOnOpen(claim, "o2");
  assert.equal(actsOnCommands(claim, "o2"), true);
  assert.equal(actsOnCommands(claim, "o1"), false);
});

test("a docked copy never acts on voice.toggle and never takes the claim", () => {
  let claim = receiverOnOpen(null, "o1");
  claim = receiverOnOpen(claim, null);
  claim = receiverOnRender(claim, null);
  assert.equal(actsOnCommands(claim, null), false);
  assert.equal(actsOnCommands(claim, "o1"), true);
});

test("when the acting Capsule closes, a remaining Capsule takes over on its next render", () => {
  let claim = receiverOnOpen(receiverOnOpen(null, "o1"), "o2");
  claim = receiverOnClose(claim, "o2");
  assert.equal(actsOnCommands(claim, "o1"), false);
  claim = receiverOnRender(claim, "o1");
  assert.equal(actsOnCommands(claim, "o1"), true);
});

test("a Capsule that closes without acting leaves the acting one in place", () => {
  let claim = receiverOnOpen(receiverOnOpen(null, "o1"), "o2");
  claim = receiverOnClose(claim, "o1");
  claim = receiverOnRender(claim, "o2");
  assert.equal(actsOnCommands(claim, "o2"), true);
});

test("a Capsule closed by a layout switch opens again", () => {
  assert.equal(shouldReopenOnClose({ closingOnPurpose: false, lastOpenAt: 1_000, now: 60_000 }), true);
  assert.equal(shouldReopenOnClose({ closingOnPurpose: false, lastOpenAt: null, now: 60_000 }), true);
});

test("a Capsule that Voice closes on purpose stays closed", () => {
  assert.equal(shouldReopenOnClose({ closingOnPurpose: true, lastOpenAt: null, now: 60_000 }), false);
});

test("a Capsule replaced by one Voice just opened does not open yet another", () => {
  assert.equal(shouldReopenOnClose({ closingOnPurpose: false, lastOpenAt: 59_900, now: 60_000 }), false);
});

test("a remembered Capsule spot that runs off the window comes back inside it, with room for the Pending strip", () => {
  const viewport = { width: 1508, height: 820 };
  const size = { width: 368, height: 52 };
  // 690 = 820 - 86 - 44: the pill plus the strip below it end 48 px up, clear of a status bar, as at
  // the first placement.
  assert.deepEqual(insideAt({ spot: { x: 1300, y: 790 }, viewport, zoom: 1, size }), { x: 1140, y: 690 });
  assert.deepEqual(insideAt({ spot: { x: -40, y: -10 }, viewport, zoom: 1, size }), { x: 0, y: 0 });
});

test("a remembered Capsule spot that fits stays where it was dropped", () => {
  const viewport = { width: 1508, height: 820 };
  assert.equal(insideAt({ spot: { x: 1109, y: 690 }, viewport, zoom: 1, size: { width: 368, height: 52 } }), null);
  assert.equal(insideAt({ spot: null, viewport, zoom: 1, size: { width: 368, height: 52 } }), null);
  assert.equal(insideAt({ spot: { x: 1300, y: 790 }, viewport: null, zoom: 1, size: { width: 368, height: 52 } }), null);
});

test("at zoom 1.25 the spot is clamped by the window-pixel size the Capsule reports", () => {
  const at = insideAt({ spot: { x: 1300, y: 10 }, viewport: { width: 1500, height: 800 }, zoom: 1.25, size: { width: 460, height: 65 } });
  assert.deepEqual(at, { x: 1040, y: 10 });
});

test("the Capsule's remembered spot is read from Herdr's windows.json", () => {
  const text = JSON.stringify({ places: { other: [1, 2], "herdr-works.voice.capsule": [1109.0, 719.0] }, kept: {} });
  assert.deepEqual(rememberedSpot(text, "herdr-works.voice.capsule"), { x: 1109, y: 719 });
  assert.equal(rememberedSpot(text, "missing"), null);
  assert.equal(rememberedSpot("not json", "herdr-works.voice.capsule"), null);
  assert.equal(rememberedSpot(null, "herdr-works.voice.capsule"), null);
  assert.equal(rememberedSpot(JSON.stringify({ places: { k: ["a", 2] } }), "k"), null);
});

// Herdr ignores `at` for a window key it remembers a spot for, so Voice moves the Capsule by opening
// it under a fresh key (a new generation) at the spot it needs.
test("the first Capsule uses the key mod.json declares, later generations a fresh key each", () => {
  assert.equal(capsuleKey(null), "herdr-works.voice.capsule");
  assert.equal(capsuleKey({ gen: 0 }), "herdr-works.voice.capsule");
  assert.equal(capsuleKey({ gen: 2, at: { x: 1, y: 2 } }), "herdr-works.voice.capsule.2");
});

test("a Capsule that does not fit moves to the next generation at the clamped spot", () => {
  assert.deepEqual(movedCapsule(null, { x: 1140, y: 624 }), { gen: 1, at: { x: 1140, y: 624 } });
  assert.deepEqual(movedCapsule({ gen: 3, at: { x: 5, y: 6 } }, { x: 7, y: 8 }), { gen: 4, at: { x: 7, y: 8 } });
});

test("Voice opens the current generation's key, at its spot unless given another, and tells the copy its key", () => {
  assert.deepEqual(capsuleOverlay({ current: null }), {
    mod: "voice", kind: "window", frame: "none", key: "herdr-works.voice.capsule", keep: true,
    props: { key: "herdr-works.voice.capsule" },
  });
  const current = { gen: 2, at: { x: 1140, y: 624 } };
  assert.deepEqual(capsuleOverlay({ current }).at, { x: 1140, y: 624 });
  assert.equal(capsuleOverlay({ current }).key, "herdr-works.voice.capsule.2");
  assert.deepEqual(capsuleOverlay({ current, at: { x: 9, y: 9 } }).at, { x: 9, y: 9 });
});

test("a copy opened under an older key (the palette, or a layout kept from before) is stale", () => {
  const current = { gen: 2, at: { x: 1, y: 1 } };
  assert.equal(isStaleCopy({}, current), true);
  assert.equal(isStaleCopy({ key: "herdr-works.voice.capsule.1" }, current), true);
  assert.equal(isStaleCopy({ key: "herdr-works.voice.capsule.2" }, current), false);
  assert.equal(isStaleCopy({}, null), false);
});

test("with Show the button when idle off, only a resting Capsule hides", () => {
  const idle = { phase: "idle", setup: null, waiting: null, committed: false };
  assert.equal(capsuleHidden({ ...idle, showWhenIdle: true }), false);
  assert.equal(capsuleHidden({ ...idle, showWhenIdle: false }), true);
  // The shortcut still starts a Dictation, and the Capsule shows it until the ✓ fades.
  assert.equal(capsuleHidden({ ...idle, phase: "listening", showWhenIdle: false }), false);
  assert.equal(capsuleHidden({ ...idle, phase: "finishing", showWhenIdle: false }), false);
  assert.equal(capsuleHidden({ ...idle, committed: true, showWhenIdle: false }), false);
  // Words waiting for their Target and the Set up offer need the Capsule to be seen.
  assert.equal(capsuleHidden({ ...idle, waiting: { text: "hi" }, showWhenIdle: false }), false);
  assert.equal(capsuleHidden({ ...idle, setup: { status: "offer" }, showWhenIdle: false }), false);
});

test("a moved Capsule nobody has dragged since is found at the spot Voice opened it at", () => {
  const current = { gen: 1, at: { x: 1128, y: 734 } };
  const none = JSON.stringify({ places: { "herdr-works.voice.capsule": [1128, 787] } });
  assert.deepEqual(currentSpot(none, current), { x: 1128, y: 734 });
  const dragged = JSON.stringify({ places: { "herdr-works.voice.capsule.1": [900, 400] } });
  assert.deepEqual(currentSpot(dragged, current), { x: 900, y: 400 });
  assert.equal(currentSpot(null, null), null);
  assert.equal(currentSpot(null, { gen: 0, at: { x: 1, y: 2 } }), null);
});
