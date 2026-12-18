import test from "node:test";
import assert from "node:assert/strict";

import { createTempHostPorts } from "./helpers/temp-host-ports.js";
import * as dragLayout from "../mods/status-bar-editor/core/drag-layout.js";
import {
  DEFAULT_PREVIEW_COLUMNS,
  MAX_PREVIEW_COLUMNS,
  MIN_PREVIEW_COLUMNS,
  clampPreviewColumns,
  computeFrameWidthPx,
  createDragLayoutSession,
} from "../mods/status-bar-editor/core/drag-layout.js";
import { WorkbenchController } from "../mods/status-bar-editor/core/controller.js";
import { SPLIT_DIVIDERS } from "../mods/status-bar-editor/core/schema.js";

function createActiveDragSession({ zoneRects = {}, chipRects = {}, zoom = 1, rows = null } = {}) {
  const session = createDragLayoutSession();
  for (const [key, rect] of Object.entries(zoneRects)) {
    const [rowStr, side] = key.split(":");
    session.recordZoneBounds(Number(rowStr), side, rect.segmentCount ?? null, rect, null, zoom, rows);
  }
  for (const [key, val] of Object.entries(chipRects)) {
    const parts = key.split(":");
    if (Array.isArray(val)) {
      const [rowStr, side] = parts;
      val.forEach((rect, idx) => {
        session.recordChipBounds(Number(rowStr), side, idx, rect, null, zoom, rows);
      });
    } else if (parts.length === 3) {
      session.recordChipBounds(Number(parts[0]), parts[1], Number(parts[2]), val, null, zoom, rows);
    }
  }
  session.startPaletteDrag(
    { segmentType: "clock", label: "Clock", sampleText: "14:22", colorToken: "muted" },
    { x: -1000, y: -1000 },
    zoom
  );
  // Activate drag cleanly beyond the 4px threshold without landing on any drop zone
  session.handlePointerMove({ position: { x: -900, y: -1000 }, pressedButton: "left", zoom, rows });
  return session;
}

function probeDrop(session, position, { zoom = 1, rows = null } = {}) {
  const move = session.handlePointerMove({ position, pressedButton: "left", zoom, rows });
  return move.dropTarget;
}

test("drag-layout: DragLayoutSession enforces 4px activation threshold, zoom normalization, and GPUI rect shapes", () => {
  // 1. Zoom normalization on root bounds (plain rect, GPUI { origin, size }, and invalid zoom fallback)
  const session = createDragLayoutSession();
  assert.equal(session.recordRootBounds({ x: 25, y: 50, width: 250, height: 100 }, 1.25), true);
  assert.deepEqual(session.rootBounds, { x: 20, y: 40, width: 200, height: 80 });
  assert.equal(
    session.recordRootBounds({ origin: { x: 40, y: 60 }, size: { width: 100, height: 40 } }, 2),
    true
  );
  assert.deepEqual(session.rootBounds, { x: 20, y: 30, width: 50, height: 20 });
  assert.equal(session.recordRootBounds({ x: 100, y: 200, width: 80, height: 40 }, 0), true);
  assert.deepEqual(session.rootBounds, { x: 100, y: 200, width: 80, height: 40 });
  assert.equal(session.recordRootBounds({ x: 100, y: 200, width: 80, height: 40 }, NaN), true);
  assert.deepEqual(session.rootBounds, { x: 100, y: 200, width: 80, height: 40 });
  assert.equal(session.recordRootBounds(null, 1.5), false);

  // 2. 4px activation threshold (horizontal 3px pending -> 4px active; diagonal 2,2 pending -> 3,3 active)
  const info = { segmentType: "clock", label: "Clock", sampleText: "14:22", colorToken: "muted" };
  assert.equal(session.startPaletteDrag(info, null, 1), false);
  assert.equal(session.startPaletteDrag(info, { x: 10, y: 10 }, 1), true);
  assert.equal(
    session.handlePointerMove({ position: { x: 13, y: 10 }, pressedButton: "left", zoom: 1 }).kind,
    "segment-pending"
  );
  assert.equal(
    session.handlePointerMove({ position: { x: 12, y: 12 }, pressedButton: "left", zoom: 1 }).kind,
    "segment-pending"
  );
  const activatedHoriz = session.handlePointerMove({
    position: { x: 14, y: 10 },
    pressedButton: "left",
    zoom: 1,
  });
  assert.equal(activatedHoriz.kind, "segment-move");
  assert.equal(activatedHoriz.activated, true);
  session.cancelActiveDrags();

  // Diagonal hypot(3,3) = 4.24 >= 4 at zoom=1.5 (logical 10,10 -> 13,13 == physical 15,15 -> 19.5,19.5)
  assert.equal(session.startPaletteDrag(info, { x: 15, y: 15 }, 1.5), true);
  assert.equal(
    session.handlePointerMove({ position: { x: 18, y: 18 }, pressedButton: "left", zoom: 1.5 }).kind,
    "segment-pending"
  );
  const activatedDiag = session.handlePointerMove({
    position: { x: 19.5, y: 19.5 },
    pressedButton: "left",
    zoom: 1.5,
  });
  assert.equal(activatedDiag.kind, "segment-move");
  assert.equal(activatedDiag.activated, true);

  // 3. 2px zone hit padding around zone bounds
  const padSession = createActiveDragSession({
    zoneRects: { "0:left": { x: 10, y: 20, width: 100, height: 40, segmentCount: 0 } },
  });
  assert.deepEqual(probeDrop(padSession, { x: 50, y: 35 }), { rowIndex: 0, side: "left", slotIndex: 0 });
  assert.deepEqual(probeDrop(padSession, { x: 8, y: 20 }), { rowIndex: 0, side: "left", slotIndex: 0 });
  assert.equal(probeDrop(padSession, { x: 7, y: 20 }), null);
});

