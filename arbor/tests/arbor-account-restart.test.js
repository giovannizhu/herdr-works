// Account Restart: with an account manager on the Session's machine, the Session menu's
// "Restart agent" relaunches the agent under the Account it ran under (even after the Active
// Pointer moved), and "Restart with account" relaunches it under a chosen one. Both type the
// host executable's explicit per-Account launch into the Session's shell. Without an account
// manager, Restart agent types the plain resume command exactly as before.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createSessionActions } from "../mods/arbor-sidebar/core/session-actions.js";
import { ACCOUNT_STATE_KEY } from "../mods/arbor-sidebar/core/account-bridge.js";
import { ACCOUNT_QUERY_TTL_MS, accountRefusalNote, offersAccountRestart } from "../mods/arbor-sidebar/core/account-restart.js";
import { sessionAccountPageHeight, sessionMenuHeight, sessionMenuRows } from "../mods/arbor-sidebar/core/session-menu.js";
import { createSessionRenameCoordinator } from "../mods/arbor-sidebar/core/session-rename.js";

const target = {
  kind: "session",
  key: "tb1",
  tabId: "tb1",
  spaceId: "sp1",
  paneId: "p1",
  agentAddress: "t1",
  cwd: "/Users/alice/my-app",
  title: "Implement PKCE",
  status: "done",
  program: { key: "claude", name: "Claude Code" },
};

const LAUNCHER = "/Users/alice/.local/bin/herdr-accounts";

function account(id, label, { isDefault = false, canLaunchTab = true } = {}) {
  return { id, kind: "oauth-profile", label, isDefault, status: "ready", capabilities: { canLaunchTab } };
}

const ACCOUNTS = [
  account("default", "Default", { isDefault: true }),
  account("work", "work"),
  account("magpie-alpha", "alpha"),
  account("broken", "broken", { canLaunchTab: false }),
];

function sharedState({ machine = "local", accounts = ACCOUNTS, liveSessions = [], activeAccount = "magpie-alpha" } = {}) {
  return {
    schemaVersion: 1,
    byMachine: {
      [machine]: {
        machine: machine === "local" ? null : machine,
        updatedAt: 1,
        harnesses: { claude: { id: "claude", activeAccount, accounts, liveSessions } },
      },
    },
  };
}

function statusJson({ accounts = ACCOUNTS, sessions = {}, profilesRoot = "/Users/alice/.claude-profiles" } = {}) {
  return JSON.stringify({
    schemaVersion: 1,
    harnesses: {
      claude: {
        id: "claude",
        profilesRoot,
        activeAccount: "magpie-alpha",
        accounts: accounts.map((a) => ({ ...a, liveSessions: sessions[a.id] ?? [] })),
      },
    },
  });
}

const LAUNCHABLE = (id) => ({ code: 0, stdout: JSON.stringify({ schemaVersion: 1, account: id, launchable: true }) });
const REFUSED = (code, exitCode, message) => ({
  code: exitCode,
  stdout: JSON.stringify({ schemaVersion: 1, error: { code, message, exitCode } }),
});

/**
 * A Session on `machine` whose agent (pid 42) exits on SIGTERM. `owner` is the Account the
 * session locator found; `shared` the account manager's shared state; `query` answers the host
 * executable lookup (`null`: no executable on that machine) with its status report; `check(id)`
 * answers `run --check` for an Account; `argv0` is the resume command's program.
 */
