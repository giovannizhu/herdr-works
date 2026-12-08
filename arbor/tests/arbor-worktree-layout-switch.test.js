import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createArborController } from "../mods/arbor-sidebar/core/controller.js";
import {
  DEFAULT_LOCAL_GIT_TIMEOUT_MS,
  DEFAULT_REMOTE_GIT_TIMEOUT_MS,
  DEFAULT_STALE_INFLIGHT_MS,
  MAX_GIT_CONCURRENCY,
  createGitResolver,
  gitPlaceKey,
} from "../mods/arbor-sidebar/core/git-resolver.js";
import { ARBOR_DATA_SUBDIR, SHARED_KEYS } from "../mods/arbor-sidebar/core/storage.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const sidebarDir = path.resolve(here, "..", "mods", "arbor-sidebar");

function makeProgram(key, name, agent = true) {
  return {
    key,
    name,
    icon: agent ? `icons/${key}.svg` : "icons/shell.svg",
    tint: true,
    tile: null,
    color: null,
    shell: !agent,
    agent,
  };
}

function makeSpace({
  id,
  name,
  folder,
  machine = null,
  active = false,
  named = false,
  branch = null,
  tabs = [],
}) {
  return {
    id,
    index: 1,
    name,
    named,
    folder,
    machine,
    branch,
    active,
    status: null,
    tabs,
  };
}

function makeFakeFs(initialFiles = {}) {
  const files = new Map(Object.entries(initialFiles));
  return {
    files,
    port: {
      appHome: () => "/fake/herdr-home",
      async mkdir() {},
      async readTextFile(p) {
        return files.has(p) ? files.get(p) : null;
      },
      async writeTextFile(p, text, expected) {
        const current = files.has(p) ? files.get(p) : null;
        if (current !== expected) throw new Error(`CAS mismatch for ${p}`);
        files.set(p, text);
        return null;
      },
    },
  };
}

function makeControllerHost(fakeFs = makeFakeFs(), { shared, exec, home = "/Users/alice" } = {}) {
  const calls = {
    run: [],
    agentOrders: [],
    shared: shared ?? new Map(),
    storage: new Map(),
    exec: [],
  };
  const host = {
    appHome: fakeFs.port.appHome,
    home: () => home,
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
    async exec(cmd, args, opts) {
      calls.exec.push({ cmd, args, opts });
      if (exec) return exec(cmd, args, opts);
      return { code: 128, stdout: "", stderr: "fatal: not a git repository" };
    },
  };
  return { host, calls, fakeFs };
}

function collectAllWorkspaces(vm) {
  const out = [];
  const walk = (nodes) => {
    for (const node of nodes ?? []) {
      if (node.kind === "workspace") out.push(node);
      walk(node.children);
    }
  };
  for (const m of vm.machines) walk(m.nodes);
  return out;
}

