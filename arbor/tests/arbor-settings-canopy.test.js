import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  CANOPY_DRAG_THRESHOLD_PX,
  CANOPY_TRAY_GROUPS,
  applyCanopyPreset,
  buildCanopyPreviewStrip,
  buildUnifiedDetectorTray,
  buildZoneChecklist,
  detectCanopyPreset,
  getChipMeta,
  getEligibleChipsForBar,
  hasExceededDragThreshold,
  moveCanopyChipAcrossBars,
  moveCanopyChipToSlot,
  moveCanopyChipToZone,
  normalizeBoundsForZoom,
  normalizePointForZoom,
  placeCanopyChip,
  removeCanopyChip,
  resolveCanopyDragDropTarget,
  resolveTrayQuickToggle,
  resolveUnifiedCanopyDropTarget,
  stepCanopyChip,
  toggleCanopyChip,
} from "../mods/arbor-status/core/canopy-composer.js";
import {
  CANOPY_ALL_CHIP_IDS,
  CANOPY_PANE_CHIP_IDS,
  CANOPY_PRESETS,
  CANOPY_STATUS_CHIP_IDS,
  DEFAULT_CANOPY_SETTINGS,
} from "../mods/arbor-sidebar/core/canopy-schema.js";
import { EN_LOCALE } from "../mods/arbor-sidebar/core/locales/en.js";
import {
  findStatusNode,
  findTabPaneNode,
  planCanopyLayoutMutations,
} from "../mods/arbor-sidebar/core/canopy-layout.js";
import { createCanopyComposerActions } from "../mods/arbor-status/core/canopy-composer-actions.js";
import { createCanopyStore } from "../mods/arbor-status/core/canopy-store.js";
import { ARBOR_DATA_SUBDIR, SHARED_KEYS } from "../mods/arbor-sidebar/core/storage.js";

