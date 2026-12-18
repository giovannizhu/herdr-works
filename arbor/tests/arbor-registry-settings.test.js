import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  ARBOR_DATA_SUBDIR,
  DEFAULT_ARBOR_SETTINGS,
  SHARED_KEYS,
  createArborStorage,
  normalizeSettings,
} from "../mods/arbor-sidebar/core/storage.js";
import { createArborController } from "../mods/arbor-sidebar/core/controller.js";

function makeFakeFs(initialFiles = {}) {
  const files = new Map(Object.entries(initialFiles));
  const calls = { mkdir: [], read: [], write: [] };
  let failFirstWritePaths = new Set();

  const port = {
    appHome: () => "/fake/herdr-home",
    async mkdir(dir, opts) {
      calls.mkdir.push({ dir, opts });
    },
    async readTextFile(path) {
      calls.read.push(path);
      return files.has(path) ? files.get(path) : null;
    },
    async writeTextFile(path, text, expected) {
      calls.write.push({ path, text, expected });
      if (failFirstWritePaths.has(path)) {
        failFirstWritePaths.delete(path);
        throw new Error("stale snapshot");
      }
      const current = files.has(path) ? files.get(path) : null;
      if (current !== expected) {
        throw new Error(`CAS mismatch for ${path}`);
      }
      files.set(path, text);
      return null;
    },
  };

  return {
    port,
    files,
    calls,
    injectStaleOnce(path) {
      failFirstWritePaths.add(path);
    },
  };
}

describe("ArborStorage — persistent JSON storage under appHome()/data/herdr-works/arbor/", () => {
  it("loads clean spec defaults when files are missing or corrupt, and debounces + flushes atomic writes with CAS retry", async () => {
    const dir = `/fake/herdr-home/${ARBOR_DATA_SUBDIR}`;
    const regPath = `${dir}/registry.json`;
    const setPath = `${dir}/settings.json`;

    // Missing registry.json + corrupt settings.json -> clean defaults without throwing
    const fake = makeFakeFs({
      [setPath]: "{not valid json!!!",
    });

    const storage = createArborStorage(fake.port, { debounceMs: 25 });
    const loaded = await storage.load();

    assert.deepEqual(loaded.settings, {
      locale: "en",
      showInbox: true,
      showDormantWorkspaces: true,
      systemNotifications: true,
      dockMode: "single-row",
      dockRecentLimit: 3,
      dockRightZone: "tabs",
      defaultAgent: null,
    });
    assert.deepEqual(loaded.settings, DEFAULT_ARBOR_SETTINGS);
    assert.deepEqual(loaded.registry, { version: 1, workspaces: {} });

    // Schedule multiple rapid settings updates -> debounced into one write
    storage.scheduleSaveSettings({ ...DEFAULT_ARBOR_SETTINGS, showDormantWorkspaces: false });
    storage.scheduleSaveSettings({
      ...DEFAULT_ARBOR_SETTINGS,
      showDormantWorkspaces: false,
      dockMode: "multi-row",
    });

    // Inject a stale CAS error on first write to verify automatic re-read + CAS retry
    fake.injectStaleOnce(setPath);
    await storage.flush();

    assert.equal(fake.calls.mkdir.some((c) => c.dir === dir && c.opts?.recursive === true), true);
    const persistedSettings = JSON.parse(fake.files.get(setPath));
    assert.deepEqual(persistedSettings, {
      locale: "en",
      showInbox: true,
      showDormantWorkspaces: false,
      systemNotifications: true,
      dockMode: "multi-row",
      dockRecentLimit: 3,
      dockRightZone: "tabs",
      defaultAgent: null,
    });

    // Reloading from persisted disk returns exact saved state
    const storage2 = createArborStorage(fake.port, { debounceMs: 25 });
    const reloaded = await storage2.load();
    assert.deepEqual(reloaded.settings, persistedSettings);

    // Check-safe readOnly mode performs zero disk reads/writes
    const checkFake = makeFakeFs();
    const checkStorage = createArborStorage(checkFake.port, { readOnly: true });
    const checkLoaded = await checkStorage.load();
    assert.deepEqual(checkLoaded.settings, DEFAULT_ARBOR_SETTINGS);
    checkStorage.scheduleSaveRegistry({ version: 1, workspaces: { "local:/tmp": { key: "local:/tmp" } } });
    await checkStorage.flush();
    assert.equal(checkFake.calls.read.length, 0);
    assert.equal(checkFake.calls.write.length, 0);
    assert.equal(checkFake.calls.mkdir.length, 0);
    assert.equal(checkFake.files.has(regPath), false);
  });

  it("flushes pending writes directly in isolated close mode without waiting on a stalled earlier flush", async () => {
    const dir = `/fake/herdr-home/${ARBOR_DATA_SUBDIR}`;
    const setPath = `${dir}/settings.json`;
    const regPath = `${dir}/registry.json`;
    const files = new Map();
    let releaseStalledWrite;
    let firstSettingsWrite = true;

    const port = {
      appHome: () => "/fake/herdr-home",
      async mkdir() {},
      async readTextFile(path) {
        return files.has(path) ? files.get(path) : null;
      },
      async writeTextFile(path, text) {
        if (path === setPath && firstSettingsWrite) {
          firstSettingsWrite = false;
          await new Promise((resolve) => {
            releaseStalledWrite = resolve;
          });
        }
        files.set(path, text);
        return null;
      },
    };

    const storage = createArborStorage(port, { debounceMs: 25 });
    storage.scheduleSaveSettings({ ...DEFAULT_ARBOR_SETTINGS, showInbox: false });

    // Start an earlier background flush that stalls on settings.json
    const stalledFlush = storage.flush();
    // Queue a new registry write while the earlier flush is still in flight
    storage.scheduleSaveRegistry({
      version: 1,
      workspaces: {
        "local:/Users/alice/Projects/api": {
          key: "local:/Users/alice/Projects/api",
          machine: null,
          folder: "/Users/alice/Projects/api",
          name: "api",
          worktrees: [],
          lifecycle: "active",
          updateTime: 1000,
          pinnedOrder: null,
          archivedAt: null,
        },
      },
    });

    // Isolated close flush MUST complete immediately without awaiting stalledFlush!
    const outcome = await Promise.race([
      storage.flush({ isolated: true }).then(() => "flushed"),
      new Promise((resolve) => setTimeout(() => resolve("timed-out"), 50)),
    ]);
    assert.equal(outcome, "flushed");
    assert.equal(files.has(regPath), true);

    releaseStalledWrite();
    await stalledFlush;
  });
});

