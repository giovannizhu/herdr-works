import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { project } from "../mods/translate/core/loupe-engine.js";
import {
  DEFAULT_SETTINGS,
  addProtectedTerm,
  normalizeSettings,
  nudgeLayout,
  removeProtectedTerm,
  resetNudge,
  resetProtectedTerms,
  restoreOnStart,
  topOffsetFor,
  wantsRestartMarker,
  withLanguage,
  withReopen,
} from "../mods/translate/core/settings.js";
import { terminalSnapshot } from "./fixtures.js";

describe("Settings: per-layout alignment nudge", () => {
  const screen = ["", "", "A paragraph,", "two rows.", "", "Tail."];

  it("moves every slot by the nudge, after the row grid is placed", () => {
    // Rows 2..3 sit at 49 + 2 * 18.5 = 86px; a +3px nudge puts them at 89px.
    const base = project(terminalSnapshot({ lines: screen }));
    const nudged = project(terminalSnapshot({ lines: screen, topOffsetAdjustPx: 3 }));
    assert.deepEqual(base.slots.map((s) => s.top), [86, 141.5]);
    assert.deepEqual(nudged.slots.map((s) => s.top), [89, 144.5]);
    assert.deepEqual(project(terminalSnapshot({ lines: screen, topOffsetAdjustPx: -4 })).slots.map((s) => s.top), [82, 137.5]);
  });

  it("leaves the row height and the Loupe window where they were", () => {
    const base = project(terminalSnapshot({ lines: screen }));
    const nudged = project(terminalSnapshot({ lines: screen, topOffsetAdjustPx: 4 }));
    assert.equal(nudged.rowHeight, base.rowHeight);
    assert.deepEqual(nudged.window, base.window);
  });
});

describe("Settings: defaults and the saved file", () => {
  it("reads zh-CN / en, the seeded Protected Terms, no nudge, and no reopen from a missing file", () => {
    const settings = normalizeSettings(null);
    assert.deepEqual(settings.languages, { reading: "zh-CN", agent: "en" });
    assert.deepEqual(settings.protectedTerms, ["Herdr", "GPUI", "Arbor", "Ghostty", "worktree", "JSON", "API", "CLI", "SSH", "PR", "ADR"]);
    assert.deepEqual(settings.calibration, {});
    assert.equal(settings.reopenOnRestart, false);
    assert.deepEqual(normalizeSettings({}), DEFAULT_SETTINGS);
  });

  it("keeps valid saved values and drops broken ones", () => {
    const settings = normalizeSettings({
      languages: { reading: "ja", agent: 42 },
      protectedTerms: ["Loupe", "", "  ", 7, "loupe"],
      calibration: { arbor: 3, main: "x", win98: 2.5 },
      reopenOnRestart: true,
    });
    assert.deepEqual(settings.languages, { reading: "ja", agent: "en" });
    assert.deepEqual(settings.protectedTerms, ["Loupe"]);
    assert.deepEqual(settings.calibration, { arbor: 3 });
    assert.equal(settings.reopenOnRestart, true);
  });

  it("keeps an emptied Protected Terms list empty", () => {
    assert.deepEqual(normalizeSettings({ protectedTerms: [] }).protectedTerms, []);
  });
});