function world({
  machine = null,
  owner = "work",
  ownerRoot = null,
  shared = sharedState(),
  query = { launcher: LAUNCHER, status: statusJson() },
  check = LAUNCHABLE,
  argv0 = "claude",
} = {}) {
  const calls = { exec: [], hc: [], queries: [], checks: [] };
  let killed = false;
  const snapshot = () => ({
    spaces: [{ id: "sp1", machine, folder: "/Users/alice/my-app", tabs: [{ id: "tb1" }] }],
    panes: [{ pane: "p1", terminal: "t1", cwd: "/Users/alice/my-app", program: "claude" }],
    agents: [{ address: "t1", pane: "p1", tab: "tb1", space: "sp1", program: "claude" }],
    terminals: [{ address: "t1", foreground: killed ? { pid: 10, argv: ["zsh"] } : { pid: 42, argv: ["claude"] } }],
  });
  const host = {
    exec: async (cmd, args, opts = {}) => {
      if (cmd === "sh" && args[2] === "arbor-accounts") {
        calls.queries.push({ harness: args[3], on: opts.on ?? null });
        if (!query) return { code: 127, stdout: "" };
        return { code: 0, stdout: `${query.launcher}\n${query.status ?? ""}\n` };
      }
      if (args.includes("--check")) {
        calls.checks.push({ cmd, args, on: opts.on ?? null });
        return check(args[3]);
      }
      calls.exec.push({ cmd, args, on: opts.on ?? null });
      if (cmd === "kill") killed = true;
      return { code: 0 };
    },
    hc: async (args) => calls.hc.push(args),
  };
  let clock = 1_000_000;
  const actions = createSessionActions(host, {
    resolveLiveResumeId: async () => ({
      resumeSessionId: "abc-123",
      reason: "explicit",
      ...(owner ? { accountId: owner } : {}),
      ...(ownerRoot ? { accountRoot: ownerRoot } : {}),
    }),
    getAccountState: () => shared,
    getKnownAgents: () => (argv0 === "claude" ? [] : [{ key: "claude", run: [argv0] }]),
    now: () => clock,
  });
  const sleep = async () => {};
  async function open() {
    const snap = snapshot();
    const [resume, accounts] = await Promise.all([
      actions.resolveSessionResume(target, snap),
      actions.resolveSessionAccounts(target, snap),
    ]);
    return { resume, accounts };
  }
  async function restart(menu, accountId = null, report = null) {
    return actions.restartSessionAgent(target, {
      snapshot: snapshot(),
      readSnapshot: snapshot,
      sleep,
      resume: menu.resume,
      accounts: menu.accounts,
      ...(accountId ? { accountId } : {}),
      ...(report ? { report } : {}),
    });
  }
  const advance = (ms) => {
    clock += ms;
  };
  return { calls, actions, open, restart, advance };
}

describe("Restart agent keeps the session's Account", () => {
  it("relaunches under the original Account after the Active Pointer moved elsewhere", async () => {
    const w = world({ owner: "work" });
    const menu = await w.open();
    assert.equal(await w.restart(menu), "restarted");
    assert.deepEqual(w.calls.exec, [{ cmd: "kill", args: ["-TERM", "42"], on: null }]);
    assert.deepEqual(w.calls.hc, [["send", "--", "t1", `${LAUNCHER} run --harness claude work -- --resume abc-123`]]);
  });

  it("relaunches a Default Account session under the Default Account explicitly", async () => {
    const w = world({ owner: "default" });
    assert.equal(await w.restart(await w.open()), "restarted");
    assert.deepEqual(w.calls.hc, [["send", "--", "t1", `${LAUNCHER} run --harness claude default -- --resume abc-123`]]);
  });

  it("takes the owner from the live sessions when the locator found none", async () => {
    const w = world({
      owner: null,
      query: { launcher: LAUNCHER, status: statusJson({ sessions: { work: [{ pid: 42, sessionId: "abc-123" }] } }) },
    });
    assert.equal(await w.restart(await w.open()), "restarted");
    assert.match(w.calls.hc[0][3], / run --harness claude work -- --resume abc-123$/);
  });

  it("explains a vanished original Account and offers a choice instead of falling back", async () => {
    const w = world({ owner: "magpie-gone" });
    const menu = await w.open();
    assert.deepEqual(w.actions.sessionRestartPlan(menu.resume, menu.accounts), {
      mode: "choose",
      reason: "missing",
      ownerId: "magpie-gone",
    });
    assert.equal(await w.restart(menu), "choose-account");
    assert.deepEqual(w.calls.exec, [], "never ends an agent it would relaunch elsewhere");
    assert.deepEqual(w.calls.hc, []);
  });

  it("says the session's own Account cannot launch now, not that it vanished, and ends nothing", async () => {
    // A Link whose gateway is down (or an endpoint without its key) is listed but not launchable.
    const w = world({ owner: "broken" });
    const menu = await w.open();
    assert.deepEqual(w.actions.sessionRestartPlan(menu.resume, menu.accounts), {
      mode: "choose",
      reason: "unavailable",
      ownerId: "broken",
      ownerLabel: "broken",
    });
    assert.equal(await w.restart(menu), "choose-account");
    assert.deepEqual(w.calls.exec, []);
    assert.deepEqual(w.calls.hc, []);
  });

  it("asks for a choice when the session's Account cannot be told", async () => {
    const w = world({ owner: null });
    const menu = await w.open();
    assert.equal(w.actions.sessionRestartPlan(menu.resume, menu.accounts).reason, "unknown");
    assert.equal(await w.restart(menu), "choose-account");
    assert.deepEqual(w.calls.exec, []);
  });

  it("restarts exactly as before without an account manager on the machine", async () => {
    const w = world({ shared: null, query: null, owner: "default" });
    const menu = await w.open();
    assert.equal(menu.accounts, null, "nothing to offer");
    assert.equal(await w.restart(menu), "restarted");
    assert.deepEqual(w.calls.hc, [["send", "--", "t1", "claude --resume abc-123"]]);
    assert.deepEqual(w.calls.checks, []);
  });

  it("restarts a custom resume runner exactly as before, even with an account manager", async () => {
    const w = world({ owner: "work", argv0: "my-claude-wrapper" });
    const menu = await w.open();
    assert.deepEqual(w.actions.sessionRestartPlan(menu.resume, menu.accounts), { mode: "plain" });
    assert.equal(await w.restart(menu), "restarted");
    assert.deepEqual(w.calls.hc, [["send", "--", "t1", "my-claude-wrapper --resume abc-123"]]);
    assert.deepEqual(w.calls.checks, []);
  });

  it("refuses to pick an Account for a custom resume runner, ending nothing", async () => {
    const w = world({ owner: "work", argv0: "my-claude-wrapper" });
    const report = {};
    assert.equal(await w.restart(await w.open(), "magpie-alpha", report), "refused");
    assert.equal(report.refusal.code, "custom_runner");
    assert.deepEqual(w.calls.exec, []);
  });
});

