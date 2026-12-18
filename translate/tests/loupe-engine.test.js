import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { project, readWindow } from "../mods/translate/core/loupe-engine.js";
import { arborLayout, terminalSnapshot } from "./fixtures.js";

describe("Loupe geometry: the main rect", () => {
  it("spans the main block computed from the layout tree and viewport (measured live at zoom 1)", () => {
    const out = project(terminalSnapshot({ lines: ["hello"], loupe: { top: 100, height: 300 } }));
    assert.deepEqual(out.frame, { x: 281, y: 150, width: 1219, height: 300 });
  });

  it("applies the active layout option's set patch before measuring", () => {
    const out = project(terminalSnapshot({ lines: ["hello"], layoutOptions: { pane_gaps: "flush" }, loupe: { top: 0, height: 750 } }));
    // flush drops the 8px work-body padding: 272 + 1 divider, 42 tabs, 820 - 42 - 28 status.
    assert.deepEqual(out.frame, { x: 273, y: 42, width: 1235, height: 750 });
  });

  it("opens the window at window px while sizing it in logical px when zoomed", () => {
    const out = project(terminalSnapshot({
      lines: ["hello"],
      settings: { zoom: 1.25, font_size: 14, terminal_line_height: 1, terminal_padding: [14, 12] },
      loupe: { top: 0, height: 400 },
    }));
    // 1508x820 window px at zoom 1.25 is 1206.4x656 logical; main starts at (281, 50) logical.
    assert.deepEqual(out.window, { at: { x: 351.25, y: 62.5 }, width: 917.4, height: 400 });
  });
});

describe("Loupe geometry: rows", () => {
  it("lands on the cursor row measured live (tabs 38px: cursor cell top at window y 300.5)", () => {
    const layout = arborLayout();
    layout.children[1].children[0].size = { px: 38 };
    const lines = ["$ ls", "README.md", "$ echo hi", "", "a", "b", "c", "d", "", "e", "", "\u2588"];
    const out = project(terminalSnapshot({ lines, layout }));
    // main.y = 46, so the cursor row (row 11) sits 254.5px below the Loupe's top edge.
    const cursor = out.slots.find((slot) => slot.rowFrom === 11);
    assert.ok(Math.abs(cursor.top - 254.5) < 0.5, `cursor row top ${cursor.top}`);
  });

  const screen = ["", "", "", "The build finished.", "All tests pass.", "", "Next step?"];

  it("places each slot over the rows it came from (row height measured live: 18.5 at 14px)", () => {
    const out = project(terminalSnapshot({ lines: screen }));
    // Rows start below the 1px pane border, the 30px header, and 14px terminal padding, plus half
    // the 8px the 36-row grid leaves over (the terminal centers its grid).
    assert.equal(out.rowHeight, 18.5);
    assert.deepEqual(out.slots.map(({ rowFrom, rowTo, top, height, original }) => ({ rowFrom, rowTo, top, height, original })), [
      { rowFrom: 3, rowTo: 5, top: 104.5, height: 37, original: ["The build finished.", "All tests pass."] },
      { rowFrom: 6, rowTo: 7, top: 160, height: 18.5, original: ["Next step?"] },
    ]);
  });

  it("keeps the row height inside the window scroll.len allows: 674px inner / 36 rows", () => {
    const out = project(terminalSnapshot({
      lines: screen,
      settings: { zoom: 1, font_size: 13, terminal_line_height: 1, terminal_padding: [14, 12] },
    }));
    assert.ok(out.rowHeight > 674 / 37 && out.rowHeight <= 674 / 36, `row height ${out.rowHeight}`);
    assert.equal(out.hud.approximate, false);
  });

  it("rounds rows to whole device pixels like the terminal (measured live on a 2x display at zoom 1.1)", () => {
    const at = (font_size, len) => project(terminalSnapshot({
      lines: screen,
      settings: { zoom: 1.1, font_size, terminal_line_height: 1, terminal_padding: [14, 12] },
      scroll: { total: 7, offset: 0, len, from_bottom: 0 },
    }));
    // Shot pitch 41 device px at 14px and 49 at 17px: 41 / 2.2 and 49 / 2.2 logical px.
    assert.equal(at(14, 32).rowHeight, 18.64);
    assert.equal(at(17, 26).rowHeight, 22.27);
    assert.equal(at(14, 32).hud.approximate, false);
  });

  it("flags the geometry approximate when scroll.len cannot be the main pane (stacked split)", () => {
    const scroll = { total: 7, offset: 0, len: 17, from_bottom: 0 };
    const out = project(terminalSnapshot({ lines: screen, scroll }));
    assert.equal(out.rowHeight, 18.5);
    assert.equal(out.hud.approximate, true);
  });

  // Herdr exposes no pane bounds: layout() is the layout file, not the tab's split tree, and
  // panes() has no rect. Rows are drawn at the main block's left text inset, which is only the
  // focused pane's column when the tab is not split side by side.
  const split = (zoomed) => {
    const scroll = { total: 7, offset: 0, len: 36, from_bottom: 0 };
    const focus = { space: "s1", tab: "tab1", pane: "p2", terminal: "t2" };
    const panes = [
      { pane: "p1", terminal: "t1", tab: "tab1", title: "claude", focused: false, zoomed: false, scroll },
      { pane: "p2", terminal: "t2", tab: "tab1", title: "codex", focused: true, zoomed, scroll },
    ];
    return project(terminalSnapshot({ lines: screen, scroll, focus, panes }));
  };

  it("flags the geometry approximate on a side-by-side split, where the pane's column is unknown", () => {
    const out = split(false);
    assert.equal(out.rowHeight, 18.5);
    assert.equal(out.hud.approximate, true);
  });

  it("trusts the geometry when the focused pane of a split tab is zoomed to fill it", () => {
    assert.equal(split(true).hud.approximate, false);
  });
});

