import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { localizeMessage, msg } from "../mods/translate/core/i18n.js";
import { project } from "../mods/translate/core/loupe-engine.js";
import {
  COPY_STRIP_HEIGHT,
  ERROR_STRIP_BAND,
  ERROR_STRIP_HEIGHT,
  ERROR_STRIP_TOP,
  FOLD_CONTROL_HEIGHT,
  FOLD_CONTROL_MARGIN,
  HUD_BAND,
  HUD_HEIGHT,
  HUD_TOP,
  PROSE_LINE,
  PROSE_SIZE,
  TEXT_RIGHT_INSET,
} from "../mods/translate/core/overflow.js";
import { cacheKey, termsVersion } from "../mods/translate/core/translation-cache.js";
import { DEFAULT_PROTECTED_TERMS } from "../mods/translate/core/shield.js";
import { terminalSnapshot } from "./fixtures.js";

const version = termsVersion(DEFAULT_PROTECTED_TERMS);
const keyOf = (text) => cacheKey({ text, direction: "read", targetLang: "zh-CN" }, version);
const translationsOf = (map) => new Map(Object.entries(map).map(([text, out]) => [keyOf(text), out]));

describe("Loupe Engine: HUD controls and visibility", () => {
  it("orders X-Ray, Reply, Settings, and Close last when the Loupe has content to read", () => {
    const out = project(terminalSnapshot({ lines: ["The build finished."] }));
    assert.equal(out.hud.visible, true);
    assert.deepEqual(out.hud.controls, ["xray", "reply", "settings", "close"]);
  });

  it("keeps only Close while the quiet line shows, so one click can always close the Loupe", () => {
    for (const overrides of [
      { focus: { space: "s1", tab: "tab1", pane: "p2", terminal: null }, panes: [], scroll: null, rows: null },
      { rows: null },
      { lines: ["", "   "] },
    ]) {
      const out = project(terminalSnapshot(overrides));
      assert.ok(out.quiet, "projection is quiet");
      assert.equal(out.hud.visible, true);
      assert.deepEqual(out.hud.controls, ["close"]);
    }
  });

  it("hides the HUD while quiet when no controls are offered (the drag/gesture window copy)", () => {
    const out = project(terminalSnapshot({ rows: null, hud: { offered: {} } }));
    assert.equal(out.hud.visible, false);
    assert.deepEqual(out.hud.controls, []);
  });

  it("leaves out controls whose handlers are not offered and preserves order", () => {
    const out = project(terminalSnapshot({ lines: ["Hello."], hud: { offered: { settings: true } } }));
    assert.equal(out.hud.visible, true);
    assert.deepEqual(out.hud.controls, ["settings"]);
  });

  it("suppresses the HUD entirely when hud is false", () => {
    const out = project(terminalSnapshot({ lines: ["Hello."], hud: false }));
    assert.equal(out.hud.visible, false);
    assert.deepEqual(out.hud.controls, []);
  });

  it("projects HUD cost state from the snapshot so Cost view needs no live runtime reads", () => {
    const over = project(terminalSnapshot({
      lines: ["Hello."],
      cost: { loaded: true, hasCredentials: true, manualOnly: false, usage: { month: "2026-12", billed: 452000, softCap: 450000, overCap: true } },
    }));
    assert.deepEqual(over.hud.cost, { overCap: true, billed: 452000, softCap: 450000, manualOnly: false });

    const manual = project(terminalSnapshot({
      lines: ["Hello."],
      cost: { loaded: true, hasCredentials: true, manualOnly: true, usage: { month: "2026-12", billed: 1000, softCap: 450000, overCap: false } },
    }));
    assert.deepEqual(manual.hud.cost, { overCap: false, billed: 0, softCap: 0, manualOnly: true });

    const unloaded = project(terminalSnapshot({
      lines: ["Hello."],
      cost: { loaded: false, hasCredentials: true, manualOnly: true, usage: { month: "2026-12", billed: 500000, softCap: 450000, overCap: true } },
    }));
    assert.equal(unloaded.hud.cost, null);

    const noCreds = project(terminalSnapshot({
      lines: ["Hello."],
      cost: { loaded: true, hasCredentials: false, manualOnly: true, usage: { month: "2026-12", billed: 500000, softCap: 450000, overCap: true } },
    }));
    assert.equal(noCreds.hud.cost, null);

    const quietOver = project(terminalSnapshot({
      rows: null,
      cost: { loaded: true, hasCredentials: true, manualOnly: true, usage: { month: "2026-12", billed: 500000, softCap: 450000, overCap: true } },
    }));
    assert.equal(quietOver.hud.cost, null);
  });
});