function makeControllerHost(fakeFs, overrides = {}) {
  const calls = {
    run: [],
    agentOrders: [],
    shared: new Map(),
    storage: new Map(),
    pickFolderResult: null,
  };
  const host = {
    appHome: fakeFs.port.appHome,
    mkdir: fakeFs.port.mkdir,
    readTextFile: fakeFs.port.readTextFile,
    writeTextFile: fakeFs.port.writeTextFile,
    run(cmd, args) {
      calls.run.push({ cmd, args });
    },
    setAgentOrder(ids) {
      calls.agentOrders.push([...ids]);
    },
    shared(key) {
      return calls.shared.get(key);
    },
    setShared(key, value) {
      calls.shared.set(key, value);
    },
    readStorage(key) {
      return calls.storage.get(key);
    },
    writeStorage(key, value) {
      calls.storage.set(key, value);
    },
    async pickFolder() {
      return calls.pickFolderResult;
    },
    ...overrides,
  };
  return { host, calls };
}

function makeSpace({ id, name, folder, machine = null, active = false, tabs = [] }) {
  return {
    id,
    index: 1,
    name,
    named: false,
    folder,
    machine,
    branch: null,
    active,
    status: null,
    tabs,
  };
}

describe("Arbor Settings and the legacy `canopy` field (Canopy Store seed, ADR 0019)", () => {
  const setPath = `/fake/herdr-home/${ARBOR_DATA_SUBDIR}/settings.json`;
  const legacyCanopy = {
    statusBar: { left: ["global.disk_net", "unknown.chip"], visible: false },
    paneHeader: { reveal: "hidden" },
    extra: [1, { kept: true }],
  };

  it("keeps an existing `canopy` field byte-for-byte across settings saves, from this and other instances", async () => {
    const original = `${JSON.stringify({ locale: "de", showInbox: true, canopy: legacyCanopy }, null, 2)}\n`;
    const legacyBlock = JSON.stringify(legacyCanopy, null, 2).replace(/\n/g, "\n  ");
    assert.ok(original.includes(legacyBlock));

    const fake = makeFakeFs({ [setPath]: original });
    const shared = new Map();
    const host = {
      ...fake.port,
      shared: (key) => shared.get(key),
      setShared: (key, value) => shared.set(key, value),
    };
    const controller = createArborController(host);
    await controller.loadPersistence();
    controller.registry.updateSettings({ showInbox: false });
    // Nobody edits the legacy field through Arbor Settings any more.
    controller.registry.updateSettings({ canopy: { statusBar: { visible: true } } });
    await controller.flushPersistence();
    const saved = fake.files.get(setPath);
    assert.equal(JSON.parse(saved).showInbox, false);
    assert.ok(saved.includes(legacyBlock), "legacy canopy block must survive verbatim");

    // An overlay instance that never loads (it adopts the shared settings) keeps it too.
    const overlay = createArborController(host);
    overlay.registry.updateSettings({ locale: "fr" });
    await overlay.flushPersistence();
    const savedByOverlay = fake.files.get(setPath);
    assert.equal(JSON.parse(savedByOverlay).locale, "fr");
    assert.ok(savedByOverlay.includes(legacyBlock));
  });

  it("keeps the `canopy` field when a settings edit made before the disk load is saved, before or after that load", async () => {
    const original = `${JSON.stringify({ locale: "de", showInbox: true, canopy: legacyCanopy }, null, 2)}\n`;
    const fake = makeFakeFs({ [setPath]: original });

    // The edit is flushed before the load ever runs.
    const early = createArborController(fake.port);
    early.registry.updateSettings({ showInbox: false });
    await early.flushPersistence();
    assert.equal(JSON.parse(fake.files.get(setPath)).showInbox, false);
    assert.deepEqual(JSON.parse(fake.files.get(setPath)).canopy, legacyCanopy);

    // The edit is still pending when the load completes, and the load persists it.
    fake.files.set(setPath, original);
    const pending = createArborController(fake.port);
    pending.registry.updateSettings({ locale: "fr" });
    await pending.loadPersistence();
    await pending.flushPersistence();
    assert.equal(JSON.parse(fake.files.get(setPath)).locale, "fr");
    assert.deepEqual(JSON.parse(fake.files.get(setPath)).canopy, legacyCanopy);
  });

  it("never adds a `canopy` field to a settings file that has none", async () => {
    const fake = makeFakeFs({ [setPath]: `${JSON.stringify({ locale: "en" }, null, 2)}\n` });
    const controller = createArborController(fake.port);
    await controller.loadPersistence();
    controller.registry.updateSettings({ showInbox: false });
    await controller.flushPersistence();
    assert.equal("canopy" in JSON.parse(fake.files.get(setPath)), false);
    assert.equal("canopy" in normalizeSettings({}), false);
    assert.equal("canopy" in DEFAULT_ARBOR_SETTINGS, false);
  });
});

