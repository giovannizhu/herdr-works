// Workspace Projection (core/workspace-projection.js): live spaces + registry entries + machine
// homes -> sidebar tree. Exercised through its public interface with plain data, no controller.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  collectLiveWorkspaces,
  createMachineHomes,
  listTreeMachines,
  projectArchivedWorkspaces,
  projectWorkspaceTree,
} from "../mods/arbor-sidebar/core/workspace-projection.js";

const HOME = "/Users/alice";

function space({ id, folder, machine = null, active = false, tabs = [], name = null, named = false }) {
  return { id, folder, machine, active, tabs, name, named };
}

// Minimal Session rows as sessions.js would build them: one per tab, cwd from `cwdByTab`.
function sessionsFrom(cwdByTab = {}, extra = {}) {
  return (sp) =>
    (sp.tabs ?? []).map((tab, i) => ({
      key: tab.id,
      tabId: tab.id,
      spaceId: sp.id,
      tabIndex: i,
      title: tab.id,
      status: extra[tab.id]?.status ?? "idle",
      cwd: cwdByTab[tab.id] ?? sp.folder,
      lastStateChangeAt: extra[tab.id]?.time ?? null,
      leadSeq: 0,
      focused: false,
    }));
}

function git(map) {
  return (machine, folder) => map[`${machine ?? "local"}:${folder}`];
}

function repo(toplevel, { mainRoot = toplevel, branch = "main", linked = false, originUrl = null } = {}) {
  return { isGit: true, toplevel, mainRoot, branch, linked, detached: false, originUrl };
}

// Run both phases with every live bucket kept active (as the registry does for live spaces).
function project({ spaces, gitInfo, registryEntries = [], homes, buildSessions, tree = {} }) {
  const live = collectLiveWorkspaces({
    spaces,
    panes: [],
    homes,
    gitInfo,
    buildSessions: buildSessions ?? sessionsFrom(),
    registryEntries,
  });
  const machineIds = listTreeMachines({ spaces, registryEntries, showDormantWorkspaces: tree.showDormantWorkspaces ?? true });
  return {
    live,
    ...projectWorkspaceTree({
      bucketsByKey: live.bucketsByKey,
      activeKeys: new Set(live.bucketsByKey.keys()),
      registryEntries,
      machineIds,
      homes,
      now: 1_000,
      ...tree,
    }),
  };
}

function workspacesOf(nodes) {
  const out = [];
  const walk = (list) => {
    for (const n of list ?? []) {
      if (n.kind === "workspace") out.push(n);
      walk(n.children);
    }
  };
  walk(nodes);
  return out;
}

describe("Workspace Projection — Directory Groups", () => {
  it("groups Workspaces by their ~-relative parent folders, compacting single-child chains", () => {
    const homes = createMachineHomes({ home: HOME });
    const { machines } = project({
      homes,
      spaces: [
        space({ id: "s1", folder: `${HOME}/Projects/a`, tabs: [{ id: "t1" }] }),
        space({ id: "s2", folder: `${HOME}/Projects/b`, tabs: [{ id: "t2" }] }),
      ],
    });
    assert.equal(machines.length, 1);
    const [group] = machines[0].nodes;
    assert.equal(group.kind, "directory-group");
    assert.equal(group.label, "~/Projects");
    assert.deepEqual(
      group.children.map((n) => n.displayPath),
      ["~/Projects/a", "~/Projects/b"],
    );
  });

  it("keeps collapsed groups and machines empty", () => {
    const homes = createMachineHomes({ home: HOME });
    const spaces = [space({ id: "s1", folder: `${HOME}/Projects/a`, tabs: [{ id: "t1" }] })];
    const grouped = project({ homes, spaces, tree: { collapsed: { groups: new Set(["local:~/Projects"]) } } });
    assert.equal(grouped.machines[0].nodes[0].collapsed, true);
    assert.deepEqual(grouped.machines[0].nodes[0].children, []);
    const machineCollapsed = project({ homes, spaces, tree: { collapsed: { machines: new Set([null]) } } });
    assert.deepEqual(machineCollapsed.machines[0].nodes, []);
    assert.equal(machineCollapsed.machines[0].workspaces.length, 1);
  });
});

