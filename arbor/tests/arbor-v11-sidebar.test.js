import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  ACCENT_PALETTE,
  ACCENT_PALETTE_KEYS,
  hashWorkspaceAccentKey,
  isLightTheme,
  resolveAccentHex,
  resolveWorkspaceAccentKey,
} from "../mods/arbor-sidebar/core/accent.js";
import {
  ARBOR_DATA_SUBDIR,
  DEFAULT_ARBOR_SETTINGS,
  DEFAULT_CANOPY_SETTINGS,
  SHARED_KEYS,
  normalizeRegistryDoc,
  normalizeSettings,
} from "../mods/arbor-sidebar/core/storage.js";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  createArborController,
  describeMachineIndicator,
  formatSessionTooltip,
} from "../mods/arbor-sidebar/core/controller.js";
import {
  reconstructPhysicalCwd,
  resolveGitPath,
} from "../mods/arbor-sidebar/core/git-resolver.js";
import { formatInboxDoneTooltip } from "../mods/arbor-sidebar/core/attention.js";

function makeFakeFs(initialFiles = {}) {
  const files = new Map(Object.entries(initialFiles));
  const port = {
    appHome: () => "/fake/herdr-home",
    async mkdir() {},
    async readTextFile(path) {
      return files.has(path) ? files.get(path) : null;
    },
    async writeTextFile(path, text, expected) {
      const current = files.has(path) ? files.get(path) : null;
      if (current !== expected) throw new Error(`CAS mismatch for ${path}`);
      files.set(path, text);
      return null;
    },
  };
  return { port, files };
}

function makeHost(fakeFs = makeFakeFs(), overrides = {}) {
  const calls = {
    run: [],
    agentOrders: [],
    shared: new Map(),
    storage: new Map(),
    exec: [],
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
    async exec(cmd, args, opts) {
      calls.exec.push({ cmd, args, opts });
      return { code: 128, stdout: "", stderr: "fatal: not a git repository\n" };
    },
    ...overrides,
  };
  return { host, calls, fakeFs };
}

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
  branch = null,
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
    branch,
    active,
    status: null,
    tabs,
  };
}

