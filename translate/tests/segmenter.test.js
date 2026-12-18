import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { MAX_EXTRA_ROWS, READ_LIMIT, readParagraphs, readWindow, rowText, segmentRows } from "../mods/translate/core/segmenter.js";
import { project, readWindow as engineReadWindow } from "../mods/translate/core/loupe-engine.js";
import * as slotTranslation from "../mods/translate/core/slot-translation.js";
import { rowsOf, terminalSnapshot } from "./fixtures.js";

describe("Segmenter: unified ADR-0001 terminal-row seam", () => {
  it("extracts row text and computes bounded read windows using the single READ_LIMIT", () => {
    assert.equal(READ_LIMIT, 128);
    assert.equal(MAX_EXTRA_ROWS, 3 * READ_LIMIT);
    const [row] = rowsOf(["  hello world   "]);
    assert.equal(rowText(row), "  hello world");
    assert.equal(rowText(null), "");
    assert.deepEqual(readWindow({ total: 500, offset: 400, len: 36, from_bottom: 64 }, 500), { from: 376, count: 84 });
    assert.deepEqual(readWindow({ total: 900, offset: 700, len: 120, from_bottom: 80 }, 900), { from: 696, count: READ_LIMIT });
    assert.deepEqual(readWindow(null, 60, 40), { from: 20, count: 40 });
  });

  it("segments framed prose, Passthrough Slots, and blocked menus through one call", () => {
    const lines = [
      "╭───────────────────────────────────────────────╮",
      "│ Review this change before approving.          │",
      "│                                               │",
      "│ Do you want to proceed?                       │",
      "│ ❯ 1. Yes                                      │",
      "│   2. No (esc)                                 │",
      "╰───────────────────────────────────────────────╯",
    ];
    const withoutMenu = segmentRows(rowsOf(lines), { from: 10 });
    assert.equal(withoutMenu.menu, null);
    assert.deepEqual(withoutMenu.slots.map(({ kind, rowFrom, rowTo, text }) => ({ kind, rowFrom, rowTo, text })), [
      { kind: "passthrough", rowFrom: 10, rowTo: 11, text: undefined },
      { kind: "prose", rowFrom: 11, rowTo: 12, text: "Review this change before approving." },
      { kind: "prose", rowFrom: 13, rowTo: 16, text: "Do you want to proceed?\n❯ 1. Yes\n  2. No (esc)" },
      { kind: "passthrough", rowFrom: 16, rowTo: 17, text: undefined },
    ]);

    const withMenu = segmentRows(rowsOf(lines), { from: 10, detectMenu: true });
    assert.deepEqual(withMenu.menu, {
      rowFrom: 13,
      rowTo: 16,
      menuFrom: 14,
      prompt: "Do you want to proceed?",
      detail: [],
      choices: [
        { key: "1", label: "Yes" },
        { key: "2", label: "No" },
      ],
    });
  });
});

/** A fake `terminalRows(from, count)` over `lines`, recording each call; at most READ_LIMIT rows a call. */
function fakeTerminal(lines, cols = 80) {
  const all = rowsOf(lines, cols);
  const calls = [];
  const read = (from, count) => {
    calls.push({ from, count });
    const n = Math.min(count, READ_LIMIT);
    return { total: all.length, rows: all.slice(from, from + n) };
  };
  return { read, calls };
}

const paragraph = (word, count) => Array.from({ length: count }, (_v, i) => `${word} ${i} goes on`);
const proseTexts = (read) => segmentRows(read.rows, { from: read.from }).slots
  .filter((slot) => slot.kind === "prose")
  .map((slot) => slot.text);

describe("Paragraph reads: whole paragraphs at the read window's edges", () => {
  it("reads past both window edges to the paragraph boundaries, so a cut paragraph is sent whole", () => {
    const lines = ["Intro.", "", ...paragraph("long", 60), "", "Short.", "", ...paragraph("tail", 50), "", "End."];
    const { read } = fakeTerminal(lines);
    const at = readParagraphs(read, { from: 22, count: 50 }, { total: lines.length });
    assert.deepEqual([at.from, at.cutTop, at.cutBottom], [1, false, false]);
    const whole = proseTexts(at);
    assert.equal(whole[0], paragraph("long", 60).join("\n"));
    assert.equal(whole[whole.length - 1], paragraph("tail", 50).join("\n"));
  });

  it("sends the same text wherever the window cuts the paragraph", () => {
    const lines = ["", ...paragraph("long", 90), ""];
    const { read } = fakeTerminal(lines);
    const first = proseTexts(readParagraphs(read, { from: 30, count: 20 }, { total: lines.length }));
    const later = proseTexts(readParagraphs(read, { from: 60, count: 20 }, { total: lines.length }));
    assert.deepEqual(first, later);
  });

  it("reads nothing extra when the window already starts and ends on a boundary", () => {
    const lines = ["Above.", "", "Inside.", "", "Below."];
    const { read, calls } = fakeTerminal(lines);
    const at = readParagraphs(read, { from: 1, count: 3 }, { total: lines.length });
    assert.deepEqual(calls, [{ from: 1, count: 3 }]);
    assert.deepEqual([at.from, at.rows.length, at.cutTop, at.cutBottom], [1, 3, false, false]);
  });

  it("follows a wrapped row across a blank row at the bottom edge", () => {
    const lines = ["", "Wrapped row \\", "", "still the same paragraph.", "", "Next."];
    const { read } = fakeTerminal(lines, 0);
    const at = readParagraphs(read, { from: 0, count: 3 }, { total: lines.length });
    assert.equal(proseTexts(at)[0], "Wrapped row\nstill the same paragraph.");
  });

  it("gives up past its bound and marks the edge it could not close as cut", () => {
    const lines = ["", ...paragraph("huge", 1200), ""];
    const { read, calls } = fakeTerminal(lines);
    const at = readParagraphs(read, { from: 600, count: 40 }, { total: lines.length });
    assert.deepEqual([at.cutTop, at.cutBottom], [true, true]);
    assert.ok(calls.every((call) => call.count <= READ_LIMIT));
    assert.ok(at.rows.length < 1200);
  });
});

