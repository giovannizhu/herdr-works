// arbor-status renders the Bars & Detectors composer when Arbor Settings embeds it as the
// canopy-composer Settings Extension body, and the status bar everywhere else (ADR 0017, ADR 0019).

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { registerHooks } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";

import { resolveStatusRole } from "../mods/arbor-status/core/status-role.js";
import { DEFAULT_CANOPY_SETTINGS } from "../mods/arbor-status/core/canopy-schema.js";
import { COMPOSER_WRITE_DEBOUNCE_MS } from "../mods/arbor-status/core/canopy-composer-actions.js";

const statusDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "mods", "arbor-status");

describe("arbor-status role selection", () => {
  it("is the composer when Arbor Settings embeds it, whichever props carry the marker", () => {
    assert.equal(resolveStatusRole({ embedded: true }), "composer");
    assert.equal(resolveStatusRole({ overlayMode: "arbor-settings-tab" }), "composer");
    assert.equal(resolveStatusRole(null, { embedded: true, overlayMode: "arbor-settings-tab" }), "composer");
  });

  it("keeps the two status popups", () => {
    assert.equal(resolveStatusRole({ overlayMode: "machine-summary" }), "machine-summary");
    assert.equal(resolveStatusRole(null, { overlayMode: "account-usage" }), "account-usage");
  });

  it("is the status bar for the layout's status block", () => {
    assert.equal(resolveStatusRole(), "bar");
    assert.equal(resolveStatusRole({}, {}), "bar");
    assert.equal(resolveStatusRole({ overlayMode: "something-else", embedded: "yes" }), "bar");
  });
});

// A recording element tree: every builder call returns the same chainable node.
function makeRecordingEl(kind) {
  const node = { kind, id: null, children: [], handlers: {} };
  let proxy;
  const api = {
    __node: node,
    id(v) {
      node.id = v;
      return proxy;
    },
    child(c) {
      node.children.push(c?.__node ?? c);
      return proxy;
    },
    children(list) {
      for (const c of list ?? []) node.children.push(c?.__node ?? c);
      return proxy;
    },
    when(cond, fn) {
      if (cond && typeof fn === "function") fn(proxy);
      return proxy;
    },
    on_click(fn) {
      node.handlers.click = fn;
      return proxy;
    },
    on_key_down(fn) {
      node.handlers.keyDown = fn;
      return proxy;
    },
  };
  proxy = new Proxy(api, {
    get(target, prop) {
      if (prop === "then") return undefined;
      if (prop in target) return target[prop];
      return () => proxy;
    },
  });
  return proxy;
}

function findNodeById(root, id) {
  if (!root || typeof root !== "object") return null;
  if (root.id === id) return root;
  for (const child of root.children ?? []) {
    const found = findNodeById(child, id);
    if (found) return found;
  }
  return null;
}

// The shipped Arbor layout's shape: one active-tab block with an arbor-pane header, and the status block.
function makeArborLayout() {
  const header = { content: { mod: "arbor-pane" }, program_background: true, height: 30, position: "top", reveal: "always" };
  return {
    id: "root",
    type: "row",
    children: [
      {
        id: "work",
        type: "column",
        children: [
          {
            id: "work-body",
            type: "row",
            children: [{ id: "main", type: "block", content: { tab: "active", pane: { lone: true, header } } }],
          },
          { id: "status", type: "block", size: { px: 28 }, content: { mod: "arbor-status" } },
        ],
      },
    ],
  };
}

