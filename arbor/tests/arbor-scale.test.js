// Shared visual scale: one type, radius, spacing, disabled-ink and ready-ink
// scale, copied byte-for-byte into every Arbor mod's `core/scale.js`.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { RADIUS, SPACE, TYPE, disabledInk, readyInk } from "../mods/arbor-sidebar/core/scale.js";

const arborDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const MODS = ["arbor-sidebar", "arbor-dock", "arbor-status", "arbor-toast", "arbor-pane"];

// Herdr built-in theme surfaces (graphite = dark, paper = light).
const DARK = { chrome: "#1b1c1f", background: "#151618", dim: "#6b6f76", muted: "#9aa0a8" };
const LIGHT = { chrome: "#f4f2ee", background: "#fbfaf7", dim: "#8a8780", muted: "#5f5c56" };

describe("readyInk (ready/connected green)", () => {
  it("reproduces today's light-theme green on a light surface", () => {
    assert.equal(readyInk(LIGHT), "#26864e");
  });

  it("reproduces today's dark-theme green on a dark surface", () => {
    assert.equal(readyInk(DARK), "#3fae6a");
  });

  it("lets an explicit surface decide light versus dark over the theme's own surface", () => {
    assert.equal(readyInk(DARK, LIGHT.background), "#26864e", "light pane surface inside a dark theme");
    assert.equal(readyInk(LIGHT, DARK.background), "#3fae6a", "dark popover inside a light theme");
    assert.equal(readyInk(LIGHT, null), "#26864e", "no surface falls back to the theme");
    assert.equal(readyInk(DARK, undefined), "#3fae6a", "no surface falls back to the theme");
  });

  it("falls back to the dark green when the theme carries no readable surface", () => {
    assert.equal(readyInk({}), "#3fae6a");
    assert.equal(readyInk(undefined), "#3fae6a");
  });
});

describe("disabledInk (the one disabled-text color)", () => {
  it("is the dim token at about half strength in a dark theme", () => {
    assert.equal(disabledInk(DARK), "#6b6f7688");
  });

  it("is the dim token at about half strength in a light theme", () => {
    assert.equal(disabledInk(LIGHT), "#8a878088");
  });

  it("fades a translucent dim token from its own alpha", () => {
    assert.equal(disabledInk({ ...DARK, dim: "#ffffff80" }), "#ffffff44");
  });
});

describe("scale steps (spec values)", () => {
  it("has four named type steps, none below 10.5px", () => {
    assert.deepEqual({ ...TYPE }, { xs: 10.5, sm: 11.5, md: 12.5, lg: 14 });
  });

  it("has three radius steps plus a full pill", () => {
    assert.deepEqual({ ...RADIUS, pill: undefined }, { sm: 4, md: 6, lg: 8, pill: undefined });
    assert.ok(RADIUS.pill >= 999, "pill must round any Arbor control fully");
  });

  it("has spacing steps on a 2px grid", () => {
    assert.deepEqual(Object.values(SPACE), [2, 4, 6, 8, 12, 16]);
    assert.deepEqual(Object.keys(SPACE), ["s1", "s2", "s3", "s4", "s6", "s8"]);
  });

  it("is frozen so no mod can nudge a step at runtime", () => {
    for (const steps of [TYPE, RADIUS, SPACE]) assert.ok(Object.isFrozen(steps));
  });
});

describe("scale module parity", () => {
  it("is one byte-identical core/scale.js in every Arbor mod", () => {
    const read = (mod) => fs.readFileSync(path.join(arborDir, "mods", mod, "core", "scale.js"));
    const sidebar = read("arbor-sidebar");
    for (const mod of MODS.slice(1)) {
      assert.ok(sidebar.equals(read(mod)), `${mod}/core/scale.js differs from arbor-sidebar/core/scale.js`);
    }
  });
});

// Where the shared inks must actually be used (the hygiene scan only proves the old colors are
// gone). Surfaces that need a specific backdrop pass it as `{ chrome: surface }`.
describe("readyInk / disabledInk wiring", () => {
  const WIRING = [
    ["arbor-sidebar/sidebar-tree.js", /readyInk\(t\)/, "connected-host green"],
    ["arbor-sidebar/narrow-rail.js", /readyInk\(t\)/, "Narrow Rail connected-host green"],
    ["arbor-pane/pane-chips.js", /readyInk\(t,\s*surfaceHex/, "host chip green on the pane header surface"],
    ["arbor-status/core/machine-summary.js", /readyInk\(/, "machine summary green"],
    ["arbor-pane/main.js", /disabledInk\(t\)/, "disabled drop-zone text"],
    ["arbor-dock/nav-view.js", /\.when\(!enabled,\s*\(el\)\s*=>\s*el\.text_color\(disabledInk\(t\)\)\)/, "disabled nav control"],
    ["arbor-dock/drop-preview.js", /tile\.disabled,[^\n]*text_color\(disabledInk\(theme\)\)/, "disabled drop tile"],
  ];
  for (const [rel, pattern, what] of WIRING) {
    it(`${rel} colours its ${what} through the shared ink`, () => {
      const src = fs.readFileSync(path.join(arborDir, "mods", rel), "utf8");
      assert.match(src, pattern);
      assert.match(src, /from "\.\.?\/(?:core\/)?scale\.js"/);
    });
  }
});
