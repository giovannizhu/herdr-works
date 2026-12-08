import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  buildLaunchCommand,
  buildQuickLaunchMenu,
  buildWorktreeOverlaySpec,
  resolvePlusClickAction,
  resolvePrimaryAgent,
} from "../mods/arbor-sidebar/core/quick-launch.js";
import {
  MAX_HISTORY_AGE_MS,
  MAX_HISTORY_PER_WORKSPACE,
  buildResumeCommand,
  createSessionHistoryStore,
  deduplicateHistory,
  pruneHistoryEntries,
} from "../mods/arbor-sidebar/core/session-history.js";
import { agentTranscriptAdapter } from "../mods/arbor-sidebar/core/agent-transcripts.js";
import { claudeProjectDir } from "./support/claude-fixtures.js";
import { createArborStorage } from "../mods/arbor-sidebar/core/storage.js";
import { createArborController } from "../mods/arbor-sidebar/core/controller.js";

const claudeAdapter = agentTranscriptAdapter("claude");
const codexAdapter = agentTranscriptAdapter("codex");
const parseClaudeJsonl = (text, fallbackId = null) => claudeAdapter.historyEntries(text, { fallbackId })[0] ?? null;
const parseCodexJsonl = (text, fallbackId = null) => codexAdapter.historyEntries(text, { fallbackId })[0] ?? null;
const discoverClaudeSessions = async ({ host, now = Date.now(), ...opts }) =>
  pruneHistoryEntries(await claudeAdapter.discover(host, { ...opts, now }), now);
const discoverCodexSessions = async ({ host, now = Date.now(), ...opts }) =>
  pruneHistoryEntries(await codexAdapter.discover(host, { ...opts, now }), now);

const SAMPLE_AGENTS = [
  {
    key: "claude",
    name: "Claude Code",
    icon: "icons/claude.svg",
    tint: true,
    run: ["claude"],
    installed: true,
    agent: true,
  },
  {
    key: "codex",
    name: "Codex",
    icon: "icons/codex.svg",
    tint: true,
    run: ["codex", "--no-daemon"],
    installed: true,
    agent: true,
  },
  {
    key: "aider",
    name: "Aider",
    icon: "icons/aider.svg",
    tint: true,
    run: ["aider"],
    installed: false,
    agent: true,
  },
  {
    key: "pi",
    name: "Pi",
    icon: "icons/pi.svg",
    tint: true,
    run: ["pi"],
    installed: true,
    agent: true,
  },
];

