import { describe, it } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

import {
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
const discoverClaudeSessions = async ({ host, now = Date.now(), ...opts }) =>
  pruneHistoryEntries(await claudeAdapter.discover(host, { ...opts, now }), now);
const discoverCodexSessions = async ({ host, now = Date.now(), ...opts }) =>
  pruneHistoryEntries(await codexAdapter.discover(host, { ...opts, now }), now);

const execFileAsync = promisify(execFile);

const HERDR_DEFAULT_AGENTS = [
  { key: "claude", name: "Claude Code", icon: "icons/claude.svg", tint: false, agent: true, run: ["claude"], installed: true },
  { key: "codex", name: "Codex", icon: "icons/codex.svg", tint: false, agent: true, run: ["codex", "--no-daemon"], installed: true },
];

async function runHostExec(cmd, args = [], opts = {}) {
  try {
    const { stdout, stderr } = await execFileAsync(cmd, args, {
      cwd: opts.cwd || undefined,
      env: opts.env || process.env,
      timeout: opts.timeout || 10000,
      maxBuffer: 8 * 1024 * 1024,
    });
    return { code: 0, stdout, stderr };
  } catch (err) {
    return {
      code: typeof err.code === "number" ? err.code : 1,
      stdout: err.stdout ?? "",
      stderr: err.stderr ?? String(err.message ?? err),
    };
  }
}

describe("Workspace Quick Resume History Sessions", () => {
  it("strips unsupported '--no-daemon' when building Codex CLI resume argv while preserving custom binaries", () => {
    const codexResume = buildResumeCommand({
      entry: {
        id: "codex:019a1234-5678-7abc-8def-0123456789ab",
        program: "codex",
        programName: "Codex",
        resumeSessionId: "019a1234-5678-7abc-8def-0123456789ab",
        title: "Audit sidebar tokens",
      },
      knownAgents: HERDR_DEFAULT_AGENTS,
    });
    assert.deepEqual(codexResume, {
      resumable: true,
      argv: ["codex", "resume", "019a1234-5678-7abc-8def-0123456789ab"],
      label: "Audit sidebar tokens",
      actionLabel: "Resume",
    });

    const customCodexResume = buildResumeCommand({
      entry: {
        id: "codex:019a9999-5678-7abc-8def-0123456789ab",
        program: "codex",
        programName: "Codex",
        resumeSessionId: "019a9999-5678-7abc-8def-0123456789ab",
        title: "Custom wrapper session",
      },
      knownAgents: [
        { key: "codex", name: "Codex", run: ["my-codex", "--no-daemon", "-c", "model=\"o3\""], installed: true },
      ],
    });
    assert.deepEqual(customCodexResume.argv, [
      "my-codex",
      "-c",
      "model=\"o3\"",
      "resume",
      "019a9999-5678-7abc-8def-0123456789ab",
    ]);
  });

  it("discovers >1 MiB Claude Code and Codex transcripts (when readTextFile enforces Herdr's 1 MiB cap) and matches /tmp <-> /private/tmp worktree paths", async () => {
    const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), "arbor-big-jsonl-"));
    try {
      const fakeHome = path.join(tmpRoot, "home");
      const claudeDir = path.join(
        fakeHome,
        ".claude",
        "projects",
        claudeProjectDir("/private/tmp/arbor-wt-auth"),
      );
      await fs.mkdir(claudeDir, { recursive: true });

      const now = Date.parse("2026-11-29T03:00:00Z");
      const bigPadding = "x".repeat(1_300_000); // > 1 MiB so Herdr readTextFile returns null!

      // Claude transcript > 1.3 MiB where cwd/sessionId appear on ignored attachment record + last-prompt at tail
      const claudeId = "c306e395-fd6c-41a4-b6e1-9c42c94aa131";
      const claudePath = path.join(claudeDir, `${claudeId}.jsonl`);
      const claudeContent = [
        JSON.stringify({
          type: "last-prompt",
          sessionId: claudeId,
          lastPrompt: "Initial PKCE auth setup",
          timestamp: "2026-11-28T20:00:00Z",
        }),
        JSON.stringify({
          type: "attachment",
          sessionId: claudeId,
          cwd: "/private/tmp/arbor-wt-auth",
          gitBranch: "feat/oauth-pkce",
          timestamp: "2026-11-28T20:00:01Z",
          blob: bigPadding,
        }),
        JSON.stringify({
          type: "last-prompt",
          sessionId: claudeId,
          lastPrompt: "Finish PKCE verifier edge cases",
          timestamp: "2026-11-28T22:30:00Z",
        }),
      ].join("\n");
      await fs.writeFile(claudePath, `${claudeContent}\n`, "utf8");

      // Codex transcript > 1.3 MiB
      const codexDayDir = path.join(fakeHome, ".codex", "sessions", "2026", "11", "28");
      await fs.mkdir(codexDayDir, { recursive: true });
      const codexId = "01a0f119-dae4-7f63-a055-57c364e2bf0c";
      const codexPath = path.join(codexDayDir, `rollout-2026-11-28T21-00-00-${codexId}.jsonl`);
      const codexContent = [
        JSON.stringify({
          timestamp: "2026-11-28T21:00:00Z",
          type: "session_meta",
          payload: {
            id: codexId,
            cwd: "/Users/alice/workspace/platform/web-console",
            git: { branch: "feat/dashboard" },
          },
        }),
        JSON.stringify({
          timestamp: "2026-11-28T21:00:02Z",
          type: "response_item",
          payload: {
            type: "message",
            role: "user",
            content: [{ type: "input_text", text: "Migrate billing table styles" }],
          },
        }),
        JSON.stringify({
          timestamp: "2026-11-28T21:05:00Z",
          type: "response_item",
          payload: {
            type: "message",
            role: "assistant",
            content: [{ type: "text", text: bigPadding }],
          },
        }),
        JSON.stringify({
          timestamp: "2026-11-28T21:15:00Z",
          type: "event_msg",
          payload: { type: "task_complete", completed_at: "2026-11-28T21:15:00Z" },
        }),
      ].join("\n");
      await fs.writeFile(codexPath, `${codexContent}\n`, "utf8");

      // Host enforces Herdr's strict 1 MiB readTextFile ceiling!
      const host = {
        readdir: (dir) => fs.readdir(dir),
        async readTextFile(filePath) {
          const st = await fs.stat(filePath);
          if (st.size > 1024 * 1024) {
            throw new Error("file exceeds 1 MiB limit");
          }
          return fs.readFile(filePath, "utf8");
        },
        exec: (cmd, args, opts) => runHostExec(cmd, args, { ...opts, env: { ...process.env, HOME: fakeHome } }),
      };

      // Querying with symlinked `/tmp/arbor-wt-auth` MUST match `/private/tmp/arbor-wt-auth`!
      const claudeFound = await discoverClaudeSessions({
        targetFolders: ["/tmp/arbor-wt-auth"],
        home: fakeHome,
        host,
        now,
      });
      assert.equal(claudeFound.length, 1);
      assert.equal(claudeFound[0].resumeSessionId, claudeId);
      assert.equal(claudeFound[0].title, "Finish PKCE verifier edge cases");
      assert.equal(claudeFound[0].branch, "feat/oauth-pkce");

      const codexFound = await discoverCodexSessions({
        targetFolders: ["/Users/alice/workspace/platform/web-console"],
        home: fakeHome,
        host,
        now,
      });
      assert.equal(codexFound.length, 1);
      assert.equal(codexFound[0].resumeSessionId, codexId);
      assert.equal(codexFound[0].title, "Migrate billing table styles");
      assert.equal(codexFound[0].branch, "feat/dashboard");

      // Also verify end-to-end python3 fast-scanner path directly (with sh/readdir/readTextFile disabled so fallback cannot mask Python errors!)
      const pythonOnlyCalls = [];
      const pythonOnlyHost = {
        exec: (cmd, args, opts) => {
          pythonOnlyCalls.push(cmd);
          assert.equal(cmd, "python3", "fast scanner must complete in a single python3 subprocess without sh fallback");
          return runHostExec(cmd, args, { ...opts, env: { ...process.env, HOME: fakeHome } });
        },
      };
      const fastStore = createSessionHistoryStore(pythonOnlyHost, null);
      const fastCombined = await fastStore.discoverWorkspaceHistory({
        workspaceKey: "local:/Users/alice/workspace/platform/api-gateway",
        folders: ["/tmp/arbor-wt-auth", "/Users/alice/workspace/platform/web-console"],
        home: fakeHome,
        now,
      });
      assert.deepEqual(pythonOnlyCalls, ["python3"]);
      assert.equal(fastCombined.length, 2);
      assert.deepEqual(
        fastCombined.map((e) => e.resumeSessionId).sort(),
        [claudeId, codexId].sort(),
      );
    } finally {
      await fs.rm(tmpRoot, { recursive: true, force: true });
    }
  });

  it("parseClaudeJsonl extracts sessionId, cwd, and gitBranch even when cwd only appears on attachment/system records", () => {
    const parsed = parseClaudeJsonl(
      [
        JSON.stringify({
          type: "last-prompt",
          sessionId: "8de3087f-3ffb-4a75-b550-19d1204067ee",
          lastPrompt: "Fix websocket reconnect backoff",
          timestamp: "2026-11-28T10:00:00Z",
        }),
        JSON.stringify({
          type: "attachment",
          sessionId: "8de3087f-3ffb-4a75-b550-19d1204067ee",
          cwd: "/Users/alice/Projects/api",
          gitBranch: "main",
          timestamp: "2026-11-28T10:05:00Z",
        }),
      ].join("\n"),
    );
    assert.ok(parsed);
    assert.equal(parsed.resumeSessionId, "8de3087f-3ffb-4a75-b550-19d1204067ee");
    assert.equal(parsed.cwd, "/Users/alice/Projects/api");
    assert.equal(parsed.branch, "main");
    assert.equal(parsed.title, "Fix websocket reconnect backoff");
  });

  it("prevents 20x duplicate unresumable history entries across load(), hides currently-live unresumable sessions from Recent Sessions, and persists discovered resumeSessionId", async () => {
    const files = new Map();
    const shared = new Map();
    const historyPath = "/fake/herdr/data/herdr-works/arbor/history.json";

    const duplicateEntry = {
      id: "t25",
      program: "claude",
      programName: "Claude Code",
      resumeSessionId: null,
      title: "Add PKCE verifier",
      branch: "feat/oauth-pkce",
      cwd: "/tmp/arbor-wt-auth",
      updatedAt: Date.parse("2026-11-28T22:00:00Z"),
      source: "arbor",
    };
    files.set(
      historyPath,
      JSON.stringify({
        version: 1,
        workspaces: {
          "local:/Users/alice/Projects/api": Array.from({ length: 12 }, () => ({ ...duplicateEntry })),
        },
      }),
    );
    shared.set("herdr-works.arbor.history", {
      version: 1,
      workspaces: {
        "local:/Users/alice/Projects/api": Array.from({ length: 12 }, () => ({ ...duplicateEntry })),
      },
    });

    const claudeUuid = "5ab984aa-2e9b-4222-a4d7-ff039f32dc84";
    const claudeDir = `/Users/alice/.claude/projects/${claudeProjectDir("/Users/alice/Projects/api")}`;
    files.set(
      `${claudeDir}/${claudeUuid}.jsonl`,
      JSON.stringify({
        type: "user",
        sessionId: claudeUuid,
        cwd: "/Users/alice/Projects/api",
        gitBranch: "main",
        timestamp: "2026-11-28T21:00:00Z",
        message: { role: "user", content: "Refactor token validator" },
      }),
    );

    const host = {
      appHome: () => "/fake/herdr",
      mkdir: async () => {},
      readdir: async (dir) => (dir === claudeDir ? [`${claudeUuid}.jsonl`] : []),
      readTextFile: async (p) => files.get(p) ?? null,
      writeTextFile: async (p, text) => {
        files.set(p, text);
        return null;
      },
      shared: (k) => shared.get(k),
      setShared: (k, v) => shared.set(k, v),
    };

    const deduped = deduplicateHistory(
      Array.from({ length: 10 }, () => ({ ...duplicateEntry })),
      [],
      Date.parse("2026-11-29T00:00:00Z"),
    );
    assert.equal(deduped.length, 1, "deduplicateHistory must collapse repeated non-resumable entries with same id");

    const storage = createArborStorage(host);
    const store = createSessionHistoryStore(host, storage);
    const loadedDoc = await store.load(Date.parse("2026-11-29T00:00:00Z"));
    assert.equal(loadedDoc.workspaces["local:/Users/alice/Projects/api"].length, 1);

    // Controller hides currently-live terminal `t25` (with resumeSessionId: null) from Recent Sessions
    const ctrl = createArborController(host);
    await ctrl.loadPersistence(Date.parse("2026-11-29T00:00:00Z"));
    const liveSnap = {
      now: Date.parse("2026-11-29T00:00:00Z"),
      terminals: [{ address: "t25", state: "live", cwd: "/tmp/arbor-wt-auth" }],
    };
    const recentWhileLive = ctrl.getRecentSessions(
      "local:/Users/alice/Projects/api",
      liveSnap.now,
      liveSnap,
    );
    assert.equal(
      recentWhileLive.some((e) => e.id === "t25" && !e.resumeSessionId),
      false,
      "Currently live session without resumeSessionId must not appear in Recent Sessions as a broken fresh-launch row",
    );

    // Once discovery runs, native resumable session is persisted into shared history so a fresh overlay sees it immediately!
    const discovered = await ctrl.discoverRecentSessions({
      workspaceKey: "local:/Users/alice/Projects/api",
      folder: "/Users/alice/Projects/api",
      home: "/Users/alice",
      now: liveSnap.now,
    });
    assert.equal(discovered.some((e) => e.resumeSessionId === claudeUuid), true);

    const freshOverlayCtrl = createArborController(host);
    const immediateOverlayRecent = freshOverlayCtrl.getRecentSessions(
      "local:/Users/alice/Projects/api",
      liveSnap.now,
      liveSnap,
    );
    assert.equal(
      immediateOverlayRecent.some((e) => e.resumeSessionId === claudeUuid),
      true,
      "Fresh overlay controller must see persisted resumeSessionId on frame 1 without waiting for re-scan",
    );
  });

  it("resumeHistorySessionAsync resolves native resumeSessionId before launching when clicked while discovery is still in flight", async () => {
    const claudeUuid = "99998888-7777-4666-8555-444433332222";
    const claudeDir = `/Users/alice/.claude/projects/${claudeProjectDir("/Users/alice/Projects/api")}`;
    const runCalls = [];
    const shared = new Map();
    shared.set("herdr-works.arbor.knownAgents", { "": HERDR_DEFAULT_AGENTS });

    const host = {
      appHome: () => "/fake/herdr",
      mkdir: async () => {},
      readdir: async (dir) => (dir === claudeDir ? [`${claudeUuid}.jsonl`] : []),
      readTextFile: async (p) =>
        p === `${claudeDir}/${claudeUuid}.jsonl`
          ? JSON.stringify({
              type: "user",
              sessionId: claudeUuid,
              cwd: "/Users/alice/Projects/api",
              gitBranch: "main",
              timestamp: "2026-11-28T23:00:00Z",
              message: { role: "user", content: "Fix rate limiter race" },
            })
          : null,
      writeTextFile: async () => null,
      shared: (k) => shared.get(k),
      setShared: (k, v) => shared.set(k, v),
      run: (cmd, args) => runCalls.push({ cmd, args }),
    };

    const ctrl = createArborController(host);
    const unenrichedEntry = {
      id: "closed-tab-1",
      program: "claude",
      programName: "Claude Code",
      resumeSessionId: null,
      title: "Fix rate limiter race",
      cwd: "/Users/alice/Projects/api",
      updatedAt: Date.parse("2026-11-28T23:00:10Z"),
      source: "arbor",
    };

    const res = await ctrl.resumeHistorySessionAsync({
      workspace: {
        key: "local:/Users/alice/Projects/api",
        name: "api",
        folder: "/Users/alice/Projects/api",
        machine: null,
        primarySpaceId: null,
      },
      entry: unenrichedEntry,
      snapshot: {
        home: "/Users/alice",
        now: Date.parse("2026-11-28T23:05:00Z"),
        spaces: [],
        panes: [],
      },
      agents: HERDR_DEFAULT_AGENTS,
      home: "/Users/alice",
    });

    assert.equal(res.resumable, true);
    assert.deepEqual(runCalls.at(-1), {
      cmd: "space.new",
      args: {
        folder: "/Users/alice/Projects/api",
        machine: "",
        tab: "Fix rate limiter race",
        argv: ["claude", "--resume", claudeUuid],
      },
    });
  });
});

