import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  AGENT_PROGRAM_KEYS,
  agentTranscriptAdapter,
  discoverNativeSessions,
  normalizeAgentKey,
} from "../mods/arbor-sidebar/core/agent-transcripts.js";

const claude = agentTranscriptAdapter("claude");
const codex = agentTranscriptAdapter("codex");
const agy = agentTranscriptAdapter("agy");

const CLAUDE_ID = "11111111-2222-4333-8444-555555555555";
const CODEX_ID = "019a0b1c-2d3e-7f40-8a5b-6c7d8e9f0a1b";
const AGY_ID = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const L = (o) => JSON.stringify(o);

const hasPython = spawnSync("python3", ["-c", "import sqlite3"]).status === 0;

/** A real `sh` / `python3` host on a fake HOME; `machine` is accepted and recorded, never dialed. */
function makeHost(home, { env = {}, noPython = false } = {}) {
  const calls = [];
  return {
    calls,
    async exec(cmd, args = [], opts = {}) {
      const entry = { cmd, name: cmd === "sh" ? args[2] : cmd, script: cmd === "sh" ? args[1] : null, argv: args.slice(3), on: opts.on ?? null, code: null };
      calls.push(entry);
      if (noPython && cmd === "python3") {
        entry.code = 127;
        return { code: 127, stdout: "" };
      }
      const res = spawnSync(cmd, args, {
        encoding: "utf8",
        env: { PATH: process.env.PATH, HOME: home, LANG: "C", ...env },
        timeout: opts.timeout ?? 5000,
      });
      entry.code = res.status ?? 1;
      return { code: entry.code, stdout: res.stdout ?? "", stderr: res.stderr ?? "" };
    },
    async readTextFile(p) {
      return fs.readFileSync(p, "utf8");
    },
    async readdir(p) {
      return fs.readdirSync(p);
    },
  };
}

function write(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

function tmpHome() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "arbor-agent-transcripts-"));
}

describe("Agent Transcript Adapters — lookup and argv", () => {
  it("resolves one adapter per supported program, by key, alias or descriptor", () => {
    assert.deepEqual(AGENT_PROGRAM_KEYS, ["claude", "codex", "antigravity"]);
    assert.equal(agentTranscriptAdapter("claude-code").key, "claude");
    assert.equal(agentTranscriptAdapter({ key: "openai-codex" }).key, "codex");
    assert.equal(agentTranscriptAdapter("agy").key, "antigravity");
    assert.equal(agentTranscriptAdapter({ key: "custom", name: "Codex" }).key, "codex");
    assert.equal(agentTranscriptAdapter("bash"), null);
    assert.equal(agentTranscriptAdapter(""), null);
    assert.equal(normalizeAgentKey({ key: "Aider" }), "aider");
    assert.equal(normalizeAgentKey("custom", "agy"), "antigravity");
  });

  it("names a conversation in argv only by UUID", () => {
    assert.equal(claude.argvConversationId(["claude", "--resume", CLAUDE_ID]), CLAUDE_ID);
    assert.equal(claude.argvConversationId(["claude", "-r", "login bug"]), null);
    assert.equal(claude.argvConversationId(["claude", "--resume", CLAUDE_ID, "--fork-session"]), null);
    assert.equal(claude.argvConversationId(["claude", `--session-id=${CLAUDE_ID}`]), CLAUDE_ID);
    assert.equal(codex.argvConversationId(["codex", "resume", CODEX_ID]), CODEX_ID);
    assert.equal(codex.argvConversationId(["codex", "resume", "my-thread"]), null);
    assert.equal(agy.argvConversationId(["agy", `--conversation=${AGY_ID}`]), AGY_ID);
    assert.equal(agy.argvConversationId(["agy", "-r", AGY_ID]), AGY_ID);
    assert.equal(agy.argvConversationId(["agy", "--resume", "conv-1"]), null);
    assert.equal(claude.argvConversationId(null), null);
  });

  it("builds each agent's resume argv from its configured run", () => {
    assert.deepEqual(claude.resumeArgv(["claude", "--model", "opus"], "x"), ["claude", "--model", "opus", "--resume", "x"]);
    assert.deepEqual(codex.resumeArgv(["codex", "--no-daemon", "-m", "o3"], "x"), ["codex", "-m", "o3", "resume", "x"]);
    assert.deepEqual(codex.resumeArgv(null, "x"), ["codex", "resume", "x"]);
    assert.deepEqual(agy.resumeArgv([], "x"), ["agy", "--resume", "x"]);
    assert.deepEqual([...agy.defaultRun], ["agy"]);
  });
});