describe("Canopy composer — chip catalog, checklist projection, toggling, and preview strips", () => {
  it("lists all 18 detectors for both bars, builds 3 plain-language tray groups, and resolves quick-toggle placement", () => {
    const paneChips = getEligibleChipsForBar("paneHeader");
    assert.deepEqual(
      paneChips.map((c) => c.id),
      [...CANOPY_PANE_CHIP_IDS],
    );
    assert.equal(paneChips.length, 18);

    const statusChips = getEligibleChipsForBar("statusBar");
    assert.deepEqual(
      statusChips.map((c) => c.id),
      [...CANOPY_STATUS_CHIP_IDS],
    );
    assert.equal(statusChips.length, 18);
    assert.equal(statusChips.some((c) => c.id === "global.disk"), true);
    assert.equal(statusChips.some((c) => c.id === "global.net"), true);
    assert.equal(statusChips.some((c) => c.id === "global.quota"), true);
    assert.equal(statusChips.some((c) => c.id === "global.disk_net"), false);
    assert.equal(statusChips.some((c) => c.id === "pane.identity"), true);
    assert.equal(statusChips.some((c) => c.id === "pane.status"), true);
    assert.equal(statusChips.some((c) => c.id === "pane.model"), true);
    assert.equal(statusChips.some((c) => c.id === "pane.quota"), true);
    assert.equal(statusChips.some((c) => c.id === "pane.folder"), true);

    assert.equal(getChipMeta("pane.identity").label, "Program & Title");
    assert.equal(getChipMeta("pane.quota").label, "Account Usage");
    assert.equal(getChipMeta("pane.quota").sample, "5h 12% · 7d 38%");
    assert.equal(getChipMeta("global.cpu_ram").label, "Machine CPU & RAM");
    assert.equal(getChipMeta("global.disk").label, "Machine Disk");
    assert.equal(getChipMeta("global.net").label, "Machine Net");
    assert.equal(getChipMeta("global.quota").label, "Account Usage Summary");
    assert.equal(getChipMeta("global.quota").sample, "Claude 0%·6% · Agy 4%·20%");
    assert.equal(getChipMeta("global.disk_net"), null);
    assert.equal(getChipMeta("unknown.chip"), null);

    // Unified 18-detector tray groups into 3 plain-language buckets with placement badges
    assert.equal(CANOPY_TRAY_GROUPS.length, 3);
    const tray = buildUnifiedDetectorTray(DEFAULT_CANOPY_SETTINGS, "en");
    assert.deepEqual(
      tray.map((g) => g.label),
      ["AGENT & SESSION", "GIT & FOLDER", "HOST & GLOBAL"],
    );
    const allTrayItems = tray.flatMap((g) => g.items);
    assert.equal(allTrayItems.length, CANOPY_ALL_CHIP_IDS.length);
    assert.equal(allTrayItems.find((i) => i.id === "pane.identity").placement, "pane");
    assert.equal(allTrayItems.find((i) => i.id === "global.host").placement, "status");
    assert.equal(allTrayItems.find((i) => i.id === "pane.cost").placement, null);

    // Quick-toggle places unplaced chip on defaultBar, single-bar chip on other bar ("both"), and both -> removes defaultBar
    assert.deepEqual(resolveTrayQuickToggle(DEFAULT_CANOPY_SETTINGS, "pane.cost"), {
      action: "place",
      bar: "paneHeader",
      zone: "right",
      chipId: "pane.cost",
    });
    assert.deepEqual(resolveTrayQuickToggle(DEFAULT_CANOPY_SETTINGS, "pane.identity"), {
      action: "place",
      bar: "statusBar",
      zone: "left",
      chipId: "pane.identity",
    });
    const onBoth = placeCanopyChip(DEFAULT_CANOPY_SETTINGS, {
      bar: "statusBar",
      zone: "left",
      chipId: "pane.identity",
    });
    const trayBoth = buildUnifiedDetectorTray(onBoth, "en").flatMap((g) => g.items);
    assert.equal(trayBoth.find((i) => i.id === "pane.identity").placement, "both");
    assert.deepEqual(resolveTrayQuickToggle(onBoth, "pane.identity"), {
      action: "remove",
      bar: "paneHeader",
      zone: null,
      chipId: "pane.identity",
    });

    // Checklist still partitions all 18 eligible chips cleanly across Left and Right
    const paneChecklist = buildZoneChecklist(DEFAULT_CANOPY_SETTINGS, "paneHeader");
    const paneAll = [...paneChecklist.left, ...paneChecklist.right];
    assert.equal(paneAll.length, 18);
    assert.equal(new Set(paneAll.map((r) => r.id)).size, 18);
    const paneQuotaRow = paneAll.find((r) => r.id === "pane.quota");
    assert.equal(paneQuotaRow.enabled, false);
    assert.equal(paneQuotaRow.zone, "right");
    assert.deepEqual(
      paneChecklist.left.filter((r) => r.enabled).map((r) => r.id),
      ["pane.identity", "pane.branch"],
    );
    assert.deepEqual(
      paneChecklist.right.filter((r) => r.enabled).map((r) => r.id),
      ["pane.model", "pane.context", "pane.status"],
    );

    const statusChecklist = buildZoneChecklist(DEFAULT_CANOPY_SETTINGS, "statusBar");
    const statusAll = [...statusChecklist.left, ...statusChecklist.right];
    assert.equal(statusAll.length, 18);
    assert.equal(new Set(statusAll.map((r) => r.id)).size, 18);
    const diskRow = statusAll.find((r) => r.id === "global.disk");
    const netRow = statusAll.find((r) => r.id === "global.net");
    const globalQuotaRow = statusAll.find((r) => r.id === "global.quota");
    const statusPaneQuotaRow = statusAll.find((r) => r.id === "pane.quota");
    assert.equal(diskRow.label, "Machine Disk");
    assert.equal(diskRow.enabled, false);
    assert.equal(diskRow.zone, "left");
    assert.equal(netRow.label, "Machine Net");
    assert.equal(netRow.enabled, false);
    assert.equal(netRow.zone, "left");
    assert.equal(globalQuotaRow.label, "Account Usage Summary");
    assert.equal(globalQuotaRow.enabled, false);
    assert.equal(globalQuotaRow.zone, "right");
    assert.equal(globalQuotaRow.focusedPane, false);
    assert.equal(statusPaneQuotaRow.label, "Account Usage");
    assert.equal(statusPaneQuotaRow.enabled, false);
    assert.equal(statusPaneQuotaRow.zone, "right");
    assert.equal(statusPaneQuotaRow.focusedPane, true);
    assert.equal(
      statusAll.find((r) => r.id === "pane.model").focusedPane,
      true,
      "focused-pane chips inside statusBar must be tagged focusedPane=true",
    );
    assert.equal(
      statusAll.find((r) => r.id === "global.host").focusedPane,
      false,
    );
  });

  it("toggles chips on/off per bar zone, supports cross-bar placement, rejects unknown chips, and updates preview strips", () => {
    // Uncheck pane.branch from paneHeader left
    const afterUncheck = toggleCanopyChip(DEFAULT_CANOPY_SETTINGS, {
      bar: "paneHeader",
      zone: "left",
      chipId: "pane.branch",
      enabled: false,
    });
    assert.deepEqual(afterUncheck.paneHeader.left, ["pane.identity"]);
    assert.deepEqual(afterUncheck.paneHeader.right, ["pane.model", "pane.context", "pane.status"]);

    // Check pane.turn_time into paneHeader right
    const afterCheck = toggleCanopyChip(afterUncheck, {
      bar: "paneHeader",
      zone: "right",
      chipId: "pane.turn_time",
      enabled: true,
    });
    assert.deepEqual(afterCheck.paneHeader.right, [
      "pane.model",
      "pane.context",
      "pane.status",
      "pane.turn_time",
    ]);

    // Focused-pane chips including pane.identity succeed in statusBar; unknown chip IDs are ignored
    const withFocusedModel = toggleCanopyChip(afterCheck, {
      bar: "statusBar",
      zone: "left",
      chipId: "pane.model",
      enabled: true,
    });
    assert.deepEqual(withFocusedModel.statusBar.left, [
      "global.host",
      "global.cpu_ram",
      "global.git_sync",
      "pane.model",
    ]);

    const withStatusIdentity = toggleCanopyChip(withFocusedModel, {
      bar: "statusBar",
      zone: "left",
      chipId: "pane.identity",
      enabled: true,
    });
    assert.equal(withStatusIdentity.statusBar.left.includes("pane.identity"), true);
    assert.equal(withStatusIdentity.paneHeader.left.includes("pane.identity"), true);

    const rejectedUnknown = toggleCanopyChip(withFocusedModel, {
      bar: "statusBar",
      zone: "left",
      chipId: "unknown.detector",
      enabled: true,
    });
    assert.deepEqual(rejectedUnknown, withFocusedModel);

    // Live miniature preview strips reflect exact configured order and metadata
    const panePreview = buildCanopyPreviewStrip(withFocusedModel, "paneHeader");
    assert.deepEqual(
      panePreview.left.map((c) => c.id),
      ["pane.identity"],
    );
    assert.deepEqual(
      panePreview.right.map((c) => c.id),
      ["pane.model", "pane.context", "pane.status", "pane.turn_time"],
    );
    assert.equal(panePreview.position, "top");
    assert.equal(panePreview.reveal, "always");

    const statusPreview = buildCanopyPreviewStrip(withFocusedModel, "statusBar");
    assert.deepEqual(
      statusPreview.left.map((c) => c.id),
      ["global.host", "global.cpu_ram", "global.git_sync", "pane.model"],
    );
    assert.equal(statusPreview.visible, true);

    // Independently toggle, reorder, and zone-move Machine Disk (global.disk) & Machine Net (global.net)
    const withDisk = toggleCanopyChip(DEFAULT_CANOPY_SETTINGS, {
      bar: "statusBar",
      zone: "left",
      chipId: "global.disk",
      enabled: true,
    });
    assert.deepEqual(withDisk.statusBar.left, [
      "global.host",
      "global.cpu_ram",
      "global.git_sync",
      "global.disk",
    ]);
    assert.equal(withDisk.statusBar.left.includes("global.net"), false);
    assert.equal(withDisk.statusBar.right.includes("global.net"), false);

    const withDiskAndNetRight = toggleCanopyChip(withDisk, {
      bar: "statusBar",
      zone: "right",
      chipId: "global.net",
      enabled: true,
    });
    const reorderedDisk = stepCanopyChip(withDiskAndNetRight, {
      bar: "statusBar",
      zone: "left",
      chipId: "global.disk",
      delta: -1,
    });
    assert.deepEqual(reorderedDisk.statusBar.left, [
      "global.host",
      "global.cpu_ram",
      "global.disk",
      "global.git_sync",
    ]);
    assert.deepEqual(reorderedDisk.statusBar.right, [
      "global.agents",
      "global.palette",
      "global.net",
    ]);

    const splitPreview = buildCanopyPreviewStrip(reorderedDisk, "statusBar");
    assert.equal(splitPreview.left.find((c) => c.id === "global.disk").text, "Disk 184G free");
    assert.equal(splitPreview.right.find((c) => c.id === "global.net").text, "↑12 ↓140 KB/s");

    // Toggle pane.quota in paneHeader and global.quota in statusBar -> preview strips reflect samples
    const withQuotaPane = toggleCanopyChip(DEFAULT_CANOPY_SETTINGS, {
      bar: "paneHeader",
      zone: "right",
      chipId: "pane.quota",
      enabled: true,
    });
    const withQuotaBoth = toggleCanopyChip(withQuotaPane, {
      bar: "statusBar",
      zone: "right",
      chipId: "global.quota",
      enabled: true,
    });
    const quotaPanePreview = buildCanopyPreviewStrip(withQuotaBoth, "paneHeader");
    assert.equal(quotaPanePreview.right.find((c) => c.id === "pane.quota").text, "5h 12% · 7d 38%");
    const quotaStatusPreview = buildCanopyPreviewStrip(withQuotaBoth, "statusBar");
    assert.equal(
      quotaStatusPreview.right.find((c) => c.id === "global.quota").text,
      "Claude 0%·6% · Agy 4%·20%",
    );
  });
});