function installStatusHarness() {
  const state = {
    props: {},
    checking: false,
    files: new Map(),
    shared: new Map(),
    runs: [],
    closed: [],
    reads: 0,
    writes: [],
    // When set, a write to a path ending with this suffix never settles (a stalled disk).
    stallWritesTo: null,
    layout: makeArborLayout(),
  };
  globalThis.__statusRoleMakeEl = makeRecordingEl;
  globalThis.__statusRoleHerdr = {
    checking: () => state.checking,
    window: () => ({ platform: "macos", active: true, visible: true }),
    props: () => state.props,
    appHome: () => "/Users/alice/.config/herdr-app",
    theme: () => ({
      background: "#101010", popover: "#111111", chrome: "#181818", raised: "#222222", selected: "#282828",
      hover: "#303030", border: "#333333", accent: "#5b9cf6", foreground: "#eeeeee", muted: "#999999",
      dim: "#666666", blocked: "#e5484d",
    }),
    settings: () => ({ zoom: 1 }),
    shared: (key) => state.shared.get(key),
    setShared: (key, value) => state.shared.set(key, value),
    layout: () => state.layout,
    run: (cmd, args) => state.runs.push({ cmd, args }),
    closeOverlay: (id) => state.closed.push(id),
    setBadge: () => null,
    setWindowTitle: () => null,
    // The status bar's live context: an empty window.
    spaces: () => [],
    panes: () => [],
    agents: () => [],
    terminals: () => [],
    focused: () => null,
    machines: () => [],
    keys: () => ({}),
    home: () => "/Users/alice",
    readTextFile: async (p) => {
      state.reads += 1;
      return state.files.has(p) ? state.files.get(p) : null;
    },
    writeTextFile: async (p, text, expected) => {
      state.writes.push(p);
      if (state.stallWritesTo && p.endsWith(state.stallWritesTo)) return new Promise(() => {});
      const current = state.files.has(p) ? state.files.get(p) : null;
      if (current !== expected) throw new Error(`CAS mismatch for ${p}`);
      state.files.set(p, text);
      return null;
    },
  };
  globalThis.__statusRoleFs = { mkdir: async () => {} };
  const herdrExports = Object.keys(globalThis.__statusRoleHerdr)
    .map((k) => `export const ${k} = (...a) => globalThis.__statusRoleHerdr.${k}(...a);`)
    .join("\n");
  const hook = registerHooks({
    resolve(specifier, context, nextResolve) {
      for (const name of ["herdr", "fs/promises", "gpui-kit", "gpui-base"]) {
        if (specifier === name) return { shortCircuit: true, url: `virtual:status-role-${name}` };
      }
      return nextResolve(specifier, context);
    },
    load(url, context, nextLoad) {
      const mod = (source) => ({ shortCircuit: true, format: "module", source });
      const mk = `const mk = (k) => () => globalThis.__statusRoleMakeEl(k);`;
      if (url === "virtual:status-role-herdr") return mod(herdrExports);
      if (url === "virtual:status-role-fs/promises") {
        return mod("export const mkdir = (...a) => globalThis.__statusRoleFs.mkdir(...a);");
      }
      if (url === "virtual:status-role-gpui-kit") {
        return mod(`${mk}\nexport class View {}\nexport const div = mk("div");\nexport const svg = mk("svg");\nexport const image = mk("image");`);
      }
      if (url === "virtual:status-role-gpui-base") {
        return mod(`${mk}
          export const h_flex = mk("h_flex");
          export const v_flex = mk("v_flex");
          export const Scrollbar = { vertical: mk("Scrollbar") };
          export const ScrollHandle = { new: () => ({ release() {} }) };`);
      }
      return nextLoad(url, context);
    },
  });
  return {
    state,
    dispose() {
      hook.deregister();
      delete globalThis.__statusRoleMakeEl;
      delete globalThis.__statusRoleHerdr;
      delete globalThis.__statusRoleFs;
    },
  };
}

function makeCx(spawned) {
  const cx = {
    notified: 0,
    notify() {
      cx.notified += 1;
    },
    stop_propagation() {},
    focus_handle: () => ({ focus() {}, release() {} }),
    timer: { after: () => ({ cancel() {} }), every: () => ({ cancel() {} }) },
    spawn(fn) {
      spawned.push(Promise.resolve().then(() => fn(cx)));
    },
  };
  return cx;
}

