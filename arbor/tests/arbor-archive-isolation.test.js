import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { createArborController } from "../mods/arbor-sidebar/core/controller.js";
import { estimateArchiveConfirmHeight } from "../mods/arbor-sidebar/core/quick-launch.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const sidebarDir = path.resolve(here, "..", "mods", "arbor-sidebar");

function makeTestHost({ shared = new Map(), runSink = [], execImpl = null } = {}) {
  const files = new Map();
  return {
    files,
    shared,
    runSink,
    host: {
      appHome: () => "/fake/herdr",
      mkdir: async () => {},
      readTextFile: async (p) => files.get(p) ?? null,
      writeTextFile: async (p, text) => {
        files.set(p, text);
        return null;
      },
      shared: (k) => shared.get(k),
      setShared: (k, v) => shared.set(k, v),
      run: (cmd, args) => runSink.push({ cmd, args }),
      exec:
        execImpl ??
        (async () => ({ code: 128, stdout: "", stderr: "fatal: not a git repository" })),
    },
  };
}

describe("Exact Single-Workspace Archive Isolation", () => {
  it("archiving remote /root or intermediate non-Git /root/Projects closes only that exact Workspace and spares descendant Workspaces", async () => {
    const shared = new Map();
    const mainRuns = [];
    const { host: mainHost } = makeTestHost({
      shared,
      runSink: mainRuns,
      execImpl: async (_cmd, args, opts) => {
        if (opts?.on === "vps" && opts?.cwd === "/root/Projects/app-a") {
          if (args.includes("--show-toplevel")) {
            return {
              code: 0,
              stdout: "/root/Projects/app-a\n\n/root/Projects/app-a/.git\n/root/Projects/app-a/.git\n",
              stderr: "",
            };
          }
          return { code: 0, stdout: "main\n", stderr: "" };
        }
        return { code: 128, stdout: "", stderr: "fatal: not a git repository" };
      },
    });

    const mainCtrl = createArborController(mainHost);
    await mainCtrl.loadPersistence();

    const snap = {
      home: "/Users/alice",
      // Deliberately omit remoteHomes for `vps` (matches real Herdr snapshot behavior!)
      remoteHomes: {},
      now: 1_000_000,
      spaces: [
        {
          id: "vps/sp-root",
          name: "root",
          folder: "/root",
          machine: "vps",
          active: false,
          tabs: [{ id: "vps/tb-root", name: "zsh", active: true }],
        },
        {
          id: "vps/sp-projects",
          name: "Projects",
          folder: "/root/Projects",
          machine: "vps",
          active: false,
          tabs: [{ id: "vps/tb-projects", name: "zsh", active: true }],
        },
        {
          id: "vps/sp-app-a",
          name: "app-a",
          folder: "/root/Projects/app-a",
          machine: "vps",
          active: true,
          tabs: [{ id: "vps/tb-app-a", name: "dev", active: true }],
        },
        {
          id: "vps/sp-app-b",
          name: "app-b",
          folder: "/root/Projects/app-b",
          machine: "vps",
          active: false,
          tabs: [{ id: "vps/tb-app-b", name: "shell", active: true }],
        },
        {
          id: "sp-local-root",
          name: "root",
          folder: "/root",
          machine: null,
          active: false,
          tabs: [{ id: "tb-local-root", name: "zsh", active: true }],
        },
      ],
      panes: [
        { pane: "vps/p-root", tab: "vps/tb-root", terminal: "vps/t-root", cwd: "/root", program: { key: "zsh", name: "zsh", shell: true } },
        { pane: "vps/p-projects", tab: "vps/tb-projects", terminal: "vps/t-projects", cwd: "/root/Projects", program: { key: "zsh", name: "zsh", shell: true } },
        { pane: "vps/p-app-a", tab: "vps/tb-app-a", terminal: "vps/t-app-a", cwd: "/root/Projects/app-a", branch: "main", program: { key: "zsh", name: "zsh", shell: true } },
        { pane: "vps/p-app-b", tab: "vps/tb-app-b", terminal: "vps/t-app-b", cwd: "/root/Projects/app-b", program: { key: "zsh", name: "zsh", shell: true } },
        { pane: "p-local-root", tab: "tb-local-root", terminal: "t-local-root", cwd: "/root", program: { key: "zsh", name: "zsh", shell: true } },
      ],
      agents: [],
      terminals: [],
      machines: [
        { name: null, layout: "ready" },
        { name: "vps", layout: "ready" },
      ],
    };

    await mainCtrl.refreshGit(snap);
    mainCtrl.sync(snap);

    // 1. Archive remote `vps:/root` -> MUST close ONLY `vps/sp-root` (NOT Projects, app-a, app-b, or local:/root)
    assert.equal(mainCtrl.archiveWorkspace("vps:/root", snap), true);
    assert.deepEqual(mainRuns, [
      { cmd: "space.close", args: { id: "vps/sp-root", confirmed: true } },
    ]);

    // Descendant Workspaces remain active in registry and sidebar view-model
    const snapAfterRoot = {
      ...snap,
      now: 1_000_100,
      spaces: snap.spaces.filter((s) => s.id !== "vps/sp-root"),
      panes: snap.panes.filter((p) => p.tab !== "vps/tb-root"),
    };
    const vmAfterRoot = mainCtrl.sync(snapAfterRoot);
    const vpsSection = vmAfterRoot.machines.find((m) => m.id === "vps");
    const collectWs = (nodes) =>
      nodes.flatMap((n) => (n.kind === "workspace" ? [n] : collectWs(n.children ?? [])));
    const activeVpsKeys = collectWs(vpsSection.nodes)
      .filter((w) => !w.dormant)
      .map((w) => w.key)
      .sort();
    assert.deepEqual(activeVpsKeys, [
      "vps:/root/Projects",
      "vps:/root/Projects/app-a",
      "vps:/root/Projects/app-b",
    ]);

    // 2. Archive intermediate non-Git `vps:/root/Projects` from a cold overlay controller -> closes ONLY `vps/sp-projects`
    const overlayRuns = [];
    const { host: overlayHost } = makeTestHost({ shared, runSink: overlayRuns });
    const overlayCtrl = createArborController(overlayHost);
    assert.equal(overlayCtrl.archiveWorkspace("vps:/root/Projects", snapAfterRoot), true);
    assert.deepEqual(overlayRuns, [
      { cmd: "space.close", args: { id: "vps/sp-projects", confirmed: true } },
    ]);
  });

  it("archiving local $HOME or non-Git parent does not close spaces whose tabs cd'd into descendant Workspaces", async () => {
    const shared = new Map();
    const runSink = [];
    const { host } = makeTestHost({ shared, runSink });
    const ctrl = createArborController(host);
    await ctrl.loadPersistence();

    const snap = {
      home: "/Users/alice",
      now: 2_000_000,
      spaces: [
        {
          id: "sp-home",
          name: "~",
          folder: "/Users/alice",
          machine: null,
          active: false,
          tabs: [{ id: "tb-home", name: "zsh", active: true }],
        },
        {
          // Space originally opened in /Users/alice, then user cd'd into /Users/alice/Projects/app
          id: "sp-cd-app",
          name: "app",
          folder: "/Users/alice",
          machine: null,
          active: true,
          tabs: [{ id: "tb-cd-app", name: "app", active: true }],
        },
      ],
      panes: [
        { pane: "p-home", tab: "tb-home", terminal: "t-home", cwd: "/Users/alice", program: { key: "zsh", name: "zsh", shell: true } },
        { pane: "p-app", tab: "tb-cd-app", terminal: "t-app", cwd: "/Users/alice/Projects/app", program: { key: "zsh", name: "zsh", shell: true } },
      ],
      agents: [],
      terminals: [],
      machines: [{ name: null, layout: "ready" }],
    };

    ctrl.sync(snap);
    assert.equal(ctrl.archiveWorkspace("local:/Users/alice", snap), true);
    assert.deepEqual(runSink, [
      { cmd: "space.close", args: { id: "sp-home", confirmed: true } },
    ]);
  });

  it("archiving a Git Workspace from a cold overlay (no gitResolver, no dockContext) closes repo subdirs & linked worktree Branch Groups while sparing nested registered Workspaces and foreign tabs in shared spaces", async () => {
    const shared = new Map();
    const { host: mainHost } = makeTestHost({
      shared,
      execImpl: async (_cmd, args, opts) => {
        if (opts?.cwd === "/Users/alice/Projects/monorepo/packages/core") {
          if (args.includes("--show-toplevel")) {
            return {
              code: 0,
              stdout: "/Users/alice/Projects/monorepo\n../../\n/Users/alice/Projects/monorepo/.git\n/Users/alice/Projects/monorepo/.git\n",
              stderr: "",
            };
          }
          return { code: 0, stdout: "main\n", stderr: "" };
        }
        if (opts?.cwd === "/tmp/mono-wt-feat" || opts?.cwd === "/tmp/mono-wt-feat/apps/cli") {
          const cdup = opts.cwd.endsWith("/apps/cli") ? "../../" : "";
          if (args.includes("--show-toplevel")) {
            return {
              code: 0,
              stdout: `/private/tmp/mono-wt-feat\n${cdup}\n/Users/alice/Projects/monorepo/.git\n/Users/alice/Projects/monorepo/.git/worktrees/mono-wt-feat\n`,
              stderr: "",
            };
          }
          return { code: 0, stdout: "feat/archive\n", stderr: "" };
        }
        if (opts?.cwd === "/Users/alice/Projects/monorepo/vendor/nested-repo") {
          if (args.includes("--show-toplevel")) {
            return {
              code: 0,
              stdout: "/Users/alice/Projects/monorepo/vendor/nested-repo\n\n/Users/alice/Projects/monorepo/vendor/nested-repo/.git\n/Users/alice/Projects/monorepo/vendor/nested-repo/.git\n",
              stderr: "",
            };
          }
          return { code: 0, stdout: "develop\n", stderr: "" };
        }
        return { code: 128, stdout: "", stderr: "fatal: not a git repository" };
      },
    });

    const mainCtrl = createArborController(mainHost);
    await mainCtrl.loadPersistence();

    const snap = {
      home: "/Users/alice",
      now: 3_000_000,
      spaces: [
        {
          id: "sp-mono-sub",
          name: "monorepo",
          folder: "/Users/alice/Projects/monorepo",
          machine: null,
          active: false,
          tabs: [{ id: "tb-mono-sub", name: "core", active: true }],
        },
        {
          id: "sp-wt",
          name: "mono-wt-feat",
          folder: "/tmp/mono-wt-feat",
          machine: null,
          active: false,
          tabs: [{ id: "tb-wt-sub", name: "cli", active: true }],
        },
        {
          id: "sp-nested",
          name: "nested-repo",
          folder: "/Users/alice/Projects/monorepo/vendor/nested-repo",
          machine: null,
          active: true,
          tabs: [{ id: "tb-nested", name: "nested", active: true }],
        },
        {
          id: "sp-shared",
          name: "shared",
          folder: "/Users/alice/Projects/monorepo",
          machine: null,
          active: false,
          tabs: [
            { id: "tb-shared-mono", name: "mono tab", active: true },
            { id: "tb-shared-nested", name: "nested tab", active: false },
          ],
        },
      ],
      panes: [
        { pane: "p-mono-sub", tab: "tb-mono-sub", terminal: "t-mono-sub", cwd: "/Users/alice/Projects/monorepo/packages/core", branch: "main", program: { key: "zsh", name: "zsh", shell: true } },
        { pane: "p-wt-sub", tab: "tb-wt-sub", terminal: "t-wt-sub", cwd: "/tmp/mono-wt-feat/apps/cli", branch: "feat/archive", program: { key: "zsh", name: "zsh", shell: true } },
        { pane: "p-nested", tab: "tb-nested", terminal: "t-nested", cwd: "/Users/alice/Projects/monorepo/vendor/nested-repo", branch: "develop", program: { key: "zsh", name: "zsh", shell: true } },
        { pane: "p-s-mono", tab: "tb-shared-mono", terminal: "t-s-mono", cwd: "/Users/alice/Projects/monorepo/packages/core", branch: "main", program: { key: "zsh", name: "zsh", shell: true } },
        { pane: "p-s-nested", tab: "tb-shared-nested", terminal: "t-s-nested", cwd: "/Users/alice/Projects/monorepo/vendor/nested-repo/src", branch: "develop", program: { key: "zsh", name: "zsh", shell: true } },
      ],
      agents: [],
      terminals: [],
      machines: [{ name: null, layout: "ready" }],
    };

    await mainCtrl.refreshGit(snap);
    mainCtrl.sync(snap);

    // Simulate worst-case cold overlay: remove dockContext so Tier 3 fallback must resolve
    // Git subdirs, worktree subdirs, deeper registered Workspace exclusion, and shared spaces!
    const coldShared = new Map(shared);
    coldShared.delete("herdr-works.arbor.dockContext");
    const overlayRuns = [];
    const { host: overlayHost } = makeTestHost({ shared: coldShared, runSink: overlayRuns });
    const overlayCtrl = createArborController(overlayHost);

    assert.equal(overlayCtrl.archiveWorkspace("local:/Users/alice/Projects/monorepo", snap), true);
    assert.deepEqual(overlayRuns, [
      { cmd: "space.close", args: { id: "sp-mono-sub", confirmed: true } },
      { cmd: "space.close", args: { id: "sp-wt", confirmed: true } },
      { cmd: "tab.close", args: { id: "tb-shared-mono", confirmed: true } },
    ]);
  });

  it("archiving a non-Git Workspace in a shared space closes only its exact-pwd tab and preserves foreign descendant tabs", async () => {
    const shared = new Map();
    const runSink = [];
    const { host } = makeTestHost({ shared, runSink });
    const ctrl = createArborController(host);
    await ctrl.loadPersistence();

    const snap = {
      home: "/Users/alice",
      now: 3_500_000,
      spaces: [
        {
          id: "sp-mixed",
          name: "Projects",
          folder: "/root/Projects",
          machine: "vps",
          active: true,
          tabs: [
            { id: "vps/tb-proj", name: "proj", active: true },
            { id: "vps/tb-child", name: "child", active: false },
          ],
        },
      ],
      panes: [
        { pane: "vps/p-proj", tab: "vps/tb-proj", terminal: "vps/t-proj", cwd: "/root/Projects", program: { key: "zsh", name: "zsh", shell: true } },
        { pane: "vps/p-child", tab: "vps/tb-child", terminal: "vps/t-child", cwd: "/root/Projects/service-a", program: { key: "zsh", name: "zsh", shell: true } },
      ],
      agents: [],
      terminals: [],
      machines: [{ name: "vps", layout: "ready" }],
    };

    ctrl.sync(snap);
    assert.equal(ctrl.archiveWorkspace("vps:/root/Projects", snap), true);
    assert.deepEqual(runSink, [
      { cmd: "tab.close", args: { id: "vps/tb-proj", confirmed: true } },
    ]);
  });
});