describe("Translation Slots across the Loupe edge", () => {
  const screen = [
    "Header line far above.",
    "",
    "A paragraph that starts above the Loupe,",
    "keeps going,",
    "and ends inside it.",
    "",
    "",
    "Another paragraph starts inside the Loupe",
    "and runs past its bottom edge \\",
    "through a wrapped row.",
    "",
    "Far below.",
  ];

  it("keeps only paragraphs the Loupe touches, each expanded to the whole paragraph", () => {
    // Loupe spans 120..180px below the main top: rows 3.84..7.08 (49px to row 0, 18.5px rows).
    const out = project(terminalSnapshot({ lines: screen, loupe: { top: 120, height: 60 } }));
    assert.deepEqual(out.slots.map(({ rowFrom, rowTo, top }) => ({ rowFrom, rowTo, top })), [
      { rowFrom: 2, rowTo: 5, top: -34 },
      { rowFrom: 7, rowTo: 10, top: 58.5 },
    ]);
  });

  it("follows the scroll offset when the terminal is scrolled back", () => {
    const scroll = { total: 112, offset: 100, len: 36, from_bottom: 0 };
    const out = project(terminalSnapshot({ lines: screen, scroll, rows: { from: 98, total: 112, rows: terminalSnapshot({ lines: screen }).rows.rows } }));
    // Row 100 is the first visible row; the paragraph at rows 100..103 sits at the top.
    const { kind, rowFrom, rowTo, top, height, original } = out.slots[0];
    assert.deepEqual({ kind, rowFrom, rowTo, top, height, original }, { kind: "prose", rowFrom: 100, rowTo: 103, top: 49, height: 55.5, original: screen.slice(2, 5) });
  });
});

describe("Quiet states", () => {
  const assertQuiet = (out, reason) => {
    assert.equal(out.quiet?.reason, reason);
    assert.match(out.quiet.text, /^[^\n]+$/);
    assert.deepEqual(out.slots, []);
    assert.deepEqual(out.frame, { x: 281, y: 50, width: 1219, height: 734 });
  };

  it("shows one quiet line when focus is on a non-terminal pane", () => {
    const focus = { space: "s1", tab: "tab1", pane: "p2", terminal: null };
    const panes = [{ pane: "p2", terminal: null, mod: "files", tab: "tab1", title: "Files", focused: true }];
    assertQuiet(project(terminalSnapshot({ focus, panes, scroll: null, rows: null })), "not-terminal");
  });

  it("shows one quiet line when terminalRows has no view (null)", () => {
    assertQuiet(project(terminalSnapshot({ rows: null })), "no-view");
  });

  it("shows one quiet line for an empty terminal", () => {
    assertQuiet(project(terminalSnapshot({ lines: ["", "   ", ""] })), "empty");
  });
});

describe("HUD", () => {
  it("names a lone pane by its title", () => {
    assert.equal(project(terminalSnapshot({ lines: ["hi"] })).hud.label, "claude");
  });

  it("names the pane being read on a split tab", () => {
    const scroll = { total: 1, offset: 0, len: 36, from_bottom: 0 };
    const focus = { space: "s1", tab: "tab1", pane: "p2", terminal: "box/t7" };
    const panes = [
      { pane: "p1", terminal: "t1", tab: "tab1", title: "claude", focused: false, scroll },
      { pane: "p2", terminal: "box/t7", tab: "tab1", title: "codex", focused: true, scroll },
      { pane: "p9", terminal: "t9", tab: "tab2", title: "zsh", focused: false, scroll },
    ];
    assert.equal(project(terminalSnapshot({ lines: ["hi"], focus, panes })).hud.label, "Pane 2/2 · codex");
  });

  it("names an untitled pane by its program, and follows focus to the other pane", () => {
    // Live, a terminal no program has titled reports its own id as the title.
    const scroll = { total: 1, offset: 0, len: 36, from_bottom: 0 };
    const panes = [
      { pane: "p1", terminal: "box/t1", tab: "tab1", title: "", name: null, program: { key: "claude", name: "Claude Code" }, scroll },
      { pane: "p2", terminal: "t2", tab: "tab1", title: "t2", name: null, program: { key: "shell", name: "zsh" }, scroll },
    ];
    const label = (pane, terminal) =>
      project(terminalSnapshot({ lines: ["hi"], focus: { space: "s1", tab: "tab1", pane, terminal }, panes })).hud.label;
    assert.equal(label("p2", "t2"), "Pane 2/2 · zsh");
    assert.equal(label("p1", "box/t1"), "Pane 1/2 · Claude Code");
  });
});

