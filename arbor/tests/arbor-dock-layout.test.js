import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  DOCK_GEOMETRY,
  computeSingleRowItemSpans,
  createDockLayout,
  estimateTabPackWidth,
  packMultiRowItems,
  resolveSingleRowScrollIndicator,
} from "../mods/arbor-dock/core/dock-layout.js";
import { SUPPORTED_LOCALES, t as translate } from "../mods/arbor-dock/core/i18n.js";

const PILLS_AB = [{ id: "workspace:a" }, { id: "workspace:b" }];

function layoutWithWidths(widths, zoom = 1) {
  const layout = createDockLayout();
  for (const [id, width] of Object.entries(widths)) layout.recordPill(id, { width: width * zoom }, zoom);
  return layout;
}

describe("Dock Layout — Single-Row scroll indicator", () => {
  it("stays hidden when the tab strip fits the viewport", () => {
    const model = resolveSingleRowScrollIndicator({
      scrollX: 0,
      maxScrollX: 0,
      viewportWidth: 600,
      shellWidth: 600,
      contentWidth: 540,
    });
    assert.deepEqual(model, { visible: false, thumbOffset: 0, thumbWidth: 0 });
  });

  it("shows a thumb at the start sized to the visible fraction", () => {
    const model = resolveSingleRowScrollIndicator({
      scrollX: 0,
      maxScrollX: 600,
      viewportWidth: 400,
      shellWidth: 400,
      contentWidth: 1000,
    });
    assert.deepEqual(model, { visible: true, thumbOffset: 0, thumbWidth: 0.4 });
  });

  it("moves the thumb through the middle to the track end as the strip pans", () => {
    const at = (scrollX) =>
      resolveSingleRowScrollIndicator({
        scrollX,
        maxScrollX: 600,
        viewportWidth: 400,
        shellWidth: 400,
        contentWidth: 1000,
      });
    assert.equal(at(300).thumbOffset, 0.3);
    assert.equal(at(600).thumbOffset, 0.6);
    assert.equal(at(600).thumbOffset + at(600).thumbWidth, 1);
    // An offset past the pan range (stale measure) pins the thumb to the track ends.
    assert.equal(at(900).thumbOffset, 0.6);
    assert.equal(at(-50).thumbOffset, 0);
  });

  it("keeps the thumb at least the minimum width when the strip is far wider than the viewport", () => {
    const model = resolveSingleRowScrollIndicator({
      scrollX: 9800,
      maxScrollX: 9800,
      viewportWidth: 200,
      shellWidth: 200,
      contentWidth: 10000,
    });
    // Proportional width would be 0.02 (4px); the thumb is held at 24px of a 200px track.
    assert.equal(model.thumbWidth, 0.12);
    assert.equal(model.thumbOffset + model.thumbWidth, 1);
  });

  it("stays hidden for zero, negative, or non-numeric widths", () => {
    const hidden = { visible: false, thumbOffset: 0, thumbWidth: 0 };
    assert.deepEqual(resolveSingleRowScrollIndicator(), hidden);
    for (const bad of [
      { viewportWidth: 0, contentWidth: 800, maxScrollX: 800 },
      { viewportWidth: -10, contentWidth: 800, maxScrollX: 810 },
      { viewportWidth: Number.NaN, contentWidth: 800, maxScrollX: 400 },
      { viewportWidth: 400, contentWidth: Number.NaN, maxScrollX: 400 },
      { viewportWidth: 400, contentWidth: Number.POSITIVE_INFINITY, maxScrollX: 400 },
      { viewportWidth: "400", contentWidth: "800", maxScrollX: 400 },
    ]) {
      assert.deepEqual(resolveSingleRowScrollIndicator({ scrollX: 0, ...bad }), hidden, JSON.stringify(bad));
    }
  });
});

