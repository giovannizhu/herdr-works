import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createArborController } from "../mods/arbor-sidebar/core/controller.js";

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
  tabs = [],
}) {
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

function makeHost({ exec, watchFolder, onChange } = {}) {
  const calls = {
    run: [],
    agentOrders: [],
    shared: new Map(),
    storage: new Map(),
    exec: [],
    watches: [],
  };
  const host = {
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
    watchFolder(path) {
      if (watchFolder) return watchFolder(path);
      let resolveFn;
      const p = new Promise((resolve) => {
        resolveFn = resolve;
      });
      p.cancel = () => {
        p.cancelled = true;
      };
      p.trigger = (events = ["HEAD"]) => resolveFn(events);
      calls.watches.push({ path, handle: p });
      return p;
    },
    onChange,
  };
  return { host, calls };
}

describe("ArborController — Git Branch Groups and worktree affiliation", () => {
  it("resolves single-branch Git repos inline, handles detached HEAD short SHA, and degrades non-Git folders cleanly", async () => {
    const claude = makeProgram("claude", "Claude Code", true);
    const repoMap = {
      "/Users/alice/Projects/api": {
        toplevel: "/Users/alice/Projects/api",
        commonDir: "/Users/alice/Projects/api/.git",
        gitDir: "/Users/alice/Projects/api/.git",
        branch: "main",
      },
      "/Users/alice/Projects/detached-app": {
        toplevel: "/Users/alice/Projects/detached-app",
        commonDir: "/Users/alice/Projects/detached-app/.git",
        gitDir: "/Users/alice/Projects/detached-app/.git",
        branch: null,
        shortSha: "a1b2c3d",
      },
    };

    const { host } = makeHost({
      async exec(cmd, args, opts) {
        assert.equal(cmd, "git");
        const entry = repoMap[opts.cwd];
        if (!entry) {
          return { code: 128, stdout: "", stderr: "fatal: not a git repository (or any of the parent directories): .git\n" };
        }
        if (args.includes("--show-toplevel")) {
          return {
            code: 0,
            stdout: `${entry.toplevel}\n${entry.commonDir}\n${entry.gitDir}\n`,
            stderr: "",
          };
        }
        if (args[0] === "symbolic-ref") {
          if (entry.branch) return { code: 0, stdout: `${entry.branch}\n`, stderr: "" };
          return { code: 1, stdout: "", stderr: "fatal: ref HEAD is not a symbolic ref\n" };
        }
        if (args[0] === "rev-parse" && args.includes("--short")) {
          return { code: 0, stdout: `${entry.shortSha}\n`, stderr: "" };
        }
        return { code: 1, stdout: "", stderr: "unexpected git command" };
      },
    });

    const controller = createArborController(host);
    const snapshot = {
      home: "/Users/alice",
      now: 100_000,
      spaces: [
        makeSpace({
          id: "sp-api",
          name: "api",
          folder: "/Users/alice/Projects/api",
          tabs: [{ id: "tab-api", index: 1, name: "Claude Code", status: "working", panes: 1, changed_at: 99_000 }],
        }),
        makeSpace({
          id: "sp-det",
          name: "detached-app",
          folder: "/Users/alice/Projects/detached-app",
          tabs: [{ id: "tab-det", index: 1, name: "Claude Code", status: "idle", panes: 1, changed_at: 98_000 }],
        }),
        makeSpace({
          id: "sp-scratch",
          name: "scratch",
          folder: "/Users/alice/Projects/scratch",
          tabs: [{ id: "tab-scratch", index: 1, name: "zsh", status: null, panes: 1, changed_at: 97_000 }],
        }),
      ],
      panes: [
        { pane: "p-api", terminal: "t1", tab: "tab-api", title: "Build endpoints", cwd: "/Users/alice/Projects/api", status: "working", program: claude, focused: true },
        { pane: "p-det", terminal: "t2", tab: "tab-det", title: "Inspect tag", cwd: "/Users/alice/Projects/detached-app", status: "idle", program: claude, focused: false },
        { pane: "p-scr", terminal: "t3", tab: "tab-scratch", title: "zsh", cwd: "/Users/alice/Projects/scratch", status: null, program: makeProgram("zsh", "zsh", false), focused: false },
      ],
      agents: [
        { address: "t1", pane: "p-api", space: "sp-api", tab: "tab-api", status: "working", program: claude, title: "Build endpoints", seq: 2, focused: true },
        { address: "t2", pane: "p-det", space: "sp-det", tab: "tab-det", status: "idle", program: claude, title: "Inspect tag", seq: 1, focused: false },
      ],
      machines: [{ name: null, layout: "ready" }],
      window: { platform: "macos", visible: true },
    };

    const changed = await controller.refreshGit(snapshot);
    assert.equal(changed, true);

    const vm = controller.sync(snapshot);
    const projectsGroup = vm.machines[0].nodes[0];
    assert.equal(projectsGroup.label, "~/Projects");

    const byName = Object.fromEntries(projectsGroup.children.map((w) => [w.name, w]));

    // Single-branch Git repo: inline branch on Workspace, no Branch Groups, sessions directly under Workspace
    assert.equal(byName.api.isGit, true);
    assert.equal(byName.api.inlineBranch, "main");
    assert.equal(byName.api.inlineDetached, false);
    assert.deepEqual(byName.api.branchGroups, []);
    assert.equal(byName.api.sessions.length, 1);
    assert.equal(byName.api.sessions[0].tabId, "tab-api");

    // Detached HEAD: falls back to short SHA inline
    assert.equal(byName["detached-app"].isGit, true);
    assert.equal(byName["detached-app"].inlineBranch, "a1b2c3d");
    assert.equal(byName["detached-app"].inlineDetached, true);
    assert.deepEqual(byName["detached-app"].branchGroups, []);
    assert.equal(byName["detached-app"].sessions.length, 1);

    // Non-Git directory: sessions mounted directly under Workspace with zero branch tail
    assert.equal(byName.scratch.isGit, false);
    assert.equal(byName.scratch.inlineBranch, null);
    assert.deepEqual(byName.scratch.branchGroups, []);
    assert.equal(byName.scratch.sessions.length, 1);
    assert.equal(byName.scratch.sessions[0].tabId, "tab-scratch");

    controller.close();
  });

  it("affiliates linked worktrees to their main repository Workspace and expands collapsible Branch Groups when >=2 checkouts are active", async () => {
    const claude = makeProgram("claude", "Claude Code", true);
    const repoMap = {
      "/Users/alice/Projects/kit": {
        toplevel: "/Users/alice/Projects/kit",
        commonDir: "/Users/alice/Projects/kit/.git",
        gitDir: "/Users/alice/Projects/kit/.git",
        branch: "main",
      },
      "/Users/alice/Projects/.worktrees/kit-feat": {
        toplevel: "/Users/alice/Projects/.worktrees/kit-feat",
        commonDir: "/Users/alice/Projects/kit/.git",
        gitDir: "/Users/alice/Projects/kit/.git/worktrees/kit-feat",
        branch: "feat/auth",
      },
      "/Users/alice/Projects/.worktrees/kit-fix": {
        toplevel: "/Users/alice/Projects/.worktrees/kit-fix",
        commonDir: "/Users/alice/Projects/kit/.git",
        gitDir: "/Users/alice/Projects/kit/.git/worktrees/kit-fix",
        branch: "fix/nav",
      },
    };

    const { host, calls } = makeHost({
      async exec(_cmd, args, opts) {
        const entry = repoMap[opts.cwd];
        if (!entry) return { code: 128, stdout: "", stderr: "fatal: not a git repository\n" };
        if (args.includes("--show-toplevel")) {
          return { code: 0, stdout: `${entry.toplevel}\n${entry.commonDir}\n${entry.gitDir}\n`, stderr: "" };
        }
        if (args[0] === "symbolic-ref") {
          return { code: 0, stdout: `${entry.branch}\n`, stderr: "" };
        }
        return { code: 1, stdout: "", stderr: "unexpected" };
      },
    });

    const controller = createArborController(host);

    // Phase A: ONLY the linked worktree is open -> still mounts under ~/Projects -> kit (NOT ~/.worktrees),
    // with inline branch "feat/auth" and zero Branch Groups.
    const loneWorktreeSnap = {
      home: "/Users/alice",
      now: 200_000,
      spaces: [
        makeSpace({
          id: "sp-wt1",
          name: "kit-feat",
          folder: "/Users/alice/Projects/.worktrees/kit-feat",
          tabs: [{ id: "tab-wt1", index: 1, name: "Claude Code", status: "working", panes: 1, changed_at: 195_000 }],
        }),
      ],
      panes: [
        { pane: "p-wt1", terminal: "t-wt1", tab: "tab-wt1", title: "OAuth flow", cwd: "/Users/alice/Projects/.worktrees/kit-feat", status: "working", program: claude, focused: true },
      ],
      agents: [
        { address: "t-wt1", pane: "p-wt1", space: "sp-wt1", tab: "tab-wt1", status: "working", program: claude, title: "OAuth flow", seq: 2, focused: true },
      ],
      machines: [{ name: null, layout: "ready" }],
      window: { platform: "macos", visible: true },
    };

    await controller.refreshGit(loneWorktreeSnap);
    const vmA = controller.sync(loneWorktreeSnap);
    assert.equal(vmA.machines[0].nodes.length, 1);
    assert.equal(vmA.machines[0].nodes[0].label, "~/Projects");
    assert.equal(vmA.machines[0].nodes[0].children.length, 1);
    const wsA = vmA.machines[0].nodes[0].children[0];
    assert.equal(wsA.name, "kit");
    assert.equal(wsA.folder, "/Users/alice/Projects/kit");
    assert.equal(wsA.inlineBranch, "feat/auth");
    assert.deepEqual(wsA.branchGroups, []);
    assert.equal(wsA.sessions.length, 1);
    assert.equal(wsA.sessions[0].tabId, "tab-wt1");

    // Phase B: Open main checkout + second linked worktree -> single Workspace "kit" with 3 collapsible Branch Groups
    const multiBranchSnap = {
      home: "/Users/alice",
      now: 210_000,
      spaces: [
        makeSpace({
          id: "sp-wt2",
          name: "kit-fix",
          folder: "/Users/alice/Projects/.worktrees/kit-fix",
          tabs: [{ id: "tab-wt2", index: 1, name: "Claude Code", status: "idle", panes: 1, changed_at: 190_000 }],
        }),
        makeSpace({
          id: "sp-main",
          name: "kit",
          folder: "/Users/alice/Projects/kit",
          tabs: [{ id: "tab-main", index: 1, name: "Claude Code", status: "done", panes: 1, changed_at: 192_000 }],
        }),
        makeSpace({
          id: "sp-wt1",
          name: "kit-feat",
          folder: "/Users/alice/Projects/.worktrees/kit-feat",
          tabs: [{ id: "tab-wt1", index: 1, name: "Claude Code", status: "blocked", panes: 1, changed_at: 205_000 }],
        }),
      ],
      panes: [
        { pane: "p-main", terminal: "t-main", tab: "tab-main", title: "Release prep", cwd: "/Users/alice/Projects/kit", status: "done", program: claude, focused: false },
        { pane: "p-wt1", terminal: "t-wt1", tab: "tab-wt1", title: "OAuth flow", cwd: "/Users/alice/Projects/.worktrees/kit-feat", status: "blocked", program: claude, focused: false },
        { pane: "p-wt2", terminal: "t-wt2", tab: "tab-wt2", title: "Navbar bug", cwd: "/Users/alice/Projects/.worktrees/kit-fix", status: "idle", program: claude, focused: false },
      ],
      agents: [
        { address: "t-main", pane: "p-main", space: "sp-main", tab: "tab-main", status: "done", since: 192_000, program: claude, title: "Release prep", seq: 1, focused: false },
        { address: "t-wt1", pane: "p-wt1", space: "sp-wt1", tab: "tab-wt1", status: "blocked", since: 205_000, program: claude, title: "OAuth flow", seq: 3, focused: false },
        { address: "t-wt2", pane: "p-wt2", space: "sp-wt2", tab: "tab-wt2", status: "idle", since: 190_000, program: claude, title: "Navbar bug", seq: 2, focused: false },
      ],
      machines: [{ name: null, layout: "ready" }],
      window: { platform: "macos", visible: true },
    };

    await controller.refreshGit(multiBranchSnap);
    const vmB = controller.sync(multiBranchSnap);
    assert.equal(vmB.machines[0].nodes.length, 1);
    assert.equal(vmB.machines[0].nodes[0].label, "~/Projects");
    assert.equal(vmB.machines[0].nodes[0].children.length, 1);

    const wsB = vmB.machines[0].nodes[0].children[0];
    assert.equal(wsB.name, "kit");
    assert.equal(wsB.inlineBranch, null);
    assert.equal(wsB.status, "blocked");
    assert.deepEqual(wsB.sessions, []);
    assert.equal(wsB.branchGroups.length, 3);
    assert.deepEqual(
      wsB.branchGroups.map((bg) => ({
        branch: bg.branch,
        linked: bg.linked,
        folder: bg.folder,
        tabs: bg.sessions.map((s) => s.tabId),
      })),
      [
        { branch: "main", linked: false, folder: "/Users/alice/Projects/kit", tabs: ["tab-main"] },
        { branch: "feat/auth", linked: true, folder: "/Users/alice/Projects/.worktrees/kit-feat", tabs: ["tab-wt1"] },
        { branch: "fix/nav", linked: true, folder: "/Users/alice/Projects/.worktrees/kit-fix", tabs: ["tab-wt2"] },
      ],
    );

    // Top-to-bottom visible agentOrder follows Branch Group order
    assert.deepEqual(vmB.agentOrder, ["t-main", "t-wt1", "t-wt2"]);
    assert.deepEqual(calls.agentOrders.at(-1), ["t-main", "t-wt1", "t-wt2"]);

    // focusWorkspace focuses the most recently active Session across all Branch Groups (t-wt1 at 205_000)
    controller.focusWorkspace(wsB);
    assert.deepEqual(calls.run.at(-1), { cmd: "pane.focus", args: { pane: "p-wt1" } });

    // Collapsing a Branch Group hides its sessions from agentOrder and persists
    const featGroupKey = wsB.branchGroups[1].key;
    controller.toggleBranchGroup(featGroupKey);
    const vmCollapsed = controller.sync(multiBranchSnap);
    assert.equal(vmCollapsed.machines[0].nodes[0].children[0].branchGroups[1].collapsed, true);
    assert.deepEqual(vmCollapsed.agentOrder, ["t-main", "t-wt2"]);
    assert.deepEqual(calls.storage.get("arbor.collapsedBranches"), [featGroupKey]);
    controller.toggleBranchGroup(featGroupKey);

    // Pinning a Branch Group lifts it to the top of its Workspace (ADR 0009) and publishes it to the
    // Focus Dock with its latest Session
    const fixGroup = wsB.branchGroups[2];
    assert.equal(controller.pins.apply({ type: "toggle", item: { ...fixGroup, kind: "branch-group" } }).pinned, true);
    const vmPinned = controller.sync(multiBranchSnap);
    const pinnedGroups = vmPinned.machines[0].nodes[0].children[0].branchGroups;
    assert.deepEqual(pinnedGroups.map((bg) => [bg.branch, bg.pinned]), [
      ["fix/nav", true],
      ["main", false],
      ["feat/auth", false],
    ]);
    assert.deepEqual(vmPinned.agentOrder, ["t-wt2", "t-main", "t-wt1"]);
    const dockGroup = vmPinned.dockContext.branchGroups.find((g) => g.key === fixGroup.key);
    assert.equal(dockGroup.branch, "fix/nav");
    assert.equal(dockGroup.workspaceKey, wsB.key);
    assert.equal(dockGroup.latestSession.paneId, "p-wt2");
    assert.equal(controller.pins.has("branch-group", fixGroup.key), true);

    controller.close();
  });

  it("enforces bounded concurrency (max 6 in-flight), caches results, isolates remote machines, and never blocks local updates on slow/offline remotes", async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    let onChangeCount = 0;
    let resolveSlowRemote;
    const slowRemoteGate = new Promise((resolve) => {
      resolveSlowRemote = resolve;
    });

    const { host, calls } = makeHost({
      onChange() {
        onChangeCount += 1;
      },
      async exec(_cmd, args, opts) {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        try {
          if (opts.on === "offline-box") {
            await slowRemoteGate;
            throw new Error("ssh connection timed out");
          }
          // Yield a microtask/timer tick so concurrent tasks overlap measurably
          await new Promise((r) => setTimeout(r, 5));
          if (args.includes("--show-toplevel")) {
            return {
              code: 0,
              stdout: `${opts.cwd}\n${opts.cwd}/.git\n${opts.cwd}/.git\n`,
              stderr: "",
            };
          }
          if (args[0] === "symbolic-ref") {
            const branch = opts.on ? `remote-${opts.on}` : `branch-${opts.cwd.split("/").pop()}`;
            return { code: 0, stdout: `${branch}\n`, stderr: "" };
          }
          return { code: 1, stdout: "", stderr: "unexpected" };
        } finally {
          inFlight -= 1;
        }
      },
    });

    const controller = createArborController(host);

    // 10 local folders + 1 connected remote folder + 1 hanging/offline remote folder
    const spaces = [];
    for (let i = 1; i <= 10; i++) {
      spaces.push(makeSpace({ id: `sp-${i}`, name: `repo-${i}`, folder: `/Users/alice/Projects/repo-${i}` }));
    }
    spaces.push(makeSpace({ id: "sp-remote-ok", name: "repo-1", folder: "/Users/alice/Projects/repo-1", machine: "build-box" }));
    spaces.push(makeSpace({ id: "sp-remote-slow", name: "slow-api", folder: "/srv/slow-api", machine: "offline-box" }));

    const snapshot = {
      home: "/Users/alice",
      now: 300_000,
      spaces,
      panes: [],
      agents: [],
      machines: [
        { name: null, layout: "ready" },
        { name: "build-box", layout: "ready" },
        { name: "offline-box", layout: "unavailable" },
      ],
      remoteMachines: [
        { name: "build-box", state: "connected", temporary: false },
        { name: "offline-box", state: "unreachable", temporary: false },
      ],
      window: { platform: "macos", visible: true },
    };

    const refreshPromise = controller.refreshGit(snapshot);

    // Wait briefly so local repos finish while offline-box is STILL hanging on slowRemoteGate
    await new Promise((r) => setTimeout(r, 80));

    // Local repos AND connected remote repo must ALREADY be projected via incremental onChange,
    // without waiting for offline-box!
    const vmMid = controller.project(snapshot);
    const localRepo1 = vmMid.machines[0].nodes[0].children.find((w) => w.name === "repo-1");
    const remoteRepo1 = vmMid.machines
      .find((m) => m.id === "build-box")
      .nodes[0].children.find((w) => w.name === "repo-1");
    assert.equal(localRepo1.inlineBranch, "branch-repo-1");
    assert.equal(remoteRepo1.inlineBranch, "remote-build-box");
    assert.ok(onChangeCount >= 1, "expected incremental onChange before slow remote finishes");

    // Release slow remote failure and await full batch completion
    resolveSlowRemote();
    await refreshPromise;

    assert.ok(maxInFlight <= 6, `expected max concurrency <= 6, saw ${maxInFlight}`);
    assert.ok(maxInFlight >= 2, `expected concurrent resolution, saw ${maxInFlight}`);

    // Verify remote exec calls passed `{ cwd, on: "build-box" }`
    const buildBoxCalls = calls.exec.filter((c) => c.opts.on === "build-box");
    assert.ok(buildBoxCalls.length >= 2);
    assert.equal(buildBoxCalls[0].opts.cwd, "/Users/alice/Projects/repo-1");

    // Offline remote degrades cleanly with zero branch noise
    const offlineWs = vmMid.machines.find((m) => m.id === "offline-box").nodes[0].children[0];
    assert.equal(offlineWs.isGit, false);
    assert.equal(offlineWs.inlineBranch, null);

    // Cached folders are NOT re-queried on immediate repeat refreshGit
    const execCountAfterFirst = calls.exec.length;
    const secondChanged = await controller.refreshGit({ ...snapshot, now: 301_000 });
    assert.equal(secondChanged, false);
    assert.equal(calls.exec.length, execCountAfterFirst);

    controller.close();
  });

  it("refreshes branch automatically via local watchFolder invalidation, skips remote watches, respects window visibility, and cancels watches on close", async () => {
    let localBranch = "main";
    let remoteBranch = "release/1.0";
    let changeNotifications = 0;

    const { host, calls } = makeHost({
      onChange() {
        changeNotifications += 1;
      },
      async exec(_cmd, args, opts) {
        if (args.includes("--show-toplevel")) {
          return {
            code: 0,
            stdout: `${opts.cwd}\n${opts.cwd}/.git\n${opts.cwd}/.git\n`,
            stderr: "",
          };
        }
        if (args[0] === "symbolic-ref") {
          const b = opts.on === "build-box" ? remoteBranch : localBranch;
          return { code: 0, stdout: `${b}\n`, stderr: "" };
        }
        return { code: 1, stdout: "", stderr: "unexpected" };
      },
    });

    const controller = createArborController(host, { git: { refreshIntervalMs: 15_000 } });
    const baseSnapshot = {
      home: "/Users/alice",
      now: 1_000_000,
      spaces: [
        makeSpace({ id: "sp-local", name: "kit", folder: "/Users/alice/Projects/kit", machine: null }),
        makeSpace({ id: "sp-remote", name: "srv", folder: "/srv/api", machine: "build-box" }),
      ],
      panes: [],
      agents: [],
      machines: [
        { name: null, layout: "ready" },
        { name: "build-box", layout: "ready" },
      ],
      remoteMachines: [{ name: "build-box", state: "connected", temporary: false }],
      window: { platform: "macos", visible: true },
    };

    await controller.refreshGit(baseSnapshot);
    const vm1 = controller.project(baseSnapshot);
    assert.equal(vm1.machines[0].nodes[0].children[0].inlineBranch, "main");
    assert.equal(vm1.machines[1].nodes[0].children[0].inlineBranch, "release/1.0");

    // Local repo `.git` is watched; remote repo is NOT watched via watchFolder
    assert.deepEqual(
      calls.watches.map((w) => w.path),
      ["/Users/alice/Projects/kit/.git"],
    );

    // User switches branch in local terminal -> watchFolder fires -> branch refreshes automatically
    localBranch = "feat/branch-groups";
    const beforeNotify = changeNotifications;
    calls.watches[0].handle.trigger(["HEAD"]);
    await new Promise((r) => setTimeout(r, 30));

    const vm2 = controller.project(baseSnapshot);
    assert.equal(vm2.machines[0].nodes[0].children[0].inlineBranch, "feat/branch-groups");
    assert.ok(changeNotifications > beforeNotify, "expected watch refresh to notify host");
    // Watch is re-armed for future checkouts
    assert.equal(calls.watches.length, 2);

    // Remote branch switches while window is HIDDEN -> periodic refresh MUST NOT run
    remoteBranch = "release/2.0";
    const execBeforeHidden = calls.exec.length;
    await controller.refreshGit({
      ...baseSnapshot,
      now: 1_060_000,
      window: { platform: "macos", visible: false },
    });
    assert.equal(calls.exec.length, execBeforeHidden);
    assert.equal(controller.project(baseSnapshot).machines[1].nodes[0].children[0].inlineBranch, "release/1.0");

    // Window becomes VISIBLE again after interval -> periodic refresh updates remote branch
    const visibleChanged = await controller.refreshGit({
      ...baseSnapshot,
      now: 1_060_000,
      window: { platform: "macos", visible: true },
    });
    assert.equal(visibleChanged, true);
    assert.equal(controller.project(baseSnapshot).machines[1].nodes[0].children[0].inlineBranch, "release/2.0");

    // Closing controller cancels active FolderWatch handle cleanly
    const activeWatchHandle = calls.watches[1].handle;
    controller.close();
    assert.equal(activeWatchHandle.cancelled, true);
  });

  it("cancels stale watches when a workspace closes and signals needsGitRefresh for new or reconnected places", async () => {
    let remoteOnline = false;
    const { host, calls } = makeHost({
      async exec(_cmd, args, opts) {
        if (opts.on === "build-box" && !remoteOnline) {
          throw new Error("unreachable");
        }
        if (args.includes("--show-toplevel")) {
          return { code: 0, stdout: `${opts.cwd}\n${opts.cwd}/.git\n${opts.cwd}/.git\n`, stderr: "" };
        }
        if (args[0] === "symbolic-ref") {
          return { code: 0, stdout: "main\n", stderr: "" };
        }
        return { code: 1, stdout: "", stderr: "unexpected" };
      },
    });

    const controller = createArborController(host, { git: { refreshIntervalMs: 30_000 } });
    const snap1 = {
      home: "/Users/alice",
      now: 500_000,
      spaces: [
        makeSpace({ id: "sp-1", name: "kit", folder: "/Users/alice/Projects/kit", machine: null }),
        makeSpace({ id: "sp-r", name: "srv", folder: "/srv/api", machine: "build-box" }),
      ],
      panes: [],
      agents: [],
      machines: [
        { name: null, layout: "ready" },
        { name: "build-box", layout: "unavailable" },
      ],
      window: { platform: "macos", visible: true },
    };

    assert.equal(controller.needsGitRefresh(snap1), true);
    await controller.refreshGit(snap1);
    assert.equal(controller.needsGitRefresh(snap1), false);
    assert.equal(calls.watches.length, 1);

    // Local space closes -> needsGitRefresh detects stale watch & refreshGit cancels it
    const snapClosed = {
      ...snap1,
      now: 501_000,
      spaces: [snap1.spaces[1]],
    };
    assert.equal(controller.needsGitRefresh(snapClosed), true);
    await controller.refreshGit(snapClosed);
    assert.equal(calls.watches[0].handle.cancelled, true);

    // Remote machine comes back online ("ready") -> needsGitRefresh becomes true immediately and resolves branch
    remoteOnline = true;
    const snapReconnected = {
      ...snapClosed,
      now: 502_000,
      machines: [
        { name: null, layout: "ready" },
        { name: "build-box", layout: "ready" },
      ],
    };
    assert.equal(controller.needsGitRefresh(snapReconnected), true);
    const changed = await controller.refreshGit(snapReconnected);
    assert.equal(changed, true);
    assert.equal(controller.project(snapReconnected).machines[1].nodes[0].children[0].inlineBranch, "main");

    controller.close();
  });
});