describe("Restart never trusts an owner found under another profiles root", () => {
  it("relaunches under the owner found under the account manager's own root", async () => {
    const w = world({ owner: "work", ownerRoot: "/Users/alice/.claude-profiles/" });
    const menu = await w.open();
    assert.equal(menu.accounts.profilesRoot, "/Users/alice/.claude-profiles");
    assert.equal(await w.restart(menu), "restarted");
    assert.match(w.calls.hc[0][3], / run --harness claude work -- /);
  });

  it("asks for a choice when the owner was found under a root the engine does not use", async () => {
    const w = world({
      owner: "work",
      ownerRoot: "/Users/alice/.claude-profiles",
      query: { launcher: LAUNCHER, status: statusJson({ profilesRoot: "/Volumes/data/profiles" }) },
    });
    const menu = await w.open();
    assert.deepEqual(w.actions.sessionRestartPlan(menu.resume, menu.accounts), { mode: "choose", reason: "unknown", ownerId: null });
    assert.equal(await w.restart(menu), "choose-account");
    assert.deepEqual(w.calls.exec, []);
  });

  it("still prefers a live session the engine itself attributes", async () => {
    const w = world({
      owner: "work",
      ownerRoot: "/Users/alice/.claude-profiles",
      query: {
        launcher: LAUNCHER,
        status: statusJson({ profilesRoot: "/Volumes/data/profiles", sessions: { "magpie-alpha": [{ pid: 42 }] } }),
      },
    });
    const menu = await w.open();
    assert.equal(w.actions.sessionRestartPlan(menu.resume, menu.accounts).accountId, "magpie-alpha");
  });
});