describe("Dock Layout — Single-Row wheel pan", () => {
  it("pans within [0, contentWidth - viewportWidth] with zoom scaling and re-clamps on resize", () => {
    const layout = createDockLayout();
    // Window pixels at zoom=2 -> logical viewport 300, content 620 => maxScrollX 320.
    assert.equal(layout.measure({ zoom: 2, viewportWidth: 600 }), true);
    assert.equal(layout.measure({ zoom: 2, contentWidth: 1240 }), true);
    assert.deepEqual(layout.scroll(), { scrollX: 0, maxScrollX: 320, viewportWidth: 300, contentWidth: 620 });

    // Wheel down / swipe forward (negative delta.y) pans right.
    assert.equal(layout.wheel({ delta: { x: 0, y: -120 } }), 120);
    // Horizontal delta wins when |delta.x| > |delta.y|.
    assert.equal(layout.wheel({ delta: { x: -100, y: -10 } }), 220);
    // Line deltas use a 28px step and clamp at maxScrollX.
    assert.equal(layout.wheel({ delta: { x: 0, y: 0 }, delta_lines: { x: 0, y: -10 } }), 320);
    assert.equal(layout.wheel({ delta: { x: 0, y: 900 } }), 0);
    assert.equal(layout.wheel(null), 0);

    // Pan to 280, then widen the viewport so maxScrollX drops to 120 -> scrollX re-clamps.
    layout.wheel({ delta: { x: 0, y: -280 } });
    assert.equal(layout.measure({ zoom: 2, viewportWidth: 1000 }), true);
    assert.deepEqual(layout.scroll(), { scrollX: 120, maxScrollX: 120, viewportWidth: 500, contentWidth: 620 });
  });

  it("reports no change for sub-half-pixel jitter", () => {
    const layout = createDockLayout();
    layout.measure({ viewportWidth: 400, contentWidth: 300 });
    assert.equal(layout.measure({ viewportWidth: 400.3 }), false);
    assert.equal(layout.measure({ contentWidth: 300.2 }), false);
    assert.equal(layout.measure({ wrappedHeight: 38.4 }), false);
  });

  it("resets the pan when the Dock Mode switches back to Single-Row", () => {
    const layout = createDockLayout();
    layout.measure({ viewportWidth: 300, contentWidth: 620 });
    layout.wheel({ delta: { x: 0, y: -200 } });
    assert.equal(layout.setDockMode("single-row"), false);
    assert.equal(layout.scroll().scrollX, 200);
    assert.equal(layout.setDockMode("multi-row"), true);
    assert.equal(layout.scroll().scrollX, 200);
    assert.equal(layout.setDockMode("single-row"), true);
    assert.equal(layout.scroll().scrollX, 0);
  });
});

describe("Dock Layout — Multi-Row wrapped height", () => {
  it("tracks the logical wrapped strip height (default one row 38px) with zoom division", () => {
    const layout = createDockLayout();
    assert.deepEqual(layout.rows(), { wrappedHeight: 38 });
    assert.equal(layout.measure({ zoom: 2, wrappedHeight: 136 }), true);
    assert.deepEqual(layout.rows(), { wrappedHeight: 68 });
    assert.equal(layout.measure({ zoom: 2, wrappedHeight: 136 }), false);
  });
});