describe("Agent Transcript Adapters — optional operations", () => {
  it("every adapter either reads telemetry from a transcript tail or reports it unsupported", () => {
    for (const key of AGENT_PROGRAM_KEYS) {
      const adapter = agentTranscriptAdapter(key);
      assert.ok(
        typeof adapter.readTelemetry === "function" || adapter.readTelemetry === null,
        `${key}: readTelemetry must be a function or null (unsupported)`,
      );
      assert.ok(
        typeof adapter.newestTail === "function" || adapter.newestTail === null,
        `${key}: newestTail must be a function or null (unsupported)`,
      );
    }
    assert.equal(typeof claude.readTelemetry, "function");
    assert.equal(typeof agy.readTelemetry, "function");
    assert.equal(codex.readTelemetry, null);
    assert.equal(typeof codex.newestTail, "function");
  });

  it("supported telemetry readers return null for empty, malformed, or unfamiliar text", () => {
    for (const key of AGENT_PROGRAM_KEYS) {
      const { readTelemetry } = agentTranscriptAdapter(key);
      if (!readTelemetry) continue;
      assert.equal(readTelemetry(""), null, key);
      assert.equal(readTelemetry(null), null, key);
      assert.equal(readTelemetry("garbage\n{broken"), null, key);
      assert.equal(readTelemetry(L({ type: "user", message: { content: "hi" } })), null, key);
    }
  });
});

describe("Agent Transcript Adapters — what the user typed", () => {
  it("reads Claude project folders from the normalized cwd, its macOS /private twin included", async (t) => {
    const home = tmpHome();
    t.after(() => fs.rmSync(home, { recursive: true, force: true }));
    const host = makeHost(home);
    const dirsFor = async (cwd) => {
      host.calls.length = 0;
      await claude.locate(host, { pid: 9, cwd, argv: ["claude", "--resume", CLAUDE_ID] });
      return host.calls.find((c) => c.name === "arbor-claude-locate").argv.slice(2);
    };
    assert.deepEqual(await dirsFor("/Users/a/my.repo"), ["-Users-a-my-repo"]);
    assert.deepEqual(await dirsFor("/Users//a///my.repo/"), ["-Users-a-my-repo"]);
    assert.deepEqual(await dirsFor("/tmp/w"), ["-tmp-w", "-private-tmp-w"]);
    assert.deepEqual(await dirsFor(""), []);
    const onWindows = await claude.locate(host, { platform: "windows", home: "C:\\Users\\a", cwd: "C:\\Users\\a\\repo", explicitId: CLAUDE_ID });
    assert.equal(onWindows.path, `C:/Users/a/.claude/projects/C--Users-a-repo/${CLAUDE_ID}.jsonl`);
  });

  it("strips Antigravity's wrapper blocks from the prompt it reads", () => {
    const promptOf = (content) => agy.readTurns(["", L({ type: "USER_INPUT", content })].join("\n")).prompt;
    assert.equal(promptOf("<USER_REQUEST>\nFix the login bug\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\ncursor: 3\n</ADDITIONAL_METADATA>"), "Fix the login bug");
    assert.equal(promptOf("<USER_SETTINGS_CHANGE>x</USER_SETTINGS_CHANGE>plain"), "plain");
  });
});