describe("Loupe Engine: canonical prose/chrome metrics, error-strip clearance, and Copy strip", () => {
  it("exports one canonical set of prose typography, inset, and chrome geometry constants", () => {
    assert.equal(PROSE_SIZE, 13.5);
    assert.equal(PROSE_LINE, 19.98);
    assert.equal(TEXT_RIGHT_INSET, 12);
    assert.equal(HUD_TOP, 6);
    assert.equal(HUD_HEIGHT, 24);
    assert.equal(HUD_BAND, 32);
    assert.equal(COPY_STRIP_HEIGHT, 20);
    assert.equal(ERROR_STRIP_TOP, 8);
    assert.equal(ERROR_STRIP_HEIGHT, 26);
    assert.equal(ERROR_STRIP_BAND, 38);
    assert.equal(FOLD_CONTROL_HEIGHT, 22);
    assert.equal(FOLD_CONTROL_MARGIN, 4);
  });

  it("clears the error strip automatically when snapshot.error is active", () => {
    const lines = ["Alpha.", "", "", "Beta."];
    const translations = translationsOf({ "Alpha.": "甲乙", "Beta.": "丙丁" });
    // loupe.top = 39 puts row 0 at top = 10px, inside ERROR_STRIP_BAND (38px).
    const withError = project(terminalSnapshot({ lines, translations, loupe: { top: 39, height: 300 }, error: "auth" }));
    assert.equal(withError.slots[0].top, 10);
    assert.equal(withError.slots[0].fit.top, ERROR_STRIP_BAND);
    assert.equal(withError.slots[0].fit.copyStripTop, 0);

    const noError = project(terminalSnapshot({ lines, translations, loupe: { top: 39, height: 300 }, error: null }));
    assert.equal(noError.slots[0].fit.top, 10);
  });

  it("drops the Copy strip below the HUD when a translated slot starts under it", () => {
    const lines = ["One.", "Two.", "Three."];
    const translations = translationsOf({ "One.\nTwo.\nThree.": "第一行。\n第二行。\n第三行。" });
    // Slot starts at top = 10px, 3 lines tall (~59.94px): HUD_BAND (32) - 10 = 22px offset.
    const underHud = project(terminalSnapshot({ lines, cols: 80, translations, loupe: { top: 39, height: 300 } }));
    assert.equal(underHud.slots[0].state, "translated");
    assert.equal(underHud.slots[0].fit.top, 10);
    assert.equal(underHud.slots[0].fit.copyStripTop, 22);

    // Below the HUD (top = 49px): stays at 0.
    const belowHud = project(terminalSnapshot({ lines, cols: 80, translations, loupe: { top: 0, height: 300 } }));
    assert.equal(belowHud.slots[0].fit.copyStripTop, 0);

    // Without HUD: stays at 0 even when starting at top = 10px.
    const noHud = project(terminalSnapshot({ lines, cols: 80, translations, loupe: { top: 39, height: 300 }, hud: false }));
    assert.equal(noHud.slots[0].fit.copyStripTop, 0);
  });

  it("clamps the Copy strip inside a short slot that cannot clear the HUD", () => {
    // 2 lines (~39.96px) starting at top = 10px: full clear is 22, but fitHeight - 20 = 19.96.
    const twoLines = project(terminalSnapshot({
      lines: ["One.", "Two."],
      cols: 80,
      translations: translationsOf({ "One.\nTwo.": "第一行。\n第二行。" }),
      loupe: { top: 39, height: 300 },
    }));
    assert.equal(twoLines.slots[0].state, "translated");
    assert.equal(twoLines.slots[0].fit.copyStripTop, 19.96);

    // 1 line (19.98px < 20px COPY_STRIP_HEIGHT) starting at top = 10px: clamps to 0.
    const oneLine = project(terminalSnapshot({
      lines: ["One."],
      cols: 80,
      translations: translationsOf({ "One.": "第一行。" }),
      loupe: { top: 39, height: 300 },
    }));
    assert.equal(oneLine.slots[0].state, "translated");
    assert.equal(oneLine.slots[0].fit.copyStripTop, 0);
  });
});