describe("ArborController — persistent Workspace Registry and Dormant lifecycle", () => {
  it("auto-registers spaces and Folder Navigator picks, transitions closed Workspaces in-place to Dormant sorted alphabetically below active siblings, and persists across restarts", async () => {
    const fake = makeFakeFs();
    const { host, calls } = makeControllerHost(fake, {
      // Folder Navigator lists through exec: $HOME, resolved folder, then child folders.
      exec: async () => ({ code: 0, stdout: "/Users/alice\n/Users/alice/Projects/beta\n", stderr: "" }),
    });
    const controller = createArborController(host);
    await controller.loadPersistence();

    const baseSnap = {
      home: "/Users/alice",
      now: 1_700_000_000_000,
      panes: [],
      agents: [],
      machines: [{ name: null, layout: "ready" }],
    };

    // Open two projects: zebra and alpha -> both active, sorted alphabetically
    const vm1 = controller.sync({
      ...baseSnap,
      spaces: [
        makeSpace({ id: "sp-z", name: "zebra", folder: "/Users/alice/Projects/zebra", active: true }),
        makeSpace({ id: "sp-a", name: "alpha", folder: "/Users/alice/Projects/alpha" }),
      ],
    });
    assert.deepEqual(
      vm1.machines[0].nodes[0].children.map((w) => ({
        name: w.name,
        lifecycle: w.lifecycle,
        dormant: w.dormant,
      })),
      [
        { name: "alpha", lifecycle: "active", dormant: false },
        { name: "zebra", lifecycle: "active", dormant: false },
      ],
    );

    // Add a third folder via Folder Navigator (Enter -> terminal fallback, no agents installed)
    // -> recorded immediately even before space.new echoes in spaces()
    const nav = controller.createNavigator({
      mode: "navigator",
      path: "/Users/alice/Projects/beta",
      getSnapshot: () => ({ ...baseSnap, spaces: [] }),
    });
    await nav.start();
    await nav.land("agent");
    assert.deepEqual(calls.run.at(-1), {
      cmd: "space.new",
      args: { folder: "/Users/alice/Projects/beta", machine: "" },
    });

    // Close alpha's last tab (alpha disappears from spaces(), only zebra stays open).
    // alpha and beta remain in ~/Projects as Dormant Workspaces sorted alphabetically BELOW active zebra!
    const vm2 = controller.sync({
      ...baseSnap,
      now: 1_700_000_005_000,
      spaces: [
        makeSpace({ id: "sp-z", name: "zebra", folder: "/Users/alice/Projects/zebra", active: true }),
      ],
    });
    const dirChildren = vm2.machines[0].nodes[0].children;
    assert.deepEqual(
      dirChildren.map((w) => ({
        name: w.name,
        lifecycle: w.lifecycle,
        dormant: w.dormant,
        status: w.status,
        inlineBranch: w.inlineBranch,
      })),
      [
        { name: "zebra", lifecycle: "active", dormant: false, status: "idle", inlineBranch: null },
        { name: "alpha", lifecycle: "dormant", dormant: true, status: null, inlineBranch: null },
        { name: "beta", lifecycle: "dormant", dormant: true, status: null, inlineBranch: null },
      ],
    );

    // Clicking focusWorkspace on a Dormant Workspace does not call space.select on a dead space
    const runCountBefore = calls.run.length;
    controller.focusWorkspace(dirChildren[1]);
    assert.equal(calls.run.length, runCountBefore);

    // Explicitly waking a Dormant Workspace calls space.new with folder & machine:"" (or remote machine)
    controller.openWorkspace(dirChildren[1]);
    assert.deepEqual(calls.run.at(-1), {
      cmd: "space.new",
      args: { folder: "/Users/alice/Projects/alpha", machine: "" },
    });
    controller.openWorkspace({ folder: "/srv/app", machine: "build-box", name: "app" });
    assert.deepEqual(calls.run.at(-1), {
      cmd: "space.new",
      args: { folder: "/srv/app", machine: "build-box" },
    });

    // Persist to disk and simulate an app restart with zero open spaces
    await controller.flushPersistence();

    const { host: host2 } = makeControllerHost(fake);
    const restarted = createArborController(host2);
    await restarted.loadPersistence();

    const vmRestarted = restarted.sync({
      ...baseSnap,
      now: 1_700_000_010_000,
      spaces: [],
    });
    assert.equal(vmRestarted.machines[0].nodes[0].label, "~/Projects");
    assert.deepEqual(
      vmRestarted.machines[0].nodes[0].children.map((w) => ({
        name: w.name,
        lifecycle: w.lifecycle,
        dormant: w.dormant,
      })),
      [
        { name: "alpha", lifecycle: "dormant", dormant: true },
        { name: "beta", lifecycle: "dormant", dormant: true },
        { name: "zebra", lifecycle: "dormant", dormant: true },
      ],
    );

    // Re-opening alpha transitions it back to active above dormant beta & zebra
    const vmReopened = restarted.sync({
      ...baseSnap,
      now: 1_700_000_020_000,
      spaces: [makeSpace({ id: "sp-a2", name: "alpha", folder: "/Users/alice/Projects/alpha", active: true })],
    });
    assert.deepEqual(
      vmReopened.machines[0].nodes[0].children.map((w) => ({ name: w.name, lifecycle: w.lifecycle })),
      [
        { name: "alpha", lifecycle: "active" },
        { name: "beta", lifecycle: "dormant" },
        { name: "zebra", lifecycle: "dormant" },
      ],
    );
  });

  it("affiliates linked worktrees to their main repo root in the registry without leaving duplicate worktree Dormant entries", async () => {
    const fake = makeFakeFs();
    const { host } = makeControllerHost(fake, {
      async exec(cmd, args, opts) {
        assert.equal(cmd, "git");
        if (opts.cwd === "/Users/alice/worktrees/api-feat") {
          if (args.includes("--show-toplevel")) {
            return {
              code: 0,
              stdout: "/Users/alice/worktrees/api-feat\n/Users/alice/Projects/api/.git\n/Users/alice/Projects/api/.git/worktrees/api-feat\n",
              stderr: "",
            };
          }
          return { code: 0, stdout: "feat/login\n", stderr: "" };
        }
        return { code: 128, stdout: "", stderr: "fatal: not a git repository" };
      },
    });
    const controller = createArborController(host);
    await controller.loadPersistence();

    const snapOpen = {
      home: "/Users/alice",
      now: 1_700_000_000_000,
      spaces: [
        makeSpace({ id: "sp-wt", name: "api-feat", folder: "/Users/alice/worktrees/api-feat", active: true }),
      ],
      panes: [],
      agents: [],
      machines: [{ name: null, layout: "ready" }],
    };

    // First sync before Git resolves sees worktree folder; then Git resolves and affiliates to main repo root
    controller.sync(snapOpen);
    await controller.refreshGit(snapOpen);
    const vmResolved = controller.sync(snapOpen);
    assert.equal(vmResolved.machines[0].nodes.length, 1);
    assert.equal(vmResolved.machines[0].nodes[0].label, "~/Projects");
    assert.equal(vmResolved.machines[0].nodes[0].children.length, 1);
    assert.equal(vmResolved.machines[0].nodes[0].children[0].key, "local:/Users/alice/Projects/api");

    // Closing the worktree space leaves ONLY the main repo root as a single Dormant Workspace (no duplicate under ~/worktrees!)
    const vmClosed = controller.sync({ ...snapOpen, spaces: [] });
    assert.equal(vmClosed.machines[0].nodes.length, 1);
    assert.equal(vmClosed.machines[0].nodes[0].label, "~/Projects");
    assert.deepEqual(
      vmClosed.machines[0].nodes[0].children.map((w) => ({
        key: w.key,
        name: w.name,
        lifecycle: w.lifecycle,
        dormant: w.dormant,
        inlineBranch: w.inlineBranch,
      })),
      [
        {
          key: "local:/Users/alice/Projects/api",
          name: "api",
          lifecycle: "dormant",
          dormant: true,
          inlineBranch: null,
        },
      ],
    );
  });

  it("deduplicates symlinked linked-worktree paths (e.g. macOS /tmp vs /private/tmp) without leaving ghost Dormant entries", async () => {
    const fake = makeFakeFs();
    const { host } = makeControllerHost(fake, {
      async exec(cmd, args, opts) {
        assert.equal(cmd, "git");
        if (opts.cwd === "/tmp/api-feat") {
          if (args.includes("--show-toplevel")) {
            return {
              code: 0,
              stdout: "/private/tmp/api-feat\n/Users/alice/Projects/api/.git\n/Users/alice/Projects/api/.git/worktrees/api-feat\n",
              stderr: "",
            };
          }
          return { code: 0, stdout: "feat/oauth-pkce\n", stderr: "" };
        }
        return { code: 128, stdout: "", stderr: "fatal: not a git repository" };
      },
    });
    const controller = createArborController(host);
    await controller.loadPersistence();

    const snapOpen = {
      home: "/Users/alice",
      now: 1_700_000_000_000,
      spaces: [
        makeSpace({ id: "sp-wt", name: "api-feat", folder: "/tmp/api-feat", active: true }),
      ],
      panes: [],
      agents: [],
      machines: [{ name: null, layout: "ready" }],
    };

    // First sync before Git resolves registers raw `/tmp/api-feat`; once Git resolves
    // `--show-toplevel` as `/private/tmp/api-feat`, BOTH symlink and canonical paths are pruned.
    controller.sync(snapOpen);
    await controller.refreshGit(snapOpen);
    const vmResolved = controller.sync(snapOpen);
    assert.equal(vmResolved.machines[0].nodes.length, 1);
    assert.equal(vmResolved.machines[0].nodes[0].label, "~/Projects");
    assert.equal(vmResolved.machines[0].nodes[0].children.length, 1);
    assert.equal(vmResolved.machines[0].nodes[0].children[0].key, "local:/Users/alice/Projects/api");
  });
});