describe("Slice 1 — Workspace Accent palette, dockRecentLimit settings, setWorkspaceColor & dockContext", () => {
  it("exports canonical 8-color palette, deterministic FNV-1a hash, and theme-adaptive hex resolution", () => {
    assert.deepEqual(ACCENT_PALETTE_KEYS, [
      "indigo",
      "teal",
      "violet",
      "amber",
      "sky",
      "coral",
      "emerald",
      "rose",
    ]);
    assert.equal(ACCENT_PALETTE.indigo.dark, "#7c8cf8");
    assert.equal(ACCENT_PALETTE.indigo.light, "#4f5ee6");
    assert.equal(ACCENT_PALETTE.rose.dark, "#e875a3");
    assert.equal(ACCENT_PALETTE.rose.light, "#be3e74");

    // Independent known-good FNV-1a check for "" -> h=2166136261 -> 2166136261 % 8 = 5 ("coral")
    assert.equal(hashWorkspaceAccentKey(""), "coral");
    const autoApi = hashWorkspaceAccentKey("local:/Users/alice/Projects/api");
    assert.equal(ACCENT_PALETTE_KEYS.includes(autoApi), true);
    assert.equal(hashWorkspaceAccentKey("local:/Users/alice/Projects/api"), autoApi);

    assert.equal(isLightTheme({ chrome: "#18181b" }), false);
    assert.equal(isLightTheme({ chrome: "#f5f5f7" }), true);
    assert.equal(isLightTheme({ background: "#ffffff" }), true);
    assert.equal(isLightTheme({}), false);

    assert.equal(resolveAccentHex("teal", { chrome: "#111114" }), "#2cc5b3");
    assert.equal(resolveAccentHex("teal", { chrome: "#fafafa" }), "#168c7e");
    assert.equal(resolveWorkspaceAccentKey("local:/repo", "emerald"), "emerald");
    assert.equal(resolveWorkspaceAccentKey("local:/repo", "invalid-color"), hashWorkspaceAccentKey("local:/repo"));
    assert.equal(resolveWorkspaceAccentKey("local:/repo", null), hashWorkspaceAccentKey("local:/repo"));
  });

  it("normalizes dockRecentLimit (0..8, default 3), removes dockAutoSurfaceActive, and preserves accentColor/dismissedDone", () => {
    assert.deepEqual(DEFAULT_ARBOR_SETTINGS, {
      locale: "en",
      showInbox: true,
      showDormantWorkspaces: true,
      systemNotifications: true,
      dockMode: "single-row",
      dockRecentLimit: 3,
      dockRightZone: "tabs",
      defaultAgent: null,
      canopy: DEFAULT_CANOPY_SETTINGS,
    });
    assert.equal("dockAutoSurfaceActive" in DEFAULT_ARBOR_SETTINGS, false);

    const legacyNormalized = normalizeSettings({ dockAutoSurfaceActive: false });
    assert.equal("dockAutoSurfaceActive" in legacyNormalized, false);
    assert.equal(legacyNormalized.dockRecentLimit, 3);

    assert.equal(normalizeSettings({ dockRecentLimit: 0 }).dockRecentLimit, 0);
    assert.equal(normalizeSettings({ dockRecentLimit: 8 }).dockRecentLimit, 8);
    assert.equal(normalizeSettings({ dockRecentLimit: 12 }).dockRecentLimit, 8);
    assert.equal(normalizeSettings({ dockRecentLimit: -4 }).dockRecentLimit, 0);
    assert.equal(normalizeSettings({ dockRecentLimit: Number.NaN }).dockRecentLimit, 3);
    assert.equal(normalizeSettings({ dockRecentLimit: "5" }).dockRecentLimit, 3);
    // Right zone is permanently locked to Dock Tabs ("tabs"); legacy persisted "recent" normalizes cleanly.
    assert.equal(normalizeSettings({ dockRecentLimit: 5 }).dockRightZone, "tabs");
    assert.equal(normalizeSettings({ dockRightZone: "recent" }).dockRightZone, "tabs");
    assert.equal(normalizeSettings({ dockRightZone: "bogus" }).dockRightZone, "tabs");

    const reg = normalizeRegistryDoc({
      version: 1,
      workspaces: {
        "local:/repo": {
          key: "local:/repo",
          folder: "/repo",
          accentColor: "amber",
        },
        "local:/bad": {
          key: "local:/bad",
          folder: "/bad",
          accentColor: "magenta",
        },
      },
      dismissedDone: { "tab-1": 12345, "tab-bad": -1 },
    });
    assert.equal(reg.workspaces["local:/repo"].accentColor, "amber");
    assert.equal(reg.workspaces["local:/bad"].accentColor, undefined);
    assert.deepEqual(reg.dismissedDone, { "tab-1": 12345 });
  });

  it("persists manual Workspace accentColor via setWorkspaceColor, inherits across worktree dedupe, and publishes rich dockContext", async () => {
    const fake = makeFakeFs();
    const { host, calls } = makeHost(fake);
    const controller = createArborController(host);
    await controller.loadPersistence();
    const claude = makeProgram("claude", "Claude Code", true);

    const snap = {
      home: "/Users/alice",
      now: 500_000,
      spaces: [
        makeSpace({
          id: "sp-api",
          name: "api",
          folder: "/Users/alice/Projects/api",
          branch: "main",
          active: true,
          tabs: [
            { id: "tab-1", index: 1, name: "Claude Code", named: false, active: true, status: "working", panes: 1, changed_at: 495_000 },
          ],
        }),
      ],
      panes: [
        {
          pane: "p-1",
          terminal: "t1",
          tab: "tab-1",
          title: "Add accents",
          cwd: "/Users/alice/Projects/api",
          branch: "feat/accents",
          status: "working",
          program: claude,
          focused: true,
        },
      ],
      agents: [
        {
          address: "t1",
          pane: "p-1",
          space: "sp-api",
          tab: "tab-1",
          status: "working",
          program: claude,
          title: "Add accents",
          seq: 1,
          focused: true,
        },
      ],
      machines: [{ name: null, layout: "ready" }],
      window: { platform: "macos", visible: true },
    };

    const vmAuto = controller.sync(snap);
    const wsKey = "local:/Users/alice/Projects/api";
    const wsAuto = vmAuto.machines[0].nodes[0].children[0];
    // ADR 0006: automatic accents hash the machine-free canonical identity, not the registry key.
    assert.equal(wsAuto.accentKey, hashWorkspaceAccentKey("path:~/Projects/api"));
    assert.equal(wsAuto.accentCustom, false);
    assert.equal(vmAuto.rail.machines[0].workspaces[0].accentKey, wsAuto.accentKey);
    assert.equal(vmAuto.rail.machines[0].workspaces[0].accentCustom, false);
    const dockCtxAuto = calls.shared.get(SHARED_KEYS.DOCK_CONTEXT);
    assert.equal(dockCtxAuto.workspaces[0].accentCustom, false);
    assert.equal(dockCtxAuto.sessions[0].accentCustom, false);

    // Override accent color manually -> propagates to Workspace, Rail, dockContext, and disk!
    assert.equal(controller.setWorkspaceColor(wsKey, "rose"), true);
    const vmCustom = controller.sync(snap);
    const wsCustom = vmCustom.machines[0].nodes[0].children[0];
    assert.equal(wsCustom.accentKey, "rose");
    assert.equal(wsCustom.accentCustom, true);
    assert.equal(vmCustom.rail.machines[0].workspaces[0].accentKey, "rose");
    assert.equal(vmCustom.rail.machines[0].workspaces[0].accentCustom, true);

    const dockCtx = calls.shared.get(SHARED_KEYS.DOCK_CONTEXT);
    assert.equal(dockCtx.workspaces[0].accentKey, "rose");
    assert.equal(dockCtx.workspaces[0].accentCustom, true);
    assert.equal(dockCtx.workspaces[0].inlineBranch, "feat/accents");
    assert.equal(dockCtx.sessions[0].accentKey, "rose");
    assert.equal(dockCtx.sessions[0].accentCustom, true);
    assert.equal(dockCtx.sessions[0].branch, "feat/accents");
    assert.equal(dockCtx.sessions[0].folder, "/Users/alice/Projects/api");
    assert.equal(dockCtx.sessions[0].displayPath, "~/Projects/api");
    assert.equal(dockCtx.sessions[0].lastMeaningfulTime, 495_000);

    await controller.flushPersistence();
    const persisted = JSON.parse(fake.files.get(`/fake/herdr-home/${ARBOR_DATA_SUBDIR}/registry.json`));
    assert.equal(persisted.workspaces[wsKey].accentColor, undefined);
    assert.equal(persisted.workspaceColors["path:~/Projects/api"].color, "rose");

    // Reload survives restart; setting null reverts to Auto hash
    const { host: host2 } = makeHost(fake);
    const reloaded = createArborController(host2);
    await reloaded.loadPersistence();
    const vmReloaded = reloaded.sync(snap);
    assert.equal(vmReloaded.machines[0].nodes[0].children[0].accentKey, "rose");
    assert.equal(vmReloaded.machines[0].nodes[0].children[0].accentCustom, true);

    assert.equal(reloaded.setWorkspaceColor(wsKey, null), true);
    const vmReset = reloaded.sync(snap);
    assert.equal(
      vmReset.machines[0].nodes[0].children[0].accentKey,
      hashWorkspaceAccentKey("path:~/Projects/api"),
    );
    assert.equal(vmReset.machines[0].nodes[0].children[0].accentCustom, false);
  });
});

