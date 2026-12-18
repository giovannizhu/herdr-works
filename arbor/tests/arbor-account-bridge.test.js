// Account Bridge: Arbor's optional read of an account manager mod's shared state
// (`shared("herdr-works.account-manager.state")`). It badges a pane with the Account its
// session runs under and lets Account Usage reuse a fresh Default Account reading instead of
// probing it again. With the state absent or stale, Arbor behaves exactly as before.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { projectPaneHeaderRow } from "../mods/arbor-pane/core/telemetry-row.js";
import { DEFAULT_CANOPY_SETTINGS } from "../mods/arbor-pane/core/canopy-schema.js";
import { ACCOUNT_USAGE_POLL_MS } from "../mods/arbor-status/core/account-usage-collector.js";
import { acquireTelemetryHub } from "../mods/arbor-status/core/telemetry-hub.js";
import { acquireTelemetryHub as acquirePaneHub } from "../mods/arbor-pane/core/telemetry-hub.js";
import { attachProbes, createFakeScheduler } from "./support/canopy-probes.js";

const NOW = 1_765_000_000_000;
const CLAUDE_PID = 41820;

function account(id, kind, label, { isDefault = false, quota = null } = {}) {
  return { id, kind, label, isDefault, status: "ready", liveSessionCount: 0, quota };
}

function accountState({ machine = "local", accounts, liveSessions = [], harness = "claude" } = {}) {
  return {
    schemaVersion: 1,
    selectedMachine: null,
    byMachine: {
      [machine]: {
        machine: machine === "local" ? null : machine,
        platform: "darwin",
        updatedAt: NOW,
        harnesses: {
          [harness]: { id: harness, displayName: "Claude Code", activeAccount: "default", accounts, liveSessions },
        },
      },
    },
  };
}

const DEFAULT_ACCOUNT = account("default", "oauth-profile", "Default", { isDefault: true });

function claudePaneRow({ accountState: state = null, machine = null, terminal = null, locale = "en", owner = null } = {}) {
  const row = projectPaneHeaderRow({
    pane: {
      pane: "p1",
      terminal: "t1",
      tab: "tab-1",
      title: "Implement PKCE",
      cwd: "/Users/alice/my-app",
      status: "working",
      program: { key: "claude", name: "Claude Code", agent: true, shell: false },
    },
    tab: { id: "tab-1" },
    terminal: terminal ?? { address: "t1", foreground: { pid: CLAUDE_PID } },
    space: { id: "sp-1", machine, folder: "/Users/alice/my-app" },
    home: "/Users/alice",
    canopy: DEFAULT_CANOPY_SETTINGS,
    telemetry: { machines: {}, agents: owner ? { t1: { accountId: owner } } : {}, git: {} },
    widthPx: 640,
    now: NOW,
    locale,
    accountState: state,
  });
  return row.left.find((c) => c.kind === "identity");
}