describe("Paragraph reads: fenced code blocks across blank rows", () => {
  const fencedDoc = [
    "Intro prose.",
    "",
    "```js",
    "function first() {",
    "  return 1;",
    "}",
    "",
    "function second() {",
    "  return 2;",
    "}",
    "```",
    "",
    "Outro prose.",
  ];

  it("expands past blank rows inside a fenced block when the window cuts its bottom edge", () => {
    const { read } = fakeTerminal(fencedDoc);
    // Ends before the internal blank row (row 5) and ON the internal blank row (row 6).
    for (const count of [6, 7]) {
      const at = readParagraphs(read, { from: 0, count }, { total: fencedDoc.length });
      assert.deepEqual([at.from, at.cutTop, at.cutBottom], [0, false, false]);
      const { slots } = segmentRows(at.rows, { from: at.from });
      assert.deepEqual(slots.map(({ kind, rowFrom, rowTo }) => ({ kind, rowFrom, rowTo })), [
        { kind: "prose", rowFrom: 0, rowTo: 1 },
        { kind: "passthrough", rowFrom: 2, rowTo: 11 },
      ]);
    }
  });

  it("expands past blank rows inside a fenced block when the window starts after or on an internal blank row", () => {
    const { read } = fakeTerminal(fencedDoc);
    // Starts ON the internal blank row (row 6) and AFTER it (row 7), with the closing fence in view.
    for (const from of [6, 7]) {
      const at = readParagraphs(read, { from, count: fencedDoc.length - from }, { total: fencedDoc.length });
      assert.deepEqual([at.from, at.cutTop, at.cutBottom], [1, false, false]);
      const out = project(terminalSnapshot({
        lines: fencedDoc,
        rows: at,
        scroll: { total: fencedDoc.length, offset: 0, len: 36, from_bottom: 0 },
      }));
      assert.deepEqual(out.slots.map(({ kind, rowFrom, rowTo }) => ({ kind, rowFrom, rowTo })), [
        { kind: "passthrough", rowFrom: 2, rowTo: 11 },
        { kind: "prose", rowFrom: 12, rowTo: 13 },
      ]);
      assert.deepEqual(out.work.map((w) => w.text), ["Outro prose."]);
    }
  });

  it("recovers the opening fence above a tall fenced code block spanning more than READ_LIMIT rows", () => {
    const lines = [
      "Intro.",
      "",
      "~~~py",
      ...Array.from({ length: 140 }, (_v, i) => `x_${i} = ${i}`),
      "",
      "result = sum()",
      "~~~",
      "",
      "Summary sentence.",
    ];
    const { read } = fakeTerminal(lines);
    const windowFrom = 144; // "result = sum()" after the internal blank row
    const at = readParagraphs(read, { from: windowFrom, count: lines.length - windowFrom }, { total: lines.length });
    assert.deepEqual([at.from, at.cutTop, at.cutBottom], [1, false, false]);
    const { slots } = segmentRows(at.rows, { from: at.from });
    assert.deepEqual(slots.map(({ kind, rowFrom, rowTo }) => ({ kind, rowFrom, rowTo })), [
      { kind: "passthrough", rowFrom: 2, rowTo: 146 },
      { kind: "prose", rowFrom: 147, rowTo: 148 },
    ]);
  });

  it("preserves framed fenced code blocks across framed blank rows", () => {
    const lines = [
      "╭──────────────────────╮",
      "│ ```sh                │",
      "│ npm install          │",
      "│                      │",
      "│ npm test             │",
      "│ ```                  │",
      "╰──────────────────────╯",
    ];
    const { read } = fakeTerminal(lines);
    const at = readParagraphs(read, { from: 0, count: 4 }, { total: lines.length });
    const { slots } = segmentRows(at.rows, { from: at.from });
    assert.deepEqual(slots.map(({ kind, rowFrom, rowTo }) => ({ kind, rowFrom, rowTo })), [
      { kind: "passthrough", rowFrom: 0, rowTo: 1 },
      { kind: "passthrough", rowFrom: 1, rowTo: 6 },
      { kind: "passthrough", rowFrom: 6, rowTo: 7 },
    ]);
  });

  it("handles a streaming unclosed fence at the bottom without expanding past the top boundary", () => {
    const lines = [
      "Earlier prose.",
      "",
      "```js",
      "const a = 1;",
      "",
      "const b = 2;",
    ];
    const { read } = fakeTerminal(lines);
    const at = readParagraphs(read, { from: 1, count: 5 }, { total: lines.length });
    assert.deepEqual([at.from, at.cutTop, at.cutBottom], [1, false, false]);
    const { slots } = segmentRows(at.rows, { from: at.from });
    assert.deepEqual(slots.map(({ kind, rowFrom, rowTo }) => ({ kind, rowFrom, rowTo })), [
      { kind: "passthrough", rowFrom: 2, rowTo: 6 },
    ]);
  });

  it("trims back cleanly when recovering an opening fence above a closing fence followed by long prose", () => {
    const lines = [
      ...fencedDoc.slice(0, 12),
      ...paragraph("trailing", 500),
    ];
    const { read } = fakeTerminal(lines);
    // Window starts on the blank row inside the fence and ends on the blank row after the closing fence.
    const at = readParagraphs(read, { from: 6, count: 6 }, { total: lines.length });
    assert.deepEqual([at.from, at.rows.length, at.cutTop, at.cutBottom], [1, 11, false, false]);
    const { slots } = segmentRows(at.rows, { from: at.from });
    assert.deepEqual(slots.map(({ kind, rowFrom, rowTo }) => ({ kind, rowFrom, rowTo })), [
      { kind: "passthrough", rowFrom: 2, rowTo: 11 },
    ]);
  });

  it("recovers an opening fence above window.from even when an unclosed streaming fence below cancels parity", () => {
    const tagged = [
      "Intro prose.",
      "",
      "```js",
      "function first() {}",
      "",
      "function second() {}",
      "```",
      "",
      "Middle prose.",
      "",
      "```ts",
      "const streaming = 1;",
    ];
    const { read: readTagged } = fakeTerminal(tagged);
    const atTagged = readParagraphs(readTagged, { from: 4, count: tagged.length - 4 }, { total: tagged.length });
    assert.deepEqual([atTagged.from, atTagged.cutTop, atTagged.cutBottom], [1, false, false]);
    const taggedSlots = segmentRows(atTagged.rows, { from: atTagged.from }).slots;
    assert.deepEqual(taggedSlots.map(({ kind, rowFrom, rowTo, text }) => ({ kind, rowFrom, rowTo, text })), [
      { kind: "passthrough", rowFrom: 2, rowTo: 7, text: undefined },
      { kind: "prose", rowFrom: 8, rowTo: 9, text: "Middle prose." },
      { kind: "passthrough", rowFrom: 10, rowTo: 12, text: undefined },
    ]);

    // Also when both the closing fence and the streaming fence below are bare ``` without info strings.
    const bare = tagged.map((line) => (line.startsWith("```") ? "```" : line));
    const { read: readBare } = fakeTerminal(bare);
    const atBare = readParagraphs(readBare, { from: 4, count: bare.length - 4 }, { total: bare.length });
    assert.deepEqual([atBare.from, atBare.cutTop, atBare.cutBottom], [1, false, false]);
    const bareSlots = segmentRows(atBare.rows, { from: atBare.from }).slots;
    assert.deepEqual(bareSlots.map(({ kind, rowFrom, rowTo, text }) => ({ kind, rowFrom, rowTo, text })), [
      { kind: "passthrough", rowFrom: 2, rowTo: 7, text: undefined },
      { kind: "prose", rowFrom: 8, rowTo: 9, text: "Middle prose." },
      { kind: "passthrough", rowFrom: 10, rowTo: 12, text: undefined },
    ]);
  });

  it("returns an empty read without extra terminal calls when the initial window is empty", () => {
    const lines = ["Intro.", "", "Body."];
    const { read, calls } = fakeTerminal(lines);
    const at = readParagraphs(read, { from: 2, count: 0 }, { total: lines.length });
    assert.deepEqual(calls, [{ from: 2, count: 0 }]);
    assert.deepEqual(at, { from: 2, total: lines.length, rows: [], cutTop: false, cutBottom: false });
  });
});

describe("Segmenter: single owner invariants across callers", () => {
  it("shares one readWindow implementation with the Loupe Engine and drops the dead paragraphText fallback", () => {
    assert.equal(engineReadWindow, readWindow);
    assert.equal("paragraphText" in slotTranslation, false);
  });
});