describe("Archive Workspace with Live Sessions, Terminals, Subdirectories, and Symlinked Worktrees", () => {
  it("archives an active Workspace with live sessions/terminals without 1-frame bounce-back and closes its Herdr spaces cleanly", async () => {
    const shared = new Map();
    const runCalls = [];
    const makeHost = (withGit, runSink = runCalls) => ({
      appHome: () => "/fake/herdr",
      mkdir: async () => {},
      readTextFile: async () => null,
      writeTextFile: async () => null,
      shared: (k) => shared.get(k),
      setShared: (k, v) => shared.set(k, v),
      run: (cmd, args) => runSink.push({ cmd, args }),
      async exec(_cmd, args, opts) {
        if (!withGit) return { code: 128, stdout: "", stderr: "no git in overlay" };
        if (opts?.cwd === "/tmp/arbor-wt-auth") {
          if (args.includes("--show-toplevel")) {
            return {
              code: 0,
              stdout: "/private/tmp/arbor-wt-auth\n\n/Users/alice/workspace/api-gateway/.git\n/Users/alice/workspace/api-gateway/.git/worktrees/arbor-wt-auth\n",
              stderr: "",
            };
          }
          return { code: 0, stdout: "feat/oauth-pkce\n", stderr: "" };
        }
        if (opts?.cwd === "/Users/alice/workspace/api-gateway/src") {
          if (args.includes("--show-toplevel")) {
            return {
              code: 0,
              stdout: "/Users/alice/workspace/api-gateway\n../\n/Users/alice/workspace/api-gateway/.git\n/Users/alice/workspace/api-gateway/.git\n",
              stderr: "",
            };
          }
          return { code: 0, stdout: "main\n", stderr: "" };
        }
        return { code: 128, stdout: "", stderr: "" };
      },
    });

    const mainCtrl = createArborController(makeHost(true));
    await mainCtrl.loadPersistence();

    const snapLive = {
      home: "/Users/alice",
      now: 1_000_000,
      spaces: [
        {
          id: "sp-gw",
          name: "api-gateway",
          folder: "~/workspace/api-gateway",
          machine: null,
          active: false,
          tabs: [{ id: "tb-gw", name: "cargo test", active: true }],
        },
        {
          id: "sp-wt",
          name: "arbor-wt-auth",
          folder: "/tmp/arbor-wt-auth",
          machine: null,
          active: true,
          tabs: [{ id: "tb-wt", name: "Add PKCE verifier", active: true }],
        },
        {
          id: "sp-notes",
          name: "notes",
          folder: "~/workspace/notes",
          machine: null,
          active: false,
          tabs: [{ id: "tb-notes", name: "scratch", active: true }],
        },
      ],
      panes: [
        {
          pane: "p-gw",
          tab: "tb-gw",
          terminal: "t-gw",
          cwd: "/Users/alice/workspace/api-gateway/src",
          branch: "main",
          program: { key: "zsh", name: "zsh", shell: true },
        },
        {
          pane: "p-wt",
          tab: "tb-wt",
          terminal: "t-wt",
          cwd: "/tmp/arbor-wt-auth",
          branch: "feat/oauth-pkce",
          program: { key: "claude", name: "Claude Code", agent: true },
        },
        {
          pane: "p-notes",
          tab: "tb-notes",
          terminal: "t-notes",
          cwd: "/Users/alice/workspace/notes",
          branch: null,
          program: { key: "zsh", name: "zsh", shell: true },
        },
      ],
      agents: [],
      terminals: [],
      machines: [{ name: null, layout: "ready" }],
    };

    await mainCtrl.refreshGit(snapLive);
    const vmBefore = mainCtrl.sync(snapLive);
    const wsApi = vmBefore.machines[0].nodes[0].children.find((w) => w.name === "api-gateway");
    assert.ok(wsApi);
    assert.deepEqual(wsApi.spaceIds.sort(), ["sp-gw", "sp-wt"]);

    // Right-click menu overlay controller (no gitResolver!) archives api-gateway
    const overlayRunCalls = [];
    const overlayCtrl = createArborController(makeHost(false, overlayRunCalls));
    const archived = overlayCtrl.archiveWorkspace(wsApi.key, snapLive, {
      spaceIds: wsApi.spaceIds,
      closeSpaces: true,
    });
    assert.equal(archived, true);

    // 1. Live Herdr spaces belonging to api-gateway (both main subdir space and symlinked worktree space) are closed cleanly!
    assert.deepEqual(
      overlayRunCalls,
      [
        { cmd: "space.close", args: { id: "sp-gw", confirmed: true } },
        { cmd: "space.close", args: { id: "sp-wt", confirmed: true } },
      ],
    );

    // 2. Even on the intermediate frame BEFORE Herdr finishes closing sp-gw/sp-wt, main sidebar does NOT flash api-gateway back!
    const vmDuringClose = mainCtrl.sync({ ...snapLive, now: 1_000_016 });
    const namesDuringClose = vmDuringClose.machines[0].nodes.flatMap((n) =>
      n.kind === "workspace" ? [n.name] : n.children.map((c) => c.name),
    );
    assert.deepEqual(namesDuringClose, ["notes"]);

    // 3. Once Herdr closes sp-gw & sp-wt, api-gateway remains archived (recoverable in Settings or by opening a new space)
    const snapAfterClose = {
      ...snapLive,
      now: 1_000_100,
      spaces: [snapLive.spaces[2]],
      panes: [snapLive.panes[2]],
    };
    const vmAfterClose = mainCtrl.sync(snapAfterClose);
    const namesAfterClose = vmAfterClose.machines[0].nodes.flatMap((n) =>
      n.kind === "workspace" ? [n.name] : n.children.map((c) => c.name),
    );
    assert.deepEqual(namesAfterClose, ["notes"]);
    assert.deepEqual(
      vmAfterClose.archivedWorkspaces.map((w) => w.name),
      ["api-gateway"],
    );

    // 4. Re-creating / opening a new space in api-gateway auto-unarchives it back to active!
    const snapReopened = {
      ...snapAfterClose,
      now: 1_000_500,
      spaces: [
        ...snapAfterClose.spaces,
        {
          id: "sp-gw-new",
          name: "api-gateway",
          folder: "/Users/alice/workspace/api-gateway",
          machine: null,
          active: true,
          tabs: [{ id: "tb-new", name: "1", active: true }],
        },
      ],
    };
    const vmReopened = mainCtrl.sync(snapReopened);
    const namesReopened = vmReopened.machines[0].nodes[0].children.map((w) => ({
      name: w.name,
      lifecycle: w.lifecycle,
    }));
    assert.deepEqual(namesReopened, [
      { name: "api-gateway", lifecycle: "active" },
      { name: "notes", lifecycle: "active" },
    ]);
  });

  it("closes only the archived Workspace's tabs via tab.close when a Herdr space shares tabs with another Workspace", async () => {
    const shared = new Map();
    const runCalls = [];
    const ctrl = createArborController({
      appHome: () => "/fake/herdr",
      mkdir: async () => {},
      readTextFile: async () => null,
      writeTextFile: async () => null,
      shared: (k) => shared.get(k),
      setShared: (k, v) => shared.set(k, v),
      run: (cmd, args) => runCalls.push({ cmd, args }),
    });
    await ctrl.loadPersistence();

    const snapShared = {
      home: "/Users/alice",
      now: 2_000_000,
      spaces: [
        {
          id: "sp-shared",
          name: "alpha",
          folder: "/Users/alice/Projects/alpha",
          machine: null,
          active: true,
          tabs: [
            { id: "tb-alpha", name: "alpha work", active: true },
            { id: "tb-beta", name: "beta work", active: false },
          ],
        },
      ],
      panes: [
        { pane: "p-a", tab: "tb-alpha", terminal: "t-a", cwd: "/Users/alice/Projects/alpha", program: { key: "zsh", name: "zsh", shell: true } },
        { pane: "p-b", tab: "tb-beta", terminal: "t-b", cwd: "/Users/alice/Projects/beta", program: { key: "zsh", name: "zsh", shell: true } },
      ],
      agents: [],
      terminals: [],
      machines: [{ name: null, layout: "ready" }],
    };

    ctrl.sync(snapShared);
    ctrl.archiveWorkspace("local:/Users/alice/Projects/alpha", snapShared);

    assert.deepEqual(runCalls, [
      { cmd: "tab.close", args: { id: "tb-alpha", confirmed: true } },
    ]);
  });
});
