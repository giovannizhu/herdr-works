import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  childTerminalOwnTitle,
  headlessTerminalTitle,
  cleanLiveTitle,
  projectPaneTitle,
  projectSession,
} from "../mods/arbor-sidebar/core/session-projection.js";
import { buildWorkspaceSessions } from "../mods/arbor-sidebar/core/sessions.js";
import {
  collectLiveWorkspaces,
  createMachineHomes,
  listTreeMachines,
  projectWorkspaceTree,
} from "../mods/arbor-sidebar/core/workspace-projection.js";
import { createDockController, resolvePillDisplayTitle } from "../mods/arbor-dock/core/dock-controller.js";
import { resolveToastViewModel } from "../mods/arbor-toast/core/toast-model.js";

// Byte parity of the mirrored copies is guarded by scripts/mirror.sh (arbor/mirrors.json).

const CLAUDE = { key: "claude", name: "Claude Code", agent: true };
const ZSH = { key: "zsh", name: "zsh", agent: false, shell: true };
const BASH = { key: "bash", name: "bash", agent: false, shell: true };
const FISH = { key: "fish", name: "fish", agent: false, shell: true };

function tab(over = {}) {
  return { id: "tab1", name: "1", named: false, status: "idle", ...over };
}

function pane(over = {}) {
  return { pane: "p1", tab: "tab1", terminal: "t1", title: "", status: "idle", program: CLAUDE, ...over };
}

describe("Session Projection — displayed title", () => {
  it("shows a telling live title, cleaned of status glyphs", () => {
    const s = projectSession(tab(), { panes: [pane({ title: "⏳ Fix login redirect" })] });
    assert.equal(s.title, "Fix login redirect");
    assert.equal(cleanLiveTitle("[ ! ] Audit tests"), "Audit tests");
  });

  it("rejects path-like, address-like, and program-name titles in favour of the program name", () => {
    for (const title of ["~/Projects/kit", "/usr/local/bin", "C:\\Users\\dev", "dev@host: ~", "Claude Code", "claude", "t1"]) {
      const s = projectSession(tab(), { panes: [pane({ title })] });
      assert.equal(s.title, "Claude Code", `title ${JSON.stringify(title)}`);
    }
  });

  it("falls back to the tab name, then the localized terminal label", () => {
    const plain = { pane: "p1", tab: "tab1", terminal: "t1", title: "~/repo", program: null };
    assert.equal(projectSession(tab({ name: "build" }), { panes: [plain] }).title, "build");
    assert.equal(
      projectSession(tab({ name: "" }), { panes: [plain], labels: { terminal: "Terminal (fr)" } }).title,
      "Terminal (fr)",
    );
  });

  it("lets a user-named tab beat the live title", () => {
    const s = projectSession(tab({ name: "Auth spike", named: true }), {
      panes: [pane({ title: "Fix login redirect" })],
    });
    assert.equal(s.title, "Auth spike");
  });

  it("treats a tab named after its program as a launch default, unless the name came from an explicit rename", () => {
    const named = tab({ name: "Claude Code", named: true });
    const panes = [pane({ title: "Fix login redirect" })];
    assert.equal(projectSession(named, { panes }).title, "Fix login redirect");
    assert.equal(projectSession(named, { panes, explicitName: "Claude Code" }).title, "Claude Code");
    // A stale explicit name (tab renamed since) does not count.
    assert.equal(projectSession(named, { panes, explicitName: "Old name" }).title, "Fix login redirect");
  });
});

describe("Session Projection — generic shell titles", () => {
  const shellPane = (title) => pane({ title, program: ZSH });

  it("flags a displayed title that is only a shell token with non-descriptive suffixes", () => {
    for (const title of [
      "zsh",
      "ZSH",
      "bash",
      "fish",
      "sh",
      "tcsh",
      "ksh",
      "nu",
      "pwsh",
      "-zsh",
      "/bin/zsh",
      "/opt/homebrew/bin/fish",
      "zsh — ~/Projects/api",
      "zsh - ~/dev",
      "zsh: ~",
      "bash -l",
      "zsh -l",
      "zsh (login)",
      "bash (login)",
      "zsh — 120×40",
      "user@host:~",
    ]) {
      const s = projectSession(tab(), { panes: [shellPane(title)] });
      assert.equal(s.genericTitle, true, `${JSON.stringify(title)} -> ${JSON.stringify(s.title)} should be generic`);
    }
  });

  it("does not flag descriptive titles, even ones that start with a shell name", () => {
    for (const title of [
      "Migrate billing table styles",
      "cargo test",
      "web-console",
      "zsh · cargo test",
      "zsh: npm test",
      "bash deploy.sh",
      "shfmt -w .",
      "nuxt dev",
      "fish-shell-config",
    ]) {
      const s = projectSession(tab(), { panes: [shellPane(title)] });
      assert.equal(s.title, title);
      assert.equal(s.genericTitle, false, `${JSON.stringify(title)} should NOT be generic`);
    }
    assert.equal(projectSession(tab(), { panes: [pane({ title: "Claude Code" })] }).genericTitle, false);
  });
});