describe("Dock Layout — pinned pill geometry", () => {
  it("synthesizes flush single-row boxes (0px gap) from widths and puts the divider center after mx(6)", () => {
    const layout = layoutWithWidths({ "workspace:a": 128, "workspace:b": 140 });
    layout.measure({ viewportWidth: 400, origin: { left: 10, top: 0 } });
    const single = layout.pinnedLayout({ pinnedItems: PILLS_AB, dockMode: "single-row", lightsPadding: 10 });
    assert.deepEqual(single.pinnedBounds, [
      { left: 10, right: 138 },
      { left: 138, right: 278 },
    ]);
    assert.equal(single.dividerX, 285);
    assert.equal(single.dividerBounds, null);
  });

  it("falls back to a 128px Variant A tab width before any width is measured and honors leadingOffset", () => {
    const layout = createDockLayout();
    const est = layout.pinnedLayout({ pinnedItems: [{ id: "x" }], lightsPadding: 10 });
    assert.deepEqual(est.pinnedBounds, [{ left: 10, right: 138 }]);

    const withNav = layout.pinnedLayout({ pinnedItems: [{ id: "x" }], lightsPadding: 10, leadingOffset: 60 });
    assert.deepEqual(withNav.pinnedBounds, [{ left: 70, right: 198 }]);
  });

  it("wraps the divider in Multi-Row mode (34px rows, 0px gaps) when it does not fit on the last pill row", () => {
    const layout = layoutWithWidths({ "workspace:a": 80, "workspace:b": 100 });
    layout.measure({ viewportWidth: 200, origin: { left: 10, top: 0 } });
    const fit = layout.pinnedLayout({ pinnedItems: PILLS_AB, dockMode: "multi-row", lightsPadding: 10 });
    assert.deepEqual(fit.dividerBounds, { left: 196, right: 198, top: 8, bottom: 26 });
    assert.equal(fit.dividerX, 197);

    layout.measure({ viewportWidth: 190 });
    const wrap = layout.pinnedLayout({ pinnedItems: PILLS_AB, dockMode: "multi-row", lightsPadding: 10 });
    assert.deepEqual(wrap.dividerBounds, { left: 16, right: 18, top: 42, bottom: 60 });
    assert.equal(wrap.dividerX, 17);
  });

  it("wraps pills onto the next 34px row when they overflow the viewport", () => {
    const layout = layoutWithWidths({ "workspace:a": 80, "workspace:b": 100, "workspace:c": 90 });
    layout.measure({ viewportWidth: 195, origin: { left: 10, top: 0 } });
    const est = layout.pinnedLayout({
      pinnedItems: [{ id: "workspace:c" }, { id: "workspace:a" }, { id: "workspace:b" }],
      dockMode: "multi-row",
      lightsPadding: 10,
    });
    assert.deepEqual(
      est.pinnedBounds.map((b) => b.top),
      [0, 0, 34],
    );
    assert.equal(est.dividerBounds.top >= 34, true);
  });

  it("uses hovered bounds until the pin order or pan changes, then re-synthesizes", () => {
    const layout = layoutWithWidths({ "workspace:a": 80, "workspace:b": 100, "workspace:c": 90 });
    layout.measure({ viewportWidth: 320, origin: { left: 10, top: 0 } });
    const abc = [{ id: "workspace:a" }, { id: "workspace:b" }, { id: "workspace:c" }];
    layout.pinnedLayout({ pinnedItems: abc, lightsPadding: 10 });
    layout.recordPill("workspace:a", { bounds: { x: 12, y: 0, width: 80, height: 38 } }, 1);
    const hovered = layout.pinnedLayout({ pinnedItems: abc, lightsPadding: 10 });
    assert.deepEqual(hovered.pinnedBounds[0], { left: 12, right: 92, top: 0, bottom: 38 });
    assert.deepEqual(hovered.pinnedBounds[1], { left: 92, right: 192 });

    const cab = [{ id: "workspace:c" }, { id: "workspace:a" }, { id: "workspace:b" }];
    const reordered = layout.pinnedLayout({ pinnedItems: cab, lightsPadding: 10 });
    assert.deepEqual(
      reordered.pinnedBounds.map((b) => ({ left: b.left, right: b.right })),
      [
        { left: 10, right: 100 },
        { left: 100, right: 180 },
        { left: 180, right: 280 },
      ],
    );
    const scrolled = layout.pinnedLayout({ pinnedItems: cab, scrollX: 50, lightsPadding: 10 });
    assert.deepEqual(
      scrolled.pinnedBounds.map((b) => ({ left: b.left, right: b.right })),
      [
        { left: -40, right: 50 },
        { left: 50, right: 130 },
        { left: 130, right: 230 },
      ],
    );
  });

  it("drops hovered bounds on invalidate() (pins or dock pills changed)", () => {
    const layout = layoutWithWidths({ "workspace:a": 80 });
    const items = [{ id: "workspace:a" }];
    layout.pinnedLayout({ pinnedItems: items, lightsPadding: 10 });
    layout.recordPill("workspace:a", { bounds: { x: 40, y: 0, width: 80, height: 38 } }, 2);
    layout.recordDivider({ x: 300, y: 10, width: 4, height: 36 }, 2);
    const before = layout.pinnedLayout({ pinnedItems: items, lightsPadding: 10 });
    assert.deepEqual(before.pinnedBounds[0], { left: 20, right: 60, top: 0, bottom: 19 });
    assert.equal(before.dividerX, 151);
    assert.deepEqual(before.dividerBounds, { left: 150, right: 152, top: 5, bottom: 23 });

    layout.invalidate();
    const after = layout.pinnedLayout({ pinnedItems: items, lightsPadding: 10 });
    assert.deepEqual(after.pinnedBounds[0], { left: 10, right: 90 });
    assert.equal(after.dividerBounds, null);
  });
});