describe("Arbor worktree layout-switch — pre-Git registry affiliation fallback", () => {
  it("affiliates persisted ~/.herdr/worktrees checkouts under main Workspace on Frame 0 before Git resolves", async () => {
    const claude = makeProgram("claude", "Claude Code", true);
    const shared = new Map();
    const fake = makeFakeFs();

    const mainRoot = "/Users/alice/Projects/kit";
    const wtRoot = "/Users/alice/.herdr/worktrees/kit/feat-auth";

    const initialWorld = makeControllerHost(fake, {
      shared,
      async exec(_cmd, args, opts) {
        if (args.includes("--show-toplevel")) {
          if (opts.cwd === mainRoot) {
            return { code: 0, stdout: `${mainRoot}\n\n.git\n.git\n`, stderr: "" };
          }
          if (opts.cwd === wtRoot) {
            return {
              code: 0,
              stdout: `${wtRoot}\n\n${mainRoot}/.git\n${mainRoot}/.git/worktrees/feat-auth\n`,
              stderr: "",
            };
          }
        }
        if (args[0] === "symbolic-ref") {
          return { code: 0, stdout: opts.cwd === wtRoot ? "feat/auth\n" : "main\n", stderr: "" };
        }
        if (args[0] === "config") {
          return { code: 0, stdout: "git@github.com:acme/kit.git\n", stderr: "" };
        }
        return { code: 128, stdout: "", stderr: "fatal: not a git repository" };
      },
    });

    const firstCtrl = createArborController(initialWorld.host);
    await firstCtrl.loadPersistence();

    const snapBoth = {
      home: "/Users/alice",
      now: 1_000_000,
      spaces: [
        makeSpace({
          id: "sp-main",
          name: "Kit Custom",
          named: true,
          folder: mainRoot,
          active: true,
          tabs: [{ id: "tab-main", index: 1, name: "Claude Code", active: true, status: "idle", panes: 1 }],
        }),
        makeSpace({
          id: "sp-wt",
          name: "Should Not Overwrite",
          named: true,
          folder: wtRoot,
          active: false,
          tabs: [{ id: "tab-wt", index: 1, name: "Claude Code", active: true, status: "working", panes: 1 }],
        }),
      ],
      panes: [
        { pane: "p-main", terminal: "t-main", tab: "tab-main", title: "Main work", cwd: mainRoot, status: "idle", program: claude, focused: true },
        { pane: "p-wt", terminal: "t-wt", tab: "tab-wt", title: "Auth work", cwd: wtRoot, status: "working", program: claude, focused: false },
      ],
      agents: [],
      machines: [{ name: null, layout: "ready" }],
      window: { platform: "macos", visible: true },
    };

    await firstCtrl.refreshGit(snapBoth);
    firstCtrl.sync(snapBoth);
    await firstCtrl.flushPersistence();

    const persistedReg = shared.get(SHARED_KEYS.REGISTRY);
    assert.deepEqual(persistedReg.workspaces[`local:${mainRoot}`].worktrees, [wtRoot]);
    assert.equal(persistedReg.workspaces[`local:${mainRoot}`].name, "Kit Custom");

    // Simulate layout switch: brand-new ArborSidebar controller mounts with empty gitResolver cache
    // and never-settling exec (or before refreshGit finishes). Also omit pane.branch to prove
    // multi-checkout Branch Groups project from checkoutRoot/linkedFallback alone!
    const switchedWorld = makeControllerHost(fake, {
      shared,
      exec: () => new Promise(() => {}),
    });
    const switchedCtrl = createArborController(switchedWorld.host);
    const snapSwitchFrame0 = {
      ...snapBoth,
      now: 1_010_000,
      panes: snapBoth.panes.map((p) => ({ ...p, branch: null })),
    };

    const vmFrame0 = switchedCtrl.sync(snapSwitchFrame0);
    const allWs0 = collectAllWorkspaces(vmFrame0);
    assert.equal(allWs0.length, 1);
    const ws0 = allWs0[0];
    assert.equal(ws0.key, `local:${mainRoot}`);
    assert.equal(ws0.name, "Kit Custom");
    assert.equal(ws0.isGit, true);
    assert.equal(ws0.branchGroups.length, 2);
    assert.deepEqual(
      ws0.branchGroups.map((bg) => ({
        folder: bg.folder,
        linked: bg.linked,
        tabs: bg.sessions.map((s) => s.tabId),
      })),
      [
        { folder: mainRoot, linked: false, tabs: ["tab-main"] },
        { folder: wtRoot, linked: true, tabs: ["tab-wt"] },
      ],
    );

    // Registry MUST NOT create a standalone workspace entry for wtRoot and MUST keep worktrees[]
    const regAfterSwitch = shared.get(SHARED_KEYS.REGISTRY);
    assert.equal(regAfterSwitch.workspaces[`local:${wtRoot}`], undefined);
    assert.deepEqual(regAfterSwitch.workspaces[`local:${mainRoot}`].worktrees, [wtRoot]);
    assert.equal(
      regAfterSwitch.workspaces[`local:${mainRoot}`].accentIdentity,
      "github.com/acme/kit",
    );

    firstCtrl.close();
    switchedCtrl.close();
  });

  it("projects multi-checkout Branch Groups for empty spaces (tabs: []) before Git or branch metadata arrives", async () => {
    const mainRoot = "/Users/alice/Projects/empty-repo";
    const wtRoot = "/Users/alice/.herdr/worktrees/empty-repo/fix-bug";
    const regPath = `/fake/herdr-home/${ARBOR_DATA_SUBDIR}/registry.json`;
    const diskRegistry = {
      version: 1,
      workspaces: {
        [`local:${mainRoot}`]: {
          key: `local:${mainRoot}`,
          machine: null,
          folder: mainRoot,
          name: "empty-repo",
          worktrees: [wtRoot],
          lifecycle: "active",
          updateTime: 500,
          pinnedOrder: null,
          archivedAt: null,
          isGit: true,
        },
      },
    };
    const fake = makeFakeFs({ [regPath]: `${JSON.stringify(diskRegistry, null, 2)}\n` });
    const { host, calls } = makeControllerHost(fake, {
      exec: () => new Promise(() => {}),
    });
    const ctrl = createArborController(host);
    await ctrl.loadPersistence();

    const snapEmptyBoth = {
      home: "/Users/alice",
      now: 2_500_000,
      spaces: [
        makeSpace({ id: "sp-main", name: "empty-repo", folder: mainRoot, active: true, tabs: [] }),
        makeSpace({ id: "sp-wt", name: "fix-bug", folder: wtRoot, active: false, tabs: [] }),
      ],
      panes: [],
      agents: [],
      machines: [{ name: null, layout: "ready" }],
      window: { platform: "macos", visible: true },
    };

    const vm = ctrl.sync(snapEmptyBoth);
    const active = collectAllWorkspaces(vm).filter((w) => !w.dormant);
    assert.equal(active.length, 1);
    assert.equal(active[0].key, `local:${mainRoot}`);
    assert.equal(active[0].isGit, true);
    assert.deepEqual(
      active[0].branchGroups.map((bg) => ({ folder: bg.folder, linked: bg.linked })),
      [
        { folder: mainRoot, linked: false },
        { folder: wtRoot, linked: true },
      ],
    );
    assert.equal(calls.shared.get(SHARED_KEYS.REGISTRY).workspaces[`local:${wtRoot}`], undefined);
    ctrl.close();
  });

  it("handles disk-hydrated dormant worktrees, subdirectories, /tmp <-> /private/tmp variants, deeper nested workspaces, and live Git { isGit: false } overrides", async () => {
    const mainRoot = "/Users/alice/Projects/mono";
    const wtRoot = "/private/tmp/mono-wt-feat";
    const nestedWorkspace = "/private/tmp/mono-wt-feat/vendor/sub";
    const regPath = `/fake/herdr-home/${ARBOR_DATA_SUBDIR}/registry.json`;

    const diskRegistry = {
      version: 1,
      workspaces: {
        [`local:${mainRoot}`]: {
          key: `local:${mainRoot}`,
          machine: null,
          folder: mainRoot,
          name: "mono",
          worktrees: [wtRoot],
          lifecycle: "dormant",
          updateTime: 500,
          pinnedOrder: null,
          archivedAt: null,
          isGit: true,
        },
        [`local:${nestedWorkspace}`]: {
          key: `local:${nestedWorkspace}`,
          machine: null,
          folder: nestedWorkspace,
          name: "sub",
          worktrees: [],
          lifecycle: "dormant",
          updateTime: 400,
          pinnedOrder: null,
          archivedAt: null,
          isGit: true,
        },
      },
    };

    let wtDeleted = false;
    const fake = makeFakeFs({ [regPath]: `${JSON.stringify(diskRegistry, null, 2)}\n` });
    const { host, calls } = makeControllerHost(fake, {
      async exec(_cmd, args, opts) {
        if (wtDeleted && String(opts.cwd).startsWith("/tmp/mono-wt-feat/apps")) {
          return { code: 128, stdout: "", stderr: "fatal: not a git repository" };
        }
        if (args.includes("--show-toplevel")) {
          if (opts.cwd === "/tmp/mono-wt-feat/apps/cli") {
            return {
              code: 0,
              stdout: `${wtRoot}\n../../\n${mainRoot}/.git\n${mainRoot}/.git/worktrees/mono-wt-feat\n`,
              stderr: "",
            };
          }
          if (opts.cwd === "/tmp/mono-wt-feat/vendor/sub") {
            return {
              code: 0,
              stdout: `${nestedWorkspace}\n\n${nestedWorkspace}/.git\n${nestedWorkspace}/.git\n`,
              stderr: "",
            };
          }
        }
        if (args[0] === "symbolic-ref") {
          return { code: 0, stdout: opts.cwd.includes("vendor/sub") ? "develop\n" : "feat/x\n", stderr: "" };
        }
        return { code: 128, stdout: "", stderr: "fatal: not a git repository" };
      },
    });

    const ctrl = createArborController(host);
    await ctrl.loadPersistence();

    const snap = {
      home: "/Users/alice",
      now: 2_000_000,
      spaces: [
        makeSpace({
          id: "sp-wt-sub",
          name: "cli",
          folder: "/tmp/mono-wt-feat/apps/cli",
          active: true,
          tabs: [],
        }),
        makeSpace({
          id: "sp-nested",
          name: "sub",
          folder: "/tmp/mono-wt-feat/vendor/sub",
          active: false,
          tabs: [],
        }),
      ],
      panes: [],
      agents: [],
      machines: [{ name: null, layout: "ready" }],
      window: { platform: "macos", visible: true },
    };

    // Before refreshGit: /tmp/mono-wt-feat/apps/cli affiliates under mono (via /private/tmp variant + subdir),
    // while /tmp/mono-wt-feat/vendor/sub stays separate because it is a deeper registered Workspace!
    const vmBeforeGit = ctrl.sync(snap);
    const activeBefore = collectAllWorkspaces(vmBeforeGit).filter((w) => !w.dormant);
    assert.deepEqual(
      activeBefore.map((w) => w.key).sort(),
      [`local:${mainRoot}`, "local:/tmp/mono-wt-feat/vendor/sub"],
    );
    const regBeforeGit = calls.shared.get(SHARED_KEYS.REGISTRY);
    assert.equal(regBeforeGit.workspaces["local:/tmp/mono-wt-feat/apps/cli"], undefined);
    assert.deepEqual(regBeforeGit.workspaces[`local:${mainRoot}`].worktrees, [wtRoot]);

    // Once Git responds { isGit: false } for a deleted/non-git folder, live Git truth overrides fallback!
    wtDeleted = true;
    await ctrl.refreshGit(snap);
    const vmAfterNonGit = ctrl.sync(snap);
    const activeAfter = collectAllWorkspaces(vmAfterNonGit).filter((w) => !w.dormant);
    assert.equal(
      activeAfter.some((w) => w.key === "local:/tmp/mono-wt-feat/apps/cli" && w.isGit === false),
      true,
    );
    ctrl.close();
  });
});