test("drag-layout: DragLayoutSession resolves multi-line flex_wrap() chips, empty zones, and left/right row gap fallback", () => {
  const session = createActiveDragSession({
    zoneRects: {
      "0:left": { x: 0, y: 0, width: 300, height: 80 },
      "0:right": { x: 320, y: 0, width: 200, height: 80 },
      "1:left": { x: 0, y: 100, width: 240, height: 50 },
      "1:right": { x: 260, y: 100, width: 240, height: 50 },
    },
    // Row 0 Left has 5 chips wrapped across 2 visual lines:
    // Line 1 (y: 10..34): chip 0 (10..90), chip 1 (96..176), chip 2 (182..262)
    // Line 2 (y: 40..64): chip 3 (10..90), chip 4 (96..176)
    chipRects: {
      "0:left": [
        { x: 10, y: 10, width: 80, height: 24 },
        { x: 96, y: 10, width: 80, height: 24 },
        { x: 182, y: 10, width: 80, height: 24 },
        { x: 10, y: 40, width: 80, height: 24 },
        { x: 96, y: 40, width: 80, height: 24 },
      ],
      "0:right": [{ x: 330, y: 10, width: 80, height: 24 }],
      "1:left": [],
      "1:right": [],
    },
  });

  // Before chip 0 on line 1
  assert.deepEqual(probeDrop(session, { x: 30, y: 20 }), { rowIndex: 0, side: "left", slotIndex: 0 });
  // Right half of chip 0 -> slot 1 (between chip 0 and chip 1)
  assert.deepEqual(probeDrop(session, { x: 75, y: 20 }), { rowIndex: 0, side: "left", slotIndex: 1 });
  // Past end of line 1 (x=285, y=20) -> slot 3 (end of line 1, above line 2!)
  assert.deepEqual(probeDrop(session, { x: 285, y: 20 }), { rowIndex: 0, side: "left", slotIndex: 3 });
  // Left half of chip 3 on line 2 -> slot 3
  assert.deepEqual(probeDrop(session, { x: 35, y: 50 }), { rowIndex: 0, side: "left", slotIndex: 3 });
  // Between chip 3 and chip 4 on line 2 -> slot 4
  assert.deepEqual(probeDrop(session, { x: 120, y: 50 }), { rowIndex: 0, side: "left", slotIndex: 4 });
  // Past end of line 2 -> append at slot 5
  assert.deepEqual(probeDrop(session, { x: 210, y: 50 }), { rowIndex: 0, side: "left", slotIndex: 5 });
  // Empty zone (Row 1 Left) -> slot 0
  assert.deepEqual(probeDrop(session, { x: 60, y: 120 }), { rowIndex: 1, side: "left", slotIndex: 0 });
  // Gap between 0:left (ends 300) and 0:right (starts 320): splitX = 310
  assert.deepEqual(probeDrop(session, { x: 306, y: 50 }), { rowIndex: 0, side: "left", slotIndex: 5 });
  assert.deepEqual(probeDrop(session, { x: 315, y: 20 }), { rowIndex: 0, side: "right", slotIndex: 0 });
  // Outside all zones -> null
  assert.equal(probeDrop(session, { x: 600, y: 500 }), null);
});