describe("Loupe rect", () => {
  it("stays inside the main block when dragged past its edges", () => {
    assert.deepEqual(project(terminalSnapshot({ lines: ["hi"], loupe: { top: -50, height: 2000 } })).frame,
      { x: 281, y: 50, width: 1219, height: 734 });
    assert.deepEqual(project(terminalSnapshot({ lines: ["hi"], loupe: { top: 900, height: 100 } })).frame,
      { x: 281, y: 684, width: 1219, height: 100 });
  });

  it("never shrinks below three rows", () => {
    assert.equal(project(terminalSnapshot({ lines: ["hi"], loupe: { top: 300, height: 4 } })).frame.height, 55.5);
  });

  it("starts over the lower 40% of the main block", () => {
    assert.deepEqual(project(terminalSnapshot({ lines: ["hi"], loupe: null })).frame,
      { x: 281, y: 490.4, width: 1219, height: 293.6 });
  });
});

describe("Rows to read", () => {
  it("reads the visible rows plus a margin for paragraphs cut by the screen edge", () => {
    assert.deepEqual(readWindow({ total: 500, offset: 400, len: 36, from_bottom: 64 }, 500), { from: 376, count: 84 });
  });

  it("stays inside the history and the 128-row read limit", () => {
    assert.deepEqual(readWindow({ total: 20, offset: 0, len: 20, from_bottom: 0 }, 20), { from: 0, count: 20 });
    assert.deepEqual(readWindow({ total: 900, offset: 700, len: 120, from_bottom: 80 }, 900), { from: 696, count: 128 });
  });

  it("reads the bottom of the screen on the alternate screen, where scroll is null", () => {
    assert.deepEqual(readWindow(null, 60, 40), { from: 20, count: 40 });
  });
});

describe("Alternate screen", () => {
  it("anchors the bottom rows to the screen bottom and marks the geometry approximate", () => {
    const lines = ["Full-screen app title", ...Array(35).fill("")];
    const out = project(terminalSnapshot({ lines, scroll: null, rows: { from: 24, total: 60, rows: terminalSnapshot({ lines }).rows.rows } }));
    // 674px inner at the 18.5px font estimate holds 36 rows, so rows 24..59 are on screen.
    assert.equal(out.screenRows, 36);
    assert.equal(out.hud.approximate, true);
    assert.deepEqual(out.slots.map(({ rowFrom, top }) => ({ rowFrom, top })), [{ rowFrom: 24, top: 49 }]);
  });
});

describe("Alternate screen rows cover their source", () => {
  // Measured live at zoom 0.9 on a 2x display: the terminal shows 42 rows of 33 device px
  // (18.33 logical) and reports total 42, while the layout walk gives a 769.11px inner, 0.9px
  // short of 42 rows. Counting rows from that inner put 41 on screen, read rows from 1, and
  // drew every slot half a row high, so each paragraph's last source row showed below it.
  const zoom09 = { zoom: 0.9, font_size: 14, terminal_line_height: 1, terminal_padding: [14, 12] };
  const lines = Array(42).fill("");
  lines[38] = "The pages covered include the public directory and the settings page.";
  lines[39] = "logged in and there is no other image generator, so I will build it in code.";
  // The live layout's tab strip is 38px, as in "lands on the cursor row measured live".
  const layout = arborLayout();
  layout.children[1].children[0].size = { px: 38 };
  const altScreen = () => project(terminalSnapshot({
    lines,
    layout,
    scroll: null,
    settings: zoom09,
    loupe: { top: 0, height: 829 },
  }));

  it("takes the screen's row count from the terminal, not from the estimated inner height", () => {
    const out = altScreen();
    assert.equal(out.screenRows, 42);
    assert.equal(out.rowHeight, 18.33);
  });

  it("covers every source row of a paragraph down to its last row's bottom edge", () => {
    const out = altScreen();
    const slot = out.slots.find((s) => s.rowFrom === 38);
    // Rows start below the 1px border, the 30px header, and the 14px padding: 45 + row * 33 / 1.8.
    const rowTop = (row) => 45 + (row * 33) / 1.8;
    assert.ok(Math.abs(slot.top - rowTop(38)) < 0.5, `slot top ${slot.top}, row 38 at ${rowTop(38)}`);
    assert.ok(slot.top + slot.height >= rowTop(40) - 0.5, `slot bottom ${slot.top + slot.height}, row 39 ends at ${rowTop(40)}`);
  });
});