describe("Claude Code adapter", () => {
  let home;
  before(() => {
    home = tmpHome();
  });
  after(() => fs.rmSync(home, { recursive: true, force: true }));

  it("locates a live process from Claude's pid registry", async () => {
    const host = makeHost(home);
    write(
      path.join(home, ".claude/sessions/4101.json"),
      L({ pid: 4101, sessionId: CLAUDE_ID, cwd: "/work/repo" }),
    );
    write(path.join(home, ".claude/projects/-work-repo", `${CLAUDE_ID}.jsonl`), `${L({ type: "user" })}\n`);
    const located = await claude.locate(host, { machine: "vps", pid: 4101, cwd: "/elsewhere" });
    assert.deepEqual(located, {
      conversationId: CLAUDE_ID,
      path: path.join(home, ".claude/projects/-work-repo", `${CLAUDE_ID}.jsonl`),
      accountId: "default",
    });
    assert.equal(host.calls[0].name, "arbor-claude-locate");
    assert.equal(host.calls[0].on, "vps");
  });

  it("falls back to an explicit argv id under the normalized cwd's project folder", async () => {
    const host = makeHost(home);
    const id = "22222222-3333-4444-8555-666666666666";
    write(path.join(home, ".claude/projects/-tmp-w", `${id}.jsonl`), "{}\n");
    const located = await claude.locate(host, { pid: 9, cwd: "/private/tmp/w/", argv: ["claude", "--resume", id] });
    assert.equal(located.conversationId, id);
    assert.equal(located.path, path.join(home, ".claude/projects/-tmp-w", `${id}.jsonl`));
  });

  it("knows the conversation before its transcript exists, and nothing without an id", async () => {
    const host = makeHost(home);
    write(path.join(home, ".claude/sessions/4102.json"), L({ pid: 4102, sessionId: "33333333-3333-4333-8333-333333333333" }));
    assert.deepEqual(await claude.locate(host, { pid: 4102, cwd: "/work/repo" }), {
      conversationId: "33333333-3333-4333-8333-333333333333",
      path: null,
      accountId: "default",
    });
    assert.equal(await claude.locate(host, { pid: 77, cwd: "/work/repo", argv: ["claude", "-r", "login bug"] }), null);
  });

  it("falls back to ~/.claude-profiles/*/home/sessions/<pid>.json on POSIX while preferring ~/.claude/sessions", async (t) => {
    const spacedRoot = path.join(home, "Alice Home");
    fs.mkdirSync(spacedRoot, { recursive: true });
    t.after(() => fs.rmSync(spacedRoot, { recursive: true, force: true }));
    const host = makeHost(spacedRoot);

    // Neither default nor .claude-profiles exists -> exit 4 -> null
    assert.equal(await claude.locate(host, { pid: 5200, cwd: "/Users/alice/app" }), null);
    assert.equal(host.calls.at(-1).name, "arbor-claude-locate");
    assert.equal(host.calls.at(-1).code, 4);

    const profileId = "44444444-5555-4666-8777-888888888888";
    const defaultId = "99999999-aaaa-4bbb-8ccc-dddddddddddd";
    write(
      path.join(spacedRoot, ".claude-profiles/alpha/home/sessions/9999.json"),
      L({ pid: 9999, sessionId: "aaaaaaaa-1111-4222-8333-444444444444", cwd: "/Users/alice/other" }),
    );
    write(path.join(spacedRoot, ".claude-profiles/broken/home/sessions/5201.json"), "{not-valid");
    write(
      path.join(spacedRoot, ".claude-profiles/work/home/sessions/5201.json"),
      L({ pid: 5201, sessionId: profileId, cwd: "/Users/alice/app" }),
    );
    write(path.join(spacedRoot, ".claude-profiles/work/profile.json"), L({ version: 1, accountId: "work" }));
    write(
      path.join(spacedRoot, ".claude/projects/-Users-alice-app", `${profileId}.jsonl`),
      `${L({ type: "user" })}\n`,
    );

    // Fallback hit across multiple profiles (skipping unrelated & malformed entries)
    const fromProfile = await claude.locate(host, { machine: "vps", pid: 5201, cwd: "/Users/alice/elsewhere" });
    assert.deepEqual(fromProfile, {
      conversationId: profileId,
      path: path.join(spacedRoot, ".claude/projects/-Users-alice-app", `${profileId}.jsonl`),
      accountId: "work",
      accountRoot: path.join(spacedRoot, ".claude-profiles"),
    });
    assert.equal(host.calls.at(-1).on, "vps");

    // Miss when profiles exist but none owns the pid
    assert.equal(await claude.locate(host, { pid: 5299, cwd: "/Users/alice/app" }), null);
    assert.equal(host.calls.at(-1).code, 4);

    // Default ~/.claude/sessions/<pid>.json wins when both default and profile exist
    write(
      path.join(spacedRoot, ".claude/sessions/5201.json"),
      L({ pid: 5201, sessionId: defaultId, cwd: "/Users/alice/default-app" }),
    );
    write(
      path.join(spacedRoot, ".claude/projects/-Users-alice-default-app", `${defaultId}.jsonl`),
      `${L({ type: "user" })}\n`,
    );
    const fromDefault = await claude.locate(host, { pid: 5201, cwd: "/Users/alice/app" });
    assert.deepEqual(fromDefault, {
      conversationId: defaultId,
      path: path.join(spacedRoot, ".claude/projects/-Users-alice-default-app", `${defaultId}.jsonl`),
      accountId: "default",
    });
  });

  it("falls back to ~/.claude-profiles/*/home/sessions/<pid>.json on native Windows while preferring ~/.claude/sessions", async () => {
    const profileId = "55555555-6666-4777-8888-999999999999";
    const defaultId = "77777777-8888-4999-8aaa-bbbbbbbbbbbb";
    const explicitId = "88888888-9999-4aaa-8bbb-cccccccccccc";

    const makeWinHost = ({ files = {}, dirs = {}, omitReaddir = false } = {}) => {
      const execCalls = [];
      const readdirCalls = [];
      return {
        execCalls,
        readdirCalls,
        settings: () => ({}),
        async exec(cmd, args) {
          execCalls.push({ cmd, args });
          return { code: 1, stdout: "" };
        },
        async readTextFile(p) {
          if (files[p] instanceof Error) throw files[p];
          return Object.prototype.hasOwnProperty.call(files, p) ? files[p] : null;
        },
        ...(omitReaddir
          ? {}
          : {
              async readdir(dir) {
                readdirCalls.push(dir);
                if (dirs[dir] instanceof Error) throw dirs[dir];
                if (!Object.prototype.hasOwnProperty.call(dirs, dir)) throw new Error("ENOENT");
                return dirs[dir];
              },
            }),
      };
    };

    // 1. Default hit wins and never scans .claude-profiles
    const defaultHost = makeWinHost({
      files: {
        "C:/Users/alice/.claude/sessions/6101.json": L({ pid: 6101, sessionId: defaultId, cwd: "C:\\Users\\alice\\default-repo" }),
        "C:/Users/alice/.claude-profiles/work/home/sessions/6101.json": L({ pid: 6101, sessionId: profileId, cwd: "C:\\Users\\alice\\work-repo" }),
        "C:/Users/alice/.claude-profiles/work/profile.json": L({ version: 1, accountId: "work" }),
      },
      dirs: { "C:/Users/alice/.claude-profiles": ["work"] },
    });
    assert.deepEqual(
      await claude.locate(defaultHost, { platform: "windows", home: "C:\\Users\\alice", pid: 6101, cwd: "C:\\Users\\alice\\other" }),
      {
        conversationId: defaultId,
        path: `C:/Users/alice/.claude/projects/C--Users-alice-default-repo/${defaultId}.jsonl`,
        accountId: "default",
      },
    );
    assert.deepEqual(defaultHost.readdirCalls, []);
    assert.deepEqual(defaultHost.execCalls, []);

    // 2. Fallback hit across multiple profiles (ignoring non-dir files, unreadable/corrupt entries, and supporting Dirent objects)
    const fallbackHost = makeWinHost({
      files: {
        "C:/Users/alice/.claude-profiles/broken/home/sessions/6101.json": "{corrupt",
        "C:/Users/alice/.claude-profiles/denied/home/sessions/6101.json": new Error("EACCES"),
        "C:/Users/alice/.claude-profiles/work/home/sessions/6101.json": L({ pid: 6101, sessionId: profileId, cwd: "C:\\Users\\alice\\work-repo" }),
        "C:/Users/alice/.claude-profiles/work/profile.json": L({ version: 1, accountId: "work" }),
      },
      dirs: {
        "C:/Users/alice/.claude-profiles": ["selected", "alpha", "broken", "denied", { name: "work" }],
      },
    });
    assert.deepEqual(
      await claude.locate(fallbackHost, { platform: "windows", home: "C:\\Users\\alice", pid: 6101, cwd: "C:\\Users\\alice\\fallback-cwd" }),
      {
        conversationId: profileId,
        path: `C:/Users/alice/.claude/projects/C--Users-alice-work-repo/${profileId}.jsonl`,
        accountId: "work",
        accountRoot: "C:/Users/alice/.claude-profiles",
      },
    );
    assert.deepEqual(fallbackHost.readdirCalls, ["C:/Users/alice/.claude-profiles"]);
    // Only the account manager's profiles-root variables are read (one PowerShell call); no shell runs.
    assert.deepEqual(fallbackHost.execCalls.map((c) => c.cmd), ["powershell"]);

    // 3. Miss when neither default nor any profile has the pid -> null (or explicitId fallback)
    assert.equal(
      await claude.locate(fallbackHost, { platform: "windows", home: "C:\\Users\\alice", pid: 6199, cwd: "C:\\Users\\alice\\work-repo" }),
      null,
    );
    assert.deepEqual(
      await claude.locate(fallbackHost, {
        platform: "windows",
        home: "C:\\Users\\alice",
        pid: 6199,
        cwd: "C:\\Users\\alice\\work-repo",
        explicitId,
      }),
      {
        conversationId: explicitId,
        path: `C:/Users/alice/.claude/projects/C--Users-alice-work-repo/${explicitId}.jsonl`,
      },
    );

    // 4. Gracefully ignores missing .claude-profiles dir and absent host.readdir
    const missingDirHost = makeWinHost({ dirs: { "C:/Users/alice/.claude-profiles": new Error("ENOENT") } });
    assert.equal(
      await claude.locate(missingDirHost, { platform: "windows", home: "C:\\Users\\alice", pid: 6101, cwd: "C:\\Users\\alice\\repo" }),
      null,
    );
    const noReaddirHost = makeWinHost({ omitReaddir: true });
    assert.equal(
      await claude.locate(noReaddirHost, { platform: "windows", home: "C:\\Users\\alice", pid: 6101, cwd: "C:\\Users\\alice\\repo" }),
      null,
    );
  });

  it("reads a turn and a history entry from one transcript", () => {
    const text = [
      L({ type: "user", sessionId: CLAUDE_ID, cwd: "/work/repo", timestamp: "2026-12-01T10:00:00Z", message: { content: "Fix the login bug" } }),
      L({ type: "assistant", message: { content: [{ type: "text", text: "Done." }] } }),
      L({ type: "system", subtype: "turn_duration" }),
      L({ type: "custom-title", customTitle: "Login fix", sessionId: CLAUDE_ID }),
    ].join("\n");
    const turns = claude.readTurns(text, { partial: false });
    assert.equal(turns.prompt, "Fix the login bug");
    assert.equal(turns.reply, "Done.");
    assert.equal(turns.turnOpen, false);
    const [entry] = claude.historyEntries(text);
    assert.equal(entry.id, `claude:${CLAUDE_ID}`);
    assert.equal(entry.title, "Login fix");
    assert.equal(entry.cwd, "/work/repo");
  });

  it("writes a Title Override as a custom-title line", async () => {
    const host = makeHost(home);
    const file = path.join(home, ".claude/projects/-work-repo", `${CLAUDE_ID}.jsonl`);
    assert.equal(await claude.writeTitle(host, { machine: "vps", conversationId: CLAUDE_ID, title: "Renamed", cwd: "/work/repo/" }), "written");
    const last = fs.readFileSync(file, "utf8").trim().split("\n").pop();
    assert.deepEqual(JSON.parse(last), { type: "custom-title", customTitle: "Renamed", sessionId: CLAUDE_ID });
    assert.equal(await claude.writeTitle(host, { conversationId: "nope-missing", title: "x", cwd: "/x" }), "missing");
    assert.equal(await claude.writeTitle(host, { conversationId: "../etc", title: "x" }), "failed");
  });
});

