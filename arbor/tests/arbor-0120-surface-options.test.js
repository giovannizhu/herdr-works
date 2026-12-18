import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { programInk, contrastRatio, isValidHexColor } from "../mods/arbor-pane/core/program-ink.js";
import { planCanopyLayoutMutations, findTabPaneNode } from "../mods/arbor-sidebar/core/canopy-layout.js";
import { DEFAULT_CANOPY_SETTINGS } from "../mods/arbor-sidebar/core/canopy-schema.js";
import { createArborController } from "../mods/arbor-sidebar/core/controller.js";
import { buildWorkspaceSessions } from "../mods/arbor-sidebar/core/sessions.js";
import { createDockController } from "../mods/arbor-dock/core/dock-controller.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const arborDir = path.resolve(__dirname, "..");

function findNode(node, id) {
  if (!node) return null;
  if (node.id === id) return node;
  for (const child of node.children ?? []) {
    const found = findNode(child, id);
    if (found) return found;
  }
  return null;
}

describe("Herdr 0.1.20 — arbor/layouts/arbor.json native options & surface geometry", () => {
  const layout = JSON.parse(fs.readFileSync(path.join(arborDir, "layouts", "arbor.json"), "utf8"));

  it("declares root title 'Arbor' and exactly 3 native options in file order without patching locked nodes", () => {
    assert.equal(layout.title, "Arbor");
    assert.deepEqual(Object.keys(layout.options ?? {}), [
      "pane_gaps",
      "sidebar_button",
      "child_terminals",
    ]);

    const { pane_gaps: paneGaps, sidebar_button: sidebarButton, child_terminals: childTerminals } = layout.options;

    assert.equal(paneGaps.kind, "choice");
    assert.equal(paneGaps.label, "Pane style", "relabelled from 'Pane gaps' (ADR 0012); key stays pane_gaps");
    assert.equal(paneGaps.default, "8");
    assert.deepEqual(
      paneGaps.choices.map((c) => c.value),
      ["flush", "off", "4", "8", "12"],
    );
    assert.equal(paneGaps.choices.find((c) => c.value === "flush").label, "Flush");
    assert.deepEqual(Object.keys(paneGaps.set ?? {}).sort(), ["12", "4", "flush", "off"]);

    assert.equal(sidebarButton.kind, "choice");
    assert.equal(sidebarButton.default, "rail");
    assert.deepEqual(
      sidebarButton.choices.map((c) => c.value),
      ["rail", "hide"],
    );
    assert.equal("set" in sidebarButton, false);

    assert.equal(childTerminals.kind, "choice");
    assert.equal(childTerminals.default, "show");
    assert.deepEqual(
      childTerminals.choices.map((c) => c.value),
      ["show", "folded"],
    );
    assert.equal("set" in childTerminals, false);

    // ADR 0012 / Rust option_sets.rs safety: never patch dynamically mutated nodes/fields
    for (const [choiceValue, patch] of Object.entries(paneGaps.set)) {
      for (const forbidden of ["status", "sidebar", "tabs"]) {
        assert.equal(
          forbidden in patch,
          false,
          `pane_gaps.set["${choiceValue}"] must never patch "${forbidden}"`,
        );
      }
      assert.equal(
        Boolean(patch.main?.content?.pane && "header" in patch.main.content.pane),
        false,
        `pane_gaps.set["${choiceValue}"] must never patch main.content.pane.header`,
      );
      if (patch.panel) {
        assert.equal("hidden" in patch.panel, false, `pane_gaps.set["${choiceValue}"] must never patch panel.hidden`);
        assert.equal("size" in patch.panel, false, `pane_gaps.set["${choiceValue}"] must never patch panel.size`);
      }
    }
  });

  it("Pane Style 'flush' fills the work area edge to edge: zero padding and gaps, no corners, 1px border dividers", () => {
    const flush = layout.options.pane_gaps.set.flush;

    // Edge to edge: no outer work-body padding, no gap between main and the Files/Changes panel
    assert.equal(flush["work-body"].padding, 0);
    assert.equal(flush.sheet.gap, 0);

    // Square: sheet, pane, and panel corners all cleared
    assert.equal(flush.sheet.corners, null);
    assert.equal(flush.main.content.pane.corners, null);
    assert.equal(flush.panel.corners, null);

    // Hairline dividers in the theme's `border` token between main/panel and between split panes
    assert.deepEqual(flush.sheet.divider, { width: 1, color: "border" });
    assert.equal(flush.main.background, "border");
    assert.equal(flush.main.content.pane.gap, 1);
    // No resting pane border: a 1px `background` border painted a pane-coloured ring between
    // the divider/window edge and a TUI's own background, so the program fills edge to edge
    assert.deepEqual(flush.main.content.pane.border, { width: 0, color: "background" });
  });

  it("migrates main pane to corners + focus_lone: false + program_background: true and mounts bare files/changes inside a clean rounded panel", () => {
    const main = findNode(layout, "main");
    assert.equal(main.background, "canvas");
    assert.equal("radius" in main.content.pane, false, "pane must migrate from radius to corners");
    assert.deepEqual(main.content.pane.corners, {
      radii: [10, 10, 10, 10],
      outside: "canvas",
    });
    assert.equal(main.content.pane.focus_lone, false);
    assert.equal(main.content.pane.header.program_background, true);

    const panel = findNode(layout, "panel");
    assert.equal(panel.background, "background");
    assert.deepEqual(panel.corners, { radii: [10, 10, 10, 10], outside: "canvas" });
    for (const forbidden of ["border", "radius", "shadow"]) {
      assert.equal(forbidden in panel, false, `panel must not set "${forbidden}" alongside corners`);
    }
    assert.deepEqual(findNode(panel, "files").content, { mod: "files", props: { bare: true } });
    assert.deepEqual(findNode(panel, "changes").content, { mod: "changes", props: { bare: true } });

    // pane_gaps: "off" shifts to flush sheet geometry
    const offPatch = layout.options.pane_gaps.set.off;
    assert.equal(offPatch.sheet.background, "background");
    assert.deepEqual(offPatch.sheet.corners, { radii: [10, 10, 10, 10], outside: "canvas" });
    assert.equal(offPatch.sheet.gap, 0);
    assert.deepEqual(offPatch.sheet.divider, { width: 1, color: "border" });
    assert.equal(offPatch.main.background, "border");
    assert.equal(offPatch.main.content.pane.gap, 1);
    assert.equal(offPatch.main.content.pane.corners, null);
    assert.equal(offPatch.panel.corners, null);
  });
});