function longFoldedRows(count = 100) {
  const text = Array.from({ length: count }, (_, i) => `Sentence ${String(i).padStart(3, "0")} of the long paragraph. `).join("");
  const lines = [];
  for (let at = 0; at < text.length; at += 120) lines.push(text.slice(at, at + 120));
  return lines.map((line, i) => (i < lines.length - 1 ? `${line}\\` : line));
}

describe("Loupe Engine: folded-column placement and localized waiting placeholders", () => {
  const rows = longFoldedRows(100); // 30 rows * 18.5px = 555px tall

  it("places a folded column inside the visible Loupe region below HUD and error strip", () => {
    // Whole paragraph starts at 49px (below HUD 32px and error strip 38px), height 555px, Loupe height 734px.
    const full = project(terminalSnapshot({ lines: rows, loupe: { top: 0, height: 734 } }));
    const slotFull = full.slots[0];
    assert.equal(slotFull.state, "folded");
    assert.deepEqual(slotFull.fold.place, { offset: 0, height: 555, controlOnly: false });

    // Paragraph starts above the Loupe (top = 49 - 249 = -200px), Loupe height 300px, HUD visible (32px):
    // visibleTop = 32, visibleBottom = 300, visible = 268, offset = 232.
    const aboveHud = project(terminalSnapshot({ lines: rows, loupe: { top: 249, height: 300 } }));
    assert.equal(aboveHud.slots[0].top, -200);
    assert.deepEqual(aboveHud.slots[0].fold.place, { offset: 232, height: 268, controlOnly: false });

    // Same with error strip active (ERROR_STRIP_BAND = 38px > HUD_BAND = 32px):
    // visibleTop = 38, visibleBottom = 300, visible = 262, offset = 238.
    const aboveErr = project(terminalSnapshot({ lines: rows, loupe: { top: 249, height: 300 }, error: "auth" }));
    assert.deepEqual(aboveErr.slots[0].fold.place, { offset: 238, height: 262, controlOnly: false });

    // Same with HUD suppressed and no error (reserveTop = 0):
    // visibleTop = 0, visibleBottom = 300, visible = 300, offset = 200.
    const aboveBare = project(terminalSnapshot({ lines: rows, loupe: { top: 249, height: 300 }, hud: false }));
    assert.deepEqual(aboveBare.slots[0].fold.place, { offset: 200, height: 300, controlOnly: false });

    // Paragraph runs past the Loupe's bottom: top = 49, viewHeight = 200 -> height = 151.
    const clippedBottom = project(terminalSnapshot({ lines: rows, loupe: { top: 0, height: 200 } }));
    assert.deepEqual(clippedBottom.slots[0].fold.place, { offset: 0, height: 151, controlOnly: false });
  });

  it("switches to controlOnly when visible room cannot fit control plus two prose lines, staying inside the slot", () => {
    // Paragraph starts at 49 - 544 = -495px, height 555px -> bottom at 60px.
    // With HUD (32px), visible = 60 - 32 = 28px < 30 + 2 * 19.98 (69.96) -> controlOnly true,
    // height = 30, offset clamped to height - 30 = 525 (Loupe y = 30..60, inside paragraph's rows).
    const sliverTop = project(terminalSnapshot({ lines: rows, loupe: { top: 544, height: 190 } }));
    assert.equal(sliverTop.slots[0].top, -495);
    assert.deepEqual(sliverTop.slots[0].fold.place, { offset: 525, height: 30, controlOnly: true });

    // Barely peeking at the Loupe's bottom: row 0 at 49 + 185 = 234px inside 246px Loupe (12px visible).
    const bottomRows = [...Array(10).fill(""), ...rows];
    const sliverBottom = project(terminalSnapshot({ lines: bottomRows, loupe: { top: 0, height: 246 } }));
    const folded = sliverBottom.slots.find((s) => s.state === "folded");
    assert.equal(folded.top, 234);
    assert.deepEqual(folded.fold.place, { offset: 0, height: 30, controlOnly: true });
  });

  it("emits ADR 0004 msg() descriptors for missing folded pieces from real sending and error state", () => {
    const first = project(terminalSnapshot({ lines: rows }));
    const [headWork, tailWork] = first.work;
    assert.deepEqual(first.slots[0].fold.head.placeholder, msg("fold.notTranslated"));
    assert.deepEqual(first.slots[0].fold.tail.placeholder, msg("fold.notTranslated"));

    // Only head in flight (via function port, as main.js passes isSending):
    const sendingHead = project(terminalSnapshot({
      lines: rows,
      sending: (key) => key === headWork.key,
    }));
    assert.deepEqual(sendingHead.slots[0].fold.head.placeholder, msg("fold.translating"));
    assert.deepEqual(sendingHead.slots[0].fold.tail.placeholder, msg("fold.notTranslated"));

    // Supports Set of sending keys and switches locale live at render time (ADR 0004):
    const sendingTail = project(terminalSnapshot({
      lines: rows,
      sending: new Set([tailWork.key]),
    }));
    assert.deepEqual(sendingTail.slots[0].fold.head.placeholder, msg("fold.notTranslated"));
    assert.deepEqual(sendingTail.slots[0].fold.tail.placeholder, msg("fold.translating"));
    assert.equal(localizeMessage("en", sendingTail.slots[0].fold.tail.placeholder), "Translating…");
    assert.notEqual(localizeMessage("ja", sendingTail.slots[0].fold.tail.placeholder), "Translating…");
    assert.notEqual(localizeMessage("de", sendingTail.slots[0].fold.head.placeholder), "Not translated yet");

    // Translated piece clears its placeholder; error suppresses placeholders even while sending:
    const partial = project(terminalSnapshot({
      lines: rows,
      translations: { [headWork.key]: "开头。" },
      sending: [headWork.key, tailWork.key],
    }));
    assert.equal(partial.slots[0].fold.head.placeholder, null);
    assert.deepEqual(partial.slots[0].fold.tail.placeholder, msg("fold.translating"));

    const failed = project(terminalSnapshot({
      lines: rows,
      sending: [headWork.key, tailWork.key],
      error: "auth",
    }));
    assert.equal(failed.slots[0].fold.head.placeholder, null);
    assert.equal(failed.slots[0].fold.tail.placeholder, null);
  });
});