describe("Restart never ends an agent it cannot relaunch", () => {
  it("checks the Account on the Session's machine before ending the agent", async () => {
    const w = world({ machine: "build-box", shared: null, owner: "work" });
    assert.equal(await w.restart(await w.open()), "restarted");
    assert.deepEqual(w.calls.checks, [
      { cmd: LAUNCHER, args: ["run", "--harness", "claude", "work", "--check", "--json"], on: "build-box" },
    ]);
    assert.deepEqual(w.calls.exec[0], { cmd: "kill", args: ["-TERM", "42"], on: "build-box" });
  });

  for (const [code, exitCode, key] of [
    ["magpie_gateway_unreachable", 7, "accountRestart.reason.gateway"],
    ["magpie_launch_settings_missing", 9, "accountRestart.reason.magpieSetup"],
    ["endpoint_secret_missing", 10, "accountRestart.reason.apiKey"],
    ["account_not_found", 2, "accountRestart.reason.notFound"],
  ]) {
    it(`ends nothing and says why when the engine refuses (${code})`, async () => {
      const w = world({ owner: "magpie-alpha", check: () => REFUSED(code, exitCode, `engine says ${code}`) });
      const report = {};
      assert.equal(await w.restart(await w.open(), null, report), "refused");
      assert.deepEqual(w.calls.exec, [], "never ends the agent");
      assert.deepEqual(w.calls.hc, []);
      assert.deepEqual(report.refusal, { accountId: "magpie-alpha", accountLabel: "alpha", code, message: `engine says ${code}` });
      const tr = (k, p = {}) => `${k}${JSON.stringify(p)}`;
      assert.equal(accountRefusalNote(tr, report.refusal), `accountRestart.note.refused${JSON.stringify({ account: "alpha", reason: `${key}{}` })}`);
    });
  }

  it("carries the engine's own message for a refusal Arbor has no words for", async () => {
    const w = world({ owner: "work", check: () => REFUSED("something_new", 12, "The relay is on fire") });
    const report = {};
    assert.equal(await w.restart(await w.open(), null, report), "refused");
    const tr = (k, p = {}) => (k === "accountRestart.note.refused" ? `Can't restart under ${p.account}: ${p.reason}` : k);
    assert.equal(accountRefusalNote(tr, report.refusal), "Can't restart under work: The relay is on fire");
  });

  it("refuses when the check cannot run at all", async () => {
    const w = world({
      owner: "work",
      check: () => {
        throw new Error("timed out");
      },
    });
    const report = {};
    assert.equal(await w.restart(await w.open(), null, report), "refused");
    assert.equal(report.refusal.code, "check_failed");
    assert.deepEqual(w.calls.exec, []);
  });

  it("falls back to the Account's capability with an engine too old to know --check", async () => {
    const w = world({ owner: "work", check: () => REFUSED("invalid_argument", 2, 'unknown flag "--check"') });
    assert.equal(await w.restart(await w.open()), "restarted");
    assert.equal(w.calls.checks.length, 1);
  });

  it("asks the machine again after a refusal instead of trusting a stale list", async () => {
    const w = world({ owner: "work", check: () => REFUSED("magpie_gateway_unreachable", 7, "down") });
    assert.equal(await w.restart(await w.open()), "refused");
    await w.open();
    assert.equal(w.calls.queries.length, 2);
  });

  it("never offers an Account the engine reports unlaunchable", async () => {
    const accounts = [...ACCOUNTS, account("relay", "Relay", { canLaunchTab: false })];
    const w = world({ query: { launcher: LAUNCHER, status: statusJson({ accounts }) } });
    const menu = await w.open();
    assert.ok(!menu.accounts.accounts.some((a) => a.id === "relay"));
    assert.equal(await w.restart(menu, "relay"), "choose-account");
    assert.deepEqual(w.calls.checks, []);
  });
});

describe("Restart with account", () => {
  it("lists the machine's launchable Accounts by label and restarts under the chosen one", async () => {
    const w = world({ owner: "work" });
    const menu = await w.open();
    assert.deepEqual(
      menu.accounts.accounts.map((a) => [a.id, a.label, a.isDefault]),
      [
        ["default", "Default", true],
        ["work", "work", false],
        ["magpie-alpha", "alpha", false],
      ],
    );
    assert.equal(w.actions.sessionRestartPlan(menu.resume, menu.accounts).ownerId, "work", "the menu marks the session's own Account");
    assert.equal(await w.restart(menu, "magpie-alpha"), "restarted");
    assert.deepEqual(w.calls.checks.map((c) => c.args[3]), ["magpie-alpha"]);
    assert.deepEqual(w.calls.hc, [["send", "--", "t1", `${LAUNCHER} run --harness claude magpie-alpha -- --resume abc-123`]]);
  });

  it("refuses an Account the machine cannot launch", async () => {
    const w = world();
    const menu = await w.open();
    assert.equal(await w.restart(menu, "broken"), "choose-account");
    assert.deepEqual(w.calls.exec, []);
  });

  it("asks the host executable on the Session's machine", async () => {
    const w = world({
      machine: "build-box",
      shared: sharedState({ machine: "other-box" }),
      owner: null,
      query: {
        launcher: "/home/dev/.local/bin/herdr-accounts",
        status: statusJson({ sessions: { work: [{ pid: 42, sessionId: "abc-123", cwd: "/Users/alice/my-app" }] } }),
      },
    });
    const menu = await w.open();
    assert.deepEqual(w.calls.queries, [{ harness: "claude", on: "build-box" }]);
    assert.deepEqual(
      menu.accounts.accounts.map((a) => a.label),
      ["Default", "work", "alpha"],
    );
    assert.equal(await w.restart(menu), "restarted");
    assert.deepEqual(w.calls.exec[0], { cmd: "kill", args: ["-TERM", "42"], on: "build-box" });
    assert.deepEqual(w.calls.hc, [
      ["send", "--", "t1", "/home/dev/.local/bin/herdr-accounts run --harness claude work -- --resume abc-123"],
    ]);
  });

  it("offers nothing for an agent the account manager does not manage", async () => {
    const w = world();
    const codex = { ...target, program: { key: "codex", name: "Codex" } };
    assert.equal(await w.actions.resolveSessionAccounts(codex, {}), null);
    assert.deepEqual(w.calls.queries, []);
  });
});