describe("Workspace Projection — Branch Groups", () => {
  it("shows a single checkout's branch inline", () => {
    const root = `${HOME}/kit`;
    const { activeWorkspaces } = project({
      homes: createMachineHomes({ home: HOME }),
      spaces: [space({ id: "s1", folder: root, tabs: [{ id: "t1" }, { id: "t2" }] })],
      gitInfo: git({ [`local:${root}`]: repo(root) }),
    });
    assert.equal(activeWorkspaces.length, 1);
    assert.equal(activeWorkspaces[0].inlineBranch, "main");
    assert.deepEqual(activeWorkspaces[0].branchGroups, []);
    assert.equal(activeWorkspaces[0].sessions.length, 2);
  });

  it("splits a Workspace with a linked worktree into Branch Groups, main checkout first, sharing the accent", () => {
    const root = `${HOME}/kit`;
    const wt = `${HOME}/.herdr/worktrees/kit/feat`;
    const { activeWorkspaces, dockContext, counts } = project({
      homes: createMachineHomes({ home: HOME }),
      spaces: [space({ id: "s1", folder: root, tabs: [{ id: "t1" }, { id: "t2" }] })],
      buildSessions: sessionsFrom({ t2: wt }, { t2: { status: "blocked" } }),
      gitInfo: git({
        [`local:${root}`]: repo(root),
        [`local:${wt}`]: repo(wt, { mainRoot: root, branch: "feat", linked: true }),
      }),
    });
    assert.equal(activeWorkspaces.length, 1);
    const ws = activeWorkspaces[0];
    assert.equal(ws.key, `local:${root}`);
    assert.equal(ws.inlineBranch, null);
    assert.deepEqual(
      ws.branchGroups.map((bg) => [bg.branch, bg.linked, bg.displayPath]),
      [
        ["main", false, "~/kit"],
        ["feat", true, "~/.herdr/worktrees/kit/feat"],
      ],
    );
    for (const bg of ws.branchGroups) assert.equal(bg.accentKey, ws.accentKey);
    assert.equal(ws.status, "blocked");
    assert.equal(counts.blockedCount, 1);
    assert.equal(counts.sessionCount, 2);
    assert.equal(dockContext.branchGroups.length, 2);
    assert.equal(dockContext.sessions.length, 2);
  });
});

describe("Workspace Projection — linked worktree affiliation across a layout switch", () => {
  const root = `${HOME}/kit`;
  const wt = `${HOME}/.herdr/worktrees/kit/feat`;
  const registryEntries = [
    { key: `local:${root}`, machine: null, folder: root, lifecycle: "active", worktrees: [wt], name: "Kit Custom" },
  ];

  it("affiliates a worktree-only layout with its main Workspace before Git answers", () => {
    const { live, activeWorkspaces } = project({
      homes: createMachineHomes({ home: HOME }),
      registryEntries,
      spaces: [space({ id: "s1", folder: wt, tabs: [{ id: "t1" }], name: "feat", named: true })],
    });
    assert.deepEqual([...live.bucketsByKey.keys()], [`local:${root}`]);
    const ws = activeWorkspaces[0];
    assert.equal(ws.name, "Kit Custom", "a linked checkout never renames the Workspace");
    assert.equal(ws.isGit, true);
    assert.equal(ws.sessions[0].linked, true);
    assert.equal(ws.sessions[0].checkoutRoot, wt);
  });

  it("affiliates subfolders of the worktree and tolerates /tmp <-> /private/tmp", () => {
    const entries = [
      { key: "local:/tmp/mono", machine: null, folder: "/tmp/mono", lifecycle: "dormant", worktrees: ["/tmp/mono-wt"] },
    ];
    const { live } = project({
      homes: createMachineHomes({ home: HOME }),
      registryEntries: entries,
      spaces: [space({ id: "s1", folder: "/private/tmp/mono-wt/apps/cli", tabs: [{ id: "t1" }] })],
    });
    assert.deepEqual([...live.bucketsByKey.keys()], ["local:/tmp/mono"]);
  });

  it("lets live Git { isGit: false } override the persisted affiliation", () => {
    const { live } = project({
      homes: createMachineHomes({ home: HOME }),
      registryEntries,
      gitInfo: git({ [`local:${wt}`]: { isGit: false } }),
      spaces: [space({ id: "s1", folder: wt, tabs: [{ id: "t1" }] })],
    });
    assert.deepEqual([...live.bucketsByKey.keys()], [`local:${wt}`]);
  });

  it("keeps Branch Groups for tab-less spaces of both checkouts", () => {
    const { activeWorkspaces } = project({
      homes: createMachineHomes({ home: HOME }),
      registryEntries,
      spaces: [space({ id: "s1", folder: root }), space({ id: "s2", folder: wt })],
    });
    assert.equal(activeWorkspaces.length, 1);
    assert.deepEqual(
      activeWorkspaces[0].branchGroups.map((bg) => [bg.folder, bg.linked]),
      [
        [root, false],
        [wt, true],
      ],
    );
  });
});