describe("Pane Header Account badge", () => {
  // Every kind, including one Arbor has never heard of: the badge keys on label and owner only.
  for (const [id, kind, label] of [
    ["work", "oauth-profile", "work"],
    ["magpie-alpha", "magpie-link", "alpha"],
    ["my-endpoint", "api-endpoint", "My endpoint"],
  ]) {
    it(`names the ${kind} Account that owns the pane's session`, () => {
      const state = accountState({
        accounts: [DEFAULT_ACCOUNT, account(id, kind, label)],
        liveSessions: [{ pid: CLAUDE_PID, sessionId: "s-1", accountId: id }],
      });
      assert.deepEqual(claudePaneRow({ accountState: state }).account, { id, label, isDefault: false });
    });
  }

  it("names the Default Account through Arbor's catalog", () => {
    const state = accountState({
      accounts: [DEFAULT_ACCOUNT, account("work", "oauth-profile", "work")],
      liveSessions: [{ pid: CLAUDE_PID, sessionId: "s-1", accountId: "default" }],
    });
    assert.equal(claudePaneRow({ accountState: state }).account.label, "Default");
    assert.equal(claudePaneRow({ accountState: state, locale: "zh-CN" }).account.label, "默认");
  });

  it("matches the terminal's own pid when no foreground pid is reported", () => {
    const state = accountState({
      accounts: [DEFAULT_ACCOUNT, account("work", "oauth-profile", "work")],
      liveSessions: [{ pid: CLAUDE_PID, sessionId: "s-1", accountId: "work" }],
    });
    const chip = claudePaneRow({ accountState: state, terminal: { address: "t1", pid: CLAUDE_PID } });
    assert.equal(chip.account.label, "work");
  });

  it("reads the pane's own machine", () => {
    const state = accountState({
      machine: "build-box",
      accounts: [DEFAULT_ACCOUNT, account("work", "oauth-profile", "work")],
      liveSessions: [{ pid: CLAUDE_PID, sessionId: "s-1", accountId: "work" }],
    });
    assert.equal(claudePaneRow({ accountState: state, machine: "build-box" }).account.label, "work");
    assert.equal(claudePaneRow({ accountState: state, machine: null }).account, null);
  });

  it("shows nothing without the shared state, with one Account, or for an unknown session", () => {
    const withoutBadge = (state) => claudePaneRow({ accountState: state }).account;
    assert.equal(withoutBadge(null), null);
    assert.equal(withoutBadge({ schemaVersion: 1 }), null);
    assert.equal(
      withoutBadge(accountState({ accounts: [DEFAULT_ACCOUNT], liveSessions: [{ pid: CLAUDE_PID, accountId: "default" }] })),
      null,
      "a single Default Account adds nothing to read",
    );
    assert.equal(
      withoutBadge(
        accountState({
          accounts: [DEFAULT_ACCOUNT, account("work", "oauth-profile", "work")],
          liveSessions: [{ pid: 999, accountId: "work" }],
        }),
      ),
      null,
    );
    assert.equal(
      withoutBadge(
        accountState({
          harness: "codex",
          accounts: [DEFAULT_ACCOUNT, account("work", "oauth-profile", "work")],
          liveSessions: [{ pid: CLAUDE_PID, accountId: "work" }],
        }),
      ),
      null,
      "a Claude pane never reads another harness's sessions",
    );
  });

  // The shared state lists Live Sessions only as of the account manager's last refresh. A session
  // started later is still attributed: Claude's process registry sits inside the owning Account's
  // config folder, which Arbor's session locator reports.
  it("names the owner from the session's registry when the shared state has not seen the session", () => {
    const state = accountState({
      accounts: [DEFAULT_ACCOUNT, account("magpie-alpha", "magpie-link", "alpha")],
      liveSessions: [],
    });
    assert.deepEqual(claudePaneRow({ accountState: state, owner: "magpie-alpha" }).account, {
      id: "magpie-alpha",
      label: "alpha",
      isDefault: false,
    });
    assert.deepEqual(claudePaneRow({ accountState: state, owner: "default" }).account, {
      id: "default",
      label: "Default",
      isDefault: true,
    });
  });

  it("never badges an owner the shared state does not list for that machine", () => {
    // e.g. a folder under another profiles root, or a leftover the account manager no longer has.
    const state = accountState({
      accounts: [DEFAULT_ACCOUNT, account("work", "oauth-profile", "work")],
      liveSessions: [],
    });
    assert.equal(claudePaneRow({ accountState: state, owner: "scratch" }).account, null);
  });

  it("prefers the shared state's live session over the registry owner", () => {
    const state = accountState({
      accounts: [DEFAULT_ACCOUNT, account("work", "oauth-profile", "work"), account("home", "oauth-profile", "Home")],
      liveSessions: [{ pid: CLAUDE_PID, accountId: "home" }],
    });
    assert.equal(claudePaneRow({ accountState: state, owner: "work" }).account.label, "Home");
  });

  it("without any shared state, names an isolated owner by its id and leaves the Default Account unbadged", () => {
    assert.deepEqual(claudePaneRow({ owner: "work" }).account, { id: "work", label: "work", isDefault: false });
    assert.equal(claudePaneRow({ owner: "default" }).account, null);
    assert.equal(
      claudePaneRow({ accountState: accountState({ accounts: [DEFAULT_ACCOUNT] }), owner: "default" }).account,
      null,
      "a single Default Account adds nothing to read",
    );
  });

  it("publishes the owner the session locator found with the session's telemetry", async () => {
    const hub = acquirePaneHub({});
    const state = {
      home: "/Users/alice",
      platform: "macos",
      visible: true,
      canopy: DEFAULT_CANOPY_SETTINGS,
      machines: [{ name: null, layout: "ready" }],
      spaces: [{ id: "sp-1", active: true, machine: null, folder: "/Users/alice/my-app", tabs: [{ id: "tab-1", active: true }] }],
      panes: [
        { pane: "p1", terminal: "t1", tab: "tab-1", status: "working", cwd: "/Users/alice/my-app", program: { key: "claude", name: "Claude Code", agent: true, shell: false }, focused: true },
      ],
      terminals: [
        { address: "t1", pid: 1000, foreground: { pid: CLAUDE_PID, name: "claude", cwd: "/Users/alice/my-app", argv: ["claude"] }, turn: 1, status: "working", program: { key: "claude", agent: true } },
      ],
      focused: { pane: "p1", terminal: "t1" },
    };
    const transcript = "/Users/alice/.claude/projects/-Users-alice-my-app/s-1.jsonl";
    const collector = attachProbes(
      hub,
      {
        getRuntimeState: () => state,
        async readTextFile() {
          return null;
        },
        async exec(cmd, args) {
          if (cmd === "sh" && args[2] === "arbor-claude-locate") return { code: 0, stdout: `s-1\n${transcript}\nwork\n`, stderr: "" };
          if (cmd === "tail" && args[2] === transcript) {
            return {
              code: 0,
              stdout: JSON.stringify({ type: "assistant", message: { id: "m1", model: "claude-opus-4-6", usage: { input_tokens: 10, output_tokens: 5 } } }),
              stderr: "",
            };
          }
          return { code: 1, stdout: "", stderr: "" };
        },
      },
      ["session"],
    );
    const unsub = hub.subscribe(() => {});
    await collector.reconcile(state, createFakeScheduler());
    await collector.flush();
    unsub();
    assert.equal(hub.getSnapshot().agents.t1.accountId, "work");
  });

  it("leaves the identity chip's text unchanged", () => {
    const state = accountState({
      accounts: [DEFAULT_ACCOUNT, account("work", "oauth-profile", "work")],
      liveSessions: [{ pid: CLAUDE_PID, accountId: "work" }],
    });
    assert.equal(claudePaneRow({ accountState: state }).text, claudePaneRow().text);
  });
});

