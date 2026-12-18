import { test } from "node:test";
import assert from "node:assert/strict";
import { levelFromEnvelope } from "../mods/voice/core/level.js";

// Little-endian signed 16-bit samples, as ffmpeg writes the envelope file.
function envelope(...samples) {
  const bytes = new Uint8Array(samples.length * 2);
  const view = new DataView(bytes.buffer);
  samples.forEach((value, i) => view.setInt16(i * 2, value, true));
  return bytes;
}

test("no envelope yet reads as silence", () => {
  assert.equal(levelFromEnvelope(null), 0);
  assert.equal(levelFromEnvelope(new Uint8Array(0)), 0);
  assert.equal(levelFromEnvelope(new Uint8Array(1)), 0);
});

test("talking at a normal distance fills most of the meter; a quiet room barely moves it", () => {
  // Measured on a synthesized speech clip: about 6000 while talking, about 200 between words.
  assert.ok(levelFromEnvelope(envelope(100, 100, 6000, 6000, 6000)) > 0.8);
  assert.ok(levelFromEnvelope(envelope(6000, 6000, 6000, 200, 200, 200)) < 0.4);
  assert.equal(levelFromEnvelope(envelope(0, 0, 0)), 0);
});

test("only the last moment counts, and resampling ringing below zero is ignored", () => {
  assert.equal(levelFromEnvelope(envelope(9000, 9000, 9000, 9000, -40, -40, -40)), 0);
  assert.equal(levelFromEnvelope(envelope(32767, 32767, 32767)), 1);
});
