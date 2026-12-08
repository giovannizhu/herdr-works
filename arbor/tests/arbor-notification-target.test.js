import { describe, it } from "node:test";
import assert from "node:assert/strict";

import {
  buildHostSnapshot,
  resolveNotificationTarget,
} from "../mods/arbor-toast/core/toast-model.js";
import {
  resolvePeekHeaderViewModel,
  resolvePreviewPeekTarget,
} from "../mods/arbor-toast/core/peek-window.js";
import { buildChildTerminalTree } from "../mods/arbor-sidebar/core/attention.js";

const CLAUDE = { key: "claude", name: "Claude Code", shell: false, agent: true };

/** A host port (subset of Herdr's `herdr.d.ts`) with one local and one remote Session. */
function createHost({ active = false, extraTerminals = [], dockContext = undefined } = {}) {
  const spaces = [
    {
      id: "sp-1",
      name: "my-app",
      named: false,
      folder: "/Users/alice/Projects/my-app",
      machine: null,
      tabs: [
        { id: "tab-1", name: "Claude Code", active: true, status: "blocked" },
        { id: "tab-3", name: "shell", active: false, status: "idle" },
      ],
    },
    {
      id: "devbox/sp-9",
      name: "api",
      named: false,
      folder: "/home/bob/api",
      machine: "devbox",
      tabs: [{ id: "devbox/tab-9", name: "Claude Code", active: true, status: "done" }],
    },
  ];
  const panes = [
    {
      pane: "p-1",
      terminal: "t-1",
      tab: "tab-1",
      title: "Fix notify pipeline",
      cwd: "/Users/alice/Projects/my-app",
      status: "blocked",
      program: CLAUDE,
    },
    {
      pane: "p-3",
      terminal: "t-3",
      tab: "tab-3",
      title: "zsh",
      cwd: "/Users/alice/Projects/my-app",
      status: "idle",
      program: { key: "zsh", name: "zsh", shell: true, agent: false },
    },
    {
      pane: "devbox/p-9",
      terminal: "devbox/t-9",
      tab: "devbox/tab-9",
      title: "Ship the API",
      cwd: "/home/bob/api",
      status: "done",
      program: CLAUDE,
    },
  ];
  const agents = [
    { address: "t-1", pane: "p-1", space: "sp-1", tab: "tab-1", status: "blocked", program: CLAUDE },
    {
      address: "devbox/t-9",
      pane: "devbox/p-9",
      space: "devbox/sp-9",
      tab: "devbox/tab-9",
      status: "done",
      program: CLAUDE,
    },
  ];
  const terminals = [
    { address: "t-1", state: "live", status: "blocked", parent: null, program: CLAUDE },
    { address: "t-3", state: "live", status: "idle", parent: null, program: panes[1].program },
    { address: "devbox/t-9", state: "live", status: "done", parent: null, program: CLAUDE },
    // A headless Child Terminal the Session t-1 spawned (`hc run --name peek154-child`).
    {
      address: "t-5",
      state: "live",
      status: null,
      parent: "t-1",
      name: "peek154-child",
      title: "",
      program: { key: "sleep", name: "sleep", shell: false, agent: false },
    },
    // An unnamed Child Terminal under t-1 started from a template.
    {
      address: "t-6",
      state: "live",
      status: null,
      parent: "t-1",
      title: "",
      template: "reviewer",
      program: { key: "zsh", name: "zsh", shell: true, agent: false },
    },
  ];
  terminals.push(...extraTerminals);
  return {
    spaces: () => spaces,
    panes: () => panes,
    agents: () => agents,
    terminals: () => terminals,
    home: () => "/Users/alice",
    window: () => ({ platform: "macos", active, visible: true }),
    shared: (key) =>
      key === "herdr-works.arbor.settings"
        ? { locale: "en" }
        : key === "herdr-works.arbor.dockContext"
          ? dockContext
          : undefined,
  };
}

const focusPane = (pane) => ({ name: "pane.focus", args: { pane } });

