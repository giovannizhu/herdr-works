// Two-mode Quick Switcher + cross-machine Folder Navigator, driven through
// the `createArborController(host)` seam with fake host ports (run, exec, pickFolder, shared, openOverlay).
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createArborController } from "../mods/arbor-sidebar/core/controller.js";
import {
  buildSwitcherDisplayEntries,
  navigatorDisplayIndexForSelection,
  rankSwitcherItems,
  resolveLandingKey,
  showInlineCreateFolderRow,
  switcherDisplayIndexForSelection,
  switcherEmptySection,
} from "../mods/arbor-sidebar/core/navigator-model.js";

const LOCAL_HOME = "/Users/alice";

// A tiny fake filesystem per machine, reached only through the `exec` host port.
function makeFakeMachines(spec = {}) {
  const machines = new Map();
  for (const [name, { home, dirs = [], unreachable = false }] of Object.entries(spec)) {
    const set = new Set();
    for (const d of dirs) {
      let cur = d;
      while (cur && cur !== "/") {
        set.add(cur);
        cur = cur.slice(0, cur.lastIndexOf("/")) || "/";
      }
    }
    set.add("/");
    machines.set(name, { home, dirs: set, unreachable });
  }
  return machines;
}

function expandTilde(p, home) {
  if (p === "~") return home;
  if (p.startsWith("~/")) return `${home}/${p.slice(2)}`;
  return p;
}

function makeHost({ fs = {}, agents = {}, dockContext = null, pickFolderResult = null, deferExec = false } = {}) {
  const machines = makeFakeMachines({
    local: { home: LOCAL_HOME, dirs: [] },
    ...fs,
  });
  const calls = { run: [], exec: [], overlays: [], pickFolder: 0, shared: new Map() };
  const pending = [];
  calls.shared.set("herdr-works.arbor.knownAgents", agents);
  if (dockContext) calls.shared.set("herdr-works.arbor.dockContext", dockContext);

  function runExec(cmd, args, opts = {}) {
    const m = machines.get(opts.on ?? "local");
    if (!m || m.unreachable) throw new Error("machine unreachable");
    if (cmd === "sh" && String(args[1]).startsWith("printf %s")) return { code: 0, stdout: m.home, stderr: "" };
    const [, , tag, rawPath] = args;
    const abs = expandTilde(rawPath, m.home).replace(/\/+$/, "") || "/";
    if (tag === "arbor-ls") {
      if (!m.dirs.has(abs)) return { code: 3, stdout: `${m.home}\n`, stderr: "" };
      const prefix = abs === "/" ? "/" : `${abs}/`;
      const kids = [...m.dirs]
        .filter((d) => d !== abs && d.startsWith(prefix) && !d.slice(prefix.length).includes("/"))
        .map((d) => d.slice(prefix.length));
      return { code: 0, stdout: [m.home, abs, ...kids].join("\n") + "\n", stderr: "" };
    }
    if (tag === "arbor-mkdir") {
      let cur = abs;
      while (cur && cur !== "/") {
        m.dirs.add(cur);
        cur = cur.slice(0, cur.lastIndexOf("/")) || "/";
      }
      return { code: 0, stdout: `${abs}\n`, stderr: "" };
    }
    return { code: 127, stdout: "", stderr: "unknown" };
  }

  const host = {
    home: () => LOCAL_HOME,
    run(cmd, args) {
      calls.run.push({ cmd, args });
    },
    shared: (key) => calls.shared.get(key),
    setShared: (key, value) => calls.shared.set(key, value),
    openOverlay(spec) {
      calls.overlays.push(spec);
      return `overlay-${calls.overlays.length}`;
    },
    async pickFolder(opts) {
      calls.pickFolder += 1;
      calls.pickFolderOpts = opts;
      return pickFolderResult;
    },
    async knownAgents({ on } = {}) {
      return agents[on ?? ""] ?? [];
    },
    async hc() {
      return { code: 0, stdout: JSON.stringify({ machines: [{ name: "vps", state: "connected" }] }), stderr: "" };
    },
    exec(cmd, args, opts) {
      calls.exec.push({ cmd, args, opts: opts ?? {} });
      if (!deferExec) {
        try {
          return Promise.resolve(runExec(cmd, args, opts));
        } catch (err) {
          return Promise.reject(err);
        }
      }
      return new Promise((resolve, reject) => {
        pending.push(() => {
          try {
            resolve(runExec(cmd, args, opts));
          } catch (err) {
            reject(err);
          }
        });
      });
    },
  };
  return { host, calls, machines, pending };
}

const CLAUDE = { key: "claude", name: "Claude Code", run: ["claude"], installed: true };

function makeSpace({ id, folder, machine = null, tabs = [] }) {
  return { id, index: 1, name: folder.split("/").pop(), named: false, folder, machine, branch: null, active: false, status: null, tabs };
}

