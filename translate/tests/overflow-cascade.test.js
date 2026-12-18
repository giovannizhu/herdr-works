import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { project } from "../mods/translate/core/loupe-engine.js";
import { cacheKey, termsVersion } from "../mods/translate/core/translation-cache.js";
import { DEFAULT_PROTECTED_TERMS } from "../mods/translate/core/shield.js";
import { terminalSnapshot } from "./fixtures.js";

// The fixture terminal: 18.5px rows; translated prose runs from the pane's text inset to 12px
// short of the right edge, 1194px wide. A CJK character is 1em, so one line holds 88 of them at
// 13.5px, 91 at 13px, 95 at 12.5px, 99 at 12px, and 103 at 11.5px. Line heights: 19.98 (L1),
// 17.42, 16, 15.12, 14.26 (the 11.5px floor).
const ROW = 18.5;
const version = termsVersion(DEFAULT_PROTECTED_TERMS);
const keyOf = (text) => cacheKey({ text, direction: "read", targetLang: "zh-CN" }, version);
const cjk = (n) => "译".repeat(n);

/** Projects `lines` with `translations` (source paragraph text to translation). */
function cascade(lines, translations, extra = {}) {
  const known = new Map(Object.entries(translations).map(([text, out]) => [keyOf(text), out]));
  return project(terminalSnapshot({ lines, translations: known, ...extra })).slots;
}

const near = (actual, expected, label) => assert.ok(Math.abs(actual - expected) < 0.01, `${label}: ${actual} != ${expected}`);