describe("Canopy composer — intra-zone reorder, cross-zone movement, and zoom-normalized drag math", () => {
  it("reorders enabled chips within a zone via step buttons (↑ / ↓) and clamps at boundaries", () => {
    // Move pane.status (index 2) up to index 1, then index 0, then clamp at 0
    const up1 = stepCanopyChip(DEFAULT_CANOPY_SETTINGS, {
      bar: "paneHeader",
      zone: "right",
      chipId: "pane.status",
      delta: -1,
    });
    assert.deepEqual(up1.paneHeader.right, ["pane.model", "pane.status", "pane.context"]);

    const up2 = stepCanopyChip(up1, {
      bar: "paneHeader",
      zone: "right",
      chipId: "pane.status",
      delta: -1,
    });
    assert.deepEqual(up2.paneHeader.right, ["pane.status", "pane.model", "pane.context"]);

    const clampedTop = stepCanopyChip(up2, {
      bar: "paneHeader",
      zone: "right",
      chipId: "pane.status",
      delta: -1,
    });
    assert.deepEqual(clampedTop.paneHeader.right, ["pane.status", "pane.model", "pane.context"]);

    const down1 = stepCanopyChip(clampedTop, {
      bar: "paneHeader",
      zone: "right",
      chipId: "pane.status",
      delta: 1,
    });
    assert.deepEqual(down1.paneHeader.right, ["pane.model", "pane.status", "pane.context"]);
  });

  it("moves chips across Left <-> Right zones and inserts accurately at pre-removal drag slots", () => {
    // Cross-zone move button (⇄): pane.branch from Left -> Right (appends)
    const crossAppend = moveCanopyChipToZone(DEFAULT_CANOPY_SETTINGS, {
      bar: "paneHeader",
      chipId: "pane.branch",
      targetZone: "right",
    });
    assert.deepEqual(crossAppend.paneHeader.left, ["pane.identity"]);
    assert.deepEqual(crossAppend.paneHeader.right, [
      "pane.model",
      "pane.context",
      "pane.status",
      "pane.branch",
    ]);

    // Intra-zone drag downward: move index 0 ("pane.model") to slot 3 (after index 2 "pane.status")
    const dragDown = moveCanopyChipToSlot(DEFAULT_CANOPY_SETTINGS, {
      bar: "paneHeader",
      chipId: "pane.model",
      targetZone: "right",
      slotIndex: 3,
    });
    assert.deepEqual(dragDown.paneHeader.right, ["pane.context", "pane.status", "pane.model"]);

    // Intra-zone drag upward: move index 2 ("pane.status") to slot 0
    const dragUp = moveCanopyChipToSlot(DEFAULT_CANOPY_SETTINGS, {
      bar: "paneHeader",
      chipId: "pane.status",
      targetZone: "right",
      slotIndex: 0,
    });
    assert.deepEqual(dragUp.paneHeader.right, ["pane.status", "pane.model", "pane.context"]);

    // Cross-zone drag of a disabled focused-pane chip directly into statusBar Left at slot 1
    const dragDisabledIntoLeft = moveCanopyChipToSlot(DEFAULT_CANOPY_SETTINGS, {
      bar: "statusBar",
      chipId: "pane.context",
      targetZone: "left",
      slotIndex: 1,
    });
    assert.deepEqual(dragDisabledIntoLeft.statusBar.left, [
      "global.host",
      "pane.context",
      "global.cpu_ram",
      "global.git_sync",
    ]);
    assert.deepEqual(dragDisabledIntoLeft.statusBar.right, ["global.agents", "global.palette"]);
  });

  it("normalizes window-pixel pointer & bounds by settings().zoom and resolves intra-zone & cross-zone drop targets", () => {
    assert.equal(CANOPY_DRAG_THRESHOLD_PX, 4);
    assert.deepEqual(normalizePointForZoom({ x: 150, y: 300 }, 1.5), { x: 100, y: 200 });
    assert.deepEqual(
      normalizeBoundsForZoom({ x: 15, y: 30, width: 300, height: 150 }, 1.5),
      { x: 10, y: 20, width: 200, height: 100 },
    );
    assert.equal(hasExceededDragThreshold({ x: 10, y: 10 }, { x: 12, y: 13 }), false);
    assert.equal(hasExceededDragThreshold({ x: 10, y: 10 }, { x: 10, y: 14.1 }), true);

    // Simulated logical bounds at zoom 1.25 -> normalized rects
    const zoneBounds = {
      left: normalizeBoundsForZoom({ x: 20, y: 125, width: 300, height: 250 }, 1.25),
      right: normalizeBoundsForZoom({ x: 340, y: 125, width: 300, height: 250 }, 1.25),
    };
    // Right zone has 3 enabled rows at logical y = 110..138, 140..168, 170..198
    const rowBounds = {
      "paneHeader:left:pane.identity": { x: 16, y: 110, width: 240, height: 28 },
      "paneHeader:left:pane.branch": { x: 16, y: 140, width: 240, height: 28 },
      "paneHeader:right:pane.model": { x: 272, y: 110, width: 240, height: 28 },
      "paneHeader:right:pane.context": { x: 272, y: 140, width: 240, height: 28 },
      "paneHeader:right:pane.status": { x: 272, y: 170, width: 240, height: 28 },
    };

    // Pointer in Right zone above midpoint of row 1 (y=145 < midpoint 154) -> slot 1
    const dropMidRight = resolveCanopyDragDropTarget({
      bar: "paneHeader",
      canopy: DEFAULT_CANOPY_SETTINGS,
      pointer: { x: 350, y: 145 },
      zoneBounds,
      rowBounds,
    });
    assert.deepEqual(dropMidRight, { bar: "paneHeader", targetZone: "right", slotIndex: 1 });

    // Pointer dragged across into Left zone below last enabled row (y=190) -> slot 2
    const dropEndLeft = resolveCanopyDragDropTarget({
      bar: "paneHeader",
      canopy: DEFAULT_CANOPY_SETTINGS,
      pointer: { x: 100, y: 190 },
      zoneBounds,
      rowBounds,
    });
    assert.deepEqual(dropEndLeft, { bar: "paneHeader", targetZone: "left", slotIndex: 2 });

    // Pointer far outside composer section cancels drop (returns null)
    const dropOutside = resolveCanopyDragDropTarget({
      bar: "paneHeader",
      canopy: DEFAULT_CANOPY_SETTINGS,
      pointer: { x: 100, y: 500 },
      zoneBounds,
      rowBounds,
    });
    assert.equal(dropOutside, null);
  });

  it("moves chips directly across bars in 1 gesture, places chips on both bars, removes cleanly, applies presets, and resolves 4-zone + drop-to-remove hits", () => {
    // Cross-bar move: pane.model from paneHeader:right -> statusBar:left at slot 1
    const movedDown = moveCanopyChipAcrossBars(DEFAULT_CANOPY_SETTINGS, {
      fromBar: "paneHeader",
      chipId: "pane.model",
      toBar: "statusBar",
      toZone: "left",
      slotIndex: 1,
    });
    assert.deepEqual(movedDown.paneHeader.right, ["pane.context", "pane.status"]);
    assert.deepEqual(movedDown.statusBar.left, [
      "global.host",
      "pane.model",
      "global.cpu_ram",
      "global.git_sync",
    ]);

    // Cross-bar move upward: global.host from statusBar:left -> paneHeader:left (appends)
    const movedUp = moveCanopyChipAcrossBars(movedDown, {
      fromBar: "statusBar",
      chipId: "global.host",
      toBar: "paneHeader",
      toZone: "left",
    });
    assert.deepEqual(movedUp.statusBar.left, ["pane.model", "global.cpu_ram", "global.git_sync"]);
    assert.deepEqual(movedUp.paneHeader.left, ["pane.identity", "pane.branch", "global.host"]);

    // Place from tray allows the same detector on BOTH bars simultaneously, deduplicating within target bar
    const placedBoth = placeCanopyChip(DEFAULT_CANOPY_SETTINGS, {
      bar: "statusBar",
      zone: "right",
      chipId: "pane.identity",
      slotIndex: 0,
    });
    assert.deepEqual(placedBoth.paneHeader.left, ["pane.identity", "pane.branch"]);
    assert.deepEqual(placedBoth.statusBar.right, ["pane.identity", "global.agents", "global.palette"]);

    // Remove from one bar leaves the other bar untouched
    const removedStatus = removeCanopyChip(placedBoth, { bar: "statusBar", chipId: "pane.identity" });
    assert.deepEqual(removedStatus.paneHeader.left, ["pane.identity", "pane.branch"]);
    assert.deepEqual(removedStatus.statusBar.right, ["global.agents", "global.palette"]);

    // Presets apply cleanly while preserving paneHeader.position and system toggles
    assert.equal(detectCanopyPreset(DEFAULT_CANOPY_SETTINGS), "balanced");
    const customPos = {
      ...DEFAULT_CANOPY_SETTINGS,
      paneHeader: { ...DEFAULT_CANOPY_SETTINGS.paneHeader, position: "bottom" },
      system: { dockBadge: false, windowTitle: true },
    };
    const singleBar = applyCanopyPreset(customPos, "singleBar");
    assert.equal(singleBar.paneHeader.position, "bottom");
    assert.equal(singleBar.paneHeader.reveal, "hidden");
    assert.equal(singleBar.statusBar.visible, true);
    assert.deepEqual(singleBar.statusBar.left, CANOPY_PRESETS.singleBar.statusBar.left);
    assert.deepEqual(singleBar.system, { dockBadge: false, windowTitle: true });
    assert.equal(detectCanopyPreset(singleBar), "singleBar");
    const quiet = applyCanopyPreset(singleBar, "quiet");
    assert.equal(detectCanopyPreset(quiet), "quiet");
    assert.equal(detectCanopyPreset(movedDown), null);

    // Unified 4-zone + drop-to-remove hit testing (with horizontal chip slot resolution)
    const zones = {
      "paneHeader:left": { x: 10, y: 10, width: 240, height: 34 },
      "paneHeader:right": { x: 260, y: 10, width: 240, height: 34 },
      "statusBar:left": { x: 10, y: 120, width: 240, height: 34 },
      "statusBar:right": { x: 260, y: 120, width: 240, height: 34 },
    };
    const removeBounds = { x: 10, y: 50, width: 490, height: 64 };
    const chipBounds = {
      "statusBar:left:global.host": { x: 16, y: 125, width: 70, height: 24 },
      "statusBar:left:global.cpu_ram": { x: 92, y: 125, width: 80, height: 24 },
      "statusBar:left:global.git_sync": { x: 178, y: 125, width: 65, height: 24 },
    };

    // Dragging into statusBar:left between chip 0 (center x=51) and chip 1 (center x=132) -> slot 1
    assert.deepEqual(
      resolveUnifiedCanopyDropTarget({
        source: "bar",
        canopy: DEFAULT_CANOPY_SETTINGS,
        pointer: { x: 100, y: 135 },
        zones,
        chipBounds,
        removeBounds,
      }),
      { kind: "zone", bar: "statusBar", targetZone: "left", slotIndex: 1 },
    );

    // Dragging placed chip onto middle terminal canvas -> drop-to-remove
    assert.deepEqual(
      resolveCanopyDragDropTarget({
        source: "bar",
        canopy: DEFAULT_CANOPY_SETTINGS,
        pointer: { x: 200, y: 80 },
        zones,
        chipBounds,
        removeBounds,
      }),
      { kind: "remove" },
    );

    // Dragging from tray onto middle terminal canvas does NOT trigger remove
    assert.equal(
      resolveUnifiedCanopyDropTarget({
        source: "tray",
        canopy: DEFAULT_CANOPY_SETTINGS,
        pointer: { x: 200, y: 80 },
        zones,
        chipBounds,
        removeBounds,
      }),
      null,
    );
  });
});