describe("Arbor v2 Quick Switcher / Folder Navigator — opening the dialog", () => {
  it("top-bar Search opens Arbor's Quick Switcher dialog instead of Herdr's built-in picker", () => {
    const { host, calls } = makeHost();
    const controller = createArborController(host);

    controller.openSearch();

    assert.equal(calls.run.some((c) => c.cmd === "mod.open"), false);
    assert.equal(calls.overlays.length, 1);
    const spec = calls.overlays[0];
    assert.equal(spec.mod, "arbor-sidebar");
    assert.equal(spec.kind, "dialog");
    assert.ok(spec.width > 0 && spec.height > 0);
    assert.equal(spec.props.overlayMode, "switcher");
    assert.equal(spec.props.switcherMode, "switcher");
  });

  it("Machine header + opens Folder Navigator at the common parent of that machine's tracked Workspaces, falling back to ~", () => {
    const { host, calls } = makeHost();
    const controller = createArborController(host);
    controller.sync({
      home: LOCAL_HOME,
      spaces: [
        makeSpace({ id: "vps/s1", folder: "/home/dev/src/api", machine: "vps" }),
        makeSpace({ id: "vps/s2", folder: "/home/dev/src/web", machine: "vps" }),
        makeSpace({ id: "s3", folder: `${LOCAL_HOME}/Projects/app` }),
      ],
      machines: [{ name: null, layout: "ready" }, { name: "vps", layout: "ready" }],
    });

    controller.openNavigator({ machine: "vps" });
    assert.deepEqual(
      { mode: calls.overlays[0].props.switcherMode, machine: calls.overlays[0].props.machine, path: calls.overlays[0].props.path },
      { mode: "navigator", machine: "vps", path: "/home/dev/src" },
    );

    controller.openNavigator({ machine: null, snapshot: { home: LOCAL_HOME } });
    assert.equal(calls.overlays[1].props.path, "~/Projects");

    controller.openNavigator({ machine: "build-box" });
    assert.equal(calls.overlays[2].props.path, "~");
  });

  it("reuses the live sidebar's cached remote $HOME so a remote Directory Group + opens ~-relative in the dialog instance", async () => {
    const { host, calls } = makeHost({ fs: { vps: { home: "/home/dev", dirs: ["/home/dev/workspace/platform/api"] } } });
    const sidebar = createArborController(host);
    const snapshot = {
      home: LOCAL_HOME,
      spaces: [makeSpace({ id: "vps/s1", folder: "/home/dev/workspace/platform/api", machine: "vps" })],
      machines: [{ name: null, layout: "ready" }, { name: "vps", layout: "ready" }],
    };
    sidebar.sync(snapshot);
    await sidebar.refreshGit(snapshot);
    const homeLookups = calls.exec.filter((c) => String(c.args[1]).startsWith("printf %s")).length;
    assert.equal(homeLookups, 1);

    // The overlay is a separate controller instance sharing only `shared(...)` state.
    const dialogOwner = createArborController(host);
    dialogOwner.openNavigator({ machine: "vps", path: "/home/dev/workspace/platform" });
    assert.equal(calls.overlays.at(-1).props.path, "~/workspace/platform");
    const nav = dialogOwner.createNavigator({ mode: "navigator", machine: "vps", path: calls.overlays.at(-1).props.path });
    await nav.start();
    assert.deepEqual(nav.view().breadcrumbs.map((c) => c.label), ["~", "workspace", "platform"]);
    assert.equal(calls.exec.filter((c) => String(c.args[1]).startsWith("printf %s")).length, homeLookups);
  });

  it("Directory Group + opens a compacted chain at its deepest folder", () => {
    const { host, calls } = makeHost();
    const controller = createArborController(host);
    controller.openNavigator({ machine: null, path: "~/workspace/platform" });
    assert.equal(calls.overlays[0].props.switcherMode, "navigator");
    assert.equal(calls.overlays[0].props.path, "~/workspace/platform");
  });
});

const rowNames = (v) => v.rows.map((r) => (r.kind === "current" ? "." : r.name));

