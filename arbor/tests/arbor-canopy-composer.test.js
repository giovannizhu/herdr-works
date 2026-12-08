import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  moveCanopyChipAcrossBars,
  placeCanopyChip,
  resolveUnifiedCanopyDropTarget,
} from "../mods/arbor-sidebar/core/canopy-composer.js";
import { DEFAULT_CANOPY_SETTINGS } from "../mods/arbor-sidebar/core/canopy-schema.js";

function makeStackedZones() {
  // Two full-width stacked rows per bar (gap = 5px, height = 32px, width = 560px)
  // Pane Bar: Left y=10..42, gap y=42..47 (splitY=44.5), Right y=47..79
  // Terminal Canvas (remove): y=86..146
  // Bottom Bar: Left y=154..186, gap y=186..191 (splitY=188.5), Right y=191..223
  return {
    zones: {
      "paneHeader:left": { x: 10, y: 10, width: 560, height: 32 },
      "paneHeader:right": { x: 10, y: 47, width: 560, height: 32 },
      "statusBar:left": { x: 10, y: 154, width: 560, height: 32 },
      "statusBar:right": { x: 10, y: 191, width: 560, height: 32 },
    },
    removeBounds: { x: 10, y: 86, width: 560, height: 60 },
  };
}

describe("Canopy composer — vertically stacked full-width Left/Right drop zones", () => {
  it("resolves direct hits on stacked Pane Bar and Bottom Bar Left/Right rows", () => {
    const { zones, removeBounds } = makeStackedZones();
    const chipBounds = {
      "paneHeader:left:pane.identity": { x: 82, y: 14, width: 110, height: 24 },
      "paneHeader:left:pane.branch": { x: 197, y: 14, width: 96, height: 24 },
      "paneHeader:right:pane.model": { x: 220, y: 51, width: 92, height: 24 },
      "paneHeader:right:pane.context": { x: 317, y: 51, width: 84, height: 24 },
      "paneHeader:right:pane.status": { x: 406, y: 51, width: 86, height: 24 },
      "statusBar:left:global.host": { x: 82, y: 158, width: 72, height: 24 },
      "statusBar:left:global.cpu_ram": { x: 159, y: 158, width: 120, height: 24 },
      "statusBar:left:global.git_sync": { x: 284, y: 158, width: 108, height: 24 },
      "statusBar:right:global.agents": { x: 310, y: 195, width: 112, height: 24 },
      "statusBar:right:global.palette": { x: 427, y: 195, width: 64, height: 24 },
    };

    // Pane Bar Left row: open space on the right appends at slot 2
    assert.deepEqual(
      resolveUnifiedCanopyDropTarget({
        source: "bar",
        canopy: DEFAULT_CANOPY_SETTINGS,
        pointer: { x: 480, y: 26 },
        zones,
        chipBounds,
        removeBounds,
      }),
      { kind: "zone", bar: "paneHeader", targetZone: "left", slotIndex: 2 },
    );

    // Pane Bar Right row: right-aligned chips -> open space on left inserts at slot 0
    assert.deepEqual(
      resolveUnifiedCanopyDropTarget({
        source: "bar",
        canopy: DEFAULT_CANOPY_SETTINGS,
        pointer: { x: 90, y: 63 },
        zones,
        chipBounds,
        removeBounds,
      }),
      { kind: "zone", bar: "paneHeader", targetZone: "right", slotIndex: 0 },
    );

    // Bottom Bar Left row: pointer between global.host (center 118) and global.cpu_ram (center 219) -> slot 1
    assert.deepEqual(
      resolveUnifiedCanopyDropTarget({
        source: "tray",
        canopy: DEFAULT_CANOPY_SETTINGS,
        pointer: { x: 170, y: 170 },
        zones,
        chipBounds,
        removeBounds,
      }),
      { kind: "zone", bar: "statusBar", targetZone: "left", slotIndex: 1 },
    );

    // Bottom Bar Right row: pointer past last chip over right-edge badge -> appends at slot 2
    assert.deepEqual(
      resolveUnifiedCanopyDropTarget({
        source: "tray",
        canopy: DEFAULT_CANOPY_SETTINGS,
        pointer: { x: 530, y: 207 },
        zones,
        chipBounds,
        removeBounds,
      }),
      { kind: "zone", bar: "statusBar", targetZone: "right", slotIndex: 2 },
    );
  });

  it("splits the vertical gap and horizontal edge slop cleanly between stacked Left and Right rows", () => {
    // Use an 8px vertical gap (y=42..50, splitY=46) so gap midpoints sit outside the 2px direct rect pad
    const zones = {
      "paneHeader:left": { x: 10, y: 10, width: 560, height: 32 },
      "paneHeader:right": { x: 10, y: 50, width: 560, height: 32 },
      "statusBar:left": { x: 10, y: 150, width: 560, height: 32 },
      "statusBar:right": { x: 10, y: 190, width: 560, height: 32 },
    };

    // Upper side of vertical gap (y=45 < splitY 46) -> paneHeader:left
    assert.deepEqual(
      resolveUnifiedCanopyDropTarget({
        source: "bar",
        canopy: DEFAULT_CANOPY_SETTINGS,
        pointer: { x: 300, y: 45 },
        zones,
      }),
      { kind: "zone", bar: "paneHeader", targetZone: "left", slotIndex: 2 },
    );

    // Lower side of vertical gap (y=46.5 >= splitY 46) -> paneHeader:right
    assert.deepEqual(
      resolveUnifiedCanopyDropTarget({
        source: "bar",
        canopy: DEFAULT_CANOPY_SETTINGS,
        pointer: { x: 300, y: 46.5 },
        zones,
      }),
      { kind: "zone", bar: "paneHeader", targetZone: "right", slotIndex: 3 },
    );

    // Horizontal edge slop (x=4, within 10px of x=10) picks upper vs lower row by y
    assert.deepEqual(
      resolveUnifiedCanopyDropTarget({
        source: "bar",
        canopy: DEFAULT_CANOPY_SETTINGS,
        pointer: { x: 4, y: 165 },
        zones,
      }),
      { kind: "zone", bar: "statusBar", targetZone: "left", slotIndex: 3 },
    );
    assert.deepEqual(
      resolveUnifiedCanopyDropTarget({
        source: "bar",
        canopy: DEFAULT_CANOPY_SETTINGS,
        pointer: { x: 576, y: 205 },
        zones,
      }),
      { kind: "zone", bar: "statusBar", targetZone: "right", slotIndex: 2 },
    );

    // Pointer outside horizontal slop returns null
    assert.equal(
      resolveUnifiedCanopyDropTarget({
        source: "bar",
        canopy: DEFAULT_CANOPY_SETTINGS,
        pointer: { x: 590, y: 46 },
        zones,
      }),
      null,
    );
  });

  it("orders right-aligned chip slots accurately across single-line and wrapped rows", () => {
    const { zones } = makeStackedZones();
    // Single-line right-aligned chips in paneHeader:right (ids: pane.model, pane.context, pane.status)
    const singleLineBounds = {
      "paneHeader:right:pane.model": { x: 220, y: 51, width: 90, height: 24 }, // center 265
      "paneHeader:right:pane.context": { x: 315, y: 51, width: 80, height: 24 }, // center 355
      "paneHeader:right:pane.status": { x: 400, y: 51, width: 90, height: 24 }, // center 445
    };

    assert.equal(
      resolveUnifiedCanopyDropTarget({
        source: "tray",
        canopy: DEFAULT_CANOPY_SETTINGS,
        pointer: { x: 180, y: 63 },
        zones,
        chipBounds: singleLineBounds,
      }).slotIndex,
      0,
    );
    assert.equal(
      resolveUnifiedCanopyDropTarget({
        source: "tray",
        canopy: DEFAULT_CANOPY_SETTINGS,
        pointer: { x: 312, y: 63 },
        zones,
        chipBounds: singleLineBounds,
      }).slotIndex,
      1,
    );
    assert.equal(
      resolveUnifiedCanopyDropTarget({
        source: "tray",
        canopy: DEFAULT_CANOPY_SETTINGS,
        pointer: { x: 398, y: 63 },
        zones,
        chipBounds: singleLineBounds,
      }).slotIndex,
      2,
    );
    assert.equal(
      resolveUnifiedCanopyDropTarget({
        source: "tray",
        canopy: DEFAULT_CANOPY_SETTINGS,
        pointer: { x: 470, y: 63 },
        zones,
        chipBounds: singleLineBounds,
      }).slotIndex,
      3,
    );

    // Wrapped 2-line right-aligned row: chip 0 & 1 on line 1, chip 2 on line 2
    const tallZones = {
      ...zones,
      "paneHeader:right": { x: 10, y: 47, width: 560, height: 60 },
    };
    const wrappedBounds = {
      "paneHeader:right:pane.model": { x: 260, y: 51, width: 110, height: 24 },
      "paneHeader:right:pane.context": { x: 375, y: 51, width: 115, height: 24 },
      "paneHeader:right:pane.status": { x: 390, y: 79, width: 100, height: 24 }, // center 440
    };

    // End of line 1 (above line 2) -> slot 2
    assert.equal(
      resolveUnifiedCanopyDropTarget({
        source: "tray",
        canopy: DEFAULT_CANOPY_SETTINGS,
        pointer: { x: 505, y: 63 },
        zones: tallZones,
        chipBounds: wrappedBounds,
      }).slotIndex,
      2,
    );
    // Line 2 left of chip 2 -> slot 2
    assert.equal(
      resolveUnifiedCanopyDropTarget({
        source: "tray",
        canopy: DEFAULT_CANOPY_SETTINGS,
        pointer: { x: 250, y: 90 },
        zones: tallZones,
        chipBounds: wrappedBounds,
      }).slotIndex,
      2,
    );
    // Line 2 right of chip 2 -> slot 3
    assert.equal(
      resolveUnifiedCanopyDropTarget({
        source: "tray",
        canopy: DEFAULT_CANOPY_SETTINGS,
        pointer: { x: 480, y: 90 },
        zones: tallZones,
        chipBounds: wrappedBounds,
      }).slotIndex,
      3,
    );
  });

  it("supports cross-bar drag between stacked Pane Bar and Bottom Bar plus terminal canvas remove", () => {
    const { zones, removeBounds } = makeStackedZones();
    const chipBounds = {
      "statusBar:right:global.agents": { x: 310, y: 195, width: 110, height: 24 },
      "statusBar:right:global.palette": { x: 425, y: 195, width: 65, height: 24 },
    };

    // Drag pane.context from stacked paneHeader:right down into stacked statusBar:right at slot 1
    const dropDown = resolveUnifiedCanopyDropTarget({
      source: "bar",
      canopy: DEFAULT_CANOPY_SETTINGS,
      pointer: { x: 420, y: 207 },
      zones,
      chipBounds,
      removeBounds,
    });
    assert.deepEqual(dropDown, {
      kind: "zone",
      bar: "statusBar",
      targetZone: "right",
      slotIndex: 1,
    });
    const afterDown = moveCanopyChipAcrossBars(DEFAULT_CANOPY_SETTINGS, {
      fromBar: "paneHeader",
      chipId: "pane.context",
      toBar: dropDown.bar,
      toZone: dropDown.targetZone,
      slotIndex: dropDown.slotIndex,
    });
    assert.deepEqual(afterDown.paneHeader.right, ["pane.model", "pane.status"]);
    assert.deepEqual(afterDown.statusBar.right, ["global.agents", "pane.context", "global.palette"]);

    // Drag tray chip into stacked paneHeader:left
    const dropTray = resolveUnifiedCanopyDropTarget({
      source: "tray",
      canopy: afterDown,
      pointer: { x: 400, y: 26 },
      zones,
      removeBounds,
    });
    assert.deepEqual(dropTray, {
      kind: "zone",
      bar: "paneHeader",
      targetZone: "left",
      slotIndex: 2,
    });
    const afterTray = placeCanopyChip(afterDown, {
      bar: dropTray.bar,
      zone: dropTray.targetZone,
      chipId: "pane.cost",
      slotIndex: dropTray.slotIndex,
    });
    assert.deepEqual(afterTray.paneHeader.left, ["pane.identity", "pane.branch", "pane.cost"]);

    // Drop placed chip onto terminal canvas between stacked bars -> remove; tray drag -> null
    assert.deepEqual(
      resolveUnifiedCanopyDropTarget({
        source: "bar",
        canopy: afterTray,
        pointer: { x: 280, y: 116 },
        zones,
        removeBounds,
      }),
      { kind: "remove" },
    );
    assert.equal(
      resolveUnifiedCanopyDropTarget({
        source: "tray",
        canopy: afterTray,
        pointer: { x: 280, y: 116 },
        zones,
        removeBounds,
      }),
      null,
    );
  });

  it("preserves backward-compatible splitX gap fallback for side-by-side horizontal zones", () => {
    const horizontalZones = {
      "paneHeader:left": { x: 10, y: 10, width: 240, height: 34 },
      "paneHeader:right": { x: 266, y: 10, width: 240, height: 34 },
    };

    // Gap is x=250..266, splitX=258
    assert.deepEqual(
      resolveUnifiedCanopyDropTarget({
        source: "bar",
        canopy: DEFAULT_CANOPY_SETTINGS,
        pointer: { x: 256, y: 25 },
        zones: horizontalZones,
      }),
      { kind: "zone", bar: "paneHeader", targetZone: "left", slotIndex: 2 },
    );
    assert.deepEqual(
      resolveUnifiedCanopyDropTarget({
        source: "bar",
        canopy: DEFAULT_CANOPY_SETTINGS,
        pointer: { x: 260, y: 25 },
        zones: horizontalZones,
      }),
      { kind: "zone", bar: "paneHeader", targetZone: "right", slotIndex: 3 },
    );
  });

  it("renders full-width stacked Left/Right rows with directional edge cues in settings-canopy.js <= 800 lines", () => {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const canopyPath = path.resolve(here, "..", "mods", "arbor-sidebar", "settings-canopy.js");
    const src = fs.readFileSync(canopyPath, "utf8");

    assert.equal(src.split("\n").length <= 800, true, "settings-canopy.js must stay <= 800 lines");
    assert.match(src, /v_flex\(\)\s*\n\s*\.id\("arbor-canopy-pane-preview"\)/);
    assert.match(src, /v_flex\(\)\s*\n\s*\.id\("arbor-canopy-status-preview"\)/);
    assert.match(src, /canopy-zone-badge-\$\{bar\}-\$\{zone\}/);
    assert.match(src, /canopy\.inspector\.zoneLeft/);
    assert.match(src, /canopy\.inspector\.zoneRight/);
    assert.match(src, /⇤/);
    assert.match(src, /⇥/);
    assert.match(src, /halfH/);
  });
});
