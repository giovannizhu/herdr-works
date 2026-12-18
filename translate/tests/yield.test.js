import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { YIELD_TIMING, ownMove, pointerActivity, rowShift, screenView, settle, shown, watch, yieldTo } from "../mods/translate/core/yield.js";

const T = YIELD_TIMING;
const history = (offset, fromBottom = 10, total = 500) => ({ total, offset, len: 30, from_bottom: fromBottom });
const lines = (...texts) => texts;

describe("Yield while the Loupe is shown: the terminal moved under it", () => {
  it("yields when the terminal's history is scrolled outside the Loupe", () => {
    let step = watch(shown(), screenView("t1", history(400), null), 0);
    assert.equal(step.yield, false);
    step = watch(step.state, screenView("t1", history(380), null), 100);
    assert.equal(step.yield, true);
  });

  it("does not yield for output streaming at the end of history", () => {
    let step = watch(shown(), screenView("t1", history(470, 0, 500), null), 0);
    step = watch(step.state, screenView("t1", history(480, 0, 510), null), 100);
    assert.equal(step.yield, false);
  });

  it("does not yield for output arriving while the view is scrolled back and held in place", () => {
    let step = watch(shown(), screenView("t1", history(300, 170, 500), null), 0);
    step = watch(step.state, screenView("t1", history(300, 180, 510), null), 100);
    assert.equal(step.yield, false);
  });

  it("does not yield when focus moves to another terminal or between screens", () => {
    let step = watch(shown(), screenView("t1", history(400), null), 0);
    step = watch(step.state, screenView("t2", history(100), null), 100);
    assert.equal(step.yield, false);
    step = watch(step.state, screenView("t2", null, lines("a", "b", "c")), 200);
    assert.equal(step.yield, false);
  });

  it("ignores the Loupe's own scroll (Jump) for a moment", () => {
    let step = watch(shown(), screenView("t1", history(300), null), 0);
    const state = ownMove(step.state, 50);
    step = watch(state, screenView("t1", history(470, 0), null), 100);
    assert.equal(step.yield, false);
    step = watch(step.state, screenView("t1", history(450), null), 100 + T.ownMoveMs);
    assert.equal(step.yield, true);
  });

  it("yields on the alternate screen when the app scrolls back (content moves down)", () => {
    const before = lines("one", "two", "three", "four", "five", "> prompt");
    const after = lines("zero-b", "zero-a", "one", "two", "three", "> prompt");
    let step = watch(shown(), screenView("t1", null, before), 0);
    step = watch(step.state, screenView("t1", null, after), 100);
    assert.equal(step.yield, true);
  });

  it("follows an alternate screen whose content moves up, as streaming output does", () => {
    const before = lines("one", "two", "three", "four", "five", "> prompt");
    const after = lines("three", "four", "five", "six", "seven", "> prompt");
    let step = watch(shown(), screenView("t1", null, before), 0);
    step = watch(step.state, screenView("t1", null, after), 100);
    assert.equal(step.yield, false);
  });
});

describe("Row shift between two reads of a screen", () => {
  it("finds how far the content moved, down positive", () => {
    assert.equal(rowShift(["a", "b", "c", "d", "e"], ["x", "y", "a", "b", "c"]), 2);
    assert.equal(rowShift(["a", "b", "c", "d", "e"], ["c", "d", "e", "f", "g"]), -2);
    assert.equal(rowShift(["a", "b", "c", "d", "e"], ["a", "b", "c", "d", "e"]), 0);
  });

  it("answers 0 when too little text matches to tell, and ignores blank rows", () => {
    assert.equal(rowShift(["a", "b", "c"], ["p", "q", "r"]), 0);
    assert.equal(rowShift(["", "", "", "a"], ["a", "", "", ""]), 0);
    assert.equal(rowShift(null, ["a"]), 0);
  });
});

describe("Return from a Yield", () => {
  const still = screenView("t1", history(400), lines("a", "b"));

  it("comes back once the screen and the pointer have been still for the settle window", () => {
    let state = yieldTo(shown(), "wheel", still, 0);
    let step = settle(state, still, T.settleMs - 1);
    assert.equal(step.back, false);
    step = settle(step.state, still, Math.max(T.settleMs, T.minYieldMs));
    assert.equal(step.back, true);
  });

  it("stays away while the terminal keeps scrolling, and returns after it stops", () => {
    let state = yieldTo(shown(), "wheel", still, 0);
    let now = 0;
    for (let offset = 390; offset > 300; offset -= 10) {
      now += 100;
      const step = settle(state, screenView("t1", history(offset), lines("a", "b")), now);
      assert.equal(step.back, false);
      state = step.state;
    }
    const stopped = screenView("t1", history(310), lines("a", "b"));
    assert.equal(settle(state, stopped, now + T.settleMs - 1).back, false);
    assert.equal(settle(state, stopped, now + T.settleMs).back, true);
  });

  it("does not come back under a pointer still working where the Loupe was", () => {
    let state = yieldTo(shown(), "click", still, 0);
    state = pointerActivity(state, 1000);
    assert.equal(settle(state, still, 1000 + T.pointerIdleMs - 1).back, false);
    assert.equal(settle(state, still, 1000 + T.pointerIdleMs).back, true);
  });

  it("after a click waits for the pointer to rest, even if it never moves again", () => {
    const state = yieldTo(shown(), "click", still, 0);
    assert.equal(settle(state, still, T.pointerIdleMs - 1).back, false);
    assert.equal(settle(state, still, T.pointerIdleMs).back, true);
  });

  it("is not held away for ever by output streaming while nobody touches anything", () => {
    let state = yieldTo(shown(), "wheel", still, 0);
    let back = false;
    let now = 0;
    while (!back && now < 10000) {
      now += 100;
      const step = settle(state, screenView("t1", history(400), lines("a", `tick ${now}`)), now);
      back = step.back;
      state = step.state;
    }
    assert.equal(back, true);
    assert.equal(now, T.streamCapMs);
  });

  it("keeps an alternate-screen scroll-back away as long as it moves, beyond the streaming cap", () => {
    const screen = (first) => screenView("t1", null, Array.from({ length: 8 }, (_, i) => `line ${first + i}`));
    let state = yieldTo(shown(), "wheel", screen(100), 0);
    let now = 0;
    for (let first = 99; first > 60; first -= 1) {
      now += 100;
      const step = settle(state, screen(first), now);
      assert.equal(step.back, false, `back at ${now}`);
      state = step.state;
    }
    assert.ok(now > T.streamCapMs);
  });

  it("comes back at once on another terminal", () => {
    const state = yieldTo(shown(), "wheel", still, 0);
    assert.equal(settle(state, screenView("t2", history(10), lines("x")), 100).back, true);
  });

  it("returns to watching from the screen it came back to", () => {
    const state = yieldTo(shown(), "wheel", still, 0);
    const later = screenView("t1", history(200), lines("z"));
    const step = settle(settle(state, later, 100).state, later, 5000);
    assert.equal(step.back, true);
    assert.equal(step.state.mode, "shown");
    assert.equal(watch(step.state, later, 5100).yield, false);
  });
});