// Every event Herdr or Arbor emits, with today's In-App Toast and System Notification
// outcome when the window is inactive (ADR 0015). In-App Toast shows every event.
const EVENTS = [
  ["Session Needs you", { level: "warning", action: focusPane("p-1") }, "session", true],
  ["Session Needs you (error level)", { level: "error", action: focusPane("p-1") }, "session", true],
  ["Session Needs you (info level)", { level: "info", action: focusPane("p-1") }, "session", true],
  ["Session Done", { level: "success", action: focusPane("devbox/p-9") }, "session", true],
  ["Session Done (no level)", { action: focusPane("devbox/p-9") }, "session", true],
  ["idle pane, warning", { level: "warning", action: focusPane("p-3") }, "session", true],
  ["idle pane, error", { level: "error", action: focusPane("p-3") }, "session", true],
  ["idle pane, success", { level: "success", action: focusPane("p-3") }, "session", true],
  ["idle pane, info", { level: "info", action: focusPane("p-3") }, "alert", false],
  ["idle pane, no level", { action: focusPane("p-3") }, "alert", false],
  ["machine login", { level: "warning", body: "devbox needs login; run hc machine login devbox" }, "login", true],
  ["machine login (info level)", { level: "info", body: "devbox needs login; run hc machine login devbox" }, "login", true],
  ["alert error", { level: "error", title: "Sync failed" }, "alert", true],
  ["alert warning", { level: "warning", title: "Disk space" }, "alert", true],
  ["alert success", { level: "success", title: "Saved" }, "alert", false],
  ["alert info", { level: "info", title: "Pulled" }, "alert", false],
  ["alert without level", { title: "Notice" }, "alert", false],
  ["preview", { level: "warning", previewSession: { status: "blocked" } }, "preview", false],
  ["preview command", { level: "error", title: "x", source: "preview" }, "preview", false],
  ["preview-single command", { level: "error", title: "x", source: "preview-single" }, "preview", false],
  ["collapse-peek", { level: "warning", title: "x", source: "collapse-peek" }, "collapse-peek", false],
];

describe("Notification Target — worthiness", () => {
  for (const active of [true, false]) {
    for (const [name, event, kind, systemWhenInactive] of EVENTS) {
      it(`${name}, window ${active ? "active" : "inactive"}`, () => {
        const target = resolveNotificationTarget(event, buildHostSnapshot(createHost({ active })));
        assert.equal(target.kind, kind);
        assert.deepEqual(target.worthiness, {
          inApp: true,
          system: !active && systemWhenInactive,
        });
      });
    }
  }
});

describe("Notification Target — resolution shared by toast and Peek", () => {
  const cases = [
    {
      name: "local terminal",
      terminal: "t-1",
      expected: {
        workspaceKey: "local:/Users/alice/Projects/my-app",
        workspaceName: "my-app",
        machine: null,
        sessionTitle: "Fix notify pipeline",
        paneId: "p-1",
        tabId: "tab-1",
        status: "blocked",
      },
    },
    {
      name: "remote terminal",
      terminal: "devbox/t-9",
      expected: {
        workspaceKey: "devbox:/home/bob/api",
        workspaceName: "api",
        machine: "devbox",
        sessionTitle: "Ship the API",
        paneId: "devbox/p-9",
        tabId: "devbox/tab-9",
        status: "done",
      },
    },
  ];

  for (const { name, terminal, expected } of cases) {
    it(`resolves a ${name} to its Workspace, machine and Session`, () => {
      const snapshot = buildHostSnapshot(createHost());
      const target = resolveNotificationTarget(
        { level: "warning", action: { name: "agent.focus", args: { terminal } } },
        snapshot,
      );
      for (const [field, value] of Object.entries(expected)) {
        assert.equal(target[field], value, field);
      }
      assert.equal(target.terminal, terminal);
    });

    it(`toast and Peek name the same Workspace and Session for a ${name}`, () => {
      const snapshot = buildHostSnapshot(createHost());
      const target = resolveNotificationTarget(
        { level: "warning", action: { name: "agent.focus", args: { terminal } } },
        snapshot,
      );
      const peek = resolvePeekHeaderViewModel({ terminal }, snapshot);
      for (const field of [
        "workspaceKey",
        "workspaceName",
        "accentKey",
        "machine",
        "sessionTitle",
        "terminal",
        "paneId",
        "tabId",
        "spaceId",
      ]) {
        assert.equal(peek[field], target[field], field);
      }
    });
  }
});