describe("GitResolver — configurable timeouts & stale inflight/slot-leak recovery", () => {
  it("passes default 5s local / 10s remote exec timeouts and supports custom overrides", async () => {
    const recordedOpts = [];
    const resolverDefault = createGitResolver({
      async exec(_cmd, _args, opts) {
        recordedOpts.push(opts);
        return { code: 128, stdout: "", stderr: "fatal: not a git repository" };
      },
    });
    await resolverDefault.refreshPlaces(
      [
        { machine: null, folder: "/Users/alice/local-repo" },
        { machine: "vps", folder: "/srv/remote-repo" },
      ],
      { now: 1000 },
    );
    assert.equal(recordedOpts[0].timeout, DEFAULT_LOCAL_GIT_TIMEOUT_MS);
    assert.equal(recordedOpts[0].timeout, 5_000);
    assert.equal(recordedOpts[1].timeout, DEFAULT_REMOTE_GIT_TIMEOUT_MS);
    assert.equal(recordedOpts[1].timeout, 10_000);

    const customOpts = [];
    const resolverCustom = createGitResolver(
      {
        async exec(_cmd, _args, opts) {
          customOpts.push(opts);
          return { code: 128, stdout: "", stderr: "fatal: not a git repository" };
        },
      },
      { localTimeoutMs: 1234, remoteTimeoutMs: 5678 },
    );
    await resolverCustom.refreshPlaces(
      [
        { machine: null, folder: "/Users/alice/local-repo" },
        { machine: "vps", folder: "/srv/remote-repo" },
      ],
      { now: 1000 },
    );
    assert.equal(customOpts[0].timeout, 1234);
    assert.equal(customOpts[1].timeout, 5678);
    resolverDefault.close();
    resolverCustom.close();
  });

  it("evicts stale inflight probes, reclaims leaked concurrency slots, ignores late zombie settlements, and preserves concurrency cap", async () => {
    const zombieResolvers = [];
    let hangExec = true;
    let currentInFlight = 0;
    let maxInFlight = 0;
    let onChangeCount = 0;

    const resolver = createGitResolver(
      {
        onChange() {
          onChangeCount += 1;
        },
        exec(_cmd, args, opts) {
          if (hangExec) {
            return new Promise((resolve) => {
              zombieResolvers.push(() => resolve({ code: 128, stdout: "", stderr: "fatal: not a git repository" }));
            });
          }
          currentInFlight += 1;
          maxInFlight = Math.max(maxInFlight, currentInFlight);
          return new Promise((resolve) => {
            setTimeout(() => {
              currentInFlight -= 1;
              if (args.includes("--show-toplevel")) {
                resolve({
                  code: 0,
                  stdout: `${opts.cwd}\n\n${opts.cwd}/.git\n${opts.cwd}/.git\n`,
                  stderr: "",
                });
              } else if (args[0] === "symbolic-ref") {
                resolve({ code: 0, stdout: "main\n", stderr: "" });
              } else {
                resolve({ code: 1, stdout: "", stderr: "" });
              }
            }, 5);
          });
        },
      },
      { staleInflightMs: DEFAULT_STALE_INFLIGHT_MS },
    );

    // Fill all MAX_GIT_CONCURRENCY (6) slots + 2 queued places with never-settling exec promises
    const places = Array.from({ length: MAX_GIT_CONCURRENCY + 2 }, (_, i) => ({
      machine: null,
      folder: `/Users/alice/Projects/repo-${i + 1}`,
    }));

    const stalledRefresh = resolver.refreshPlaces(places, { now: 1_000 });
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(zombieResolvers.length, MAX_GIT_CONCURRENCY);

    // Before staleInflightMs (15s), still inflight -> needsRefresh is false
    assert.equal(resolver.needsRefresh(places, { now: 10_000 }), false);

    // Past staleInflightMs: evictStaleInflight reclaims the 6 hung slots, advances the 2 queued places
    // with refreshed startedAt (so they are not immediately evicted in the same pass), and signals refresh!
    hangExec = false;
    assert.equal(resolver.needsRefresh(places, { now: 1_000 + DEFAULT_STALE_INFLIGHT_MS }), true);

    const changed = await resolver.refreshPlaces(places, { now: 1_000 + DEFAULT_STALE_INFLIGHT_MS });
    assert.equal(changed, true);
    for (const p of places) {
      const info = resolver.get(null, p.folder);
      assert.equal(info?.isGit, true);
      assert.equal(info?.branch, "main");
    }

    // Settle all original zombie promises with non-git/error responses and confirm zero corruption
    const changesBeforeZombies = onChangeCount;
    for (const resolveZombie of zombieResolvers) resolveZombie();
    await stalledRefresh;

    assert.equal(onChangeCount, changesBeforeZombies);
    for (const p of places) {
      assert.equal(resolver.get(null, p.folder)?.isGit, true);
    }

    // Force another 10-place batch after zombies settled to verify maxInFlight stays <= MAX_GIT_CONCURRENCY (no slot underflow!)
    maxInFlight = 0;
    const morePlaces = Array.from({ length: 10 }, (_, i) => ({
      machine: null,
      folder: `/Users/alice/Projects/fresh-${i + 1}`,
    }));
    await resolver.refreshPlaces(morePlaces, { now: 20_000 });
    assert.ok(maxInFlight <= MAX_GIT_CONCURRENCY, `expected maxInFlight <= ${MAX_GIT_CONCURRENCY}, got ${maxInFlight}`);
    assert.ok(maxInFlight >= 2);

    resolver.close();
  });

  it("cancels queued slot waiters cleanly on close() without hanging", async () => {
    let resolveHang1;
    let execCount = 0;
    const resolver = createGitResolver(
      {
        exec() {
          execCount += 1;
          return new Promise((resolve) => {
            resolveHang1 = () => resolve({ code: 128, stdout: "", stderr: "fatal: not a git repository" });
          });
        },
      },
      { maxConcurrency: 1 },
    );
    const places = [
      { machine: null, folder: "/Users/alice/Projects/hang-1" },
      { machine: null, folder: "/Users/alice/Projects/queued-2" },
    ];
    const pending = resolver.refreshPlaces(places, { now: 1_000 });
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(execCount, 1);

    resolver.close();
    resolveHang1();
    const changed = await pending;
    assert.equal(changed, false);
    assert.equal(execCount, 1, "queued-2 must cancel cleanly without starting exec after close()");
    assert.equal(resolver.needsRefresh(places, { now: 1_000 }), false);
  });
});