describe("Quick Launch — menu generation, modifier dispatch, and launch routing", () => {
  it("orders effective primary coding agent first (1/Enter), followed by remaining installed agents, Terminal, and New Worktree", () => {
    // Auto default picks first installed agent (Claude Code)
    assert.equal(resolvePrimaryAgent(SAMPLE_AGENTS, null)?.key, "claude");
    // Explicit defaultAgent overrides primary agent
    assert.equal(resolvePrimaryAgent(SAMPLE_AGENTS, "codex")?.key, "codex");
    // Uninstalled explicit defaultAgent falls back to first installed agent
    assert.equal(resolvePrimaryAgent(SAMPLE_AGENTS, "aider")?.key, "claude");

    const menuAuto = buildQuickLaunchMenu({
      target: {
        kind: "workspace",
        workspaceKey: "local:/Users/alice/Projects/api",
        folder: "/Users/alice/Projects/api",
        machine: null,
        name: "api",
      },
      agents: SAMPLE_AGENTS,
      defaultAgent: null,
    });

    assert.equal(menuAuto.primaryAgent.key, "claude");
    assert.deepEqual(
      menuAuto.items.map((item) => ({
        kind: item.kind,
        key: item.key,
        label: item.label,
        shortcut: item.shortcut,
        enterDefault: Boolean(item.enterDefault),
      })),
      [
        { kind: "agent", key: "claude", label: "Claude Code", shortcut: "1", enterDefault: true },
        { kind: "agent", key: "codex", label: "Codex", shortcut: "2", enterDefault: false },
        { kind: "agent", key: "pi", label: "Pi", shortcut: "3", enterDefault: false },
        { kind: "terminal", key: "terminal", label: "Terminal", shortcut: "", enterDefault: false },
        { kind: "worktree", key: "worktree", label: "New Worktree…", shortcut: "", enterDefault: false },
      ],
    );

    // Changing defaultAgent to "codex" immediately promotes Codex to 1/Enter
    const menuCodex = buildQuickLaunchMenu({
      target: {
        kind: "branch-group",
        workspaceKey: "local:/Users/alice/Projects/api",
        folder: "/Users/alice/worktrees/api-feat",
        machine: null,
        name: "api",
        branch: "feat/auth",
      },
      agents: SAMPLE_AGENTS,
      defaultAgent: "codex",
    });

    assert.equal(menuCodex.primaryAgent.key, "codex");
    assert.deepEqual(
      menuCodex.items.slice(0, 3).map((i) => ({ key: i.key, shortcut: i.shortcut, enterDefault: Boolean(i.enterDefault) })),
      [
        { key: "codex", shortcut: "1", enterDefault: true },
        { key: "claude", shortcut: "2", enterDefault: false },
        { key: "pi", shortcut: "3", enterDefault: false },
      ],
    );
  });

  it("dispatches Cmd+Click (macOS), Ctrl+Click (Linux/Windows), Alt+Click, and plain click correctly", () => {
    assert.equal(resolvePlusClickAction({ platform: true, control: false, alt: false }, "macos"), "primary-agent");
    assert.equal(resolvePlusClickAction({ platform: false, control: true, alt: false }, "macos"), "menu");
    assert.equal(resolvePlusClickAction({ platform: false, control: true, alt: false }, "linux"), "primary-agent");
    assert.equal(resolvePlusClickAction({ platform: false, control: true, alt: false }, "windows"), "primary-agent");
    assert.equal(resolvePlusClickAction({ platform: false, control: false, alt: true }, "macos"), "terminal");
    assert.equal(resolvePlusClickAction({ platform: false, control: false, alt: true }, "linux"), "terminal");
    assert.equal(resolvePlusClickAction({ platform: false, control: false, alt: false }, "macos"), "menu");
  });

  it("routes launches to tab.new (with folder, NOT cwd) when a matching open space exists and space.new (with machine) when dormant or remote", () => {
    const spaces = [
      {
        id: "sp-main",
        folder: "/Users/alice/Projects/api",
        machine: null,
        tabs: [{ id: "tab-1" }],
      },
      {
        id: "vps/sp-remote",
        folder: "/srv/api",
        machine: "vps",
        tabs: [{ id: "vps/tab-1" }],
      },
    ];
    const panes = [
      { pane: "p1", tab: "tab-1", cwd: "/Users/alice/Projects/api" },
      { pane: "vps/p1", tab: "vps/tab-1", cwd: "/srv/api" },
    ];

    // Open local workspace -> tab.new using `folder` (never `cwd`) and unnamed so Herdr tracks program & shell exit
    const openLocal = buildLaunchCommand({
      target: { folder: "/Users/alice/Projects/api", machine: null },
      mode: "agent",
      agent: SAMPLE_AGENTS[0],
      spaces,
      panes,
    });
    assert.deepEqual(openLocal, {
      cmd: "tab.new",
      args: {
        space: "sp-main",
        folder: "/Users/alice/Projects/api",
        argv: ["claude"],
      },
    });
    assert.equal("cwd" in openLocal.args, false);
    assert.equal("name" in openLocal.args, false);

    // Open remote workspace -> tab.new on that remote space
    const openRemote = buildLaunchCommand({
      target: { folder: "/srv/api", machine: "vps" },
      mode: "terminal",
      spaces,
      panes,
    });
    assert.deepEqual(openRemote, {
      cmd: "tab.new",
      args: {
        space: "vps/sp-remote",
        folder: "/srv/api",
      },
    });

    // Dormant local workspace -> space.new with machine: "" (unnamed tab unless explicit name is provided)
    const dormantLocal = buildLaunchCommand({
      target: { folder: "/Users/alice/Projects/dormant-app", machine: null },
      mode: "agent",
      agent: SAMPLE_AGENTS[1],
      spaces,
      panes,
    });
    assert.deepEqual(dormantLocal, {
      cmd: "space.new",
      args: {
        folder: "/Users/alice/Projects/dormant-app",
        machine: "",
        argv: ["codex", "--no-daemon"],
      },
    });
    assert.equal("tab" in dormantLocal.args, false);

    // Dormant remote workspace -> space.new with machine: "vps"
    const dormantRemote = buildLaunchCommand({
      target: { folder: "/srv/worker", machine: "vps" },
      mode: "terminal",
      spaces,
      panes,
    });
    assert.deepEqual(dormantRemote, {
      cmd: "space.new",
      args: {
        folder: "/srv/worker",
        machine: "vps",
      },
    });

    // Branch Group linked worktree with its own open space targets THAT worktree space, not main checkout
    const wtSpaces = [
      ...spaces,
      {
        id: "sp-wt",
        folder: "/Users/alice/worktrees/api-feat",
        machine: null,
        tabs: [{ id: "tab-wt" }],
      },
    ];
    const wtPanes = [
      ...panes,
      { pane: "p-wt", tab: "tab-wt", cwd: "/Users/alice/worktrees/api-feat" },
    ];
    const branchLaunch = buildLaunchCommand({
      target: { folder: "/Users/alice/worktrees/api-feat", machine: null },
      mode: "terminal",
      spaces: wtSpaces,
      panes: wtPanes,
    });
    assert.deepEqual(branchLaunch, {
      cmd: "tab.new",
      args: {
        space: "sp-wt",
        folder: "/Users/alice/worktrees/api-feat",
      },
    });

    // Worktree dialog overlay spec matches Herdr's worktree mod contract (active & dormant)
    const wtSpecActive = buildWorktreeOverlaySpec(
      { folder: "/Users/alice/Projects/api", machine: null },
      spaces,
      panes,
    );
    assert.deepEqual(wtSpecActive, {
      mod: "worktree",
      kind: "dialog",
      width: 460,
      height: 280,
      props: {
        space: "sp-main",
        folder: "/Users/alice/Projects/api",
        machine: null,
        action: "new",
      },
    });

    const wtSpecDormant = buildWorktreeOverlaySpec(
      { folder: "/srv/worker", machine: "vps" },
      spaces,
      panes,
    );
    assert.deepEqual(wtSpecDormant, {
      mod: "worktree",
      kind: "dialog",
      width: 460,
      height: 280,
      props: {
        space: undefined,
        folder: "/srv/worker",
        machine: "vps",
        action: "new",
      },
    });
  });
});