describe("Notification Target — host snapshot", () => {
  it("reads the live host once: model lists, window focus, shared context and locale", () => {
    const snapshot = buildHostSnapshot(createHost({ active: false }), { now: 42 });
    assert.equal(snapshot.spaces.length, 2);
    assert.equal(snapshot.terminals.length, 5);
    assert.equal(snapshot.windowActive, false);
    assert.equal(snapshot.locale, "en");
    assert.equal(snapshot.now, 42);
    assert.equal(buildHostSnapshot(createHost({ active: true })).windowActive, true);
  });

  it("tolerates a host port without model functions", () => {
    const snapshot = buildHostSnapshot({});
    assert.deepEqual(snapshot.spaces, []);
    assert.equal(snapshot.windowActive, true);
  });
});

describe("Notification Target — a Child Terminal's Peek names the Child Terminal", () => {
  it("a Peek opened from a Child Terminal's toast shows the Child Terminal's title", () => {
    const snapshot = buildHostSnapshot(createHost());
    const target = resolveNotificationTarget(
      { level: "success", action: { name: "agent.focus", args: { terminal: "t-5" } } },
      snapshot,
    );
    assert.equal(target.sessionTitle, "peek154-child");
    // The toast hands its resolved target (owner pane included) to the Peek Window.
    const peek = resolvePeekHeaderViewModel(
      { terminal: target.terminal, paneId: target.paneId, sessionTitle: target.sessionTitle },
      snapshot,
    );
    assert.equal(peek.sessionTitle, "peek154-child");
    assert.equal(peek.workspaceName, "my-app");
  });

  it("a preview Peek on a Child Terminal shows the Child Terminal's title", () => {
    const snapshot = buildHostSnapshot(createHost());
    const target = resolvePreviewPeekTarget(snapshot, { terminal: "t-5" });
    assert.equal(target.sessionTitle, "peek154-child");
    const peek = resolvePeekHeaderViewModel(target, snapshot);
    assert.equal(peek.sessionTitle, "peek154-child");
  });

  const childAddresses = createHost()
    .terminals()
    .filter((t) => t.parent)
    .map((t) => t.address);
  for (const child of childAddresses) {
    it(`the Peek on Child Terminal ${child} shows the title its sidebar row shows`, () => {
      const host = createHost();
      const snapshot = buildHostSnapshot(host);
      const row = buildChildTerminalTree(["t-1"], {
        terminals: host.terminals(),
        panes: host.panes(),
        agents: host.agents(),
      }).list.find((r) => r.address === child);
      const peek = resolvePeekHeaderViewModel({ terminal: child }, snapshot);
      assert.equal(peek.sessionTitle, row.title);
    });
  }

  it("a Peek on the parent Session still shows the Session's title", () => {
    const snapshot = buildHostSnapshot(createHost());
    const peek = resolvePeekHeaderViewModel({ terminal: "t-1", paneId: "p-1" }, snapshot);
    assert.equal(peek.sessionTitle, "Fix notify pipeline");
  });

  it("a Peek from a Child Terminal's toast keeps the parent's pane as its focus target", () => {
    const snapshot = buildHostSnapshot(createHost());
    const target = resolveNotificationTarget(
      { level: "success", action: { name: "agent.focus", args: { terminal: "t-5" } } },
      snapshot,
    );
    const peek = resolvePeekHeaderViewModel(
      { terminal: target.terminal, paneId: target.paneId },
      snapshot,
    );
    assert.equal(peek.terminal, "t-5");
    assert.equal(peek.paneId, "p-1");
  });

  it("a stale pane in the request never lends its Session's title to a headless terminal", () => {
    // t-7 has no pane and no parent; the request still names p-3, which shows t-3.
    const host = createHost({
      extraTerminals: [
        {
          address: "t-7",
          state: "live",
          status: null,
          parent: null,
          title: "",
          program: { key: "sleep", name: "sleep", shell: false, agent: false },
        },
      ],
      dockContext: {
        sessions: [{ key: "tab-3", tabId: "tab-3", paneId: "p-3", address: "t-3", title: "Shell session" }],
        workspaces: [],
      },
    });
    const peek = resolvePeekHeaderViewModel({ terminal: "t-7", paneId: "p-3" }, buildHostSnapshot(host));
    assert.equal(peek.sessionTitle, "sleep");
  });
});