describe("Slice 2 — Session-level Git branch & worktree affiliation", () => {
  it("drops --path-format=absolute and resolves relative --git-common-dir / --git-dir paths against cwd for Git < 2.31", async () => {
    assert.equal(resolveGitPath("/Users/alice/Projects/kit", ".git"), "/Users/alice/Projects/kit/.git");
    assert.equal(
      resolveGitPath("/Users/alice/Projects/kit/packages/web", "../../.git"),
      "/Users/alice/Projects/kit/.git",
    );
    assert.equal(
      resolveGitPath("/Users/alice/Projects/.worktrees/kit-feat", "../../kit/.git"),
      "/Users/alice/Projects/kit/.git",
    );
    assert.equal(
      resolveGitPath("/Users/alice/Projects/.worktrees/kit-feat", "/Users/alice/Projects/kit/.git/worktrees/kit-feat"),
      "/Users/alice/Projects/kit/.git/worktrees/kit-feat",
    );

    const { host, calls } = makeHost(makeFakeFs(), {
      async exec(cmd, args, opts) {
        calls.exec.push({ cmd, args, opts });
        // Simulate Git 2.25 rejecting --path-format=absolute!
        if (args.includes("--path-format=absolute")) {
          return { code: 129, stdout: "", stderr: "fatal: unrecognized argument: --path-format=absolute\n" };
        }
        if (args.includes("--show-toplevel")) {
          if (opts.cwd === "/Users/alice/Projects/.worktrees/kit-feat") {
            return {
              code: 0,
              stdout: "/Users/alice/Projects/.worktrees/kit-feat\n../../kit/.git\n../../kit/.git/worktrees/kit-feat\n",
              stderr: "",
            };
          }
          return {
            code: 0,
            stdout: "/Users/alice/Projects/kit\n.git\n.git\n",
            stderr: "",
          };
        }
        if (args[0] === "symbolic-ref") {
          const branch = opts.cwd.includes("kit-feat") ? "feat/auth" : "main";
          return { code: 0, stdout: `${branch}\n`, stderr: "" };
        }
        return { code: 1, stdout: "", stderr: "unexpected" };
      },
    });

    const controller = createArborController(host);
    const snap = {
      home: "/Users/alice",
      now: 100_000,
      spaces: [
        makeSpace({
          id: "sp-wt",
          name: "kit-feat",
          folder: "/Users/alice/Projects/.worktrees/kit-feat",
          active: true,
        }),
      ],
      panes: [],
      agents: [],
      machines: [{ name: null, layout: "ready" }],
      window: { platform: "linux", visible: true },
    };

    const changed = await controller.refreshGit(snap);
    assert.equal(changed, true);
    assert.equal(
      calls.exec.some((c) => c.args.includes("--path-format=absolute")),
      false,
      "git-resolver must never pass --path-format=absolute",
    );

    const vm = controller.sync(snap);
    const ws = vm.machines[0].nodes[0].children[0];
    assert.equal(ws.key, "local:/Users/alice/Projects/kit");
    assert.equal(ws.name, "kit");
    assert.equal(ws.inlineBranch, "feat/auth");
    controller.close();
  });

  it("affiliates multiple Tabs inside ONE Herdr Space across main checkout and linked worktree into Branch Groups and routes + launch to parent Space", async () => {
    const claude = makeProgram("claude", "Claude Code", true);
    const { host, calls } = makeHost(makeFakeFs(), {
      async exec(cmd, args, opts) {
        calls.exec.push({ cmd, args, opts });
        if (args.includes("--show-toplevel")) {
          if (opts.cwd === "/Users/alice/Projects/.worktrees/kit-feat") {
            return {
              code: 0,
              stdout: "/Users/alice/Projects/.worktrees/kit-feat\n../../kit/.git\n../../kit/.git/worktrees/kit-feat\n",
              stderr: "",
            };
          }
          if (opts.cwd === "/Users/alice/Projects/kit") {
            return {
              code: 0,
              stdout: "/Users/alice/Projects/kit\n.git\n.git\n",
              stderr: "",
            };
          }
        }
        if (args[0] === "symbolic-ref") {
          return {
            code: 0,
            stdout: opts.cwd.includes("kit-feat") ? "feat/auth\n" : "main\n",
            stderr: "",
          };
        }
        return { code: 128, stdout: "", stderr: "fatal: not a git repository\n" };
      },
    });

    const controller = createArborController(host);
    // Single Herdr Space `sp-1` containing two Tabs: one in main repo, one cd'ed into linked worktree!
    const snap = {
      home: "/Users/alice",
      now: 200_000,
      spaces: [
        makeSpace({
          id: "sp-1",
          name: "kit",
          folder: "/Users/alice/Projects/kit",
          branch: "main",
          active: true,
          tabs: [
            { id: "tab-main", index: 1, name: "Claude Code", named: false, active: true, status: "working", panes: 1, changed_at: 199_000 },
            { id: "tab-wt", index: 2, name: "Claude Code", named: false, active: false, status: "idle", panes: 1, changed_at: 195_000 },
          ],
        }),
      ],
      panes: [
        {
          pane: "p-main",
          terminal: "t-main",
          tab: "tab-main",
          title: "Release notes",
          cwd: "/Users/alice/Projects/kit",
          branch: "main",
          status: "working",
          program: claude,
          focused: true,
        },
        {
          pane: "p-wt",
          terminal: "t-wt",
          tab: "tab-wt",
          title: "OAuth PKCE",
          cwd: "/Users/alice/Projects/.worktrees/kit-feat",
          branch: "feat/auth",
          status: "idle",
          program: claude,
          focused: false,
        },
      ],
      agents: [
        { address: "t-main", pane: "p-main", space: "sp-1", tab: "tab-main", status: "working", program: claude, title: "Release notes", seq: 2, focused: true },
        { address: "t-wt", pane: "p-wt", space: "sp-1", tab: "tab-wt", status: "idle", program: claude, title: "OAuth PKCE", seq: 1, focused: false },
      ],
      machines: [{ name: null, layout: "ready" }],
      window: { platform: "macos", visible: true },
    };

    // Frame 0 (before git rev-parse): pane.branch is already available so both tabs show their branches immediately
    const vmFrame0 = controller.sync(snap);
    assert.equal(vmFrame0.machines[0].nodes.length, 1);

    // Refresh git -> MUST probe BOTH space folder AND every live pane.cwd (including linked worktree!)
    await controller.refreshGit(snap);
    const probedCwds = [...new Set(calls.exec.map((c) => c.opts.cwd))];
    assert.equal(probedCwds.includes("/Users/alice/Projects/kit"), true);
    assert.equal(probedCwds.includes("/Users/alice/Projects/.worktrees/kit-feat"), true);

    const vmResolved = controller.sync(snap);
    assert.equal(vmResolved.machines[0].nodes.length, 1);
    assert.equal(vmResolved.machines[0].nodes[0].label, "~/Projects");
    assert.equal(vmResolved.machines[0].nodes[0].children.length, 1);

    const ws = vmResolved.machines[0].nodes[0].children[0];
    assert.equal(ws.key, "local:/Users/alice/Projects/kit");
    assert.equal(ws.inlineBranch, null);
    assert.equal(ws.branchGroups.length, 2);
    assert.deepEqual(
      ws.branchGroups.map((bg) => ({
        branch: bg.branch,
        linked: bg.linked,
        folder: bg.folder,
        displayPath: bg.displayPath,
        primarySpaceId: bg.primarySpaceId,
        tabs: bg.sessions.map((s) => s.tabId),
      })),
      [
        {
          branch: "main",
          linked: false,
          folder: "/Users/alice/Projects/kit",
          displayPath: "~/Projects/kit",
          primarySpaceId: "sp-1",
          tabs: ["tab-main"],
        },
        {
          branch: "feat/auth",
          linked: true,
          folder: "/Users/alice/Projects/.worktrees/kit-feat",
          displayPath: "~/Projects/.worktrees/kit-feat",
          primarySpaceId: "sp-1",
          tabs: ["tab-wt"],
        },
      ],
    );

    // Clicking `+` (Alt+Click terminal) on the linked worktree Branch Group sharing parent space sp-1
    // MUST launch `tab.new` inside `sp-1` with the worktree `folder`!
    const wtBg = ws.branchGroups[1];
    controller.handlePlusClick({
      target: {
        kind: "branch-group",
        key: wtBg.key,
        workspaceKey: ws.key,
        folder: wtBg.folder,
        machine: wtBg.machine,
        name: ws.name,
        branch: wtBg.branch,
        spaceId: wtBg.primarySpaceId,
      },
      modifiers: { alt: true },
      platform: "macos",
      snapshot: snap,
    });
    assert.deepEqual(calls.run.at(-1), {
      cmd: "tab.new",
      args: {
        space: "sp-1",
        folder: "/Users/alice/Projects/.worktrees/kit-feat",
      },
    });
    controller.close();
  });

  it("resolves symlinked cwd (e.g. macOS /tmp -> /private/tmp) via --show-cdup without falsely marking main repo as linked worktree", async () => {
    assert.equal(
      reconstructPhysicalCwd("/private/tmp/repo", "", "/tmp/repo"),
      "/private/tmp/repo",
    );
    assert.equal(
      reconstructPhysicalCwd("/private/tmp/repo", "../../", "/tmp/repo/packages/web"),
      "/private/tmp/repo/packages/web",
    );

    const claude = makeProgram("claude", "Claude Code", true);
    const { host, calls } = makeHost(makeFakeFs(), {
      async exec(cmd, args, opts) {
        calls.exec.push({ cmd, args, opts });
        if (args.includes("--show-toplevel")) {
          assert.equal(args.includes("--show-cdup"), true);
          if (opts.cwd === "/tmp/repo") {
            return { code: 0, stdout: "/private/tmp/repo\n\n.git\n.git\n", stderr: "" };
          }
          if (opts.cwd === "/tmp/repo/packages/web") {
            return { code: 0, stdout: "/private/tmp/repo\n../../\n../../.git\n../../.git\n", stderr: "" };
          }
          if (opts.cwd === "/tmp/wt/repo-feat") {
            return {
              code: 0,
              stdout: "/private/tmp/wt/repo-feat\n\n../../repo/.git\n../../repo/.git/worktrees/repo-feat\n",
              stderr: "",
            };
          }
        }
        if (args[0] === "symbolic-ref") {
          return {
            code: 0,
            stdout: opts.cwd.includes("repo-feat") ? "feat/symlink\n" : "main\n",
            stderr: "",
          };
        }
        return { code: 128, stdout: "", stderr: "fatal: not a git repository\n" };
      },
    });

    const controller = createArborController(host);
    const snap = {
      home: "/Users/alice",
      now: 120_000,
      spaces: [
        makeSpace({
          id: "sp-root",
          name: "repo",
          folder: "/tmp/repo",
          active: true,
          tabs: [
            { id: "tab-root", index: 1, name: "Claude Code", active: true, status: "working", panes: 1, changed_at: 119_000 },
            { id: "tab-sub", index: 2, name: "Claude Code", active: false, status: "idle", panes: 1, changed_at: 118_000 },
          ],
        }),
      ],
      panes: [
        { pane: "p-root", terminal: "t-root", tab: "tab-root", title: "Root task", cwd: "/tmp/repo", status: "working", program: claude, focused: true },
        { pane: "p-sub", terminal: "t-sub", tab: "tab-sub", title: "Web pkg", cwd: "/tmp/repo/packages/web", status: "idle", program: claude, focused: false },
      ],
      agents: [],
      machines: [{ name: null, layout: "ready" }],
      window: { platform: "macos", visible: true },
    };

    await controller.refreshGit(snap);
    const vmMain = controller.sync(snap);
    const wsMain = vmMain.machines[0].nodes[0].children[0];
    assert.equal(wsMain.key, "local:/private/tmp/repo");
    assert.equal(wsMain.inlineBranch, "main");
    assert.deepEqual(wsMain.branchGroups, []);
    assert.equal(wsMain.sessions.every((s) => s.linked === false), true);

    // Adding a genuine linked worktree over symlink `/tmp/wt/repo-feat` creates 2 Branch Groups:
    // main (`linked: false`) and feat/symlink (`linked: true`).
    const snapWithWt = {
      ...snap,
      spaces: [
        ...snap.spaces,
        makeSpace({
          id: "sp-wt",
          name: "repo-feat",
          folder: "/tmp/wt/repo-feat",
          tabs: [{ id: "tab-wt", index: 1, name: "Claude Code", active: false, status: "idle", panes: 1, changed_at: 117_000 }],
        }),
      ],
      panes: [
        ...snap.panes,
        { pane: "p-wt", terminal: "t-wt", tab: "tab-wt", title: "WT task", cwd: "/tmp/wt/repo-feat", status: "idle", program: claude, focused: false },
      ],
    };

    await controller.refreshGit(snapWithWt);
    const vmWt = controller.sync(snapWithWt);
    const wsWt = vmWt.machines[0].nodes[0].children[0];
    assert.equal(wsWt.key, "local:/private/tmp/repo");
    assert.deepEqual(
      wsWt.branchGroups.map((bg) => ({ branch: bg.branch, linked: bg.linked })),
      [
        { branch: "main", linked: false },
        { branch: "feat/symlink", linked: true },
      ],
    );
    controller.close();
  });
});