describe("arbor-status as the embedded Bars & Detectors body", () => {
  it("renders the composer and its footer, edits through the Canopy Store, and closes the dialog on Esc", async () => {
    const harness = installStatusHarness();
    try {
      const { default: ArborStatus } = await import(
        `${pathToFileURL(path.join(statusDir, "main.js")).href}?t=composer-${Date.now()}`
      );
      harness.state.props = { embedded: true, overlayMode: "arbor-settings-tab", overlay: "ov-9" };
      const spawned = [];
      const cx = makeCx(spawned);
      const view = new ArborStatus();
      view.init(harness.state.props, cx);
      await Promise.all(spawned);

      // The composer role runs no telemetry: that belongs to the status bar.
      assert.equal(view.telemetry, null);

      const tree = view.render(cx).__node;
      assert.ok(findNodeById(tree, "arbor-settings-canopy-tab"), "composer body renders");
      assert.ok(findNodeById(tree, "arbor-canopy-footer"), "composer footer renders");
      assert.equal(findNodeById(tree, "arbor-status-bar"), null, "no status bar in the composer");

      // A preset edit reaches the Canopy Store, which publishes it and moves the live layout.
      findNodeById(tree, "arbor-canopy-preset-single").handlers.click({}, cx);
      assert.equal(view.canopyStore.get().paneHeader.reveal, "hidden");
      assert.ok(harness.state.runs.some((r) => r.cmd === "layout.set"));

      // Reset Defaults asks first, then restores the defaults.
      const resetCx = makeCx(spawned);
      findNodeById(view.render(cx).__node, "arbor-canopy-reset-defaults").handlers.click({}, resetCx);
      assert.equal(view.canopyStore.get().paneHeader.reveal, "hidden", "first click only arms Reset");
      findNodeById(view.render(cx).__node, "arbor-canopy-reset-defaults").handlers.click({}, resetCx);
      assert.deepEqual(view.canopyStore.get(), DEFAULT_CANOPY_SETTINGS);

      // Esc flushes the store and closes the whole Arbor Settings dialog.
      const escSpawned = [];
      const root = view.render(cx).__node;
      root.handlers.keyDown({ key: "Escape" }, makeCx(escSpawned));
      await Promise.all(escSpawned);
      assert.deepEqual(harness.state.closed, ["ov-9"]);
      const saved = [...harness.state.files.entries()].find(([p]) => p.endsWith("/canopy.json"));
      assert.ok(saved, "Esc flushed the Canopy file");
      assert.deepEqual(JSON.parse(saved[1]), DEFAULT_CANOPY_SETTINGS);

      await view.close(cx);
    } finally {
      harness.dispose();
    }
  });

  it("stays check-safe: no Canopy file read while herdr-app check runs", async () => {
    const harness = installStatusHarness();
    try {
      const { default: ArborStatus } = await import(
        `${pathToFileURL(path.join(statusDir, "main.js")).href}?t=composer-check-${Date.now()}`
      );
      harness.state.checking = true;
      harness.state.props = { embedded: true, overlayMode: "arbor-settings-tab" };
      const spawned = [];
      const cx = makeCx(spawned);
      const view = new ArborStatus();
      view.init(harness.state.props, cx);
      view.render(cx);
      await Promise.all(spawned);
      assert.equal(harness.state.reads, 0);
    } finally {
      harness.dispose();
    }
  });
});

function collectText(node, out = []) {
  if (typeof node === "string") out.push(node);
  else if (node && typeof node === "object") for (const child of node.children ?? []) collectText(child, out);
  return out;
}

async function importStatusMain(tag) {
  const { default: ArborStatus } = await import(
    `${pathToFileURL(path.join(statusDir, "main.js")).href}?t=${tag}-${Date.now()}`
  );
  return ArborStatus;
}

describe("arbor-status as the standalone composer dialog (mod.open)", () => {
  it("wraps the composer in its own dialog chrome, in English without Arbor, and closes on ×", async () => {
    const harness = installStatusHarness();
    try {
      const ArborStatus = await importStatusMain("dialog");
      harness.state.props = { overlay: "ov-4" };
      const spawned = [];
      const cx = makeCx(spawned);
      const view = new ArborStatus();
      view.init(harness.state.props, cx);
      await Promise.all(spawned);

      assert.equal(view.role, "dialog");
      assert.equal(view.telemetry, null, "the dialog runs no telemetry");

      const tree = view.render(cx).__node;
      const header = findNodeById(tree, "arbor-canopy-dialog-header");
      assert.ok(header, "dialog chrome renders a header");
      assert.ok(collectText(header).includes("Bars & Detectors"), "English title without Arbor's shared settings");
      assert.ok(findNodeById(tree, "arbor-settings-canopy-tab"), "composer body renders");
      assert.ok(findNodeById(tree, "arbor-canopy-footer"), "composer footer renders");
      assert.equal(findNodeById(tree, "arbor-status-bar"), null);

      // An edit goes to the Canopy Store, then × flushes the file and closes this dialog.
      findNodeById(tree, "arbor-canopy-preset-single").handlers.click({}, cx);
      const closeSpawned = [];
      findNodeById(view.render(cx).__node, "arbor-canopy-dialog-close").handlers.click({}, makeCx(closeSpawned));
      await Promise.all(closeSpawned);
      assert.deepEqual(harness.state.closed, ["ov-4"]);
      const saved = [...harness.state.files.entries()].find(([p]) => p.endsWith("/canopy.json"));
      assert.ok(saved, "× flushed the Canopy file");
      assert.equal(JSON.parse(saved[1]).paneHeader.reveal, "hidden");

      await view.close(cx);
    } finally {
      harness.dispose();
    }
  });

  it("follows Arbor's display language when Arbor Settings publishes one", async () => {
    const harness = installStatusHarness();
    try {
      const ArborStatus = await importStatusMain("dialog-de");
      harness.state.props = { overlay: "ov-5" };
      harness.state.shared.set("herdr-works.arbor.settings", { locale: "de" });
      const spawned = [];
      const cx = makeCx(spawned);
      const view = new ArborStatus();
      view.init(harness.state.props, cx);
      await Promise.all(spawned);
      const header = findNodeById(view.render(cx).__node, "arbor-canopy-dialog-header");
      assert.ok(collectText(header).includes("Leisten & Detektoren"));
      await view.close(cx);
    } finally {
      harness.dispose();
    }
  });
});