describe("Session Projection — lead pane, status, and Split Panes", () => {
  it("leads with the most urgent agent pane over a focused shell", () => {
    const panes = [
      pane({ pane: "p-shell", terminal: "ts", title: "npm test", program: ZSH, focused: true, status: "idle" }),
      pane({ pane: "p-a", terminal: "ta", title: "Refactor router", status: "working" }),
      pane({ pane: "p-b", terminal: "tb", title: "Review PR", status: "blocked" }),
    ];
    const s = projectSession(tab(), { panes });
    assert.equal(s.leadPane.pane, "p-b");
    assert.equal(s.title, "Review PR");
    assert.equal(s.status, "blocked");
    assert.deepEqual(
      s.splits.map((x) => x.paneId),
      ["p-b", "p-a", "p-shell"],
    );
  });

  it("leads with the focused terminal pane when no agent runs", () => {
    const panes = [
      pane({ pane: "p1", terminal: "t1", title: "vim", program: ZSH }),
      pane({ pane: "p2", terminal: "t2", title: "htop", program: ZSH, focused: true }),
    ];
    const s = projectSession(tab(), { panes });
    assert.equal(s.leadPane.pane, "p2");
    assert.equal(s.title, "htop");
  });

  it("uses agent records for lead choice, status, and title, and includes agents whose pane is missing", () => {
    const panes = [pane({ pane: "p1", terminal: "t1", title: "", program: ZSH })];
    const agents = [
      { address: "t1", pane: "p1", tab: "tab1", status: "done", title: "Ship docs", program: CLAUDE, seq: 3 },
      { address: "t9", pane: "p9", tab: "tab1", status: "working", title: "Orphan", program: CLAUDE, seq: 1 },
    ];
    const s = projectSession(tab(), { panes, agents });
    assert.equal(s.leadAgent.address, "t1");
    assert.equal(s.title, "Ship docs");
    assert.equal(s.status, "done");
    assert.deepEqual(s.splits.map((x) => [x.paneId, x.isAgent]), [["p1", true], ["p9", true]]);
  });

  it("titles a Split Pane by its pane.rename name, then a telling title, then program or address", () => {
    assert.equal(projectPaneTitle(pane({ name: "Reviewer", title: "Fix" })), "Reviewer");
    assert.equal(projectPaneTitle(pane({ title: "Fix flaky test" })), "Fix flaky test");
    assert.equal(projectPaneTitle(pane({ title: "~/repo" })), "Claude Code");
    assert.equal(projectPaneTitle({ address: "t7", title: "~/repo" }), "t7");
    assert.equal(projectPaneTitle({ title: "" }, null, { terminal: "Term" }), "Term");
  });

  it("a terminal's own title is its name or telling title, else null", () => {
    assert.equal(childTerminalOwnTitle({ address: "c1", name: "Worker" }), "Worker");
    assert.equal(childTerminalOwnTitle({ address: "c1", title: "[ ! ] Audit coverage", program: CLAUDE }), "Audit coverage");
    assert.equal(childTerminalOwnTitle({ address: "c1", title: "Claude Code", program: CLAUDE }), null);
  });

  it("titles a headless Child Terminal by its own title, template, program, address, then the label", () => {
    const labels = { terminal: "Term", agent: "Agent", childTerminal: "Child" };
    const child = (fields) => ({ parent: "t1", ...fields });
    assert.equal(headlessTerminalTitle(child({ address: "c1", name: "Worker", template: "rev" }), labels), "Worker");
    assert.equal(headlessTerminalTitle(child({ address: "c1", template: "rev", program: CLAUDE }), labels), "rev");
    assert.equal(headlessTerminalTitle(child({ address: "c1", program: CLAUDE }), labels), "Claude Code");
    assert.equal(headlessTerminalTitle(child({ address: "c1" }), labels), "c1");
    assert.equal(headlessTerminalTitle(child({}), labels), "Child");
  });

  it("a headless terminal without a parent has only its own title, else null", () => {
    assert.equal(headlessTerminalTitle({ address: "c1", name: "Worker" }), "Worker");
    assert.equal(headlessTerminalTitle({ address: "c1", template: "rev", program: CLAUDE }), null);
  });
});