describe("Codex adapter", () => {
  let home;
  let rollout;
  before(() => {
    home = tmpHome();
    rollout = path.join(home, ".codex/sessions/2026/12/03", `rollout-2026-12-03T10-00-00-${CODEX_ID}.jsonl`);
    write(
      rollout,
      [
        L({ type: "session_meta", timestamp: new Date().toISOString(), payload: { id: CODEX_ID, cwd: "/srv/app" } }),
        L({ type: "event_msg", timestamp: new Date().toISOString(), payload: { type: "user_message", message: "Add the health check" } }),
      ].join("\n") + "\n",
    );
    write(path.join(home, ".codex/session_index.jsonl"), `${L({ id: CODEX_ID, thread_name: "Health check" })}\n`);
  });
  after(() => fs.rmSync(home, { recursive: true, force: true }));

  it("discovers rollouts on a remote Linux host with find, titled by thread names", async () => {
    const host = makeHost(home);
    const entries = await codex.discover(host, { targetFolders: ["/srv/app/"], machine: "linux-box", now: Date.now() });
    assert.equal(entries.length, 1);
    assert.equal(entries[0].resumeSessionId, CODEX_ID);
    assert.equal(entries[0].title, "Health check");
    assert.equal(entries[0].cwd, "/srv/app");
    assert.ok(host.calls.every((c) => c.on === "linux-box"), "every remote call carries { on: machine }");
    assert.ok(host.calls.some((c) => c.name === "arbor-codex-scan"));
  });

  it("locates a live process's rollout by cwd and process start (GNU stat before BSD stat)", async () => {
    const host = makeHost(home);
    const fresh = Date.now() / 1000 + 5;
    fs.utimesSync(rollout, fresh, fresh);
    const located = await codex.locate(host, { machine: "linux-box", pid: process.pid, cwd: "/srv/app" });
    assert.deepEqual(located, { conversationId: CODEX_ID, path: rollout });
    const { script } = host.calls.find((c) => c.name === "arbor-codex-locate");
    assert.ok(script.indexOf("stat -c %Y") < script.indexOf("stat -f %m"));
    const byId = await codex.locate(host, { pid: 999999, cwd: "/nowhere", argv: ["codex", "resume", CODEX_ID] });
    assert.equal(byId.path, rollout);
    assert.equal(await codex.locate(host, { pid: process.pid, cwd: "/nowhere" }), null);
  });

  it("tails the newest rollout on a machine, honouring CODEX_HOME and flat session folders", async () => {
    const codexHome = tmpHome();
    try {
      const older = path.join(codexHome, "sessions/2026/12/01", "rollout-old.jsonl");
      const newer = path.join(codexHome, "sessions/2026/12/02", "rollout-new.jsonl");
      write(older, `${L({ marker: "old" })}\n`);
      write(newer, `${"x".repeat(200)}\n${L({ marker: "new" })}\n`);
      fs.utimesSync(older, 1_700_000_000, 1_700_000_000);
      fs.utimesSync(newer, 1_700_000_100, 1_700_000_100);
      const host = makeHost(home, { env: { CODEX_HOME: codexHome } });

      const tail = await codex.newestTail(host, { machine: "linux-box", bytes: 64, timeout: 4321 });
      assert.equal(tail, `${"x".repeat(200)}\n${L({ marker: "new" })}\n`.slice(-64));
      assert.ok(host.calls.every((c) => c.on === "linux-box"), "every remote call carries { on: machine }");

      // Without dated folders, rollouts one folder below sessions/ still count.
      fs.rmSync(path.join(codexHome, "sessions/2026"), { recursive: true });
      write(path.join(codexHome, "sessions/legacy", "rollout-flat.jsonl"), `${L({ marker: "flat" })}\n`);
      assert.equal(await codex.newestTail(host, { bytes: 1024 }), `${L({ marker: "flat" })}\n`);

      fs.rmSync(path.join(codexHome, "sessions"), { recursive: true });
      assert.equal(await codex.newestTail(host, { bytes: 1024 }), null);
    } finally {
      fs.rmSync(codexHome, { recursive: true, force: true });
    }
  });

  it("writes a Title Override to session_index.jsonl", async () => {
    const host = makeHost(home);
    assert.equal(await codex.writeTitle(host, { conversationId: CODEX_ID, title: "Renamed", now: Date.UTC(2026, 11, 4) }), "written");
    const last = JSON.parse(fs.readFileSync(path.join(home, ".codex/session_index.jsonl"), "utf8").trim().split("\n").pop());
    assert.deepEqual(last, { id: CODEX_ID, thread_name: "Renamed", updated_at: "2026-12-04T00:00:00.000000Z" });
  });
});