describe("ArborController — Archive / Unarchive / Forget, Dormant visibility, and cross-instance shared sync", () => {
  it("archives Workspaces without deleting disk files, clears pins, auto-unarchives on re-open, and supports Unarchive (dormant or active) and Forget", async () => {
    const fake = makeFakeFs();
    const sharedMap = new Map();
    sharedMap.set("herdr-works.arbor.pins", [
      { kind: "workspace", key: "local:/Users/alice/Projects/alpha" },
      { kind: "workspace", key: "local:/Users/alice/Projects/beta" },
    ]);

    const makeSharedHost = () =>
      makeControllerHost(fake, {
        shared: (k) => sharedMap.get(k),
        setShared: (k, v) => sharedMap.set(k, v),
      });

    const main = makeSharedHost();
    const controller = createArborController(main.host);
    await controller.loadPersistence();

    const baseSnap = {
      home: "/Users/alice",
      now: 2_000_000,
      panes: [],
      agents: [],
      machines: [{ name: null, layout: "ready" }],
    };

    const snapBoth = {
      ...baseSnap,
      spaces: [
        makeSpace({ id: "sp-a", name: "alpha", folder: "/Users/alice/Projects/alpha", active: true }),
        makeSpace({ id: "sp-b", name: "beta", folder: "/Users/alice/Projects/beta" }),
      ],
    };
    controller.sync(snapBoth);

    // Archive active alpha from a separate overlay instance sharing `shared("herdr-works.arbor.*")`
    const overlay = makeSharedHost();
    const overlayCtrl = createArborController(overlay.host);
    const archivedOk = overlayCtrl.archiveWorkspace("local:/Users/alice/Projects/alpha", snapBoth);
    assert.equal(archivedOk, true);
    await overlayCtrl.flushPersistence();

    // Pin for alpha was cleared while beta's pin remains intact
    assert.deepEqual(sharedMap.get("herdr-works.arbor.pins"), [
      { kind: "workspace", key: "local:/Users/alice/Projects/beta" },
    ]);

    // Main sidebar immediately hides archived alpha even while sp-a is still open, and lists it under archivedWorkspaces
    const vmAfterArchive = controller.sync(snapBoth);
    assert.deepEqual(
      vmAfterArchive.machines[0].nodes[0].children.map((w) => w.name),
      ["beta"],
    );
    assert.deepEqual(
      vmAfterArchive.archivedWorkspaces.map((w) => ({ key: w.key, name: w.name, displayPath: w.displayPath })),
      [{ key: "local:/Users/alice/Projects/alpha", name: "alpha", displayPath: "~/Projects/alpha" }],
    );

    // Unarchive from overlay while sp-a is STILL open -> restores directly to "active"; beta is
    // still pinned, so it stays at the top of the Directory Group (ADR 0009)
    overlayCtrl.unarchiveWorkspace("local:/Users/alice/Projects/alpha", snapBoth);
    const vmUnarchivedActive = controller.sync(snapBoth);
    assert.deepEqual(
      vmUnarchivedActive.machines[0].nodes[0].children.map((w) => ({ name: w.name, lifecycle: w.lifecycle })),
      [
        { name: "beta", lifecycle: "active" },
        { name: "alpha", lifecycle: "active" },
      ],
    );

    // Close alpha (becomes dormant), then archive it
    const snapOnlyBeta = { ...baseSnap, spaces: [snapBoth.spaces[1]] };
    controller.sync(snapOnlyBeta);
    overlayCtrl.archiveWorkspace("local:/Users/alice/Projects/alpha", snapOnlyBeta);
    const vmArchivedDormant = controller.sync(snapOnlyBeta);
    assert.deepEqual(vmArchivedDormant.machines[0].nodes[0].children.map((w) => w.name), ["beta"]);
    assert.equal(vmArchivedDormant.archivedWorkspaces.length, 1);

    // Unarchive while closed -> restores to "dormant" below active beta
    overlayCtrl.unarchiveWorkspace("local:/Users/alice/Projects/alpha", snapOnlyBeta);
    const vmUnarchivedDormant = controller.sync(snapOnlyBeta);
    assert.deepEqual(
      vmUnarchivedDormant.machines[0].nodes[0].children.map((w) => ({ name: w.name, lifecycle: w.lifecycle })),
      [
        { name: "beta", lifecycle: "active" },
        { name: "alpha", lifecycle: "dormant" },
      ],
    );

    // Archive again, then re-open folder in Herdr -> automatically unarchives to "active"!
    overlayCtrl.archiveWorkspace("local:/Users/alice/Projects/alpha", snapOnlyBeta);
    controller.sync(snapOnlyBeta);
    const vmAutoUnarchived = controller.sync({
      ...baseSnap,
      spaces: [
        snapBoth.spaces[1],
        makeSpace({ id: "sp-a-reopened", name: "alpha", folder: "/Users/alice/Projects/alpha" }),
      ],
    });
    assert.deepEqual(
      vmAutoUnarchived.machines[0].nodes[0].children.map((w) => ({ name: w.name, lifecycle: w.lifecycle })),
      [
        { name: "beta", lifecycle: "active" },
        { name: "alpha", lifecycle: "active" },
      ],
    );
    assert.equal(vmAutoUnarchived.archivedWorkspaces.length, 0);

    // Archive beta (closed) and Forget it -> permanently deleted from registry without touching disk
    const snapNone = { ...baseSnap, spaces: [] };
    controller.sync(snapNone);
    overlayCtrl.archiveWorkspace("local:/Users/alice/Projects/beta", snapNone);
    assert.equal(overlayCtrl.forgetWorkspace("local:/Users/alice/Projects/beta"), true);
    await overlayCtrl.flushPersistence();

    const vmForgotten = controller.sync(snapNone);
    assert.deepEqual(
      vmForgotten.machines[0].nodes[0].children.map((w) => w.name),
      ["alpha"],
    );
    assert.equal(vmForgotten.archivedWorkspaces.length, 0);
    assert.equal(main.calls.run.length, 0);
  });

  it("toggles showDormantWorkspaces live across instances via shared and persists across restarts", async () => {
    const fake = makeFakeFs();
    const sharedMap = new Map();
    const makeSharedHost = () =>
      makeControllerHost(fake, {
        shared: (k) => sharedMap.get(k),
        setShared: (k, v) => sharedMap.set(k, v),
      });

    const main = makeSharedHost();
    const sidebarCtrl = createArborController(main.host);
    await sidebarCtrl.loadPersistence();

    const snapActive = {
      home: "/Users/alice",
      now: 3_000_000,
      spaces: [
        makeSpace({ id: "sp-a", name: "api", folder: "/Users/alice/Projects/work/api", active: true }),
        makeSpace({ id: "sp-b", name: "blog", folder: "/Users/alice/Projects/personal/blog" }),
        makeSpace({ id: "sp-r", name: "srv", folder: "/srv/app", machine: "build-box" }),
      ],
      panes: [],
      agents: [],
      machines: [{ name: null, layout: "ready" }],
      remoteMachines: [],
    };
    sidebarCtrl.sync(snapActive);

    // Close blog and remote srv -> both become dormant while api remains active
    const snapDormant = {
      ...snapActive,
      spaces: [snapActive.spaces[0]],
    };
    const vmShown = sidebarCtrl.sync(snapDormant);
    assert.equal(vmShown.showMachineHeaders, true);
    assert.equal(vmShown.dormantCount, 2);
    assert.equal(vmShown.machines[0].nodes[0].label, "~/Projects");

    // Settings overlay toggles showDormantWorkspaces -> false
    const overlay = makeSharedHost();
    const settingsCtrl = createArborController(overlay.host);
    settingsCtrl.registry.updateSettings({ showDormantWorkspaces: false });
    await Promise.all([sidebarCtrl.flushPersistence(), settingsCtrl.flushPersistence()]);

    // Main sidebar immediately hides dormant workspaces & re-compacts ~/Projects/work
    const vmHidden = sidebarCtrl.sync(snapDormant);
    assert.equal(vmHidden.settings.showDormantWorkspaces, false);
    assert.equal(vmHidden.showMachineHeaders, false);
    assert.equal(vmHidden.machines[0].nodes.length, 1);
    assert.equal(vmHidden.machines[0].nodes[0].label, "~/Projects/work");
    assert.deepEqual(
      vmHidden.machines[0].nodes[0].children.map((w) => w.name),
      ["api"],
    );

    // Restarted sidebar loads persisted showDormantWorkspaces === false from settings.json
    const freshShared = new Map();
    const restartedHost = makeControllerHost(fake, {
      shared: (k) => freshShared.get(k),
      setShared: (k, v) => freshShared.set(k, v),
    });
    const restartedCtrl = createArborController(restartedHost.host);
    await restartedCtrl.loadPersistence();
    assert.equal(restartedCtrl.registry.getSettings().showDormantWorkspaces, false);

    // Toggle back to true -> dormant workspaces reappear immediately
    restartedCtrl.registry.updateSettings({ showDormantWorkspaces: true });
    const vmRestored = restartedCtrl.sync(snapDormant);
    assert.equal(vmRestored.settings.showDormantWorkspaces, true);
    assert.equal(vmRestored.showMachineHeaders, true);
    assert.equal(vmRestored.machines[0].nodes[0].label, "~/Projects");
  });

  it("detects open linked worktrees during overlay archive/unarchive even without local gitResolver cache", async () => {
    const fake = makeFakeFs();
    const sharedMap = new Map();
    const main = makeControllerHost(fake, {
      shared: (k) => sharedMap.get(k),
      setShared: (k, v) => sharedMap.set(k, v),
      async exec(_cmd, args, opts) {
        if (opts.cwd === "/Users/alice/worktrees/api-feat" && args.includes("--show-toplevel")) {
          return {
            code: 0,
            stdout: "/Users/alice/worktrees/api-feat\n/Users/alice/Projects/api/.git\n/Users/alice/Projects/api/.git/worktrees/api-feat\n",
            stderr: "",
          };
        }
        return { code: 0, stdout: "feat/x\n", stderr: "" };
      },
    });
    const mainCtrl = createArborController(main.host);
    await mainCtrl.loadPersistence();

    const snapWt = {
      home: "/Users/alice",
      now: 4_000_000,
      spaces: [makeSpace({ id: "sp-wt", name: "api-feat", folder: "/Users/alice/worktrees/api-feat", active: true })],
      panes: [],
      agents: [],
      machines: [{ name: null, layout: "ready" }],
    };
    await mainCtrl.refreshGit(snapWt);
    mainCtrl.sync(snapWt);

    // Overlay controller has NO gitResolver cache, yet archiving & unarchiving recognizes the open linked worktree!
    const overlay = makeControllerHost(fake, {
      shared: (k) => sharedMap.get(k),
      setShared: (k, v) => sharedMap.set(k, v),
    });
    const overlayCtrl = createArborController(overlay.host);
    overlayCtrl.archiveWorkspace("local:/Users/alice/Projects/api", snapWt);

    // Main sidebar hides it even while sp-wt is still open
    const vmArchived = mainCtrl.sync(snapWt);
    assert.equal(vmArchived.machines[0].nodes.length, 0);

    // Unarchiving from overlay while sp-wt is open restores directly to active!
    overlayCtrl.unarchiveWorkspace("local:/Users/alice/Projects/api", snapWt);
    const vmRestored = mainCtrl.sync(snapWt);
    assert.equal(vmRestored.machines[0].nodes[0].children[0].lifecycle, "active");
  });

  it("preserves persisted dormant and archived workspaces on disk when sync() runs before loadPersistence() resolves", async () => {
    const dir = `/fake/herdr-home/${ARBOR_DATA_SUBDIR}`;
    const regPath = `${dir}/registry.json`;
    const initialRegistry = {
      version: 1,
      workspaces: {
        "local:/Users/alice/Projects/live-app": {
          key: "local:/Users/alice/Projects/live-app",
          machine: null,
          folder: "/Users/alice/Projects/live-app",
          name: "live-app",
          worktrees: [],
          lifecycle: "dormant",
          updateTime: 1_000,
          pinnedOrder: null,
          archivedAt: null,
        },
        "local:/Users/alice/Projects/dormant-app": {
          key: "local:/Users/alice/Projects/dormant-app",
          machine: null,
          folder: "/Users/alice/Projects/dormant-app",
          name: "dormant-app",
          worktrees: [],
          lifecycle: "dormant",
          updateTime: 900,
          pinnedOrder: 0,
          archivedAt: null,
        },
        "local:/Users/alice/Projects/archived-app": {
          key: "local:/Users/alice/Projects/archived-app",
          machine: null,
          folder: "/Users/alice/Projects/archived-app",
          name: "archived-app",
          worktrees: [],
          lifecycle: "archived",
          updateTime: 800,
          pinnedOrder: null,
          archivedAt: 850,
        },
      },
    };

    const fake = makeFakeFs({
      [regPath]: `${JSON.stringify(initialRegistry, null, 2)}\n`,
    });
    const { host } = makeControllerHost(fake);
    const controller = createArborController(host);

    const startupSnap = {
      home: "/Users/alice",
      now: 5_000_000,
      spaces: [
        makeSpace({
          id: "sp-live",
          name: "live-app",
          folder: "/Users/alice/Projects/live-app",
          active: true,
        }),
      ],
      panes: [],
      agents: [],
      machines: [{ name: null, layout: "ready" }],
    };

    // Simulate startup render() calling sync() BEFORE loadPersistence() resolves
    controller.sync(startupSnap);
    await controller.loadPersistence();

    // Debounced flush fires 250ms later -> MUST NOT overwrite registry.json with only live-app!
    await controller.flushPersistence();

    const persisted = JSON.parse(fake.files.get(regPath));
    assert.deepEqual(Object.keys(persisted.workspaces).sort(), [
      "local:/Users/alice/Projects/archived-app",
      "local:/Users/alice/Projects/dormant-app",
      "local:/Users/alice/Projects/live-app",
    ]);
    assert.equal(persisted.workspaces["local:/Users/alice/Projects/live-app"].lifecycle, "active");
    assert.equal(persisted.workspaces["local:/Users/alice/Projects/dormant-app"].lifecycle, "dormant");
    // The legacy per-entry pinnedOrder migrates into the one durable pin list (ADR 0011).
    assert.deepEqual(
      persisted.pins.map((p) => [p.kind, p.key]),
      [["workspace", "local:/Users/alice/Projects/dormant-app"]],
    );
    assert.equal(persisted.workspaces["local:/Users/alice/Projects/dormant-app"].pinnedOrder, null);
    assert.equal(persisted.workspaces["local:/Users/alice/Projects/archived-app"].lifecycle, "archived");
  });

  it("persists collapsed UI flags (workspaces, branch groups, directory groups, machines, Child Terminals) in registry.json across restarts even with empty localStorage", async () => {
    const fake = makeFakeFs();
    const dir = `/fake/herdr-home/${ARBOR_DATA_SUBDIR}`;
    const regPath = `${dir}/registry.json`;

    const gitExec = async (_cmd, args, opts) => {
      if (args.includes("--show-toplevel")) {
        if (opts.cwd === "/Users/alice/Projects/api") {
          return {
            code: 0,
            stdout: "/Users/alice/Projects/api\n/Users/alice/Projects/api/.git\n/Users/alice/Projects/api/.git\n",
            stderr: "",
          };
        }
        if (opts.cwd === "/Users/alice/worktrees/api-feat") {
          return {
            code: 0,
            stdout: "/Users/alice/worktrees/api-feat\n/Users/alice/Projects/api/.git\n/Users/alice/Projects/api/.git/worktrees/api-feat\n",
            stderr: "",
          };
        }
      }
      if (opts.cwd === "/Users/alice/worktrees/api-feat") {
        return { code: 0, stdout: "feat/ui\n", stderr: "" };
      }
      return { code: 0, stdout: "main\n", stderr: "" };
    };

    const { host } = makeControllerHost(fake, { exec: gitExec });
    const ctrl1 = createArborController(host);
    await ctrl1.loadPersistence();

    const snap = {
      home: "/Users/alice",
      now: 6_000_000,
      spaces: [
        makeSpace({
          id: "sp-main",
          name: "api",
          folder: "/Users/alice/Projects/api",
          active: true,
          tabs: [{ id: "tab-1", index: 1, name: "Claude", named: false, active: true, status: "working", panes: 1 }],
        }),
        makeSpace({
          id: "sp-wt",
          name: "api-feat",
          folder: "/Users/alice/worktrees/api-feat",
          tabs: [{ id: "tab-2", index: 1, name: "Codex", named: false, active: false, status: "idle", panes: 1 }],
        }),
        makeSpace({
          id: "sp-remote",
          name: "srv",
          folder: "/srv/app",
          machine: "build-box",
          tabs: [],
        }),
      ],
      panes: [
        { pane: "p1", terminal: "t1", tab: "tab-1", title: "Root task", cwd: "/Users/alice/Projects/api", status: "working", program: { key: "claude", name: "Claude Code", agent: true }, focused: true },
        { pane: "p2", terminal: "t2", tab: "tab-2", title: "Feat task", cwd: "/Users/alice/worktrees/api-feat", status: "idle", program: { key: "codex", name: "Codex", agent: true }, focused: false },
      ],
      agents: [],
      terminals: [
        { address: "t1", argv: ["claude"], cwd: "/Users/alice/Projects/api", state: "live", status: "working", parent: null },
        { address: "t1-sub", argv: ["claude"], cwd: "/Users/alice/Projects/api", state: "live", status: "working", parent: "t1", name: "helper" },
      ],
      machines: [
        { name: null, layout: "ready" },
        { name: "build-box", layout: "ready" },
      ],
    };

    await ctrl1.refreshGit(snap);
    const vm1 = ctrl1.sync(snap);
    const groupKey = vm1.machines[0].nodes[0].key;
    const ws = vm1.machines[0].nodes[0].children[0];
    const featBranchKey = ws.branchGroups.find((bg) => bg.branch === "feat/ui").key;

    ctrl1.toggleBranchGroup(featBranchKey);
    ctrl1.toggleWorkspace(ws.key);
    ctrl1.toggleDirectoryGroup(groupKey);
    ctrl1.toggleMachine("build-box");
    ctrl1.toggleSessionChildTerminals("tab-1");
    await ctrl1.flushPersistence();

    const persisted = JSON.parse(fake.files.get(regPath));
    assert.equal(persisted.workspaces[ws.key].collapsed, true);
    assert.deepEqual(persisted.workspaces[ws.key].collapsedBranches, [featBranchKey]);
    assert.deepEqual(persisted.collapsedGroups, [groupKey]);
    assert.deepEqual(persisted.collapsedMachines, ["build-box"]);
    assert.deepEqual(persisted.collapsedChildTerminals, ["tab-1"]);

    // Restart with a brand-new host whose localStorage is completely empty!
    const { host: freshHost } = makeControllerHost(fake, { exec: gitExec });
    const ctrl2 = createArborController(freshHost);
    await ctrl2.loadPersistence();
    await ctrl2.refreshGit(snap);

    const vmRestored = ctrl2.sync(snap);
    assert.equal(vmRestored.machines[0].nodes[0].collapsed, true);
    assert.equal(vmRestored.machines.find((m) => m.id === "build-box").collapsed, true);

    // Unfold directory group -> Workspace is still collapsed from registry.json
    ctrl2.toggleDirectoryGroup(groupKey);
    const vmGroupOpen = ctrl2.sync(snap);
    const restoredWs = vmGroupOpen.machines[0].nodes[0].children[0];
    assert.equal(restoredWs.collapsed, true);

    // Unfold Workspace -> feat/ui Branch Group and tab-1 Child Terminals are still collapsed from registry.json
    ctrl2.toggleWorkspace(ws.key);
    const vmWsOpen = ctrl2.sync(snap);
    const openWs = vmWsOpen.machines[0].nodes[0].children[0];
    assert.equal(openWs.branchGroups.find((bg) => bg.branch === "feat/ui").collapsed, true);
    const mainBg = openWs.branchGroups.find((bg) => bg.branch === "main");
    assert.equal(mainBg.sessions[0].childTerminals.folded, true);
  });

  it("guards Archived Workspaces Forget button with inline two-step Confirm? confirmation in settings-dialog.js", async () => {
    const fs = await import("node:fs");
    // Forget is an always-guarded Confirm Guard target; its lifecycle is covered in
    // arbor-confirm-guard.test.js. This checks the dialog wiring.
    const dialogJs = fs.readFileSync(
      new URL("../mods/arbor-sidebar/settings-dialog.js", import.meta.url),
      "utf8",
    );
    assert.match(dialogJs, /tr\("settings\.archived\.confirmForget"\)/);
    assert.match(dialogJs, /alwaysGuardedTarget\(ws\.key\)/);
    assert.match(dialogJs, /forgetGuard\?\.step\(forgetTarget,/);
    assert.match(dialogJs, /controller\.forgetWorkspace\(ws\.key\)/);
    assert.match(dialogJs, /forgetGuard\?\.hover\(forgetTarget\.key,\s*hovered\)/);
  });

  it("defaults systemNotifications to true, normalizes corrupt/non-boolean values, broadcasts via shared settings, persists client-locally, and never writes to the Host Sidecar", async () => {
    assert.equal(DEFAULT_ARBOR_SETTINGS.systemNotifications, true);
    assert.equal(normalizeSettings(null).systemNotifications, true);
    assert.equal(normalizeSettings({}).systemNotifications, true);
    assert.equal(normalizeSettings({ systemNotifications: false }).systemNotifications, false);
    assert.equal(normalizeSettings({ systemNotifications: true }).systemNotifications, true);
    for (const invalid of ["false", "true", 0, 1, null, undefined, {}, []]) {
      assert.equal(
        normalizeSettings({ systemNotifications: invalid }).systemNotifications,
        true,
        `expected non-boolean ${JSON.stringify(invalid)} to normalize to true`,
      );
    }

    const dir = `/fake/herdr-home/${ARBOR_DATA_SUBDIR}`;
    const setPath = `${dir}/settings.json`;
    const sidecarPath = "/Users/alice/.config/herdr-core/herdr-works-arbor.json";
    const fake = makeFakeFs({
      [setPath]: JSON.stringify({ systemNotifications: "false" }),
    });
    const sharedMap = new Map();
    const execCalls = [];
    const { host } = makeControllerHost(fake, {
      home: () => "/Users/alice",
      shared: (k) => sharedMap.get(k),
      setShared: (k, v) => sharedMap.set(k, v),
      exec: async (cmd, args, opts) => {
        execCalls.push({ cmd, args, opts });
        return { code: 0, stdout: "", stderr: "" };
      },
    });

    const controller = createArborController(host);
    await controller.loadPersistence();
    assert.equal(controller.registry.getSettings().systemNotifications, true);
    assert.equal(sharedMap.get(SHARED_KEYS.SETTINGS)?.systemNotifications, true);

    controller.registry.updateSettings({ systemNotifications: false });
    assert.equal(controller.registry.getSettings().systemNotifications, false);
    assert.equal(sharedMap.get(SHARED_KEYS.SETTINGS)?.systemNotifications, false);

    await controller.flushPersistence();
    const persisted = JSON.parse(fake.files.get(setPath));
    assert.equal(persisted.systemNotifications, false);

    // Strictly client-local: never written to Host Sidecar (`herdr-works-arbor.json`) locally or via exec
    assert.equal(fake.files.has(sidecarPath), false);
    assert.equal(
      fake.calls.write.some((w) => w.path.includes("herdr-works-arbor.json")),
      false,
    );
    assert.equal(
      execCalls.some((c) => JSON.stringify(c.args).includes("herdr-works-arbor.json")),
      false,
    );
  });
  it("keeps Child Terminal fold state persisted under the pre-rename keys after the upgrade", async () => {
    const dir = `/fake/herdr-home/${ARBOR_DATA_SUBDIR}`;
    // A registry written before the rename: folded Sessions under `collapsedSubAgents`.
    const fake = makeFakeFs({
      [`${dir}/registry.json`]: JSON.stringify({ version: 1, workspaces: {}, collapsedSubAgents: ["tab-1"] }),
    });
    const { host, calls } = makeControllerHost(fake, {
      layoutOptions: () => ({ child_terminals: "folded" }),
    });
    // localStorage mirrors written before the rename.
    calls.storage.set("arbor.collapsedSubAgents", ["tab-2"]);
    // tab-1 is also expanded locally, so only the registry's collapse can fold it.
    calls.storage.set("arbor.expandedSubAgents", ["tab-1", "tab-3"]);

    const ctrl = createArborController(host);
    await ctrl.loadPersistence();
    const tabIds = ["tab-1", "tab-2", "tab-3", "tab-4"];
    const snap = {
      home: "/Users/alice",
      now: 6_000_000,
      spaces: [
        makeSpace({
          id: "sp-main",
          name: "api",
          folder: "/Users/alice/Projects/api",
          active: true,
          tabs: tabIds.map((id, i) => ({ id, index: i + 1, name: "zsh", named: false, active: i === 0, status: "idle", panes: 1 })),
        }),
      ],
      panes: tabIds.map((tab, i) => ({ pane: `p${i}`, terminal: `t${i}`, tab, title: "zsh", cwd: "/Users/alice/Projects/api", status: "idle", focused: i === 0 })),
      agents: [],
      terminals: tabIds.flatMap((_, i) => [
        { address: `t${i}`, argv: ["zsh"], cwd: "/Users/alice/Projects/api", state: "live", status: "idle", parent: null },
        { address: `t${i}-child`, argv: ["zsh"], cwd: "/Users/alice/Projects/api", state: "live", status: "idle", parent: `t${i}` },
      ]),
      machines: [{ name: null, layout: "ready" }],
    };

    const sessions = [];
    const walk = (node) => {
      if (!node || typeof node !== "object") return;
      if (Array.isArray(node)) return node.forEach(walk);
      if (node.kind === "session") sessions.push(node);
      for (const value of Object.values(node)) walk(value);
    };
    walk(ctrl.sync(snap));
    const folded = (key) => sessions.find((s) => s.key === key)?.childTerminals?.folded;
    assert.equal(folded("tab-1"), true, "registry collapsedSubAgents still folds tab-1");
    assert.equal(folded("tab-2"), true, "localStorage arbor.collapsedSubAgents still folds tab-2");
    assert.equal(folded("tab-3"), false, "localStorage arbor.expandedSubAgents still opens tab-3");
    assert.equal(folded("tab-4"), true, "an untouched Session follows the folded default");
  });
});
