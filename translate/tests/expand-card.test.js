import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { expandCardRect } from "../mods/translate/core/expand-card.js";

// The Arbor main block at zoom 1, and a Loupe over its lower half.
const main = { x: 281, y: 50, width: 1219, height: 734 };
const frame = { x: 281, y: 400, width: 1219, height: 384 };
const runs = (text) => [{ text, shielded: false }];

describe("Expand full translation card", () => {
  it("opens over the clamped slot, sized to the whole translation when it is short", () => {
    const card = expandCardRect({ runs: runs("译".repeat(100)), main, frame, textLeft: 13, slotTop: 40, zoom: 1 });
    assert.equal(card.width, 560);
    assert.ok(card.height < 200, `height ${card.height}`);
    assert.equal(card.scrolls, false);
    assert.deepEqual(card.at, { x: 282, y: 440 });
  });

  it("caps its height and scrolls when the translation is long", () => {
    const card = expandCardRect({ runs: runs("译".repeat(5000)), main, frame, textLeft: 13, slotTop: 40, zoom: 1 });
    assert.equal(card.height, 360);
    assert.equal(card.scrolls, true);
  });

  it("is not clipped by the Loupe: it may be taller than the Loupe, and stays inside the main block", () => {
    const short = { ...frame, y: 700, height: 84 };
    const card = expandCardRect({ runs: runs("译".repeat(5000)), main, frame: short, textLeft: 13, slotTop: 20, zoom: 1 });
    assert.ok(card.height > short.height);
    assert.ok(card.at.y + card.height <= main.y + main.height, "bottom inside main");
    assert.ok(card.at.y >= main.y);
  });

  it("places itself in window px but sizes itself in logical px", () => {
    const card = expandCardRect({ runs: runs("译"), main, frame, textLeft: 13, slotTop: 40, zoom: 1.25 });
    assert.deepEqual(card.at, { x: 282 * 1.25, y: 440 * 1.25 });
    assert.equal(card.width, 560);
  });

  it("narrows to fit a narrow main block", () => {
    const narrow = { ...main, width: 400 };
    const card = expandCardRect({ runs: runs("译"), main: narrow, frame: { ...frame, width: 400 }, textLeft: 13, slotTop: 0, zoom: 1 });
    assert.equal(card.width, 376);
    assert.equal(card.at.x, 282);
  });
});