// A shipped-style layout with its own sidebar mod and the Canopy status block added as `id: "status"`.
function makeStandaloneLayout() {
  return {
    id: "root",
    type: "row",
    children: [
      { id: "sidebar", type: "column", children: [{ id: "spaces", type: "block", content: { mod: "sheet-side" } }] },
      {
        id: "work",
        type: "column",
        children: [
          { id: "main", type: "block", content: { tab: "active" } },
          { id: "status", type: "block", size: { px: 28 }, content: { mod: "arbor-status" } },
        ],
      },
    ],
  };
}

function withArborSidebar(layout) {
  layout.children.unshift({ id: "sidebar", type: "column", children: [{ id: "arbor-sidebar", type: "block", content: { mod: "arbor-sidebar" } }] });
  return layout;
}

// The bar renders headless (`checking`), so no telemetry runtime starts.
async function renderBar(harness, layout) {
  harness.state.checking = true;
  harness.state.layout = layout;
  harness.state.props = {};
  const ArborStatus = await importStatusMain("bar");
  const cx = makeCx([]);
  const view = new ArborStatus();
  view.init(harness.state.props, cx);
  return { view, cx, tree: view.render(cx).__node };
}

describe("the status bar's composer gear", () => {
  it("sits at the far right without Arbor's sidebar and opens the composer dialog with mod.open", async () => {
    const harness = installStatusHarness();
    try {
      const { view, cx, tree } = await renderBar(harness, makeStandaloneLayout());
      const bar = findNodeById(tree, "arbor-status-bar");
      assert.ok(bar, "the bar renders");
      const gear = findNodeById(tree, "arbor-status-composer-gear");
      assert.ok(gear, "the gear renders");
      assert.equal(bar.children.at(-1), gear, "the gear is the bar's last child");

      gear.handlers.click({}, cx);
      assert.deepEqual(harness.state.runs.at(-1), { cmd: "mod.open", args: { name: "arbor-status" } });
      await view.close(cx);
    } finally {
      harness.dispose();
    }
  });

  it("is absent from Arbor's own status bar", async () => {
    const harness = installStatusHarness();
    try {
      const { view, cx, tree } = await renderBar(harness, withArborSidebar(makeArborLayout()));
      assert.ok(findNodeById(tree, "arbor-status-bar"));
      assert.equal(findNodeById(tree, "arbor-status-composer-gear"), null);
      await view.close(cx);
    } finally {
      harness.dispose();
    }
  });
});

// A cx whose one-shot timers fire only when the test says so.
function makeTimedCx(spawned) {
  const timers = [];
  const cx = makeCx(spawned);
  cx.timer = {
    after(ms, fn) {
      const timer = { ms, fn, cancelled: false, fired: false, cancel() { timer.cancelled = true; } };
      timers.push(timer);
      return timer;
    },
    every: () => ({ cancel() {} }),
  };
  cx.pendingTimers = () => timers.filter((tm) => !tm.cancelled && !tm.fired);
  cx.fire = (predicate = () => true) => {
    for (const tm of cx.pendingTimers().filter(predicate)) {
      tm.fired = true;
      tm.fn(cx);
    }
  };
  return cx;
}