describe("Alternate screen row height", () => {
  const font13 = { zoom: 1, font_size: 13, terminal_line_height: 1, terminal_padding: [14, 12] };
  // A stacked split: the focused pane shows 17 rows, which cannot fill the main block, so the
  // terminal's row count does not measure the row height and a remembered one is used.
  const lines = ["Full-screen app title", ...Array(16).fill("")];
  const altScreen = (overrides) => project(terminalSnapshot({
    lines,
    scroll: null,
    rows: { from: 0, total: 17, rows: terminalSnapshot({ lines }).rows.rows },
    settings: font13,
    ...overrides,
  }));

  it("reports the row height it measured from the scroll window, keyed by layout, font, and zoom", () => {
    const out = project(terminalSnapshot({ lines: ["hi"], settings: font13 }));
    // 674px inner / 36 rows allows 18.22..18.72; the 13px font estimate (17) sits below it.
    assert.equal(out.measured.rowHeight, 18.22);
    assert.equal(typeof out.measured.key, "string");
  });

  it("reuses the last measurement for the same layout, font size, and zoom", () => {
    const { measured } = project(terminalSnapshot({ lines: ["hi"], settings: font13 }));
    const out = altScreen({ rowHeights: { [measured.key]: measured.rowHeight } });
    assert.equal(out.rowHeight, 18.22);
    assert.equal(out.hud.approximate, false);
    assert.equal(out.hud.altScreen, true);
    assert.equal(out.measured, null);
  });

  it("estimates and flags the geometry approximate when the zoom has no measurement", () => {
    const { measured } = project(terminalSnapshot({ lines: ["hi"], settings: font13 }));
    const out = altScreen({ rowHeights: { [measured.key]: measured.rowHeight }, settings: { ...font13, zoom: 1.1 } });
    // 13px * 1.32 at 2.2 device px per logical px: round(37.75) / 2.2.
    assert.equal(out.rowHeight, 17.27);
    assert.equal(out.hud.approximate, true);
  });

  it("does not reuse a measurement taken on another layout", () => {
    const { measured } = project(terminalSnapshot({ lines: ["hi"], settings: font13 }));
    const layout = { ...terminalSnapshot().layout, name: "other" };
    const out = altScreen({ layout, rowHeights: { [measured.key]: measured.rowHeight } });
    assert.equal(out.hud.approximate, true);
  });

  it("only flags the alternate screen when a terminal view is being read", () => {
    assert.equal(project(terminalSnapshot({ lines: ["hi"] })).hud.altScreen, false);
    assert.equal(project(terminalSnapshot({ scroll: null, rows: null })).hud.altScreen, false);
  });
});

describe("Settling after a drag", () => {
  it("snaps both Loupe edges to the nearest row boundary", () => {
    // Row boundaries sit at 49 + k * 18.5: 123 (k=4) and 178.5 (k=7).
    const out = project(terminalSnapshot({ lines: ["hi"], loupe: { top: 120, height: 60 } }));
    assert.deepEqual(out.settled, { top: 123, height: 55.5 });
  });

  it("reports the main block and where terminal text starts, for drawing rows in place", () => {
    const out = project(terminalSnapshot({ lines: ["hi"] }));
    assert.deepEqual(out.main, { x: 281, y: 50, width: 1219, height: 734 });
    // 1px pane border + 12px horizontal terminal padding.
    assert.equal(out.textLeft, 13);
  });
});

describe("Scroll sync", () => {
  const screen = ["", "", "A paragraph,", "two rows.", "", "Tail."];
  const at = (offset) => project(terminalSnapshot({
    lines: screen,
    scroll: { total: 140, offset, len: 36, from_bottom: 104 - offset },
    rows: { from: 98, total: 140, rows: terminalSnapshot({ lines: screen }).rows.rows },
    loupe: { top: 0, height: 734 },
  }));

  it("moves every slot down one row height per row scrolled back", () => {
    // Rows 100..101 hold the paragraph: at offset 100 it is the first visible row (49px),
    // at offset 97 three rows lower (49 + 3 * 18.5).
    assert.equal(at(100).slots[0].top, 49);
    assert.equal(at(97).slots[0].top, 104.5);
  });

  it("drops a paragraph that scrolled above the screen", () => {
    assert.deepEqual(at(103).slots.map((slot) => slot.rowFrom), [103]);
  });
});