function makeArborLayout({
  movable = false,
  header = {
    content: { mod: "arbor-pane" },
    program_background: true,
    height: 30,
    position: "top",
    reveal: "always",
  },
  statusHidden = false,
} = {}) {
  const pane = {
    gap: 8,
    corners: { radii: [10, 10, 10, 10], outside: "canvas" },
    background: "background",
    lone: true,
    focus_lone: false,
    veil: 0.18,
  };
  if (header !== null) pane.header = header;
  const statusNode = {
    id: "status",
    type: "block",
    size: { px: 28 },
    content: { mod: "arbor-status" },
  };
  if (statusHidden) statusNode.hidden = true;
  const root = {
    id: "root",
    type: "row",
    children: [
      {
        id: "work",
        type: "column",
        children: [
          { id: "tabs", type: "block", size: { px: 38 }, content: { mod: "arbor-dock" } },
          {
            id: "work-body",
            type: "row",
            children: [
              {
                id: "main",
                type: "block",
                content: { tab: "active", pane },
              },
            ],
          },
          statusNode,
        ],
      },
    ],
  };
  if (movable !== undefined) root.movable = movable;
  return root;
}

describe("Canopy pure layout mutator — diff-guarded layout.set and deduplicated layout.show / layout.hide", () => {
  it("dispatches zero commands when layout already matches Canopy settings", () => {
    const layout = makeArborLayout();
    assert.ok(findTabPaneNode(layout));
    assert.ok(findStatusNode(layout));
    assert.deepEqual(planCanopyLayoutMutations(layout, DEFAULT_CANOPY_SETTINGS), []);
    assert.deepEqual(planCanopyLayoutMutations(null, DEFAULT_CANOPY_SETTINGS), []);
  });

  it("updates pane.header position and reveal via diff-guarded layout.set, omits pane.header when Hidden, and restores arbor-pane cleanly", () => {
    const layout = makeArborLayout();

    // Switch to Bottom + On Hover
    const toBottomHover = planCanopyLayoutMutations(layout, {
      ...DEFAULT_CANOPY_SETTINGS,
      paneHeader: { ...DEFAULT_CANOPY_SETTINGS.paneHeader, position: "bottom", reveal: "hover" },
    });
    assert.equal(toBottomHover.length, 1);
    assert.equal(toBottomHover[0].cmd, "layout.set");
    const updatedLayout1 = toBottomHover[0].args.layout;
    assert.deepEqual(findTabPaneNode(updatedLayout1).content.pane.header, {
      content: { mod: "arbor-pane" },
      program_background: true,
      height: 30,
      position: "bottom",
      reveal: "hover",
    });
    // Original layout object was not mutated in place
    assert.equal(findTabPaneNode(layout).content.pane.header.position, "top");

    // Re-applying same config against updatedLayout1 produces zero commands
    assert.deepEqual(
      planCanopyLayoutMutations(updatedLayout1, {
        ...DEFAULT_CANOPY_SETTINGS,
        paneHeader: { ...DEFAULT_CANOPY_SETTINGS.paneHeader, position: "bottom", reveal: "hover" },
      }),
      [],
    );

    // Switching to Hidden removes pane.header AND sets root movable: true in one layout.set
    const toHidden = planCanopyLayoutMutations(updatedLayout1, {
      ...DEFAULT_CANOPY_SETTINGS,
      paneHeader: { ...DEFAULT_CANOPY_SETTINGS.paneHeader, position: "bottom", reveal: "hidden" },
    });
    assert.equal(toHidden.length, 1);
    assert.equal(toHidden[0].cmd, "layout.set");
    const hiddenLayout = toHidden[0].args.layout;
    assert.equal("header" in findTabPaneNode(hiddenLayout).content.pane, false);
    assert.equal(hiddenLayout.movable, true);

    // Changing position while Hidden stays silent (zero layout.set calls)
    assert.deepEqual(
      planCanopyLayoutMutations(hiddenLayout, {
        ...DEFAULT_CANOPY_SETTINGS,
        paneHeader: { ...DEFAULT_CANOPY_SETTINGS.paneHeader, position: "top", reveal: "hidden" },
      }),
      [],
    );

    // Re-enabling Always restores { content: { mod: "arbor-pane" }, height: 30, position: "top", reveal: "always" }
    // and enforces root movable: false so Herdr's native 6-dot grip stays disabled
    const restored = planCanopyLayoutMutations(hiddenLayout, {
      ...DEFAULT_CANOPY_SETTINGS,
      paneHeader: { ...DEFAULT_CANOPY_SETTINGS.paneHeader, position: "top", reveal: "always" },
    });
    assert.equal(restored.length, 1);
    assert.equal(restored[0].cmd, "layout.set");
    assert.equal(restored[0].args.layout.movable, false);
    assert.deepEqual(findTabPaneNode(restored[0].args.layout).content.pane.header, {
      content: { mod: "arbor-pane" },
      program_background: true,
      height: 30,
      position: "top",
      reveal: "always",
    });

    // Legacy running layout omitting root movable gets patched to movable: false via diff-guarded layout.set
    const legacyLayout = makeArborLayout();
    delete legacyLayout.movable;
    assert.equal("movable" in legacyLayout, false);
    const patchedLegacy = planCanopyLayoutMutations(legacyLayout, DEFAULT_CANOPY_SETTINGS);
    assert.equal(patchedLegacy.length, 1);
    assert.equal(patchedLegacy[0].cmd, "layout.set");
    assert.equal(patchedLegacy[0].args.layout.movable, false);
    assert.deepEqual(planCanopyLayoutMutations(patchedLegacy[0].args.layout, DEFAULT_CANOPY_SETTINGS), []);
  });

  it("deduplicates layout.show and layout.hide on status node strictly by current hidden state", async () => {
    const harness = makeComposerTestHarness(makeArborLayout({ statusHidden: false }));
    const store = createCanopyStore(harness.host, { root: {} });
    await store.hydrate();
    const runs = harness.runCalls;

    // Already visible -> 0 calls
    store.setStatusBarVisible(true);
    assert.deepEqual(runs, []);

    // Hide once -> exactly 1 layout.hide
    store.setStatusBarVisible(false);
    assert.deepEqual(runs, [{ cmd: "layout.hide", args: { id: "status" } }]);

    // Hide again while already hidden -> 0 extra calls
    store.setStatusBarVisible(false);
    assert.equal(runs.length, 1);

    // Show once -> exactly 1 layout.show
    store.setStatusBarVisible(true);
    assert.deepEqual(runs, [
      { cmd: "layout.hide", args: { id: "status" } },
      { cmd: "layout.show", args: { id: "status" } },
    ]);

    // Show again while already visible -> 0 extra calls
    store.setStatusBarVisible(true);
    assert.equal(runs.length, 2);
  });
});