describe("Dock Layout — exported Drag Runtime geometry", () => {
  it("exports window-absolute pill area and pinIndex using dockBounds before viewport hover (38px bar, 0px gap, leadingOffset)", () => {
    const layout = layoutWithWidths({ a: 128, b: 140 });
    layout.measure({ viewportWidth: 780 });
    const exported = layout.exportLayout({
      pinnedItems: [
        { id: "a", pinIndex: 0 },
        { id: "b", pinIndex: 2 },
      ],
      recentItems: [{ id: "r" }],
      dockMode: "single-row",
      lightsPadding: 10,
      leadingOffset: 56,
      dockBounds: { x: 273, y: 0, width: 1007, height: 38 },
    });
    assert.deepEqual(exported.pillAreaBounds, { x: 339, y: 0, width: 780, height: 38 });
    assert.equal(exported.dockMode, "single-row");
    assert.equal(exported.pinnedCount, 2);
    assert.equal(exported.recentCount, 1);
    assert.deepEqual(
      exported.pinnedBounds.map((b) => [b.left, b.right, b.pinIndex]),
      [
        [339, 467, 0],
        [467, 607, 2],
      ],
    );
    assert.equal(exported.dividerX, 614);
  });

  it("omits the divider without Recent pills and the pill area without any width", () => {
    const layout = createDockLayout();
    const exported = layout.exportLayout({ pinnedItems: [{ id: "a" }], recentItems: [] });
    assert.equal(exported.dividerX, null);
    assert.equal(exported.dividerBounds, null);
    assert.equal(exported.pillAreaBounds, null);
  });
});