describe("Session Projection — every surface agrees", () => {
  // A user-named tab whose agent reports a path-like terminal title: the dock used to show
  // the raw path, the toast used to show the live title over the tab name.
  const snapshot = () => ({
    home: "/home/u",
    window: { platform: "macos", titlebar: "none" },
    arborSettings: { dockRightZone: "tabs" },
    spaces: [
      {
        id: "sp1",
        name: "kit",
        folder: "/home/u/kit",
        active: true,
        tabs: [{ id: "tab1", index: 0, name: "1", named: false, active: true, status: "blocked" }],
      },
    ],
    panes: [
      { pane: "p1", tab: "tab1", terminal: "t1", title: "~/kit", cwd: "/home/u/kit", status: "blocked", focused: true, program: CLAUDE },
    ],
    agents: [],
    terminals: [{ address: "t1", status: "blocked", title: "~/kit" }],
  });

  function sidebarTitle(snap) {
    const [session] = buildWorkspaceSessions({
      spaceEntries: snap.spaces,
      panes: snap.panes,
      agents: snap.agents,
      activityTracker: new Map(),
      now: 1,
    });
    return session.title;
  }

  function dockTitle(snap) {
    const shared = new Map();
    const dock = createDockController({
      shared: (k) => shared.get(k),
      setShared: (k, v) => shared.set(k, v),
      run: () => {},
      readStorage: () => undefined,
      writeStorage: () => {},
    });
    const vm = dock.sync(snap);
    const pill = vm.recentItems.find((p) => p.tabId === "tab1");
    assert.ok(pill, "dock shows the focused Session");
    return pill.label;
  }

  function toastTitle(snap) {
    const vm = resolveToastViewModel(
      { title: "Claude Code", body: "", level: "warning", action: { name: "pane.focus", args: { pane: "p1" } }, overlay: "ov" },
      snap,
    );
    return vm.sessionTitle;
  }

  it("sidebar, Focus Dock fallback, and Toast show the same title for the same tab", () => {
    const snap = snapshot();
    assert.equal(sidebarTitle(snap), "Claude Code");
    assert.equal(dockTitle(snap), "Claude Code");
    assert.equal(toastTitle(snap), "Claude Code");
  });

  it("agree on a user-named tab whose live title is telling", () => {
    const snap = snapshot();
    Object.assign(snap.spaces[0].tabs[0], { name: "Auth spike", named: true });
    snap.panes[0].title = "Fix login redirect";
    snap.terminals[0].title = "Fix login redirect";
    assert.equal(sidebarTitle(snap), "Auth spike");
    assert.equal(dockTitle(snap), "Auth spike");
    assert.equal(toastTitle(snap), "Auth spike");
  });

  it("toast prefers the sidebar's projected title from dockContext, which carries explicit renames", () => {
    const snap = snapshot();
    snap.dockContext = {
      workspaces: [],
      sessions: [{ key: "tab1", tabId: "tab1", spaceId: "sp1", paneId: "p1", address: "t1", title: "Claude Code", status: "blocked" }],
    };
    snap.panes[0].title = "Fix login redirect";
    assert.equal(toastTitle(snap), "Claude Code");
  });

  it("toast on a non-lead Split Pane shows that pane's title", () => {
    const snap = snapshot();
    snap.panes.push({ pane: "p2", tab: "tab1", terminal: "t2", title: "Run migrations", status: "idle", program: ZSH });
    snap.terminals.push({ address: "t2", status: "idle", title: "Run migrations" });
    const vm = resolveToastViewModel(
      { title: "zsh", body: "", level: "warning", action: { name: "pane.focus", args: { pane: "p2" } }, overlay: "ov" },
      snap,
    );
    assert.equal(vm.sessionTitle, "Run migrations");
  });
});

