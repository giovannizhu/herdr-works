import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { project } from "../mods/translate/core/loupe-engine.js";
import { cacheKey, createTranslationCache, termsVersion } from "../mods/translate/core/translation-cache.js";
import { rowsOf, terminalSnapshot } from "./fixtures.js";

// A snapshot of a working agent at `now` ms, carrying the previous projection's fingerprints.
function working(lines, now, previous = null, overrides = {}) {
  return terminalSnapshot({ lines, agentStatus: "working", now, fingerprints: previous?.fingerprints, ...overrides });
}

describe("Streaming: settle detection", () => {
  const first = ["The build finished and every test passed.", "", "Now I am updating the"];
  const later = ["The build finished and every test passed.", "", "Now I am updating the README so the"];

  it("holds back only the tail paragraph when the Loupe opens on a working agent", () => {
    const out = project(working(first, 0));
    assert.deepEqual(out.work.map((w) => w.text), ["The build finished and every test passed."]);
    assert.deepEqual(out.slots.map((s) => s.kind), ["prose", "streaming"]);
  });

  it("never marks a paragraph above the tail as streaming, even one new to the Loupe", () => {
    const a = project(working(["Old paragraph.", "", "Now I am updating the"], 0));
    const b = project(working(["Scrolled into view.", "", "Old paragraph.", "", "Now I am updating the README"], 300, a));
    assert.deepEqual(b.slots.map((s) => s.kind), ["prose", "prose", "streaming"]);
  });

  it("treats the last prose paragraph as the tail when a rule and a prompt follow it", () => {
    const lines = ["Done with step one.", "", "Now I am updating the", "", "─────", "> "];
    const out = project(working(lines, 0));
    assert.deepEqual(out.slots.filter((s) => s.kind !== "passthrough").map((s) => s.kind), ["prose", "streaming"]);
  });

  it("translates a paragraph unchanged across two reads (~1s) and keeps the changing tail streaming", () => {
    const a = project(working(first, 0));
    const b = project(working(first.slice(0, 2).concat(["Now I am updating the README"]), 500, a));
    const c = project(working(later, 1000, b));
    assert.deepEqual(c.work.map((w) => w.text), ["The build finished and every test passed."]);
    assert.deepEqual(c.slots.map((s) => [s.kind, s.state]), [["prose", "pending"], ["streaming", "pending"]]);
  });

  it("does not settle a tail seen only half a second ago", () => {
    const a = project(working(first, 0));
    const b = project(working(first, 500, a));
    assert.deepEqual(b.work.map((w) => w.text), ["The build finished and every test passed."]);
    assert.equal(b.slots[1].kind, "streaming");
  });

  it("translates everything at once when the agent is not working", () => {
    for (const agentStatus of ["done", "idle", null]) {
      const out = project(terminalSnapshot({ lines: first, agentStatus, now: 0 }));
      assert.deepEqual(out.slots.map((s) => s.kind), ["prose", "prose"], String(agentStatus));
      assert.equal(out.work.length, 2);
    }
  });

  it("shows a cached translation even while it is still settling", () => {
    const a = project(working(first, 0));
    const key = a.slots[0].key;
    const out = project(working(first, 100, a, { translations: { [key]: "构建完成，所有测试都通过了。" } }));
    assert.equal(out.slots[0].kind, "prose");
    assert.equal(out.slots[0].state, "translated");
  });
});

// Claude Code's permission prompt, as plain cells (rows 0-13).
const claudeMenu = [
  "⏺ Bash(rm -rf build)",
  "  ⎿  Running…",
  "",
  "────────────────────────────────────────────────",
  " Bash command",
  "",
  "   rm -rf build",
  "   Remove the build directory",
  "",
  " Do you want to proceed?",
  " ❯ 1. Yes",
  "   2. Yes, and don't ask again for rm commands in /Users/dev/my-app",
  "   3. No, and tell Claude what to do differently (esc)",
  "",
];

// Codex's approval prompt: the command sits between the question and the menu.
const codexMenu = [
  "• I need to run the tests before committing.",
  "",
  "  Would you like to run the following command?",
  "",
  "  $ npm test",
  "",
  "› 1. Yes, proceed (y)",
  "  2. Yes, and don't ask again for this command (a)",
  "  3. No, and tell Codex what to do differently (esc)",
  "",
  "  Press enter to confirm or esc to cancel",
];