describe("Workspace Projection — machine homes", () => {
  it("expands ~ on a remote machine with its learned home, keeping snapshot homes for display", () => {
    const learnedHomes = new Map([["devbox", "/home/bob"]]);
    const homes = createMachineHomes({ home: HOME, learnedHomes });
    const { live, machines } = project({
      homes,
      spaces: [space({ id: "s1", machine: "devbox", folder: "~/src/api", tabs: [{ id: "t1" }] })],
    });
    assert.deepEqual([...live.bucketsByKey.keys()], ["devbox:/home/bob/src/api"]);
    assert.deepEqual(machines.map((m) => m.id), [null, "devbox"]);
    // No snapshot home for devbox: display paths stay absolute.
    assert.equal(machines[1].workspaces[0].displayPath, "/home/bob/src/api");
  });

  it("prefers snapshot remote homes, then learned, then a sibling's mirrored homes", () => {
    const homes = createMachineHomes({
      home: HOME,
      remoteHomes: { a: "/home/a" },
      learnedHomes: new Map([["a", "/ignored"], ["b", "/home/b"], ["c", ""]]),
      sharedHomes: { c: "/home/c", d: "/home/d" },
      localFallback: "/fallback",
    });
    assert.deepEqual(["a", "b", "c", "d", "e"].map(homes.expand), ["/home/a", "/home/b", "/home/c", "/home/d", ""]);
    assert.deepEqual(["a", "b", "d"].map(homes.display), ["/home/a", "", ""]);
    // Accent identity only settles for homes from the snapshot or learned here.
    assert.deepEqual([null, "a", "b", "c", "d"].map(homes.known), [true, true, true, true, false]);
    assert.equal(createMachineHomes({ localFallback: "/fallback" }).expand(null), "/fallback");
  });

  it("waits for Git and a known home before persisting a path accent identity", () => {
    const folder = "/home/bob/src/api";
    const spaces = [space({ id: "s1", machine: "devbox", folder, tabs: [{ id: "t1" }] })];
    const probed = git({ [`devbox:${folder}`]: { isGit: false } });
    const unknownHome = collectLiveWorkspaces({ spaces, homes: createMachineHomes(), gitInfo: probed, buildSessions: sessionsFrom() });
    assert.equal([...unknownHome.bucketsByKey.values()][0].accentIdentity, null);
    const knownHome = collectLiveWorkspaces({
      spaces,
      homes: createMachineHomes({ learnedHomes: new Map([["devbox", "/home/bob"]]) }),
      gitInfo: probed,
      buildSessions: sessionsFrom(),
    });
    assert.equal([...knownHome.bucketsByKey.values()][0].accentIdentity, "path:~/src/api");
  });
});

describe("Workspace Projection — Dormant and Archived Workspaces", () => {
  const registryEntries = [
    { key: "local:/Users/alice/Projects/old", machine: null, folder: `${HOME}/Projects/old`, lifecycle: "dormant", isGit: true },
    { key: "devbox:/srv/x", machine: "devbox", folder: "/srv/x", lifecycle: "dormant" },
  ];

  it("lists Dormant Workspaces in place, after live ones, with dock entries", () => {
    const { machines, counts, dockContext } = project({
      homes: createMachineHomes({ home: HOME }),
      registryEntries,
      spaces: [space({ id: "s1", folder: `${HOME}/Projects/new`, tabs: [{ id: "t1" }] })],
    });
    assert.deepEqual(machines.map((m) => m.id), [null, "devbox"]);
    const local = workspacesOf(machines[0].nodes);
    assert.deepEqual(local.map((w) => [w.name, w.dormant]), [["new", false], ["old", true]]);
    assert.equal(counts.dormantCount, 2);
    assert.equal(counts.workspaceCount, 3);
    assert.equal(dockContext.workspaces.find((w) => w.dormant && w.machine === null).isGit, true);
  });

  it("hides Dormant Workspaces when turned off, except a revealed one, but keeps them for the rail", () => {
    const { machines, counts } = project({
      homes: createMachineHomes({ home: HOME }),
      registryEntries,
      spaces: [],
      tree: { showDormantWorkspaces: false, reveal: { key: "local:/Users/alice/Projects/old", until: 5_000 } },
    });
    assert.deepEqual(machines.map((m) => m.id), [null], "a remote machine with only hidden Dormant Workspaces drops out");
    const shown = workspacesOf(machines[0].nodes);
    assert.deepEqual(shown.map((w) => [w.name, w.revealed]), [["old", true]]);
    assert.equal(machines[0].dormantWorkspaces.length, 1);
    assert.equal(counts.workspaceCount, 1);
  });

  it("abbreviates Archived Workspace paths against their machine's snapshot home", () => {
    const homes = createMachineHomes({ home: HOME, remoteHomes: { devbox: "/srv" } });
    const archived = projectArchivedWorkspaces(
      [
        { key: "local:/Users/alice/a", machine: null, folder: `${HOME}/a` },
        { key: "devbox:/srv/x", machine: "devbox", folder: "/srv/x" },
      ],
      homes,
    );
    assert.deepEqual(archived.map((e) => e.displayPath), ["~/a", "~/x"]);
  });
});