describe("Session Projection — generic titles on every surface", () => {
  // One plain shell tab in Workspace "kit". The sidebar flags the projected title, publishes
  // the flag in dockContext, the dock prefixes the Workspace name only when it is set, and a
  // preview toast swaps in its better title only for a generic one.
  const snapshot = (title, program) => ({
    home: "/home/u",
    window: { platform: "macos", titlebar: "none" },
    arborSettings: { dockRightZone: "tabs" },
    spaces: [
      {
        id: "sp1",
        name: "kit",
        folder: "/home/u/kit",
        active: true,
        tabs: [{ id: "tab1", index: 0, name: "1", named: false, active: true, status: "idle" }],
      },
    ],
    panes: [
      { pane: "p1", tab: "tab1", terminal: "t1", title, cwd: "/home/u/kit", status: "idle", focused: true, program },
    ],
    agents: [],
    terminals: [{ address: "t1", status: "idle", title, program }],
  });

  function sidebarSession(snap) {
    const [session] = buildWorkspaceSessions({
      spaceEntries: snap.spaces,
      panes: snap.panes,
      agents: snap.agents,
      activityTracker: new Map(),
      now: 1,
    });
    return session;
  }

  function sidebarDockContext(snap) {
    const homes = createMachineHomes({ home: snap.home });
    const live = collectLiveWorkspaces({
      spaces: snap.spaces,
      panes: snap.panes,
      homes,
      gitInfo: () => undefined,
      buildSessions: (sp) =>
        buildWorkspaceSessions({
          spaceEntries: [sp],
          panes: snap.panes,
          agents: snap.agents,
          activityTracker: new Map(),
          now: 1,
        }),
      registryEntries: [],
    });
    return projectWorkspaceTree({
      bucketsByKey: live.bucketsByKey,
      activeKeys: new Set(live.bucketsByKey.keys()),
      machineIds: listTreeMachines({ spaces: snap.spaces }),
      homes,
      now: 1_000,
    }).dockContext;
  }

  function dockDisplay(snap) {
    const shared = new Map();
    const dock = createDockController({
      shared: (k) => shared.get(k),
      setShared: (k, v) => shared.set(k, v),
      run: () => {},
      readStorage: () => undefined,
      writeStorage: () => {},
    });
    const pill = dock.sync(snap).recentItems.find((p) => p.tabId === "tab1");
    assert.ok(pill, "dock shows the focused Session");
    return resolvePillDisplayTitle(pill);
  }

  function previewToastTitle(snap) {
    const vm = resolveToastViewModel(
      {
        title: "",
        body: "",
        level: "warning",
        action: { name: "pane.focus", args: { pane: "p1" } },
        overlay: "ov",
        previewSession: { sessionTitle: "Preview task", status: "blocked" },
      },
      snap,
    );
    return vm.sessionTitle;
  }

  const cases = [
    { live: "zsh", program: ZSH, shown: "zsh", generic: true },
    { live: "bash (login)", program: BASH, shown: "bash (login)", generic: true },
    { live: "fish", program: FISH, shown: "fish", generic: true },
    { live: "user@host:~", program: ZSH, shown: "zsh", generic: true },
    { live: "zsh: npm test", program: ZSH, shown: "zsh: npm test", generic: false },
  ];

  for (const { live, program, shown, generic } of cases) {
    it(`${JSON.stringify(live)} shows ${JSON.stringify(shown)}, ${generic ? "generic" : "descriptive"}, on sidebar, dock, and toast`, () => {
      const snap = snapshot(live, program);
      const session = sidebarSession(snap);
      assert.equal(session.title, shown);
      assert.equal(session.genericTitle, generic);

      const expected = generic
        ? { prefix: "kit", title: shown, ambiguous: true }
        : { prefix: null, title: shown, ambiguous: false };
      // Focus Dock fallback projection (no sidebar context).
      assert.deepEqual(dockDisplay(snap), expected);
      // Focus Dock fed by the sidebar's published dockContext.
      const fed = { ...snap, dockContext: sidebarDockContext(snap) };
      assert.equal(fed.dockContext.sessions[0].genericTitle, generic);
      assert.deepEqual(dockDisplay(fed), expected);

      assert.equal(previewToastTitle(snap), generic ? "Preview task" : shown);
      assert.equal(previewToastTitle(fed), generic ? "Preview task" : shown);
    });
  }

  it("the dock trusts the flag, not the label: a generic-looking label without the flag gets no prefix", () => {
    const snap = snapshot("zsh", ZSH);
    snap.dockContext = {
      workspaces: [],
      sessions: [{ key: "tab1", tabId: "tab1", spaceId: "sp1", paneId: "p1", address: "t1", workspaceName: "kit", title: "zsh", genericTitle: false, status: "idle", focused: true }],
    };
    assert.deepEqual(dockDisplay(snap), { prefix: null, title: "zsh", ambiguous: false });
  });
});
