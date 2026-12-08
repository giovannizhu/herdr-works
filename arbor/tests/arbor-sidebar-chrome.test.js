// Sidebar Chrome: one owner for the sidebar's rail/hide behaviour.
// Planner tables exercise the pure planners; the two-controller harness runs the sidebar and the
// Focus Dock controllers on one fake layout and one VM-wide singleton.
import { describe, it } from "node:test";
import assert from "node:assert/strict";

import {
  createSidebarChromeState,
  planRailRefit,
  planSidebarModeSync,
  planSidebarRestore,
  planSidebarToggle,
} from "../mods/arbor-sidebar/core/sidebar-chrome.js";
import { createArborController } from "../mods/arbor-sidebar/core/controller.js";
import { createDockController } from "../mods/arbor-dock/core/dock-controller.js";

const MAC = { platform: "macos", fullscreen: false };
const MAC_FULL = { platform: "macos", fullscreen: true };
const LINUX = { platform: "linux", fullscreen: false };
const RAIL_WIDTHS = new Set([44, 48, 76]);

const resize = (px) => ({ cmd: "layout.resize", args: { id: "sidebar", px } });
const HIDE = { cmd: "layout.hide", args: { id: "sidebar" } };
const SHOW = { cmd: "layout.show", args: { id: "sidebar" } };
const widthWrites = (px) => [
  { key: "herdr-works.arbor.sidebarWidth", value: px },
  { key: "sidebar.width", value: px },
];
const collapsedWrite = (value) => ({ key: "sidebar.collapsed", value });
const node = (px, hidden = false) => ({ id: "sidebar", size: { px }, hidden });

describe("Sidebar Chrome — sidebar_button mode sync planner", () => {
  // [name, option, previous, sidebar, window, remembered, expected commands, expected writes]
  const cases = [
    ["expanded sidebar never changes", "hide", "rail", node(300), MAC, 288, [], []],
    ["expanded hidden sidebar in rail mode stays put without a transition", "rail", "rail", node(300, true), MAC, 288, [], []],
    ["rail -> hide while the rail is showing hides it and restores the expanded width", "hide", "rail", node(76), MAC, 288, [HIDE, resize(288)], []],
    ["rail -> hide while the rail is showing on Linux", "hide", "rail", node(48), LINUX, 300, [HIDE, resize(300)], []],
    ["rail -> hide with the rail already hidden only restores the width", "hide", "rail", node(76, true), MAC, 288, [resize(288)], []],
    ["a hidden rail-width sidebar in hide mode is re-widened", "hide", "hide", node(76, true), MAC, 288, [resize(288)], []],
    ["first observation of a hidden rail-width sidebar in hide mode is re-widened", "hide", null, node(48, true), LINUX, 272, [resize(272)], []],
    ["first observation of a visible rail in hide mode is left alone", "hide", null, node(76), MAC, 288, [], []],
    ["hide -> rail while hidden brings back the rail and remembers the expanded width", "rail", "hide", node(296, true), MAC, 288, [resize(76), SHOW], widthWrites(296)],
    ["hide -> rail while hidden on fullscreen macOS uses the compact rail", "rail", "hide", node(296, true), MAC_FULL, 288, [resize(48), SHOW], widthWrites(296)],
    ["hide -> rail while hidden at a rail width never remembers the rail width", "rail", "hide", node(76, true), MAC, 288, [resize(76), SHOW], []],
    ["hide -> rail while the sidebar is showing expanded does nothing", "rail", "hide", node(296), MAC, 288, [], []],
    ["rail mode with the rail showing does nothing", "rail", "rail", node(76), MAC, 288, [], []],
    ["no sidebar node plans nothing", "hide", "rail", null, MAC, 288, [], []],
  ];

  for (const [name, option, previousMode, sidebar, win, rememberedWidth, commands, writes] of cases) {
    it(name, () => {
      const plan = planSidebarModeSync({ option, previousMode, sidebar, window: win, rememberedWidth });
      assert.deepEqual(plan.commands, commands);
      assert.deepEqual(plan.writes, writes);
    });
  }
});

