// Arbor v2 Narrow Rail (Session Radar).
// Everything is exercised through the createArborController seam with a fake host.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createArborController } from "../mods/arbor-sidebar/core/controller.js";
import { findRailPuck } from "../mods/arbor-sidebar/core/rail.js";

const HOME = "/Users/alice";

function makeProgram(key, name, agent = true) {
  return { key, name, icon: `icons/${key}.svg`, tint: true, shell: !agent, agent };
}
const claude = makeProgram("claude", "Claude Code");
const codex = makeProgram("codex", "Codex");

function makeHost(overrides = {}) {
  const calls = { run: [], hc: [], shared: new Map(), storage: new Map(), overlays: [] };
  const host = {
    run(cmd, args) {
      calls.run.push({ cmd, args });
    },
    async hc(args) {
      calls.hc.push([...args]);
      return { code: 0, stdout: "", stderr: "" };
    },
    setAgentOrder() {},
    shared: (key) => calls.shared.get(key),
    setShared: (key, value) => calls.shared.set(key, value),
    readStorage: (key) => calls.storage.get(key),
    writeStorage: (key, value) => calls.storage.set(key, value),
    openOverlay(spec) {
      calls.overlays.push(spec);
      return "ov-1";
    },
    home: () => HOME,
    ...overrides,
  };
  return { host, calls };
}

const layoutAt = (px) => ({ id: "root", children: [{ id: "sidebar", size: { px } }] });
const MAC = { platform: "macos", fullscreen: false, visible: true };
const MAC_FULL = { platform: "macos", fullscreen: true, visible: true };
const LINUX = { platform: "linux", fullscreen: false, visible: true };
const WINDOWS = { platform: "windows", fullscreen: false, visible: true };

describe("Narrow Rail width modes", () => {
  it("projects 76px on windowed macOS and 48px on Linux, Windows and fullscreen macOS", () => {
    const { host } = makeHost();
    const controller = createArborController(host);
    const widthFor = (win) => controller.project({ layout: layoutAt(76), window: win }).rail;

    assert.deepEqual(
      [MAC, MAC_FULL, LINUX, WINDOWS].map((win) => {
        const rail = widthFor(win);
        return [rail.width, rail.compact];
      }),
      [
        [76, false],
        [48, true],
        [48, true],
        [48, true],
      ],
    );
    assert.equal(controller.project({ layout: layoutAt(76), window: MAC }).narrow, true);
    assert.equal(controller.project({ layout: layoutAt(272), window: MAC }).narrow, false);
  });

  it("collapses to the platform rail width and restores the saved expanded width", () => {
    const { host, calls } = makeHost();
    const controller = createArborController(host);
    const resizes = () => calls.run.filter((c) => c.cmd === "layout.resize").map((c) => c.args.px);

    controller.toggleSidebar({ layout: layoutAt(310), window: MAC });
    controller.toggleSidebar({ layout: layoutAt(76), window: MAC });
    controller.toggleSidebar({ layout: layoutAt(310), window: MAC_FULL });
    controller.toggleSidebar({ layout: layoutAt(272), window: LINUX });
    controller.toggleSidebar({ layout: layoutAt(300), window: WINDOWS });

    assert.deepEqual(resizes(), [76, 310, 48, 48, 48]);
  });

  it("re-fits a collapsed rail when the window enters or leaves fullscreen, but leaves dragged widths alone", () => {
    const { host, calls } = makeHost();
    const controller = createArborController(host);
    const resizes = () => calls.run.filter((c) => c.cmd === "layout.resize").map((c) => c.args.px);

    assert.equal(controller.syncRailWidth({ layout: layoutAt(76), window: MAC }), false);
    assert.equal(controller.syncRailWidth({ layout: layoutAt(76), window: MAC_FULL }), true);
    // The resize is in flight: the same request is not repeated on the next render.
    assert.equal(controller.syncRailWidth({ layout: layoutAt(76), window: MAC_FULL }), false);
    assert.equal(controller.syncRailWidth({ layout: layoutAt(48), window: MAC }), true);
    // A rail the user dragged to an arbitrary narrow width is not snapped.
    assert.equal(controller.syncRailWidth({ layout: layoutAt(120), window: MAC_FULL }), false);
    assert.deepEqual(resizes(), [48, 76]);
  });
});

function makeSpace({ id, name, folder, machine = null, active = false, tabs = [] }) {
  return { id, index: 1, name, named: false, folder, machine, branch: null, active, status: null, tabs };
}