describe("Settings: editing", () => {
  it("sets either language of the pair, ignoring an empty code", () => {
    const settings = withLanguage(withLanguage(DEFAULT_SETTINGS, "reading", "ja"), "agent", "fr");
    assert.deepEqual(settings.languages, { reading: "ja", agent: "fr" });
    assert.deepEqual(withLanguage(settings, "reading", " ").languages, { reading: "ja", agent: "fr" });
  });

  it("adds a Protected Term once, whatever its case, and removes it", () => {
    let settings = addProtectedTerm(DEFAULT_SETTINGS, "  Loupe ");
    settings = addProtectedTerm(settings, "LOUPE");
    settings = addProtectedTerm(settings, "");
    assert.deepEqual(settings.protectedTerms.slice(-2), ["ADR", "Loupe"]);
    settings = removeProtectedTerm(settings, "gpui");
    assert.equal(settings.protectedTerms.includes("GPUI"), false);
    assert.deepEqual(resetProtectedTerms(settings).protectedTerms, DEFAULT_SETTINGS.protectedTerms);
  });

  it("nudges one layout by whole pixels, within ±40px, without touching the others", () => {
    let settings = nudgeLayout(DEFAULT_SETTINGS, "arbor", 4);
    settings = nudgeLayout(settings, "arbor", -1);
    settings = nudgeLayout(settings, "main", -1);
    assert.equal(topOffsetFor(settings, "arbor"), 3);
    assert.equal(topOffsetFor(settings, "main"), -1);
    assert.equal(topOffsetFor(settings, "win98"), 0);
    assert.equal(topOffsetFor(nudgeLayout(settings, "arbor", 100), "arbor"), 40);
    assert.equal(topOffsetFor(resetNudge(settings, "arbor"), "arbor"), 0);
    assert.deepEqual(resetNudge(settings, "arbor").calibration, { main: -1 });
  });

  it("turns reopening after a restart on and off", () => {
    assert.equal(withReopen(DEFAULT_SETTINGS, true).reopenOnRestart, true);
    assert.equal(withReopen(withReopen(DEFAULT_SETTINGS, true), false).reopenOnRestart, false);
  });
});

describe("Settings: what the Loupe Engine translates", () => {
  const lines = ["The build finished and every test passed."];
  const snapshotWith = (settings, translations = {}) => terminalSnapshot({
    lines,
    languages: settings.languages,
    protectedTerms: settings.protectedTerms,
    translations,
  });

  it("targets the new Reading Language under a new cache key when the pair changes", () => {
    const before = project(snapshotWith(DEFAULT_SETTINGS)).work;
    const after = project(snapshotWith(withLanguage(DEFAULT_SETTINGS, "reading", "ja"))).work;
    assert.deepEqual(before.map((w) => w.targetLang), ["zh-CN"]);
    assert.deepEqual(after.map((w) => w.targetLang), ["ja"]);
    assert.notEqual(after[0].key, before[0].key);
  });

  it("shows a cached translation only for the pair it was made for", () => {
    const [item] = project(snapshotWith(DEFAULT_SETTINGS)).work;
    const cached = { [item.key]: "构建完成，所有测试均已通过。" };
    assert.equal(project(snapshotWith(DEFAULT_SETTINGS, cached)).slots[0].state, "translated");
    const japanese = project(snapshotWith(withLanguage(DEFAULT_SETTINGS, "reading", "ja"), cached));
    assert.equal(japanese.slots[0].state, "pending");
  });

  it("misses a paragraph cached before the Protected Terms changed", () => {
    const [item] = project(snapshotWith(DEFAULT_SETTINGS)).work;
    const cached = { [item.key]: "构建完成，所有测试均已通过。" };
    const edited = addProtectedTerm(DEFAULT_SETTINGS, "Loupe");
    const out = project(snapshotWith(edited, cached));
    assert.equal(out.slots[0].state, "pending");
    assert.equal(out.work.length, 1);
    assert.notEqual(out.work[0].key, item.key);
    // Undoing the edit brings the cached entry back.
    assert.equal(project(snapshotWith(removeProtectedTerm(edited, "Loupe"), cached)).slots[0].state, "translated");
  });
});

describe("Settings: reopening the Loupe after a restart", () => {
  const on = withReopen(DEFAULT_SETTINGS, true);

  it("keeps a restart marker only while the Loupe is open and the setting is on", () => {
    assert.equal(wantsRestartMarker(on, { loupeOpen: true }), true);
    assert.equal(wantsRestartMarker(on, { loupeOpen: false }), false);
    assert.equal(wantsRestartMarker(DEFAULT_SETTINGS, { loupeOpen: true }), false);
  });

  it("reopens the Loupe from the marker after a restart, unless the setting was turned off", () => {
    assert.deepEqual(restoreOnStart(on, { loupeOpen: false }), { openLoupe: true, keepMarker: true });
    assert.deepEqual(restoreOnStart(on, { loupeOpen: true }), { openLoupe: false, keepMarker: true });
    assert.deepEqual(restoreOnStart(DEFAULT_SETTINGS, { loupeOpen: false }), { openLoupe: false, keepMarker: false });
  });
});
