import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { project } from "../mods/translate/core/loupe-engine.js";
import { cacheKey, termsVersion } from "../mods/translate/core/translation-cache.js";
import { DEFAULT_PROTECTED_TERMS } from "../mods/translate/core/shield.js";
import { terminalSnapshot } from "./fixtures.js";

const version = termsVersion(DEFAULT_PROTECTED_TERMS);
const keyOf = (text) => cacheKey({ text, direction: "read", targetLang: "zh-CN" }, version);

// "Sentence 000 of the long paragraph. " is 36 characters; 100 of them make a 3,599-character
// paragraph (trailing space trimmed), wrapped over 30 rows of 120 cells.
const sentence = (i) => `Sentence ${String(i).padStart(3, "0")} of the long paragraph. `;
function longParagraph(count) {
  const text = Array.from({ length: count }, (_, i) => sentence(i)).join("");
  const lines = [];
  for (let at = 0; at < text.length; at += 120) lines.push(text.slice(at, at + 120));
  const rows = lines.map((line, i) => (i < lines.length - 1 ? `${line}\\` : line));
  return { text: text.trim(), rows };
}

describe("Loupe Engine: Cost Breaker", () => {
  it("sends a paragraph of up to 3,500 characters whole", () => {
    const { text, rows } = longParagraph(97); // 3,491 characters
    assert.ok(text.length <= 3500);
    const out = project(terminalSnapshot({ lines: rows }));
    assert.deepEqual(out.work.map((w) => w.text), [text]);
    assert.equal(out.slots[0].state, "pending");
  });

  it("sends only the head and tail of a longer paragraph, cut at word boundaries, and counts the rest", () => {
    const { text, rows } = longParagraph(100); // 3,599 characters
    const out = project(terminalSnapshot({ lines: rows }));
    const [head, tail] = out.work.map((w) => w.text);
    assert.equal(out.work.length, 2);
    // About 400 characters each, never mid-word.
    assert.equal(head, text.slice(0, head.length));
    assert.equal(tail, text.slice(text.length - tail.length));
    assert.ok(head.length > 300 && head.length <= 400, String(head.length));
    assert.ok(tail.length > 300 && tail.length <= 400, String(tail.length));
    assert.ok(head.endsWith("paragraph."), head.slice(-20));
    assert.ok(tail.startsWith("Sentence"), tail.slice(0, 20));
    const slot = out.slots[0];
    assert.equal(slot.state, "folded");
    assert.equal(slot.key, keyOf(text));
    // What is left out, as the "Translate remaining (~N chars)" control counts it.
    assert.equal(slot.fold.remaining, text.length - head.length - tail.length - 2);
    assert.deepEqual(out.work.map((w) => w.key), [slot.fold.head.key, slot.fold.tail.key]);
  });

  it("cuts a spaceless CJK paragraph hard at 400 characters when no whitespace lies within boundary slack", () => {
    const text = "这是一段没有空格的中文长段落测试。".repeat(220); // 3,520 chars > 3,500
    const lines = [];
    for (let at = 0; at < text.length; at += 60) lines.push(text.slice(at, at + 60));
    const rows = lines.map((line, i) => (i < lines.length - 1 ? `${line}\\` : line));
    const out = project(terminalSnapshot({ lines: rows, languages: { reading: "en" } }));
    const [head, tail] = out.work.map((w) => w.text);
    assert.equal(head.length, 400);
    assert.equal(tail.length, 400);
    assert.equal(out.slots[0].state, "folded");
    assert.equal(out.slots[0].fold.remaining, text.length - 800);
  });

  it("shows the head and tail translations as they arrive", () => {
    const { rows } = longParagraph(100);
    const first = project(terminalSnapshot({ lines: rows }));
    const [head] = first.work;
    const out = project(terminalSnapshot({ lines: rows, translations: { [head.key]: "第一句。" } }));
    assert.deepEqual(out.slots[0].fold.head.runs, [{ text: "第一句。", shielded: false }]);
    assert.equal(out.slots[0].fold.tail.runs, null);
    assert.deepEqual(out.work.map((w) => w.text), [first.work[1].text]);
  });

  it("bills only the untranslated middle once the user asks for the rest", () => {
    const { text, rows } = longParagraph(100);
    const folded = project(terminalSnapshot({ lines: rows }));
    const [head, tail] = folded.work;
    const translations = { [head.key]: "头。", [tail.key]: "尾。" };
    const out = project(terminalSnapshot({ lines: rows, translations, unfolded: [keyOf(text)] }));
    assert.equal(out.work.length, 1);
    const [middle] = out.work;
    assert.equal(middle.text, text.slice(head.text.length, text.length - tail.text.length).trim());
    assert.equal(middle.text.length, folded.slots[0].fold.remaining);
    // The folded slot names the middle's key, so manual-only mode can let it through.
    assert.equal(middle.key, folded.slots[0].fold.middle.key);
    assert.equal(out.slots[0].state, "pending");
  });

  it("shows head, middle, and tail as one translation once all three have arrived", () => {
    const { text, rows } = longParagraph(100);
    const unfolded = [keyOf(text)];
    const [head, tail] = project(terminalSnapshot({ lines: rows })).work;
    const [middle] = project(terminalSnapshot({ lines: rows, unfolded, translations: { [head.key]: "头。", [tail.key]: "尾。" } })).work;
    const translations = { [head.key]: "头。", [middle.key]: "中。", [tail.key]: "尾。" };
    const out = project(terminalSnapshot({ lines: rows, translations, unfolded }));
    assert.deepEqual(out.work, []);
    assert.equal(out.slots[0].state, "translated");
    // CJK pieces meet without a space.
    assert.equal(out.slots[0].runs.map((r) => r.text).join(""), "头。中。尾。");
  });

  it("holds the middle of an unfolded paragraph that is still streaming", () => {
    const { text, rows } = longParagraph(100);
    const [head, tail] = project(terminalSnapshot({ lines: rows })).work;
    const translations = { [head.key]: "头。", [tail.key]: "尾。" };
    const out = project(terminalSnapshot({ lines: rows, translations, unfolded: [keyOf(text)], agentStatus: "working", now: 1000, fingerprints: {} }));
    assert.equal(out.slots[0].kind, "streaming");
    assert.deepEqual(out.work, []);
  });

  it("sends head, middle, and tail when the user asks for the rest before any of it arrived", () => {
    const { text, rows } = longParagraph(100);
    const out = project(terminalSnapshot({ lines: rows, unfolded: [keyOf(text)] }));
    assert.equal(out.work.map((w) => w.text).join(" "), text);
    assert.equal(out.slots[0].state, "pending");
  });

  it("shows a whole translation already cached without folding it", () => {
    const { text, rows } = longParagraph(100);
    const out = project(terminalSnapshot({ lines: rows, translations: { [keyOf(text)]: "全文。" } }));
    assert.equal(out.slots[0].state, "translated");
    assert.deepEqual(out.work, []);
  });

  it("holds a long paragraph that is still streaming", () => {
    const { rows } = longParagraph(100);
    const out = project(terminalSnapshot({ lines: rows, agentStatus: "working", now: 1000, fingerprints: {} }));
    assert.equal(out.slots[0].kind, "streaming");
    assert.deepEqual(out.work, []);
  });

  it("keeps a folded paragraph visible instead of streaming once its head and tail are cached", () => {
    const { rows } = longParagraph(100);
    const [head, tail] = project(terminalSnapshot({ lines: rows })).work;
    const translations = { [head.key]: "头。", [tail.key]: "尾。" };
    const out = project(terminalSnapshot({ lines: rows, translations, agentStatus: "working", now: 1000, fingerprints: {} }));
    assert.equal(out.slots[0].kind, "prose");
    assert.equal(out.slots[0].state, "folded");
    assert.deepEqual(out.work, []);
  });

  it("keeps a folded paragraph's head and tail work when a blocked menu appears below it", () => {
    const { rows } = longParagraph(100);
    const lines = [
      ...rows,
      "",
      "Do you want to proceed?",
      "❯ 1. Yes",
      "  2. No (esc)",
    ];
    const scroll = { total: lines.length, offset: 0, len: lines.length, from_bottom: 0 };
    const out = project(terminalSnapshot({
      lines,
      scroll,
      loupe: { top: 0, height: 1200 },
      agentStatus: "blocked",
      now: 0,
    }));
    const folded = out.slots.find((s) => s.state === "folded");
    const blocked = out.slots.find((s) => s.kind === "blocked");
    assert.ok(folded, "expected folded slot above blocked menu");
    assert.ok(blocked, "expected blocked slot below folded paragraph");
    const workKeys = new Set(out.work.map((w) => w.key));
    assert.ok(workKeys.has(folded.fold.head.key), "head work should survive blocked-menu filtering");
    assert.ok(workKeys.has(folded.fold.tail.key), "tail work should survive blocked-menu filtering");
    assert.ok(workKeys.has(blocked.prompt.key), "blocked prompt work should also be listed");
  });
});
