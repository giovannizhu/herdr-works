import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createTranslationService } from "../mods/translate/core/translation-service.js";
import { createTranslationCache, MAX_BYTES } from "../mods/translate/core/translation-cache.js";
import { DEFAULT_SOFT_CAP, approxChars, createUsageMeter, groupDigits, shortChars } from "../mods/translate/core/usage-meter.js";
import { DEFAULT_SETTINGS, normalizeSettings, withManualOnly, withSoftCap } from "../mods/translate/core/settings.js";
import { createLocalStore } from "../mods/translate/core/local-store.js";

const echo = (translate) => async (_url, options) => {
  const body = JSON.parse(options.body);
  const json = { data: { translations: body.q.map((q) => ({ translatedText: translate(q) })) } };
  return { status: 200, ok: true, json: async () => json };
};

function counting(reply) {
  const calls = [];
  const fetch = async (url, options) => {
    calls.push(JSON.parse(options.body));
    return reply(url, options);
  };
  return { fetch, calls };
}

const read = (text) => ({ text, direction: "read", targetLang: "zh-CN" });

/** A clock the test moves by hand. */
function clock(iso) {
  let now = new Date(iso);
  return { now: () => now, set: (next) => { now = new Date(next); } };
}

function setup({ at = "2026-12-14T10:00:00", softCap, state, cache } = {}) {
  const time = clock(at);
  const meter = createUsageMeter({ now: time.now, softCap: softCap ? () => softCap : undefined, state });
  const { fetch, calls } = counting(echo((q) => `译${q}`));
  const service = createTranslationService({ fetch, credentials: () => ({ provider: "v2", apiKey: "k" }), meter, ...(cache ? { cache } : {}) });
  return { time, service, calls, meter };
}

describe("Translation Service: monthly usage meter", () => {
  it("counts the characters billed this month, shield markup included", async () => {
    const { service, calls } = setup();
    await service.translate([read("Run `npm test` now.")]);
    // The request carried the placeholder tag, not the 10-character span.
    assert.equal(calls[0].q[0], 'Run <b translate="no">Z0</b> now.');
    assert.deepEqual(service.usage(), { month: "2026-12", billed: 33, softCap: DEFAULT_SOFT_CAP, overCap: false });
  });

  it("counts a cache hit as zero", async () => {
    const { service, calls } = setup();
    await service.translate([read("The build finished.")]);
    await service.translate([read("The build finished.")]);
    assert.equal(calls.length, 1);
    assert.equal(service.usage().billed, 19);
  });

  it("counts nothing for a failed call", async () => {
    const meter = createUsageMeter({ now: () => new Date("2026-12-14T10:00:00") });
    const fetch = async () => ({ status: 403, ok: false, json: async () => ({ error: { code: 403 } }) });
    const service = createTranslationService({ fetch, credentials: () => ({ provider: "v2", apiKey: "k" }), meter });
    const [result] = await service.translate([read("The build finished.")]);
    assert.equal(result.ok, false);
    assert.equal(service.usage().billed, 0);
  });

  it("starts again at zero in a new calendar month", async () => {
    const { service, time } = setup({ at: "2026-12-31T23:59:00" });
    await service.translate([read("The build finished.")]);
    assert.equal(service.usage().billed, 19);
    time.set("2027-01-01T00:01:00");
    assert.deepEqual(service.usage(), { month: "2027-01", billed: 0, softCap: DEFAULT_SOFT_CAP, overCap: false });
    await service.translate([read("Tests passed.")]);
    assert.equal(service.usage().billed, 13);
  });

  it("raises the Soft Cap flag at the cap but keeps translating", async () => {
    const { service, calls } = setup({ softCap: 30 });
    await service.translate([read("The build finished.")]);
    assert.equal(service.usage().overCap, false);
    await service.translate([read("Tests passed.")]);
    assert.deepEqual(service.usage(), { month: "2026-12", billed: 32, softCap: 30, overCap: true });
    const [result] = await service.translate([read("Next step.")]);
    assert.equal(result.ok, true);
    assert.equal(calls.length, 3);
  });

  it("defaults the Soft Cap to 450,000 characters", () => {
    assert.equal(DEFAULT_SOFT_CAP, 450000);
  });

  it("resumes this month's count from the saved file and drops last month's", () => {
    const now = () => new Date("2026-12-14T10:00:00");
    assert.equal(createUsageMeter({ now, state: { month: "2026-12", billed: 1200 } }).read().billed, 1200);
    assert.equal(createUsageMeter({ now, state: { month: "2026-11", billed: 1200 } }).read().billed, 0);
    assert.equal(createUsageMeter({ now, state: "junk" }).read().billed, 0);
    const meter = createUsageMeter({ now, state: { month: "2026-12", billed: 5 } });
    meter.record(7);
    assert.deepEqual(JSON.parse(JSON.stringify(meter.toJSON())), { month: "2026-12", billed: 12 });
  });
});

