// Canopy Store readers (ADR 0019): the store is mirrored into every Canopy reader, and each one
// hydrates its own copy in its check-safe live runtime start, so a pane header renders its
// configured chips even when the Status Bar never ran.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { createArborController } from "../mods/arbor-sidebar/core/controller.js";

describe("Canopy Store — every reader hydrates its own copy", () => {
  const READERS = ["arbor-sidebar", "arbor-pane", "arbor-status"];
  const modsDir = new URL("../mods/", import.meta.url);

  it("is declared as one mirror group across its three reader mods", () => {
    const mirrors = JSON.parse(readFileSync(new URL("../mirrors.json", import.meta.url), "utf8"));
    const groups = (Array.isArray(mirrors) ? mirrors : mirrors.groups ?? []).filter(
      (g) => g.file === "core/canopy-store.js",
    );
    assert.equal(groups.length, 1);
    assert.deepEqual([...groups[0].mods].sort(), [...READERS].sort());
    const copies = READERS.map((mod) => readFileSync(new URL(`${mod}/core/canopy-store.js`, modsDir), "utf8"));
    assert.equal(new Set(copies).size, 1);
  });

  for (const mod of READERS) {
    it(`${mod} hydrates the store inside its check-safe live runtime start`, () => {
      const src = readFileSync(new URL(`${mod}/main.js`, modsDir), "utf8");
      const start = src.indexOf("\n  startLiveRuntime(cx) {");
      assert.ok(start >= 0, "startLiveRuntime(cx) exists");
      const body = src.slice(start, src.indexOf("\n  }\n", start));
      assert.match(body, /herdr\.checking\?\.\(\) \|\| !herdr\.window\(\)/);
      assert.match(body, /canopy(Store)?\.hydrate(InTask)?\(/);
      assert.ok(body.indexOf("checking") < body.search(/canopy(Store)?\.hydrate(InTask)?\(/));
    });
  }

  for (const mod of ["arbor-pane", "arbor-status"]) {
    it(`${mod} renders its chips from the store, not from a direct shared read`, () => {
      const src = readFileSync(new URL(`${mod}/main.js`, modsDir), "utf8");
      const render = src.slice(src.indexOf("\n  render(cx) {"));
      assert.match(render, /this\.canopyStore\.get\(\)/);
      assert.doesNotMatch(src, /shared\(\s*CANOPY_SHARED_KEY/);
    });
  }

  it("hands each drag runtime its mod's store copy for the pane header reveal", () => {
    const sidebar = readFileSync(new URL("arbor-sidebar/sidebar-drag.js", modsDir), "utf8");
    const pane = readFileSync(new URL("arbor-pane/main.js", modsDir), "utf8");
    assert.match(sidebar, /createDragRuntime\(\{ region: "sidebar", herdr, canopy: view\.controller\?\.canopy/);
    assert.match(pane, /createDragRuntime\(\{ region: "pane", herdr, canopy: this\.canopyStore \}\)/);
    const paneDrag = readFileSync(new URL("arbor-sidebar/core/pane-drag.js", modsDir), "utf8");
    assert.doesNotMatch(paneDrag, /herdr-works\.arbor\.canopy/);
  });
});

describe("Canopy Store — the composer is the only writer", () => {
  const modsDir = new URL("../mods/", import.meta.url);
  const WRITE_METHODS = ["update", "setPaneHeader", "setStatusBarVisible", "setSystem", "applyPreset", "resetDefaults"];
  // arbor-status's composer code: the Bars & Detectors body and dialog, and its actions.
  const COMPOSER_FILES = new Set([
    "arbor-status/settings-canopy.js",
    "arbor-status/composer-view.js",
    "arbor-status/core/canopy-composer-actions.js",
  ]);

  it("hands sidebar views a read-only Canopy Store: hydrate, read, and reconcile only", () => {
    const controller = createArborController({});
    assert.deepEqual(Object.keys(controller.canopy).sort(), ["get", "hydrate", "reconcileLayout"]);
  });

  it("calls the store's write methods only from arbor-status composer code", () => {
    const writeCall = new RegExp(`\\b(\\w*canopy\\w*|store)\\??\\.(${WRITE_METHODS.join("|")})\\s*\\(`, "gi");
    const offenders = [];
    for (const mod of readdirSync(modsDir)) {
      const files = readdirSync(new URL(`${mod}/`, modsDir), { recursive: true }).filter((f) => f.endsWith(".js"));
      for (const file of files) {
        const rel = `${mod}/${file}`;
        if (COMPOSER_FILES.has(rel) || file === "core/canopy-store.js") continue;
        const src = readFileSync(new URL(rel, modsDir), "utf8");
        for (const match of src.matchAll(writeCall)) offenders.push(`${rel}: ${match[0]}`);
      }
    }
    assert.deepEqual(offenders, []);

    // The composer code does write through it, so the scan above would catch a stray writer.
    const actions = readFileSync(new URL("arbor-status/core/canopy-composer-actions.js", modsDir), "utf8");
    assert.ok([...actions.matchAll(writeCall)].length >= WRITE_METHODS.length);
  });
});
