import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { isNativeWindows, parseTimestampMs } from "../mods/arbor-pane/core/platform-time.js";

describe("platform-time — native Windows detection", () => {
  it("is true only on local native Windows, never under WSL or on a remote machine", () => {
    assert.equal(isNativeWindows("macos", null, false), false);
    assert.equal(isNativeWindows("linux", null, false), false);
    assert.equal(isNativeWindows("windows", null, false), true);
    assert.equal(isNativeWindows("windows", null, undefined), true);
    assert.equal(isNativeWindows("windows", null, ""), true);
    assert.equal(isNativeWindows("windows", null, true), false);
    assert.equal(isNativeWindows("windows", null, "Ubuntu"), false);
    assert.equal(isNativeWindows("windows", "win-box", false), false);
    assert.equal(isNativeWindows("windows", "linux-vps", true), false);
  });
});

describe("platform-time — timestamps", () => {
  it("reads epoch seconds, epoch ms, ISO and SQLite timestamps as epoch ms", () => {
    assert.equal(parseTimestampMs(1_700_000_000), 1_700_000_000_000);
    assert.equal(parseTimestampMs(1_700_000_000_123), 1_700_000_000_123);
    assert.equal(parseTimestampMs("2026-12-01T10:00:00Z"), Date.UTC(2026, 11, 1, 10));
    assert.equal(parseTimestampMs("2026-12-01T10:00:00.123456Z"), Date.UTC(2026, 11, 1, 10, 0, 0, 123));
    assert.equal(parseTimestampMs("2026-12-01 10:00:00.5Z"), Date.UTC(2026, 11, 1, 10, 0, 0, 500));
  });

  it("returns 0 for anything it cannot read", () => {
    for (const raw of [null, undefined, "", "   ", "yesterday", Number.NaN, {}]) assert.equal(parseTimestampMs(raw), 0, String(raw));
  });
});