test("drag-layout: DragLayoutSession preserves sparse chip bounds indices and appends on unmeasured populated zones", () => {
  const session = createActiveDragSession({
    zoneRects: {
      "0:left": { x: 0, y: 0, width: 320, height: 60, segmentCount: 4 },
      "0:right": { x: 340, y: 0, width: 220, height: 60, segmentCount: 3 },
      "1:left": { x: 0, y: 80, width: 320, height: 60, segmentCount: 0 },
    },
    // Only chip index 2 was measured in 0:left (chips 0, 1, 3 were never hovered after clearMeasuredBounds)
    chipRects: {
      "0:left:2": { x: 180, y: 12, width: 80, height: 28 },
    },
  });

  // Left half of chip 2 -> slot 2 (NOT dense index 0!)
  assert.deepEqual(probeDrop(session, { x: 200, y: 24 }), { rowIndex: 0, side: "left", slotIndex: 2 });
  // Right half of chip 2 -> slot 3 (last.index + 1, NOT dense index 1!)
  assert.deepEqual(probeDrop(session, { x: 245, y: 24 }), { rowIndex: 0, side: "left", slotIndex: 3 });
  // Unmeasured populated zone (0:right has 3 segments, 0 measured chips) -> appends at 3 (NOT 0!)
  assert.deepEqual(probeDrop(session, { x: 420, y: 24 }), { rowIndex: 0, side: "right", slotIndex: 3 });

  // Live rows argument overrides/supplements unmeasured zone segment counts
  const rowsWith5Right = [{ left: [], right: [{}, {}, {}, {}, {}] }];
  assert.deepEqual(probeDrop(session, { x: 420, y: 24 }, { rows: rowsWith5Right }), {
    rowIndex: 0,
    side: "right",
    slotIndex: 5,
  });

  // Truly empty unmeasured zone (1:left has segmentCount: 0) -> slot 0
  assert.deepEqual(probeDrop(session, { x: 60, y: 100 }), { rowIndex: 1, side: "left", slotIndex: 0 });
});