describe("Opening Session menus does not ask the machine every time", () => {
  it("asks each machine once per minute, found or not", async () => {
    for (const query of [{ launcher: LAUNCHER, status: statusJson() }, null]) {
      const w = world({ shared: null, query });
      await w.open();
      await w.open();
      w.advance(30_000);
      await w.open();
      assert.equal(w.calls.queries.length, 1);
      w.advance(ACCOUNT_QUERY_TTL_MS);
      await w.open();
      assert.equal(w.calls.queries.length, 2);
    }
  });
});

describe("Restart never types a bare executable name", () => {
  it("explains a missing executable when the shared state shows an account manager there", async () => {
    const w = world({ query: null, owner: "work" });
    const menu = await w.open();
    assert.equal(menu.accounts.launcher, "");
    const report = {};
    assert.equal(await w.restart(menu, null, report), "refused");
    assert.equal(report.refusal.code, "launcher_missing");
    assert.deepEqual(w.calls.exec, [], "never ends the agent");
    const tr = (k) => k;
    assert.equal(accountRefusalNote(tr, report.refusal), "accountRestart.note.refused");
  });

  it("ignores a lookup that names no file (a shell function or alias)", async () => {
    const w = world({ query: { launcher: "herdr-accounts", status: statusJson() }, owner: "work" });
    const menu = await w.open();
    assert.equal(menu.accounts.launcher, "");
    assert.equal(await w.restart(menu), "refused");
    assert.deepEqual(w.calls.exec, []);
  });

  it("restarts as before when only a bare name is found and nothing shows an account manager", async () => {
    const w = world({ shared: null, query: { launcher: "herdr-accounts", status: statusJson() }, owner: "work" });
    const menu = await w.open();
    assert.equal(menu.accounts, null);
    assert.equal(await w.restart(menu), "restarted");
    assert.deepEqual(w.calls.hc, [["send", "--", "t1", "claude --resume abc-123"]]);
  });
});

it("reads the account manager's shared state key", () => {
  assert.equal(ACCOUNT_STATE_KEY, "herdr-works.account-manager.state");
});

it("carries the Account whose session registry holds the live agent into its resume id", async () => {
  const uuid = "11111111-2222-4333-8444-555555555555";
  const rename = createSessionRenameCoordinator({
    window: () => ({ platform: "darwin" }),
    exec: async (cmd, args) =>
      cmd === "sh" && args[2] === "arbor-claude-locate"
        ? { code: 0, stdout: `${uuid}\n/Users/alice/.claude/projects/-my-app/${uuid}.jsonl\nwork\n` }
        : { code: 1, stdout: "" },
  });
  const resolved = await rename.resolveLiveResumeId(
    { terminals: [{ address: "t1", foreground: { pid: 42, argv: ["claude"] } }], agents: [] },
    { address: "t1", machine: null, programKey: "claude", cwd: "/Users/alice/my-app" },
    Date.now(),
  );
  assert.deepEqual(resolved, { resumeSessionId: uuid, reason: "explicit", accountId: "work" });
});