describe("Slice 3 — Inbox Needs-you + single-line Done + persisted Clear", () => {
  it("surfaces blockedItems above compact doneItems with Workspace Accent, persists dismissInboxDone, and prunes on status change", async () => {
    const fake = makeFakeFs();
    const { host, calls } = makeHost(fake);
    const controller = createArborController(host);
    await controller.loadPersistence();
    const claude = makeProgram("claude", "Claude Code", true);

    const makeSnap = ({ doneStatus = "done", blockedStatus = "blocked", now = 300_000, doneChangedAt = 290_000 } = {}) => ({
      home: "/Users/alice",
      now,
      spaces: [
        makeSpace({
          id: "sp-api",
          name: "api",
          folder: "/Users/alice/Projects/api",
          branch: "feat/inbox",
          active: true,
          tabs: [
            { id: "tab-blocked", index: 1, name: "Claude Code", named: false, active: false, status: blockedStatus, panes: 1, changed_at: 295_000 },
            { id: "tab-done", index: 2, name: "Claude Code", named: false, active: false, status: doneStatus, panes: 1, changed_at: doneChangedAt },
          ],
        }),
      ],
      panes: [
        { pane: "p-b", terminal: "t-b", tab: "tab-blocked", title: "Approve migration", cwd: "/Users/alice/Projects/api", branch: "feat/inbox", status: blockedStatus, program: claude, focused: false },
        { pane: "p-d", terminal: "t-d", tab: "tab-done", title: "Write release changelog", cwd: "/Users/alice/Projects/api", branch: "feat/inbox", status: doneStatus, program: claude, focused: false },
      ],
      agents: [
        { address: "t-b", pane: "p-b", space: "sp-api", tab: "tab-blocked", status: blockedStatus, program: claude, title: "Approve migration", seq: 2, focused: false },
        { address: "t-d", pane: "p-d", space: "sp-api", tab: "tab-done", status: doneStatus, program: claude, title: "Write release changelog", seq: 1, focused: false },
      ],
      terminals: [
        { address: "t-b", state: "live", status: blockedStatus, status_ms: 295_000, report: { state: blockedStatus, kind: "permission", msg: "Allow prisma migrate?" } },
        { address: "t-d", state: "live", status: doneStatus, status_ms: doneChangedAt },
      ],
      machines: [{ name: null, layout: "ready" }],
      window: { platform: "macos", visible: true },
    });

    const snap1 = makeSnap();
    controller.sync(snap1);
    controller.setWorkspaceColor("local:/Users/alice/Projects/api", "emerald");
    const vm1 = controller.sync(snap1);

    assert.equal(vm1.blockedCount, 1);
    assert.equal(vm1.doneCount, 1);
    assert.equal(vm1.inbox.allClear, false);
    assert.equal(vm1.inbox.blockedCount, 1);
    assert.equal(vm1.inbox.doneCount, 1);
    assert.equal(vm1.inbox.count, 2);

    assert.equal(vm1.inbox.blockedItems[0].accentKey, "emerald");
    assert.equal(vm1.inbox.blockedItems[0].accentCustom, true);
    assert.equal(vm1.inbox.blockedItems[0].snippet, "Permission: Allow prisma migrate?");

    const doneItem = vm1.inbox.doneItems[0];
    assert.equal(doneItem.title, "Write release changelog");
    assert.equal(doneItem.accentKey, "emerald");
    assert.equal(doneItem.accentCustom, true);
    assert.equal(doneItem.status, "done");
    assert.equal(doneItem.snippet, null);
    assert.equal(doneItem.branch, "feat/inbox");

    const doneTip = formatInboxDoneTooltip(doneItem);
    assert.match(doneTip, /Write release changelog/);
    assert.match(doneTip, /api/);
    assert.match(doneTip, /feat\/inbox/);

    // Clicking Done item focuses its pane
    controller.focusInboxItem(doneItem);
    assert.deepEqual(calls.run.at(-1), { cmd: "pane.focus", args: { pane: "p-d" } });

    // Dismissing Done clears doneItems while keeping blockedItems intact and persists across reload!
    assert.equal(controller.dismissInboxDone(), 1);
    const vmCleared = controller.sync(snap1);
    assert.equal(vmCleared.inbox.blockedCount, 1);
    assert.equal(vmCleared.inbox.doneCount, 0);
    assert.equal(vmCleared.doneCount, 0);
    assert.equal(vmCleared.inbox.doneItems.length, 0);

    await controller.flushPersistence();

    const { host: host2 } = makeHost(fake);
    const reloaded = createArborController(host2);
    await reloaded.loadPersistence();
    const vmReloaded = reloaded.sync(snap1);
    assert.equal(vmReloaded.inbox.doneCount, 0);
    assert.equal(vmReloaded.inbox.blockedCount, 1);

    // When session transitions done -> working -> done again, dismissedDone prunes and it reappears!
    reloaded.sync(makeSnap({ doneStatus: "working", blockedStatus: "idle", now: 310_000 }));
    const vmAllClear = reloaded.sync(makeSnap({ doneStatus: "working", blockedStatus: "idle", now: 311_000 }));
    assert.equal(vmAllClear.inbox.allClear, true);
    assert.equal(vmAllClear.blockedCount, 0);
    assert.equal(vmAllClear.doneCount, 0);

    const vmDoneAgain = reloaded.sync(makeSnap({ doneStatus: "done", blockedStatus: "idle", now: 320_000, doneChangedAt: 320_000 }));
    assert.equal(vmDoneAgain.inbox.allClear, false);
    assert.equal(vmDoneAgain.inbox.blockedCount, 0);
    assert.equal(vmDoneAgain.inbox.doneCount, 1);
    assert.equal(vmDoneAgain.doneCount, 1);
    assert.equal(vmDoneAgain.inbox.doneItems[0].title, "Write release changelog");
  });

  it("keeps Inbox Done Clear dismissed across restarts when tab.changed_at is null and preserves remote dismissals while remote machines are loading", async () => {
    const fake = makeFakeFs();
    const { host } = makeHost(fake);
    const controller = createArborController(host);
    await controller.loadPersistence();
    const claude = makeProgram("claude", "Claude Code", true);

    const snapBeforeRestart = {
      home: "/Users/alice",
      now: 500_000,
      spaces: [
        makeSpace({
          id: "sp-local",
          name: "api",
          folder: "/Users/alice/Projects/api",
          active: true,
          tabs: [
            { id: "tab-local-done", index: 1, name: "Claude Code", active: false, status: "done", panes: 1, changed_at: null },
          ],
        }),
        makeSpace({
          id: "build-box/sp-remote",
          name: "srv",
          folder: "/srv/api",
          machine: "build-box",
          active: false,
          tabs: [
            { id: "build-box/tab-r1", index: 1, name: "Claude Code", active: false, status: "done", panes: 1, changed_at: 480_000 },
          ],
        }),
      ],
      panes: [
        { pane: "p-l", terminal: "t-l", tab: "tab-local-done", title: "Local done", cwd: "/Users/alice/Projects/api", status: "done", program: claude, focused: false },
        { pane: "build-box/p-r", terminal: "build-box/t-r", tab: "build-box/tab-r1", title: "Remote done", cwd: "/srv/api", status: "done", program: claude, focused: false },
      ],
      agents: [
        { address: "t-l", pane: "p-l", space: "sp-local", tab: "tab-local-done", status: "done", program: claude, title: "Local done", seq: 4, focused: false },
        { address: "build-box/t-r", pane: "build-box/p-r", space: "build-box/sp-remote", tab: "build-box/tab-r1", status: "done", program: claude, title: "Remote done", seq: 7, focused: false },
      ],
      machines: [
        { name: null, layout: "ready" },
        { name: "build-box", layout: "ready" },
      ],
      window: { platform: "macos", visible: true },
    };

    const vmInitial = controller.sync(snapBeforeRestart);
    assert.equal(vmInitial.inbox.doneCount, 2);
    assert.equal(controller.dismissInboxDone(), 2);
    assert.equal(controller.sync(snapBeforeRestart).inbox.doneCount, 0);
    await controller.flushPersistence();

    // Restart at a MUCH later clock (`now: 9_000_000`) while `build-box` is still `"loading"`
    // and both tabs report `changed_at: null` after restart.
    const { host: host2 } = makeHost(fake);
    const restarted = createArborController(host2);
    await restarted.loadPersistence();

    const snapRestartLoading = {
      home: "/Users/alice",
      now: 9_000_000,
      spaces: [snapBeforeRestart.spaces[0]], // build-box spaces not hydrated yet!
      panes: [snapBeforeRestart.panes[0]],
      agents: [snapBeforeRestart.agents[0]],
      machines: [
        { name: null, layout: "ready" },
        { name: "build-box", layout: "loading" },
      ],
      window: { platform: "macos", visible: true },
    };
    const vmLoading = restarted.sync(snapRestartLoading);
    assert.equal(vmLoading.inbox.doneCount, 0, "local done item with null changed_at must stay dismissed across restart");

    // Once build-box finishes loading (`layout: "ready"`) with its done tab still done (changed_at: null after restart),
    // the preserved dismissal keeps it hidden!
    const snapRemoteReady = {
      ...snapBeforeRestart,
      now: 9_005_000,
      spaces: [
        snapBeforeRestart.spaces[0],
        {
          ...snapBeforeRestart.spaces[1],
          tabs: [
            { id: "build-box/tab-r1", index: 1, name: "Claude Code", active: false, status: "done", panes: 1, changed_at: null },
          ],
        },
      ],
    };
    const vmRemoteReady = restarted.sync(snapRemoteReady);
    assert.equal(vmRemoteReady.inbox.doneCount, 0, "remote done item must stay dismissed after build-box finishes loading");

    // Once remote session transitions done -> working -> done while build-box is ready, it prunes and reappears!
    restarted.sync({
      ...snapRemoteReady,
      now: 9_010_000,
      spaces: [
        snapRemoteReady.spaces[0],
        {
          ...snapRemoteReady.spaces[1],
          tabs: [{ id: "build-box/tab-r1", index: 1, name: "Claude Code", active: false, status: "working", panes: 1, changed_at: 9_010_000 }],
        },
      ],
      panes: [
        snapRemoteReady.panes[0],
        { ...snapRemoteReady.panes[1], status: "working" },
      ],
      agents: [
        snapRemoteReady.agents[0],
        { ...snapRemoteReady.agents[1], status: "working" },
      ],
    });
    const vmRemoteDoneAgain = restarted.sync({
      ...snapRemoteReady,
      now: 9_020_000,
      spaces: [
        snapRemoteReady.spaces[0],
        {
          ...snapRemoteReady.spaces[1],
          tabs: [{ id: "build-box/tab-r1", index: 1, name: "Claude Code", active: false, status: "done", panes: 1, changed_at: 9_020_000 }],
        },
      ],
    });
    assert.equal(vmRemoteDoneAgain.inbox.doneCount, 1);
    assert.equal(vmRemoteDoneAgain.inbox.doneItems[0].sessionKey, "build-box/tab-r1");
  });
});