describe("Antigravity adapter", () => {
  let home;
  const agyRoot = () => path.join(home, ".gemini/antigravity-cli");
  const display = "<USER_REQUEST>\nFix the login bug\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nopen: a.ts\n</ADDITIONAL_METADATA>";
  before(() => {
    home = tmpHome();
    write(
      path.join(agyRoot(), "history.jsonl"),
      [
        L({ conversationId: AGY_ID, workspace: "file:///srv/app", display, timestamp: Date.now() - 1000 }),
        L({ conversationId: AGY_ID, workspace: "file:///srv/app", display: "<USER_REQUEST>second</USER_REQUEST>", timestamp: Date.now() }),
      ].join("\n") + "\n",
    );
    write(path.join(agyRoot(), "brain", AGY_ID, ".system_generated/logs/transcript.jsonl"), `${L({ type: "USER_INPUT", content: display })}\n`);
  });
  after(() => fs.rmSync(home, { recursive: true, force: true }));

  it("titles history entries with the typed request, not the CLI's wrapper blocks", () => {
    const text = fs.readFileSync(path.join(agyRoot(), "history.jsonl"), "utf8");
    const [entry] = agy.historyEntries(text, { targetFolders: ["/srv/app"] });
    assert.equal(entry.resumeSessionId, AGY_ID);
    assert.equal(entry.title, "Fix the login bug");
  });

  it("strips the wrapper in JS discovery and in the python3 fast scan alike", async () => {
    const js = await agy.discover(makeHost(home, { noPython: true }), { targetFolders: ["/srv/app"], machine: "vps" });
    assert.equal(js[0].title, "Fix the login bug");
    const viaFallback = await discoverNativeSessions({ targetFolders: ["/srv/app"], machine: "vps", host: makeHost(home, { noPython: true }) });
    assert.deepEqual(viaFallback.map((e) => e.title), ["Fix the login bug"]);
    if (!hasPython) return;
    const host = makeHost(home);
    const fast = await discoverNativeSessions({ targetFolders: ["/srv/app"], machine: "vps", host });
    assert.equal(host.calls[0].cmd, "python3");
    assert.equal(host.calls[0].on, "vps");
    assert.deepEqual(fast.map((e) => e.title), ["Fix the login bug"]);
  });

  it("reads turns with the typed prompt only", () => {
    const turns = agy.readTurns(`${L({ type: "USER_INPUT", content: display })}\n`, { partial: false });
    assert.equal(turns.prompt, "Fix the login bug");
    assert.equal(turns.turnOpen, true);
  });

  it("locates a live process by the presence lock it holds open", async (t) => {
    if (process.platform !== "linux") return t.skip("needs /proc");
    const lock = path.join(agyRoot(), "presence", `${AGY_ID}.lock`);
    write(lock, "");
    const child = spawn("sh", ["-c", 'exec 3<"$1"; sleep 5', "holder", lock], { stdio: "ignore" });
    try {
      for (let i = 0; i < 50 && !fs.existsSync(`/proc/${child.pid}/fd/3`); i += 1) await new Promise((r) => setTimeout(r, 20));
      const host = makeHost(home);
      const located = await agy.locate(host, { machine: "vps", pid: child.pid, cwd: "/srv/app" });
      assert.deepEqual(located, {
        conversationId: AGY_ID,
        path: path.join(agyRoot(), "brain", AGY_ID, ".system_generated/logs/transcript.jsonl"),
      });
      assert.equal(host.calls[0].name, "arbor-agy-locate");
      assert.equal(host.calls[0].on, "vps");
    } finally {
      child.kill();
    }
  });

  it("guesses an idle process's conversation from the folder's index only when asked", async (t) => {
    const host = makeHost(home);
    assert.equal(await agy.locate(host, { pid: 999999, cwd: "/srv/app" }), null);
    if (!hasPython || spawnSync("sh", ["-c", "command -v sqlite3"]).status !== 0) return t.skip("needs sqlite3");
    const db = path.join(agyRoot(), "conversation_summaries.db");
    spawnSync("sqlite3", [
      db,
      `CREATE TABLE conversation_summaries (conversation_id TEXT, title TEXT, preview TEXT, last_modified_time TEXT, workspace_uris TEXT, parent_conversation_id TEXT, nesting_depth INTEGER);
       INSERT INTO conversation_summaries VALUES ('${AGY_ID}', '', 'x', '2026-12-01 10:00:00', '["file:///srv/app"]', NULL, 0);`,
    ]);
    const located = await agy.locate(host, { pid: 999999, cwd: "/srv/app", guessByFolder: true });
    assert.equal(located.conversationId, AGY_ID);
  });

  it("writes a Title Override annotation under ANTIGRAVITY_APP_DATA_DIR when set", async () => {
    const custom = path.join(home, "agy-data");
    fs.mkdirSync(custom, { recursive: true });
    const host = makeHost(home, { env: { ANTIGRAVITY_APP_DATA_DIR: custom } });
    assert.equal(await agy.writeTitle(host, { conversationId: AGY_ID, title: 'Say "hi"' }), "written");
    assert.equal(fs.readFileSync(path.join(custom, "annotations", `${AGY_ID}.pbtxt`), "utf8"), 'title: "Say \\"hi\\""\n');
    assert.equal(await agy.writeTitle(host, { conversationId: AGY_ID, title: "" }), "written");
    assert.equal(fs.existsSync(path.join(custom, "annotations", `${AGY_ID}.pbtxt`)), false);
  });
});

