import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { isSessionUnread, sessionCopyText, shellCommandLine, shellQuote } from "../mods/arbor-sidebar/core/session-menu.js";
import { createSessionActions } from "../mods/arbor-sidebar/core/session-actions.js";

const target = {
  kind: "session",
  key: "tb1",
  tabId: "tb1",
  spaceId: "sp1",
  paneId: "p1",
  agentAddress: "t1",
  workspaceKey: "local:/r",
  cwd: "/r/app",
  title: "Fix login",
  status: "done",
  doneStamp: 7,
  program: { key: "claude", name: "Claude" },
};

function world({ exitAfterPolls = 2, killCode = 0 } = {}) {
  const calls = { run: [], exec: [], hc: [], overlays: [], dismissed: [] };
  let polls = 0;
  let killed = false;
  const snapshot = () => ({
    spaces: [{ id: "sp1", machine: null, folder: "/r", tabs: [{ id: "tb1" }] }],
    panes: [{ pane: "p1", terminal: "t1", cwd: "/r/app", program: "claude" }],
    agents: [{ address: "t1", pane: "p1", tab: "tb1", space: "sp1", program: "claude" }],
    terminals: [
      {
        address: "t1",
        foreground: killed && polls > exitAfterPolls ? { pid: 10, argv: ["zsh"] } : { pid: 42, argv: ["claude"] },
      },
    ],
    viewportLogical: { width: 1440, height: 900 },
  });
  const host = {
    run: (cmd, args) => calls.run.push({ cmd, args }),
    openOverlay: (spec) => calls.overlays.push(spec),
    exec: async (cmd, args, opts) => {
      calls.exec.push({ cmd, args, opts });
      killed = true;
      return { code: killCode };
    },
    hc: async (args) => calls.hc.push(args),
  };
  const actions = createSessionActions(host, {
    resolveLiveResumeId: async () => ({ resumeSessionId: "abc-123", reason: "explicit" }),
    getDismissedDone: () => ({ tb1: 3 }),
    dismissDone: (stamps) => calls.dismissed.push(stamps),
  });
  const sleep = async () => {
    polls += 1;
  };
  return { calls, actions, snapshot, sleep };
}

describe("Session menu model", () => {
  it("quotes argv into a shell command line", () => {
    assert.equal(shellQuote("claude"), "claude");
    assert.equal(shellQuote("it's"), `'it'\\''s'`);
    assert.equal(shellQuote(""), "''");
    assert.equal(shellCommandLine(["claude", "--resume", "abc-123"]), "claude --resume abc-123");
    assert.equal(shellCommandLine([]), "");
  });

  it("copies the path, the title, and the resume command only when resumable", () => {
    assert.equal(sessionCopyText("copy-path", target), "/r/app");
    assert.equal(sessionCopyText("copy-path", { folder: "/r" }), "/r");
    assert.equal(sessionCopyText("copy-title", target), "Fix login");
    assert.equal(sessionCopyText("copy-resume", target, { resumable: true, argv: ["codex", "resume", "x"] }), "codex resume x");
    assert.equal(sessionCopyText("copy-resume", target, { resumable: false, argv: null }), "");
    assert.equal(sessionCopyText("copy-resume", target, null), "");
  });

  it("treats a done Session as unread until it was marked read at or after its done stamp", () => {
    assert.equal(isSessionUnread(target, { tb1: 3 }, 7), true);
    assert.equal(isSessionUnread(target, { tb1: 7 }, 7), false);
    assert.equal(isSessionUnread({ ...target, status: "idle" }, {}, 7), false);
  });
});

describe("Session menu actions", () => {
  it("splits beside the agent pane and opens the Peek Window on its terminal", () => {
    const { calls, actions, snapshot } = world();
    assert.equal(actions.splitSession(target, "down", snapshot()), true);
    assert.deepEqual(calls.run, [{ cmd: "pane.split", args: { direction: "down", pane: "p1" } }]);
    assert.equal(actions.splitSession(target, "left", snapshot()), false);
    assert.equal(actions.peekSession(target, snapshot()), true);
    const props = calls.overlays[0].layout.children[1].content.props;
    assert.equal(props.terminal, "t1");
    assert.equal(props.tabId, "tb1");
    assert.equal(props.sessionTitle, "Fix login");

    // Blocked Session Peek from Sidebar right-click uses compact adaptive height & forwards blockedSnippet
    assert.equal(
      actions.peekSession(
        { ...target, status: "blocked", blockedSnippet: "Allow bash: npm test" },
        { ...snapshot(), viewportLogical: { width: 1440, height: 900 } },
      ),
      true,
    );
    const blockedSpec = calls.overlays[1];
    assert.ok(blockedSpec.height >= 220 && blockedSpec.height <= 250, `expected compact blocked height, got ${blockedSpec.height}`);
    assert.equal(blockedSpec.layout.children[1].content.props.blockedMessage, "Allow bash: npm test");
  });

  it("marks an unread done Session as read with its done stamp", () => {
    const { calls, actions } = world();
    assert.equal(actions.markSessionRead(target), true);
    assert.deepEqual(calls.dismissed, [{ tb1: 7 }]);
    assert.equal(actions.markSessionRead({ ...target, status: "working" }), false);
  });

  it("resolves the agent's resume command", async () => {
    const { actions, snapshot } = world();
    const resume = await actions.resolveSessionResume(target, snapshot());
    assert.deepEqual(resume, {
      resumable: true,
      argv: ["claude", "--resume", "abc-123"],
      line: "claude --resume abc-123",
      programKey: "claude",
    });
  });

  it("restarts in place: SIGTERM the agent, wait for the shell, then type the resume command", async () => {
    const { calls, actions, snapshot, sleep } = world();
    const result = await actions.restartSessionAgent(target, { snapshot: snapshot(), readSnapshot: snapshot, sleep });
    assert.equal(result, "restarted");
    assert.deepEqual(calls.exec, [{ cmd: "kill", args: ["-TERM", "42"], opts: {} }]);
    assert.deepEqual(calls.hc, [["send", "--", "t1", "claude --resume abc-123"]]);
    assert.deepEqual(calls.run, [], "the tab and pane stay as they are");
  });

  it("refuses to restart without a resumable conversation and gives up when the agent never exits", async () => {
    const none = world();
    const unresolved = await none.actions.restartSessionAgent(target, {
      snapshot: none.snapshot(),
      sleep: none.sleep,
      resume: { resumable: false, argv: null, line: "" },
    });
    assert.equal(unresolved, "unresolved");
    assert.deepEqual(none.calls.exec, [], "never kills an agent it cannot bring back");

    const stuck = world({ exitAfterPolls: Infinity });
    const result = await stuck.actions.restartSessionAgent(target, {
      snapshot: stuck.snapshot(),
      readSnapshot: stuck.snapshot,
      sleep: stuck.sleep,
    });
    assert.equal(result, "timeout");
    assert.deepEqual(stuck.calls.hc, [], "never types into a still-running agent");
  });
});