describe("Sidebar Chrome — toggle and restore planners", () => {
  const cases = [
    ["rail mode collapses an expanded sidebar to the macOS rail", "rail", node(310), MAC, 288, [resize(76)], [...widthWrites(310), collapsedWrite(true)]],
    ["rail mode collapses to the compact rail on Linux", "rail", node(272), LINUX, 288, [resize(48)], [...widthWrites(272), collapsedWrite(true)]],
    ["hide mode hides an expanded sidebar", "hide", node(300), MAC, 288, [HIDE], [...widthWrites(300), collapsedWrite(true)]],
    ["the rail expands to the remembered width", "rail", node(76), MAC, 310, [resize(310)], [collapsedWrite(false)]],
    ["a hidden rail-width sidebar is re-widened and shown", "hide", node(76, true), MAC, 300, [resize(300), SHOW], [collapsedWrite(false)]],
    ["a hidden expanded sidebar is only shown", "hide", node(296, true), MAC, 288, [SHOW], [collapsedWrite(false)]],
  ];

  for (const [name, option, sidebar, win, rememberedWidth, commands, writes] of cases) {
    it(name, () => {
      const plan = planSidebarToggle({ option, sidebar, window: win, rememberedWidth });
      assert.deepEqual(plan.commands, commands);
      assert.deepEqual(plan.writes, writes);
    });
  }

  it("restore re-widens a narrow sidebar and shows a hidden one, never collapsing", () => {
    assert.deepEqual(planSidebarRestore({ sidebar: node(296, true), rememberedWidth: 288 }).commands, [SHOW]);
    assert.deepEqual(planSidebarRestore({ sidebar: node(48, true), rememberedWidth: 288 }).commands, [resize(288), SHOW]);
    assert.deepEqual(planSidebarRestore({ sidebar: node(76), rememberedWidth: 288 }).commands, [resize(288)]);
    assert.deepEqual(planSidebarRestore({ sidebar: node(300), rememberedWidth: 288 }).commands, []);
  });

  it("rail re-fit snaps a collapsed rail to the window mode but leaves dragged widths alone", () => {
    assert.deepEqual(planRailRefit({ sidebar: node(76), window: MAC_FULL }).commands, [resize(48)]);
    assert.deepEqual(planRailRefit({ sidebar: node(48), window: MAC }).commands, [resize(76)]);
    assert.deepEqual(planRailRefit({ sidebar: node(44), window: LINUX }).commands, [resize(48)]);
    assert.deepEqual(planRailRefit({ sidebar: node(76), window: MAC }).commands, []);
    assert.deepEqual(planRailRefit({ sidebar: node(120), window: MAC_FULL }).commands, []);
    assert.deepEqual(planRailRefit({ sidebar: node(76, true), window: MAC_FULL }).commands, []);
  });

  it("every planner only ever plans to remember expanded widths", () => {
    const widths = [44, 48, 76, 120, 159, 160, 180, 272, 480];
    for (const px of widths) {
      for (const hidden of [false, true]) {
        for (const option of ["rail", "hide"]) {
          for (const previousMode of [null, "rail", "hide"]) {
            for (const win of [MAC, MAC_FULL, LINUX]) {
              const input = { option, previousMode, sidebar: node(px, hidden), window: win, rememberedWidth: 288 };
              const plans = [planSidebarModeSync(input), planSidebarToggle(input), planSidebarRestore(input)];
              for (const plan of plans) {
                for (const w of plan.writes.filter((w) => w.key !== "sidebar.collapsed")) {
                  assert.ok(w.value >= 160, `remembered ${w.value} for ${JSON.stringify(input)}`);
                }
              }
            }
          }
        }
      }
    }
  });
});

// One fake Herdr layout, one shared map and one VM-wide Sidebar Chrome singleton for both mods.
function makeWorld({ option = "rail", px = 272, hidden = false, win = MAC, remembered = 272, rendersHidden = false } = {}) {
  const shared = new Map([
    ["herdr-works.arbor.sidebarWidth", remembered],
    ["sidebar.width", remembered],
  ]);
  const sidebar = { id: "sidebar", size: { px }, hidden };
  const layout = {
    id: "root",
    titlebar: "none",
    traffic_lights: [12, 16],
    children: [sidebar, { id: "work", children: [{ id: "tabs", size: { px: 38 } }] }],
  };
  const world = { option, window: win, runs: [], writes: [], layout, sidebar, shared };
  const host = {
    run(cmd, args) {
      world.runs.push({ cmd, args });
    },
    shared: (k) => shared.get(k),
    setShared(k, v) {
      world.writes.push({ key: k, value: v });
      shared.set(k, v);
    },
    layoutOptions: () => ({ sidebar_button: world.option }),
    setAgentOrder() {},
    readStorage: () => undefined,
    writeStorage() {},
  };
  const state = createSidebarChromeState();
  world.sidebarController = createArborController(host, { sidebarChromeState: state });
  world.dockController = createDockController(host, { sidebarChromeState: state });
  world.snapshot = () => ({
    layout: world.layout,
    window: world.window,
    spaces: [],
    panes: [],
    agents: [],
    machines: [{ name: null, layout: "ready" }],
    settings: { zoom: 1 },
  });
  // Herdr applies the issued commands to the layout after both mods rendered the same frame.
  world.applyRuns = () => {
    for (const { cmd, args } of world.runs) {
      if (args?.id !== "sidebar") continue;
      if (cmd === "layout.resize") sidebar.size = { px: args.px };
      if (cmd === "layout.hide") sidebar.hidden = true;
      if (cmd === "layout.show") sidebar.hidden = false;
    }
  };
  world.frame = (order = ["sidebar", "dock"]) => {
    world.runs.length = 0;
    world.writes.length = 0;
    for (const who of order) {
      // Herdr may stop rendering the sidebar mod while the sidebar is hidden.
      if (who === "sidebar" && sidebar.hidden && !rendersHidden) continue;
      if (who === "sidebar") world.sidebarController.sync(world.snapshot());
      else world.dockController.sync(world.snapshot());
    }
    const issued = [...world.runs];
    const written = [...world.writes];
    world.applyRuns();
    return { issued, written };
  };
  return world;
}