const CUSTOM_CANOPY = {
  paneHeader: { position: "top", reveal: "always", left: ["pane.identity"], right: ["pane.cost"] },
  statusBar: { visible: true, left: ["global.host"], right: ["global.agents"] },
  system: { dockBadge: true, windowTitle: true },
};
const CANOPY_FILE_PATH = "/Users/alice/.config/herdr-app/data/herdr-works/arbor/canopy.json";
const canopyWrites = (state) => state.writes.filter((p) => p.endsWith("/canopy.json")).length;

async function openDialog(harness, tag, cx, spawned) {
  harness.state.files.set(CANOPY_FILE_PATH, `${JSON.stringify(CUSTOM_CANOPY, null, 2)}\n`);
  const ArborStatus = await importStatusMain(tag);
  harness.state.props = { overlay: "ov-7" };
  const view = new ArborStatus();
  view.init(harness.state.props, cx);
  await Promise.all(spawned);
  return view;
}

describe("the composer's Canopy file writes", () => {
  it("debounces a burst of edits into one compare-and-swap write that keeps the other stored chips", async () => {
    const harness = installStatusHarness();
    try {
      const spawned = [];
      const cx = makeTimedCx(spawned);
      const view = await openDialog(harness, "debounce", cx, spawned);
      assert.deepEqual(view.canopyStore.get(), CUSTOM_CANOPY, "the dialog shows the stored chips");

      findNodeById(view.render(cx).__node, "arbor-canopy-sys-dock-badge").handlers.click({}, cx);
      findNodeById(view.render(cx).__node, "arbor-canopy-sys-window-title").handlers.click({}, cx);
      findNodeById(view.render(cx).__node, "arbor-canopy-sys-dock-badge").handlers.click({}, cx);
      await Promise.all(spawned);
      assert.equal(canopyWrites(harness.state), 0, "no write while edits keep coming");
      const writeTimers = () => cx.pendingTimers().filter((tm) => tm.ms === COMPOSER_WRITE_DEBOUNCE_MS);
      assert.equal(writeTimers().length, 1, "one pending write, rescheduled by each edit");

      cx.fire((tm) => tm.ms === COMPOSER_WRITE_DEBOUNCE_MS);
      await Promise.all(spawned);
      assert.equal(canopyWrites(harness.state), 1);
      assert.deepEqual(JSON.parse(harness.state.files.get(CANOPY_FILE_PATH)), {
        ...CUSTOM_CANOPY,
        system: { dockBadge: true, windowTitle: false },
      });
      await view.close(cx);
    } finally {
      harness.dispose();
    }
  });

  it("writes a pending edit when the view closes, without waiting for the debounce", async () => {
    const harness = installStatusHarness();
    try {
      const spawned = [];
      const cx = makeTimedCx(spawned);
      const view = await openDialog(harness, "close-flush", cx, spawned);
      findNodeById(view.render(cx).__node, "arbor-canopy-sys-window-title").handlers.click({}, cx);
      await Promise.all(spawned);
      assert.equal(canopyWrites(harness.state), 0);

      await view.close(cx);
      assert.equal(JSON.parse(harness.state.files.get(CANOPY_FILE_PATH)).system.windowTitle, false);
      assert.equal(JSON.parse(harness.state.files.get(CANOPY_FILE_PATH)).statusBar.left[0], "global.host");
    } finally {
      harness.dispose();
    }
  });

  it("caps close() inside Herdr's 250 ms quit budget when the write stalls", async () => {
    const harness = installStatusHarness();
    try {
      const spawned = [];
      const cx = makeTimedCx(spawned);
      const view = await openDialog(harness, "close-budget", cx, spawned);
      findNodeById(view.render(cx).__node, "arbor-canopy-sys-window-title").handlers.click({}, cx);
      await Promise.all(spawned);
      harness.state.stallWritesTo = "/canopy.json";

      const armedBefore = new Set(cx.pendingTimers());
      let closed = false;
      const closing = view.close(cx).then(() => {
        closed = true;
      });
      await new Promise((resolve) => setTimeout(resolve, 20));
      assert.equal(closed, false, "close() waits for the write while the budget lasts");
      const budget = cx.pendingTimers().filter((tm) => !armedBefore.has(tm) && tm.ms > 0 && tm.ms < 250);
      assert.equal(budget.length, 1, "close() arms one deadline inside the quit budget");
      cx.fire((tm) => budget.includes(tm));
      await Promise.race([closing, new Promise((resolve) => setTimeout(resolve, 500))]);
      assert.equal(closed, true, "close() returns once the deadline passes");
    } finally {
      harness.dispose();
    }
  });
});