describe("Slice 4 — Session close actions, Machine indicators, Session tooltips & UI hygiene", () => {
  it("dispatches tab.close for closeSession and pane.close for closeSplitAgent immediately", () => {
    const { host, calls } = makeHost();
    const controller = createArborController(host);

    assert.equal(controller.closeSession({ tabId: "tab-42", key: "tab-42" }), true);
    assert.deepEqual(calls.run.at(-1), { cmd: "tab.close", args: { id: "tab-42" } });

    assert.equal(controller.closeSplitAgent({ paneId: "pane-7" }), true);
    assert.deepEqual(calls.run.at(-1), { cmd: "pane.close", args: { pane: "pane-7" } });

    assert.equal(controller.closeSession(null), false);
    assert.equal(controller.closeSplitAgent({}), false);
  });

  it("describes Machine connection indicators accurately and formats rich Session hover tooltips", () => {
    assert.deepEqual(describeMachineIndicator("connected"), {
      state: "connected",
      tone: "connected",
      text: null,
      spin: false,
      muted: false,
    });
    assert.deepEqual(describeMachineIndicator("connecting"), {
      state: "connecting",
      tone: "working",
      text: "connecting",
      spin: true,
      muted: false,
    });
    assert.deepEqual(describeMachineIndicator("loading"), {
      state: "connecting",
      tone: "working",
      text: "connecting",
      spin: true,
      muted: false,
    });
    assert.deepEqual(describeMachineIndicator("needs_login"), {
      state: "needs_login",
      tone: "blocked",
      text: "needs login",
      spin: false,
      muted: false,
    });
    assert.deepEqual(describeMachineIndicator("unreachable"), {
      state: "unreachable",
      tone: "offline",
      text: "offline",
      spin: false,
      muted: true,
    });

    const { host } = makeHost();
    const controller = createArborController(host);
    const vm = controller.project({
      home: "/Users/alice",
      spaces: [makeSpace({ id: "sp-1", name: "api", folder: "/Users/alice/Projects/api" })],
      machines: [{ name: null, layout: "ready" }],
      remoteMachines: [
        { name: "vps-ok", state: "connected", temporary: false },
        { name: "vps-auth", state: "needs_login", temporary: false },
        { name: "vps-down", state: "unreachable", temporary: false },
      ],
    });
    assert.equal(vm.machines.find((m) => m.id === "vps-ok").indicator.tone, "connected");
    assert.equal(vm.machines.find((m) => m.id === "vps-ok").indicator.text, null);
    assert.equal(vm.machines.find((m) => m.id === "vps-auth").indicator.text, "needs login");
    assert.equal(vm.machines.find((m) => m.id === "vps-down").indicator.tone, "offline");
    assert.equal(vm.machines.find((m) => m.id === "vps-down").indicator.text, "offline");

    const tip = formatSessionTooltip({
      title: "Refactor auth",
      status: "working",
      branch: "feat/oauth",
      elapsedLabel: "5m",
    });
    assert.match(tip, /Refactor auth/);
    assert.match(tip, /Working/);
    assert.match(tip, /⎇ feat\/oauth/);
    assert.match(tip, /Active 5m ago/);
  });

  it("enforces icon-only status glyphs in sidebar views and v1.1 controls in workspace-menu-view.js", () => {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const sidebarDir = path.resolve(here, "..", "mods", "arbor-sidebar");
    const mainJs = fs.readFileSync(path.join(sidebarDir, "main.js"), "utf8");
    const treeJs = fs.readFileSync(path.join(sidebarDir, "sidebar-tree.js"), "utf8");
    const inboxJs = fs.readFileSync(path.join(sidebarDir, "sidebar-inbox.js"), "utf8");
    const sessionRowsJs = fs.readFileSync(path.join(sidebarDir, "session-rows.js"), "utf8");
    const overlaysJs = fs.readFileSync(path.join(sidebarDir, "overlays.js"), "utf8");
    const menuViewJs = fs.readFileSync(path.join(sidebarDir, "workspace-menu-view.js"), "utf8");
    const settingsDialogJs = fs.readFileSync(path.join(sidebarDir, "settings-dialog.js"), "utf8");

    // No text status badges or resting elapsedLabel child in sidebar views
    for (const src of [mainJs, treeJs, inboxJs, sessionRowsJs]) {
      assert.equal(/\.child\(\s*["'](Needs you|working|done|idle)["']\s*\)/.test(src), false);
      assert.equal(/\.child\(\s*session\.elapsedLabel/.test(src), false);
    }

    // Session hover close & split close (session-rows.js), accentSwatch reuse, and 48px branch floor
    assert.match(sessionRowsJs, /closeSession/);
    assert.match(sessionRowsJs, /closeSplitPane/);
    assert.match(treeJs, /accentSwatch\(/);
    assert.match(inboxJs, /dismissInboxDone/);
    // Only the inline branch keeps a 48px floor; a floor on the repo title pads short names
    // ("learn") and pushes the branch glyph away from them.
    assert.equal((treeJs.match(/\.min_w\(48\)/g) ?? []).length, 1);
    assert.match(treeJs, /\.flex_shrink_1\(\)\s*\.min_w\(0\)\s*\.max_w\(136\)/);

    // Overlays drop dockAutoSurfaceActive, dockRightZone ("After the divider"), and dockRecentLimit,
    // while keeping setWorkspaceColor & resolveAccentHex
    assert.equal(/dockAutoSurfaceActive/.test(overlaysJs), false);
    assert.equal(/dockAutoSurfaceActive/.test(menuViewJs), false);
    assert.equal(/dockAutoSurfaceActive/.test(settingsDialogJs), false);
    assert.equal(/dockRightZone/.test(settingsDialogJs), false);
    assert.equal(/dockRecentLimit/.test(settingsDialogJs), false);
    assert.equal(/arbor-setting-dock-right-zone/.test(settingsDialogJs), false);
    assert.equal(/arbor-setting-dock-recent-limit/.test(settingsDialogJs), false);
    assert.match(menuViewJs, /setWorkspaceColor/);
    assert.match(menuViewJs, /resolveAccentHex/);
  });
});



