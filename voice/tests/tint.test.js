import { test } from "node:test";
import assert from "node:assert/strict";
import { tint } from "../mods/voice/core/tint.js";

test("a tint mixes a color over a base", () => {
  assert.equal(tint("#ffcc00", "#000000", 0.5), "#806600");
  assert.equal(tint("#FFCC00", "#202020ff", 0), "#202020");
  assert.equal(tint("#ffcc00", "#000000", 1), "#ffcc00");
});

test("a color that is not hex is used as it is", () => {
  assert.equal(tint("yellow", "#000000", 0.2), "yellow");
  assert.equal(tint("#ffcc00", undefined, 0.2), "#ffcc00");
});
