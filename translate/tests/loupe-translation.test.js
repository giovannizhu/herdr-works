import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { project } from "../mods/translate/core/loupe-engine.js";
import { cacheKey, createTranslationCache, termsVersion } from "../mods/translate/core/translation-cache.js";
import { DEFAULT_PROTECTED_TERMS } from "../mods/translate/core/shield.js";
import { rowsOf, terminalSnapshot } from "./fixtures.js";

const version = termsVersion(DEFAULT_PROTECTED_TERMS);
const keyOf = (text, targetLang = "zh-CN") => cacheKey({ text, direction: "read", targetLang }, version);

describe("Loupe Engine: translation work", () => {
  const screen = [
    "⏺ The build finished and \\",
    "every test passed.",
    "  Next I will update `src/app.js`.",
    "",
    "构建已经完成，所有测试都通过了。",
    "",
    "The build finished and every test passed.",
  ];

  it("lists each untranslated prose paragraph once, as whole-paragraph text with hard breaks and their indentation kept", () => {
    const out = project(terminalSnapshot({ lines: screen }));
    assert.deepEqual(out.work, [{
      key: keyOf("⏺ The build finished and every test passed.\n  Next I will update `src/app.js`."),
      text: "⏺ The build finished and every test passed.\n  Next I will update `src/app.js`.",
      direction: "read",
      targetLang: "zh-CN",
    }, {
      key: keyOf("The build finished and every test passed."),
      text: "The build finished and every test passed.",
      direction: "read",
      targetLang: "zh-CN",
    }]);
    assert.deepEqual(out.slots.map((s) => s.state), ["pending", "native", "pending"]);
  });

  it("never sends a paragraph already in the Reading Language", () => {
    const out = project(terminalSnapshot({ lines: ["构建已经完成，所有 `npm test` 测试都通过了。"] }));
    assert.deepEqual(out.work, []);
    assert.equal(out.slots[0].state, "native");
  });

  it("sends a Chinese paragraph when the Reading Language is English", () => {
    const out = project(terminalSnapshot({ lines: ["构建已经完成。"], languages: { reading: "en" } }));
    assert.deepEqual(out.work.map((w) => [w.text, w.targetLang]), [["构建已经完成。", "en"]]);
  });

  it("sends English to a reader of another Latin-script language, which script alone cannot tell apart", () => {
    const out = project(terminalSnapshot({ lines: ["The build finished."], languages: { reading: "de" } }));
    assert.deepEqual(out.work.map((w) => [w.text, w.targetLang]), [["The build finished.", "de"]]);
  });

  it("does not send English to an English reader", () => {
    const out = project(terminalSnapshot({ lines: ["The build finished."], languages: { reading: "en" } }));
    assert.deepEqual(out.work, []);
  });

  it("does not send rows with no words in them", () => {
    const out = project(terminalSnapshot({ lines: ["──────────", "", "$ 42 > 7"] }));
    assert.deepEqual(out.work, []);
  });

  it("lists a repeated paragraph once", () => {
    const out = project(terminalSnapshot({ lines: ["Done.", "", "Done."] }));
    assert.equal(out.work.length, 1);
  });

  it("lists only cache misses and shows known translations with their Shielded Spans marked", () => {
    const text = "Run `npm test` before the Herdr release.";
    const translations = new Map([[keyOf(text), "在 Herdr 发布前运行 `npm test`。"]]);
    const out = project(terminalSnapshot({ lines: [text, "", "Then tag it."], translations }));
    assert.deepEqual(out.work.map((w) => w.text), ["Then tag it."]);
    assert.equal(out.slots[0].state, "translated");
    assert.deepEqual(out.slots[0].runs, [
      { text: "在 ", shielded: false },
      { text: "Herdr", shielded: true },
      { text: " 发布前运行 ", shielded: false },
      { text: "`npm test`", shielded: true },
      { text: "。", shielded: false },
    ]);
  });

  it("keys work by the Protected Terms in effect", () => {
    const text = "Open the panel.";
    const terms = ["panel"];
    const out = project(terminalSnapshot({ lines: [text], protectedTerms: terms }));
    assert.equal(out.work[0].key, cacheKey({ text, direction: "read", targetLang: "zh-CN" }, termsVersion(terms)));
  });

  it("keeps a paragraph the Loupe shows again in the cache longer than ones it no longer shows", () => {
    const cache = createTranslationCache({ maxEntries: 2 });
    cache.set(keyOf("Old paragraph."), "旧段落。");
    cache.set(keyOf("Other paragraph."), "其他段落。");
    const out = project(terminalSnapshot({ lines: ["Old paragraph."], translations: cache }));
    cache.touch(out.shown);
    cache.set(keyOf("New paragraph."), "新段落。");
    assert.equal(cache.peek(keyOf("Old paragraph.")), "旧段落。");
    assert.equal(cache.peek(keyOf("Other paragraph.")), undefined);
  });

  it("sends nothing for a paragraph the read could not close at its edge, so a fragment is never billed", () => {
    const lines = ["the middle of a huge paragraph", "that goes on.", "", "Short.", "", "Another huge one", "still going"];
    const scroll = { total: 900, offset: 400, len: 36, from_bottom: 464 };
    const rows = { from: 400, total: 900, rows: rowsOf(lines), cutTop: true, cutBottom: true };
    const out = project(terminalSnapshot({ lines, scroll, rows }));
    assert.deepEqual(out.work.map((w) => w.text), ["Short."]);
    assert.deepEqual(out.slots.map((s) => s.state), ["pending", "pending", "pending"]);
  });

  it("paints only slots that show a translation; untranslated and native prose stay clear windows onto the live terminal", () => {
    const text = "The build finished.";
    const translations = new Map([[keyOf(text), "构建完成。"]]);
    const out = project(terminalSnapshot({ lines: [text, "", "Then tag it.", "", "构建已经完成。"], translations }));
    assert.deepEqual(out.slots.map((s) => [s.state, s.painted]), [["translated", true], ["pending", false], ["native", false]]);
  });

  it("keeps a streaming paragraph clear, so text still being written is never drawn from an older read", () => {
    const lines = ["Done with step one.", "", "Now writing the next part"];
    const translations = new Map([[keyOf("Done with step one."), "第一步完成。"]]);
    const out = project(terminalSnapshot({ lines, translations, agentStatus: "working", now: 0 }));
    assert.deepEqual(out.slots.map((s) => [s.kind, s.painted]), [["prose", true], ["streaming", false]]);
  });

  it("lists nothing while the Loupe is quiet", () => {
    assert.deepEqual(project(terminalSnapshot({ rows: null })).work, []);
  });
});