test("drag-layout: stacked dual-lane geometry with 24px Split Divider rail resolves zero-dead-zone left/right slots and cross-row moves", async (t) => {
  // Full-width (~660px) stacked dual-lane geometry:
  // Row 0: left y: 100..152, 24px Split Divider rail y: 152..176 (midpoint 164), right y: 176..228
  // Row 1: left y: 268..320, 24px Split Divider rail y: 320..344 (midpoint 332), right y: 344..396
  const session = createActiveDragSession({
    zoneRects: {
      "0:left": { x: 20, y: 100, width: 660, height: 52, segmentCount: 5 },
      "0:right": { x: 20, y: 176, width: 660, height: 52, segmentCount: 4 },
      "1:left": { x: 20, y: 268, width: 660, height: 52, segmentCount: 2 },
      "1:right": { x: 20, y: 344, width: 660, height: 52, segmentCount: 0 },
    },
    chipRects: {
      "0:left": [
        { x: 30, y: 120, width: 84, height: 26 },
        { x: 120, y: 120, width: 84, height: 26 },
        { x: 210, y: 120, width: 84, height: 26 },
        { x: 300, y: 120, width: 84, height: 26 },
        { x: 390, y: 120, width: 84, height: 26 },
      ],
      "0:right": [
        { x: 30, y: 196, width: 90, height: 26 },
        { x: 126, y: 196, width: 90, height: 26 },
        { x: 222, y: 196, width: 90, height: 26 },
        { x: 318, y: 196, width: 90, height: 26 },
      ],
      "1:left": [
        { x: 30, y: 288, width: 90, height: 26 },
        { x: 126, y: 288, width: 90, height: 26 },
      ],
      "1:right": [],
    },
  });

  // 1. Zero dead zone across the entire 24px Split Divider rail (y: 152..176)
  for (let y = 152; y <= 176; y += 1) {
    const hit = probeDrop(session, { x: 250, y });
    assert.ok(hit, `expected non-null drop target on Split Divider rail at y=${y}`);
    assert.equal(hit.rowIndex, 0);
    if (y < 164) {
      assert.deepEqual(hit, { rowIndex: 0, side: "left", slotIndex: 5 }, `y=${y} should snap to 0:left`);
    } else {
      assert.deepEqual(hit, { rowIndex: 0, side: "right", slotIndex: 0 }, `y=${y} should snap to 0:right`);
    }
  }

  // 2. Full-width single-line left-to-right slots 0..5 in 0:left
  for (const [x, expectedSlot] of [
    [25, 0],
    [71, 0],
    [73, 1],
    [163, 2],
    [253, 3],
    [343, 4],
    [433, 5],
    [640, 5],
  ]) {
    assert.deepEqual(probeDrop(session, { x, y: 133 }), {
      rowIndex: 0,
      side: "left",
      slotIndex: expectedSlot,
    });
  }

  // 3. Full-width single-line left-to-right slots 0..4 in 0:right
  for (const [x, expectedSlot] of [
    [25, 0],
    [74, 0],
    [76, 1],
    [170, 1],
    [172, 2],
    [266, 2],
    [268, 3],
    [362, 3],
    [364, 4],
    [650, 4],
  ]) {
    assert.deepEqual(probeDrop(session, { x, y: 209 }), {
      rowIndex: 0,
      side: "right",
      slotIndex: expectedSlot,
    });
  }

  // 4. Dragging from Row 0 Right into Row 1 Left resolves exact target slot and moves cleanly via controller
  const row1LeftMid = probeDrop(session, { x: 120, y: 301 });
  assert.deepEqual(row1LeftMid, { rowIndex: 1, side: "left", slotIndex: 1 });

  const row1RailLower = probeDrop(session, { x: 200, y: 336 });
  assert.deepEqual(row1RailLower, { rowIndex: 1, side: "right", slotIndex: 0 });

  const ports = await createTempHostPorts(t);
  const ctrl = new WorkbenchController({ ports });
  await ctrl.hydrate();
  if (ctrl.spec.shared.rows.length < 2) {
    ctrl.addRow();
  }
  ctrl.insertSegmentAt(1, "left", 0, "clock");
  ctrl.insertSegmentAt(1, "left", 1, "version");
  if (ctrl.spec.shared.rows[0].right.length === 0) {
    ctrl.insertSegmentAt(0, "right", 0, "cost");
  }

  const movingSeg = ctrl.spec.shared.rows[0].right[0];
  const moved = ctrl.moveSegmentToSlot(
    0,
    "right",
    movingSeg.id,
    row1LeftMid.rowIndex,
    row1LeftMid.side,
    row1LeftMid.slotIndex
  );
  assert.equal(moved, true);
  assert.equal(ctrl.spec.shared.rows[1].left[1].id, movingSeg.id);
  assert.equal(
    ctrl.spec.shared.rows[0].right.some((s) => s.id === movingSeg.id),
    false
  );
});

