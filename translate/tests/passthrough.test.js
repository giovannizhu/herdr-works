import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { project } from "../mods/translate/core/loupe-engine.js";
import { terminalSnapshot } from "./fixtures.js";

/** Slots of a projected screen as `{ kind, rows: "from-to", original }`, rowTo exclusive. */
const slotsOf = (lines) => project(terminalSnapshot({ lines })).slots
  .map(({ kind, rowFrom, rowTo, original }) => ({ kind, rows: `${rowFrom}-${rowTo}`, original }));

describe("Passthrough Slots: non-prose output is never translated", () => {
  it("keeps a fenced code block whole, blank lines included, as one Passthrough Slot", () => {
    assert.deepEqual(slotsOf([
      "Run this to install:",
      "",
      "```sh",
      "npm install",
      "",
      "npm test",
      "```",
      "",
      "Then restart Herdr.",
    ]), [
      { kind: "prose", rows: "0-1", original: ["Run this to install:"] },
      { kind: "passthrough", rows: "2-7", original: ["```sh", "npm install", "", "npm test", "```"] },
      { kind: "prose", rows: "8-9", original: ["Then restart Herdr."] },
    ]);
  });

  it("passes a unified diff through, splitting it from the prose line that introduces it", () => {
    assert.deepEqual(slotsOf([
      "The fix is small. Here is the change:",
      "diff --git a/src/greet.js b/src/greet.js",
      "index 3b18e51..a9c2f1d 100644",
      "--- a/src/greet.js",
      "+++ b/src/greet.js",
      "@@ -1,3 +1,3 @@",
      " export function greet(name) {",
      "-  return \"hi \" + name;",
      "+  return `Hello, ${name}!`;",
      " }",
    ]).map(({ kind, rows }) => ({ kind, rows })), [
      { kind: "prose", rows: "0-1" },
      { kind: "passthrough", rows: "1-10" },
    ]);
  });

  it("passes stack traces through whole, error headline included (Node and Python)", () => {
    assert.deepEqual(slotsOf([
      "The test run failed:",
      "",
      "TypeError: Cannot read properties of undefined (reading 'name')",
      "    at greet (/Users/dev/my-app/src/greet.js:2:22)",
      "    at Object.<anonymous> (/Users/dev/my-app/test/greet.test.js:5:3)",
      "",
      "Traceback (most recent call last):",
      "  File \"/Users/dev/my-app/main.py\", line 3, in <module>",
      "    greet()",
      "NameError: name 'greet' is not defined",
    ]).map(({ kind, rows }) => ({ kind, rows })), [
      { kind: "prose", rows: "0-1" },
      { kind: "passthrough", rows: "2-5" },
      { kind: "passthrough", rows: "6-10" },
    ]);
  });

  it("passes code indented four or more spaces through, splitting it from the prose around it", () => {
    assert.deepEqual(slotsOf([
      "Add this helper to the file:",
      "    export function shout(text) {",
      "      return text.toUpperCase();",
      "    }",
      "Then call it from main.",
    ]).map(({ kind, rows }) => ({ kind, rows })), [
      { kind: "prose", rows: "0-1" },
      { kind: "passthrough", rows: "1-4" },
      { kind: "prose", rows: "4-5" },
    ]);
  });

  it("keeps nested list items and their hanging indents as prose", () => {
    assert.deepEqual(slotsOf([
      "⏺ The plan has two parts:",
      "  - Parse the rows the terminal shows",
      "    - Strip box borders first, then",
      "      classify each logical line.",
      "  1. Render the slots",
      "     over the rows they came from.",
    ]).map(({ kind, rows }) => ({ kind, rows })), [
      { kind: "prose", rows: "0-6" },
    ]);
  });

  it("passes rules and spinner status lines through (Claude Code, Codex, braille spinners)", () => {
    assert.deepEqual(slotsOf([
      "⏺ All tests pass.",
      "────────────────────────────────────────",
      "✻ Pondering… (12s · ↑ 1.2k tokens · esc to interrupt)",
      "",
      "• Working (8s • esc to interrupt)",
      "",
      "⠹ Installing dependencies...",
      "",
      "-----",
      "* * *",
    ]).map(({ kind, rows }) => ({ kind, rows })), [
      { kind: "prose", rows: "0-1" },
      { kind: "passthrough", rows: "1-3" },
      { kind: "passthrough", rows: "4-5" },
      { kind: "passthrough", rows: "6-7" },
      { kind: "passthrough", rows: "8-10" },
    ]);
  });

  it("passes shell and agent input prompts through, but not a numbered menu choice", () => {
    assert.deepEqual(slotsOf([
      "$ npm test",
      "dev@box:~/my-app$ git status",
      "➜  my-app git:(main) ls",
      "❯ ls -la",
      "> fix the failing test",
      "›",
      "",
      "Do you want to proceed?",
      "❯ 1. Yes",
      "  2. No",
    ]).map(({ kind, rows }) => ({ kind, rows })), [
      { kind: "passthrough", rows: "0-6" },
      { kind: "prose", rows: "7-10" },
    ]);
  });

  it("passes Claude Code tool summaries through and keeps the agent's prose around them", () => {
    assert.deepEqual(slotsOf([
      "⏺ I'll fix the greeting and run the tests.",
      "",
      "⏺ Read(src/greet.js)",
      "  ⎿  Read 12 lines (ctrl+r to expand)",
      "",
      "⏺ Update(src/greet.js)",
      "  ⎿  Updated src/greet.js with 1 addition and 1 removal",
      "       1    export function greet(name) {",
      "       2 -    return \"hi \" + name;",
      "       2 +    return `Hello, ${name}!`;",
      "       3    }",
      "",
      "⏺ Bash(npm test)",
      "  ⎿  > my-app@1.0.0 test",
      "     > node --test",
      "     … +14 lines (ctrl+r to expand)",
      "",
      "⏺ The greeting is fixed and all 14 tests pass.",
    ]).map(({ kind, rows }) => ({ kind, rows })), [
      { kind: "prose", rows: "0-1" },
      { kind: "passthrough", rows: "2-4" },
      { kind: "passthrough", rows: "5-11" },
      { kind: "passthrough", rows: "12-16" },
      { kind: "prose", rows: "17-18" },
    ]);
  });

  it("passes Codex tool summaries through, but not prose that starts with the same verb", () => {
    assert.deepEqual(slotsOf([
      "• Ran npm test",
      "  └ > my-app@1.0.0 test",
      "    > node --test",
      "",
      "• Edited src/greet.js (+1 -1)",
      "    1   export function greet(name) {",
      "    2 -   return \"hi \" + name;",
      "    2 +   return `Hello, ${name}!`;",
      "",
      "• Explored",
      "  └ Read greet.js",
      "    Search greet in src",
      "",
      "─ Worked for 12s ──────────────────────",
      "",
      "• Read the failing test first: it expects a capitalised greeting.",
    ]).map(({ kind, rows }) => ({ kind, rows })), [
      { kind: "passthrough", rows: "0-3" },
      { kind: "passthrough", rows: "4-8" },
      { kind: "passthrough", rows: "9-12" },
      { kind: "passthrough", rows: "13-14" },
      { kind: "prose", rows: "15-16" },
    ]);
  });
});

