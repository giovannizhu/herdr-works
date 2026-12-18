// The pane-drag rule (ADR 0019 amendment): Canopy's pane header drags panes only while the layout
// shows `arbor-dock`, the Drop Executor; otherwise Herdr's own grip (root `movable`) does. The
// Canopy layout planner and the Drag Runtime read one shared mount predicate, so across every mix
// of a shown / hidden / absent dock and sidebar at least one pane-drag path works and the two are
// never live at once.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { planCanopyLayoutMutations } from "../mods/arbor-pane/core/canopy-layout.js";
import { DEFAULT_CANOPY_SETTINGS } from "../mods/arbor-pane/core/canopy-schema.js";
import { createDragRuntime } from "../mods/arbor-pane/core/pane-drag.js";
import { WS_API, makeLayout, makeWorld } from "./support/drag-world.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const modsDir = path.resolve(here, "..", "mods");

const withReveal = (reveal) => ({
  ...DEFAULT_CANOPY_SETTINGS,
  paneHeader: { ...DEFAULT_CANOPY_SETTINGS.paneHeader, reveal },
});

/** The layout Herdr shows after the planner's commands ran. */
function applyPlan(layout, commands) {
  const set = commands.find((c) => c.cmd === "layout.set");
  return set ? set.args.layout : layout;
}

/** Herdr's grip moves panes unless root `movable` (the only one these layouts set) is `false`. */
const gripLive = (layout) => layout.movable !== false;

/** Drives a real header drag from pane pB onto pA's centre and reports how far it got. */
function headerDrag(layout) {
  const world = makeWorld({ layout });
  const mk = (region) => createDragRuntime({ region, herdr: world.herdr, root: world.realm() });
  const paneA = mk("pane");
  const paneB = mk("pane");
  paneA.geometry({ paneId: "pA", tabId: "tab-main", bounds: { x: 280, y: 50, width: 496, height: 30 } });
  paneB.geometry({ paneId: "pB", tabId: "tab-main", bounds: { x: 784, y: 50, width: 496, height: 30 } });
  const source = {
    kind: "pane",
    origin: "pane",
    tabId: "tab-main",
    paneId: "pB",
    terminal: "tB",
    spaceId: "sp-api",
    workspaceKey: WS_API,
    machine: null,
    paneCount: 2,
    label: "pB",
  };
  paneB.press({ position: { x: 900, y: 65 } }, { source });
  const started = paneB.move({ position: { x: 520, y: 400 }, pressed_button: "left" }).phase === "started";
  const res = paneB.release({ position: { x: 520, y: 400 } });
  return { started, works: res.outcome === "handed-off" && res.action === "swap-pane" };
}

const STATES = [true, "hidden", false];
const label = (dock, sidebar, reveal) => `dock=${dock} sidebar=${sidebar} reveal=${reveal}`;

describe("Pane-drag rule: the planner and the Drag Runtime agree", () => {
  it("leaves exactly one pane-drag path live for every dock / sidebar / header mix", () => {
    for (const dock of STATES) {
      for (const sidebar of STATES) {
        for (const reveal of ["always", "hover", "hidden"]) {
          // Arbor's own layout authors root `movable: false`; a layout without the dock leaves it unset.
          const layout = makeLayout({ dock, sidebar, movable: dock === false ? undefined : false });
          const shown = applyPlan(layout, planCanopyLayoutMutations(layout, withReveal(reveal)));
          const drag = reveal === "hidden" ? { started: false, works: false } : headerDrag(shown);
          const at = label(dock, sidebar, reveal);

          assert.ok(gripLive(shown) || drag.works, `no pane-drag path: ${at}`);
          assert.ok(!(gripLive(shown) && drag.started), `grip and header drag both live: ${at}`);
        }
      }
    }
  });

  it("keeps Arbor's layout as it was: the header drags panes and Herdr's grip stays off", () => {
    for (const sidebar of [true, "hidden"]) {
      const layout = makeLayout({ dock: true, sidebar, movable: false });
      const commands = planCanopyLayoutMutations(layout, withReveal("always"));
      assert.deepEqual(commands, [], "nothing to change");
      assert.equal(gripLive(layout), false);
      assert.deepEqual(headerDrag(layout), { started: true, works: true });
    }
  });

  it("hands pane moves to Herdr's grip when the dock is hidden", () => {
    const layout = makeLayout({ dock: "hidden", movable: false });
    const shown = applyPlan(layout, planCanopyLayoutMutations(layout, withReveal("always")));
    assert.equal(shown.movable, true);
    assert.equal(headerDrag(shown).started, false);
  });
});

describe("Pane-drag rule: one mount predicate", () => {
  it("no Arbor module walks the layout for a mod outside core/layout-mounts.js", () => {
    const walkers = [];
    const walk = (dir) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (entry.name.endsWith(".js") && entry.name !== "layout-mounts.js") {
          if (/function\s+(mountsMod|findVisibleModNode)\b/.test(fs.readFileSync(full, "utf8"))) {
            walkers.push(path.relative(modsDir, full));
          }
        }
      }
    };
    walk(modsDir);
    assert.deepEqual(walkers, []);
  });
});