describe("Session History — 20-item / 30-day pruning, resume commands, and transcript discovery", () => {
  it("prunes entries older than 30 days and caps each Workspace at 20 most recent entries", () => {
    const now = Date.UTC(2026, 10, 27, 12, 0, 0);
    const dayMs = 24 * 60 * 60 * 1000;
    const entries = [];
    for (let i = 0; i < 25; i += 1) {
      entries.push({
        id: `sess-${i}`,
        program: "claude",
        resumeSessionId: `uuid-${i}`,
        title: `Task ${i}`,
        branch: "main",
        cwd: "/Users/alice/Projects/api",
        updatedAt: now - i * dayMs, // 0..24 days old
      });
    }
    // Add two expired entries (> 30 days old)
    entries.push({
      id: "expired-1",
      program: "claude",
      resumeSessionId: "uuid-old-1",
      title: "Ancient task",
      branch: "main",
      cwd: "/Users/alice/Projects/api",
      updatedAt: now - MAX_HISTORY_AGE_MS - 1000,
    });

    const pruned = pruneHistoryEntries(entries, now);
    assert.equal(pruned.length, MAX_HISTORY_PER_WORKSPACE);
    assert.equal(pruned[0].id, "sess-0");
    assert.equal(pruned[19].id, "sess-19");
    assert.equal(pruned.some((e) => e.id === "expired-1"), false);
  });

  it("constructs exact --resume commands for Claude Code and Codex, and fresh-launch fallbacks for unsupported agents", () => {
    const claudeResume = buildResumeCommand({
      entry: {
        id: "c1",
        program: "claude-code",
        programName: "Claude Code",
        resumeSessionId: "11111111-2222-4333-8444-555555555555",
        title: "Refactor OAuth middleware",
      },
      knownAgents: SAMPLE_AGENTS,
    });
    assert.deepEqual(claudeResume, {
      resumable: true,
      argv: ["claude", "--resume", "11111111-2222-4333-8444-555555555555"],
      label: "Refactor OAuth middleware",
      actionLabel: "Resume",
    });

    const codexResume = buildResumeCommand({
      entry: {
        id: "x1",
        program: "codex",
        programName: "Codex",
        resumeSessionId: "019a1234-5678-7abc-8def-0123456789ab",
        title: "Fix SQLite WAL locking",
      },
      knownAgents: SAMPLE_AGENTS,
    });
    assert.deepEqual(codexResume, {
      resumable: true,
      argv: ["codex", "resume", "019a1234-5678-7abc-8def-0123456789ab"],
      label: "Fix SQLite WAL locking",
      actionLabel: "Resume",
    });

    // Unsupported agent without CLI resume flags retains historical title and launches fresh session
    const piFallback = buildResumeCommand({
      entry: {
        id: "p1",
        program: "pi",
        programName: "Pi",
        resumeSessionId: null,
        title: "Draft API changelog",
      },
      knownAgents: SAMPLE_AGENTS,
    });
    assert.deepEqual(piFallback, {
      resumable: false,
      argv: ["pi"],
      label: "Draft API changelog",
      actionLabel: "New Pi session here",
    });
  });

  it("parses and discovers Claude Code JSONL transcripts, verifying cwd against lossy path encoding", async () => {
    const now = Date.parse("2026-11-27T10:00:00Z");
    const goodJsonl = [
      JSON.stringify({
        type: "user",
        sessionId: "aaaa1111-bbbb-4ccc-8ddd-eeeeeeeeeeee",
        cwd: "/Users/alice/Projects/my-app",
        gitBranch: "feat/oauth",
        timestamp: "2026-11-27T08:00:00Z",
        isMeta: true,
        message: { role: "user", content: "<local-command>meta ignored</local-command>" },
      }),
      JSON.stringify({
        type: "user",
        sessionId: "aaaa1111-bbbb-4ccc-8ddd-eeeeeeeeeeee",
        cwd: "/Users/alice/Projects/my-app",
        gitBranch: "feat/oauth",
        timestamp: "2026-11-27T08:01:00Z",
        message: { role: "user", content: [{ type: "tool_result", content: "ok" }] },
      }),
      JSON.stringify({
        type: "user",
        sessionId: "aaaa1111-bbbb-4ccc-8ddd-eeeeeeeeeeee",
        cwd: "/Users/alice/Projects/my-app",
        gitBranch: "feat/oauth",
        timestamp: "2026-11-27T08:02:00Z",
        message: { role: "user", content: "Implement token refresh rotation" },
      }),
      JSON.stringify({
        type: "ai-title",
        sessionId: "aaaa1111-bbbb-4ccc-8ddd-eeeeeeeeeeee",
        aiTitle: "Token refresh rotation",
        timestamp: "2026-11-27T08:05:00Z",
      }),
    ].join("\n");

    const wrongCwdCollision = [
      JSON.stringify({
        type: "user",
        sessionId: "bbbb2222-bbbb-4ccc-8ddd-eeeeeeeeeeee",
        cwd: "/Users/alice/Projects/my/app", // Same lossy encoding `-Users-alice-Projects-my-app`, DIFFERENT cwd!
        gitBranch: "main",
        timestamp: "2026-11-27T09:00:00Z",
        message: { role: "user", content: "Wrong repo collision" },
      }),
    ].join("\n");

    const parsed = parseClaudeJsonl(goodJsonl);
    assert.equal(parsed.resumeSessionId, "aaaa1111-bbbb-4ccc-8ddd-eeeeeeeeeeee");
    assert.equal(parsed.title, "Token refresh rotation");
    assert.equal(parsed.branch, "feat/oauth");
    assert.equal(parsed.cwd, "/Users/alice/Projects/my-app");

    const fakeFiles = new Map([
      ["/Users/alice/.claude/projects/-Users-alice-Projects-my-app/aaaa1111-bbbb-4ccc-8ddd-eeeeeeeeeeee.jsonl", goodJsonl],
      ["/Users/alice/.claude/projects/-Users-alice-Projects-my-app/bbbb2222-bbbb-4ccc-8ddd-eeeeeeeeeeee.jsonl", wrongCwdCollision],
    ]);
    const fakeDirs = new Map([
      ["/Users/alice/.claude/projects", ["-Users-alice-Projects-my-app"]],
      [
        "/Users/alice/.claude/projects/-Users-alice-Projects-my-app",
        [
          "aaaa1111-bbbb-4ccc-8ddd-eeeeeeeeeeee.jsonl",
          "bbbb2222-bbbb-4ccc-8ddd-eeeeeeeeeeee.jsonl",
        ],
      ],
    ]);

    const discovered = await discoverClaudeSessions({
      targetFolders: ["/Users/alice/Projects/my-app"],
      home: "/Users/alice",
      machine: null,
      now,
      host: {
        async readdir(dir) {
          if (!fakeDirs.has(dir)) throw new Error("ENOENT");
          return fakeDirs.get(dir);
        },
        async readTextFile(p) {
          return fakeFiles.get(p) ?? null;
        },
      },
    });

    assert.equal(discovered.length, 1);
    assert.equal(discovered[0].resumeSessionId, "aaaa1111-bbbb-4ccc-8ddd-eeeeeeeeeeee");
    assert.equal(discovered[0].title, "Token refresh rotation");
    assert.equal(discovered[0].program, "claude");
  });

  it("discovers local Claude Code transcripts ordered by recency (mtime via ls -1t) when >40 files exist so low-UUID recent sessions are never dropped", async () => {
    const now = Date.parse("2026-11-27T12:00:00Z");
    const projectDir = "/Users/alice/.claude/projects/-Users-alice-Projects-big-repo";
    const fakeFiles = new Map();
    const dirListing = [];

    // Create 45 older transcripts with lexicographically HIGH UUIDs (`f000...` - `f044...`)
    for (let i = 0; i < 45; i += 1) {
      const id = `f0${String(i).padStart(2, "0")}0000-0000-4000-8000-000000000000`;
      const fname = `${id}.jsonl`;
      dirListing.push(fname);
      fakeFiles.set(
        `${projectDir}/${fname}`,
        JSON.stringify({
          type: "user",
          sessionId: id,
          cwd: "/Users/alice/Projects/big-repo",
          gitBranch: "main",
          timestamp: new Date(now - (10 + i) * 3_600_000).toISOString(),
          message: { role: "user", content: `Older task ${i}` },
        }),
      );
    }

    // Create the NEWEST transcript with lexicographically LOWEST UUID (`00000000-...`)
    const newestId = "00000000-1111-4222-8333-444444444444";
    const newestPath = `${projectDir}/${newestId}.jsonl`;
    dirListing.push(`${newestId}.jsonl`);
    fakeFiles.set(
      newestPath,
      JSON.stringify({
        type: "user",
        sessionId: newestId,
        cwd: "/Users/alice/Projects/big-repo",
        gitBranch: "feat/recent",
        timestamp: new Date(now - 60_000).toISOString(),
        message: { role: "user", content: "Brand new low-UUID session" },
      }),
    );

    const execCalls = [];
    const discovered = await discoverClaudeSessions({
      targetFolders: ["/Users/alice/Projects/big-repo"],
      home: "/Users/alice",
      machine: null,
      now,
      maxFiles: 40,
      host: {
        async exec(cmd, args, opts) {
          execCalls.push({ cmd, args, opts });
          // Simulate `ls -1t` returning newest mtime first (low-UUID session first!)
          const ordered = [
            newestPath,
            ...dirListing
              .filter((f) => f !== `${newestId}.jsonl`)
              .slice(0, 39)
              .map((f) => `${projectDir}/${f}`),
          ];
          return { code: 0, stdout: `${ordered.join("\n")}\n`, stderr: "" };
        },
        async readdir(dir) {
          if (dir === "/Users/alice/.claude/projects") return ["-Users-alice-Projects-big-repo"];
          if (dir === projectDir) return dirListing;
          throw new Error("ENOENT");
        },
        async readTextFile(p) {
          return fakeFiles.get(p) ?? null;
        },
      },
    });

    assert.equal(execCalls.length > 0, true, "local discovery should use exec ls -1t when available");
    assert.equal(execCalls[0].opts?.on, undefined);
    assert.equal(discovered[0].resumeSessionId, newestId);
    assert.equal(discovered[0].title, "Brand new low-UUID session");
  });

  it("parses and discovers Codex rollout JSONL transcripts, skipping sub-agents and XML wrappers", async () => {
    const now = Date.parse("2026-11-27T10:00:00Z");
    const codexRoot = [
      JSON.stringify({
        timestamp: "2026-11-27T07:00:00Z",
        type: "session_meta",
        payload: {
          id: "019a0000-1111-7222-8333-444444444444",
          cwd: "/Users/alice/Projects/my-app",
          git: { branch: "fix/cache" },
        },
      }),
      JSON.stringify({
        timestamp: "2026-11-27T07:00:05Z",
        type: "response_item",
        payload: {
          type: "message",
          role: "user",
          content: [{ type: "input_text", text: "<environment_context>\n  <cwd>/Users/alice/Projects/my-app</cwd>\n</environment_context>" }],
        },
      }),
      JSON.stringify({
        timestamp: "2026-11-27T07:00:10Z",
        type: "event_msg",
        payload: {
          type: "user_message",
          message: "Eliminate duplicate cache invalidation on startup",
        },
      }),
      JSON.stringify({
        timestamp: "2026-11-27T07:15:00Z",
        type: "event_msg",
        payload: {
          type: "task_complete",
        },
      }),
    ].join("\n");

    const codexSubagent = [
      JSON.stringify({
        timestamp: "2026-11-27T07:05:00Z",
        type: "session_meta",
        payload: {
          id: "019a9999-1111-7222-8333-444444444444",
          cwd: "/Users/alice/Projects/my-app",
          parent_thread_id: "019a0000-1111-7222-8333-444444444444",
          source: "subagent",
        },
      }),
      JSON.stringify({
        timestamp: "2026-11-27T07:05:01Z",
        type: "event_msg",
        payload: { type: "user_message", message: "Internal helper subagent" },
      }),
    ].join("\n");

    const parsedRoot = parseCodexJsonl(codexRoot);
    assert.equal(parsedRoot.resumeSessionId, "019a0000-1111-7222-8333-444444444444");
    assert.equal(parsedRoot.title, "Eliminate duplicate cache invalidation on startup");
    assert.equal(parsedRoot.branch, "fix/cache");
    assert.equal(parsedRoot.updatedAt, Date.parse("2026-11-27T07:15:00Z"));
    assert.equal(parseCodexJsonl(codexSubagent), null);

    const fakeDirs = new Map([
      ["/Users/alice/.codex/sessions", ["2026"]],
      ["/Users/alice/.codex/sessions/2026", ["11"]],
      ["/Users/alice/.codex/sessions/2026/11", ["27"]],
      [
        "/Users/alice/.codex/sessions/2026/11/27",
        [
          "rollout-2026-11-27T07-00-00-019a0000.jsonl",
          "rollout-2026-11-27T07-05-00-019a9999.jsonl",
        ],
      ],
    ]);
    const fakeFiles = new Map([
      ["/Users/alice/.codex/sessions/2026/11/27/rollout-2026-11-27T07-00-00-019a0000.jsonl", codexRoot],
      ["/Users/alice/.codex/sessions/2026/11/27/rollout-2026-11-27T07-05-00-019a9999.jsonl", codexSubagent],
    ]);

    const discovered = await discoverCodexSessions({
      targetFolders: ["/Users/alice/Projects/my-app"],
      home: "/Users/alice",
      machine: null,
      now,
      host: {
        async readdir(dir) {
          if (!fakeDirs.has(dir)) throw new Error("ENOENT");
          return fakeDirs.get(dir);
        },
        async readTextFile(p) {
          return fakeFiles.get(p) ?? null;
        },
      },
    });

    assert.equal(discovered.length, 1);
    assert.equal(discovered[0].resumeSessionId, "019a0000-1111-7222-8333-444444444444");
    assert.equal(discovered[0].program, "codex");
  });

  it("deduplicates Arbor-recorded sessions against native transcripts by resumeSessionId or close timestamp/title", () => {
    const now = Date.parse("2026-11-27T10:00:00Z");
    const recorded = [
      {
        id: "tab-1",
        program: "claude",
        programName: "Claude Code",
        resumeSessionId: null,
        title: "Token refresh rotation",
        branch: "feat/oauth",
        cwd: "/Users/alice/Projects/my-app",
        updatedAt: Date.parse("2026-11-27T08:05:10Z"),
        source: "arbor",
      },
      {
        id: "tab-2",
        program: "codex",
        programName: "Codex",
        resumeSessionId: "019a0000-1111-7222-8333-444444444444",
        title: "Old title",
        branch: "fix/cache",
        cwd: "/Users/alice/Projects/my-app",
        updatedAt: Date.parse("2026-11-27T07:10:00Z"),
        source: "arbor",
      },
      {
        id: "tab-3",
        program: "pi",
        programName: "Pi",
        resumeSessionId: null,
        title: "Explore benchmarks",
        branch: "main",
        cwd: "/Users/alice/Projects/my-app",
        updatedAt: Date.parse("2026-11-27T06:00:00Z"),
        source: "arbor",
      },
    ];
    const nativeEntries = [
      {
        id: "claude:aaaa1111",
        program: "claude",
        programName: "Claude Code",
        resumeSessionId: "aaaa1111-bbbb-4ccc-8ddd-eeeeeeeeeeee",
        title: "Token refresh rotation",
        branch: "feat/oauth",
        cwd: "/Users/alice/Projects/my-app",
        updatedAt: Date.parse("2026-11-27T08:05:00Z"),
        source: "claude",
      },
      {
        id: "codex:019a0000",
        program: "codex",
        programName: "Codex",
        resumeSessionId: "019a0000-1111-7222-8333-444444444444",
        title: "Eliminate duplicate cache invalidation",
        branch: "fix/cache",
        cwd: "/Users/alice/Projects/my-app",
        updatedAt: Date.parse("2026-11-27T07:15:00Z"),
        source: "codex",
      },
    ];

    const merged = deduplicateHistory(recorded, nativeEntries, now);
    assert.equal(merged.length, 3);
    assert.equal(merged[0].program, "claude");
    assert.equal(merged[0].resumeSessionId, "aaaa1111-bbbb-4ccc-8ddd-eeeeeeeeeeee");
    assert.equal(merged[1].program, "codex");
    assert.equal(merged[1].resumeSessionId, "019a0000-1111-7222-8333-444444444444");
    assert.equal(merged[1].title, "Eliminate duplicate cache invalidation");
    assert.equal(merged[2].program, "pi");
    assert.equal(merged[2].resumeSessionId, null);
  });

  it("persists recorded sessions in history.json and supports remote { on: machine } transcript discovery while staying silent in readOnly check mode", async () => {
    const files = new Map();
    const execCalls = [];
    const readOpts = [];
    const now = Date.parse("2026-11-27T10:00:00Z");

    const remoteClaudeJsonl = JSON.stringify({
      type: "user",
      sessionId: "remote11-2222-4333-8444-555555555555",
      cwd: "/srv/api",
      gitBranch: "main",
      timestamp: "2026-11-27T09:30:00Z",
      message: { role: "user", content: "Inspect remote nginx logs" },
    });

    const host = {
      appHome: () => "/fake/herdr-home",
      async mkdir() {},
      async readTextFile(p, opts) {
        readOpts.push({ p, opts });
        if (opts?.on === "vps" && p === "/home/ops/.claude/projects/-srv-api/remote11-2222-4333-8444-555555555555.jsonl") {
          return remoteClaudeJsonl;
        }
        return files.has(p) ? files.get(p) : null;
      },
      async writeTextFile(p, text, expected) {
        const cur = files.has(p) ? files.get(p) : null;
        if (cur !== expected) throw new Error("CAS mismatch");
        files.set(p, text);
        return null;
      },
      async exec(cmd, args, opts) {
        execCalls.push({ cmd, args, opts });
        if (opts?.on === "vps" && cmd === "sh") {
          return {
            code: 0,
            stdout: "/home/ops/.claude/projects/-srv-api/remote11-2222-4333-8444-555555555555.jsonl\n",
            stderr: "",
          };
        }
        return { code: 1, stdout: "", stderr: "" };
      },
    };

    const storage = createArborStorage(host);
    const store = createSessionHistoryStore(host, storage);
    await store.load();

    store.recordLiveSessions({
      now,
      workspaces: [
        {
          key: "vps:/srv/api",
          folder: "/srv/api",
          machine: "vps",
          inlineBranch: "main",
          branchGroups: [],
          sessions: [
            {
              key: "vps/tab-1",
              isAgent: true,
              program: { key: "pi", name: "Pi", agent: true },
              title: "Deploy checks",
              lastMeaningfulTime: now - 60_000,
              splitAgents: [],
            },
          ],
        },
      ],
    });
    await storage.flush();

    const historyPath = "/fake/herdr-home/data/herdr-works/arbor/history.json";
    assert.equal(files.has(historyPath), true);

    const discovered = await store.discoverWorkspaceHistory({
      workspaceKey: "vps:/srv/api",
      folders: ["/srv/api"],
      machine: "vps",
      home: "/home/ops",
      now,
    });

    assert.equal(execCalls.some((c) => c.opts?.on === "vps"), true);
    assert.equal(readOpts.some((r) => r.opts?.on === "vps"), true);
    assert.deepEqual(
      discovered.map((e) => ({ program: e.program, resumeSessionId: e.resumeSessionId, title: e.title })),
      [
        { program: "pi", resumeSessionId: null, title: "Deploy checks" },
        {
          program: "claude",
          resumeSessionId: "remote11-2222-4333-8444-555555555555",
          title: "Inspect remote nginx logs",
        },
      ],
    );

    // Check-safe readOnly store performs zero exec/fs calls
    const checkCalls = [];
    const roStore = createSessionHistoryStore(
      {
        exec: () => {
          checkCalls.push("exec");
          return Promise.resolve({ code: 0, stdout: "", stderr: "" });
        },
        readTextFile: () => {
          checkCalls.push("read");
          return Promise.resolve(null);
        },
      },
      createArborStorage({}, { readOnly: true }),
      { readOnly: true },
    );
    const roRes = await roStore.discoverWorkspaceHistory({
      workspaceKey: "local:/tmp",
      folders: ["/tmp"],
      machine: null,
      home: "/Users/alice",
      now,
    });
    assert.deepEqual(roRes, []);
    assert.equal(checkCalls.length, 0);
  });
});