describe("Controller collectGitPlaces — tilde expansion parity", () => {
  it("expands ~ paths identically to buildLiveBucketsForSpaces for local and remote machines", async () => {
    const fake = makeFakeFs();
    const { host } = makeControllerHost(fake, {
      home: "/Users/alice",
      async exec(cmd, args, opts) {
        if (cmd === "sh" && String(args[1]).includes('printf %s "$HOME"') && opts?.on === "vps") {
          return { code: 0, stdout: "/home/dev", stderr: "" };
        }
        if (cmd === "git" && args.includes("--show-toplevel")) {
          return { code: 0, stdout: `${opts.cwd}\n\n.git\n.git\n`, stderr: "" };
        }
        if (cmd === "git" && args[0] === "symbolic-ref") {
          return { code: 0, stdout: "main\n", stderr: "" };
        }
        return { code: 1, stdout: "", stderr: "" };
      },
    });

    const ctrl = createArborController(host);
    const snap = {
      // Deliberately omit snapshot.home so host.home() fallback is also exercised
      now: 100_000,
      spaces: [
        makeSpace({
          id: "sp-local-tilde",
          name: "kit",
          folder: "~/Projects/kit",
          active: true,
          tabs: [
            { id: "tab-l1", index: 1, name: "zsh", active: true, panes: 1 },
            { id: "tab-l2", index: 2, name: "zsh", active: false, panes: 1 },
          ],
        }),
        makeSpace({
          id: "sp-local-home",
          name: "~",
          folder: "~",
          active: false,
          tabs: [],
        }),
        makeSpace({
          id: "sp-remote-tilde",
          name: "api",
          folder: "~/src/api",
          machine: "vps",
          active: false,
          tabs: [{ id: "tab-r", index: 1, name: "zsh", active: true, panes: 1 }],
        }),
      ],
      panes: [
        { pane: "p-l1", tab: "tab-l1", terminal: "t-l1", cwd: "~/Projects/kit", program: makeProgram("zsh", "zsh", false) },
        { pane: "p-l2", tab: "tab-l2", terminal: "t-l2", cwd: "~/Projects/kit-wt", program: makeProgram("zsh", "zsh", false) },
        { pane: "p-r", tab: "tab-r", terminal: "t-r", cwd: "~/src/api", program: makeProgram("zsh", "zsh", false) },
      ],
      agents: [],
      machines: [
        { name: null, layout: "ready" },
        { name: "vps", layout: "ready" },
      ],
      remoteMachines: [{ name: "vps", state: "connected", temporary: false }],
      remoteHomes: { vps: "/home/dev" },
      window: { platform: "macos", visible: true },
    };

    const collected = ctrl.collectGitPlaces(snap);
    assert.deepEqual(
      collected.map((p) => gitPlaceKey(p.machine, p.folder)).sort(),
      [
        gitPlaceKey(null, "/Users/alice"),
        gitPlaceKey(null, "/Users/alice/Projects/kit"),
        gitPlaceKey(null, "/Users/alice/Projects/kit-wt"),
        gitPlaceKey("vps", "/home/dev/src/api"),
      ].sort(),
    );

    await ctrl.refreshGit(snap);
    const vm = ctrl.sync(snap);
    const allWs = collectAllWorkspaces(vm);
    const kitWs = allWs.find((w) => w.key === "local:/Users/alice/Projects/kit");
    const wtWs = allWs.find((w) => w.key === "local:/Users/alice/Projects/kit-wt");
    const homeWs = allWs.find((w) => w.key === "local:/Users/alice");
    const remoteWs = allWs.find((w) => w.key === "vps:/home/dev/src/api");

    assert.equal(kitWs?.isGit, true);
    assert.equal(wtWs?.isGit, true);
    assert.equal(homeWs?.isGit, true);
    assert.equal(remoteWs?.isGit, true);
    assert.equal(ctrl.needsGitRefresh(snap), false);

    // Even when snapshot.remoteHomes is omitted (as in live Herdr snapshot()),
    // learned remote $HOME (getMachineHome) keeps collectGitPlaces & buildLiveBucketsForSpaces in parity!
    const snapWithoutRemoteHomes = {
      ...snap,
      now: 120_000,
      remoteHomes: undefined,
      spaces: [
        ...snap.spaces,
        makeSpace({
          id: "sp-remote-web",
          name: "web",
          folder: "~/src/web",
          machine: "vps",
          active: false,
          tabs: [],
        }),
      ],
    };
    const collectedLearned = ctrl.collectGitPlaces(snapWithoutRemoteHomes);
    assert.equal(
      collectedLearned.some((p) => p.machine === "vps" && p.folder === "/home/dev/src/web"),
      true,
    );
    await ctrl.refreshGit(snapWithoutRemoteHomes);
    const vmLearned = ctrl.sync(snapWithoutRemoteHomes);
    const remoteWebWs = collectAllWorkspaces(vmLearned).find((w) => w.key === "vps:/home/dev/src/web");
    assert.equal(remoteWebWs?.isGit, true);

    ctrl.close();
  });
});