function makeComposerTestHarness(initialLayout = makeArborLayout()) {
  const files = new Map();
  const sharedMap = new Map();
  const setSharedCalls = [];
  const runCalls = [];
  let currentLayout = initialLayout;

  const host = {
    appHome: () => "/fake/herdr-home",
    async mkdir() {},
    async readTextFile(path) {
      return files.has(path) ? files.get(path) : null;
    },
    async writeTextFile(path, text, expected) {
      const current = files.has(path) ? files.get(path) : null;
      if (current !== expected) throw new Error(`CAS mismatch for ${path}`);
      files.set(path, text);
      return null;
    },
    layout: () => currentLayout,
    run(cmd, args) {
      runCalls.push({ cmd, args });
      if (cmd === "layout.set" && args?.layout) {
        currentLayout = args.layout;
      } else if (cmd === "layout.hide" && args?.id === "status") {
        const node = findStatusNode(currentLayout);
        if (node) node.hidden = true;
      } else if (cmd === "layout.show" && args?.id === "status") {
        const node = findStatusNode(currentLayout);
        if (node) node.hidden = false;
      }
    },
    shared(key) {
      return sharedMap.get(key);
    },
    setShared(key, value) {
      setSharedCalls.push({ key, value });
      sharedMap.set(key, value);
    },
  };

  return {
    host,
    files,
    sharedMap,
    setSharedCalls,
    runCalls,
    getLayout: () => currentLayout,
  };
}