const API = `${HOME}/Projects/api`;
const tab = (id, index, status, extra = {}) => ({ id, index, name: id, named: false, status, panes: 1, changed_at: 90_000, ...extra });

/** api is live (blocked / working split / done / idle); web, old, old2 were closed (web is pinned). */
function fleetSnapshots() {
  const live = {
    home: HOME,
    now: 100_000,
    layout: layoutAt(76),
    window: MAC,
    spaces: [
      makeSpace({
        id: "sp-api",
        name: "api",
        folder: API,
        active: true,
        tabs: [
          tab("tab-blocked", 1, "blocked", { changed_at: 99_000 }),
          tab("tab-working", 2, "working", { panes: 2, working_since: 40_000 }),
          tab("tab-done", 3, "done", { changed_at: 95_000, working_since: 47_000 }),
          tab("tab-idle", 4, null, { active: true }),
        ],
      }),
      makeSpace({ id: "sp-web", name: "web", folder: `${HOME}/Projects/web` }),
      makeSpace({ id: "sp-old", name: "old", folder: `${HOME}/Projects/old` }),
      makeSpace({ id: "sp-old2", name: "old2", folder: `${HOME}/Projects/old2` }),
    ],
    panes: [
      { pane: "p-1", terminal: "t1", tab: "tab-blocked", title: "Deploy", cwd: API, status: "blocked", program: claude, focused: false },
      { pane: "p-2", terminal: "t2", tab: "tab-working", title: "Refactor", cwd: API, status: "working", program: codex, focused: false },
      { pane: "p-2b", terminal: "t2b", tab: "tab-working", title: "Review", cwd: API, status: "idle", program: claude, focused: false },
      { pane: "p-3", terminal: "t3", tab: "tab-done", title: "Docs", cwd: API, status: "done", program: claude, focused: false },
      { pane: "p-4", terminal: "t4", tab: "tab-idle", title: "~/Projects/api", cwd: API, status: null, program: null, focused: true },
      { pane: "p-w", terminal: "tw", tab: "tab-w", title: "web", cwd: `${HOME}/Projects/web`, status: null, program: null },
    ],
    agents: [
      { address: "t1", pane: "p-1", space: "sp-api", tab: "tab-blocked", status: "blocked", program: claude, title: "Deploy", seq: 4 },
      { address: "t2", pane: "p-2", space: "sp-api", tab: "tab-working", status: "working", program: codex, title: "Refactor", seq: 3 },
      { address: "t2b", pane: "p-2b", space: "sp-api", tab: "tab-working", status: "idle", program: claude, title: "Review", seq: 5 },
      { address: "t3", pane: "p-3", space: "sp-api", tab: "tab-done", status: "done", program: claude, title: "Docs", seq: 2 },
    ],
    terminals: [
      { address: "t1", state: "live", status: "blocked", report: { state: "blocked", kind: "permission", msg: "Allow bash: npm run deploy?" } },
      { address: "t2", state: "live", status: "working", report: { state: "working", msg: "Running test suite" } },
      { address: "t2-sub1", parent: "t2", state: "live", status: "working", name: "Explorer" },
      { address: "t2-sub2", parent: "t2", state: "live", status: "working", name: "Verifier" },
      { address: "t3", state: "live", status: "done" },
      { address: "t4", state: "live", status: "idle" },
    ],
    machines: [{ name: null, layout: "ready" }],
    remoteMachines: [],
  };
  const closed = {
    ...live,
    spaces: [live.spaces[0]],
    panes: live.panes.filter((p) => p.pane !== "p-w"),
  };
  return { live, closed };
}

function railOf(controller, snapshot) {
  return controller.sync(snapshot).rail;
}

