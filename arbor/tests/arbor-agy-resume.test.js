import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

import {
  normalizeProgramKey,
  defaultProgramDisplayName,
  supportsCliResume,
  buildResumeCommand,
  deduplicateHistory,
  createSessionHistoryStore,
} from "../mods/arbor-sidebar/core/session-history.js";
import { agentTranscriptAdapter } from "../mods/arbor-sidebar/core/agent-transcripts.js";
import { createArborController } from "../mods/arbor-sidebar/core/controller.js";

const execFileAsync = promisify(execFile);
const agy = agentTranscriptAdapter("antigravity");
const extractResumeIdFromArgv = (argv) => agy.argvConversationId(argv);
const parseAntigravityHistoryJsonl = (text, targetFolders, now) => agy.historyEntries(text, { targetFolders, now });
const discoverAntigravitySessions = ({ host, ...opts }) => agy.discover(host, opts);

const SAMPLE_AGENTS = [
  { key: "claude", name: "Claude Code", run: ["claude"], installed: true },
  { key: "codex", name: "Codex", run: ["codex", "--no-daemon"], installed: true },
  { key: "antigravity", name: "Antigravity", run: ["agy"], installed: true },
];

describe("Antigravity (agy) Session History & CLI Resume", () => {
  it("normalizes antigravity/agy program keys, extracts --conversation/-r/--resume IDs, and builds `agy --resume <id>`", () => {
    assert.equal(normalizeProgramKey("antigravity"), "antigravity");
    assert.equal(normalizeProgramKey("agy"), "antigravity");
    assert.equal(normalizeProgramKey({ key: "antigravity", name: "Antigravity" }), "antigravity");
    assert.equal(defaultProgramDisplayName("antigravity"), "Antigravity");
    assert.equal(supportsCliResume("antigravity"), true);
    assert.equal(supportsCliResume("agy"), true);

    assert.equal(
      extractResumeIdFromArgv(["agy", "--resume", "395bfd8d-4406-48dd-87dd-8f40100f4667"]),
      "395bfd8d-4406-48dd-87dd-8f40100f4667",
    );
    assert.equal(
      extractResumeIdFromArgv(["agy", "--conversation", "aaaa1111-2222-4333-8444-555555555555"]),
      "aaaa1111-2222-4333-8444-555555555555",
    );
    assert.equal(
      extractResumeIdFromArgv(["agy", "--conversation=bbbb1111-2222-4333-8444-555555555555"]),
      "bbbb1111-2222-4333-8444-555555555555",
    );
    assert.equal(
      extractResumeIdFromArgv(["agy", "-r", "cccc1111-2222-4333-8444-555555555555"]),
      "cccc1111-2222-4333-8444-555555555555",
    );

    const agyResume = buildResumeCommand({
      entry: {
        id: "antigravity:395bfd8d-4406-48dd-87dd-8f40100f4667",
        program: "antigravity",
        programName: "Antigravity",
        resumeSessionId: "395bfd8d-4406-48dd-87dd-8f40100f4667",
        title: "Fix sidebar popup sizing",
      },
      knownAgents: SAMPLE_AGENTS,
    });
    assert.deepEqual(agyResume, {
      resumable: true,
      argv: ["agy", "--resume", "395bfd8d-4406-48dd-87dd-8f40100f4667"],
      label: "Fix sidebar popup sizing",
      actionLabel: "Resume",
    });

    // Even when knownAgents has not populated yet, antigravity defaults to `agy` binary rather than `antigravity`
    const coldAgentResume = buildResumeCommand({
      entry: {
        id: "antigravity:395bfd8d-4406-48dd-87dd-8f40100f4667",
        program: "antigravity",
        resumeSessionId: "395bfd8d-4406-48dd-87dd-8f40100f4667",
        title: "Cold cache resume",
      },
      knownAgents: [],
    });
    assert.deepEqual(coldAgentResume.argv, ["agy", "--resume", "395bfd8d-4406-48dd-87dd-8f40100f4667"]);
  });

  it("discovers Antigravity conversations from conversation_summaries.db + history.jsonl (filtering subagents and decoding file:// URIs) via Python fast scanner", async () => {
    const tmpHome = await fs.mkdtemp(path.join(os.tmpdir(), "arbor-agy-py-"));
    try {
      const agyDir = path.join(tmpHome, ".gemini", "antigravity-cli");
      const annDir = path.join(agyDir, "annotations");
      await fs.mkdir(annDir, { recursive: true });
      const dbPath = path.join(agyDir, "conversation_summaries.db");

      const workspaceFolder = "/Users/alice/Projects/my app";
      const workspaceUri = "file:///Users/alice/Projects/my%20app";
      const now = Date.parse("2026-11-29T04:40:00Z");

      // Populate SQLite conversation_summaries with nanosecond ISO timestamp + subagent row + unrelated repo row
      await execFileAsync("python3", [
        "-c",
        `
import sqlite3, sys
conn = sqlite3.connect(sys.argv[1])
conn.execute("""
CREATE TABLE conversation_summaries (
  conversation_id TEXT PRIMARY KEY,
  title TEXT,
  preview TEXT,
  step_count INTEGER,
  last_modified_time TEXT,
  workspace_uris TEXT,
  parent_conversation_id TEXT,
  nesting_depth INTEGER
)
""")
conn.executemany(
  "INSERT INTO conversation_summaries VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
  [
    ("11111111-2222-4333-8444-aaaaaaaaaaaa", "Implement Arbor Focus Dock", "First prompt", 42, "2026-11-29 04:34:53.506423215+00:00", '[ "' + sys.argv[2] + '" ]', "", 0),
    ("22222222-2222-4333-8444-bbbbbbbbbbbb", "Subagent worker", "Subtask", 8, "2026-11-29 04:35:00.000000000+00:00", '[ "' + sys.argv[2] + '" ]', "11111111-2222-4333-8444-aaaaaaaaaaaa", 1),
    ("33333333-2222-4333-8444-cccccccccccc", "Other repo task", "Other", 10, "2026-11-29 04:36:00+00:00", '["file:///Users/alice/Projects/other"]', "", 0),
  ]
)
conn.commit()
conn.close()
`,
        dbPath,
        workspaceUri,
      ]);

      // Also write a history.jsonl conversation not yet in SQLite
      const historyJsonl = [
        JSON.stringify({
          display: "Add Antigravity --resume support",
          timestamp: now - 30_000,
          workspace: workspaceFolder,
          conversationId: "44444444-2222-4333-8444-dddddddddddd",
        }),
      ].join("\n");
      await fs.writeFile(path.join(agyDir, "history.jsonl"), historyJsonl, "utf8");

      const sharedMap = new Map();
      const host = {
        shared: (k) => sharedMap.get(k),
        setShared: (k, v) => sharedMap.set(k, v),
        exec: async (cmd, args) => {
          assert.equal(cmd, "python3");
          try {
            const { stdout, stderr } = await execFileAsync(cmd, args, {
              timeout: 5000,
              env: { ...process.env, HOME: tmpHome, ANTIGRAVITY_APP_DATA_DIR: agyDir },
            });
            return { code: 0, stdout, stderr };
          } catch (err) {
            return { code: err.code ?? 1, stdout: err.stdout ?? "", stderr: err.stderr ?? String(err) };
          }
        },
      };

      const store = createSessionHistoryStore(host, null);
      const entries = await store.discoverWorkspaceHistory({
        workspaceKey: `local:${workspaceFolder}`,
        folders: [workspaceFolder],
        home: tmpHome,
        now,
      });

      assert.equal(entries.length, 2);
      const byId = new Map(entries.map((e) => [e.resumeSessionId, e]));
      assert.equal(byId.has("22222222-2222-4333-8444-bbbbbbbbbbbb"), false, "subagent must be excluded");
      assert.equal(byId.has("33333333-2222-4333-8444-cccccccccccc"), false, "other workspace must be excluded");

      const sqlEntry = byId.get("11111111-2222-4333-8444-aaaaaaaaaaaa");
      assert.ok(sqlEntry);
      assert.equal(sqlEntry.program, "antigravity");
      assert.equal(sqlEntry.programName, "Antigravity");
      assert.equal(sqlEntry.title, "Implement Arbor Focus Dock");
      assert.equal(sqlEntry.cwd, workspaceFolder);
      assert.ok(sqlEntry.updatedAt > Date.parse("2026-11-29T04:34:53Z"));

      const histEntry = byId.get("44444444-2222-4333-8444-dddddddddddd");
      assert.ok(histEntry);
      assert.equal(histEntry.title, "Add Antigravity --resume support");
    } finally {
      await fs.rm(tmpHome, { recursive: true, force: true });
    }
  });

  it("hydrates Arbor-recorded Antigravity entries (with resumeSessionId: null) into resumable sessions and executes `agy --resume <id>` on click", async () => {
    const tmpHome = await fs.mkdtemp(path.join(os.tmpdir(), "arbor-agy-click-"));
    try {
      const agyDir = path.join(tmpHome, ".gemini", "antigravity-cli");
      await fs.mkdir(agyDir, { recursive: true });
      const repoFolder = "/Users/alice/Projects/herdr-kit";
      const convId = "99999999-8888-4777-8666-555555555555";
      const now = Date.parse("2026-11-29T04:45:00Z");

      // Write history.jsonl for JS fallback (when python3 is absent)
      const jsonl = JSON.stringify({
        display: "Polish topbar hover card",
        timestamp: now - 600_000, // 10 minutes earlier than tab close!
        workspace: repoFolder,
        conversationId: convId,
      });
      await fs.writeFile(path.join(agyDir, "history.jsonl"), jsonl, "utf8");

      const parsed = parseAntigravityHistoryJsonl(jsonl, [repoFolder], now);
      assert.equal(parsed.length, 1);
      assert.equal(parsed[0].resumeSessionId, convId);

      // Arbor recorded an Antigravity entry while live (no --resume in argv, closed 10 min after last prompt)
      const recorded = [
        {
          id: "t-agy-1",
          program: "antigravity",
          programName: "Antigravity",
          resumeSessionId: null,
          title: "Polish topbar hover card",
          cwd: repoFolder,
          updatedAt: now - 10_000,
          source: "arbor",
        },
      ];
      const merged = deduplicateHistory(recorded, parsed, now);
      assert.equal(merged.length, 1);
      assert.equal(merged[0].resumeSessionId, convId);

      // Controller end-to-end: clicking an unhydrated Antigravity entry resolves its conversationId and runs `agy --resume`
      const runCalls = [];
      const sharedState = new Map([
        [
          "herdr-works.arbor.history",
          {
            version: 1,
            workspaces: {
              [`local:${repoFolder}`]: recorded,
            },
          },
        ],
      ]);
      const controller = createArborController({
        shared: (k) => sharedState.get(k),
        setShared: (k, v) => sharedState.set(k, v),
        readTextFile: async (p) => fs.readFile(p, "utf8"),
        exec: async () => ({ code: 1, stdout: "", stderr: "no python" }),
        run: (cmd, args) => runCalls.push({ cmd, args }),
      });

      const fallbackFound = await discoverAntigravitySessions({
        targetFolders: [repoFolder],
        home: tmpHome,
        host: { readTextFile: async (p) => fs.readFile(p, "utf8") },
        now,
      });
      assert.equal(fallbackFound.length, 1);

      const res = await controller.resumeHistorySessionAsync({
        workspace: {
          key: `local:${repoFolder}`,
          name: "herdr-kit",
          folder: repoFolder,
          machine: null,
          primarySpaceId: "sp-1",
        },
        entry: recorded[0],
        snapshot: {
          home: tmpHome,
          now,
          spaces: [{ id: "sp-1", folder: repoFolder, machine: null, tabs: [] }],
        },
        agents: SAMPLE_AGENTS,
        home: tmpHome,
      });

      assert.equal(res.resumable, true);
      assert.deepEqual(res.argv, ["agy", "--resume", convId]);
      assert.equal(runCalls.length, 1);
      assert.deepEqual(runCalls[0], {
        cmd: "tab.new",
        args: {
          space: "sp-1",
          folder: repoFolder,
          argv: ["agy", "--resume", convId],
          name: "Polish topbar hover card",
        },
      });
    } finally {
      await fs.rm(tmpHome, { recursive: true, force: true });
    }
  });
});
