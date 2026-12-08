// Arbor v2 — fading a theme color must respect the alpha the token already carries.
// Live finding: Herdr's built-in themes ship translucent tokens (graphite `border`
// is `#ffffff18`, paper `border` is `#00000017`, `hover`/`selected` likewise). Replacing the
// alpha byte turned "a fainter border" into a 50% white outline on the Narrow Rail.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { hexAlpha } from "../mods/arbor-sidebar/core/color.js";

const arborDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MODS = ["arbor-sidebar", "arbor-dock", "arbor-toast", "arbor-pane", "arbor-status"];

describe("hexAlpha (theme token fading)", () => {
  it("scales a translucent token's own alpha instead of replacing it", () => {
    // graphite border #ffffff18 (24/255) at 50% -> 12/255
    assert.equal(hexAlpha("#ffffff18", "80"), "#ffffff0c");
    // paper border #00000017 (23/255) at 60% -> 14/255
    assert.equal(hexAlpha("#00000017", "99"), "#0000000e");
  });

  it("applies the alpha byte to opaque colors (unchanged behavior)", () => {
    assert.equal(hexAlpha("#25272b", "80"), "#25272b80");
    assert.equal(hexAlpha("#F0705F", "1f"), "#F0705F1f");
    assert.equal(hexAlpha("#25272bff", "55"), "#25272b55");
  });

  it("expands short hex and passes through anything that is not a hex color", () => {
    assert.equal(hexAlpha("#fff", "80"), "#ffffff80");
    assert.equal(hexAlpha("#0008", "80"), "#00000044");
    assert.equal(hexAlpha("transparent", "80"), "transparent");
    assert.equal(hexAlpha(undefined, "80"), undefined);
  });

  it("is one byte-identical module shared by every Arbor mod, with no private copies left", () => {
    const read = (mod) => fs.readFileSync(path.join(arborDir, "mods", mod, "core", "color.js"));
    const sidebar = read("arbor-sidebar");
    for (const mod of MODS.slice(1)) assert.ok(sidebar.equals(read(mod)), `${mod}/core/color.js differs`);

    const offenders = [];
    for (const mod of MODS) {
      const walk = (dir) => {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
          const p = path.join(dir, entry.name);
          if (entry.isDirectory()) walk(p);
          else if (entry.name.endsWith(".js") && !p.endsWith(path.join("core", "color.js"))) {
            if (/function hexAlpha\s*\(/.test(fs.readFileSync(p, "utf8"))) offenders.push(path.relative(arborDir, p));
          }
        }
      };
      walk(path.join(arborDir, "mods", mod));
    }
    assert.deepEqual(offenders, []);
  });
});

describe("Narrow Rail Dormant count button label", () => {
  it("keeps 'N dormant ›' for single digits and drops the chevron from 10 up so the label fits the 60px button", async () => {
    const { railDormantButton } = await import("../mods/arbor-sidebar/core/rail.js");
    assert.deepEqual(railDormantButton(3, false), { text: "3 dormant", chevron: true });
    assert.deepEqual(railDormantButton(10, false), { text: "10 dormant", chevron: false });
    assert.deepEqual(railDormantButton(12, true), { text: "12", chevron: false });
    assert.equal(railDormantButton(0, false), null);
  });
});