test("drag-layout: width resize session, clampPreviewColumns, and computeFrameWidthPx handle continuous widths, clamping, and ±2 soft-snap", () => {
  assert.equal(MIN_PREVIEW_COLUMNS, 48);
  assert.equal(MAX_PREVIEW_COLUMNS, 200);
  assert.equal(DEFAULT_PREVIEW_COLUMNS, 120);

  // clampPreviewColumns
  assert.equal(clampPreviewColumns(93), 93);
  assert.equal(clampPreviewColumns(10), 48);
  assert.equal(clampPreviewColumns(999), 200);
  assert.equal(clampPreviewColumns(NaN), 120);

  // Continuous width resize via DragLayoutSession (2x centered pointer delta, 7.2px/col)
  const dragCols = (startCols, deltaCols, stagePx = 0) => {
    const s = createDragLayoutSession();
    if (stagePx > 0) s.updatePreviewStageWidth(stagePx, 1);
    s.startWidthDrag({ x: 500, y: 60 }, startCols, 1);
    const out = s.handlePointerMove({
      position: { x: 500 + (deltaCols * 7.2) / 2, y: 60 },
      pressedButton: "left",
      zoom: 1,
      currentColumns: startCols,
    });
    return out.columns;
  };

  // Continuous intermediate drag (120 + 17 cols = 137 -> far from snap points)
  assert.equal(dragCols(120, 17), 137);
  // Soft-snap within ±2 cols of 100 (120 - 19 = 101 -> snaps to 100)
  assert.equal(dragCols(120, -19), 100);
  // Soft-snap within ±2 cols of 80 (82 -> 80) and 160 (158 -> 160)
  assert.equal(dragCols(80, 2), 80);
  assert.equal(dragCols(160, -2), 160);
  // Clamping at bounds (48..200) and container max cols
  assert.equal(dragCols(60, -100), 48);
  assert.equal(dragCols(180, 100), 200);
  // stagePx = 1136 => logicalW = 1108 => maxCols = floor((1108 - 28) / 7.2) = 150
  assert.equal(dragCols(120, 100, 1136), 150);

  // computeFrameWidthPx
  assert.equal(computeFrameWidthPx(120, 1200), Math.round(120 * 7.2 + 28));
  assert.equal(computeFrameWidthPx(180, 900), 900); // never overflows container
  assert.equal(computeFrameWidthPx(48, 1200, { minPx: 400 }), 400); // respects minPx
  assert.equal(computeFrameWidthPx(48, 220, { minPx: 260 }), 220); // narrow container never overflows
});

test("WorkbenchController Phase 2 actions: continuous setPreviewColumns, insertSegmentAt, clearRealTest/viewMode, and setSplitDivider", async (t) => {
  const ports = await createTempHostPorts(t);
  const ctrl = new WorkbenchController({ ports });
  await ctrl.hydrate();

  // Continuous preview columns clamped to [48, 200]
  ctrl.setPreviewColumns(93);
  assert.equal(ctrl.previewColumns, 93);
  ctrl.setPreviewColumns(10);
  assert.equal(ctrl.previewColumns, 48);
  ctrl.setPreviewColumns(999);
  assert.equal(ctrl.previewColumns, 200);
  ctrl.setPreviewColumns(NaN);
  assert.equal(ctrl.previewColumns, 200);

  // insertSegmentAt inserts at exact clamped slot, selects, and marks dirty
  const initialLeftCount = ctrl.spec.shared.rows[0].left.length;
  const insertedFirst = ctrl.insertSegmentAt(0, "left", 0, "clock");
  assert.ok(insertedFirst);
  assert.equal(ctrl.spec.shared.rows[0].left[0].id, insertedFirst.id);
  assert.equal(ctrl.selectedSegmentId, insertedFirst.id);
  assert.equal(ctrl.isDirty(), true);

  const insertedMid = ctrl.insertSegmentAt(0, "left", 2, "text");
  assert.equal(ctrl.spec.shared.rows[0].left[2].id, insertedMid.id);
  assert.equal(ctrl.spec.shared.rows[0].left.length, initialLeftCount + 2);

  const insertedClamped = ctrl.insertSegmentAt(0, "right", 999, "version");
  assert.equal(ctrl.spec.shared.rows[0].right[ctrl.spec.shared.rows[0].right.length - 1].id, insertedClamped.id);

  // Run Real Test auto-switches realTestViewMode to "live", toggles, and clearRealTest resets to "sim"
  assert.equal(ctrl.realTestViewMode, "sim");
  const rt = await ctrl.runRealTest("claude");
  assert.equal(rt.ok, true, rt.error || rt.stderr);
  assert.equal(ctrl.realTestViewMode, "live");
  assert.equal(ctrl.realTestResult, rt);

  ctrl.setRealTestViewMode("sim");
  assert.equal(ctrl.realTestViewMode, "sim");
  ctrl.setRealTestViewMode("live");
  assert.equal(ctrl.realTestViewMode, "live");

  ctrl.clearRealTest();
  assert.equal(ctrl.realTestResult, null);
  assert.equal(ctrl.realTestViewMode, "sim");

  // setSplitDivider & setSplitDividerChar validate and update shared or target override profile
  assert.deepEqual(SPLIT_DIVIDERS, ["space", "rule", "dotted", "dashed", "bar", "custom"]);
  assert.equal(ctrl.setSplitDivider("invalid-style"), false);
  assert.equal(ctrl.setSplitDivider("dashed"), true);
  assert.equal(ctrl.spec.shared.splitDivider, "dashed");

  assert.equal(ctrl.setSplitDivider("custom"), true);
  assert.equal(ctrl.setSplitDividerChar("\x1b[31m═\x1b[0m"), true);
  assert.equal(ctrl.spec.shared.splitDivider, "custom");
  assert.equal(ctrl.spec.shared.splitDividerChar, "═");
  const customPreview = ctrl.getPreviewProjection();
  assert.ok(
    customPreview.rows[0].map((s) => s.text).join("").includes("═══"),
    "custom splitDivider renders through getPreviewProjection -> renderStatusBar"
  );

  // Override target profile updates independently
  ctrl.setActiveTab("claude");
  ctrl.setTargetInheritShared("claude", false);
  assert.equal(ctrl.setSplitDivider("dotted"), true);
  assert.equal(ctrl.spec.targets.claude.override.splitDivider, "dotted");
  assert.equal(ctrl.spec.shared.splitDivider, "custom");
  const dottedPreview = ctrl.getPreviewProjection();
  assert.ok(
    dottedPreview.rows[0].map((s) => s.text).join("").includes("···"),
    "override dotted splitDivider renders through getPreviewProjection -> renderStatusBar"
  );

  // Persists across Apply + fresh controller hydrate
  await ctrl.openApplyModal("claude");
  assert.equal((await ctrl.confirmApply()).ok, true);

  const ctrl2 = new WorkbenchController({ ports });
  await ctrl2.hydrate();
  assert.equal(ctrl2.spec.shared.splitDivider, "custom");
  assert.equal(ctrl2.spec.shared.splitDividerChar, "═");
  assert.equal(ctrl2.spec.targets.claude.override.splitDivider, "dotted");
});

