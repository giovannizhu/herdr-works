import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { estimateTextHeight } from "../mods/translate/core/overflow.js";

const box = (width, fontSize = 10, lineHeight = 1.5) => ({ width, fontSize, lineHeight });

describe("Text height estimator", () => {
  it("gives a CJK character about 1em: 10 characters at 10px fill a 100px line exactly", () => {
    assert.deepEqual(estimateTextHeight("一二三四五六七八九十", box(100)), { lines: 1, height: 15 });
    assert.deepEqual(estimateTextHeight("一二三四五六七八九十一", box(100)), { lines: 2, height: 30 });
  });

  it("gives a Latin character about 0.55em: 20 characters at 10px take 110px", () => {
    assert.equal(estimateTextHeight("abcdefghi jklmnopqrs", box(110)).lines, 1);
    assert.equal(estimateTextHeight("abcdefghi jklmnopqrs", box(109)).lines, 2);
  });

  it("wraps Latin text between words, never inside one", () => {
    // "aaaa " + "bbbb" = 9 chars ≈ 49.5px; a 40px line holds one word.
    assert.equal(estimateTextHeight("aaaa bbbb", box(40)).lines, 2);
    assert.equal(estimateTextHeight("aaaa bbbb", box(50)).lines, 1);
  });

  it("starts a new line at every newline, even with room left", () => {
    assert.equal(estimateTextHeight("一\n二\n三", box(500)).lines, 3);
  });

  it("wraps a list item under its hanging indent: the marker column is not text room", () => {
    // "  1. " is 5 cells at 0.6em = 30px at 10px, leaving 70px of a 100px line for the item.
    // Seven characters per line, the wrapped ones too: 15 take three lines, not two.
    assert.equal(estimateTextHeight(`  1. ${"一".repeat(7)}`, box(100)).lines, 1);
    assert.equal(estimateTextHeight(`  1. ${"一".repeat(15)}`, box(100)).lines, 3);
    assert.equal(estimateTextHeight(`  1. ${"一".repeat(15)}\n  2. 一`, box(100)).lines, 4);
  });

  it("measures translated runs too, a Shielded Span staying one unbreakable piece", () => {
    const runs = [{ text: "运行 ", shielded: false }, { text: "`npm test`", shielded: true }];
    assert.equal(estimateTextHeight(runs, box(500)).lines, 1);
    // The span alone is wider than 60px but cannot wrap, so it takes one line of its own.
    assert.equal(estimateTextHeight(runs, box(60)).lines, 2);
  });

  it("counts an empty text as one line, so a slot never collapses to nothing", () => {
    assert.deepEqual(estimateTextHeight("", box(100)), { lines: 1, height: 15 });
  });

  it("scales with the type: a smaller font fits more on each line", () => {
    const text = "一".repeat(30);
    assert.equal(estimateTextHeight(text, box(200, 13.5, 1.48)).lines, 3);
    assert.equal(estimateTextHeight(text, box(200, 11.5, 1.24)).lines, 2);
  });

  it("wraps canonical wide characters like enclosed CJK and compatibility forms between characters", () => {
    // Each wide character is 1em (10px at fontSize 10), so two exceed 15px and wrap to two lines.
    assert.equal(estimateTextHeight("㈱㋿", box(15)).lines, 2);
    assert.equal(estimateTextHeight("︰﹏", box(15)).lines, 2);
  });

  it("treats halfwidth Katakana as a narrow word rather than splitting per character", () => {
    // Six narrow characters = 33px at 10px: as one unbroken narrow word it stays on one line
    // instead of breaking between characters inside a 20px box.
    assert.equal(estimateTextHeight("ｶﾀｶﾀｶﾀ", box(20)).lines, 1);
    assert.equal(estimateTextHeight("aa ｶﾀｶﾀ", box(30)).lines, 2);
  });
});
