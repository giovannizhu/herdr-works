// Detector ↔ collector contract: every detector, wherever it is placed, keeps its data flowing.
// Catalog-driven on purpose: a new detector or a new placement is covered without a new test.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  CANOPY_ALL_CHIP_IDS,
  DETECTOR_COLLECTORS,
  chipIdsFedBy,
  chipPlacements,
  isAnyChipPlaced,
} from "../mods/arbor-pane/core/canopy-schema.js";
import { CANOPY_PROBE_FACTORIES } from "../mods/arbor-pane/core/canopy-telemetry.js";

// Every collector the table may name: the Telemetry Hub's probe adapters.
const KNOWN_COLLECTORS = new Set(Object.keys(CANOPY_PROBE_FACTORIES));

const SLOTS = [
  ["paneHeader", "left"],
  ["paneHeader", "right"],
  ["statusBar", "left"],
  ["statusBar", "right"],
];

function canopyWith(chipId, [surface, side], { paneReveal = "always", statusVisible = true } = {}) {
  const canopy = {
    paneHeader: { reveal: paneReveal, left: [], right: [] },
    statusBar: { visible: statusVisible, left: [], right: [] },
  };
  canopy[surface][side] = [chipId];
  return canopy;
}

function* placements() {
  for (const chipId of CANOPY_ALL_CHIP_IDS) {
    for (const slot of SLOTS) {
      for (const paneReveal of ["always", "hover", "hidden"]) {
        for (const statusVisible of [true, false]) {
          const surface = slot[0];
          const shown = surface === "paneHeader" ? paneReveal !== "hidden" : statusVisible;
          yield { chipId, slot, paneReveal, statusVisible, shown };
        }
      }
    }
  }
}

describe("detector -> collector table", () => {
  it("declares every detector exactly once, and only known collectors", () => {
    assert.deepEqual(Object.keys(DETECTOR_COLLECTORS).sort(), [...CANOPY_ALL_CHIP_IDS].sort());
    for (const [chipId, collectors] of Object.entries(DETECTOR_COLLECTORS)) {
      for (const c of collectors) {
        assert.ok(KNOWN_COLLECTORS.has(c), `${chipId} names unknown collector "${c}"`);
      }
    }
  });
});

describe("detector placement matrix", () => {
  it("reports a detector as placed exactly when its bar is visible", () => {
    for (const p of placements()) {
      const canopy = canopyWith(p.chipId, p.slot, p);
      assert.deepEqual(
        chipPlacements(canopy, p.chipId),
        p.shown ? [p.slot[0]] : [],
        JSON.stringify(p),
      );
    }
  });

  it("runs account usage for every quota detector on every visible slot", () => {
    const quotaChips = new Set(["pane.quota", "global.quota"]);
    assert.deepEqual(new Set(chipIdsFedBy("account-usage")), quotaChips);
    for (const p of placements()) {
      const canopy = canopyWith(p.chipId, p.slot, p);
      const demanded = isAnyChipPlaced(canopy, chipIdsFedBy("account-usage"));
      assert.equal(demanded, quotaChips.has(p.chipId) && p.shown, JSON.stringify(p));
    }
  });

  it("samples process metrics only when pane.proc is on a visible slot", () => {
    for (const p of placements()) {
      const canopy = canopyWith(p.chipId, p.slot, p);
      const demanded = isAnyChipPlaced(canopy, chipIdsFedBy("session-proc"));
      assert.equal(demanded, p.chipId === "pane.proc" && p.shown, JSON.stringify(p));
    }
  });
});