describe("Active/Blocked Agent Archive Preflight & Guard", () => {
  const claude = { key: "claude", name: "Claude Code", icon: "icons/claude.svg", tint: false, agent: true };
  const codex = { key: "codex", name: "Codex", icon: "icons/codex.svg", tint: false, agent: true };
  const zsh = { key: "zsh", name: "zsh", shell: true, agent: false };

  it("inspectWorkspaceArchive detects working and blocked agent sessions (including split done+working), ignores idle/done/shell and foreign/descendant sessions, blocks unforced archive, and archives on force: true", async () => {
    const shared = new Map();
    const mainRuns = [];
    const { host: mainHost } = makeTestHost({ shared, runSink: mainRuns });
    const mainCtrl = createArborController(mainHost);
    await mainCtrl.loadPersistence();

    const snap = {
      home: "/Users/alice",
      now: 4_000_000,
      spaces: [
        {
          id: "sp-api",
          name: "api",
          folder: "/Users/alice/Projects/api",
          machine: null,
          active: true,
          tabs: [
            { id: "tb-working", name: "Refactor auth", status: "working", active: true },
            { id: "tb-blocked", name: "Approve migration", status: "blocked", active: false },
            { id: "tb-split", name: "Split review", status: "done", active: false },
            { id: "tb-done", name: "Finished tests", status: "done", active: false },
            { id: "tb-idle", name: "Idle agent", status: "idle", active: false },
            { id: "tb-shell", name: "zsh", status: null, active: false },
          ],
        },
        {
          // Shared space holding one foreign working agent for `other` + one idle shell for `api`
          id: "sp-shared",
          name: "shared",
          folder: "/Users/alice/Projects/api",
          machine: null,
          active: false,
          tabs: [
            { id: "tb-api-shell", name: "shell", status: null, active: false },
            { id: "tb-other-working", name: "Other project build", status: "working", active: true },
          ],
        },
      ],
      panes: [
        { pane: "p-working", tab: "tb-working", terminal: "t-working", cwd: "/Users/alice/Projects/api", title: "Refactor auth", status: "working", program: claude },
        { pane: "p-blocked", tab: "tb-blocked", terminal: "t-blocked", cwd: "/Users/alice/Projects/api", title: "Approve migration", status: "blocked", program: codex },
        { pane: "p-split-done", tab: "tb-split", terminal: "t-split-done", cwd: "/Users/alice/Projects/api", title: "Lint pass", status: "done", program: claude },
        { pane: "p-split-work", tab: "tb-split", terminal: "t-split-work", cwd: "/Users/alice/Projects/api", title: "Run integration", status: "working", program: codex },
        { pane: "p-done", tab: "tb-done", terminal: "t-done", cwd: "/Users/alice/Projects/api", title: "Finished tests", status: "done", program: claude },
        { pane: "p-idle", tab: "tb-idle", terminal: "t-idle", cwd: "/Users/alice/Projects/api", title: "Idle agent", status: "idle", program: claude },
        { pane: "p-shell", tab: "tb-shell", terminal: "t-shell", cwd: "/Users/alice/Projects/api", title: "zsh", status: null, program: zsh },
        { pane: "p-api-shell", tab: "tb-api-shell", terminal: "t-api-shell", cwd: "/Users/alice/Projects/api", title: "zsh", status: null, program: zsh },
        { pane: "p-other-working", tab: "tb-other-working", terminal: "t-other-working", cwd: "/Users/alice/Projects/other", title: "Other project build", status: "working", program: claude },
      ],
      agents: [
        { address: "t-working", pane: "p-working", tab: "tb-working", space: "sp-api", status: "working", title: "Refactor auth", program: claude, seq: 10 },
        { address: "t-blocked", pane: "p-blocked", tab: "tb-blocked", space: "sp-api", status: "blocked", title: "Approve migration", program: codex, seq: 11 },
        { address: "t-split-done", pane: "p-split-done", tab: "tb-split", space: "sp-api", status: "done", title: "Lint pass", program: claude, seq: 12 },
        { address: "t-split-work", pane: "p-split-work", tab: "tb-split", space: "sp-api", status: "working", title: "Run integration", program: codex, seq: 13 },
        { address: "t-done", pane: "p-done", tab: "tb-done", space: "sp-api", status: "done", title: "Finished tests", program: claude, seq: 14 },
        { address: "t-idle", pane: "p-idle", tab: "tb-idle", space: "sp-api", status: "idle", title: "Idle agent", program: claude, seq: 15 },
        { address: "t-other-working", pane: "p-other-working", tab: "tb-other-working", space: "sp-shared", status: "working", title: "Other project build", program: claude, seq: 16 },
      ],
      terminals: [],
      machines: [{ name: null, layout: "ready" }],
    };

    mainCtrl.sync(snap);
    mainCtrl.pins.apply({ type: "toggle", item: { kind: "workspace", key: "local:/Users/alice/Projects/api" } }).pinned;

    const inspection = mainCtrl.inspectWorkspaceArchive("local:/Users/alice/Projects/api", snap);
    assert.equal(inspection.workspaceKey, "local:/Users/alice/Projects/api");
    assert.equal(inspection.workspaceName, "api");
    assert.equal(inspection.requiresConfirm, true);
    assert.deepEqual(
      inspection.activeSessions.map((s) => ({ tabId: s.tabId, title: s.title, status: s.status })),
      [
        { tabId: "tb-blocked", title: "Approve migration", status: "blocked" },
        { tabId: "tb-working", title: "Refactor auth", status: "working" },
        { tabId: "tb-split", title: "Run integration", status: "working" },
      ],
    );

    // Unforced archiveWorkspace MUST block mutation and emit zero close commands
    assert.equal(mainCtrl.archiveWorkspace("local:/Users/alice/Projects/api", snap), false);
    assert.deepEqual(mainRuns, []);
    assert.equal(mainCtrl.registry.getWorkspace("local:/Users/alice/Projects/api").lifecycle, "active");
    assert.equal(mainCtrl.pins.has("workspace", "local:/Users/alice/Projects/api"), true);

    // Cold overlay controller sees the exact same preflight & executes cleanly with { force: true }
    const overlayRuns = [];
    const { host: overlayHost } = makeTestHost({ shared, runSink: overlayRuns });
    const overlayCtrl = createArborController(overlayHost);
    const overlayInspection = overlayCtrl.inspectWorkspaceArchive("local:/Users/alice/Projects/api", snap);
    assert.equal(overlayInspection.requiresConfirm, true);
    assert.equal(overlayInspection.activeSessions.length, 3);
    assert.equal(overlayCtrl.archiveWorkspace("local:/Users/alice/Projects/api", snap), false);
    assert.deepEqual(overlayRuns, []);

    assert.equal(overlayCtrl.archiveWorkspace("local:/Users/alice/Projects/api", snap, { force: true }), true);
    assert.equal(overlayCtrl.registry.getWorkspace("local:/Users/alice/Projects/api").lifecycle, "archived");
    assert.equal(overlayCtrl.pins.has("workspace", "local:/Users/alice/Projects/api"), false);
    assert.deepEqual(overlayRuns, [
      { cmd: "space.close", args: { id: "sp-api", confirmed: true } },
      { cmd: "tab.close", args: { id: "tb-api-shell", confirmed: true } },
    ]);
  });

  it("archives Dormant Workspaces and Workspaces with only idle/done/plain-shell sessions immediately without prompting (and ignores working agents in descendant Workspaces)", async () => {
    const shared = new Map();
    const runSink = [];
    const { host } = makeTestHost({ shared, runSink });
    const ctrl = createArborController(host);
    await ctrl.loadPersistence();

    const snap = {
      home: "/Users/alice",
      now: 5_000_000,
      spaces: [
        {
          id: "vps/sp-root",
          name: "root",
          folder: "/root",
          machine: "vps",
          active: false,
          tabs: [
            { id: "vps/tb-root-done", name: "Done task", status: "done", active: false },
            { id: "vps/tb-root-idle", name: "Idle agent", status: "idle", active: false },
            { id: "vps/tb-root-shell", name: "bash", status: null, active: true },
          ],
        },
        {
          // Descendant Workspace has an active working agent -> MUST NOT trigger confirmation for `/root`!
          id: "vps/sp-app",
          name: "app",
          folder: "/root/Projects/app",
          machine: "vps",
          active: true,
          tabs: [{ id: "vps/tb-app-work", name: "Building", status: "working", active: true }],
        },
        {
          id: "sp-dormant-seed",
          name: "dormant-proj",
          folder: "/Users/alice/Projects/dormant-proj",
          machine: null,
          active: false,
          tabs: [],
        },
      ],
      panes: [
        { pane: "vps/p-rd", tab: "vps/tb-root-done", terminal: "vps/t-rd", cwd: "/root", status: "done", program: claude },
        { pane: "vps/p-ri", tab: "vps/tb-root-idle", terminal: "vps/t-ri", cwd: "/root", status: "idle", program: codex },
        { pane: "vps/p-rs", tab: "vps/tb-root-shell", terminal: "vps/t-rs", cwd: "/root", status: null, program: zsh },
        { pane: "vps/p-aw", tab: "vps/tb-app-work", terminal: "vps/t-aw", cwd: "/root/Projects/app", status: "working", program: claude },
      ],
      agents: [
        { address: "vps/t-rd", pane: "vps/p-rd", tab: "vps/tb-root-done", space: "vps/sp-root", status: "done", title: "Done task", program: claude, seq: 1 },
        { address: "vps/t-ri", pane: "vps/p-ri", tab: "vps/tb-root-idle", space: "vps/sp-root", status: "idle", title: "Idle agent", program: codex, seq: 2 },
        { address: "vps/t-aw", pane: "vps/p-aw", tab: "vps/tb-app-work", space: "vps/sp-app", status: "working", title: "Building", program: claude, seq: 3 },
      ],
      terminals: [],
      machines: [
        { name: null, layout: "ready" },
        { name: "vps", layout: "ready" },
      ],
    };

    ctrl.sync(snap);
    // Close dormant-proj so it becomes a Dormant Workspace
    const snapWithDormant = {
      ...snap,
      now: 5_000_100,
      spaces: snap.spaces.filter((s) => s.id !== "sp-dormant-seed"),
    };
    ctrl.sync(snapWithDormant);

    const rootInspection = ctrl.inspectWorkspaceArchive("vps:/root", snapWithDormant);
    assert.equal(rootInspection.requiresConfirm, false);
    assert.deepEqual(rootInspection.activeSessions, []);
    assert.equal(ctrl.archiveWorkspace("vps:/root", snapWithDormant), true);
    assert.deepEqual(runSink, [
      { cmd: "space.close", args: { id: "vps/sp-root", confirmed: true } },
    ]);

    const dormantInspection = ctrl.inspectWorkspaceArchive("local:/Users/alice/Projects/dormant-proj", snapWithDormant);
    assert.equal(dormantInspection.requiresConfirm, false);
    assert.deepEqual(dormantInspection.activeSessions, []);
    assert.equal(ctrl.archiveWorkspace("local:/Users/alice/Projects/dormant-proj", snapWithDormant), true);
    assert.equal(ctrl.registry.getWorkspace("local:/Users/alice/Projects/dormant-proj").lifecycle, "archived");
  });

  it("estimateArchiveConfirmHeight returns an explicit bounded pixel height for kind:'popup'", () => {
    const h1 = estimateArchiveConfirmHeight(1);
    const h3 = estimateArchiveConfirmHeight(3);
    const h20 = estimateArchiveConfirmHeight(20);
    assert.ok(h1 >= 130 && h1 < h3);
    assert.ok(h3 <= 316);
    assert.equal(h20, 316);
  });

  it("wires the context menu Archive Workspace (its only entry point) through inspectWorkspaceArchive -> archive-confirm popup", () => {
    const treeJs = fs.readFileSync(path.join(sidebarDir, "sidebar-tree.js"), "utf8");
    const overlaysJs = fs.readFileSync(path.join(sidebarDir, "overlays.js"), "utf8");
    const menuJs = fs.readFileSync(path.join(sidebarDir, "workspace-menu-view.js"), "utf8");
    const popupJs = fs.readFileSync(path.join(sidebarDir, "archive-confirm-popup.js"), "utf8");

    assert.doesNotMatch(treeJs, /archiveWorkspace|openArchiveConfirmOverlay/);
    assert.match(overlaysJs, /renderWorkspaceMenu\(\{[^}]*openArchiveConfirm/);
    assert.match(menuJs, /inspectWorkspaceArchive\?\.\(workspaceKey,\s*snapshot,\s*\{\s*spaceIds\s*\}\)/);
    assert.match(overlaysJs, /mode === "archive-confirm"/);
    assert.match(popupJs, /kind:\s*"popup"/);
    assert.match(popupJs, /\.w_full\(\)[\s\S]*?\.min_h\(0\)[\s\S]*?\.h\(popupHeight\)/);
    assert.match(popupJs, /archive\.action\.confirmClose/);
    assert.match(popupJs, /archive\.action\.cancel/);
    assert.match(popupJs, /e\.key === "escape"/);
    assert.match(popupJs, /force:\s*true/);
    assert.match(
      popupJs,
      /liveInspection && Array\.isArray\(snapshot\?\.spaces\)\s*\?\s*liveInspection\.activeSessions\s*:\s*fallbackSessions/,
    );
  });
});