describe("ArborSidebar main.js — deferred Git probes out of init()", () => {
  it("does not invoke this.refreshGit(cx) synchronously inside startLiveRuntime(cx)", () => {
    const mainSrc = fs.readFileSync(path.join(sidebarDir, "main.js"), "utf8");
    const startIdx = mainSrc.indexOf("startLiveRuntime(cx)");
    const endIdx = mainSrc.indexOf("async close(cx)", startIdx);
    assert.notEqual(startIdx, -1);
    assert.notEqual(endIdx, -1);
    const startLiveBlock = mainSrc.slice(startIdx, endIdx);

    // Synchronous top-level call `this.refreshGit(cx)` must not exist in startLiveRuntime;
    // async loadPersistence completion (`this.refreshGit(spawnCx)`) and 15s timer (`this.refreshGit(tickCx)`) remain.
    assert.equal(/this\.refreshGit\s*\(\s*cx\s*\)/.test(startLiveBlock), false);
    assert.match(startLiveBlock, /loadPersistence\(\)[\s\S]*?this\.refreshGit\(spawnCx\)/);
    assert.match(startLiveBlock, /cx\.timer\.every\(15000[\s\S]*?this\.refreshGit\(tickCx\)/);
    assert.match(mainSrc, /render\(cx\)[\s\S]*?needsGitRefresh\(snap\)[\s\S]*?this\.refreshGit\(cx,\s*snap\)/);
  });
});