describe("Framed prose", () => {
  it("sends framed prose for translation without its borders, rows the frame wrapped flowing into one line", () => {
    const out = project(terminalSnapshot({ lines: [
      "╭───────────────────────────────────────────────╮",
      "│ This command changes files outside the        │",
      "│ project. Review it before you approve.        │",
      "╰───────────────────────────────────────────────╯",
    ] }));
    assert.deepEqual(out.work.map((item) => item.text), [
      "This command changes files outside the project. Review it before you approve.",
    ]);
  });

  it("strips box borders before translation and passes the frame itself through", () => {
    assert.deepEqual(slotsOf([
      "╭───────────────────────────────────────────────╮",
      "│ This command changes files outside the        │",
      "│ project. Review it before you approve.        │",
      "│                                               │",
      "│ It cannot be undone.                          │",
      "╰───────────────────────────────────────────────╯",
      "╭───────────────────────────────────────────────╮",
      "│ > fix the failing test                        │",
      "╰───────────────────────────────────────────────╯",
    ]), [
      { kind: "passthrough", rows: "0-1", original: ["╭───────────────────────────────────────────────╮"] },
      { kind: "prose", rows: "1-3", original: ["This command changes files outside the", "project. Review it before you approve."] },
      { kind: "prose", rows: "4-5", original: ["It cannot be undone."] },
      { kind: "passthrough", rows: "5-9", original: [
        "╰───────────────────────────────────────────────╯",
        "╭───────────────────────────────────────────────╮",
        "│ > fix the failing test                        │",
        "╰───────────────────────────────────────────────╯",
      ] },
    ]);
  });
});

describe("Translation work", () => {
  it("never sends a Passthrough Slot for translation: 0 of its characters reach the work list", () => {
    const code = ["```js", "const greeting = \"hi\";", "```"];
    const diff = ["@@ -1 +1 @@", "-const greeting = \"hi\";", "+const greeting = \"hello\";"];
    const out = project(terminalSnapshot({ lines: [
      "Change the greeting:",
      "",
      ...code,
      "",
      ...diff,
      "",
      "⏺ Bash(npm test)",
      "  ⎿  14 passing",
      "",
      "All tests pass now.",
    ] }));
    const sent = out.work.map((item) => item.text).join("\n");
    assert.match(sent, /Change the greeting:/);
    assert.match(sent, /All tests pass now\./);
    for (const line of [...code, ...diff, "Bash(npm test)", "14 passing"]) {
      assert.equal(sent.includes(line), false, `passthrough text in work: ${line}`);
    }
  });
});
