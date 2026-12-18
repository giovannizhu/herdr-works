import { test } from "node:test";
import assert from "node:assert/strict";
import { readFocus } from "../mods/voice/core/focus.js";

const agents = [{ address: "t1", program: { name: "codex", agent: true }, app: "codex", pane_name: "Codex", tab_name: "api" }];
const panes = [
  { terminal: "t1", name: "Codex", program: { name: "codex", agent: true }, cwd: "/Users/dev/api" },
  { terminal: "t2", name: "zsh", program: { name: "zsh" } },
];

test("a focused shell is not an agent even while an agent block shows an agent", () => {
  // focused().agent is the agent an agent block shows, not what has keyboard focus.
  const focus = readFocus({ focused: { terminal: "t2", shown: null, agent: "t1", pane: "p2" }, agents, panes });
  assert.equal(focus.terminal, "t2");
  assert.equal(focus.isAgent, false);
});

test("a focused agent terminal is the Target, labelled with its tab", () => {
  const focus = readFocus({ focused: { terminal: "t1", shown: null, agent: "t1", pane: "p1" }, agents, panes });
  assert.deepEqual(focus, { terminal: "t1", isAgent: true, label: "Codex · api", machine: null, folder: "/Users/dev/api" });
});

test("a terminal shown in a pane in place of its own is the one with focus", () => {
  const focus = readFocus({ focused: { terminal: "t2", shown: "t1", agent: null, pane: "p2" }, agents, panes });
  assert.equal(focus.terminal, "t1");
  assert.equal(focus.isAgent, true);
});

test("a focused mod pane has no terminal", () => {
  const focus = readFocus({ focused: { terminal: null, shown: null, agent: "t1", pane: "p3" }, agents, panes });
  assert.equal(focus.terminal, null);
  assert.equal(focus.isAgent, false);
});

test("a remote agent's Target names its machine and its folder there", () => {
  const remote = [{ address: "devbox/t7", program: { name: "claude", agent: true }, pane_name: "Claude", tab_name: "shop" }];
  const remotePanes = [{ terminal: "devbox/t7", name: "Claude", program: { name: "claude", agent: true }, cwd: "/home/dev/shop" }];
  const focus = readFocus({ focused: { terminal: "devbox/t7", shown: null, agent: null, pane: "p7" }, agents: remote, panes: remotePanes });
  assert.equal(focus.machine, "devbox");
  assert.equal(focus.folder, "/home/dev/shop");
});