describe("Agent Transcript Adapters — module interface", () => {
  it("exports only the adapter lookup, native-session discovery, the agent-key normaliser and the program-key list", async () => {
    const mod = await import("../mods/arbor-sidebar/core/agent-transcripts.js");
    assert.deepEqual(Object.keys(mod).sort(), ["AGENT_PROGRAM_KEYS", "agentTranscriptAdapter", "discoverNativeSessions", "normalizeAgentKey"]);
  });

  it("every operation-level export is imported by some Arbor surface, not only by tests", () => {
    const modsDir = path.join(path.dirname(new URL(import.meta.url).pathname), "..", "mods");
    const sources = [];
    const walk = (dir) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (entry.name.endsWith(".js") && entry.name !== "agent-transcripts.js") sources.push(fs.readFileSync(full, "utf8"));
      }
    };
    walk(modsDir);
    const imported = new Set();
    for (const src of sources) {
      for (const m of src.matchAll(/import\s*\{([^}]*)\}\s*from\s*"\.\/agent-transcripts\.js"/g)) {
        for (const name of m[1].split(",")) imported.add(name.trim().split(/\s+as\s+/)[0]);
      }
    }
    const exported = ["AGENT_PROGRAM_KEYS", "agentTranscriptAdapter", "discoverNativeSessions", "normalizeAgentKey"];
    for (const name of exported) {
      assert.ok(imported.has(name), `${name} is exported but no mod imports it`);
    }
    assert.deepEqual([...imported].filter((n) => n).sort(), exported);
  });
});