describe("Arbor v2 Folder Navigator — breadcrumbs and directory browsing", () => {
  it("opens a compacted Directory Group at its deepest folder with clickable ~ / workspace / platform breadcrumbs", async () => {
    const { host, calls } = makeHost({
      fs: { local: { home: LOCAL_HOME, dirs: [`${LOCAL_HOME}/workspace/platform/api`, `${LOCAL_HOME}/workspace/platform/web`, `${LOCAL_HOME}/workspace/docs`] } },
    });
    const controller = createArborController(host);
    const nav = controller.createNavigator({ mode: "navigator", machine: null, path: "~/workspace/platform" });
    await nav.start();

    let v = nav.view();
    assert.equal(v.mode, "navigator");
    assert.deepEqual(v.breadcrumbs, [
      { label: "~", path: "~" },
      { label: "workspace", path: "~/workspace" },
      { label: "platform", path: "~/workspace/platform" },
    ]);
    assert.deepEqual(rowNames(v), [".", "api", "web"]);
    assert.equal(v.rows[0].absPath, `${LOCAL_HOME}/workspace/platform`);
    assert.equal(calls.exec[0].opts.on, null);

    // Step up to an intermediate ancestor via its breadcrumb.
    await nav.navigateTo(v.breadcrumbs[1].path);
    v = nav.view();
    assert.equal(v.dir, "~/workspace");
    assert.equal(v.input, "~/workspace/");
    assert.deepEqual(rowNames(v), [".", "docs", "platform"]);
  });

  it("lists remote children through exec { on: machine }, badges Active / Dormant Workspaces, and hides dotfiles unless toggled or typed", async () => {
    const { host, calls } = makeHost({
      fs: { vps: { home: "/home/dev", dirs: ["/home/dev/src/api", "/home/dev/src/web", "/home/dev/src/new", "/home/dev/src/.cache"] } },
    });
    const controller = createArborController(host);
    controller.sync({
      home: LOCAL_HOME,
      spaces: [makeSpace({ id: "vps/s1", folder: "/home/dev/src/api", machine: "vps" })],
      machines: [{ name: null, layout: "ready" }, { name: "vps", layout: "ready" }],
    });
    // web was open earlier and is now Dormant.
    controller.sync({
      home: LOCAL_HOME,
      spaces: [
        makeSpace({ id: "vps/s1", folder: "/home/dev/src/api", machine: "vps" }),
        makeSpace({ id: "vps/s2", folder: "/home/dev/src/web", machine: "vps" }),
      ],
      machines: [{ name: null, layout: "ready" }, { name: "vps", layout: "ready" }],
    });
    controller.sync({
      home: LOCAL_HOME,
      spaces: [makeSpace({ id: "vps/s1", folder: "/home/dev/src/api", machine: "vps" })],
      machines: [{ name: null, layout: "ready" }, { name: "vps", layout: "ready" }],
    });

    const nav = controller.createNavigator({ mode: "navigator", machine: "vps", path: "/home/dev/src" });
    await nav.start();
    let v = nav.view();
    assert.equal(calls.exec.at(-1).opts.on, "vps");
    // Remote $HOME is learned from the listing, so the path renders ~-relative.
    assert.deepEqual(v.breadcrumbs.map((c) => c.label), ["~", "src"]);
    assert.deepEqual(
      v.rows.filter((r) => r.kind === "child").map((r) => [r.name, r.badge]),
      [["api", "active"], ["new", null], ["web", "dormant"]],
    );

    nav.toggleHidden();
    assert.deepEqual(rowNames(nav.view()), [".", ".cache", "api", "new", "web"]);
    nav.toggleHidden();
    nav.setInput("~/src/.c");
    v = nav.view();
    assert.deepEqual(rowNames(v), [".", ".cache"]);
    assert.equal(v.selected, 1);
  });

  it("ignores a stale listing that resolves after a newer one", async () => {
    const { host, pending } = makeHost({
      deferExec: true,
      fs: { local: { home: LOCAL_HOME, dirs: [`${LOCAL_HOME}/a/one`, `${LOCAL_HOME}/b/two`] } },
    });
    const controller = createArborController(host);
    const nav = controller.createNavigator({ mode: "navigator", path: "~/a" });
    const first = nav.start();
    const second = nav.setInput("~/b/");
    assert.equal(pending.length, 2);
    pending[1]();
    await second;
    pending[0]();
    assert.equal(await first, false);
    const v = nav.view();
    assert.equal(v.dir, "~/b");
    assert.deepEqual(rowNames(v), [".", "two"]);
  });

  it("marks an unreachable machine's listing as an error instead of throwing", async () => {
    const { host } = makeHost({ fs: { vps: { home: "/home/dev", dirs: [], unreachable: true } } });
    const controller = createArborController(host);
    const nav = controller.createNavigator({ mode: "navigator", machine: "vps", path: "~" });
    await nav.start();
    const v = nav.view();
    assert.equal(v.listing.status, "error");
    assert.match(v.listing.error, /vps/);
    assert.deepEqual(v.rows, []);
  });
});

describe("Arbor v2 Folder Navigator — New Folder… and System Picker…", () => {
  for (const machine of [null, "vps"]) {
    it(`creates a folder with mkdir -p on ${machine ?? "local"} and selects it immediately`, async () => {
      const home = machine ? "/home/dev" : LOCAL_HOME;
      const { host, calls, machines } = makeHost({
        fs: { [machine ?? "local"]: { home, dirs: [`${home}/src/api`] } },
      });
      const controller = createArborController(host);
      const nav = controller.createNavigator({ mode: "navigator", machine, path: "~/src" });
      await nav.start();

      assert.equal(await nav.createFolder("  "), false);
      assert.match(nav.view().newFolder.error, /name/i);
      assert.equal(await nav.createFolder("../escape"), false);

      assert.equal(await nav.createFolder("fresh-project"), true);
      const mkdirCall = calls.exec.find((c) => c.args[2] === "arbor-mkdir");
      assert.equal(mkdirCall.opts.on, machine);
      assert.match(mkdirCall.args[1], /mkdir -p/);
      assert.equal(machines.get(machine ?? "local").dirs.has(`${home}/src/fresh-project`), true);

      const v = nav.view();
      assert.equal(v.newFolder.open, false);
      assert.equal(v.rows[v.selected].name, "fresh-project");
      assert.equal(v.rows[v.selected].absPath, `${home}/src/fresh-project`);
    });
  }

  it("offers System Picker… only on local and jumps to the picked folder with it selected", async () => {
    const { host, calls } = makeHost({
      pickFolderResult: `${LOCAL_HOME}/Projects/beta`,
      fs: {
        local: { home: LOCAL_HOME, dirs: [`${LOCAL_HOME}/Projects/alpha`, `${LOCAL_HOME}/Projects/beta`] },
        vps: { home: "/home/dev", dirs: ["/home/dev/x"] },
      },
    });
    const controller = createArborController(host);
    const remote = controller.createNavigator({ mode: "navigator", machine: "vps", path: "~" });
    await remote.start();
    assert.equal(remote.view().canPickSystem, false);
    assert.equal(await remote.pickSystemFolder(), false);
    assert.equal(calls.pickFolder, 0);

    const nav = controller.createNavigator({ mode: "navigator", machine: null, path: "~" });
    await nav.start();
    assert.equal(nav.view().canPickSystem, true);
    assert.equal(await nav.pickSystemFolder(), true);
    // Glossary wording (review S8): the native dialog asks for a project folder.
    assert.deepEqual(calls.pickFolderOpts, { prompt: "Choose project folder" });
    const v = nav.view();
    assert.equal(v.dir, "~/Projects");
    assert.equal(v.rows[v.selected].absPath, `${LOCAL_HOME}/Projects/beta`);
  });
});

