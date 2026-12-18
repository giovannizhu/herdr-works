import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { project } from "../mods/translate/core/loupe-engine.js";
import { isWideChar, joinRuns, joinWrapped, layoutLines } from "../mods/translate/core/line-structure.js";
import { cacheKey, termsVersion } from "../mods/translate/core/translation-cache.js";
import { DEFAULT_PROTECTED_TERMS } from "../mods/translate/core/shield.js";
import { agentWrapped, terminalSnapshot } from "./fixtures.js";
import { AGENT_COLS, CLAUDE_BULLETS, CLAUDE_ITEMS, CLAUDE_ROWS, CODEX_ROWS } from "./agent-rows.js";

// A real terminal row is as wide as the terminal; agents wrap their own output a little short of it.
const COLS = 72;
const WIDTH = 70;

const sent = (lines) => project(terminalSnapshot({ lines, cols: COLS })).work.map((item) => item.text);

describe("Loupe Engine: Line Structure", () => {
  it("flows a paragraph the agent wrapped at the terminal width back into one line", () => {
    const paragraph = "I found two problems in the token validator and fixed both of them, so the expiry check and the PKCE verifier now agree with the spec.";
    const rows = agentWrapped(paragraph, WIDTH, "⏺ ");
    assert.ok(rows.length >= 2);
    assert.deepEqual(sent(rows), [`⏺ ${paragraph}`]);
  });

  it("keeps each numbered item of a Claude list on its own line, marker and indentation intact", () => {
    const one = "The expiry check compared seconds with milliseconds, so every token looked valid for a thousand times longer than intended.";
    const two = "The PKCE verifier was not trimmed before hashing.";
    const three = "The refresh path skipped the clock-skew allowance that the access path applies, which made tokens near expiry fail only on refresh.";
    const rows = [
      ...agentWrapped(one, WIDTH, "  1. "),
      ...agentWrapped(two, WIDTH, "  2. "),
      ...agentWrapped(three, WIDTH, "  3. "),
    ];
    assert.deepEqual(sent(rows), [`  1. ${one}\n  2. ${two}\n  3. ${three}`]);
  });

  it("keeps a heading line and a bulleted list apart, wrapped items flowing under their hanging indent", () => {
    const long = "Run the full test suite, including the slow integration tests that need a live database and the browser tests that start a headless Chrome.";
    const rows = [
      "  Next steps:",
      ...agentWrapped(long, WIDTH, "  - "),
      ...agentWrapped("Update the changelog.", WIDTH, "  - "),
      ...agentWrapped("Tag the release.", WIDTH, "  - "),
    ];
    assert.deepEqual(sent(rows), [`  Next steps:\n  - ${long}\n  - Update the changelog.\n  - Tag the release.`]);
  });

  it("keeps short hard-broken lines apart: an agent's line break is not a wrap unless the next word would not have fit", () => {
    const rows = ["⏺ Done. Summary of the change:", "  The validator now rejects expired tokens.", "  The tests cover both paths."];
    assert.deepEqual(sent(rows), ["⏺ Done. Summary of the change:\n  The validator now rejects expired tokens.\n  The tests cover both paths."]);
  });

  it("keeps a Codex answer's bullet, its wrapped paragraph, and a nested list", () => {
    const intro = "I updated the validator. The expiry check now converts seconds to milliseconds before it compares them with the clock.";
    const rows = [
      ...agentWrapped(intro, WIDTH, "• "),
      "  Changes:",
      ...agentWrapped("The token module converts the exp claim to milliseconds and keeps a sixty second allowance for clock skew.", WIDTH, "  - "),
      ...agentWrapped("A new case covers an expired token.", WIDTH, "    - "),
    ];
    assert.deepEqual(sent(rows), [
      `• ${intro}\n  Changes:\n  - The token module converts the exp claim to milliseconds and keeps a sixty second allowance for clock skew.\n    - A new case covers an expired token.`,
    ]);
  });

  it("reads a real Claude Code answer as one line per list item, the heading on its own", () => {
    const texts = project(terminalSnapshot({ lines: CLAUDE_ROWS, cols: AGENT_COLS })).work.map((item) => item.text);
    assert.deepEqual(texts, [CLAUDE_ITEMS.join("\n"), "  Next steps:", CLAUDE_BULLETS.join("\n")]);
  });

  it("reads a real Codex answer: its paragraph flows, each numbered item and bullet keeps its marker", () => {
    const texts = project(terminalSnapshot({ lines: CODEX_ROWS, cols: AGENT_COLS })).work.map((item) => item.text);
    assert.ok(texts.includes("• Token expiry checks fail when the application compares the token’s expiry against a clock that is out of sync with the issuer’s clock. They can also fail when code reads the wrong expiry field, treats seconds as milliseconds, or mishandles a missing or malformed value. Caching and delayed validation can let an expired token appear valid for a while, while overly strict checks can reject a valid token because of small clock differences. The result is often inconsistent behavior across services, devices, or requests, even when they use the same token."));
    assert.ok(texts.includes("  2. Compare the clocks on the token issuer, application server, and any validating services, since even modest drift can make one component accept a token that another rejects. Use a small, deliberate clock-skew allowance where appropriate, and keep it limited so it does not extend token validity more than needed."));
    assert.ok(texts.includes("  • Trace one rejected request through each validation and caching layer, record the observed expiry and comparison time without exposing the token, and use that evidence to locate where the check diverges."));
  });

  it("still flows rows the terminal itself wrapped", () => {
    const rows = project(terminalSnapshot({ lines: ["- The build finished and every \\", "test passed.", "- Next is the release."] })).work;
    assert.deepEqual(rows.map((item) => item.text), ["- The build finished and every test passed.\n- Next is the release."]);
  });
});