describe("Narrow Rail stream projection", () => {
  it("puts blocked then unseen done Inbox pucks on top and collapses the Inbox when it is empty or turned off", () => {
    const { host } = makeHost();
    const controller = createArborController(host);
    const { live, closed } = fleetSnapshots();
    controller.sync(live);

    const inbox = railOf(controller, closed).inbox;
    assert.deepEqual(
      { blocked: inbox.blockedCount, done: inbox.doneCount, clear: inbox.canClearDone },
      { blocked: 1, done: 1, clear: true },
    );
    assert.deepEqual(
      inbox.pucks.map((p) => [p.id, p.status, p.program?.key ?? null]),
      [
        ["inbox:tab-blocked", "blocked", "claude"],
        ["inbox:tab-done", "done", "claude"],
      ],
    );

    controller.dismissInboxDone(inbox.pucks.filter((p) => p.status === "done").map((p) => p.item));
    const blockedOnly = railOf(controller, closed).inbox;
    assert.deepEqual([blockedOnly.pucks.length, blockedOnly.canClearDone], [1, false]);

    controller.registry.updateSettings({ showInbox: false });
    assert.equal(railOf(controller, closed).inbox, null);

    controller.registry.updateSettings({ showInbox: true });
    const quiet = {
      ...closed,
      spaces: [{ ...closed.spaces[0], tabs: [tab("tab-idle", 4, null)] }],
      agents: [],
      panes: closed.panes.filter((p) => p.tab === "tab-idle"),
    };
    assert.equal(railOf(controller, quiet).inbox, null);
  });

  it("shows only Active and pinned Workspaces as accent brackets of 1-click Session pucks and counts unpinned Dormant ones in the footer", () => {
    const { host } = makeHost();
    const controller = createArborController(host);
    const { live, closed } = fleetSnapshots();
    controller.sync(live);
    controller.pins.apply({ type: "toggle", item: { kind: "workspace", key: `local:${HOME}/Projects/web` } }).pinned;

    const vm = controller.sync(closed);
    const rail = vm.rail;
    assert.equal(rail.showMachineHeaders, false);
    assert.equal(rail.dormantCount, 2);
    const [local] = rail.machines;
    assert.deepEqual(
      local.workspaces.map((ws) => [ws.name, ws.dormant, ws.pinned]),
      [
        ["api", false, false],
        ["web", true, true],
      ],
    );

    const api = local.workspaces[0];
    const treeApi = vm.machines[0].nodes[0].children.find((n) => n.name === "api");
    assert.equal(api.accentKey, treeApi.accentKey);
    // Pucks keep the tab order so they do not jump around when activity changes.
    assert.deepEqual(
      api.sessions.map((s) => [s.id, s.status, s.program?.key ?? null, s.focused, s.splitCount]),
      [
        ["session:tab-blocked", "blocked", "claude", false, 1],
        ["session:tab-working", "working", "codex", false, 2],
        ["session:tab-done", "done", "claude", false, 1],
        ["session:tab-idle", "idle", null, true, 1],
      ],
    );
    assert.deepEqual(api.plusTarget, {
      kind: "workspace",
      key: `local:${API}`,
      workspaceKey: `local:${API}`,
      folder: API,
      machine: null,
      name: "api",
      branch: null,
      spaceId: "sp-api",
    });
    assert.deepEqual([local.workspaces[1].sessions.length, local.workspaces[1].plusTarget.folder], [0, `${HOME}/Projects/web`]);

    // Zero letter avatars anywhere in the rail projection.
    assert.equal(JSON.stringify(rail).includes('"initial"'), false);
    assert.equal("railItems" in vm, false);
  });

  it("groups Workspaces under machine headers in multi-machine mode and flags degraded remotes", () => {
    const { host } = makeHost();
    const controller = createArborController(host);
    const { closed } = fleetSnapshots();
    const snap = {
      ...closed,
      spaces: [...closed.spaces, makeSpace({ id: "sp-gpu", name: "train", folder: "/home/ops/train", machine: "gpu", tabs: [tab("tab-gpu", 1, "working")] })],
      panes: [...closed.panes, { pane: "p-g", terminal: "gpu/t9", tab: "tab-gpu", title: "train", cwd: "/home/ops/train", status: "working", program: claude }],
      machines: [{ name: null, layout: "ready" }, { name: "gpu", layout: "ready" }],
      remoteMachines: [
        { name: "gpu", state: "connected" },
        { name: "vps", state: "needs_login" },
      ],
    };
    const rail = railOf(controller, snap);
    assert.equal(rail.showMachineHeaders, true);
    assert.deepEqual(
      rail.machines.map((m) => [m.id, m.label, m.degraded, m.canAdd, m.workspaces.map((w) => w.name)]),
      [
        [null, "local", false, true, ["api"]],
        ["gpu", "gpu", false, true, ["train"]],
        ["vps", "vps", true, false, []],
      ],
    );
    assert.equal(rail.machines[1].workspaces[0].tooltip, "train (gpu)");
  });

  it("projects compact To-Do pucks below Inbox only when non-empty, independent of Show Inbox and across both rail widths", () => {
    const { host, calls } = makeHost();
    const controller = createArborController(host);
    const { live, closed } = fleetSnapshots();
    controller.sync(live);

    // Hidden when empty.
    assert.equal(railOf(controller, closed).todo, null);

    // Queue two Sessions (done + idle) -> newest-added first in rail.todo.
    assert.equal(controller.addToTodo("tab-done", { snapshot: closed, now: 1_000 }), true);
    assert.equal(controller.addToTodo("tab-idle", { snapshot: closed, now: 2_000 }), true);

    const rail76 = railOf(controller, closed);
    assert.equal(rail76.width, 76);
    assert.equal(rail76.compact, false);
    assert.ok(rail76.todo);
    assert.equal(rail76.todo.count, 2);
    assert.deepEqual(
      rail76.todo.pucks.map((p) => [p.id, p.kind, p.sessionKey, p.status, p.focused, p.program?.key ?? null]),
      [
        ["todo:tab-idle", "todo", "tab-idle", "idle", true, null],
        ["todo:tab-done", "todo", "tab-done", "done", false, "claude"],
      ],
    );
    assert.equal(findRailPuck(rail76, "todo:tab-done")?.puck.sessionKey, "tab-done");
    assert.equal(findRailPuck(rail76, "todo:tab-done")?.workspace, null);

    // Clicking a To-Do puck focuses its Session without clearing it from To-Do.
    const donePuck = rail76.todo.pucks.find((p) => p.sessionKey === "tab-done");
    controller.focusSession(donePuck.item);
    assert.deepEqual(calls.run.at(-1), { cmd: "pane.focus", args: { pane: "p-3" } });
    assert.equal(controller.isInTodo("tab-done"), true);

    // Compact 48px rail width + Show Inbox turned off still renders rail.todo.
    controller.registry.updateSettings({ showInbox: false });
    const compactSnap = { ...closed, layout: layoutAt(48), window: LINUX };
    const rail48 = railOf(controller, compactSnap);
    assert.equal(rail48.width, 48);
    assert.equal(rail48.compact, true);
    assert.equal(rail48.inbox, null);
    assert.equal(rail48.todo?.count, 2);

    // Zero extra To-Do flags or badges on Workspace Session pucks (ADR 0003).
    const wsSessions = rail48.machines[0].workspaces[0].sessions;
    for (const s of wsSessions) {
      assert.equal("inTodo" in s, false);
      assert.equal("todo" in s, false);
    }

    // Removing all entries hides rail.todo again.
    controller.removeFromTodo("tab-done");
    controller.removeFromTodo("tab-idle");
    assert.equal(railOf(controller, compactSnap).todo, null);
  });
});