function assertOnce(issued) {
  const seen = new Set();
  for (const c of issued) {
    const key = JSON.stringify(c);
    assert.ok(!seen.has(key), `issued twice: ${key}`);
    seen.add(key);
  }
}

function assertNoRailRemembered(world) {
  for (const key of ["herdr-works.arbor.sidebarWidth", "sidebar.width"]) {
    assert.ok(!RAIL_WIDTHS.has(world.shared.get(key)), `${key} = ${world.shared.get(key)}`);
  }
}

describe("Sidebar Chrome — two controllers, one layout, one VM-wide previous mode", () => {
  const variants = [];
  for (const order of [["sidebar", "dock"], ["dock", "sidebar"]]) {
    for (const rendersHidden of [false, true]) variants.push({ order, rendersHidden });
  }
  for (const { order, rendersHidden } of variants) {
    const label = `${order.join(" then ")}${rendersHidden ? ", sidebar renders while hidden" : ""}`;

    it(`rail -> hide while the rail is showing hides it once (${label})`, () => {
      const w = makeWorld({ option: "rail", px: 76, remembered: 288, rendersHidden });
      assert.deepEqual(w.frame(order).issued, []);
      w.option = "hide";
      const { issued } = w.frame(order);
      assert.deepEqual(issued, [HIDE, resize(288)]);
      assert.deepEqual(w.frame(order).issued, []);
      assert.equal(w.sidebar.hidden, true);
      assert.equal(w.sidebar.size.px, 288);
      assertNoRailRemembered(w);
    });

    it(`hide -> rail while hidden brings the rail back once (${label})`, () => {
      const w = makeWorld({ option: "hide", px: 296, hidden: true, remembered: 288, rendersHidden });
      assert.deepEqual(w.frame(order).issued, []);
      w.option = "rail";
      const { issued, written } = w.frame(order);
      assert.deepEqual(issued, [resize(76), SHOW]);
      assert.deepEqual(written, widthWrites(296));
      assert.deepEqual(w.frame(order).issued, []);
      assert.equal(w.sidebar.hidden, false);
      assert.equal(w.sidebar.size.px, 76);
      assertNoRailRemembered(w);
    });

    it(`a hidden rail-width sidebar in hide mode is re-widened once (${label})`, () => {
      const w = makeWorld({ option: "hide", px: 76, hidden: true, remembered: 300, rendersHidden });
      const { issued } = w.frame(order);
      assertOnce(issued);
      assert.deepEqual(issued, [resize(300)]);
      assert.deepEqual(w.frame(order).issued, []);
    });

    it(`rail -> hide with the sidebar expanded, then collapse and switch back (${label})`, () => {
      const w = makeWorld({ option: "rail", px: 300, remembered: 272, rendersHidden });
      w.frame(order);
      w.option = "hide";
      assert.deepEqual(w.frame(order).issued, []);
      w.sidebarController.toggleSidebar(w.snapshot());
      assert.deepEqual(w.runs, [HIDE]);
      w.applyRuns();
      w.frame(order);
      w.option = "rail";
      const { issued } = w.frame(order);
      assert.deepEqual(issued, [resize(76), SHOW]);
      assertNoRailRemembered(w);
    });
  }

  it("collapse and restore from the sidebar and the dock in both modes, never remembering a rail width", () => {
    for (const option of ["rail", "hide"]) {
      for (const restorer of ["sidebar", "dock"]) {
        const w = makeWorld({ option, px: 310, remembered: 272 });
        w.frame();
        w.runs.length = 0;
        w.sidebarController.toggleSidebar(w.snapshot());
        assertOnce(w.runs);
        w.applyRuns();
        assertNoRailRemembered(w);
        assert.equal(w.shared.get("herdr-works.arbor.sidebarWidth"), 310);
        assert.equal(w.shared.get("sidebar.collapsed"), true);
        assert.deepEqual(w.frame().issued, []);

        w.runs.length = 0;
        if (restorer === "sidebar") w.sidebarController.toggleSidebar(w.snapshot());
        else w.dockController.restoreSidebar(w.snapshot());
        assertOnce(w.runs);
        w.applyRuns();
        assert.equal(w.sidebar.hidden, false, `${option}/${restorer}`);
        assert.equal(w.sidebar.size.px, 310, `${option}/${restorer}`);
        assert.equal(w.shared.get("sidebar.collapsed"), false);
        assert.deepEqual(w.frame().issued, []);
        assertNoRailRemembered(w);
      }
    }
  });

  it("toggling an unchanged width writes nothing to the remembered width", () => {
    const w = makeWorld({ option: "rail", px: 272, remembered: 272 });
    w.sidebarController.toggleSidebar(w.snapshot());
    assert.deepEqual(w.writes, [collapsedWrite(true)]);
  });
});