describe("ArborController — end-to-end Quick Launch, defaultAgent setting, and Session History resume", () => {
  it("dispatches folder-targeted + actions, reacts immediately to defaultAgent changes, persists/discovers Session History, and resumes on Dormant Workspaces", async () => {
    const files = new Map();
    const sharedMap = new Map();
    const runCalls = [];
    const overlayCalls = [];
    const now = Date.parse("2026-11-27T12:00:00Z");

    const claudeTranscript = [
      JSON.stringify({
        type: "user",
        sessionId: "clau1234-5678-4abc-8def-111111111111",
        cwd: "/Users/alice/Projects/api",
        gitBranch: "main",
        timestamp: "2026-11-27T11:30:00Z",
        message: { role: "user", content: "Audit rate limiter" },
      }),
      JSON.stringify({
        type: "ai-title",
        sessionId: "clau1234-5678-4abc-8def-111111111111",
        aiTitle: "Audit rate limiter",
        timestamp: "2026-11-27T11:31:00Z",
      }),
    ].join("\n");

    const fakeDirs = new Map([
      ["/Users/alice/.claude/projects", ["-Users-alice-Projects-api"]],
      [
        "/Users/alice/.claude/projects/-Users-alice-Projects-api",
        ["clau1234-5678-4abc-8def-111111111111.jsonl"],
      ],
    ]);

    const host = {
      appHome: () => "/fake/herdr-home",
      async mkdir() {},
      async readdir(dir) {
        if (!fakeDirs.has(dir)) throw new Error("ENOENT");
        return fakeDirs.get(dir);
      },
      async readTextFile(p) {
        if (p === "/Users/alice/.claude/projects/-Users-alice-Projects-api/clau1234-5678-4abc-8def-111111111111.jsonl") {
          return claudeTranscript;
        }
        return files.has(p) ? files.get(p) : null;
      },
      async writeTextFile(p, text, expected) {
        const cur = files.has(p) ? files.get(p) : null;
        if (cur !== expected) throw new Error("CAS mismatch");
        files.set(p, text);
        return null;
      },
      shared: (k) => sharedMap.get(k),
      setShared: (k, v) => sharedMap.set(k, v),
      run(cmd, args) {
        runCalls.push({ cmd, args });
      },
      openOverlay(spec) {
        overlayCalls.push(spec);
        return "ov-1";
      },
      async knownAgents() {
        return SAMPLE_AGENTS;
      },
    };

    const controller = createArborController(host);
    await controller.loadPersistence();
    await controller.refreshKnownAgents(null);

    const activeSnap = {
      home: "/Users/alice",
      now,
      spaces: [
        {
          id: "sp-api",
          index: 1,
          name: "api",
          named: false,
          folder: "/Users/alice/Projects/api",
          machine: null,
          branch: "main",
          active: true,
          status: "idle",
          tabs: [{ id: "tab-1", index: 1, name: "Pi", named: false, active: true, status: "idle", panes: 1 }],
        },
      ],
      panes: [
        {
          pane: "p-1",
          terminal: "t-1",
          tab: "tab-1",
          title: "Benchmark parser",
          cwd: "/Users/alice/Projects/api",
          status: "idle",
          program: { key: "pi", name: "Pi", agent: true },
          focused: true,
        },
      ],
      agents: [
        {
          address: "t-1",
          pane: "p-1",
          space: "sp-api",
          tab: "tab-1",
          status: "idle",
          program: { key: "pi", name: "Pi", agent: true },
          title: "Benchmark parser",
          seq: 1,
          focused: true,
        },
      ],
      terminals: [{ address: "t-1", argv: ["pi"], cwd: "/Users/alice/Projects/api" }],
      machines: [{ name: null, layout: "ready" }],
    };

    const vmActive = controller.sync(activeSnap);
    const wsActive = vmActive.machines[0].nodes[0].children[0];

    // Cmd+Click on active Workspace `+` immediately spawns primary agent (Claude Code under Auto)
    const cmdRes1 = controller.handlePlusClick({
      target: {
        kind: "workspace",
        workspaceKey: wsActive.key,
        folder: wsActive.folder,
        machine: wsActive.machine,
        name: wsActive.name,
        spaceId: wsActive.primarySpaceId,
      },
      modifiers: { platform: true },
      platform: "macos",
      snapshot: activeSnap,
    });
    assert.equal(cmdRes1.action, "primary-agent");
    assert.deepEqual(runCalls.at(-1), {
      cmd: "tab.new",
      args: {
        space: "sp-api",
        folder: "/Users/alice/Projects/api",
        argv: ["claude"],
      },
    });

    // Change defaultAgent to "codex" -> immediately updates 1/Enter and Cmd+Click behavior!
    controller.registry.updateSettings({ defaultAgent: "codex" });
    const menuAfter = controller.getQuickLaunchMenu({
      kind: "workspace",
      workspaceKey: wsActive.key,
      folder: wsActive.folder,
      machine: wsActive.machine,
      name: wsActive.name,
    });
    assert.equal(menuAfter.primaryAgent.key, "codex");
    assert.equal(menuAfter.items[0].key, "codex");
    assert.equal(menuAfter.items[0].shortcut, "1");
    assert.equal(menuAfter.items[0].enterDefault, true);

    controller.handlePlusClick({
      target: {
        kind: "workspace",
        workspaceKey: wsActive.key,
        folder: wsActive.folder,
        machine: wsActive.machine,
        name: wsActive.name,
        spaceId: wsActive.primarySpaceId,
      },
      modifiers: { control: true },
      platform: "linux",
      snapshot: activeSnap,
    });
    assert.deepEqual(runCalls.at(-1), {
      cmd: "tab.new",
      args: {
        space: "sp-api",
        folder: "/Users/alice/Projects/api",
        argv: ["codex", "--no-daemon"],
      },
    });

    // Alt+Click launches plain terminal immediately with zero popup
    const altRes = controller.handlePlusClick({
      target: {
        kind: "workspace",
        workspaceKey: wsActive.key,
        folder: wsActive.folder,
        machine: wsActive.machine,
        name: wsActive.name,
        spaceId: wsActive.primarySpaceId,
      },
      modifiers: { alt: true },
      platform: "macos",
      snapshot: activeSnap,
    });
    assert.equal(altRes.action, "terminal");
    assert.deepEqual(runCalls.at(-1), {
      cmd: "tab.new",
      args: {
        space: "sp-api",
        folder: "/Users/alice/Projects/api",
      },
    });

    // Open Worktree dialog forwards exact Herdr worktree props
    controller.openWorktreeDialog(
      { folder: wsActive.folder, machine: wsActive.machine, spaceId: wsActive.primarySpaceId },
      activeSnap,
    );
    assert.deepEqual(overlayCalls.at(-1), {
      mod: "worktree",
      kind: "dialog",
      width: 460,
      height: 280,
      props: {
        space: "sp-api",
        folder: "/Users/alice/Projects/api",
        machine: null,
        action: "new",
      },
    });

    // Close all tabs -> Workspace becomes Dormant; recorded Pi session is retained in history.json!
    const dormantSnap = {
      ...activeSnap,
      now: now + 60_000,
      spaces: [],
      panes: [],
      agents: [],
      terminals: [],
    };
    const vmDormant = controller.sync(dormantSnap);
    const wsDormant = vmDormant.machines[0].nodes[0].children[0];
    assert.equal(wsDormant.dormant, true);
    await controller.flushPersistence();

    // Discover native Claude Code transcript merged with recorded Pi session
    const recent = await controller.discoverRecentSessions({
      workspaceKey: wsDormant.key,
      folder: wsDormant.folder,
      machine: wsDormant.machine,
      home: "/Users/alice",
      now: dormantSnap.now,
    });
    assert.deepEqual(
      recent.map((e) => ({ program: e.program, resumeSessionId: e.resumeSessionId, title: e.title })),
      [
        { program: "pi", resumeSessionId: null, title: "Benchmark parser" },
        {
          program: "claude",
          resumeSessionId: "clau1234-5678-4abc-8def-111111111111",
          title: "Audit rate limiter",
        },
      ],
    );

    // Resuming Claude Code session on Dormant Workspace wakes space via space.new with --resume
    const resumedClaude = controller.resumeHistorySession({
      workspace: wsDormant,
      entry: recent[1],
      snapshot: dormantSnap,
    });
    assert.equal(resumedClaude.resumable, true);
    assert.deepEqual(runCalls.at(-1), {
      cmd: "space.new",
      args: {
        folder: "/Users/alice/Projects/api",
        machine: "",
        tab: "Audit rate limiter",
        argv: ["claude", "--resume", "clau1234-5678-4abc-8def-111111111111"],
      },
    });

    // Selecting unsupported Pi historical entry launches fresh Pi session in same Dormant Workspace
    const resumedPi = controller.resumeHistorySession({
      workspace: wsDormant,
      entry: recent[0],
      snapshot: dormantSnap,
    });
    assert.equal(resumedPi.resumable, false);
    assert.equal(resumedPi.actionLabel, "New Pi session here");
    assert.deepEqual(runCalls.at(-1), {
      cmd: "space.new",
      args: {
        folder: "/Users/alice/Projects/api",
        machine: "",
        tab: "Benchmark parser",
        argv: ["pi"],
      },
    });
  });
});