describe("Dock Layout — M1 full-width Multi-Row packing (single source of truth)", () => {
  const PROTOTYPE_TABS = [
    { id: "session:t1", label: "Dock重设计" },
    { id: "session:t2", label: "读这一篇文章：https://x.com/g..." },
    { id: "session:t3", label: "Addy Osmani 的 X 帖子" },
    { id: "session:t4", label: "Antigravity" },
    { id: "session:t5", label: "是antigravity的 /boost/boost" },
    { id: "session:t6", label: "my-app i18n 分支 devbox..." },
    { id: "session:t7", label: "Arbor 独立仓库的合理性" },
    { id: "session:t8", label: "铭瑄主板 Secure Boot 密钥锁定..." },
    { id: "session:t9", label: "fix/arbor-worktree-layout-swit..." },
  ];

  it("packs 9 long CJK/English tabs across 2 full-width rows (Row 1 shares nav + Files/Changes; Row 2 spans full dock width with zero right-side void and no lonely + row)", () => {
    const packed = packMultiRowItems({
      pinnedItems: [PROTOTYPE_TABS[0]],
      recentItems: PROTOTYPE_TABS.slice(1),
      showDivider: true,
      showPlus: true,
      dockWidth: 1100,
      lightsPadding: 10,
      navWidth: 56,
      rightControlsWidth: 175,
    });

    assert.equal(packed.rows.length, 2, "M1 must compress the 9 prototype tabs into 2 rows instead of 3");
    assert.equal(packed.rowHeight, 35);
    assert.equal(packed.totalHeight, 70);

    const [row1, row2] = packed.rows;
    assert.equal(row1.isFirst, true);
    assert.equal(row1.isLast, false);
    assert.equal(row1.sizing, "filled");
    assert.equal(row1.leftInset, 10 + 56 + DOCK_GEOMETRY.row1Gap);
    assert.equal(row1.availableWidth, 1100 - 10 - 56 - 175 - DOCK_GEOMETRY.row1PadRight - DOCK_GEOMETRY.row1Gap * 2);

    assert.equal(row2.isFirst, false);
    assert.equal(row2.isLast, true);
    assert.equal(row2.sizing, "filled", "final row with >= 3 tabs must stretch smoothly to fill full dock width");
    assert.equal(row2.leftInset, 0, "Row 2+ must start at full dock left edge");
    assert.equal(row2.availableWidth, 1100, "Row 2+ must span the full dock width under Files/Changes");

    // Row 2 ends with strip-end + flush to the far right edge (zero empty gap to the right of +)
    assert.equal(row2.items.at(-1).kind, "plus");
    const row2End = row2.items.at(-1).box.right;
    assert.ok(
      Math.abs(row2End - 1100) <= 1.5,
      `final row with >= 3 tabs must fill 100% of dock width up to strip-end + (${row2End} vs 1100)`,
    );
    // Filled Row 1 tabs stretch smoothly across Row 1's available width (within [118, 420])
    const row1Tabs = row1.items.filter((item) => item.kind === "pinned" || item.kind === "recent");
    assert.ok(row1Tabs.length >= 3);
    for (const item of row1Tabs) {
      const w = item.box.right - item.box.left;
      assert.ok(w >= DOCK_GEOMETRY.filledMinWidth && w <= DOCK_GEOMETRY.filledMaxWidth);
    }
    const row1End = row1.items.at(-1).box.right;
    assert.ok(
      Math.abs(row1End - (row1.leftInset + row1.availableWidth)) <= 1.5,
      `filled Row 1 must align flush to its right edge (${row1End} vs ${row1.leftInset + row1.availableWidth})`,
    );
  });

  it("fills a 4-tab Row 2 edge-to-edge right up to strip-end + while capping orphan 1-2 tab final rows at 280px", () => {
    const fourTabFinal = packMultiRowItems({
      pinnedItems: [PROTOTYPE_TABS[0]],
      recentItems: PROTOTYPE_TABS.slice(1, 8), // 8 tabs -> 4 on Row 1, 4 on Row 2 at dockWidth 1100
      showDivider: true,
      showPlus: true,
      dockWidth: 1100,
      lightsPadding: 10,
      navWidth: 56,
      rightControlsWidth: 175,
    });
    assert.equal(fourTabFinal.rows.length, 2);
    const r2 = fourTabFinal.rows[1];
    const r2Tabs = r2.items.filter((it) => it.kind === "pinned" || it.kind === "recent");
    assert.ok(r2Tabs.length >= 3);
    assert.equal(r2.sizing, "filled");
    assert.ok(Math.abs(r2.items.at(-1).box.right - 1100) <= 1.5, "4-tab final row must fill 100% of dock width");

    const orphanFinal = packMultiRowItems({
      pinnedItems: [PROTOTYPE_TABS[0]],
      recentItems: PROTOTYPE_TABS.slice(1, 5), // 5 tabs -> 4 on Row 1, 1 orphan on Row 2
      showDivider: true,
      showPlus: true,
      dockWidth: 1100,
      lightsPadding: 10,
      navWidth: 56,
      rightControlsWidth: 175,
    });
    assert.equal(orphanFinal.rows.length, 2);
    const orphanRow = orphanFinal.rows[1];
    const orphanTabs = orphanRow.items.filter((it) => it.kind === "pinned" || it.kind === "recent");
    assert.ok(orphanTabs.length <= 2);
    assert.equal(orphanRow.sizing, "last", "orphan final row with 1-2 tabs must stay bounded");
    for (const tab of orphanTabs) {
      assert.ok(tab.box.right - tab.box.left <= DOCK_GEOMETRY.lastRowMaxWidth);
    }
  });

  it("keeps 1-row docks at 38px with bounded last-row sizing (1-2 tabs never stretch full-width)", () => {
    const packed = packMultiRowItems({
      pinnedItems: [{ id: "session:a", label: "API" }],
      recentItems: [{ id: "session:b", label: "Web" }],
      showDivider: true,
      showPlus: true,
      dockWidth: 1100,
      lightsPadding: 10,
      navWidth: 56,
      rightControlsWidth: 175,
    });
    assert.equal(packed.rows.length, 1);
    assert.equal(packed.rowHeight, 38);
    assert.equal(packed.totalHeight, 38);
    assert.equal(packed.rows[0].sizing, "last");
    for (const item of packed.rows[0].items) {
      if (item.kind === "pinned" || item.kind === "recent") {
        const w = item.box.right - item.box.left;
        assert.ok(w >= DOCK_GEOMETRY.lastRowMinWidth && w <= DOCK_GEOMETRY.lastRowMaxWidth);
      }
    }
  });

  it("uses 34px row heights for 3+ rows (102px for 3 rows, 136px for 4 rows triggering vertical scroll) and never leaves a dangling divider at row end", () => {
    const pinned = Array.from({ length: 4 }, (_, i) => ({
      id: `session:p${i}`,
      label: `Pinned workspace session number ${i}`,
    }));
    const recent = Array.from({ length: 12 }, (_, i) => ({
      id: `session:r${i}`,
      label: `Long running coding session task ${i}`,
    }));
    const packed = packMultiRowItems({
      pinnedItems: pinned,
      recentItems: recent,
      showDivider: true,
      showPlus: true,
      dockWidth: 1000,
      lightsPadding: 10,
      navWidth: 56,
      rightControlsWidth: 175,
    });

    assert.ok(packed.rows.length >= 3);
    assert.equal(packed.rowHeight, 34);
    assert.equal(packed.totalHeight, packed.rows.length * 34);
    for (let r = 0; r < packed.rows.length; r += 1) {
      const tabCount = packed.rows[r].items.filter((it) => it.kind === "pinned" || it.kind === "recent").length;
      const expectedSizing =
        r < packed.rows.length - 1 || tabCount >= DOCK_GEOMETRY.lastRowFillThreshold ? "filled" : "last";
      assert.equal(packed.rows[r].sizing, expectedSizing);
      const lastItem = packed.rows[r].items.at(-1);
      assert.notEqual(lastItem?.kind, "divider", "divider must never dangle alone at the end of a row");
    }
    assert.equal(estimateTabPackWidth({ label: "中文标题测试" }) > estimateTabPackWidth({ label: "abcdef" }), true);
  });

  it("aligns createDockLayout M1 pinnedLayout and exportLayout across Row 1 (after nav) and full-width Row 2", () => {
    const layout = createDockLayout();
    layout.setDockMode("multi-row");
    // Window pixels at zoom=2 -> logical dockWidth=900, rightControlsWidth=180
    assert.equal(layout.measure({ zoom: 2, dockWidth: 1800, rightControlsWidth: 360 }), true);
    assert.equal(layout.measure({ zoom: 2, dockWidth: 1800.4 }), false);

    const pinnedItems = Array.from({ length: 5 }, (_, i) => ({
      id: `session:p${i}`,
      pinIndex: i,
      label: `Long pinned session item ${i}`,
    }));
    const recentItems = [{ id: "session:r0", label: "Recent tab" }];
    const dockBounds = { x: 260, y: 0, width: 900, height: 70 };

    const exported = layout.exportLayout({
      pinnedItems,
      recentItems,
      dockMode: "multi-row",
      lightsPadding: 10,
      leadingOffset: 56,
      dockBounds,
    });

    assert.deepEqual(exported.pillAreaBounds, { x: 260, y: 0, width: 900, height: 70 });
    assert.equal(exported.pinnedBounds.length, 5);
    // Row 1 starts after dockBounds.x + lightsPadding + navWidth + gap
    assert.equal(exported.pinnedBounds[0].left, 260 + 10 + 56 + DOCK_GEOMETRY.row1Gap);
    assert.equal(exported.pinnedBounds[0].top, 0);
    // Overflow pinned pill wraps onto Row 2 starting at full dockBounds.x (no left nav indent!)
    const row2Pin = exported.pinnedBounds.find((b) => b.top > 0);
    assert.ok(row2Pin, "expected at least one pinned pill to wrap onto Row 2");
    assert.equal(row2Pin.left, 260, "Row 2 pinned pill must start at full dock left edge");

    // The Drag Runtime hit-tests these boxes; the divider sits right of the last Pinned Item.
    assert.ok(exported.dividerBounds.left > exported.pinnedBounds.at(-1).left);
    assert.equal(exported.dividerOffset, 7);
  });

  it("wires M1 multirow-view.js with packMultiRowItems, Row 2+ top hairline, and <= 800 line view caps", () => {
    const mainSrc = readFileSync(new URL("../mods/arbor-dock/main.js", import.meta.url), "utf8");
    const pillViewSrc = readFileSync(new URL("../mods/arbor-dock/pill-view.js", import.meta.url), "utf8");
    const multiRowSrc = readFileSync(new URL("../mods/arbor-dock/multirow-view.js", import.meta.url), "utf8");

    assert.ok(mainSrc.split("\n").length <= 800, "arbor-dock/main.js must stay <= 800 lines");
    assert.ok(pillViewSrc.split("\n").length <= 800, "arbor-dock/pill-view.js must stay <= 800 lines");
    assert.ok(multiRowSrc.split("\n").length <= 800, "arbor-dock/multirow-view.js must stay <= 800 lines");

    assert.doesNotMatch(mainSrc, /\.flex_wrap\(\)/, "old 3-column flex_wrap container must be replaced by M1");
    assert.match(multiRowSrc, /packMultiRowItems\(/);
    assert.match(multiRowSrc, /\.border_t\(1\)/);
    assert.match(multiRowSrc, /row\.isFirst \? rowHeight : Math\.max\(1,\s*rowHeight - 1\)/);
    assert.match(multiRowSrc, /Scrollbar\.vertical\("arbor-dock-wrap-viewport"\)/);
    assert.match(multiRowSrc, /hexAlpha\(t\.border,\s*"55"\)/);
  });

  it("accounts for ambiguous-title Workspace prefixes in estimateTabPackWidth while preserving distinct titles", () => {
    const bareZsh = estimateTabPackWidth({ kind: "session", label: "zsh", genericTitle: true, workspaceName: null });
    const prefixedZsh = estimateTabPackWidth({ kind: "session", label: "zsh", genericTitle: true, workspaceName: "payments-api" });
    assert.ok(prefixedZsh > bareZsh, `prefixed zsh (${prefixedZsh}) must reserve more width than bare zsh (${bareZsh})`);

    const bareBranch = estimateTabPackWidth({ kind: "branch-group", label: "main", workspaceName: null });
    const prefixedBranch = estimateTabPackWidth({ kind: "branch-group", label: "main", workspaceName: "arbor" });
    assert.ok(prefixedBranch > bareBranch, "prefixed branch group must reserve extra width");

    const distinctNoWs = estimateTabPackWidth({ kind: "session", label: "cargo test", workspaceName: null });
    const distinctWithWs = estimateTabPackWidth({ kind: "session", label: "cargo test", workspaceName: "payments-api" });
    assert.equal(distinctWithWs, distinctNoWs, "distinct titles must not inflate estimated width");
  });
});

describe("Dock Layout — Single-Row scroll indicator follows the pan & scroll-to-focused", () => {
  const ITEMS = {
    pinnedItems: [
      { id: "workspace:api", kind: "workspace", label: "payments-api", status: "idle" },
      { id: "session:t1", kind: "session", label: "Refactor billing", status: "working" },
    ],
    recentItems: [
      { id: "session:t2", kind: "session", label: "cargo test", status: "done" },
      { id: "session:t3", kind: "session", label: "Add PKCE verifier", status: "blocked", focused: false },
    ],
    showDivider: true,
  };

  it("shows the thumb at the start, moves it with wheel panning and ensurePillVisible, and hides it when the strip fits", () => {
    const layout = createDockLayout();
    const spans = computeSingleRowItemSpans(ITEMS);
    const totalW = spans.at(-1).right + DOCK_GEOMETRY.plusWidth;
    const clippedViewport = Math.round(spans[3].left + 50);
    layout.measure({ shellWidth: clippedViewport, viewportWidth: clippedViewport, contentWidth: totalW });

    const initial = layout.scrollIndicator();
    assert.equal(initial.visible, true);
    assert.equal(initial.thumbOffset, 0);
    assert.ok(initial.thumbWidth > 0 && initial.thumbWidth < 1);

    // Wheel panning to the far end moves the thumb flush with the track end.
    layout.wheel({ delta: { x: -10000, y: 0 } });
    const atEnd = layout.scrollIndicator();
    assert.ok(Math.abs(atEnd.thumbOffset + atEnd.thumbWidth - 1) < 1e-9);

    // Focusing an off-screen left pill scrolls back and the thumb returns to the start.
    assert.equal(layout.ensurePillVisible("workspace:api", ITEMS), true);
    assert.equal(layout.scrollIndicator().thumbOffset, 0);

    // Widening past the content hides the indicator and resets the pan.
    assert.equal(layout.measure({ shellWidth: totalW + 20, viewportWidth: totalW + 20 }), true);
    assert.deepEqual(layout.scrollIndicator(), { visible: false, thumbOffset: 0, thumbWidth: 0 });
    assert.equal(layout.scroll().scrollX, 0);
  });

  it("renders the indicator instead of overflow cue buttons, and drops the cue tooltips from every locale", () => {
    const singleRowSrc = readFileSync(new URL("../mods/arbor-dock/multirow-view.js", import.meta.url), "utf8");
    const mainSrc = readFileSync(new URL("../mods/arbor-dock/main.js", import.meta.url), "utf8");
    assert.match(singleRowSrc, /arbor-dock-scroll-indicator/);
    assert.doesNotMatch(singleRowSrc, /arbor-dock-overflow-/);
    assert.doesNotMatch(singleRowSrc, /onPan(Left|Right)/);
    assert.match(mainSrc, /ensurePillVisible\(/);
    assert.match(mainSrc, /scrollIndicator\(/);

    for (const locale of SUPPORTED_LOCALES) {
      for (const key of [
        "dock.overflow.scrollLeft",
        "dock.overflow.scrollRight",
        "dock.overflow.scrollLeftBlocked",
        "dock.overflow.scrollRightBlocked",
      ]) {
        assert.equal(translate(locale, key), key, `stale ${key} in ${locale}`);
      }
    }
  });
});