describe("Claude Code adapter: which Account owns a live session", () => {
  const ID = "12121212-3434-4565-8787-909090909090";
  const setup = (t) => {
    const home = tmpHome();
    t.after(() => fs.rmSync(home, { recursive: true, force: true }));
    return home;
  };
  const register = (root, name, pid, { marker = true } = {}) => {
    write(path.join(root, name, "home/sessions", `${pid}.json`), L({ pid, sessionId: ID, cwd: "/Users/alice/app" }));
    if (marker) write(path.join(root, name, "profile.json"), L({ version: 1, accountId: name, kind: "oauth-profile" }));
  };

  it("names no Account for a hand-made profile folder without the account manager's marker", async (t) => {
    const home = setup(t);
    register(path.join(home, ".claude-profiles"), "scratch", 6001, { marker: false });
    const located = await claude.locate(makeHost(home), { pid: 6001, cwd: "/Users/alice/app" });
    assert.equal(located.conversationId, ID, "the conversation is still found for resume");
    assert.equal(located.accountId, undefined);
  });

  it("names the Account, and the root it lives under, when the marker is there", async (t) => {
    const home = setup(t);
    register(path.join(home, ".claude-profiles"), "work", 6002);
    const located = await claude.locate(makeHost(home), { pid: 6002, cwd: "/Users/alice/app" });
    assert.equal(located.accountId, "work");
    assert.equal(located.accountRoot, path.join(home, ".claude-profiles"));
  });

  it("looks under HERDR_ACCOUNTS_CLAUDE_ROOT, never the default root, when it is set", async (t) => {
    const home = setup(t);
    const custom = path.join(home, "elsewhere/profiles");
    register(path.join(home, ".claude-profiles"), "stale", 6003);
    register(custom, "work", 6004);
    const host = makeHost(home, { env: { HERDR_ACCOUNTS_CLAUDE_ROOT: custom } });
    const located = await claude.locate(host, { pid: 6004, cwd: "/Users/alice/app" });
    assert.equal(located.accountId, "work");
    assert.equal(located.accountRoot, custom);
    assert.equal(await claude.locate(host, { pid: 6003, cwd: "/Users/alice/app" }), null, "the default root is not the engine's");
  });

  it("requires the marker on native Windows too", async () => {
    const files = {
      "C:/Users/alice/.claude-profiles/scratch/home/sessions/6101.json": L({ pid: 6101, sessionId: ID, cwd: "C:\\repo" }),
      "C:/Users/alice/.claude-profiles/work/home/sessions/6102.json": L({ pid: 6102, sessionId: ID, cwd: "C:\\repo" }),
      "C:/Users/alice/.claude-profiles/work/profile.json": L({ version: 1, accountId: "work" }),
    };
    const host = {
      settings: () => ({}),
      exec: async () => ({ code: 1, stdout: "" }),
      readTextFile: async (p) => (Object.prototype.hasOwnProperty.call(files, p) ? files[p] : null),
      readdir: async (d) => (d === "C:/Users/alice/.claude-profiles" ? ["scratch", "work"] : []),
    };
    const at = (pid) => claude.locate(host, { platform: "windows", home: "C:\\Users\\alice", pid, cwd: "C:\\repo" });
    const scratch = await at(6101);
    assert.equal(scratch.conversationId, ID);
    assert.equal(scratch.accountId, undefined);
    const work = await at(6102);
    assert.equal(work.accountId, "work");
    assert.equal(work.accountRoot, "C:/Users/alice/.claude-profiles");
  });
});