// The composer's edits go straight to the Canopy Store (ADR 0019): no Arbor controller in between.
async function makeComposer(harness) {
  const store = createCanopyStore(harness.host, { root: {} });
  await store.hydrate();
  return createCanopyComposerActions(store);
}

describe("Canopy composer actions — broadcast, persistence, layout sync, and Reset Canopy Defaults", () => {
  it("persists chip edits, focused-pane status bar routing, and broadcasts herdr-works.arbor.canopy without unnecessary layout commands", async () => {
    const harness = makeComposerTestHarness();
    const composer = await makeComposer(harness);
    const initialCanopyPublishes = harness.setSharedCalls.filter(
      (c) => c.key === SHARED_KEYS.CANOPY,
    ).length;

    // Toggle chip on, step reorder, and cross-zone move
    composer.toggleChip({ bar: "paneHeader", zone: "right", chipId: "pane.cost", enabled: true });
    composer.stepChip({ bar: "paneHeader", zone: "right", chipId: "pane.cost", delta: -1 });
    composer.moveChip({ bar: "paneHeader", chipId: "pane.branch", targetZone: "right" });

    // Route focused-pane chips including pane.identity into Status Bar, move across bars, and remove cleanly
    composer.toggleChip({ bar: "statusBar", zone: "left", chipId: "pane.model", enabled: true });
    composer.moveChip({
      bar: "statusBar",
      chipId: "pane.context",
      targetZone: "right",
      slotIndex: 0,
    });
    // Unknown chip ID in statusBar is rejected cleanly; unified pane.identity is allowed
    composer.toggleChip({ bar: "statusBar", zone: "left", chipId: "unknown.detector", enabled: true });
    composer.placeChip({ bar: "statusBar", zone: "left", chipId: "pane.identity" });
    composer.moveChipAcrossBars({
      fromBar: "paneHeader",
      chipId: "pane.cost",
      toBar: "statusBar",
      toZone: "right",
      slotIndex: 1,
    });
    composer.removeChip({ bar: "statusBar", chipId: "pane.cost" });

    const canopy = composer.get();
    assert.deepEqual(canopy.paneHeader.left, ["pane.identity"]);
    assert.deepEqual(canopy.paneHeader.right, [
      "pane.model",
      "pane.context",
      "pane.status",
      "pane.branch",
    ]);
    assert.deepEqual(canopy.statusBar.left, [
      "global.host",
      "global.cpu_ram",
      "global.git_sync",
      "pane.model",
      "pane.identity",
    ]);
    assert.deepEqual(canopy.statusBar.right, ["pane.context", "global.agents", "global.palette"]);

    // Chip-only mutations must NOT dispatch layout commands
    assert.equal(harness.runCalls.length, 0);
    assert.deepEqual(harness.sharedMap.get(SHARED_KEYS.CANOPY), canopy);
    assert.equal(
      harness.setSharedCalls.filter((c) => c.key === SHARED_KEYS.CANOPY).length > initialCanopyPublishes,
      true,
    );

    await composer.flush();
    // The Canopy Store owns its own file; Arbor Settings' file is never written
    const dir = `/fake/herdr-home/${ARBOR_DATA_SUBDIR}`;
    assert.deepEqual(JSON.parse(harness.files.get(`${dir}/canopy.json`)), canopy);
    assert.equal(harness.files.has(`${dir}/settings.json`), false);
  });

  it("applies pane header, status bar visibility, system toggles, and Reset Canopy Defaults with deduplicated layout mutations", async () => {
    const harness = makeComposerTestHarness();
    const composer = await makeComposer(harness);

    // Mutate pane header -> Bottom, Hidden
    composer.setPaneHeader({ position: "bottom" });
    composer.setPaneHeader({ reveal: "hidden" });
    // Redundant Hidden call produces 0 extra layout.set commands
    composer.setPaneHeader({ reveal: "hidden" });
    assert.equal(harness.runCalls.filter((r) => r.cmd === "layout.set").length, 2);
    assert.equal("header" in findTabPaneNode(harness.getLayout()).content.pane, false);

    // Hide status bar twice -> only 1 layout.hide
    composer.setStatusBarVisible(false);
    composer.setStatusBarVisible(false);
    assert.deepEqual(
      harness.runCalls.filter((r) => r.cmd === "layout.hide" || r.cmd === "layout.show"),
      [{ cmd: "layout.hide", args: { id: "status" } }],
    );

    // Toggle system integration options
    composer.setSystem({ dockBadge: false, windowTitle: false });
    assert.deepEqual(composer.get().system, {
      dockBadge: false,
      windowTitle: false,
    });

    // Reset Canopy Defaults -> restores settings, broadcasts herdr-works.arbor.canopy, restores header & status bar!
    const preResetRuns = harness.runCalls.length;
    composer.resetDefaults();
    assert.deepEqual(composer.get(), DEFAULT_CANOPY_SETTINGS);
    assert.deepEqual(harness.sharedMap.get(SHARED_KEYS.CANOPY), DEFAULT_CANOPY_SETTINGS);
    const resetRuns = harness.runCalls.slice(preResetRuns);
    assert.deepEqual(
      resetRuns.map((r) => r.cmd),
      ["layout.set", "layout.show"],
    );
    assert.deepEqual(findTabPaneNode(harness.getLayout()).content.pane.header, {
      content: { mod: "arbor-pane" },
      program_background: true,
      height: 30,
      position: "top",
      reveal: "always",
    });
    assert.equal(Boolean(findStatusNode(harness.getLayout()).hidden), false);

    // Apply Single Bottom Bar preset -> hides pane header via layout.set & places pane.identity in status bar
    composer.applyPreset("singleBar");
    assert.equal(composer.get().paneHeader.reveal, "hidden");
    assert.equal("header" in findTabPaneNode(harness.getLayout()).content.pane, false);
    assert.equal(composer.get().statusBar.left.includes("pane.identity"), true);

    // Apply Balanced preset -> restores pane header
    composer.applyPreset("balanced");
    assert.equal(composer.get().paneHeader.reveal, "always");
    assert.ok(findTabPaneNode(harness.getLayout()).content.pane.header);

    // Re-applying the preset the layout already matches dispatches zero commands
    const postResetRuns = harness.runCalls.length;
    composer.applyPreset("balanced");
    assert.equal(harness.runCalls.length, postResetRuns);
  });
});

