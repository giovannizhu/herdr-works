// Canopy Store (ADR 0019): the one owner of Canopy settings, tested through its public interface
// with a fake file system and a fake host. Every faked port is a real Herdr SDK API: `appHome`,
// `readTextFile`, `writeTextFile` (compare-and-swap), `shared`, and `setShared` on `herdr`, and
// `mkdir` on the `fs` module (see `canopyStorePort` below and its test).

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  CANOPY_DATA_SUBDIR,
  CANOPY_FILE,
  canopyStorePort,
  createCanopyStore,
} from "../mods/arbor-pane/core/canopy-store.js";
import {
  CANOPY_SHARED_KEY,
  DEFAULT_CANOPY_SETTINGS,
} from "../mods/arbor-pane/core/canopy-schema.js";

const HOME = "/fake/herdr-home";
const DIR = `${HOME}/${CANOPY_DATA_SUBDIR}`;
const CANOPY_PATH = `${DIR}/${CANOPY_FILE}`;
const SETTINGS_PATH = `${DIR}/settings.json`;

const CUSTOM = Object.freeze({
  paneHeader: { position: "bottom", reveal: "hover", left: ["pane.identity"], right: ["pane.cost"] },
  statusBar: { visible: false, left: ["global.host"], right: ["global.agents"] },
  system: { dockBadge: false, windowTitle: true },
});

const fileText = (value) => `${JSON.stringify(value, null, 2)}\n`;