describe("Account Usage reuses a fresh Default Account reading", () => {
  const quotaState = (fetchedAt, status = "ok") =>
    accountState({
      accounts: [
        account("default", "oauth-profile", "Default", {
          isDefault: true,
          quota: {
            status,
            plan: "Max 20x",
            fetchedAt,
            windows: [
              { id: "5h", label: "5h", usedPct: 91, resetsAt: NOW + 3_600_000 },
              { id: "7d", label: "7d", usedPct: 44, resetsAt: NOW + 86_400_000 * 3 },
            ],
          },
        }),
      ],
    });

  async function probeOnce(shared) {
    const hub = acquireTelemetryHub({});
    const claudeCalls = [];
    const state = {
      visible: true,
      platform: "macos",
      canopy: {
        ...DEFAULT_CANOPY_SETTINGS,
        statusBar: { ...DEFAULT_CANOPY_SETTINGS.statusBar, visible: true, right: ["global.quota"] },
      },
      machines: [{ name: null, layout: "ready" }],
      spaces: [{ id: "sp1", active: true, machine: null, tabs: [] }],
      panes: [],
    };
    const collector = attachProbes(
      hub,
      {
        now: () => NOW,
        getRuntimeState: () => state,
        readAccountState: () => shared,
        async exec(_cmd, args) {
          if (args[2] === "arbor-quota-claude") {
            claudeCalls.push(args[2]);
            return {
              code: 0,
              stdout: `ARBOR_PLAN:pro\nARBOR_HTTP:200\n${JSON.stringify({ five_hour: { utilization: 12 } })}\n`,
              stderr: "",
            };
          }
          return { code: 42, stdout: "", stderr: "" };
        },
      },
      ["account-usage"],
    );
    const unsub = hub.subscribe(() => {});
    collector.reconcile(state, { scheduleEvery: () => ({ cancel() {}, isDone: () => false }) });
    await collector.flush();
    unsub();
    return { claude: hub.getSnapshot().quotas.local.providers.claude, claudeCalls };
  }

  it("uses fresh shared state and never probes the Default Account itself", async () => {
    const { claude, claudeCalls } = await probeOnce(quotaState(NOW - 60_000));
    assert.equal(claudeCalls.length, 0);
    assert.equal(claude.status, "ok");
    assert.equal(claude.plan, "Max 20x");
    assert.deepEqual(
      claude.windows.map((w) => [w.id, w.usedPct]),
      [["5h", 91], ["7d", 44]],
    );
    assert.equal(claude.fetchedAt, NOW - 60_000);
  });

  it("falls back to its own probe when the shared reading is stale", async () => {
    const { claude, claudeCalls } = await probeOnce(quotaState(NOW - ACCOUNT_USAGE_POLL_MS - 1));
    assert.equal(claudeCalls.length, 1);
    assert.equal(claude.windows[0].usedPct, 12);
  });

  it("falls back to its own probe when the shared reading is not ok", async () => {
    const { claudeCalls } = await probeOnce(quotaState(NOW - 1_000, "stale"));
    assert.equal(claudeCalls.length, 1);
  });

  it("falls back to its own probe when no account manager publishes state", async () => {
    for (const shared of [undefined, null, {}, accountState({ accounts: [DEFAULT_ACCOUNT] })]) {
      const { claude, claudeCalls } = await probeOnce(shared);
      assert.equal(claudeCalls.length, 1);
      assert.equal(claude.windows[0].usedPct, 12);
    }
  });
});

describe("Account badge geometry", () => {
  it("caps the badge width through named geometry constants, never a literal", async () => {
    const { ACCOUNT_BADGE_MAX_WIDTH } = await import("../mods/arbor-pane/core/telemetry-row.js");
    assert.deepEqual(ACCOUNT_BADGE_MAX_WIDTH, { wide: 140, narrow: 72 });
    const { readFile } = await import("node:fs/promises");
    const src = await readFile(new URL("../mods/arbor-pane/pane-chips.js", import.meta.url), "utf8");
    assert.match(src, /\.max_w\(narrow \? ACCOUNT_BADGE_MAX_WIDTH\.narrow : ACCOUNT_BADGE_MAX_WIDTH\.wide\)/);
    assert.doesNotMatch(src, /\.max_w\(narrow \? \d/);
  });
});
