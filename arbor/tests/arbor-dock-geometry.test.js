// The dock layout module owns every Focus Dock size: per-row heights and the dock heights
// derived from them, row-count thresholds, tab min/max widths, the `+` / detach chip / divider
// reservations and the row-1 paddings. The packer, the Dock Controller and the dock views all read
// them from `core/dock-layout.js`, so what the packer reserves is what the views draw.
//
// Views render against a recording GPUI stub, so the render-side assertions read the sizes the
// views actually hand GPUI instead of pinning source text.

import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";
import {
  DOCK_DIVIDER_METRICS,
  DOCK_GEOMETRY,
  computeMultiRowHeight,
  dockHasVerticalOverflow,
  dockHeightForRows,
  dockRowHeight,
  packMultiRowItems,
  restoreSidebarReservation,
} from "../mods/arbor-dock/core/dock-layout.js";
import { createDockController } from "../mods/arbor-dock/core/dock-controller.js";

const dockDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "mods", "arbor-dock");

const isTab = (item) => item.kind === "pinned" || item.kind === "recent";
const widthOf = (item) => item.box.right - item.box.left;

function pills(prefix, count, label = (i) => `${prefix} session ${i}`) {
  return Array.from({ length: count }, (_, i) => ({ id: `session:${prefix}${i}`, kind: "session", label: label(i) }));
}

// Dock widths x pill counts x modes (divider, detach chip, `+`) the invariants must hold across.
function* packings() {
  const labels = [(i) => `t${i}`, (i) => `Long running coding session task ${i}`, (i) => `读这一篇文章 ${i}`];
  for (const dockWidth of [480, 720, 960, 1280, 1680]) {
    for (const [pinnedCount, recentCount] of [[0, 1], [1, 0], [1, 2], [3, 5], [4, 12], [0, 20]]) {
      for (const label of labels) {
        for (const showPlus of [false, true]) {
          for (const showRecentDetach of [false, true]) {
            const pinnedItems = pills("p", pinnedCount, label);
            const recentItems = pills("r", recentCount, label);
            const options = {
              pinnedItems,
              recentItems,
              showDivider: pinnedCount > 0 && recentCount > 0,
              showRecentDetach,
              showPlus,
              dockWidth,
              navWidth: 56,
              rightControlsWidth: 175,
            };
            yield { options, packed: packMultiRowItems(options) };
          }
        }
      }
    }
  }
}