describe("Line Structure: canonical wide-character classification and joining", () => {
  const WIDE_SAMPLES = [
    ["Hangul Jamo", "\u1100"],
    ["CJK Radical", "\u2e80"],
    ["CJK punctuation", "。"],
    ["Hiragana", "あ"],
    ["Katakana", "ア"],
    ["Enclosed CJK", "㈱"],
    ["CJK Ext-A", "㐀"],
    ["CJK Unified", "中"],
    ["Hangul Jamo Ext-A", "\ua960"],
    ["Hangul Syllable", "한"],
    ["CJK Compat Ideograph", "\uf900"],
    ["CJK Compat Form", "\ufe30"],
    ["Fullwidth ASCII", "Ａ"],
    ["Fullwidth Symbol", "￥"],
  ];

  const NARROW_SAMPLES = [
    ["ASCII letter", "a"],
    ["ASCII digit", "7"],
    ["ASCII space", " "],
    ["Latin accented", "é"],
    ["Halfwidth Katakana", "ｶ"],
    ["Ideographic half-fill", "\u303f"],
  ];

  it("classifies canonical East Asian wide characters and rejects narrow or halfwidth ones", () => {
    for (const [label, ch] of WIDE_SAMPLES) {
      assert.equal(isWideChar(ch), true, `expected wide: ${label} (${ch})`);
    }
    for (const [label, ch] of NARROW_SAMPLES) {
      assert.equal(isWideChar(ch), false, `expected narrow: ${label} (${ch})`);
    }
  });

  it("uses the same wide-to-wide join rule in both joinWrapped and joinRuns", () => {
    const cases = [
      ["中文", "测试", "中文测试"],
      ["\uf900", "测试", "\uf900测试"],
      ["㈱", "㋿", "㈱㋿"],
      ["Ａ", "Ｂ", "ＡＢ"],
      ["hello", "world", "hello world"],
      ["中文", "world", "中文 world"],
      ["hello", "中文", "hello 中文"],
      ["ｶ", "ﾀ", "ｶ ﾀ"],
      ["", "world", "world"],
      ["hello", "", "hello"],
    ];
    for (const [left, right, expected] of cases) {
      assert.equal(joinWrapped(left, right), expected, `joinWrapped(${left}, ${right})`);
      const runs = joinRuns([
        left ? [{ text: left, shielded: false }] : [],
        right ? [{ text: right, shielded: false }] : [],
      ]);
      assert.equal(runs.map((r) => r.text).join(""), expected, `joinRuns(${left}, ${right})`);
    }
  });

  it("joins unfolded Cost Breaker pieces using the canonical wide-char rule across CJK compatibility characters", () => {
    const sentence = (i) => `Sentence ${String(i).padStart(3, "0")} of the long paragraph. `;
    const text = Array.from({ length: 100 }, (_, i) => sentence(i)).join("").trim();
    const lines = [];
    for (let at = 0; at < text.length; at += 120) lines.push(text.slice(at, at + 120));
    const rows = lines.map((line, i) => (i < lines.length - 1 ? `${line}\\` : line));
    const version = termsVersion(DEFAULT_PROTECTED_TERMS);
    const key = cacheKey({ text, direction: "read", targetLang: "zh-CN" }, version);
    const unfolded = [key];
    const [head, tail] = project(terminalSnapshot({ lines: rows })).work;
    const [middle] = project(terminalSnapshot({
      lines: rows,
      unfolded,
      translations: { [head.key]: "头\uf900", [tail.key]: "尾。" },
    })).work;
    const out = project(terminalSnapshot({
      lines: rows,
      unfolded,
      translations: { [head.key]: "头\uf900", [middle.key]: "\u2e80中", [tail.key]: "尾。" },
    }));
    assert.equal(out.slots[0].state, "translated");
    assert.equal(out.slots[0].runs.map((r) => r.text).join(""), "头\uf900\u2e80中尾。");
  });
});