describe("Arbor v2 Folder Navigator — landing actions never mutate running terminals", () => {
  const forbidden = (calls) => calls.run.filter((c) => !["space.new", "tab.new", "pane.focus", "tab.select", "space.select"].includes(c.cmd));

  async function openAt(machine, home, opts = {}) {
    const fixture = makeHost({
      agents: opts.agents ?? { "": [CLAUDE], vps: [CLAUDE] },
      fs: { [machine ?? "local"]: { home, dirs: [`${home}/src/api`, `${home}/src/untracked`] } },
    });
    const controller = createArborController(fixture.host);
    const spaces = opts.spaces ?? [];
    const snapshot = { home: LOCAL_HOME, spaces, panes: [], machines: [{ name: null, layout: "ready" }] };
    if (spaces.length) controller.sync(snapshot);
    const nav = controller.createNavigator({ mode: "navigator", machine, path: "~/src", getSnapshot: () => snapshot });
    await nav.start();
    return { ...fixture, controller, nav };
  }

  it("Enter starts the Primary Agent in a new Workspace space for an untracked folder", async () => {
    const { nav, calls } = await openAt("vps", "/home/dev");
    nav.select(nav.view().rows.findIndex((r) => r.name === "untracked"));
    const res = await nav.land("agent");
    assert.equal(res.action, "agent");
    assert.deepEqual(calls.run.at(-1), {
      cmd: "space.new",
      args: { folder: "/home/dev/src/untracked", machine: "vps", argv: ["claude"] },
    });
    assert.deepEqual(forbidden(calls), []);
  });

  it("Enter falls back to a plain terminal when no coding agent is installed", async () => {
    const { nav, calls } = await openAt(null, LOCAL_HOME, { agents: {} });
    const res = await nav.land("agent");
    assert.equal(res.action, "terminal");
    assert.equal(res.fallback, true);
    assert.deepEqual(calls.run.at(-1), { cmd: "space.new", args: { folder: `${LOCAL_HOME}/src`, machine: "" } });
  });

  it("Alt+Enter opens a terminal as a new tab when the folder's Workspace is already open", async () => {
    const spaces = [makeSpace({ id: "s1", folder: `${LOCAL_HOME}/src/api`, tabs: [{ id: "t1", index: 1, name: "zsh" }] })];
    const { nav, calls } = await openAt(null, LOCAL_HOME, { spaces });
    nav.select(nav.view().rows.findIndex((r) => r.name === "api"));
    await nav.land("terminal");
    assert.deepEqual(calls.run.at(-1), { cmd: "tab.new", args: { space: "s1", folder: `${LOCAL_HOME}/src/api` } });
    assert.deepEqual(forbidden(calls), []);
  });

  it("Cmd/Ctrl+Enter adds the folder to the sidebar as a Dormant Workspace without spawning anything", async () => {
    const { nav, calls, controller } = await openAt(null, LOCAL_HOME);
    nav.select(nav.view().rows.findIndex((r) => r.name === "untracked"));
    const res = await nav.land("sidebar");
    assert.equal(res.action, "sidebar");
    assert.equal(calls.run.length, 0);
    const vm = controller.project({ home: LOCAL_HOME, machines: [{ name: null, layout: "ready" }] });
    const dormant = vm.dockContext.workspaces.find((w) => w.folder === `${LOCAL_HOME}/src/untracked`);
    assert.equal(dormant?.dormant, true);
    // A second landing in the same dialog is ignored (Enter delivered by both key and submit).
    assert.equal(await nav.land("agent"), null);
    assert.equal(calls.run.length, 0);
  });
});

const DOCK_CONTEXT = {
  workspaces: [
    { key: "local:/Users/alice/Projects/apollo", name: "apollo", folder: "/Users/alice/Projects/apollo", displayPath: "~/Projects/apollo", machine: null, dormant: false, status: "working", accentKey: "ansi4", inlineBranch: null, primarySpaceId: "s1", latestSession: { tabId: "t1", paneId: "p1", spaceId: "s1", address: "t1" } },
    { key: "vps:/home/dev/api-server", name: "api-server", folder: "/home/dev/api-server", displayPath: "/home/dev/api-server", machine: "vps", dormant: false, status: "idle", accentKey: "ansi2", inlineBranch: "main", primarySpaceId: "vps/s2", latestSession: { tabId: "vps/t2", paneId: "vps/p2", spaceId: "vps/s2", address: "vps/t2" } },
    { key: "local:/Users/alice/Projects/api-docs", name: "api-docs", folder: "/Users/alice/Projects/api-docs", displayPath: "~/Projects/api-docs", machine: null, dormant: true, status: null, accentKey: "ansi5", inlineBranch: null, primarySpaceId: null, latestSession: null },
  ],
  sessions: [
    { key: "t1", tabId: "t1", spaceId: "s1", paneId: "p1", address: "t1", workspaceKey: "local:/Users/alice/Projects/apollo", workspaceName: "apollo", accentKey: "ansi4", branch: "main", folder: "/Users/alice/Projects/apollo", displayPath: "~/Projects/apollo", machine: null, title: "fix rapid tests", status: "working", lastMeaningfulTime: 20, program: { key: "claude", name: "Claude Code" } },
    { key: "t9", tabId: "t9", spaceId: "s1", paneId: "p9", address: "t9", workspaceKey: "local:/Users/alice/Projects/apollo", workspaceName: "apollo", accentKey: "ansi4", branch: "feat/login", folder: "/Users/alice/Projects/apollo-login", displayPath: "~/Projects/apollo-login", machine: null, title: "login flow", status: "blocked", lastMeaningfulTime: 30, program: null },
    { key: "vps/t2", tabId: "vps/t2", spaceId: "vps/s2", paneId: "vps/p2", address: "vps/t2", workspaceKey: "vps:/home/dev/api-server", workspaceName: "api-server", accentKey: "ansi2", branch: "main", folder: "/home/dev/api-server", displayPath: "/home/dev/api-server", machine: "vps", title: "deploy", status: "idle", lastMeaningfulTime: 10, program: null },
  ],
};