describe("Overflow cascade", () => {
  it("L1: a translation that fits its rows keeps the base type in place", () => {
    const [alpha, beta] = cascade(["Alpha.", "", "Beta."], { "Alpha.": "甲乙" });
    assert.equal(alpha.fit.level, "L1");
    assert.equal(alpha.fit.fontSize, 13.5);
    assert.equal(alpha.fit.lineHeight, 1.48);
    assert.equal(alpha.fit.top, alpha.top);
    near(alpha.fit.height, 19.98, "height");
    assert.equal(alpha.fit.push, 0);
    assert.equal(beta.fit.push, 0);
  });

  it("L1: a longer translation absorbs the blank rows below at full size", () => {
    const [alpha, beta] = cascade(["Alpha.", "", "", "", "Beta."], { "Alpha.": cjk(150) });
    assert.equal(alpha.fit.level, "L1");
    assert.equal(alpha.fit.fontSize, 13.5);
    near(alpha.fit.height, 2 * 19.98, "two lines");
    assert.ok(alpha.fit.height > alpha.height);
    assert.equal(beta.fit.top, beta.top);
  });

  it("L2: steps the type down to the first size that fits the slot and its slack", () => {
    // Two lines at 13.5px (39.96) and 13px (34.84) overflow the 32px of room; one line at 12.5px fits.
    const [alpha, beta] = cascade(["Alpha.", "", "Beta."], { "Alpha.": cjk(95) });
    assert.equal(alpha.fit.level, "L2");
    assert.equal(alpha.fit.fontSize, 12.5);
    assert.equal(alpha.fit.lineHeight, 1.28);
    near(alpha.fit.height, 16, "one line");
    assert.equal(beta.fit.push, 0);
  });

  it("L2: goes down to the 11.5px floor with tight leading, never further", () => {
    // Only one 18.5px row of room: 100 characters need 11.5px to fit on one line.
    const [alpha] = cascade(["Alpha.", "$ npm test"], { "Alpha.": cjk(100) });
    assert.equal(alpha.fit.level, "L2");
    assert.equal(alpha.fit.fontSize, 11.5);
    assert.equal(alpha.fit.lineHeight, 1.24);
  });

  it("L3: pushes the next slot down by the overflow, and the drift heals at the next slack", () => {
    // 250 characters: three lines at the floor (42.78) against 32px of room, 10.78px over.
    const slots = cascade(["Alpha.", "", "Beta.", "", "", "", "Gamma."], { "Alpha.": cjk(250), "Beta.": "乙", "Gamma.": "丙" });
    const [alpha, beta, gamma] = slots;
    assert.equal(alpha.fit.level, "L3");
    assert.equal(alpha.fit.fontSize, 11.5);
    near(alpha.fit.height, 42.78, "three floor lines");
    near(beta.fit.push, 10.78, "beta pushed by the overflow");
    near(beta.fit.top, alpha.fit.top + alpha.fit.height + 5, "5px below alpha");
    assert.equal(beta.fit.level, "L1");
    assert.equal(gamma.fit.push, 0);
    assert.equal(gamma.fit.top, gamma.top);
  });

  it("L4: past the 46px push budget the text is clamped with the full translation one click away", () => {
    // 600 characters: six floor lines (85.56) against 32px of room is 53.56px over the budget.
    const [alpha, beta] = cascade(["Alpha.", "", "Beta."], { "Alpha.": cjk(600), "Beta.": "乙" });
    assert.equal(alpha.fit.level, "L4");
    assert.equal(alpha.fit.fontSize, 11.5);
    assert.ok(alpha.fit.clampLines >= 1 && alpha.fit.clampLines < 6, `clamped to ${alpha.fit.clampLines} lines`);
    assert.equal(alpha.fit.expandable, true);
    assert.ok(beta.fit.push > 0 && beta.fit.push <= 46, `beta pushed ${beta.fit.push}`);
  });

  it("never pushes a slot by more than 46px, however long the translation", () => {
    for (const n of [200, 300, 400, 500, 800, 2000]) {
      const [, beta] = cascade(["Alpha.", "", "Beta."], { "Alpha.": cjk(n), "Beta.": "乙" });
      assert.ok(beta.fit.push <= 46, `${n} chars pushed beta ${beta.fit.push}`);
    }
  });

  it("never moves a Passthrough Slot: an overflow before it clamps instead of pushing", () => {
    // 400 characters would push (L3), but the prompt below is real terminal pixels.
    const [alpha, prompt] = cascade(["Alpha.", "", "", "$ npm test"], { "Alpha.": cjk(400) });
    assert.equal(prompt.kind, "passthrough");
    assert.equal(prompt.fit.top, prompt.top);
    assert.equal(prompt.fit.push, 0);
    assert.equal(alpha.fit.level, "L4");
    assert.ok(alpha.fit.top + alpha.fit.height <= prompt.top, "alpha stays above the prompt");
  });

  it("heals drift before a Passthrough anchor: a pushed slot uses its slack so the anchor stays put", () => {
    const [alpha, beta, prompt] = cascade(["Alpha.", "", "Beta.", "", "", "$ npm test"], { "Alpha.": cjk(250), "Beta.": "乙" });
    assert.equal(alpha.fit.level, "L3");
    assert.ok(beta.fit.push > 0);
    assert.ok(beta.fit.top + beta.fit.height <= prompt.top);
    assert.equal(prompt.fit.push, 0);
  });

  it("never moves a blocked slot: the agent's menu card stays over the menu rows", () => {
    const menu = ["Alpha.", "", " Do you want to proceed?", " ❯ 1. Yes", "   2. No", ""];
    const slots = cascade(menu, { "Alpha.": cjk(400) }, { agentStatus: "blocked", now: 0 });
    const alpha = slots[0];
    const card = slots.find((slot) => slot.kind === "blocked");
    assert.ok(card, "the menu became a blocked slot");
    assert.equal(card.fit.push, 0);
    assert.equal(alpha.fit.level, "L4");
    assert.ok(alpha.fit.top + alpha.fit.height <= card.top, "alpha stays above the menu card");
  });

  it("does not push a slot that has no slack before an anchor; the overflow clamps instead", () => {
    const [alpha, beta, prompt] = cascade(["Alpha.", "", "Beta.", "$ npm test"], { "Alpha.": cjk(250), "Beta.": "乙" });
    assert.equal(alpha.fit.level, "L4");
    assert.equal(beta.fit.push, 0);
    assert.equal(prompt.fit.push, 0);
    assert.ok(alpha.fit.top + alpha.fit.height <= beta.top);
  });

  it("moves an untranslated slot as a whole when pushed, keeping its row height", () => {
    const [, beta] = cascade(["Alpha.", "", "Beta.", "", "", "Gamma."], { "Alpha.": cjk(250) });
    assert.equal(beta.state, "pending");
    assert.ok(beta.fit.push > 0);
    assert.equal(beta.fit.height, ROW);
  });

  it("uses the estimator the snapshot hands it, so the measurement can be replaced", () => {
    const tall = () => ({ lines: 9, height: 500 });
    const [alpha] = cascade(["Alpha.", "", "Beta."], { "Alpha.": "甲" }, { estimateText: tall });
    assert.equal(alpha.fit.level, "L4");
  });

  it("starts translated text below a band the Loupe reserves at its top, so the error strip never covers it", () => {
    const [alpha, beta] = cascade(["Alpha.", "", "", "", "Beta."], { "Alpha.": "甲乙", "Beta.": "丙丁" }, { reserveTop: 60 });
    assert.ok(alpha.top < 60, "the fixture's first slot starts inside the band");
    assert.ok(alpha.fit.top >= 60, `first slot starts at ${alpha.fit.top}, inside the band`);
    assert.ok(beta.fit.top >= alpha.fit.top + alpha.fit.height, "the next slot starts below the first");
  });

  it("lays out as before when no band is reserved", () => {
    const [alpha] = cascade(["Alpha.", "", "Beta."], { "Alpha.": "甲乙" }, { reserveTop: 0 });
    assert.equal(alpha.fit.top, alpha.top);
    assert.equal(alpha.fit.push, 0);
  });

  it("leaves a slot that starts above the Loupe where it is, so a reserved band never drags a long paragraph over the ones below", () => {
    const lines = ["Alpha one.", "Alpha two.", "Alpha three.", "Alpha four.", "", "Beta."];
    const translations = { "Alpha one.\nAlpha two.\nAlpha three.\nAlpha four.": "甲乙", "Beta.": "丙丁" };
    const [first] = cascade(lines, translations);
    const loupe = { top: first.top + 2 * ROW, height: 600 };
    const [alpha, beta] = cascade(lines, translations, { loupe, reserveTop: 60 });
    assert.ok(alpha.top < 0, "the fixture's first slot starts above the Loupe");
    assert.equal(alpha.fit.top, alpha.top);
    assert.ok(beta.top >= 0 && beta.top < 60, "the next slot starts inside the band");
    assert.equal(beta.fit.top, 60, "it moves just below the band, not below the long paragraph's pushed height");
  });
});