test("DragLayoutSession manages palette drag, canvas reorder/click, width resize, hover transitions, and click suppression", () => {
  let clock = 1000;
  const session = createDragLayoutSession({ now: () => clock });
  const rows = [
    { left: [{ id: "s1" }, { id: "s2" }], right: [] },
    { left: [], right: [{ id: "s3" }] },
  ];

  // Zoom-normalized root & drop-zone measurements
  assert.equal(session.recordRootBounds({ x: 20, y: 40, width: 1000, height: 600 }, 2), true);
  assert.deepEqual(session.rootBounds, { x: 10, y: 20, width: 500, height: 300 });
  assert.equal(session.setHoveredPaletteType("clock"), true);
  assert.equal(session.setHoveredPaletteType("clock"), false);
  assert.equal(session.setHoveredChipId("s1"), true);

  session.recordZoneBounds(0, "left", 2, { x: 0, y: 0, width: 300, height: 48 }, null, 1, rows);
  session.recordZoneBounds(0, "right", 0, { x: 0, y: 74, width: 300, height: 48 }, null, 1, rows);
  session.recordChipBounds(0, "left", 0, { x: 10, y: 12, width: 80, height: 26 }, null, 1, rows);
  session.recordChipBounds(0, "left", 1, { x: 96, y: 12, width: 80, height: 26 }, null, 1, rows);

  // Palette drag: sub-threshold move stays pending without clearing palette hover
  assert.equal(
    session.startPaletteDrag(
      { segmentType: "clock", label: "Clock", sampleText: "14:22", colorToken: "muted" },
      { x: 10, y: 10 },
      1
    ),
    true
  );
  assert.equal(session.hoveredChipId, null);
  assert.equal(session.isDraggingSegment, false);

  const subMove = session.handlePointerMove({
    position: { x: 12, y: 11 },
    pressedButton: "left",
    zoom: 1,
    rows,
  });
  assert.equal(subMove.kind, "segment-pending");
  assert.equal(subMove.notify, false);
  assert.equal(session.isDraggingSegment, false);

  // Crossing 4px threshold activates drag, clears hover, and resolves drop target between s1 and s2
  const activeMove = session.handlePointerMove({
    position: { x: 70, y: 24 },
    pressedButton: "left",
    zoom: 1,
    rows,
  });
  assert.equal(activeMove.kind, "segment-move");
  assert.equal(activeMove.activated, true);
  assert.equal(session.isDraggingSegment, true);
  assert.equal(session.hoveredPaletteType, null);
  assert.deepEqual(activeMove.dropTarget, { rowIndex: 0, side: "left", slotIndex: 1 });

  // Pointer up drops palette segment, clears measured bounds, and suppresses click for 400ms
  const dropOut = session.handlePointerUpLeft();
  assert.deepEqual(dropOut, {
    kind: "drop-palette",
    segmentType: "clock",
    rowIndex: 0,
    side: "left",
    slotIndex: 1,
    notify: true,
  });
  assert.equal(session.isDraggingSegment, false);
  assert.equal(session.isClickSuppressed(1200), true);
  assert.equal(session.isClickSuppressed(1400), false);

  // Canvas chip non-drag click returns click-canvas without suppressing clicks
  clock = 2000;
  session.startCanvasDrag(
    { rowIndex: 0, side: "left", segmentId: "s2", label: "Git", colorToken: "ansi5" },
    { x: 120, y: 20 },
    1
  );
  const clickOut = session.handlePointerUpLeft();
  assert.deepEqual(clickOut, {
    kind: "click-canvas",
    rowIndex: 0,
    segmentId: "s2",
    notify: true,
  });
  assert.equal(session.isClickSuppressed(2050), false);

  // Canvas chip drag to right zone resolves drop-canvas
  session.recordZoneBounds(0, "left", 2, { x: 0, y: 0, width: 300, height: 48 }, null, 1, rows);
  session.recordZoneBounds(0, "right", 0, { x: 0, y: 74, width: 300, height: 48 }, null, 1, rows);
  session.startCanvasDrag(
    { rowIndex: 0, side: "left", segmentId: "s1", label: "Model", colorToken: "ansi4" },
    { x: 40, y: 20 },
    1
  );
  session.handlePointerMove({ position: { x: 50, y: 95 }, pressedButton: "left", zoom: 1, rows });
  const canvasDrop = session.handlePointerUpLeft();
  assert.deepEqual(canvasDrop, {
    kind: "drop-canvas",
    fromRow: 0,
    fromSide: "left",
    segmentId: "s1",
    toRow: 0,
    toSide: "right",
    slotIndex: 0,
    notify: true,
  });

  // Width resize drag uses 2x centered delta and respects container max cols + cancelActiveDrags
  assert.equal(session.updatePreviewStageWidth(1100, 1), true);
  assert.equal(session.updatePreviewStageWidth(1101, 1), false); // < 2px jitter ignored
  assert.equal(session.startWidthDrag({ x: 500, y: 60 }, 120, 1), true);
  assert.equal(session.isResizingWidth, true);
  const widthStep = session.handlePointerMove({
    position: { x: 428, y: 60 }, // -72px * 2 = -144px => -20 cols => snaps cleanly to 100
    pressedButton: "left",
    zoom: 1,
    currentColumns: 120,
  });
  assert.equal(widthStep.kind, "width-update");
  assert.equal(widthStep.columns, 100);
  assert.equal(widthStep.changed, true);

  const cancelRes = session.cancelActiveDrags();
  assert.deepEqual(cancelRes, { cancelled: true, hadWidthDrag: true });
  assert.equal(session.isResizingWidth, false);
  assert.deepEqual(session.cancelActiveDrags(), { cancelled: false, hadWidthDrag: false });
});

test("drag-layout export surface invariant: geometry internals remain private behind createDragLayoutSession", () => {
  assert.deepEqual(Object.keys(dragLayout).sort(), [
    "DEFAULT_PREVIEW_COLUMNS",
    "MAX_PREVIEW_COLUMNS",
    "MIN_PREVIEW_COLUMNS",
    "clampPreviewColumns",
    "computeFrameWidthPx",
    "createDragLayoutSession",
  ]);
});
