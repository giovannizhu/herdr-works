// Canopy layout planner (ADR 0019): the owned-node guard. A standalone Canopy install edits a
// layout Arbor did not author, so the planner touches only nodes Canopy owns: the tab block's
// pane header when it is absent or mounts `arbor-pane`, the root `movable` flag while Canopy owns
// that header (claimed `false` only beside `arbor-dock`), and the `status` node only when it
// mounts `arbor-status`.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { planCanopyLayoutMutations } from "../mods/arbor-status/core/canopy-layout.js";
import { DEFAULT_CANOPY_SETTINGS } from "../mods/arbor-status/core/canopy-schema.js";

const ARBOR_HEADER = Object.freeze({
  content: { mod: "arbor-pane" },
  program_background: true,
  height: 30,
  position: "top",
  reveal: "always",
});

const FOREIGN_HEADER = Object.freeze({
  content: { mod: "sheet-pane" },
  height: 24,
  position: "top",
  reveal: "always",
});

/**
 * A minimal layout: one tab block (`main`) beside a `status` block; `dock` adds Arbor's Focus
 * Dock (`arbor-dock`, the Drop Executor for header drags) above them, as the Arbor layout has it.
 * Root `movable` is absent unless given.
 */
function makeLayout({
  header = ARBOR_HEADER,
  movable,
  statusMod = "arbor-status",
  statusHidden = false,
  dock = false,
} = {}) {
  const pane = { gap: 8 };
  if (header !== null) pane.header = JSON.parse(JSON.stringify(header));
  const status = { id: "status", type: "block", size: { px: 28 }, content: { mod: statusMod } };
  if (statusHidden) status.hidden = true;
  const root = {
    id: "root",
    type: "column",
    children: [{ id: "main", type: "block", content: { tab: "active", pane } }, status],
  };
  if (dock) root.children.unshift({ id: "tabs", type: "block", content: { mod: "arbor-dock" } });
  if (movable !== undefined) root.movable = movable;
  return root;
}

const withHeader = (paneHeader) => ({
  ...DEFAULT_CANOPY_SETTINGS,
  paneHeader: { ...DEFAULT_CANOPY_SETTINGS.paneHeader, ...paneHeader },
});

const withStatusBar = (visible) => ({
  ...DEFAULT_CANOPY_SETTINGS,
  statusBar: { ...DEFAULT_CANOPY_SETTINGS.statusBar, visible },
});

describe("Canopy layout planner owned-node guard", () => {
  it("leaves a pane header that mounts another mod untouched, whatever the stored position or reveal", () => {
    const layout = makeLayout({ header: FOREIGN_HEADER, movable: undefined });

    assert.deepEqual(planCanopyLayoutMutations(layout, withHeader({ position: "bottom", reveal: "hover" })), []);
    assert.deepEqual(planCanopyLayoutMutations(layout, withHeader({ reveal: "hidden" })), []);
  });

  it("gives an absent pane header `arbor-pane` with the stored position and reveal", () => {
    const layout = makeLayout({ header: null, movable: false, dock: true });

    const commands = planCanopyLayoutMutations(layout, withHeader({ position: "bottom", reveal: "hover" }));

    assert.equal(commands.length, 1);
    assert.equal(commands[0].cmd, "layout.set");
    const main = commands[0].args.layout.children.find((node) => node.id === "main");
    assert.deepEqual(main.content.pane.header, {
      content: { mod: "arbor-pane" },
      program_background: true,
      height: 30,
      position: "bottom",
      reveal: "hover",
    });
    assert.equal(commands[0].args.layout.movable, false);
  });

  it("leaves the root `movable` flag alone while a foreign pane header is present", () => {
    for (const movable of [true, false, undefined]) {
      const layout = makeLayout({ header: FOREIGN_HEADER, movable });
      assert.deepEqual(planCanopyLayoutMutations(layout, withHeader({ reveal: "hidden" })), []);
      assert.deepEqual(planCanopyLayoutMutations(layout, withHeader({ reveal: "always" })), []);
    }
  });

  it("leaves a `status` node that mounts another mod untouched", () => {
    assert.deepEqual(planCanopyLayoutMutations(makeLayout({ statusMod: "status-bar" }), withStatusBar(false)), []);
    assert.deepEqual(
      planCanopyLayoutMutations(makeLayout({ statusMod: "status-bar", statusHidden: true }), withStatusBar(true)),
      [],
    );
  });
});

describe("Canopy layout planner root `movable` follows the Drop Executor", () => {
  const rootMovable = (commands) => {
    const set = commands.find((c) => c.cmd === "layout.set");
    return set ? set.args.layout.movable : "no layout.set";
  };

  it("claims root `movable: false` for its header only when `arbor-dock` is mounted", () => {
    const commands = planCanopyLayoutMutations(makeLayout({ header: null, movable: undefined, dock: true }), withHeader({}));
    assert.equal(rootMovable(commands), false);
  });

  it("leaves `movable` as the user set it on a layout without `arbor-dock`, `false` included", () => {
    for (const movable of [true, false, undefined]) {
      const commands = planCanopyLayoutMutations(makeLayout({ header: null, movable }), withHeader({}));
      assert.equal(commands.length, 1, "the header is still added");
      assert.equal(rootMovable(commands), movable);
      assert.deepEqual(planCanopyLayoutMutations(makeLayout({ movable }), withHeader({})), [], "nothing to change");
      assert.deepEqual(planCanopyLayoutMutations(makeLayout({ movable }), withHeader({ reveal: "hidden" })).length, 1);
      assert.equal(
        rootMovable(planCanopyLayoutMutations(makeLayout({ movable }), withHeader({ reveal: "hidden" }))),
        movable,
      );
    }
  });

  it("keeps a user's own `movable: false` when Canopy does not own the header", () => {
    const layout = makeLayout({ header: FOREIGN_HEADER, movable: false });
    assert.deepEqual(planCanopyLayoutMutations(layout, withHeader({})), []);
  });
});

describe("Canopy layout planner ownership", () => {
  it("only the Canopy Store imports the planner in each mod that mirrors it", () => {
    const modsDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "mods");
    const importers = [];
    const walk = (dir) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (entry.name.endsWith(".js") && /canopy-layout\.js["']/.test(fs.readFileSync(full, "utf8"))) {
          importers.push(path.relative(modsDir, full));
        }
      }
    };
    walk(modsDir);

    assert.deepEqual(importers.sort(), [
      "arbor-pane/core/canopy-store.js",
      "arbor-sidebar/core/canopy-store.js",
      "arbor-status/core/canopy-store.js",
    ]);
  });
});