function deferred() {
  let resolve;
  const promise = new Promise((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

/** A fake fs + host: files, shared values, and a log of every effect the store makes. */
function makeWorld(initialFiles = {}, initialShared = {}) {
  const files = new Map(Object.entries(initialFiles));
  const shared = new Map(Object.entries(initialShared));
  const reads = [];
  const writes = [];
  const publishes = [];
  const gates = new Map();
  const failingReads = new Set();
  let staleOnce = false;
  let dirtyCount = 0;
  const port = {
    appHome: () => HOME,
    async mkdir() {},
    async readTextFile(path) {
      reads.push(path);
      const gate = gates.get(path);
      if (gate) await gate.promise;
      if (failingReads.has(path)) throw new Error("permission denied");
      return files.has(path) ? files.get(path) : null;
    },
    async writeTextFile(path, text, expected) {
      writes.push({ path, text, expected });
      if (staleOnce) {
        staleOnce = false;
        throw new Error("stale snapshot");
      }
      const current = files.has(path) ? files.get(path) : null;
      if (current !== expected) throw new Error(`CAS mismatch for ${path}`);
      files.set(path, text);
      return null;
    },
    shared: (key) => shared.get(key),
    setShared(key, value) {
      publishes.push({ key, value });
      shared.set(key, value);
    },
    onDirty() {
      dirtyCount += 1;
    },
  };
  return {
    port,
    files,
    shared,
    reads,
    writes,
    publishes,
    canopyPublishes: () => publishes.filter((p) => p.key === CANOPY_SHARED_KEY),
    canopyFile: () => (files.has(CANOPY_PATH) ? JSON.parse(files.get(CANOPY_PATH)) : null),
    gate(path) {
      const d = deferred();
      gates.set(path, d);
      return () => {
        gates.delete(path);
        d.resolve();
      };
    },
    /** The next write rejects as if another window changed the file in between. */
    staleOnce() {
      staleOnce = true;
    },
    dirtyCount: () => dirtyCount,
    failReads(path) {
      failingReads.add(path);
    },
    healReads(path) {
      failingReads.delete(path);
    },
  };
}

describe("Canopy Store hydration", () => {
  it("adopts a value another mod already published, without touching the disk", async () => {
    const world = makeWorld(
      { [CANOPY_PATH]: fileText(DEFAULT_CANOPY_SETTINGS) },
      { [CANOPY_SHARED_KEY]: CUSTOM },
    );
    const store = createCanopyStore(world.port);

    assert.deepEqual(store.get(), CUSTOM);
    await store.hydrate();
    assert.deepEqual(store.get(), CUSTOM);
    assert.deepEqual(world.reads, []);
    assert.deepEqual(world.writes, []);
    assert.deepEqual(world.publishes, []);
  });

  it("exposes defaults until the file loads, writes nothing before that, then publishes the file", async () => {
    const world = makeWorld({ [CANOPY_PATH]: fileText(CUSTOM) });
    const release = world.gate(CANOPY_PATH);
    const store = createCanopyStore(world.port);

    assert.deepEqual(store.get(), DEFAULT_CANOPY_SETTINGS);
    const hydrated = store.hydrate();
    // A pending flush must not write a pre-load value over the file either.
    const flushed = store.flush();
    await Promise.resolve();
    assert.deepEqual(store.get(), DEFAULT_CANOPY_SETTINGS);
    assert.deepEqual(world.writes, []);
    assert.deepEqual(world.publishes, []);

    release();
    assert.deepEqual(await hydrated, CUSTOM);
    await flushed;
    assert.deepEqual(store.get(), CUSTOM);
    assert.deepEqual(world.writes, []);
    assert.deepEqual(world.canopyPublishes().map((p) => p.value), [CUSTOM]);

    // Hydrating again is a no-op.
    await store.hydrate();
    assert.equal(world.reads.filter((p) => p === CANOPY_PATH).length, 1);
    assert.equal(world.canopyPublishes().length, 1);
  });

  it("adopts a value published while its own file read was in flight instead of overwriting it", async () => {
    const world = makeWorld({ [CANOPY_PATH]: fileText(DEFAULT_CANOPY_SETTINGS) });
    const release = world.gate(CANOPY_PATH);
    const store = createCanopyStore(world.port);
    const hydrated = store.hydrate();
    await Promise.resolve();
    world.shared.set(CANOPY_SHARED_KEY, CUSTOM);
    release();
    assert.deepEqual(await hydrated, CUSTOM);
    assert.deepEqual(world.publishes, []);
  });
});

describe("Canopy Store one-time seed from Arbor Settings' legacy `canopy` field", () => {
  const legacySettings = () =>
    fileText({ locale: "fr", showInbox: false, canopy: { ...CUSTOM, paneHeader: { ...CUSTOM.paneHeader } } });

  it("seeds a missing Canopy file from the legacy field, once, and leaves settings.json alone", async () => {
    const settingsText = legacySettings();
    const world = makeWorld({ [SETTINGS_PATH]: settingsText });
    const store = createCanopyStore(world.port);

    assert.deepEqual(await store.hydrate(), CUSTOM);
    assert.deepEqual(world.canopyFile(), CUSTOM);
    assert.deepEqual(
      world.writes.map((w) => [w.path, w.expected]),
      [[CANOPY_PATH, null]],
    );
    assert.equal(world.files.get(SETTINGS_PATH), settingsText);
    assert.deepEqual(world.canopyPublishes().map((p) => p.value), [CUSTOM]);

    // The next start reads the Canopy file and never seeds again, even if the legacy field changes.
    world.files.set(SETTINGS_PATH, fileText({ canopy: DEFAULT_CANOPY_SETTINGS }));
    world.shared.clear();
    const next = createCanopyStore(world.port);
    assert.deepEqual(await next.hydrate(), CUSTOM);
    assert.equal(world.writes.length, 1);
    assert.equal(world.reads.filter((p) => p === SETTINGS_PATH).length, 1);
  });

  it("does not seed when the Canopy file exists, even if it is unreadable JSON", async () => {
    const world = makeWorld({ [CANOPY_PATH]: "{not json", [SETTINGS_PATH]: legacySettings() });
    const store = createCanopyStore(world.port);

    assert.deepEqual(await store.hydrate(), DEFAULT_CANOPY_SETTINGS);
    assert.deepEqual(world.writes, []);
    assert.equal(world.reads.includes(SETTINGS_PATH), false);
  });

  it("neither seeds nor publishes when the Canopy file cannot be read", async () => {
    const world = makeWorld({ [CANOPY_PATH]: fileText(CUSTOM), [SETTINGS_PATH]: legacySettings() });
    world.failReads(CANOPY_PATH);
    const store = createCanopyStore(world.port);

    assert.deepEqual(await store.hydrate(), DEFAULT_CANOPY_SETTINGS);
    assert.deepEqual(world.writes, []);
    assert.deepEqual(world.publishes, []);
    assert.equal(world.reads.includes(SETTINGS_PATH), false);
  });

  it("writes no Canopy file on a fresh install without a legacy field", async () => {
    const world = makeWorld({ [SETTINGS_PATH]: fileText({ locale: "en" }) });
    const store = createCanopyStore(world.port);

    assert.deepEqual(await store.hydrate(), DEFAULT_CANOPY_SETTINGS);
    assert.deepEqual(world.writes, []);
    assert.deepEqual(world.canopyPublishes().map((p) => p.value), [DEFAULT_CANOPY_SETTINGS]);
  });
});

describe("Canopy Store writes", () => {
  async function hydratedStore(files = {}) {
    const world = makeWorld(files);
    const store = createCanopyStore(world.port);
    await store.hydrate();
    world.publishes.length = 0;
    return { world, store };
  }

  it("publishes each composer action and persists the latest value on flush", async () => {
    const { world, store } = await hydratedStore();

    const withCost = {
      ...DEFAULT_CANOPY_SETTINGS,
      paneHeader: { ...DEFAULT_CANOPY_SETTINGS.paneHeader, right: ["pane.cost", "pane.status"] },
    };
    store.update(withCost);
    store.setPaneHeader({ position: "bottom" });
    store.setPaneHeader({ reveal: "hover" });
    store.setStatusBarVisible(false);
    store.setSystem({ dockBadge: false });
    store.applyPreset("quiet");

    const expected = {
      paneHeader: { position: "bottom", reveal: "always", left: ["pane.identity"], right: ["pane.status"] },
      statusBar: { visible: true, left: ["global.host"], right: ["global.agents"] },
      system: { dockBadge: false, windowTitle: true },
    };
    assert.deepEqual(store.get(), expected);
    assert.equal(world.canopyPublishes().length, 6);
    assert.deepEqual(world.shared.get(CANOPY_SHARED_KEY), expected);
    // Debounced: nothing hits the disk until the host flushes.
    assert.deepEqual(world.writes, []);
    assert.equal(world.dirtyCount() > 0, true);

    await store.flush();
    assert.equal(world.writes.length, 1);
    assert.deepEqual(world.canopyFile(), expected);
    assert.equal(world.files.get(CANOPY_PATH), fileText(expected));
  });

  it("publishes and persists nothing for an action that changes nothing", async () => {
    const { world, store } = await hydratedStore({ [CANOPY_PATH]: fileText(CUSTOM) });
    const dirtyBefore = world.dirtyCount();

    store.setPaneHeader({ position: "bottom", reveal: "hover" });
    store.setStatusBarVisible(false);
    store.setSystem({ dockBadge: false, windowTitle: true });
    store.update(CUSTOM);
    await store.flush();

    assert.deepEqual(world.publishes, []);
    assert.deepEqual(world.writes, []);
    assert.equal(world.dirtyCount(), dirtyBefore);
  });

  it("Reset Defaults restores, publishes, and persists the default bars", async () => {
    const { world, store } = await hydratedStore({ [CANOPY_PATH]: fileText(CUSTOM) });

    assert.deepEqual(store.resetDefaults(), DEFAULT_CANOPY_SETTINGS);
    assert.deepEqual(world.shared.get(CANOPY_SHARED_KEY), DEFAULT_CANOPY_SETTINGS);
    await store.flush();
    assert.deepEqual(world.canopyFile(), DEFAULT_CANOPY_SETTINGS);
  });

  it("keeps the Account Usage chips off by default", async () => {
    const { store } = await hydratedStore();
    const { paneHeader, statusBar } = store.get();
    const placed = [...paneHeader.left, ...paneHeader.right, ...statusBar.left, ...statusBar.right];
    assert.equal(placed.includes("pane.quota"), false);
    assert.equal(placed.includes("global.quota"), false);
  });

  it("re-reads and overwrites after another window changed the file (last write wins)", async () => {
    const { world, store } = await hydratedStore({ [CANOPY_PATH]: fileText(CUSTOM) });
    // Another window rewrites the file after this one loaded it.
    world.files.set(CANOPY_PATH, fileText({ ...CUSTOM, system: { dockBadge: true, windowTitle: false } }));

    store.setStatusBarVisible(true);
    await store.flush();
    assert.equal(world.writes.length, 2);
    assert.deepEqual(world.canopyFile(), { ...CUSTOM, statusBar: { ...CUSTOM.statusBar, visible: true } });

    // A stale snapshot rejection is retried once with the file's current text.
    world.staleOnce();
    store.setPaneHeader({ position: "top" });
    await store.flush();
    assert.equal(world.writes.length, 4);
    assert.equal(world.canopyFile().paneHeader.position, "top");
  });

  it("refuses an edit made before its load completes, so the stored custom chips survive", async () => {
    const world = makeWorld({ [CANOPY_PATH]: fileText(CUSTOM) });
    const release = world.gate(CANOPY_PATH);
    const store = createCanopyStore(world.port);
    const hydrated = store.hydrate();

    // The composer opens before the file arrives: a whole-value chip edit computed from the
    // defaults, and a named action, would otherwise both write defaults over the stored chips.
    const before = store.get();
    assert.deepEqual(store.update({ ...before, statusBar: { ...before.statusBar, left: [] } }), DEFAULT_CANOPY_SETTINGS);
    assert.deepEqual(store.setSystem({ windowTitle: false }), DEFAULT_CANOPY_SETTINGS);
    const flushed = store.flush();
    await Promise.resolve();
    assert.deepEqual(world.writes, []);
    assert.deepEqual(world.publishes, []);
    assert.equal(world.dirtyCount(), 0);

    release();
    assert.deepEqual(await hydrated, CUSTOM);
    await flushed;
    assert.deepEqual(world.writes, []);
    assert.deepEqual(world.canopyFile(), CUSTOM);
    assert.deepEqual(store.get(), CUSTOM);

    // Once loaded, an edit applies over the stored chips and keeps the rest of them.
    store.setSystem({ windowTitle: false });
    await store.flush();
    assert.deepEqual(world.canopyFile(), { ...CUSTOM, system: { ...CUSTOM.system, windowTitle: false } });
  });

  it("refuses edits after a failed read, and loads on the next hydrate once the file reads again", async () => {
    const world = makeWorld({ [CANOPY_PATH]: fileText(CUSTOM) });
    world.failReads(CANOPY_PATH);
    const store = createCanopyStore(world.port);

    assert.deepEqual(await store.hydrate(), DEFAULT_CANOPY_SETTINGS);
    store.setStatusBarVisible(true);
    store.update({ paneHeader: { right: [] } });
    await store.flush();
    assert.deepEqual(world.writes, []);
    assert.deepEqual(world.publishes, []);
    assert.deepEqual(world.canopyFile(), CUSTOM);

    world.healReads(CANOPY_PATH);
    assert.deepEqual(await store.hydrate(), CUSTOM);
    store.setStatusBarVisible(true);
    await store.flush();
    assert.deepEqual(world.canopyFile(), { ...CUSTOM, statusBar: { ...CUSTOM.statusBar, visible: true } });
  });
});

describe("Canopy Store under `herdr-app check`", () => {
  it("a read-only store exposes defaults and never touches the disk", async () => {
    const world = makeWorld({ [CANOPY_PATH]: fileText(CUSTOM) });
    const store = createCanopyStore(world.port, { readOnly: true });

    assert.deepEqual(await store.hydrate(), DEFAULT_CANOPY_SETTINGS);
    assert.deepEqual(store.setStatusBarVisible(false), DEFAULT_CANOPY_SETTINGS);
    await store.flush();
    assert.deepEqual(world.reads, []);
    assert.deepEqual(world.writes, []);
    assert.deepEqual(world.publishes, []);
  });
});

describe("Canopy Store host port", () => {
  it("maps every port to the Herdr SDK API that serves it: `herdr` for files, shared keys, and the layout, `fs` for mkdir", async () => {
    const world = makeWorld({ [SETTINGS_PATH]: fileText({ canopy: CUSTOM }) });
    const layoutHost = makeLayoutHost();
    const calls = [];
    const record = (receiver, name, fn) => (...args) => {
      calls.push(`${receiver}.${name}`);
      return fn(...args);
    };
    // Only the SDK functions the adapter may use exist on these fakes; anything else throws.
    const herdr = {
      appHome: record("herdr", "appHome", world.port.appHome),
      readTextFile: record("herdr", "readTextFile", world.port.readTextFile),
      writeTextFile: record("herdr", "writeTextFile", world.port.writeTextFile),
      shared: record("herdr", "shared", world.port.shared),
      setShared: record("herdr", "setShared", world.port.setShared),
      layout: record("herdr", "layout", layoutHost.port.layout),
      run: record("herdr", "run", layoutHost.port.run),
    };
    const fs = { mkdir: record("fs", "mkdir", world.port.mkdir) };
    let dirty = 0;
    const store = createCanopyStore(canopyStorePort(herdr, fs, { onDirty: () => (dirty += 1) }), {
      root: {},
    });

    await store.hydrate();
    store.reconcileLayout();
    store.setStatusBarVisible(true);
    await store.flush();

    assert.deepEqual([...new Set(calls)].sort(), [
      "fs.mkdir",
      "herdr.appHome",
      "herdr.layout",
      "herdr.readTextFile",
      "herdr.run",
      "herdr.setShared",
      "herdr.shared",
      "herdr.writeTextFile",
    ]);
    assert.equal(dirty, 1);
    assert.equal(world.canopyFile().statusBar.visible, true);
    assert.deepEqual(
      layoutHost.runs.map((r) => r.cmd),
      ["layout.set", "layout.hide", "layout.show"],
    );
  });
});

/**
 * An Arbor-shaped layout: the Focus Dock (`arbor-dock`), then a tab block mounting the
 * `arbor-pane` header, then the `status` bar.
 */
function arborLayout() {
  return {
    id: "root",
    type: "column",
    movable: false,
    children: [
      { id: "tabs", type: "block", size: { px: 38 }, content: { mod: "arbor-dock" } },
      {
        id: "main",
        type: "block",
        content: {
          tab: "active",
          pane: {
            gap: 8,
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
      { id: "status", type: "block", size: { px: 28 }, content: { mod: "arbor-status" } },
    ],
  };
}

const mainPane = (layout) => layout.children.find((node) => node.id === "main").content.pane;

/** The live layout plus Herdr's `layout()` and `run()`, applying the three commands Canopy sends. */
function makeLayoutHost(initial = arborLayout()) {
  let current = initial;
  const runs = [];
  return {
    runs,
    current: () => current,
    port: {
      layout: () => JSON.parse(JSON.stringify(current)),
      run(cmd, args) {
        runs.push({ cmd, args });
        if (cmd === "layout.set") current = args.layout;
        if (cmd === "layout.hide" || cmd === "layout.show") {
          const node = current.children.find((child) => child.id === args.id);
          node.hidden = cmd === "layout.hide";
        }
        return null;
      },
    },
  };
}

describe("Canopy Store layout sync", () => {
  it("reconciles the layout with the stored settings, running only the commands it needs", async () => {
    const world = makeWorld({ [CANOPY_PATH]: fileText(CUSTOM) });
    const host = makeLayoutHost();
    const store = createCanopyStore({ ...world.port, ...host.port }, { root: {} });

    await store.hydrate();
    const commands = store.reconcileLayout();

    assert.deepEqual(
      host.runs.map((r) => r.cmd),
      ["layout.set", "layout.hide"],
    );
    assert.deepEqual(commands, host.runs);
    const header = mainPane(host.current()).header;
    assert.equal(header.position, "bottom");
    assert.equal(header.reveal, "hover");
    assert.equal(host.current().children.find((node) => node.id === "status").hidden, true);
  });

  it("runs no command when the layout already matches the stored settings", async () => {
    const world = makeWorld({ [CANOPY_PATH]: fileText(DEFAULT_CANOPY_SETTINGS) });
    const host = makeLayoutHost();
    const store = createCanopyStore({ ...world.port, ...host.port }, { root: {} });

    await store.hydrate();

    assert.deepEqual(store.reconcileLayout(), []);
    assert.deepEqual(host.runs, []);
  });

  it("reconciles at most once per window, however many mods hydrate a store in it", async () => {
    const world = makeWorld({ [CANOPY_PATH]: fileText(CUSTOM) });
    const host = makeLayoutHost();
    const windowVm = {};
    const sidebar = createCanopyStore({ ...world.port, ...host.port }, { root: windowVm });
    const paneHeader = createCanopyStore({ ...world.port, ...host.port }, { root: windowVm });
    const statusBar = createCanopyStore({ ...world.port, ...host.port }, { root: windowVm });

    // A store that has not loaded yet claims nothing.
    assert.deepEqual(paneHeader.reconcileLayout(), []);
    await Promise.all([sidebar.hydrate(), paneHeader.hydrate(), statusBar.hydrate()]);
    paneHeader.reconcileLayout();
    // The user puts the status bar back by hand: the other mods must not hide it again.
    host.port.run("layout.show", { id: "status" });
    const afterFirst = host.runs.length;
    assert.deepEqual(statusBar.reconcileLayout(), []);
    assert.deepEqual(sidebar.reconcileLayout(), []);
    assert.deepEqual(paneHeader.reconcileLayout(), []);

    assert.equal(afterFirst, 3);
    assert.equal(host.runs.length, afterFirst);

    // Another window runs its own VM and reconciles its own layout.
    const otherHost = makeLayoutHost();
    const otherWindow = createCanopyStore({ ...world.port, ...otherHost.port }, { root: {} });
    await otherWindow.hydrate();
    assert.deepEqual(
      otherWindow.reconcileLayout().map((c) => c.cmd),
      ["layout.set", "layout.hide"],
    );
  });

  it("applies each layout-affecting edit to the live layout, diff-guarded, and leaves chip edits off the layout", async () => {
    const world = makeWorld({ [CANOPY_PATH]: fileText(DEFAULT_CANOPY_SETTINGS) });
    const host = makeLayoutHost();
    const store = createCanopyStore({ ...world.port, ...host.port }, { root: {} });
    await store.hydrate();
    const cmds = () => host.runs.map((r) => r.cmd);

    store.setStatusBarVisible(false);
    store.setStatusBarVisible(false);
    assert.deepEqual(cmds(), ["layout.hide"]);

    store.setPaneHeader({ reveal: "hidden" });
    store.setPaneHeader({ reveal: "hidden" });
    assert.deepEqual(cmds(), ["layout.hide", "layout.set"]);
    assert.equal("header" in mainPane(host.current()), false);
    assert.equal(host.current().movable, true);

    store.update({ statusBar: { left: ["global.host"] } });
    store.setSystem({ dockBadge: false });
    assert.equal(host.runs.length, 2);

    store.resetDefaults();
    assert.deepEqual(cmds(), ["layout.hide", "layout.set", "layout.set", "layout.show"]);
    assert.equal(mainPane(host.current()).header.reveal, "always");
    assert.equal(host.current().movable, false);

    store.applyPreset("singleBar");
    assert.equal("header" in mainPane(host.current()), false);
    assert.equal(host.runs.length, 5);
  });
});


describe("Canopy Store reader start", () => {
  function fakeCx() {
    const tasks = [];
    const cx = {
      notified: 0,
      notify() {
        cx.notified += 1;
      },
      spawn(body) {
        tasks.push(Promise.resolve().then(() => body(cx)));
      },
      settle: () => Promise.all(tasks),
    };
    return cx;
  }

  it("hydrates in a task, reconciles the layout once loaded, then hands the task's cx back to redraw", async () => {
    const world = makeWorld({ [CANOPY_PATH]: fileText(CUSTOM) });
    const host = makeLayoutHost();
    const store = createCanopyStore({ ...world.port, ...host.port }, { root: {} });
    const cx = fakeCx();

    store.hydrateInTask(cx, { isLive: () => true, onHydrated: (taskCx) => taskCx.notify() });
    assert.deepEqual(store.get(), DEFAULT_CANOPY_SETTINGS, "nothing loads before the task runs");
    await cx.settle();

    assert.deepEqual(store.get(), CUSTOM);
    assert.deepEqual(host.runs.map((r) => r.cmd), ["layout.set", "layout.hide"]);
    assert.equal(cx.notified, 1);
  });

  it("neither reconciles nor redraws once the reader has closed during the load", async () => {
    const world = makeWorld({ [CANOPY_PATH]: fileText(CUSTOM) });
    const host = makeLayoutHost();
    const store = createCanopyStore({ ...world.port, ...host.port }, { root: {} });
    const cx = fakeCx();
    let live = true;

    store.hydrateInTask(cx, { isLive: () => live, onHydrated: (taskCx) => taskCx.notify() });
    live = false;
    await cx.settle();

    assert.deepEqual(store.get(), CUSTOM);
    assert.deepEqual(host.runs, []);
    assert.equal(cx.notified, 0);
  });
});