describe("Translation Service: bounded cache", () => {
  it("evicts the least recently used entries beyond 2,000 entries", () => {
    const cache = createTranslationCache();
    for (let i = 0; i < 2001; i += 1) cache.set(`k${i}`, "x");
    assert.equal(cache.size, 2000);
    assert.equal(cache.peek("k0"), undefined);
    assert.equal(cache.peek("k1"), "x");
  });

  it("evicts the least recently used entries beyond about 2 MB, counting UTF-8 bytes", () => {
    assert.equal(MAX_BYTES, 2 * 1024 * 1024);
    const cache = createTranslationCache({ maxBytes: 1000 });
    // Each entry: a 2-byte key plus 100 three-byte CJK characters = 302 bytes; three fit, four do not.
    for (const key of ["k1", "k2", "k3"]) cache.set(key, "译".repeat(100));
    cache.get("k1"); // k1 is now the most recently used
    cache.set("k4", "译".repeat(100));
    assert.equal(cache.size, 3);
    assert.equal(cache.peek("k2"), undefined);
    assert.equal(cache.peek("k1"), "译".repeat(100));
    assert.ok(cache.bytes <= 1000);
  });

  it("keeps the newest entry even when it alone passes the byte bound", () => {
    const cache = createTranslationCache({ maxBytes: 10 });
    cache.set("k1", "a");
    cache.set("k2", "a".repeat(50));
    assert.equal(cache.size, 1);
    assert.equal(cache.peek("k2"), "a".repeat(50));
  });

  it("clears every entry, so the next read is billed again", async () => {
    const cache = createTranslationCache();
    const { service, calls } = setup({ cache });
    await service.translate([read("The build finished.")]);
    const revision = cache.revision;
    cache.clear();
    assert.equal(cache.size, 0);
    assert.equal(cache.bytes, 0);
    assert.ok(cache.revision > revision, "a clear is saved like any other change");
    await service.translate([read("The build finished.")]);
    assert.equal(calls.length, 2);
    assert.equal(service.usage().billed, 38);
  });
});

describe("Settings: Soft Cap and manual-only", () => {
  it("defaults to a 450,000-character Soft Cap with manual-only off", () => {
    const settings = normalizeSettings(null);
    assert.equal(settings.softCap, 450000);
    assert.equal(settings.manualOnly, false);
  });

  it("keeps a saved whole-number cap and manual-only, and drops broken ones", () => {
    assert.equal(normalizeSettings({ softCap: 100000, manualOnly: true }).softCap, 100000);
    assert.equal(normalizeSettings({ manualOnly: true }).manualOnly, true);
    for (const softCap of [0, -5, "lots", 1.5, null]) assert.equal(normalizeSettings({ softCap }).softCap, 450000, String(softCap));
  });

  it("sets the cap from what the user typed, ignoring separators and anything unusable", () => {
    assert.equal(withSoftCap(DEFAULT_SETTINGS, "250,000").softCap, 250000);
    assert.equal(withSoftCap(DEFAULT_SETTINGS, " 1 000 000 ").softCap, 1000000);
    assert.equal(withSoftCap(DEFAULT_SETTINGS, "abc"), DEFAULT_SETTINGS);
    assert.equal(withSoftCap(DEFAULT_SETTINGS, "0"), DEFAULT_SETTINGS);
  });

  it("turns manual-only on and off", () => {
    assert.equal(withManualOnly(DEFAULT_SETTINGS, true).manualOnly, true);
    assert.equal(withManualOnly(withManualOnly(DEFAULT_SETTINGS, true), false).manualOnly, false);
  });
});

describe("Local store: usage.json", () => {
  function memoryIo() {
    const disk = new Map();
    return {
      disk,
      readTextFile: async (path) => (disk.has(path) ? disk.get(path) : null),
      writeTextFile: async (path, text, expected) => {
        if ((disk.has(path) ? disk.get(path) : null) !== expected) throw new Error("stale");
        disk.set(path, text);
      },
      mkdir: async () => {},
    };
  }

  it("saves this month's count next to the cache and reads it back", async () => {
    const io = memoryIo();
    const store = createLocalStore({ appHome: "/Users/alice/.config/herdr-app", ...io });
    assert.equal(await store.loadUsage(), null);
    await store.saveUsage({ month: "2026-12", billed: 1234 });
    assert.ok(io.disk.has("/Users/alice/.config/herdr-app/data/herdr-works/translate/usage.json"));
    assert.deepEqual(await store.loadUsage(), { month: "2026-12", billed: 1234 });
  });
});

describe("Usage labels", () => {
  it("groups exact counts and rounds the 'remaining' estimate", () => {
    assert.equal(groupDigits(450000), "450,000");
    assert.equal(groupDigits(12), "12");
    assert.equal(approxChars(3139), "~3,100");
    assert.equal(approxChars(987), "~990");
    assert.equal(approxChars(4), "~4");
  });

  it("shortens counts for the HUD", () => {
    assert.equal(shortChars(452310), "452K");
    assert.equal(shortChars(1250000), "1.3M");
    assert.equal(shortChars(900), "900");
  });
});