describe("Line Structure: layoutLines", () => {
  it("splits hard newlines into structured lines with prefix, indent, marker, and wrappable pieces", () => {
    const runs = [
      { text: "  1. 运行 ", shielded: false },
      { text: "`npm test`", shielded: true },
      { text: " 并检查\n  Next steps:\n- foo bar", shielded: false },
    ];
    assert.deepEqual(layoutLines(runs), [
      {
        prefix: "  1. ",
        indent: "  ",
        marker: "1.",
        pieces: [
          { text: "运", shielded: false },
          { text: "行 ", shielded: false },
          { text: "`npm test`", shielded: true },
          { text: " ", shielded: false },
          { text: "并", shielded: false },
          { text: "检", shielded: false },
          { text: "查", shielded: false },
        ],
      },
      {
        prefix: "  ",
        indent: "  ",
        marker: "",
        pieces: [
          { text: "Next ", shielded: false },
          { text: "steps:", shielded: false },
        ],
      },
      {
        prefix: "- ",
        indent: "",
        marker: "-",
        pieces: [
          { text: "foo ", shielded: false },
          { text: "bar", shielded: false },
        ],
      },
    ]);
  });

  it("tokenizes wide characters canonically: breaks enclosed CJK and compat forms, keeps halfwidth Katakana as one word", () => {
    const [line] = layoutLines("㈱㋿ ︰﹏ ｶﾀ");
    assert.equal(line.prefix, "");
    assert.equal(line.indent, "");
    assert.equal(line.marker, "");
    assert.deepEqual(line.pieces, [
      { text: "㈱", shielded: false },
      { text: "㋿ ", shielded: false },
      { text: "︰", shielded: false },
      { text: "﹏ ", shielded: false },
      { text: "ｶﾀ", shielded: false },
    ]);
  });

  it("keeps a leading Shielded Span intact without stripping its text as a line prefix", () => {
    const [line] = layoutLines([{ text: "  - flag", shielded: true }, { text: " ok", shielded: false }]);
    assert.equal(line.prefix, "");
    assert.deepEqual(line.pieces, [
      { text: "  - flag", shielded: true },
      { text: " ", shielded: false },
      { text: "ok", shielded: false },
    ]);
  });

  it("accepts a plain string or empty input cleanly", () => {
    assert.deepEqual(layoutLines(""), [{ prefix: "", indent: "", marker: "", pieces: [] }]);
    assert.deepEqual(layoutLines([]), [{ prefix: "", indent: "", marker: "", pieces: [] }]);
  });
});