describe("Arbor Settings shell & Bars & Detectors composer hygiene contracts (ADR 0019)", () => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const sidebarDir = path.resolve(here, "..", "mods", "arbor-sidebar");
  const statusDir = path.resolve(here, "..", "mods", "arbor-status");
  const read = (dir, file) => fs.readFileSync(path.join(dir, file), "utf8");
  const COMPOSER_FILES = ["settings-canopy.js", "composer-view.js", "core/canopy-composer.js", "core/canopy-composer-actions.js"];

  it("keeps the built-in tabs General and Shortcuts, with Esc handling and no Bars & Detectors tab", () => {
    const dialogSrc = read(sidebarDir, "settings-dialog.js");
    const shortcutsSrc = read(sidebarDir, "settings-shortcuts.js");
    assert.equal(dialogSrc.split("\n").length <= 800, true, "settings-dialog.js must stay <= 800 lines");
    assert.equal(shortcutsSrc.split("\n").length <= 800, true, "settings-shortcuts.js must stay <= 800 lines");

    assert.match(dialogSrc, /settings\.tab\.general/);
    assert.match(dialogSrc, /settings\.tab\.shortcuts/);
    assert.equal(dialogSrc.includes("settings.tab.bars"), false, "Bars & Detectors is arbor-status's extension tab");
    assert.equal(dialogSrc.includes("settings.tab.canopy"), false, "UI tab must retire internal Canopy label");
    assert.match(dialogSrc, /\.track_focus\(overlayState\.focusHandle\)/);
    assert.match(dialogSrc, /\.on_key_down\(/);
    assert.match(dialogSrc, /arbor-settings-esc-hint/);
    assert.match(dialogSrc, /settings\.section\.language/);
    assert.match(dialogSrc, /settings\.workspaces\.showInbox\.title/);
    assert.match(dialogSrc, /settings\.workspaces\.showDormant\.title/);
    assert.match(dialogSrc, /settings\.quickLaunch\.defaultAgent\.title/);
    assert.match(dialogSrc, /settings\.focusDock\.layout\.title/);
    assert.match(dialogSrc, /settings\.section\.archivedWorkspaces/);

    // Shortcuts 4-group 2-column reference
    assert.match(shortcutsSrc, /settings\.shortcuts\.group\.navigation/);
    assert.match(shortcutsSrc, /settings\.shortcuts\.group\.peek/);
    assert.match(shortcutsSrc, /settings\.shortcuts\.group\.sidebarPanes/);
    assert.match(shortcutsSrc, /settings\.shortcuts\.group\.dialogs/);
  });

  it("leaves the sidebar no composer view, composer model, or Canopy composer actions", () => {
    for (const file of COMPOSER_FILES) {
      assert.equal(fs.existsSync(path.join(sidebarDir, file)), false, `arbor-sidebar/${file} moved to arbor-status`);
    }
    const sidebarSources = fs
      .readdirSync(sidebarDir, { recursive: true })
      .filter((f) => f.endsWith(".js"))
      .map((f) => [f, read(sidebarDir, f)]);
    for (const [file, src] of sidebarSources) {
      assert.doesNotMatch(src, /from\s+["'][^"']*(settings-canopy|canopy-composer)(-actions)?\.js["']/, `${file} imports the composer`);
      assert.doesNotMatch(src, /renderCanopyTabBody|renderCanopyFooter|handleCanopyWindowMouse/, `${file} renders the composer`);
    }
    const controllerSrc = read(sidebarDir, "core/controller.js");
    for (const action of [
      "updateCanopySettings",
      "toggleCanopyChip",
      "stepCanopyChip",
      "moveCanopyChip",
      "placeCanopyChip",
      "removeCanopyChip",
      "applyCanopyPreset",
      "setCanopyPaneHeader",
      "setCanopyStatusBarVisible",
      "setCanopySystem",
      "resetCanopyDefaults",
    ]) {
      assert.equal(controllerSrc.includes(action), false, `controller keeps ${action}`);
    }
  });

  it("homes the composer in arbor-status within the view cap, wired to the Canopy Store and a guarded Reset", () => {
    const canopySrc = read(statusDir, "settings-canopy.js");
    const mountSrc = read(statusDir, "composer-view.js");
    assert.equal(canopySrc.split("\n").length <= 800, true, "settings-canopy.js must stay <= 800 lines");
    assert.equal(mountSrc.split("\n").length <= 800, true, "composer-view.js must stay <= 800 lines");
    assert.equal(/\bcontroller\b/.test(canopySrc + mountSrc), false, "the composer talks only to the Canopy Store");
    assert.match(mountSrc, /createCanopyComposerActions\(store\)/);

    // Unified single-canvas studio (NO Pane/Status tabs!), presets, 4 live zones, inspector, tray, Claude icon, guarded Reset?
    assert.match(canopySrc, /arbor-canopy-terminal-frame/);
    assert.match(canopySrc, /arbor-canopy-remove-zone/);
    assert.match(canopySrc, /arbor-canopy-inspector/);
    assert.match(canopySrc, /arbor-canopy-tray/);
    assert.match(canopySrc, /icons\/claude\.svg/);
    assert.equal(canopySrc.includes("terminal.svg"), false, "pane.identity preview must use icons/claude.svg");
    assert.match(canopySrc, /resetGuard\?\.step\(RESET_TARGET,/);
    assert.match(canopySrc, /alwaysGuardedTarget\("canopy-reset"\)/);
    assert.match(canopySrc, /canopy\.footer\.confirmReset/);
    assert.match(canopySrc, /canopy\.option\.onHover/);
    assert.match(canopySrc, /canopy\.system\.dockBadge\.shortTitle/);
    assert.match(canopySrc, /canopy\.system\.windowTitle\.shortTitle/);
    assert.match(mountSrc, /createConfirmGuard\(viewGuardPorts\(cx\)\)/);
  });

  it("resolves every composer locale key in en, and in all 8 catalogs with matching placeholders", async () => {
    const { LOCALE_CATALOGS } = await import("../mods/arbor-status/core/i18n.js");
    const enKeys = new Set(Object.keys(EN_LOCALE));
    const used = new Set();
    const missing = [];
    for (const file of COMPOSER_FILES) {
      const src = read(statusDir, file);
      for (const m of src.matchAll(/\b(?:tr(?:\.t)?\s*\(\s*|t\s*\([^,]+,\s*)["']([a-z][a-z0-9_.-]+)["']/g)) {
        used.add(m[1]);
        if (!enKeys.has(m[1])) missing.push(`${file}: ${m[1]}`);
      }
      for (const m of src.matchAll(/["'](canopy\.chip\.[a-z0-9_.-]+)["']/g)) {
        used.add(m[1]);
        if (!enKeys.has(m[1])) missing.push(`${file}: ${m[1]}`);
      }
      for (const m of src.matchAll(/\btr\.count\s*\(\s*["']([a-z][a-z0-9_.-]+)["']/g)) {
        for (const k of [`${m[1]}.one`, `${m[1]}.other`]) {
          used.add(k);
          if (!enKeys.has(k)) missing.push(`${file}: ${k}`);
        }
      }
    }
    assert.ok(used.size >= 30, `expected >= 30 composer keys, found ${used.size}`);
    assert.deepEqual(missing, [], `missing EN_LOCALE keys:\n${missing.join("\n")}`);

    const placeholders = (text) => [...String(text).matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
    assert.equal(Object.keys(LOCALE_CATALOGS).length, 8);
    for (const [code, catalog] of Object.entries(LOCALE_CATALOGS)) {
      for (const key of used) {
        if (!enKeys.has(key)) continue;
        assert.equal(typeof catalog[key], "string", `${code} lacks ${key}`);
        assert.deepEqual(placeholders(catalog[key]), placeholders(EN_LOCALE[key]), `${code} ${key} placeholders`);
      }
    }
  });
});
