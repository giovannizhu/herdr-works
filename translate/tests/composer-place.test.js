import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { composerPlace } from "../mods/translate/core/composer-place.js";

const main = { x: 281, y: 46, width: 1219, height: 738 };

describe("composerPlace: where the Composer hangs", () => {
  it("hangs below the Loupe's bottom edge, inset from its sides", () => {
    const place = composerPlace({ frame: { x: 281, y: 100, width: 1219, height: 300 }, main, windowHeight: 820, height: 84 });
    assert.deepEqual(place, { x: 293, y: 406, width: 1195, height: 84, above: false });
  });

  it("flips above the Loupe when it would run past the bottom of the window", () => {
    // The default Loupe is docked to the bottom of the main block.
    const place = composerPlace({ frame: { x: 281, y: 489, width: 1219, height: 295 }, main, windowHeight: 820, height: 84 });
    assert.deepEqual(place, { x: 293, y: 399, width: 1195, height: 84, above: true });
  });

  it("stays inside the window when neither side has room", () => {
    const place = composerPlace({ frame: { x: 281, y: 60, width: 1219, height: 700 }, main, windowHeight: 820, height: 84 });
    assert.equal(place.y + place.height <= 820, true);
    assert.equal(place.y >= 0, true);
  });

  it("returns null without a Loupe frame", () => {
    assert.equal(composerPlace({ frame: null, main, windowHeight: 820, height: 84 }), null);
  });
});