describe("Dock Layout — owns every Focus Dock size", () => {
  it("imports nothing from the Dock Controller, directly or transitively", () => {
    const seen = new Set();
    const visit = (file) => {
      if (seen.has(file)) return;
      seen.add(file);
      const src = fs.readFileSync(file, "utf8");
      for (const [, spec] of src.matchAll(/^\s*(?:import|export)\b[^"']*?from\s+["'](\.[^"']+)["']/gm)) {
        visit(path.resolve(path.dirname(file), spec));
      }
    };
    visit(path.join(dockDir, "core", "dock-layout.js"));
    assert.ok(seen.size > 1, "the walk followed dock-layout's own imports");
    assert.equal(seen.has(path.join(dockDir, "core", "dock-controller.js")), false);
  });

  it("derives dock heights from per-row heights: 38 for one row, 35 each for two, 34 each for three", () => {
    assert.deepEqual([1, 2, 3].map(dockRowHeight), [38, 35, 34]);
    assert.deepEqual([1, 2, 3].map(dockHeightForRows), [38, 70, 102]);
    assert.equal(dockRowHeight(5), 34);
  });

  it("picks the dock height whose rows the packer drew, never a partial row", () => {
    let multiRowCases = 0;
    for (const { packed } of packings()) {
      const rows = packed.rows.length;
      assert.equal(packed.rowHeight, dockRowHeight(rows));
      assert.equal(packed.totalHeight, dockHeightForRows(rows));
      const visibleRows = Math.min(rows, DOCK_GEOMETRY.maxVisibleRows);
      assert.equal(computeMultiRowHeight(packed.totalHeight), dockHeightForRows(visibleRows));
      assert.equal(dockHasVerticalOverflow(packed.totalHeight), rows > DOCK_GEOMETRY.maxVisibleRows);
      if (rows > 1) multiRowCases += 1;
    }
    assert.ok(multiRowCases > 20, "the sweep covers 2, 3 and 4+ row docks");
    assert.equal(computeMultiRowHeight(undefined), dockHeightForRows(1));
  });

  it("clamps every tab to the filled or last-row bounds and never overfills a row", () => {
    const G = DOCK_GEOMETRY;
    for (const { options, packed } of packings()) {
      for (const row of packed.rows) {
        const tabs = row.items.filter(isTab);
        const [min, max] =
          row.sizing === "filled" ? [G.filledMinWidth, G.filledMaxWidth] : [G.lastRowMinWidth, G.lastRowMaxWidth];
        for (const tab of tabs) {
          const w = widthOf(tab);
          assert.ok(w >= min - 1e-9 && w <= max + 1e-9, `${row.sizing} tab ${w} outside [${min}, ${max}]`);
        }
        const used = row.items.reduce((sum, item) => sum + widthOf(item), 0);
        const fixed = row.items.filter((it) => !isTab(it)).reduce((sum, it) => sum + widthOf(it), 0);
        if (fixed + tabs.length * min <= row.availableWidth) {
          assert.ok(
            used <= row.availableWidth + 0.5,
            `row ${row.rowIndex} at dock ${options.dockWidth}: ${used} > ${row.availableWidth} (last tab clipped)`,
          );
        }
      }
    }
  });

  it("reserves the fixed chrome items at their declared widths", () => {
    for (const { packed } of packings()) {
      const declared = {
        plus: DOCK_GEOMETRY.plusWidth,
        detach: DOCK_GEOMETRY.detachChipWidth,
        divider: DOCK_DIVIDER_METRICS.width + DOCK_DIVIDER_METRICS.marginX * 2,
      };
      for (const item of packed.rows.flatMap((row) => row.items)) {
        if (item.kind in declared) assert.ok(Math.abs(widthOf(item) - declared[item.kind]) < 1e-9, item.kind);
      }
    }
  });

  it("lays row 1 out after the lights padding, nav cluster and gap, and short of the right controls", () => {
    const G = DOCK_GEOMETRY;
    const { rows } = packMultiRowItems({
      recentItems: pills("r", 2),
      dockWidth: 1000,
      lightsPadding: G.row1PadLeft,
      navWidth: 56,
      rightControlsWidth: 175,
    });
    assert.equal(rows[0].leftInset, G.row1PadLeft + 56 + G.row1Gap);
    assert.equal(rows[0].availableWidth, 1000 - G.row1PadLeft - 56 - G.row1Gap - G.row1Gap - 175 - G.row1PadRight);
    // A leading restore-sidebar button widens the nav reservation by itself plus one row-1 gap.
    assert.equal(restoreSidebarReservation(false), 0);
    assert.equal(restoreSidebarReservation(true), G.restoreSidebarButtonSize + G.row1Gap);
  });

  it("resizes the dock slot to the packed dock height through the Dock Controller", () => {
    const runs = [];
    const host = {
      readStorage: () => null,
      writeStorage() {},
      shared: () => null,
      setShared() {},
      run: (cmd, args) => runs.push({ cmd, args }),
    };
    const dock = createDockController(host);
    const arborSettings = { dockMode: "multi-row" };
    for (const rows of [2, 3, 5]) {
      const layout = { id: "root", children: [{ id: "tabs", size: { px: dockHeightForRows(1) } }] };
      const target = dock.syncDockHeight({ layout, arborSettings, wrappedHeight: dockHeightForRows(rows) });
      assert.equal(target, dockHeightForRows(Math.min(rows, DOCK_GEOMETRY.maxVisibleRows)));
    }
    assert.deepEqual(
      runs.map((r) => r.args.px),
      [dockHeightForRows(2), dockHeightForRows(3)],
    );
  });
});

// --- Render-side: the views draw exactly the sizes the packer reserved ---------------------

const records = [];
function makeEl() {
  const calls = [];
  records.push(calls);
  const proxy = new Proxy(
    {},
    {
      get(_target, prop) {
        if (prop === "then") return undefined;
        if (prop === "__calls") return calls;
        return (...args) => {
          calls.push([prop, args]);
          if (prop === "hover" && typeof args[0] === "function") args[0](proxy);
          if (prop === "when" && args[0] && typeof args[1] === "function") args[1](proxy);
          return proxy;
        };
      },
    },
  );
  return proxy;
}
const arg = (el, method) => el.__calls.find(([name]) => name === method)?.[1]?.[0];

let hook;
let pillView;
let dropPreview;

before(async () => {
  globalThis.__arborDockGeometryMakeEl = makeEl;
  hook = registerHooks({
    resolve(specifier, context, nextResolve) {
      if (["gpui-kit", "gpui-base", "herdr"].includes(specifier)) {
        return { shortCircuit: true, url: `virtual:dock-geometry-${specifier}` };
      }
      return nextResolve(specifier, context);
    },
    load(url, context, nextLoad) {
      const mk = "const mk = () => globalThis.__arborDockGeometryMakeEl();";
      const sources = {
        "virtual:dock-geometry-gpui-kit": `${mk} export class View {} export const div = mk; export const svg = mk; export const image = mk;`,
        "virtual:dock-geometry-gpui-base": `${mk} export const h_flex = mk; export const v_flex = mk;
          export const Popup = { new: mk }; export const Scrollbar = { vertical: mk };
          export const ScrollHandle = { new: () => ({}) };`,
        "virtual:dock-geometry-herdr": "export {};",
      };
      if (url in sources) return { shortCircuit: true, format: "module", source: sources[url] };
      return nextLoad(url, context);
    },
  });
  pillView = await import("../mods/arbor-dock/pill-view.js");
  dropPreview = await import("../mods/arbor-dock/drop-preview.js");
});

after(() => hook?.deregister());

const THEME = { accent: "#5b8cff", dim: "#888888", hover: "#222222", foreground: "#eeeeee", border: "#333333" };

describe("Focus Dock views draw what the dock layout reserved", () => {
  it("draws the strip-end + at exactly the packer's + reservation (button plus its margins)", () => {
    const plus = pillView.renderStripEndPlusButton(THEME);
    const drawn = arg(plus, "w") + 2 * arg(plus, "mx");
    assert.equal(drawn, DOCK_GEOMETRY.plusWidth);
    const { rows } = packMultiRowItems({ recentItems: pills("r", 1), showPlus: true, dockWidth: 960 });
    const reserved = rows.flatMap((row) => row.items).find((item) => item.kind === "plus");
    assert.equal(widthOf(reserved), drawn);
  });

  it("draws the Recent detach chip at exactly the packer's detach reservation", () => {
    const chip = dropPreview.renderRecentDetachChip(THEME);
    assert.equal(arg(chip, "w"), DOCK_GEOMETRY.detachChipWidth);
  });

  it("clamps filled and last-row tabs to the packer's min/max widths", () => {
    const pill = { id: "session:a", kind: "session", label: "a" };
    const read = (rowSizing) => {
      const wrapper = pillView.wrapPillPopup(THEME, pill, makeEl(), { rowSizing });
      return [arg(wrapper, "min_w"), arg(wrapper, "max_w")];
    };
    assert.deepEqual(read("filled"), [DOCK_GEOMETRY.filledMinWidth, DOCK_GEOMETRY.filledMaxWidth]);
    assert.deepEqual(read("last"), [DOCK_GEOMETRY.lastRowMinWidth, DOCK_GEOMETRY.lastRowMaxWidth]);
  });

  it("draws the divider at the layout's divider metrics", () => {
    const divider = pillView.renderDockDivider(THEME);
    assert.equal(arg(divider, "w"), DOCK_DIVIDER_METRICS.width);
    assert.equal(arg(divider, "h"), DOCK_DIVIDER_METRICS.height);
    assert.equal(arg(divider, "mx"), DOCK_DIVIDER_METRICS.marginX);
  });
});