describe("Session menu: Restart with account rows", () => {
  const rows = (opts) => sessionMenuRows(target, opts);

  it("adds Restart with account after Restart agent only when the machine has Accounts", () => {
    assert.ok(!rows().includes("restart-account"));
    const withAccounts = rows({ accounts: true });
    assert.equal(withAccounts[withAccounts.indexOf("restart") + 1], "restart-account");
    assert.equal(sessionMenuHeight(target, { accounts: true }) - sessionMenuHeight(target), 32, "one row and its gap");
  });

  it("reserves the row for the agents an account manager launches, on dock pills too", () => {
    assert.equal(offersAccountRestart(target), true);
    assert.equal(offersAccountRestart({ ...target, program: { key: "codex" } }), false);
    assert.equal(offersAccountRestart({ ...target, origin: "dock" }), true);
  });

  it("sizes the Accounts page to its rows, never past the popup's height", () => {
    // back + note + 3 Accounts: 6 + 30 + 2 + 52 + 2 + 3 * 30 + 2 * 2 + 6
    assert.equal(sessionAccountPageHeight({ count: 3, note: true, cap: 400 }), 192);
    assert.equal(sessionAccountPageHeight({ count: 3, note: false, cap: 400 }), 138);
    assert.equal(sessionAccountPageHeight({ count: 40, note: true, cap: 400 }), 400);
  });
});

describe("Restart command lines survive any character", async () => {
  const { execFileSync } = await import("node:child_process");
  const { accountRestartLine } = await import("../mods/arbor-sidebar/core/account-restart.js");
  const { shellCommandLine, shellQuote } = await import("../mods/arbor-sidebar/core/session-menu.js");
  const NASTY = ["two words", "it's", 'say "hi"', "$HOME", "$(touch pwned)", "`id`", "-x", "--", "=ls", "~", "a;b|c&d", "*", "!!", "\\n", "", "ünï"];

  // What a POSIX shell (and bash) parses a typed line back into.
  const parse = (shell, line) =>
    execFileSync(shell, ["-c", `set -- ${line}; for a in "$@"; do printf '%s\\0' "$a"; done`], { encoding: "utf8" })
      .split("\0")
      .slice(0, -1);

  for (const shell of ["sh", "bash"]) {
    it(`round-trips every argument through ${shell}`, () => {
      assert.deepEqual(parse(shell, shellCommandLine(NASTY)), NASTY);
    });
  }

  it("quotes a leading = so zsh never expands it into a command path", () => {
    assert.equal(shellQuote("=ls"), "'=ls'");
  });

  it("refuses control characters, which a terminal would act on as keystrokes", () => {
    for (const ch of ["\n", "\r", "\t", "\x03", "\x04", "\x15", "\x1b", "\x7f", "\u0085"]) {
      assert.equal(shellCommandLine(["claude", "--resume", `abc${ch}def`]), "", JSON.stringify(ch));
    }
  });

  const ctx = (launcher, ids) => ({ launcher, harnessId: "claude", accounts: ids.map((id) => ({ id, launchable: true })) });

  it("quotes the executable path, the account id, and the resume args", () => {
    const launcher = "/Users/alice/my tools/$x`y`/herdr-accounts";
    const id = "it's \"odd\" $USER";
    const argv = ["claude", "--resume", "a b", "`id`", "$(x)"];
    const line = accountRestartLine(ctx(launcher, [id]), id, argv);
    assert.deepEqual(parse("sh", line), [launcher, "run", "--harness", "claude", id, "--", ...argv.slice(1)]);
  });

  it("never passes an account id the executable would read as a flag", () => {
    assert.equal(accountRestartLine(ctx(LAUNCHER, ["-x"]), "-x", ["claude", "--resume", "abc"]), "");
    assert.equal(accountRestartLine(ctx(LAUNCHER, ["--"]), "--", ["claude", "--resume", "abc"]), "");
  });

  it("refuses control characters in the account id, the args, and the executable path", () => {
    assert.equal(accountRestartLine(ctx(LAUNCHER, ["a\nb"]), "a\nb", ["claude", "--resume", "abc"]), "");
    assert.equal(accountRestartLine(ctx(LAUNCHER, ["work"]), "work", ["claude", "--resume", "a\x1bb"]), "");
    assert.equal(accountRestartLine(ctx(`${LAUNCHER}\n`, ["work"]), "work", ["claude", "--resume", "abc"]), "");
  });
});