describe("Arbor v2 Quick Switcher — cross-machine fuzzy search", () => {
  it("fuzzy-ranks Active / Dormant Workspaces, Branch Groups and live Sessions across machines with accent, machine and branch", async () => {
    const { host } = makeHost({ dockContext: DOCK_CONTEXT });
    const controller = createArborController(host);
    const nav = controller.createNavigator({ mode: "switcher" });
    await nav.start();

    let v = nav.view();
    assert.equal(v.mode, "switcher");
    assert.equal(v.multiMachine, true);
    const kinds = new Set(v.results.map((i) => `${i.kind}${i.dormant ? ":dormant" : ""}`));
    assert.deepEqual([...kinds].sort(), ["branch-group", "session", "workspace", "workspace:dormant"]);
    // Empty query: blocked ("Needs you") Sessions rank FIRST, followed by Workspaces (active before dormant), then other Sessions.
    assert.equal(v.results[0].kind, "session");
    assert.equal(v.results[0].status, "blocked");
    const wsIndices = v.results
      .map((item, idx) => ({ item, idx }))
      .filter(({ item }) => item.kind === "workspace");
    assert.equal(wsIndices.at(-1).item.dormant, true, "Dormant Workspace trails Active Workspaces within WORKSPACES section");

    nav.setInput("api");
    v = nav.view();
    assert.deepEqual(v.results.slice(0, 2).map((i) => i.label), ["api-server", "api-docs"]);
    const remote = v.results[0];
    assert.deepEqual([remote.machine, remote.branch, remote.accentKey], ["vps", "main", "ansi2"]);

    nav.setInput("vps dep");
    v = nav.view();
    assert.equal(v.results[0].label, "deploy");
    assert.equal(v.results[0].kind, "session");

    nav.setInput("login");
    v = nav.view();
    const branchGroup = v.results.find((i) => i.kind === "branch-group");
    assert.deepEqual([branchGroup?.branch, branchGroup?.status], ["feat/login", "blocked"]);
    assert.equal(v.results.some((i) => i.kind === "branch-group" && i.branch === "main"), false);
  });

  it("typing / or ~/ switches seamlessly into Folder Navigator path browsing, and back when the path is erased", async () => {
    const { host, calls } = makeHost({
      dockContext: DOCK_CONTEXT,
      fs: { local: { home: LOCAL_HOME, dirs: [`${LOCAL_HOME}/Projects/apollo`, "/opt/tools"] } },
    });
    const controller = createArborController(host);
    const nav = controller.createNavigator({ mode: "switcher" });
    await nav.start();

    await nav.setInput("~/");
    let v = nav.view();
    assert.equal(v.mode, "navigator");
    assert.deepEqual(rowNames(v), [".", "Projects"]);

    await nav.setInput("~/Pro");
    v = nav.view();
    assert.equal(v.filter, "Pro");
    assert.equal(v.rows[v.selected].name, "Projects");

    // Tab completes into the selected folder.
    await nav.complete();
    v = nav.view();
    assert.equal(v.input, "~/Projects/");
    assert.deepEqual(rowNames(v), [".", "apollo"]);

    await nav.setInput("/");
    v = nav.view();
    assert.deepEqual(v.breadcrumbs, [{ label: "/", path: "/" }]);
    assert.ok(rowNames(v).includes("opt"));

    nav.setInput("apo");
    v = nav.view();
    assert.equal(v.mode, "switcher");
    assert.equal(v.results[0].label, "apollo");
    assert.ok(calls.exec.every((c) => c.opts.on === null));
  });

  it("Enter focuses a live Session or Active Workspace, Alt+Enter opens a terminal there, and a Dormant Workspace starts its Primary Agent", async () => {
    const snapshot = { home: LOCAL_HOME, spaces: [], panes: [], machines: [{ name: null, layout: "ready" }] };
    const make = () => {
      const fixture = makeHost({ dockContext: DOCK_CONTEXT, agents: { "": [CLAUDE] } });
      const controller = createArborController(fixture.host);
      const nav = controller.createNavigator({ mode: "switcher", getSnapshot: () => snapshot });
      return { ...fixture, nav };
    };

    let { nav, calls } = make();
    nav.setInput("deploy");
    await nav.land("agent");
    assert.deepEqual(calls.run, [{ cmd: "pane.focus", args: { pane: "vps/p2" } }]);

    ({ nav, calls } = make());
    nav.setInput("apollo");
    await nav.land("agent");
    assert.deepEqual(calls.run, [{ cmd: "pane.focus", args: { pane: "p1" } }]);

    ({ nav, calls } = make());
    nav.setInput("api-server");
    await nav.land("terminal");
    assert.deepEqual(calls.run, [{ cmd: "space.new", args: { folder: "/home/dev/api-server", machine: "vps" } }]);

    ({ nav, calls } = make());
    nav.setInput("api-docs");
    await nav.land("agent");
    assert.deepEqual(calls.run, [
      { cmd: "space.new", args: { folder: "/Users/alice/Projects/api-docs", machine: "", argv: ["claude"] } },
    ]);
  });
});

describe("Arbor v2 Quick Switcher / Folder Navigator — keyboard landing parity", () => {
  it("maps Enter / Alt+Enter / Cmd+Enter (macOS) / Ctrl+Enter (Linux, Windows) to the three landing actions", () => {
    const key = (modifiers = {}) => ({ key: "enter", modifiers });
    assert.equal(resolveLandingKey(key(), "macos"), "agent");
    assert.equal(resolveLandingKey(key({ alt: true }), "macos"), "terminal");
    assert.equal(resolveLandingKey(key({ platform: true }), "macos"), "sidebar");
    assert.equal(resolveLandingKey(key({ control: true }), "macos"), "agent");
    assert.equal(resolveLandingKey(key({ control: true }), "linux"), "sidebar");
    assert.equal(resolveLandingKey(key({ alt: true }), "windows"), "terminal");
    assert.equal(resolveLandingKey({ key: "tab", modifiers: {} }, "linux"), null);
  });
});

