// A Herdr user who runs Canopy without the Arbor sidebar still reaches the Bars & Detectors
// composer: a dialog overlay, a palette entry, and a gear on the status bar (ADR 0019).

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

import { resolveStatusRole, shouldShowComposerGear } from "../mods/arbor-status/core/status-role.js";
import { LOCALE_CATALOGS, createTranslator } from "../mods/arbor-status/core/i18n.js";

const statusBlock = { id: "status", type: "block", size: { px: 28 }, content: { mod: "arbor-status" } };

// A shipped-style layout with its own sidebar mod and the Canopy status block added as `id: "status"`.
function makeStandaloneLayout() {
  return {
    id: "root",
    type: "row",
    children: [
      {
        id: "sidebar",
        type: "column",
        children: [{ id: "spaces", type: "block", content: { mod: "sheet-side", props: { part: "spaces" } } }],
      },
      {
        id: "work",
        type: "column",
        children: [
          { id: "tabs", type: "block", content: { mod: "sheet-tabs" } },
          { id: "main", type: "block", content: { tab: "active", pane: { header: { content: { mod: "arbor-pane" } } } } },
          statusBlock,
        ],
      },
    ],
  };
}

// The Arbor layout's shape: arbor-sidebar in the sidebar column, arbor-status at the bottom.
function makeArborLayout() {
  return {
    id: "root",
    type: "row",
    children: [
      {
        id: "sidebar",
        type: "column",
        children: [{ id: "arbor-sidebar", type: "block", window_drag: true, content: { mod: "arbor-sidebar" } }],
      },
      {
        id: "work",
        type: "column",
        floating: [{ id: "arbor-toast-host", content: { mod: "arbor-toast", props: { mode: "host" } } }],
        children: [{ id: "main", type: "block", content: { tab: "active" } }, statusBlock],
      },
    ],
  };
}

describe("the status bar's composer gear", () => {
  it("shows when the layout mounts no arbor-sidebar", () => {
    assert.equal(shouldShowComposerGear(makeStandaloneLayout()), true);
  });

  it("hides in the Arbor layout, whose sidebar already opens Arbor Settings", () => {
    assert.equal(shouldShowComposerGear(makeArborLayout()), false);
  });

  it("hides while the layout is unknown, so Arbor's own bar never flashes a gear", () => {
    assert.equal(shouldShowComposerGear(null), false);
    assert.equal(shouldShowComposerGear(undefined), false);
    assert.equal(shouldShowComposerGear("loading"), false);
  });

  it("finds arbor-sidebar wherever the layout mounts it: a stack child or a floating block", () => {
    const inStack = makeStandaloneLayout();
    inStack.children[0].children.push({
      id: "left-stack",
      type: "stack",
      children: [{ id: "other", type: "block", content: { mod: "arbor-sidebar" } }],
    });
    assert.equal(shouldShowComposerGear(inStack), false);

    const floating = makeStandaloneLayout();
    floating.children[1].floating = [{ id: "f", content: { mod: "arbor-sidebar" } }];
    assert.equal(shouldShowComposerGear(floating), false);
  });
});

describe("the composer dialog role", () => {
  it("is the dialog when mod.open shows arbor-status as an overlay", () => {
    assert.equal(resolveStatusRole({ overlay: "ov-3" }), "dialog");
    assert.equal(resolveStatusRole({}, { overlay: "ov-3" }), "dialog");
  });

  it("keeps the embedded composer and the status popups, which are overlays too", () => {
    assert.equal(resolveStatusRole({ embedded: true, overlayMode: "arbor-settings-tab", overlay: "ov-1" }), "composer");
    assert.equal(resolveStatusRole({ overlayMode: "machine-summary", overlay: "ov-2" }), "machine-summary");
    assert.equal(resolveStatusRole(null, { overlayMode: "account-usage", overlay: "ov-2" }), "account-usage");
  });

  it("leaves the layout's status block as the bar", () => {
    assert.equal(resolveStatusRole({}, {}), "bar");
    assert.equal(resolveStatusRole({ overlay: "" }), "bar");
  });
});

describe("arbor-status manifest: the standalone entry points", () => {
  const manifest = JSON.parse(fs.readFileSync(new URL("../mods/arbor-status/mod.json", import.meta.url), "utf8"));

  it("declares a dialog overlay with a definite pixel size", () => {
    const { kind, width, height } = manifest.overlay ?? {};
    assert.equal(kind, "dialog");
    for (const px of [width, height]) {
      assert.ok(Number.isInteger(px) && px >= 480 && px <= 760, `overlay size ${px} is a sane dialog size`);
    }
  });

  it("adds \"Canopy: Customize Bars\" to the palette as mod.open, an app command with its required name", () => {
    const entries = manifest.palette ?? [];
    const entry = entries.find((e) => e.title === "Canopy: Customize Bars");
    assert.ok(entry, "palette entry is declared");
    // mod.open reaches the composer even while the status bar is hidden; arbor-status.<cmd>
    // would reach only shown copies.
    assert.equal(entry.command, "mod.open");
    assert.deepEqual(entry.args, { name: "arbor-status" });
    assert.equal(typeof entry.words, "string");
    assert.match(entry.words, /status bar/);
  });
});

describe("the standalone entry's strings", () => {
  const readView = (file) => fs.readFileSync(new URL(`../mods/arbor-status/${file}`, import.meta.url), "utf8");
  const manifest = JSON.parse(readView("mod.json"));

  it("resolve in English, the language a Canopy without Arbor renders in", () => {
    const tr = createTranslator(undefined);
    assert.equal(tr("canopy.dialog.title"), "Bars & Detectors");
    assert.equal(tr("status.customize.tooltip"), "Customize bars");
  });

  it("exist in all 8 catalogs, and the dialog title matches the Settings Extension tab title", () => {
    for (const [locale, catalog] of Object.entries(LOCALE_CATALOGS)) {
      assert.equal(catalog["canopy.dialog.title"], manifest.arborSettings.titles[locale], `${locale} dialog title`);
      assert.equal(typeof catalog["status.customize.tooltip"], "string", `${locale} gear tooltip`);
      assert.ok(catalog["status.customize.tooltip"].length > 0);
    }
  });

  it("keep the status bar and composer views within the 800-line cap", () => {
    for (const file of ["main.js", "composer-view.js", "settings-canopy.js"]) {
      const lines = readView(file).split("\n").length;
      assert.ok(lines <= 800, `arbor-status/${file} is ${lines} lines`);
    }
  });
});
