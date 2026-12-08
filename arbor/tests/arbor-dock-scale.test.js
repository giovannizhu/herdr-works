// arbor-dock on the shared visual scale: the Focus Dock's data-driven tab specs sit
// on scale steps, and layout-contract geometry (dock heights, ADR 0013 22x22 trailing slot, Multi-Row
// pack widths, square accent swatches) survives the snapping. Literal-free builder calls are
// enforced kit-wide by arbor-scale-hygiene.test.js; ink wiring by arbor-scale.test.js.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PILL_CAPSULE_SPECS, resolveDockPillVisuals } from "../mods/arbor-dock/core/dock-controller.js";
import { DOCK_DIVIDER_METRICS, estimateTabPackWidth } from "../mods/arbor-dock/core/dock-layout.js";
import { ACCENT_SWATCH_RADIUS } from "../mods/arbor-dock/core/accent.js";
import { RADIUS, SPACE, TYPE } from "../mods/arbor-dock/core/scale.js";

const dockDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "mods", "arbor-dock");

function read(rel) {
  return fs.readFileSync(path.join(dockDir, rel), "utf8");
}


const TYPE_STEPS = Object.values(TYPE);
const SPACE_STEPS = Object.values(SPACE);
const RADIUS_STEPS = [0, ...Object.values(RADIUS)];

describe("arbor-dock shared visual scale", () => {
  it("renders Focus Dock tab text, padding and gap on scale steps", () => {
    for (const [zone, spec] of Object.entries(PILL_CAPSULE_SPECS)) {
      assert.ok(TYPE_STEPS.includes(spec.textSize), `${zone}.textSize ${spec.textSize}`);
      for (const key of ["padLeft", "padRight", "gap"]) {
        assert.ok(SPACE_STEPS.includes(spec[key]), `${zone}.${key} ${spec[key]}`);
      }
      assert.ok(RADIUS_STEPS.includes(spec.radius), `${zone}.radius ${spec.radius}`);
    }
  });

  it("keeps the reserved 22px trailing slot and the 63px tab chrome the pack estimate assumes", () => {
    for (const spec of Object.values(PILL_CAPSULE_SPECS)) {
      assert.equal(spec.trailingSlotPx, 22);
      // pl + leading icon (14) + gap + trailing ml (2) + slot + pr + right hairline (1)
      assert.equal(spec.padLeft + 14 + spec.gap + 2 + spec.trailingSlotPx + spec.padRight + 1, 63);
    }
  });

  it("keeps estimated tab pack widths (and so Multi-Row packing) unchanged", () => {
    const wide = { maxWidth: 1000 };
    assert.equal(estimateTabPackWidth({ kind: "session", label: "abcdefghijklmnop" }, wide), 178);
    assert.equal(estimateTabPackWidth({ kind: "session", label: "abcdefghijklmnop", paneCount: 3 }, wide), 210);
  });

  it("rounds the dock divider and tab rails on radius steps", () => {
    assert.equal(DOCK_DIVIDER_METRICS.radius, RADIUS.pill);
    const theme = { chrome: "#1b1c1f", background: "#151618", accent: "#5b8cff" };
    const pill = { id: "p", kind: "session", accentKey: "blue" };
    for (const hovered of [false, true]) {
      const v = resolveDockPillVisuals(pill, theme, { hovered });
      assert.ok(RADIUS_STEPS.includes(v.barTopRadiusPx), `barTopRadiusPx ${v.barTopRadiusPx}`);
    }
  });

  it("keeps every Workspace Accent swatch a square, apart from round status dots (ADR 0003)", () => {
    assert.equal(ACCENT_SWATCH_RADIUS, 2);
    const swatch = /\.size\((\d+)\)\s*\.rounded\(([^)]+)\)\s*\.flex_none\(\)\s*\.bg\(resolveAccentHex\(/g;
    let count = 0;
    for (const file of ["pill-view.js", "nav-view.js", "mru-view.js"]) {
      for (const [, , radius] of read(file).matchAll(swatch)) {
        assert.equal(radius, "ACCENT_SWATCH_RADIUS", `${file} swatch radius ${radius}`);
        count += 1;
      }
    }
    assert.equal(count, 3, "dock swatch, history-row swatch and MRU swatch");
  });
});