describe("Arbor v2 Quick Switcher — Cmd/Ctrl+Enter reveals a Dormant Workspace (review P5)", () => {
  function workspaceNodes(vm) {
    const out = [];
    const walk = (nodes) => {
      for (const n of nodes ?? []) {
        if (n.kind === "workspace") out.push(n);
        walk(n.children);
      }
    };
    for (const m of vm.machines) walk(m.nodes);
    return out;
  }
  function groupNodes(vm) {
    const out = [];
    const walk = (nodes) => {
      for (const n of nodes ?? []) {
        if (n.kind === "directory-group") out.push(n);
        walk(n.children);
      }
    };
    for (const m of vm.machines) walk(m.nodes);
    return out;
  }

  it("registers it, expands its machine and Directory Group, highlights it, and expands a collapsed rail", async () => {
    const { host, calls } = makeHost({ dockContext: DOCK_CONTEXT });
    const folder = "/Users/alice/Projects/api-docs";
    const key = `local:${folder}`;
    // The sidebar and the dialog are separate controller instances sharing Herdr's `shared` state.
    const sidebar = createArborController(host);
    const snap = (px) => ({
      home: LOCAL_HOME,
      now: 1000,
      spaces: [],
      machines: [{ name: null, layout: "ready" }],
      layout: { id: "root", children: [{ id: "sidebar", size: { px } }] },
      window: { platform: "linux", visible: true },
    });

    const dialog = createArborController(host);
    const nav = dialog.createNavigator({ mode: "switcher" });
    await nav.start();
    nav.setInput("api-docs");
    nav.select(nav.view().results.findIndex((i) => i.dormant && i.folder === folder));
    const res = await nav.land("sidebar");
    assert.deepEqual(res, { action: "reveal", workspaceKey: key });
    assert.equal(calls.run.length, 0);

    // Hide it the ways a reveal must undo: Dormant hidden, its Directory Group and machine collapsed.
    const group = groupNodes(sidebar.project(snap(272))).find((g) => folder.startsWith(g.fullPath.replace(/^~/, LOCAL_HOME)));
    assert.ok(group, "expected a Directory Group above the Workspace");
    sidebar.toggleDirectoryGroup(group.key);
    sidebar.toggleMachine(null);
    sidebar.registry.updateSettings({ showDormantWorkspaces: false });
    assert.equal(workspaceNodes(sidebar.project(snap(272))).some((w) => w.key === key), false);

    assert.equal(sidebar.hasPendingReveal(), true);
    const taken = sidebar.takeReveal(snap(48), 1000);
    assert.deepEqual(taken, { workspaceKey: key, expandedRail: true });
    assert.equal(calls.run.at(-1).cmd, "layout.resize");
    const ws = workspaceNodes(sidebar.project(snap(272))).find((w) => w.key === key);
    assert.equal(ws?.revealed, true);
    assert.equal(sidebar.hasPendingReveal(), false);
    assert.equal(sidebar.takeReveal(snap(272), 1100), null);
    // The highlight fades; the revealed Workspace stays listed.
    const later = { ...snap(272), now: 60_000 };
    const after = workspaceNodes(sidebar.project(later)).find((w) => w.key === key);
    assert.equal(after?.revealed, false);
  });

  it("the sidebar consumes the reveal on a deferred timer (never in render) and scrolls the row into view", async () => {
    const { createRevealState, noteRevealRow, scheduleReveal, scrollRevealIntoView } = await import(
      "../mods/arbor-sidebar/sidebar-reveal.js"
    );
    const timers = [];
    let notified = 0;
    const cx = { timer: { after: (ms, fn) => timers.push({ ms, fn }) }, notify: () => (notified += 1) };
    let pending = true;
    const taken = [];
    const controller = {
      hasPendingReveal: () => pending,
      takeReveal: (snap) => {
        taken.push(snap);
        pending = false;
        return { workspaceKey: "local:/w", expandedRail: false };
      },
    };
    const state = createRevealState();
    const ctx = { state, controller, snapshot: () => ({ id: "snap" }), isClosed: () => false, cx };
    scheduleReveal(ctx);
    scheduleReveal(ctx); // idempotent while armed
    assert.equal(taken.length, 0, "render must not consume the reveal");
    assert.equal(timers.length, 1);
    timers.shift().fn(cx);
    assert.deepEqual(taken, [{ id: "snap" }]);
    assert.equal(notified, 1);

    const scrolled = [];
    noteRevealRow(state, "local:/other", 2);
    noteRevealRow(state, "local:/w", 5);
    scrollRevealIntoView(state, { scroll_to_item: (i) => scrolled.push(i) }, cx);
    for (const t of timers.splice(0)) if (t.ms === 0) t.fn(cx);
    assert.deepEqual(scrolled, [5]);
    scrollRevealIntoView(state, { scroll_to_item: (i) => scrolled.push(i) }, cx);
    assert.equal(timers.filter((t) => t.ms === 0).length, 0, "scrolls once");
  });
});