const blocked = (lines, overrides = {}) => terminalSnapshot({ lines, agentStatus: "blocked", now: 0, ...overrides });

describe("Blocked menu", () => {
  it("turns Claude Code's question and numbered choices into one blocked slot", () => {
    const out = project(blocked(claudeMenu));
    const slot = out.slots.find((s) => s.kind === "blocked");
    assert.equal(slot.rowFrom, 9);
    assert.equal(slot.rowTo, 13);
    assert.equal(slot.prompt.text, "Do you want to proceed?");
    assert.deepEqual(slot.detail, []);
    assert.deepEqual(slot.choices.map(({ key, label }) => ({ key, label })), [
      { key: "1", label: "Yes" },
      { key: "2", label: "Yes, and don't ask again for rm commands in /Users/dev/my-app" },
      { key: "3", label: "No, and tell Claude what to do differently" },
    ]);
    assert.equal(out.hud.blockedOutside, false);
    // The rows above the question keep their own slots.
    assert.ok(out.slots.some((s) => s.kind !== "blocked" && s.rowFrom === 4));
    assert.ok(!out.slots.some((s) => s.kind !== "blocked" && s.rowTo > 9 && s.rowFrom < 13));
  });

  it("keeps the command between Codex's question and its menu as original detail lines", () => {
    const out = project(blocked(codexMenu));
    const slot = out.slots.find((s) => s.kind === "blocked");
    assert.equal(slot.rowFrom, 2);
    assert.equal(slot.rowTo, 9);
    assert.equal(slot.prompt.text, "Would you like to run the following command?");
    assert.deepEqual(slot.detail, [{ row: 4, text: "  $ npm test" }]);
    assert.deepEqual(slot.choices.map((c) => c.label), [
      "Yes, proceed (y)",
      "Yes, and don't ask again for this command (a)",
      "No, and tell Codex what to do differently",
    ]);
  });

  it("reads a menu drawn inside a box", () => {
    const out = project(blocked([
      "╭──────────────────────────────╮",
      "│ Do you want to make this edit? │",
      "│ ❯ 1. Yes                       │",
      "│   2. No                        │",
      "╰──────────────────────────────╯",
    ]));
    const slot = out.slots.find((s) => s.kind === "blocked");
    assert.equal(slot.prompt.text, "Do you want to make this edit?");
    assert.deepEqual(slot.choices.map((c) => c.label), ["Yes", "No"]);
  });

  it("translates the question and each choice, and shows cached ones", () => {
    const first = project(blocked(claudeMenu));
    const slot = first.slots.find((s) => s.kind === "blocked");
    const texts = first.work.map((w) => w.text);
    assert.ok(texts.includes("Do you want to proceed?"));
    assert.ok(texts.includes("No, and tell Claude what to do differently"));
    const translations = { [slot.prompt.key]: "要继续吗？", [slot.choices[0].labelKey]: "是" };
    const again = project(blocked(claudeMenu, { translations })).slots.find((s) => s.kind === "blocked");
    assert.equal(again.prompt.translated, "要继续吗？");
    assert.equal(again.choices[0].translated, "是");
    assert.equal(again.choices[1].translated, null);
  });

  it("shares cache lookup, Protected Term versioning, Reading Language rules, and work deduplication with prose slots", () => {
    const lines = [
      "Do you want to proceed?",
      "",
      "Do you want to proceed?",
      "❯ 1. Yes",
      "  2. 继续执行",
      "  3. Yes",
    ];
    const protectedTerms = ["CustomTerm"];
    const version = termsVersion(protectedTerms);
    const promptKey = cacheKey({ text: "Do you want to proceed?", direction: "read", targetLang: "zh-CN" }, version);
    const yesKey = cacheKey({ text: "Yes", direction: "read", targetLang: "zh-CN" }, version);

    const first = project(blocked(lines, { protectedTerms }));
    const prose = first.slots.find((s) => s.kind === "prose");
    const menuSlot = first.slots.find((s) => s.kind === "blocked");
    assert.equal(prose.key, promptKey);
    assert.equal(menuSlot.prompt.key, promptKey);
    // Repeated across prose slot + blocked prompt, and duplicated choice "Yes": queued once each; native choice skipped.
    assert.deepEqual(first.work.map((w) => [w.key, w.text]), [
      [promptKey, "Do you want to proceed?"],
      [yesKey, "Yes"],
    ]);
    assert.equal(menuSlot.choices[1].labelKey, null);
    assert.equal(menuSlot.choices[1].translated, null);

    // LRU translation cache resolves both the prose slot and the blocked card from the same key.
    const cache = createTranslationCache();
    cache.set(promptKey, "要继续吗？");
    cache.set(yesKey, "是");
    const cached = project(blocked(lines, { protectedTerms, translations: cache }));
    assert.equal(cached.slots.find((s) => s.kind === "prose").state, "translated");
    const cachedMenu = cached.slots.find((s) => s.kind === "blocked");
    assert.equal(cachedMenu.prompt.translated, "要继续吗？");
    assert.equal(cachedMenu.choices[0].translated, "是");
    assert.equal(cachedMenu.choices[2].translated, "是");
    assert.deepEqual(cached.work, []);

    // Reading Language = English translates Chinese choices and skips English prompt/choices.
    const enOut = project(blocked(lines, { languages: { reading: "en" }, protectedTerms }));
    assert.deepEqual(enOut.work.map((w) => [w.text, w.targetLang]), [["继续执行", "en"]]);
  });

  it("only makes a blocked slot while the agent reports blocked", () => {
    for (const agentStatus of ["working", "done", "idle", null]) {
      const out = project(terminalSnapshot({ lines: claudeMenu, agentStatus, now: 0 }));
      assert.ok(!out.slots.some((s) => s.kind === "blocked"), String(agentStatus));
      assert.equal(out.hud.blockedOutside, false);
    }
  });

  it("flags a menu below the Loupe and says where to move it", () => {
    const lines = [...claudeMenu.slice(0, 9), ...Array(20).fill("x"), ...claudeMenu.slice(9)];
    const out = project(blocked(lines, { loupe: { top: 0, height: 200 } }));
    assert.ok(!out.slots.some((s) => s.kind === "blocked"));
    assert.equal(out.hud.blockedOutside, true);
    // Moved down, keeping its height, until the whole menu is inside.
    assert.equal(out.blockedJump.rect.height, 200);
    assert.ok(out.blockedJump.rect.top > 0);
    const moved = project(blocked(lines, { loupe: out.blockedJump.rect }));
    assert.ok(moved.slots.some((s) => s.kind === "blocked"));
    assert.equal(moved.hud.blockedOutside, false);
  });

  it("asks to scroll to the bottom when the menu is not in the rows read (history scrolled back)", () => {
    const scroll = { total: 200, offset: 100, len: 36, from_bottom: 64 };
    const out = project(blocked(Array(10).fill("old output"), { scroll, rows: { from: 90, total: 200, rows: rowsOf(Array(60).fill("old output")) } }));
    assert.equal(out.hud.blockedOutside, true);
    assert.deepEqual(out.blockedJump, { scrollLines: 64 });
  });
});

describe("Attention status in the HUD", () => {
  it("reports only the status the agent itself reports, and none on a quiet Loupe", () => {
    assert.equal(project(terminalSnapshot({ lines: ["hello there"], agentStatus: "working", now: 0 })).hud.status, "working");
    assert.equal(project(terminalSnapshot({ lines: ["hello there"] })).hud.status, null);
    assert.equal(project(terminalSnapshot({ lines: [], agentStatus: "blocked", now: 0 })).hud.status, null);
  });
});

describe("Blocked menu for the Composer", () => {
  it("hands the menu's choices on, inside the Loupe or not, so a typed digit picks one", () => {
    const out = project(blocked(claudeMenu, { loupe: { top: 0, height: 60 } }));
    assert.deepEqual(out.blockedMenu.choices.map((c) => c.key), ["1", "2", "3"]);
    assert.equal(project(terminalSnapshot({ lines: claudeMenu, agentStatus: "working", now: 0 })).blockedMenu, null);
  });
});