describe("Herdr 0.1.20 — arbor-pane programInk() and adaptive header fusion", () => {
  const darkTheme = {
    background: "#181a1f",
    raised: "#22252c",
    hover: "#2a2e38",
    border: "#323744",
    foreground: "#e6e9ef",
    muted: "#9aa3b2",
    dim: "#6c7586",
    accent: "#7aa2f7",
    working: "#e0af68",
    blocked: "#f7768e",
    done: "#7dcfff",
    ansi3: "#e0af68",
  };

  it("computes high-contrast ink and preserves legible ADR 0003 attention tokens on dark, light, and saturated program backgrounds", () => {
    assert.equal(isValidHexColor("#000000"), true);
    assert.equal(isValidHexColor("not-a-color"), false);
    assert.equal(programInk(darkTheme, null), null);
    assert.equal(programInk(darkTheme, "invalid"), null);

    // Pure black TUI background -> white ink, preserves dark theme semantic hues (already high contrast)
    const onBlack = programInk(darkTheme, "#000000");
    assert.equal(onBlack.foreground, "#ffffff");
    assert.equal(onBlack.background, "#000000");
    assert.ok(contrastRatio(onBlack.foreground, "#000000") >= 15);
    assert.ok(contrastRatio(onBlack.dim, "#000000") >= 4.5);
    assert.equal(onBlack.working, darkTheme.working);
    assert.equal(onBlack.blocked, darkTheme.blocked);
    assert.equal(onBlack.done, darkTheme.done);

    // Pure white TUI background -> black ink, adapts bright attention hues to maintain >= 4.5:1 legibility
    const onWhite = programInk(darkTheme, "#ffffff");
    assert.equal(onWhite.foreground, "#000000");
    assert.equal(onWhite.background, "#ffffff");
    assert.ok(contrastRatio(onWhite.foreground, "#ffffff") >= 15);
    assert.ok(contrastRatio(onWhite.dim, "#ffffff") >= 4.5);
    assert.ok(contrastRatio(onWhite.working, "#ffffff") >= 4.5, "working must stay legible on white");
    assert.ok(contrastRatio(onWhite.blocked, "#ffffff") >= 4.5, "blocked must stay legible on white");
    assert.ok(contrastRatio(onWhite.done, "#ffffff") >= 4.5, "done must stay legible on white");

    // Saturated red TUI background -> blocked badge adapts so it doesn't disappear into red
    const onRed = programInk(darkTheme, "#cc2222");
    assert.ok(contrastRatio(onRed.blocked, "#cc2222") >= 4.5, "blocked must stay legible on red");
    assert.ok(contrastRatio(onRed.foreground, "#cc2222") >= 4.5);
  });

  it("wires program_background fusion in arbor-pane/main.js without solid bg or divider when active", () => {
    const src = fs.readFileSync(path.join(arborDir, "mods", "arbor-pane", "main.js"), "utf8");
    assert.match(src, /program_background/);
    assert.match(src, /programInk/);
    assert.match(src, /\.when\(!programBg,\s*\(el\)\s*=>\s*el\.bg\(/);
    assert.equal(src.split("\n").length <= 800, true);
  });
});

describe("Herdr 0.1.20 — canopy-layout.js preserves program_background: true on restore", () => {
  it("restores program_background: true when re-enabling pane.header after Hidden", () => {
    const layout = {
      id: "root",
      type: "row",
      movable: false,
      children: [
        {
          id: "main",
          type: "block",
          content: {
            tab: "active",
            pane: {
              gap: 8,
              background: "background",
              header: {
                content: { mod: "arbor-pane" },
                program_background: true,
                height: 30,
                position: "top",
                reveal: "always",
              },
            },
          },
        },
      ],
    };

    const hideCmds = planCanopyLayoutMutations(layout, {
      ...DEFAULT_CANOPY_SETTINGS,
      paneHeader: { ...DEFAULT_CANOPY_SETTINGS.paneHeader, reveal: "hidden" },
    });
    assert.equal(hideCmds.length, 1);
    const hiddenLayout = hideCmds[0].args.layout;
    assert.equal("header" in findTabPaneNode(hiddenLayout).content.pane, false);

    const restoreCmds = planCanopyLayoutMutations(hiddenLayout, {
      ...DEFAULT_CANOPY_SETTINGS,
      paneHeader: { ...DEFAULT_CANOPY_SETTINGS.paneHeader, position: "top", reveal: "always" },
    });
    assert.equal(restoreCmds.length, 1);
    assert.deepEqual(findTabPaneNode(restoreCmds[0].args.layout).content.pane.header, {
      content: { mod: "arbor-pane" },
      program_background: true,
      height: 30,
      position: "top",
      reveal: "always",
    });

    // Already matching layout with program_background: true emits 0 commands
    assert.deepEqual(planCanopyLayoutMutations(restoreCmds[0].args.layout, DEFAULT_CANOPY_SETTINGS), []);
  });
});

describe("Herdr 0.1.20 — sidebar_button ('rail' | 'hide') & Focus Dock restore button", () => {
  function makeSidebarHarness(initialOptions = {}) {
    const shared = new Map();
    const runs = [];
    let currentOptions = { ...initialOptions };
    const host = {
      run: (cmd, args) => runs.push({ cmd, args }),
      shared: (k) => shared.get(k),
      setShared: (k, v) => shared.set(k, v),
      setAgentOrder() {},
      layoutOptions: () => currentOptions,
      readStorage: () => undefined,
      writeStorage() {},
    };
    return {
      host,
      shared,
      runs,
      setOptions(next) {
        currentOptions = { ...next };
      },
    };
  }

  it("hides sidebar on collapse in 'hide' mode while remembering expanded width, and reconciles rail <-> hide switches", () => {
    const h = makeSidebarHarness({ sidebar_button: "hide" });
    const controller = createArborController(h.host);
    const win = { platform: "macos", titlebar: "none", fullscreen: false, visible: true };
    const layout = { id: "root", children: [{ id: "sidebar", size: { px: 300 }, hidden: false }] };

    controller.toggleSidebar({ layout, window: win });
    assert.equal(h.shared.get("herdr-works.arbor.sidebarWidth"), 300);
    assert.deepEqual(h.runs, [{ cmd: "layout.hide", args: { id: "sidebar" } }]);

    // Toggling while hidden shows sidebar again (and preserves/restores expanded width)
    h.runs.length = 0;
    const hiddenNarrowLayout = { id: "root", children: [{ id: "sidebar", size: { px: 76 }, hidden: true }] };
    controller.toggleSidebar({ layout: hiddenNarrowLayout, window: win });
    assert.deepEqual(h.runs, [
      { cmd: "layout.resize", args: { id: "sidebar", px: 300 } },
      { cmd: "layout.show", args: { id: "sidebar" } },
    ]);

    // Switching sidebar_button from 'rail' -> 'hide' while collapsed to Narrow Rail hides sidebar and restores expanded width
    const h2 = makeSidebarHarness({ sidebar_button: "rail" });
    h2.shared.set("herdr-works.arbor.sidebarWidth", 288);
    const c2 = createArborController(h2.host);
    const railLayout = { id: "root", children: [{ id: "sidebar", size: { px: 76 }, hidden: false }] };
    c2.sync({ layout: railLayout, window: win, spaces: [], panes: [], agents: [], machines: [{ name: null, layout: "ready" }] });
    assert.deepEqual(h2.runs, []);

    h2.setOptions({ sidebar_button: "hide" });
    c2.sync({ layout: railLayout, window: win, spaces: [], panes: [], agents: [], machines: [{ name: null, layout: "ready" }] });
    assert.deepEqual(h2.runs, [
      { cmd: "layout.hide", args: { id: "sidebar" } },
      { cmd: "layout.resize", args: { id: "sidebar", px: 288 } },
    ]);
  });

  it("shows Focus Dock restore-sidebar button when sidebar is hidden, restores on click, and reconciles hide -> rail switch", () => {
    const shared = new Map([["herdr-works.arbor.sidebarWidth", 296]]);
    const runs = [];
    let opts = { sidebar_button: "hide" };
    const dock = createDockController({
      run: (cmd, args) => runs.push({ cmd, args }),
      shared: (k) => shared.get(k),
      setShared: (k, v) => shared.set(k, v),
      layoutOptions: () => opts,
      readStorage: () => undefined,
      writeStorage() {},
    });

    const win = { platform: "macos", titlebar: "none", fullscreen: false, buttons: false };
    const hiddenLayout = {
      id: "root",
      titlebar: "none",
      traffic_lights: [12, 16],
      children: [
        { id: "sidebar", size: { px: 296 }, hidden: true },
        { id: "work", children: [{ id: "tabs", size: { px: 38 } }] },
      ],
    };

    const vmHidden = dock.sync({ layout: hiddenLayout, window: win, settings: { zoom: 1 } });
    assert.equal(vmHidden.showRestoreSidebar, true);
    assert.equal(vmHidden.lightsPadding, 76);

    dock.restoreSidebar({ layout: hiddenLayout });
    assert.deepEqual(runs, [{ cmd: "layout.show", args: { id: "sidebar" } }]);

    // Switching option hide -> rail while sidebar is hidden resizes to rail width and shows sidebar
    runs.length = 0;
    opts = { sidebar_button: "rail" };
    dock.sync({ layout: hiddenLayout, window: win, settings: { zoom: 1 } });
    assert.deepEqual(runs, [
      { cmd: "layout.resize", args: { id: "sidebar", px: 76 } },
      { cmd: "layout.show", args: { id: "sidebar" } },
    ]);

    // Visible sidebar hides the restore button
    const visibleLayout = {
      ...hiddenLayout,
      children: [
        { id: "sidebar", size: { px: 272 }, hidden: false },
        { id: "work", children: [{ id: "tabs", size: { px: 38 } }] },
      ],
    };
    const vmVisible = dock.sync({ layout: visibleLayout, window: win, settings: { zoom: 1 } });
    assert.equal(vmVisible.showRestoreSidebar, false);

    // View wiring check for the restore button with window_drag stop-propagation and localized tooltip
    const dockMain = fs.readFileSync(path.join(arborDir, "mods", "arbor-dock", "main.js"), "utf8");
    assert.match(dockMain, /arbor-dock-restore-sidebar/);
    assert.match(dockMain, /dock\.action\.showSidebar/);
  });
});

describe("Herdr 0.1.20 — child_terminals ('show' | 'folded'), explicit overrides, blocked force-expand, and agents().since", () => {
  function makeSessionSnapshot({ childStatus = "working", agentSince = null, tabChangedAt = null, now = 50_000 } = {}) {
    return {
      home: "/Users/alice",
      now,
      spaces: [
        {
          id: "sp-1",
          index: 1,
          name: "kit",
          named: false,
          folder: "/Users/alice/kit",
          machine: null,
          branch: "main",
          active: true,
          status: "working",
          tabs: [
            {
              id: "tab-1",
              index: 1,
              name: "Claude Code",
              named: false,
              active: true,
              status: "working",
              panes: 1,
              zoomed: false,
              settled: false,
              settled_at: null,
              changed_at: tabChangedAt,
              working_since: null,
            },
          ],
        },
      ],
      panes: [
        {
          pane: "p-1",
          terminal: "t-parent",
          tab: "tab-1",
          title: "Parent task",
          name: null,
          cwd: "/Users/alice/kit",
          branch: "main",
          status: "working",
          program: { key: "claude", name: "Claude Code", agent: true, shell: false, tint: true, icon: "icons/claude.svg" },
          focused: true,
          zoomed: false,
          movable: true,
        },
      ],
      agents: [
        {
          address: "t-parent",
          pane: "p-1",
          space: "sp-1",
          tab: "tab-1",
          status: "working",
          since: agentSince,
          seq: 10,
          focused: true,
          title: "Parent task",
          program: { key: "claude", name: "Claude Code", agent: true, shell: false, tint: true, icon: "icons/claude.svg" },
        },
      ],
      terminals: [
        { address: "t-parent", state: "live", status: "working", parent: null },
        { address: "t-child", state: "live", status: childStatus, parent: "t-parent", name: "helper" },
      ],
      machines: [{ name: null, layout: "ready" }],
      layout: { id: "root", children: [{ id: "sidebar", size: { px: 272 } }] },
      window: { platform: "macos", visible: true },
    };
  }

  function findFirstSession(vm) {
    return vm.machines[0].nodes
      .flatMap((n) => n.children ?? [n])
      .flatMap((ws) => ws.sessions ?? [])[0];
  }

  it("defaults Child Terminals to folded when child_terminals === 'folded', tracks explicit expand/collapse overrides, and always forces expansion when any child is blocked", () => {
    const storage = new Map();
    let opts = { child_terminals: "folded" };
    const controller = createArborController({
      run() {},
      shared: () => undefined,
      setShared() {},
      setAgentOrder() {},
      layoutOptions: () => opts,
      readStorage: (k) => storage.get(k),
      writeStorage: (k, v) => storage.set(k, v),
    });

    // Untouched session starts folded in 'folded' mode
    const vmFolded = controller.project(makeSessionSnapshot({ childStatus: "working" }));
    const s1 = findFirstSession(vmFolded);
    assert.equal(s1.childTerminals.count, 1);
    assert.equal(s1.childTerminals.folded, true);

    // Explicit user toggle expands it and keeps it expanded even in 'folded' mode
    controller.toggleSessionChildTerminals(s1.key);
    const vmExplicitOpen = controller.project(makeSessionSnapshot({ childStatus: "working" }));
    assert.equal(findFirstSession(vmExplicitOpen).childTerminals.folded, false);

    // Toggling again explicitly collapses it
    controller.toggleSessionChildTerminals(s1.key);
    const vmExplicitClosed = controller.project(makeSessionSnapshot({ childStatus: "working" }));
    assert.equal(findFirstSession(vmExplicitClosed).childTerminals.folded, true);

    // Even when explicitly collapsed (or in 'folded' mode), a blocked Child Terminal forces expansion
    const vmBlockedChild = controller.project(makeSessionSnapshot({ childStatus: "blocked" }));
    assert.equal(findFirstSession(vmBlockedChild).childTerminals.folded, false);

    // Switching option to 'show' leaves explicitly collapsed session collapsed, while a fresh session starts shown
    opts = { child_terminals: "show" };
    assert.equal(findFirstSession(controller.project(makeSessionSnapshot({ childStatus: "working" }))).childTerminals.folded, true);

    const freshSnap = makeSessionSnapshot({ childStatus: "working" });
    freshSnap.spaces[0].tabs[0].id = "tab-fresh";
    freshSnap.panes[0].tab = "tab-fresh";
    freshSnap.agents[0].tab = "tab-fresh";
    assert.equal(findFirstSession(controller.project(freshSnap)).childTerminals.folded, false);

    // Switching option to 'folded' folds the untouched fresh session immediately
    opts = { child_terminals: "folded" };
    assert.equal(findFirstSession(controller.project(freshSnap)).childTerminals.folded, true);
  });

  it("takes the Last State Change from agents().since and never falls back to client-local tab.changed_at (ADR 0018)", () => {
    const snap = makeSessionSnapshot({ agentSince: 12_345, tabChangedAt: 22_000, now: 50_000 });
    const tracker = new Map();
    const sessions = buildWorkspaceSessions({
      spaceEntries: snap.spaces,
      panes: snap.panes,
      agents: snap.agents,
      terminals: snap.terminals,
      activityTracker: tracker,
      now: snap.now,
    });
    assert.equal(sessions[0].lastStateChangeAt, 12_345);

    const fallbackSnap = makeSessionSnapshot({ agentSince: null, tabChangedAt: 22_000, now: 50_000 });
    const fallbackSessions = buildWorkspaceSessions({
      spaceEntries: fallbackSnap.spaces,
      panes: fallbackSnap.panes,
      agents: fallbackSnap.agents,
      terminals: fallbackSnap.terminals,
      activityTracker: new Map(),
      now: fallbackSnap.now,
    });
    assert.equal(fallbackSessions[0].lastStateChangeAt, null);
    assert.equal(fallbackSessions[0].elapsedMs, null);
  });
});

describe("Herdr 0.1.20 — Arbor Settings Look options link", () => {
  it("dispatches run('app.settings', { section: 'look' }) from controller.openLookSettings and wires the compact link in settings-dialog.js", () => {
    const runs = [];
    const controller = createArborController({
      run: (cmd, args) => runs.push({ cmd, args }),
      shared: () => undefined,
      setShared() {},
      setAgentOrder() {},
    });

    controller.openLookSettings();
    assert.deepEqual(runs, [{ cmd: "app.settings", args: { section: "look" } }]);

    const dialogSrc = fs.readFileSync(
      path.join(arborDir, "mods", "arbor-sidebar", "settings-dialog.js"),
      "utf8",
    );
    assert.match(dialogSrc, /arbor-setting-look-link/);
    assert.match(dialogSrc, /settings\.look\.action/);
    assert.match(dialogSrc, /openLookSettings/);
    assert.equal(dialogSrc.split("\n").length <= 800, true);
  });
});