describe("Arbor v2 Folder Navigator — footer landing labels (review P6)", () => {
  it("uses the spec's landing action labels", async () => {
    const { resolveLandingButtons } = await import("../mods/arbor-sidebar/core/navigator-model.js");
    const folderButtons = resolveLandingButtons({ mode: "navigator", target: { type: "folder" } }, "en");
    const dormantButtons = resolveLandingButtons(
      { mode: "switcher", target: { type: "item", item: { kind: "workspace", dormant: true } } },
      "en",
    );
    const labels = [...folderButtons, ...dormantButtons].map((b) => b.label);
    for (const label of ["Start Primary Agent", "Open Terminal", "Add to Sidebar Only", "Reveal in Sidebar"]) {
      assert.ok(labels.includes(label), `missing footer label ${label}`);
    }
    for (const forbidden of ["Start Agent", "Keep in Sidebar", "Add to Sidebar"]) {
      assert.equal(labels.includes(forbidden), false, `unexpected legacy label ${forbidden}`);
    }
  });
});

describe("Arbor v2 Quick Switcher / Folder Navigator — Tab through the focused search Input", () => {
  // Live finding: a raw on_key_down never sees Tab while the search Input holds
  // the keyboard, because GPUI's own Tab binding moves focus first. Tab and Shift+Tab are
  // therefore bound as actions under the dialog's key context.
  it("binds Tab to completion and Shift+Tab to the parent folder under the dialog's own key context", async () => {
    const { SWITCHER_KEY_CONTEXT, switcherKeyBindings, SWITCHER_ACTIONS } = await import(
      "../mods/arbor-sidebar/core/navigator-model.js"
    );
    assert.equal(typeof SWITCHER_KEY_CONTEXT, "string");
    assert.deepEqual(switcherKeyBindings(), [
      { keystroke: "tab", action: SWITCHER_ACTIONS.complete, context: SWITCHER_KEY_CONTEXT },
      { keystroke: "shift-tab", action: SWITCHER_ACTIONS.parent, context: SWITCHER_KEY_CONTEXT },
    ]);

    const fs = await import("node:fs");
    const src = fs.readFileSync(new URL("../mods/arbor-sidebar/switcher-dialog.js", import.meta.url), "utf8");
    assert.match(src, /\.key_context\(SWITCHER_KEY_CONTEXT\)/);
    assert.match(src, /\.on_action\(SWITCHER_ACTIONS\.complete,/);
    assert.match(src, /\.on_action\(SWITCHER_ACTIONS\.parent,/);
    assert.match(src, /bind_keys\(switcherKeyBindings\(\)\)/);
  });
});

describe("Arbor v2 Folder Navigator — footer fits the dialog", () => {
  // Live finding: with the spec labels the local Folder Navigator footer
  // (New Folder… · System Picker… · Start Primary Agent ↵ · Open Terminal ⌥↵ · Add to Sidebar Only ⌘↵)
  // measured ~670px on macOS Retina and clipped the last button of the 640px dialog. Linux and
  // Windows spell the hints "Alt+↵" / "Ctrl+↵", about 40px more.
  it("is wide enough for the widest footer on every platform", async () => {
    const { SWITCHER_DIALOG_SIZE, buildSwitcherOverlaySpec } = await import("../mods/arbor-sidebar/core/navigator-model.js");
    const MEASURED_MACOS_FOOTER = 670;
    const LINUX_HINT_EXTRA = 40;
    assert.ok(SWITCHER_DIALOG_SIZE.width >= MEASURED_MACOS_FOOTER + LINUX_HINT_EXTRA);
    assert.equal(buildSwitcherOverlaySpec({ mode: "navigator" }).width, SWITCHER_DIALOG_SIZE.width);
  });
});

describe("P1 Quick Switcher — blocked-first urgency ranking & section headers", () => {
  it("ranks blocked (Needs you) Sessions first on empty query, ahead of Pinned, Workspaces, and other Sessions", async () => {
    const { host } = makeHost({ dockContext: DOCK_CONTEXT });
    // Pin api-server workspace and t1 working session to verify blocked still beats pinned!
    host.setShared("herdr-works.arbor.pins", [
      { kind: "workspace", key: "vps:/home/dev/api-server" },
      { kind: "session", key: "t1" },
    ]);
    const controller = createArborController(host);
    const nav = controller.createNavigator({ mode: "switcher" });
    await nav.start();

    const v = nav.view();
    assert.deepEqual(
      v.results.map((item) => [switcherEmptySection(item), item.id]),
      [
        ["needs-you", "session:t9"],
        ["pinned", "ws:vps:/home/dev/api-server"],
        ["pinned", "session:t1"],
        ["workspaces", "ws:local:/Users/alice/Projects/apollo"],
        ["workspaces", "bg:local:/Users/alice/Projects/apollo#/Users/alice/Projects/apollo-login@feat/login"],
        ["workspaces", "bg:local:/Users/alice/Projects/apollo#/Users/alice/Projects/apollo@main"],
        ["workspaces", "ws:local:/Users/alice/Projects/api-docs"],
        ["sessions", "session:vps/t2"],
      ],
    );

    // Display entries interleave 4 uppercase section headers on empty query while preserving 0..N-1 itemIndex mapping
    const entries = buildSwitcherDisplayEntries(v.results, "", "en");
    const headers = entries.filter((e) => e.kind === "header");
    assert.deepEqual(
      headers.map((h) => [h.section, h.label, h.urgent]),
      [
        ["needs-you", "NEEDS YOU", true],
        ["pinned", "PINNED", false],
        ["workspaces", "WORKSPACES", false],
        ["sessions", "SESSIONS", false],
      ],
    );
    const itemEntries = entries.filter((e) => e.kind === "item");
    assert.deepEqual(
      itemEntries.map((e) => e.itemIndex),
      v.results.map((_, i) => i),
    );

    // Keyboard Up/Down selection moves strictly across selectable rows (0..N-1) and maps cleanly to visual scroll index
    assert.equal(nav.view().selected, 0);
    assert.equal(switcherDisplayIndexForSelection(entries, 0), 1); // after NEEDS YOU header
    nav.moveSelection(1);
    assert.equal(nav.view().selected, 1);
    assert.equal(nav.view().target.item.id, "ws:vps:/home/dev/api-server");
    assert.equal(switcherDisplayIndexForSelection(entries, 1), 3); // after NEEDS YOU + item 0 + PINNED header
    nav.moveSelection(-1);
    assert.equal(nav.view().selected, 0);
    assert.equal(nav.view().target.item.id, "session:t9");

    // Non-empty query omits section headers and returns flat selectable entries
    const filtered = rankSwitcherItems(v.results, "api");
    const filteredEntries = buildSwitcherDisplayEntries(filtered, "api", "en");
    assert.equal(filteredEntries.some((e) => e.kind === "header"), false);
    assert.equal(filteredEntries.length, filtered.length);
  });

  it("renders section headers in switcher-rows.js (NEEDS YOU in t.blocked) and maps scroll index in switcher-dialog.js", async () => {
    const fs = await import("node:fs");
    const rowsJs = fs.readFileSync(new URL("../mods/arbor-sidebar/switcher-rows.js", import.meta.url), "utf8");
    const dialogJs = fs.readFileSync(new URL("../mods/arbor-sidebar/switcher-dialog.js", import.meta.url), "utf8");
    assert.match(rowsJs, /buildSwitcherDisplayEntries\(view\.results,\s*view\.input,\s*tr\.locale\)/);
    assert.match(rowsJs, /function renderSwitcherSectionHeader\(/);
    assert.match(rowsJs, /\.text_color\(entry\.urgent \? t\.blocked : t\.dim\)/);
    assert.match(dialogJs, /switcherDisplayIndexForSelection\(/);
  });
});

describe("Folder Navigator footer declutter & inline Create New Folder row", () => {
  it("shows inline '+ Create new folder…' row only when navigator listing is ready and newFolder bar is closed, offsetting scroll index by +1", () => {
    const readyClosed = { mode: "navigator", listing: { status: "ready" }, newFolder: { open: false }, selected: 0 };
    const readyOpen = { mode: "navigator", listing: { status: "ready" }, newFolder: { open: true }, selected: 0 };
    const loading = { mode: "navigator", listing: { status: "loading" }, newFolder: { open: false }, selected: 0 };
    const switcher = { mode: "switcher", listing: { status: "ready" }, newFolder: { open: false }, selected: 0 };

    assert.equal(showInlineCreateFolderRow(readyClosed), true);
    assert.equal(showInlineCreateFolderRow(readyOpen), false);
    assert.equal(showInlineCreateFolderRow(loading), false);
    assert.equal(showInlineCreateFolderRow(switcher), false);

    assert.equal(navigatorDisplayIndexForSelection(readyClosed, 0), 1);
    assert.equal(navigatorDisplayIndexForSelection(readyClosed, 3), 4);
    assert.equal(navigatorDisplayIndexForSelection(readyOpen, 0), 0);
  });

  it("moves System Picker… to breadcrumbs, puts '+ Create new folder…' inline in body, keeps footer landing-only, and drops unused navigatorPlusButton", async () => {
    const fs = await import("node:fs");
    const rowsJs = fs.readFileSync(new URL("../mods/arbor-sidebar/switcher-rows.js", import.meta.url), "utf8");
    const dialogJs = fs.readFileSync(new URL("../mods/arbor-sidebar/switcher-dialog.js", import.meta.url), "utf8");

    // Inline create-folder row lives in renderBody (guarded by showInlineCreateFolderRow)
    // and is appended BEFORE checking view.rows.length === 0 so empty directories still show '+ Create new folder…'
    const bodySection = rowsJs.slice(rowsJs.indexOf("function renderCreateFolderRow("), rowsJs.indexOf("export function footerButton("));
    assert.match(bodySection, /arbor-switcher-new-folder-open/);
    assert.match(bodySection, /showInlineCreateFolderRow\(view\)/);
    assert.match(bodySection, /tr\("navigator\.action\.newFolder"\)/);
    assert.ok(
      bodySection.indexOf("showInlineCreateFolderRow(view)") < bodySection.indexOf("view.rows.length === 0"),
      "inline create-folder row must precede the empty view.rows check so empty directories can still create folders",
    );

    // Bottom footer has ONLY the left keyboard hint + landing buttons (no New Folder… or System Picker…)
    const footerSection = rowsJs.slice(rowsJs.indexOf("export function renderFooter("));
    assert.equal(footerSection.includes("arbor-switcher-new-folder-open"), false, "New Folder… must not sit in footer");
    assert.equal(footerSection.includes("arbor-switcher-system-picker"), false, "System Picker… must not sit in footer");
    assert.match(footerSection, /tr\("navigator\.footer\.hint"\)/);
    assert.match(footerSection, /tr\("switcher\.footer\.hint"\)/);

    // System Picker… lives on the right side of renderBreadcrumbs guarded by view.canPickSystem
    const crumbsSection = dialogJs.slice(dialogJs.indexOf("function renderBreadcrumbs("), dialogJs.indexOf("export function renderSwitcherDialog("));
    assert.match(crumbsSection, /view\.canPickSystem/);
    assert.match(crumbsSection, /arbor-switcher-system-picker/);
    assert.match(crumbsSection, /tr\("navigator\.action\.systemPicker"\)/);

    // Scroll mapping accounts for inline create-folder row & unused navigatorPlusButton is removed
    assert.match(dialogJs, /navigatorDisplayIndexForSelection\(view,\s*view\.selected\)/);
    assert.equal(/navigatorPlusButton/.test(dialogJs), false, "unused navigatorPlusButton should be removed");
  });
});