describe("Loupe Engine: chrome clearance invariants across HUD, error, viewport, and scroll combinations", () => {
  const foldedRows = longFoldedRows(100);
  const controlBand = FOLD_CONTROL_HEIGHT + 2 * FOLD_CONTROL_MARGIN;
  const lines = [
    "First short paragraph.",
    "Second line of first paragraph.",
    "Third line of first paragraph.",
    "",
    ...foldedRows,
    "",
    "Trailing paragraph.",
    "Second trailing line.",
  ];
  const translations = translationsOf({
    "First short paragraph.\nSecond line of first paragraph.\nThird line of first paragraph.": "第一段第一行。\n第一段第二行。\n第一段第三行。",
    "Trailing paragraph.\nSecond trailing line.": "尾段第一行。\n尾段第二行。",
  });

  it("simultaneously keeps translated slots, Copy strips, and folded columns clear of HUD and error strip", () => {
    const hudOptions = [undefined, false, { offered: {} }];
    const errors = [null, "auth", "offline"];
    const loupeTops = [0, 39, 80, 200, 420, 560];
    const loupeHeights = [55.5, 110, 220, 400, 734];

    let checkedTranslated = 0;
    let checkedFolded = 0;

    for (const hud of hudOptions) {
      for (const error of errors) {
        for (const top of loupeTops) {
          for (const height of loupeHeights) {
            const out = project(terminalSnapshot({
              lines,
              cols: 120,
              translations,
              loupe: { top, height },
              hud,
              error,
            }));
            const label = `hud=${JSON.stringify(hud)} error=${error} loupe=(${top},${height})`;
            const viewHeight = out.frame.height;
            const hudBand = out.hud.visible ? HUD_BAND : 0;
            const errorBand = error ? ERROR_STRIP_BAND : 0;
            const foldBand = Math.max(hudBand, errorBand);

            for (const slot of out.slots) {
              if (slot.state === "translated") {
                checkedTranslated += 1;
                if (slot.top >= 0 && error) {
                  assert.ok(slot.fit.top >= errorBand - 0.01, `${label}: translated slot ${slot.rowFrom} top ${slot.fit.top} < errorBand ${errorBand}`);
                }
                const stripTop = slot.fit.copyStripTop;
                assert.ok(stripTop >= 0, `${label}: copyStripTop ${stripTop} < 0`);
                if (slot.fit.height >= COPY_STRIP_HEIGHT) {
                  assert.ok(stripTop + COPY_STRIP_HEIGHT <= slot.fit.height + 0.01,
                    `${label}: Copy strip bottom ${stripTop + COPY_STRIP_HEIGHT} > slot height ${slot.fit.height}`);
                }
                const absStripTop = slot.fit.top + stripTop;
                if (out.hud.visible && slot.fit.top + slot.fit.height >= hudBand + COPY_STRIP_HEIGHT) {
                  assert.ok(absStripTop >= hudBand - 0.01,
                    `${label}: Copy strip at ${absStripTop} overlaps HUD band ${hudBand}`);
                }
                if (slot.top >= 0 && error) {
                  assert.ok(absStripTop >= errorBand - 0.01,
                    `${label}: Copy strip at ${absStripTop} overlaps error band ${errorBand}`);
                }
              }

              if (slot.state === "folded") {
                checkedFolded += 1;
                const { offset, height: colHeight, controlOnly } = slot.fold.place;
                assert.ok(offset >= 0, `${label}: fold offset ${offset} < 0`);
                assert.ok(offset + colHeight <= slot.fit.height + 0.01,
                  `${label}: fold column bottom ${offset + colHeight} > slot height ${slot.fit.height}`);
                const absColTop = slot.fit.top + offset;
                if (slot.fit.top + slot.fit.height - Math.max(slot.fit.top, foldBand) >= controlBand) {
                  assert.ok(absColTop >= foldBand - 0.01,
                    `${label}: fold column top ${absColTop} overlaps chrome band ${foldBand}`);
                }
                if (!controlOnly) {
                  assert.ok(absColTop + colHeight <= viewHeight + 0.01,
                    `${label}: fold column bottom ${absColTop + colHeight} exceeds viewHeight ${viewHeight}`);
                }
              }
            }
          }
        }
      }
    }

    assert.ok(checkedTranslated > 50, `checked ${checkedTranslated} translated slot projections`);
    assert.ok(checkedFolded > 100, `checked ${checkedFolded} folded slot projections`);
  });
});