describe("Narrow Rail — window_drag pointer propagation (review S7)", () => {
  const railJs = fs.readFileSync(new URL("../mods/arbor-sidebar/narrow-rail.js", import.meta.url), "utf8");

  it("every rail click handler stops left/right mouse-down and click propagation", () => {
    const clicks = [...railJs.matchAll(/\.on_click\(/g)].map((m) => m.index);
    assert.ok(clicks.length > 0);
    for (const at of clicks) {
      const chain = railJs.slice(railJs.lastIndexOf(".id(", at), at);
      const where = railJs.slice(at, at + 60).split("\n")[0];
      assert.match(railJs.slice(at, at + 40), /^\.on_click\(clickStop\(/, `click must stop propagation: ${where}`);
      assert.match(chain, /\.on_mouse_down\("left",/, `left mouse-down must stop: ${where}`);
      assert.match(chain, /\.on_mouse_down\("right",/, `right mouse-down must stop: ${where}`);
    }
  });
});

describe("Narrow Rail — no hover card", () => {
  it("names a hovered puck with a one-line native tooltip and opens no floating card", () => {
    const railJs = fs.readFileSync(new URL("../mods/arbor-sidebar/narrow-rail.js", import.meta.url), "utf8");
    assert.equal(fs.existsSync(new URL("../mods/arbor-sidebar/rail-peek-card.js", import.meta.url)), false);
    assert.equal(fs.existsSync(new URL("../mods/arbor-sidebar/hover-peek-runtime.js", import.meta.url)), false);
    assert.equal(/openOverlay/.test(railJs), false, "rail hover must not open an overlay");
    assert.equal([...railJs.matchAll(/\.tooltip\(puckTooltip\(puck, ctx\.tr\)\)/g)].length, 3, "Session, Inbox, and To-Do pucks");
    assert.ok(railJs.split("\n").length <= 800, "narrow-rail.js respects <= 800 line cap");

    const stream = railJs.slice(railJs.indexOf("function renderStream("), railJs.indexOf("function renderFooter("));
    const inboxPos = stream.indexOf("renderInbox(t, ctx)");
    const todoPos = stream.indexOf("renderTodo(t, ctx)");
    const machinesPos = stream.indexOf("rail.machines.forEach");
    assert.ok(inboxPos > 0 && todoPos > inboxPos && machinesPos > todoPos, "To-Do pucks render between Inbox and Workspaces");

    const todoBlock = railJs.slice(railJs.indexOf("function todoPuck("), railJs.indexOf("function iconButton("));
    assert.match(todoBlock, /controller\.focusSession\(puck\.item\)/);
    assert.match(todoBlock, /openSessionMenuOverlay\(/);
    assert.equal(/removeFromTodo|clearTodo|inbox\.clear/.test(todoBlock), false, "rail To-Do has no click-to-clear or batch Clear button");
  });
});

describe("Narrow Rail — pinned Dormant Workspaces (review P2)", () => {
  it("render a compact bracketed `+` puck (2.5px accent bracket like active groups)", () => {
    const railJs = fs.readFileSync(new URL("../mods/arbor-sidebar/narrow-rail.js", import.meta.url), "utf8");
    const stream = railJs.slice(railJs.indexOf("function renderStream("), railJs.indexOf("function renderStream(") + 1400);
    assert.match(stream, /dormant\.map\(\(ws\) => workspaceBracket\(t, ctx, ws\)\)/);
    const bracket = railJs.slice(railJs.indexOf("function workspaceBracket("), railJs.indexOf("function workspaceBracket(") + 900);
    assert.match(bracket, /\.w\(2\.5\)/);
    assert.match(bracket, /plusPuck\(t, ctx, ws\)/);
  });
});

describe("Narrow Rail & Expanded Sidebar — unified Settings icons and connected-host emerald hex sync", () => {
  it("renders BOTH sliders.svg (Arbor Settings) and settings.svg (Herdr Settings) in Narrow Rail and uses sliders.svg in Expanded Sidebar", () => {
    const slidersPath = new URL("../mods/arbor-sidebar/sliders.svg", import.meta.url);
    assert.equal(fs.existsSync(slidersPath), true, "sliders.svg must exist in arbor-sidebar/");
    const slidersSvg = fs.readFileSync(slidersPath, "utf8");
    assert.match(slidersSvg, /viewBox="0 0 24 24"/);
    assert.match(slidersSvg, /stroke="currentColor"/);

    // Narrow Rail footer renders both sliders (Arbor Settings) and gear (Herdr Settings)
    const railJs = fs.readFileSync(new URL("../mods/arbor-sidebar/narrow-rail.js", import.meta.url), "utf8");
    const arborBtn = railJs.slice(
      railJs.indexOf('id: "arbor-rail-arbor-settings"'),
      railJs.indexOf('id: "arbor-rail-arbor-settings"') + 260,
    );
    assert.match(arborBtn, /mods\/arbor-sidebar\/sliders\.svg/);
    assert.match(arborBtn, /openArborSettingsOverlay\(herdr\)/);

    const herdrBtn = railJs.slice(
      railJs.indexOf('id: "arbor-rail-settings"'),
      railJs.indexOf('id: "arbor-rail-settings"') + 260,
    );
    assert.match(herdrBtn, /mods\/workspace-chrome\/settings\.svg/);
    assert.match(herdrBtn, /herdr\.run\("app\.settings"\)/);

    const footerBlock = railJs.slice(railJs.indexOf("function renderFooter("), railJs.indexOf("export function renderNarrowRail("));
    assert.equal((footerBlock.match(/a\.arborSettings\(/g) ?? []).length, 2, "compact + 76px rail footers both render arborSettings");
    assert.equal((footerBlock.match(/a\.herdrSettings\(/g) ?? []).length, 2, "compact + 76px rail footers both render herdrSettings");

    // Expanded Sidebar footer replaces layers.svg with sliders.svg on Arbor Settings
    const widgetsJs = fs.readFileSync(new URL("../mods/arbor-sidebar/sidebar-widgets.js", import.meta.url), "utf8");
    assert.match(widgetsJs, /mods\/arbor-sidebar\/sliders\.svg/);
    assert.equal(/"layers"/.test(widgetsJs), false, "Expanded Sidebar footer must not use layers.svg for Arbor Settings");
  });

  it("takes the connected-host emerald from readyInk in settings-canopy (tree, rail and arbor-status too)", () => {
    // The shared scale's readyInk owns the #26864e / #3fae6a pair; no surface keeps its own copy.
    const src = fs.readFileSync(new URL("../mods/arbor-sidebar/settings-canopy.js", import.meta.url), "utf8");
    assert.match(src, /\breadyInk\(t\)/);
    assert.equal(/#26864e|#3fae6a|#15803d|#34d399/i.test(src), false, "settings-canopy must not keep a hard-coded emerald");
  });
});
