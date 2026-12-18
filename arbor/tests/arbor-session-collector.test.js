import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import {
  SESSION_TAIL_BYTES,
  SESSION_PROC_POLL_MS,
  SESSION_ELAPSED_TICK_MS,
  UNBOUND_RETRY_MS,
  parsePsCpuRssOutput,
  buildWindowsProcPsCommand,
  parseWindowsProcOutput,
  normalizeProgramKey,
  isTurnTimeTickNeeded,
} from "../mods/arbor-pane/core/session-collector.js";
import {
  AGENT_PROGRAM_KEYS,
  agentTranscriptAdapter,
} from "../mods/arbor-pane/core/agent-transcripts.js";
import { DEFAULT_CANOPY_SETTINGS } from "../mods/arbor-pane/core/canopy-schema.js";
import { acquireTelemetryHub } from "../mods/arbor-pane/core/telemetry-hub.js";
import { projectPaneHeaderRow, projectStatusBarRow } from "../mods/arbor-pane/core/telemetry-row.js";
import { attachProbes, createFakeScheduler } from "./support/canopy-probes.js";

const SESSION_PROBES = ["session", "session-proc", "session-clock"];
const readClaudeTelemetry = agentTranscriptAdapter("claude").readTelemetry;
const readAgyTelemetry = agentTranscriptAdapter("antigravity").readTelemetry;

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ARBOR_DIR = path.resolve(__dirname, "..");

describe("Session Collector — Model metadata & Claude Code 256 KiB JSONL tail parser", () => {
  it("formats Claude and Gemini model identifiers, extracts effort suffixes, and resolves context limits & pricing", () => {
    const claudeTurn = (model, usage) =>
      readClaudeTelemetry(JSON.stringify({ type: "assistant", message: { id: "m1", model, usage } }));
    const agyStep = (model, tokens) =>
      readAgyTelemetry(JSON.stringify({ type: "PLANNER_RESPONSE", step_index: 1, model, ...tokens }));
    const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} != ${expected}`);

    // Opus 4.6: 200k context, $5 in / $25 out / $0.50 cache read per 1M.
    const opus = claudeTurn("claude-opus-4-6", { input_tokens: 100_000, output_tokens: 10_000, cache_read_input_tokens: 20_000 });
    assert.equal(opus.model, "Opus 4.6");
    assert.equal(opus.effort, null);
    assert.equal(opus.contextPct, 60);
    near(opus.costUsd, 0.76);

    // Provider prefix, date suffix and a [1m] marker: Sonnet 4.5 at a 1M context, $3 / $15.
    const sonnet = claudeTurn("anthropic/claude-sonnet-4-5-20250929[1m]", { input_tokens: 100_000, output_tokens: 10_000 });
    assert.equal(sonnet.model, "Sonnet 4.5");
    assert.equal(sonnet.contextPct, 10);
    near(sonnet.costUsd, 0.45);

    // Gemini: 1M context; effort comes from the model suffix.
    const neon = agyStep("gemini-4-neon-high", { input_tokens: 100_000, output_tokens: 10_000 });
    assert.equal(neon.model, "Gemini 4 Neon");
    assert.equal(neon.effort, "high");
    assert.equal(neon.contextPct, 10);
    near(neon.costUsd, 0.225);

    const flash = agyStep("gemini-2.5-flash-low", { input_tokens: 100_000, output_tokens: 10_000 });
    assert.equal(flash.model, "Gemini 2.5 Flash");
    assert.equal(flash.effort, "low");
    near(flash.costUsd, 0.021);

    // Unknown models keep their bare name and effort, with no cost estimate.
    const unknown = claudeTurn("custom-vendor/local-model-xhigh", { input_tokens: 100_000, output_tokens: 10 });
    assert.equal(unknown.model, "local-model");
    assert.equal(unknown.effort, "xhigh");
    assert.equal(unknown.contextPct, 50);
    assert.equal(unknown.costUsd, null);

    // Program key normalization falls back to program.name and OSC app when program.key is generic ("agent"/"program")
    assert.equal(normalizeProgramKey({ key: "agent", name: "Claude Code", shell: false }), "claude");
    assert.equal(normalizeProgramKey({ key: "program", name: "python3", shell: false }, "claude-code"), "claude");
    assert.equal(normalizeProgramKey({ key: "agent", name: "Antigravity", shell: false }), "antigravity");
  });

  it("parses Claude Code JSONL tail with truncated first line, deduplicates message.id, skips sidechains, and computes context % and cost", () => {
    assert.equal(SESSION_TAIL_BYTES, 262_144);

    const fixture = [
      'truncated-leading-fragment","input_tokens":999999}',
      JSON.stringify({ type: "user", message: { role: "user", content: "Implement PKCE" } }),
      // Streaming partial chunk for msg_01 (should be superseded by final chunk with same message.id)
      JSON.stringify({
        type: "assistant",
        effort: "high",
        message: {
          id: "msg_01",
          model: "claude-opus-4-6",
          usage: {
            input_tokens: 1_000,
            output_tokens: 100,
            cache_read_input_tokens: 50_000,
            cache_creation_input_tokens: 5_000,
          },
        },
      }),
      // Final chunk for msg_01
      JSON.stringify({
        type: "assistant",
        effort: "high",
        message: {
          id: "msg_01",
          model: "claude-opus-4-6",
          usage: {
            input_tokens: 1_000,
            output_tokens: 1_200,
            cache_read_input_tokens: 50_000,
            cache_creation_input_tokens: 5_000,
          },
        },
      }),
      // Sidechain assistant call must not pollute main session context or totals
      JSON.stringify({
        type: "assistant",
        isSidechain: true,
        message: {
          id: "msg_side",
          model: "claude-haiku-4-5-20251001",
          usage: { input_tokens: 500, output_tokens: 50, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
        },
      }),
      // Malformed JSON line mid-stream must be skipped silently
      "{not valid json",
      // Second main turn msg_02 -> latest context = (4_000 + 110_000 + 10_000) / 200_000 = 124_000 / 200_000 = 62%
      JSON.stringify({
        type: "assistant",
        message: {
          id: "msg_02",
          model: "claude-opus-4-6",
          output_config: { effort: "high" },
          usage: {
            input_tokens: 4_000,
            output_tokens: 2_000,
            cache_read_input_tokens: 110_000,
            cache_creation_input_tokens: 10_000,
          },
        },
      }),
    ].join("\n");

    const parsed = readClaudeTelemetry(fixture);
    assert.ok(parsed);
    assert.equal(parsed.model, "Opus 4.6");
    assert.equal(parsed.effort, "high");
    assert.equal(parsed.contextPct, 62);
    // Cumulative tokens across msg_01 (57_200) + msg_02 (126_000) = 183_200
    assert.equal(parsed.totalTokens, 183_200);
    // Cost for Opus 4.6 ($5 in, $25 out, $0.50 cache_read, $6.25 cache_create per 1M):
    // input: 5_000 -> $0.025
    // output: 3_200 -> $0.08
    // cache_read: 160_000 -> $0.08
    // cache_create: 15_000 -> $0.09375
    // total = 0.27875
    assert.equal(Math.abs(parsed.costUsd - 0.27875) < 1e-6, true);
  });

  it("returns null silently for empty, malformed, or unfamiliar Claude transcript text", () => {
    assert.equal(readClaudeTelemetry(""), null);
    assert.equal(readClaudeTelemetry("garbage\n{broken"), null);
    assert.equal(readClaudeTelemetry(JSON.stringify({ type: "user", message: { content: "hi" } })), null);
  });
});

describe("Session Collector — Antigravity (agy) lock-FD, SQLite selector, and JSONL tail parser", () => {
  it("locates the conversation whose presence lock a process holds, from macOS lsof output", async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "arbor-agy-lsof-"));
    try {
      const bin = path.join(home, "bin");
      fs.mkdirSync(bin);
      const macOut = [
        "p4201",
        "fcwd",
        "n/Users/alice/Projects/herdr-cloud",
        "f14",
        "n/Users/alice/.gemini/antigravity-cli/presence/395bfd8d-4406-48dd-87dd-8f40100f4667.lock",
      ].join("\\n");
      // An `lsof` shim; pid 999999 has no /proc entry, so the script asks lsof like on macOS.
      fs.writeFileSync(path.join(bin, "lsof"), `#!/bin/sh\nprintf '${macOut}\\n'\n`, { mode: 0o755 });
      const host = {
        async exec(cmd, args, opts) {
          const res = spawnSync(cmd, args, { encoding: "utf8", env: { PATH: `${bin}:${process.env.PATH}`, HOME: home } });
          return { code: res.status ?? 1, stdout: res.stdout ?? "" };
        },
      };
      const agy = agentTranscriptAdapter("agy");
      assert.deepEqual(await agy.locate(host, { machine: "mac", pid: 999999 }), {
        conversationId: "395bfd8d-4406-48dd-87dd-8f40100f4667",
        path: null,
      });
      fs.writeFileSync(path.join(bin, "lsof"), "#!/bin/sh\nprintf 'p4201\\nf0\\nn/dev/null\\n'\n", { mode: 0o755 });
      assert.equal(await agy.locate(host, { machine: "mac", pid: 999999 }), null);
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  it("takes only UUID --resume/--conversation/-r IDs and looks in Claude project folders for both macOS symlink variants", async () => {
    const agy = agentTranscriptAdapter("agy");
    const claude = agentTranscriptAdapter("claude");
    assert.equal(agy.argvConversationId(["agy", "--resume", "395bfd8d-4406-48dd-87dd-8f40100f4667"]), "395bfd8d-4406-48dd-87dd-8f40100f4667");
    assert.equal(agy.argvConversationId(["agy", "--conversation=a38007bf-0404-48b3-ab7c-27382aca7605"]), "a38007bf-0404-48b3-ab7c-27382aca7605");
    assert.equal(agy.argvConversationId(["agy", "--resume", "conv-1"]), null);
    assert.equal(claude.argvConversationId(["claude", "-r", "sess-3"]), null);
    assert.equal(claude.argvConversationId(["zsh"]), null);

    const dirsFor = async (cwd) => {
      let dirs = null;
      const host = {
        exec: async (_cmd, args) => {
          if (args[2] === "arbor-claude-locate") dirs = args.slice(5);
          return { code: 4, stdout: "" };
        },
      };
      await claude.locate(host, { pid: 9, cwd });
      return dirs;
    };
    assert.deepEqual(await dirsFor("/Users/alice/Projects/my-app/"), ["-Users-alice-Projects-my-app"]);
    assert.deepEqual(await dirsFor("/tmp/demo-repo"), ["-tmp-demo-repo", "-private-tmp-demo-repo"]);
  });

  it("guesses an idle Antigravity process's conversation from SQLite rows by cwd + fuzzy title, skipping subagents", async () => {
    const sqliteOutput = [
      // Subagent row (must be filtered out even if newest!)
      JSON.stringify({
        id: "subagent-conv",
        title: "Implement Canopy Telemetry",
        preview: "subtask",
        mtime: "2026-11-30 05:00:00.123456789+00:00",
        uris: JSON.stringify(["file:///private/tmp/my%20app"]),
        parent: "parent-conv",
        depth: 1,
      }),
      // Unrelated workspace row
      JSON.stringify({
        id: "other-repo",
        title: "Implement Canopy Telemetry",
        preview: "other",
        mtime: "2026-11-30 04:55:00.000000000+00:00",
        uris: JSON.stringify(["file:///Users/alice/Projects/other"]),
        parent: "",
        depth: 0,
      }),
      // Newer matching cwd, different title
      JSON.stringify({
        id: "cwd-newer",
        title: "Fix unrelated sidebar bug",
        preview: "sidebar",
        mtime: "2026-11-30 04:50:00.000000000+00:00",
        uris: JSON.stringify(["file:///private/tmp/my%20app"]),
        parent: "",
        depth: 0,
      }),
      // Matching cwd AND fuzzy title match (truncated with ellipsis)
      JSON.stringify({
        id: "cwd-title-match",
        title: "Implement Canopy Telemetry Chips",
        preview: "First prompt",
        mtime: "2026-11-30 04:40:00.506423215+00:00",
        uris: JSON.stringify(["file:///private/tmp/my%20app"]),
        parent: "",
        depth: 0,
      }),
    ].join("\n");

    // An idle process holds no presence lock; the guess is then confirmed by id alone.
    const guess = async (rows, opts) => {
      const host = {
        exec: async (_cmd, args) => {
          const [name, pid, id] = [args[2], args[3], args[4]];
          if (name === "arbor-agy-sqlite") return { code: 0, stdout: rows };
          if (name === "arbor-agy-locate" && !pid && id) return { code: 0, stdout: `${id}\n\n` };
          return { code: 4, stdout: "" };
        },
      };
      const located = await agentTranscriptAdapter("agy").locate(host, { pid: 77, guessByFolder: true, ...opts });
      return located?.conversationId ?? null;
    };

    // Matches /tmp/my app against file:///private/tmp/my%20app and prefers fuzzy title match
    assert.equal(await guess(sqliteOutput, { cwd: "/tmp/my app", titles: ["Implement Canopy Telemetry…"] }), "cwd-title-match");

    // Without matching title, falls back to most recent non-subagent conversation for that cwd
    assert.equal(await guess(sqliteOutput, { cwd: "/tmp/my app", titles: ["Antigravity"] }), "cwd-newer");

    assert.equal(await guess("not json\n", { cwd: "/tmp/my app" }), null);
  });

  it("parses Antigravity PLANNER_RESPONSE JSONL tail with top-level model/tokens, effort suffix, step_index dedupe, and truncated lines", () => {
    const fixture = [
      'partial-line-cut-by-tail","output_tokens":999}',
      JSON.stringify({ type: "USER_INPUT", content: "Build telemetry" }),
      // Step 10 duplicate (superseded by final step 10)
      JSON.stringify({
        type: "PLANNER_RESPONSE",
        step_index: 10,
        model: "gemini-4-neon-high",
        input_tokens: 10_000,
        cache_read_tokens: 40_000,
        output_tokens: 200,
      }),
      JSON.stringify({
        type: "PLANNER_RESPONSE",
        step_index: 10,
        model: "gemini-4-neon-high",
        input_tokens: 10_000,
        cache_read_tokens: 40_000,
        output_tokens: 1_500,
      }),
      // Step 12 -> latest context = (50_000 + 810_000) / 1_000_000 = 86% (critical >= 85%!)
      JSON.stringify({
        type: "PLANNER_RESPONSE",
        step_index: 12,
        model: "gemini-4-neon-high",
        input_tokens: 50_000,
        cache_read_tokens: 810_000,
        output_tokens: 3_000,
      }),
    ].join("\n");

    const parsed = readAgyTelemetry(fixture);
    assert.ok(parsed);
    assert.equal(parsed.model, "Gemini 4 Neon");
    assert.equal(parsed.effort, "high");
    assert.equal(parsed.contextPct, 86);
    // Cumulative: step 10 (51_500) + step 12 (863_000) = 914_500
    assert.equal(parsed.totalTokens, 914_500);
    // Cost (Neon: $1.25 in, $10 out, $0.3125 cache_read per 1M):
    // input: 60_000 -> $0.075
    // output: 4_500 -> $0.045
    // cache_read: 850_000 -> $0.265625
    // total = 0.385625
    assert.equal(Math.abs(parsed.costUsd - 0.385625) < 1e-6, true);

    assert.equal(readAgyTelemetry(""), null);
    assert.equal(readAgyTelemetry(JSON.stringify({ type: "USER_INPUT" })), null);
  });
});

describe("Session Collector — ps CPU/RSS parser & demand-gating predicates", () => {
  it("parses multi-PID 3-column and single-PID 2-column ps outputs (including locale decimal commas)", () => {
    const multi = parsePsCpuRssOutput("  4101   3.2  419840\n  4102   0,5   51200\n  bad line\n");
    assert.deepEqual(multi.get(4101), { procCpuPct: 3.2, procRssKb: 419840 });
    assert.deepEqual(multi.get(4102), { procCpuPct: 0.5, procRssKb: 51200 });
    assert.equal(multi.size, 2);

    const single = parsePsCpuRssOutput("  12.4 204800\n", 9999);
    assert.deepEqual(single.get(9999), { procCpuPct: 12.4, procRssKb: 204800 });

    assert.equal(parsePsCpuRssOutput("").size, 0);
  });

  it("builds coalesced Windows Get-Process -Id PowerShell command and parses single/multi JSON with two-sample CPU % delta", () => {
    const cmd = buildWindowsProcPsCommand([4101, 4102, 4101, -5, 0]);
    assert.match(cmd, /Get-Process -Id 4101,4102/);
    assert.match(cmd, /ConvertTo-Json -Compress/);
    assert.equal(buildWindowsProcPsCommand([]), "");

    const prev = new Map();
    const sample1 = JSON.stringify([
      { pid: 4101, cpuSec: 10.0, rssBytes: 419_840 * 1024 },
      { pid: 4102, cpuSec: 5.5, rssBytes: 102_400 * 1024 },
    ]);
    const r1 = parseWindowsProcOutput(sample1, prev, 10_000, "local");
    assert.deepEqual(r1.get(4101), { procRssKb: 419_840 });
    assert.deepEqual(r1.get(4102), { procRssKb: 102_400 });

    // 5 seconds later: pid 4101 used +0.16s CPU -> 3.2%; pid 4102 restarted (cpuSec decreased) -> RSS only
    const sample2 = JSON.stringify([
      { pid: 4101, cpuSec: 10.16, rssBytes: 420_000 * 1024 },
      { pid: 4102, cpuSec: 0.2, rssBytes: 80_000 * 1024 },
    ]);
    const r2 = parseWindowsProcOutput(sample2, prev, 15_000, "local");
    assert.deepEqual(r2.get(4101), { procCpuPct: 3.2, procRssKb: 420_000 });
    assert.deepEqual(r2.get(4102), { procRssKb: 80_000 });

    // Single JSON object (non-array) is also accepted cleanly
    const singleObj = JSON.stringify({ pid: 4101, cpuSec: 10.66, rssBytes: 430_000 * 1024 });
    const r3 = parseWindowsProcOutput(singleObj, prev, 20_000, "local");
    assert.deepEqual(r3.get(4101), { procCpuPct: 10, procRssKb: 430_000 });

    assert.equal(parseWindowsProcOutput("not json", prev, 25_000, "local").size, 0);
  });

  it("polls coalesced Windows Get-Process -Id for local and remote Windows hosts when pane.proc is enabled", async () => {
    const fakeRoot = {};
    const hub = acquireTelemetryHub(fakeRoot);
    hub.updateMachine("win-box", { platform: "windows", health: "ready" });

    let nowMs = 100_000;
    let step = 0;
    const psExecs = [];

    const liveState = {
      home: "C:\\Users\\alice",
      platform: "windows",
      visible: true,
      canopy: {
        ...DEFAULT_CANOPY_SETTINGS,
        paneHeader: {
          ...DEFAULT_CANOPY_SETTINGS.paneHeader,
          right: ["pane.proc", "pane.status"],
        },
      },
      machines: [
        { name: null, layout: "ready" },
        { name: "win-box", layout: "ready" },
      ],
      spaces: [
        { id: "sp-1", active: true, machine: null, folder: "C:\\src\\local", tabs: [{ id: "tab-1", active: true }] },
        { id: "sp-2", active: false, machine: "win-box", folder: "C:\\src\\remote", tabs: [{ id: "tab-2", active: true }] },
      ],
      panes: [
        { pane: "p1", terminal: "t1", tab: "tab-1", status: "working", program: { key: "codex", agent: true } },
        { pane: "p2", terminal: "t2", tab: "tab-1", status: "idle", program: { key: "shell", shell: true } },
        { pane: "p3", terminal: "win-box/t3", tab: "tab-2", status: "working", program: { key: "codex", agent: true } },
      ],
      terminals: [
        { address: "t1", pid: 100, foreground: { pid: 101, name: "codex" }, status: "working" },
        { address: "t2", pid: 200, foreground: { pid: 202, name: "pwsh" }, status: "idle" },
        { address: "win-box/t3", pid: 300, foreground: { pid: 303, name: "codex" }, status: "working" },
      ],
    };

    const collector = attachProbes(hub, {
      getRuntimeState: () => liveState,
      now: () => nowMs,
      async readTextFile() {
        return null;
      },
      async exec(cmd, args, opts) {
        if (cmd === "powershell") {
          psExecs.push({ cmd, args, opts });
          if (opts?.on === "win-box") {
            const cpuSec = step === 0 ? 4.0 : 4.25;
            return {
              code: 0,
              stdout: JSON.stringify([{ pid: 303, cpuSec, rssBytes: 256 * 1024 * 1024 }]),
              stderr: "",
            };
          }
          const rows =
            step === 0
              ? [
                  { pid: 101, cpuSec: 2.0, rssBytes: 512 * 1024 * 1024 },
                  { pid: 202, cpuSec: 1.0, rssBytes: 64 * 1024 * 1024 },
                ]
              : [
                  { pid: 101, cpuSec: 2.4, rssBytes: 512 * 1024 * 1024 },
                  { pid: 202, cpuSec: 1.05, rssBytes: 64 * 1024 * 1024 },
                ];
          return { code: 0, stdout: JSON.stringify(rows), stderr: "" };
        }
        return { code: 1, stdout: "", stderr: "" };
      },
    }, SESSION_PROBES);

    const unsub = hub.subscribe(() => {});
    const scheduler = createFakeScheduler();

    // Sample 1: coalesced local PIDs (101,202) in one PowerShell call + remote win-box (303)
    await collector.reconcile(liveState, scheduler);
    await collector.flush();

    assert.equal(psExecs.length, 2);
    const localCall = psExecs.find((c) => !c.opts?.on);
    const remoteCall = psExecs.find((c) => c.opts?.on === "win-box");
    assert.ok(localCall);
    assert.equal(localCall.args[0], "-NoProfile");
    assert.match(localCall.args[2], /Get-Process -Id 101,202/);
    assert.ok(remoteCall);
    assert.match(remoteCall.args[2], /Get-Process -Id 303/);
    assert.equal(hub.getSnapshot().agents.t1.procRssKb, 512 * 1024);
    assert.equal(hub.getSnapshot().agents["win-box/t3"].procRssKb, 256 * 1024);

    // Sample 2 (+5s): computes CPU % deltas for all three PIDs
    step = 1;
    nowMs += SESSION_PROC_POLL_MS;
    await scheduler.fire(SESSION_PROC_POLL_MS);
    await collector.flush();

    assert.equal(hub.getSnapshot().agents.t1.procCpuPct, 8);
    assert.equal(hub.getSnapshot().agents.t2.procCpuPct, 1);
    assert.equal(hub.getSnapshot().agents["win-box/t3"].procCpuPct, 5);

    unsub();
  });

  it("ticks the 1s turn_time clock only while a visible turn_time chip tracks a working Session", () => {
    // 1s turn_time tick gating
    const spaces = [
      { id: "sp-1", active: true, tabs: [{ id: "tab-1", active: true, working_since: 1_000_000 }] },
    ];
    const workingPane = { pane: "p1", tab: "tab-1", status: "working", focused: true };
    const idlePane = { pane: "p1", tab: "tab-1", status: "idle", focused: true };

    assert.equal(
      isTurnTimeTickNeeded({ canopy: DEFAULT_CANOPY_SETTINGS, spaces, panes: [workingPane], focused: { pane: "p1" } }),
      false,
    );

    const withPaneTurn = {
      ...DEFAULT_CANOPY_SETTINGS,
      paneHeader: { ...DEFAULT_CANOPY_SETTINGS.paneHeader, right: ["pane.turn_time"] },
    };
    assert.equal(
      isTurnTimeTickNeeded({ canopy: withPaneTurn, spaces, panes: [workingPane], focused: { pane: "p1" } }),
      true,
    );
    assert.equal(
      isTurnTimeTickNeeded({ canopy: withPaneTurn, spaces, panes: [idlePane], focused: { pane: "p1" } }),
      false,
    );

    const withStatusTurn = {
      ...DEFAULT_CANOPY_SETTINGS,
      statusBar: { ...DEFAULT_CANOPY_SETTINGS.statusBar, visible: true, right: ["pane.turn_time"] },
    };
    assert.equal(
      isTurnTimeTickNeeded({ canopy: withStatusTurn, spaces, panes: [workingPane], focused: { pane: "p1" } }),
      true,
    );
    assert.equal(
      isTurnTimeTickNeeded({
        canopy: { ...withStatusTurn, statusBar: { ...withStatusTurn.statusBar, visible: false } },
        spaces,
        panes: [workingPane],
        focused: { pane: "p1" },
      }),
      false,
    );
  });
});


describe("Session Collector — follows each Agent Transcript Adapter's telemetry report", () => {
  // One transcript every telemetry reader understands: each ignores the other agents' records.
  const MIXED_TRANSCRIPT = [
    JSON.stringify({ type: "assistant", message: { id: "m1", model: "claude-opus-4-6", usage: { input_tokens: 100_000, output_tokens: 10 } } }),
    JSON.stringify({ type: "PLANNER_RESPONSE", step_index: 1, model: "gemini-3-pro-medium", input_tokens: 100_000, output_tokens: 10 }),
  ].join("\n");

  function stateFor(keys) {
    return {
      home: "/home/alice",
      platform: "linux",
      visible: true,
      canopy: DEFAULT_CANOPY_SETTINGS,
      machines: [{ name: null, layout: "ready" }],
      spaces: [{ id: "sp", active: true, machine: null, folder: "/home/alice/repo", tabs: [{ id: "tab", active: true }] }],
      panes: keys.map((key, i) => ({
        pane: `p${i}`, terminal: `t${i}`, tab: "tab", status: "working", cwd: "/home/alice/repo", program: { key, agent: true },
      })),
      terminals: keys.map((key, i) => ({
        address: `t${i}`, pid: 5000 + i, foreground: { pid: 6000 + i, name: key, argv: [key] }, turn: 1, status: "working",
        program: { key, agent: true },
      })),
    };
  }

  function attach(hub, state, execCalls) {
    return attachProbes(hub, {
      getRuntimeState: () => state,
      async readTextFile() {
        return null;
      },
      async exec(cmd, args, opts) {
        execCalls.push({ cmd, args, opts });
        // Any adapter's locate binds pid N to /tx/N.jsonl; the tail of that file is readable by all.
        if (cmd === "sh" && String(args[2]).endsWith("-locate")) {
          return { code: 0, stdout: `conv-${args[3]}\n/tx/${args[3]}.jsonl\n`, stderr: "" };
        }
        if (cmd === "tail" && String(args[2]).startsWith("/tx/")) {
          return { code: 0, stdout: MIXED_TRANSCRIPT, stderr: "" };
        }
        return { code: 1, stdout: "", stderr: "" };
      },
    }, ["session"]);
  }

  it("reads telemetry exactly for the agents whose adapter supports it, and never touches the others' files", async () => {
    const hub = acquireTelemetryHub({});
    const state = stateFor(AGENT_PROGRAM_KEYS);
    const execCalls = [];
    const collector = attach(hub, state, execCalls);
    const unsub = hub.subscribe(() => {});
    await collector.reconcile(state, createFakeScheduler());
    await collector.flush();

    const snap = hub.getSnapshot();
    AGENT_PROGRAM_KEYS.forEach((key, i) => {
      const supported = agentTranscriptAdapter(key).readTelemetry !== null;
      const fgPid = String(6000 + i);
      const touched = execCalls.some((c) => c.args.includes(fgPid) || c.args.some((a) => String(a).includes(`/tx/${fgPid}`)));
      assert.equal(touched, supported, `${key}: probe reads its transcript only when the adapter supports telemetry`);
      if (supported) assert.equal(typeof snap.agents[`t${i}`]?.contextPct, "number", `${key}: telemetry published`);
      else assert.equal(snap.agents[`t${i}`], undefined, `${key}: no telemetry published`);
    });
    assert.ok(AGENT_PROGRAM_KEYS.some((key) => agentTranscriptAdapter(key).readTelemetry === null), "at least one unsupported agent is covered");
    unsub();
  });

  it("clears stale telemetry when a terminal switches to an agent without telemetry or to a shell", async () => {
    const supported = AGENT_PROGRAM_KEYS.filter((key) => agentTranscriptAdapter(key).readTelemetry !== null);
    const switchTargets = [
      ...AGENT_PROGRAM_KEYS.filter((key) => agentTranscriptAdapter(key).readTelemetry === null).map((key) => ({ key, agent: true })),
      { key: "shell", name: "zsh", shell: true, agent: false },
    ];
    for (const from of supported) {
      for (const to of switchTargets) {
        const hub = acquireTelemetryHub({});
        const state = stateFor([from]);
        const collector = attach(hub, state, []);
        const unsub = hub.subscribe(() => {});
        const scheduler = createFakeScheduler();
        await collector.reconcile(state, scheduler);
        await collector.flush();
        assert.equal(typeof hub.getSnapshot().agents.t0.contextPct, "number", `${from} bound`);

        state.panes[0].program = to;
        state.terminals[0].program = to;
        await collector.reconcile(state, scheduler);
        await collector.flush();
        const cleared = hub.getSnapshot().agents.t0;
        assert.equal(cleared.model, null, `${from} -> ${to.key}: model cleared`);
        assert.equal(cleared.contextPct, null, `${from} -> ${to.key}: context cleared`);
        unsub();
      }
    }
  });
});

describe("Session Collector — Hub integration, event-driven discovery, remote parity, and timer gating", () => {
  it("binds local and remote Claude Code sessions on mount, re-reads ONLY on turn/status change, and falls back to argv when PID JSON is absent", async () => {
    const fakeRoot = {};
    const hub = acquireTelemetryHub(fakeRoot);
    const execCalls = [];
    const readCalls = [];

    const claudeTurn1 = JSON.stringify({
      type: "assistant",
      effort: "medium",
      message: {
        id: "m1",
        model: "claude-opus-4-6",
        usage: { input_tokens: 2_000, output_tokens: 800, cache_read_input_tokens: 98_000, cache_creation_input_tokens: 0 },
      },
    });
    const claudeTurn2 = [
      claudeTurn1,
      JSON.stringify({
        type: "assistant",
        effort: "high",
        message: {
          id: "m2",
          model: "claude-opus-4-6",
          usage: { input_tokens: 5_000, output_tokens: 1_500, cache_read_input_tokens: 171_000, cache_creation_input_tokens: 0 },
        },
      }),
    ].join("\n");

    let currentTurnText = claudeTurn1;

    const liveState = {
      home: "/Users/alice",
      platform: "macos",
      visible: true,
      canopy: DEFAULT_CANOPY_SETTINGS,
      machines: [
        { name: null, layout: "ready" },
        { name: "vps", layout: "ready" },
      ],
      spaces: [
        { id: "sp-1", active: true, machine: null, folder: "/Users/alice/Projects/app", tabs: [{ id: "tab-1", active: true, working_since: 1000 }] },
        { id: "sp-2", active: false, machine: "vps", folder: "/srv/api", tabs: [{ id: "tab-2", active: true, working_since: null }] },
      ],
      panes: [
        { pane: "p1", terminal: "t1", tab: "tab-1", status: "working", cwd: "/Users/alice/Projects/app", program: { key: "claude", name: "Claude Code", agent: true, shell: false }, focused: true },
        { pane: "p2", terminal: "vps/t2", tab: "tab-2", status: "done", cwd: "/srv/api", program: { key: "claude", name: "Claude Code", agent: true, shell: false }, focused: false },
        { pane: "p3", terminal: "t3", tab: "tab-1", status: null, cwd: "/Users/alice", program: { key: "shell", name: "zsh", agent: false, shell: true }, focused: false },
        { pane: "p4", terminal: "t4", tab: "tab-1", status: "working", cwd: "/Users/alice/Projects/app", program: { key: "codex", name: "Codex", agent: true, shell: false }, focused: false },
      ],
      terminals: [
        { address: "t1", pid: 1000, foreground: { pid: 1234, name: "claude", cwd: "/Users/alice/Projects/app", argv: ["claude"] }, turn: 1, status: "working", program: { key: "claude", agent: true } },
        // Remote Claude without PID JSON -> falls back to the --resume argv UUID
        { address: "vps/t2", pid: 2000, foreground: { pid: 2222, name: "claude", cwd: "/srv/api", argv: ["claude", "--resume", "9d9d9d9d-1111-4222-8333-444444444444"] }, turn: 4, status: "done", program: { key: "claude", agent: true } },
        { address: "t3", pid: 3000, foreground: { pid: 3000, name: "zsh", cwd: "/Users/alice", argv: ["zsh"] }, turn: 0, status: null, program: { key: "shell", shell: true } },
        { address: "t4", pid: 4000, foreground: { pid: 4001, name: "codex", cwd: "/Users/alice/Projects/app", argv: ["codex"] }, turn: 2, status: "working", program: { key: "codex", agent: true } },
      ],
      focused: { pane: "p1", terminal: "t1" },
    };

    const collector = attachProbes(hub, {
      getRuntimeState: () => liveState,
      async readTextFile(filePath, opts) {
        readCalls.push({ filePath, opts });
        if (filePath === "/Users/alice/.claude/sessions/1234.json") {
          return JSON.stringify({ sessionId: "local-sess-1", cwd: "/Users/alice/Projects/app" });
        }
        return null;
      },
      async exec(cmd, args, opts) {
        execCalls.push({ cmd, args, opts });
        // Local Claude: the adapter's locate script reads the pid registry (sh, no `on`)
        if (cmd === "sh" && !opts?.on && args[2] === "arbor-claude-locate" && args[3] === "1234") {
          return {
            code: 0,
            stdout: "local-sess-1\n/Users/alice/.claude/projects/-Users-alice-Projects-app/local-sess-1.jsonl\n",
            stderr: "",
          };
        }
        if (cmd === "tail" && args[0] === "-c" && args[1] === String(SESSION_TAIL_BYTES)) {
          if (args[2] === "/Users/alice/.claude/projects/-Users-alice-Projects-app/local-sess-1.jsonl") {
            return { code: 0, stdout: currentTurnText, stderr: "" };
          }
        }
        // Remote: no pid registry, so locate resolves the explicit argv id under the cwd's project dir
        if (cmd === "sh" && opts?.on === "vps" && args[2] === "arbor-claude-locate") {
          assert.equal(args[3], "2222");
          assert.equal(args[4], "9d9d9d9d-1111-4222-8333-444444444444");
          assert.equal(args[5], "-srv-api");
          return { code: 0, stdout: "9d9d9d9d-1111-4222-8333-444444444444\n/home/u/.claude/projects/-srv-api/9d9d9d9d-1111-4222-8333-444444444444.jsonl\n", stderr: "" };
        }
        if (cmd === "sh" && opts?.on === "vps" && args[2] === "arbor-session-tail") {
          assert.equal(args[3], "/home/u/.claude/projects/-srv-api/9d9d9d9d-1111-4222-8333-444444444444.jsonl");
          return { code: 0, stdout: claudeTurn1, stderr: "" };
        }
        return { code: 1, stdout: "", stderr: "" };
      },
    }, SESSION_PROBES);

    const scheduler = createFakeScheduler();
    const unsub = hub.subscribe(() => {});
    await collector.reconcile(liveState, scheduler);
    await collector.flush();

    // Verify local & remote Claude sessions populated; plain shell (t3) and codex (t4) untouched
    const snap1 = hub.getSnapshot();
    assert.equal(snap1.agents.t1.model, "Opus 4.6");
    assert.equal(snap1.agents.t1.effort, "medium");
    assert.equal(snap1.agents.t1.contextPct, 50);
    assert.equal(snap1.agents["vps/t2"].model, "Opus 4.6");
    assert.equal(snap1.agents["vps/t2"].contextPct, 50);
    assert.equal(snap1.agents.t3, undefined);
    assert.equal(snap1.agents.t4, undefined);

    // Only the transcript probe's retry timer runs while pane.proc and pane.turn_time are off
    assert.deepEqual(scheduler.activeMs(), [UNBOUND_RETRY_MS]);

    const execCountAfterMount = execCalls.length;
    const readCountAfterMount = readCalls.length;

    // Repeated reconciles with unchanged turn & status MUST trigger ZERO transcript re-reads
    await collector.reconcile(liveState, scheduler);
    await collector.reconcile(liveState, scheduler);
    await collector.flush();
    assert.equal(execCalls.length, execCountAfterMount, "no exec calls when turn/status unchanged");
    assert.equal(readCalls.length, readCountAfterMount, "no readTextFile calls when turn/status unchanged");

    // Advance turn on t1 -> triggers re-read and elevates contextPct to 88% (critical >= 85%)
    currentTurnText = claudeTurn2;
    liveState.terminals[0].turn = 2;
    await collector.reconcile(liveState, scheduler);
    await collector.flush();
    assert.equal(hub.getSnapshot().agents.t1.effort, "high");
    assert.equal(hub.getSnapshot().agents.t1.contextPct, 88);

    // Verify Tier-2 projection in BOTH arbor-pane and focused-pane arbor-status
    const paneRow = projectPaneHeaderRow({
      pane: liveState.panes[0],
      tab: liveState.spaces[0].tabs[0],
      terminal: liveState.terminals[0],
      space: liveState.spaces[0],
      home: liveState.home,
      canopy: liveState.canopy,
      telemetry: hub.getSnapshot(),
      widthPx: 700,
    });
    assert.equal(paneRow.right.find((c) => c.id === "pane.model").text, "Opus 4.6 · high");
    assert.equal(paneRow.right.find((c) => c.id === "pane.context").critical, true);

    const statusRow = projectStatusBarRow({
      activeSpace: liveState.spaces[0],
      focusedPane: liveState.panes[0],
      focusedTab: liveState.spaces[0].tabs[0],
      focusedTerminal: liveState.terminals[0],
      machines: liveState.machines,
      canopy: {
        ...DEFAULT_CANOPY_SETTINGS,
        statusBar: { visible: true, left: ["global.host"], right: ["pane.model", "pane.context"] },
      },
      telemetry: hub.getSnapshot(),
    });
    assert.equal(statusRow.right.find((c) => c.id === "pane.model").text, "Opus 4.6 · high");
    assert.equal(statusRow.right.find((c) => c.id === "pane.context").critical, true);

    // Plain shell and unsupported agent collapse cleanly to 0px for Tier-2 chips
    const shellRow = projectPaneHeaderRow({
      pane: liveState.panes[2],
      terminal: liveState.terminals[2],
      space: liveState.spaces[0],
      home: liveState.home,
      canopy: liveState.canopy,
      telemetry: hub.getSnapshot(),
      widthPx: 700,
    });
    assert.deepEqual(shellRow.right, []);

    const codexRow = projectPaneHeaderRow({
      pane: liveState.panes[3],
      terminal: liveState.terminals[3],
      space: liveState.spaces[0],
      home: liveState.home,
      canopy: liveState.canopy,
      telemetry: hub.getSnapshot(),
      widthPx: 700,
    });
    assert.deepEqual(codexRow.right.map((c) => c.id), ["pane.status"]);

    unsub();
  });

  it("binds Antigravity (agy) via active lock-FD on macOS/Linux, idle sqlite3 fallback, and degrades silently when sqlite3 is missing", async () => {
    const fakeRoot = {};
    const hub = acquireTelemetryHub(fakeRoot);

    const agyTranscript = JSON.stringify({
      type: "PLANNER_RESPONSE",
      step_index: 5,
      model: "gemini-4-neon-high",
      input_tokens: 40_000,
      cache_read_tokens: 210_000,
      output_tokens: 2_000,
    });

    const liveState = {
      home: "/Users/alice",
      platform: "macos",
      visible: true,
      canopy: DEFAULT_CANOPY_SETTINGS,
      machines: [
        { name: null, layout: "ready" },
        { name: "linux-box", layout: "ready" },
      ],
      spaces: [
        { id: "sp-1", active: true, machine: null, folder: "/Users/alice/Projects/app", tabs: [{ id: "tab-1", active: true }] },
        { id: "sp-2", active: false, machine: "linux-box", folder: "/srv/work", tabs: [{ id: "tab-2", active: true }] },
      ],
      panes: [
        { pane: "p1", terminal: "t1", tab: "tab-1", status: "working", title: "Active agy", cwd: "/Users/alice/Projects/app", program: { key: "antigravity", name: "Antigravity", agent: true } },
        { pane: "p2", terminal: "t2", tab: "tab-1", status: "idle", title: "Idle agy match", cwd: "/Users/alice/Projects/app", program: { key: "agy", name: "Antigravity", agent: true } },
        { pane: "p3", terminal: "linux-box/t3", tab: "tab-2", status: "idle", title: "No sqlite3 host", cwd: "/srv/work", program: { key: "antigravity", name: "Antigravity", agent: true } },
      ],
      terminals: [
        { address: "t1", pid: 5001, foreground: { pid: 5002, name: "agy", cwd: "/Users/alice/Projects/app", argv: ["agy"] }, turn: 3, status: "working" },
        { address: "t2", pid: 5010, foreground: { pid: 5011, name: "agy", cwd: "/Users/alice/Projects/app", argv: ["agy"] }, turn: 1, status: "idle" },
        { address: "linux-box/t3", pid: 6001, foreground: { pid: 6002, name: "agy", cwd: "/srv/work", argv: ["agy"] }, turn: 1, status: "idle" },
      ],
    };

    const collector = attachProbes(hub, {
      getRuntimeState: () => liveState,
      async readTextFile() {
        return null;
      },
      async exec(cmd, args, opts) {
        const agyPath = (id) => `/Users/alice/.gemini/antigravity-cli/brain/${id}/.system_generated/logs/transcript.jsonl`;
        // The adapter's locate script: t1 (pid 5002) holds conv-active-1's presence lock; idle t2
        // (pid 5011) holds none; the sqlite guess is then located by id.
        if (cmd === "sh" && args[2] === "arbor-agy-locate" && !opts?.on) {
          if (args[3] === "5002") return { code: 0, stdout: `conv-active-1\n${agyPath("conv-active-1")}\n`, stderr: "" };
          if (args[3] === "" && args[4] === "conv-idle-2") {
            return { code: 0, stdout: `conv-idle-2\n${agyPath("conv-idle-2")}\n`, stderr: "" };
          }
          return { code: 4, stdout: "", stderr: "" };
        }
        // SQLite fallback for local t2
        if (cmd === "sh" && args[2] === "arbor-agy-sqlite" && !opts?.on) {
          return {
            code: 0,
            stdout: JSON.stringify({
              id: "conv-idle-2",
              title: "Idle agy match",
              preview: "hello",
              mtime: "2026-11-30 04:30:00.000000000+00:00",
              uris: JSON.stringify(["file:///Users/alice/Projects/app"]),
              parent: "",
              depth: 0,
            }),
            stderr: "",
          };
        }
        // Remote linux-box: no active lock AND sqlite3 binary missing (exit 127)
        if (opts?.on === "linux-box" && args[2] === "arbor-agy-locate") {
          return { code: 4, stdout: "", stderr: "" };
        }
        if (opts?.on === "linux-box" && args[2] === "arbor-agy-sqlite") {
          return { code: 127, stdout: "", stderr: "sqlite3: not found" };
        }
        // 256 KiB tail read for conv-active-1 and conv-idle-2
        if (cmd === "tail" && args[1] === String(SESSION_TAIL_BYTES)) {
          if (args[2].includes("conv-active-1") || args[2].includes("conv-idle-2")) {
            return { code: 0, stdout: agyTranscript, stderr: "" };
          }
        }
        return { code: 1, stdout: "", stderr: "" };
      },
    }, SESSION_PROBES);

    const unsub = hub.subscribe(() => {});
    const scheduler = createFakeScheduler();
    await collector.reconcile(liveState, scheduler);
    await collector.flush();

    const snap = hub.getSnapshot();
    assert.equal(snap.agents.t1.model, "Gemini 4 Neon");
    assert.equal(snap.agents.t1.effort, "high");
    assert.equal(snap.agents.t1.contextPct, 25);
    assert.equal(snap.agents.t2.model, "Gemini 4 Neon");
    assert.equal(snap.agents.t2.contextPct, 25);
    // Missing sqlite3 on remote host degrades silently with zero errors
    assert.equal(snap.agents["linux-box/t3"], undefined);

    unsub();
  });

  it("runs 5s ps sampling ONLY when pane.proc is enabled & visible, skips unready remotes, and runs 1s elapsed timer ONLY while visible turn_time tracks a working Session", async () => {
    const fakeRoot = {};
    const hub = acquireTelemetryHub(fakeRoot);
    const psCalls = [];
    let hubNotifications = 0;

    const liveState = {
      home: "/Users/alice",
      platform: "macos",
      visible: true,
      // No session-fed chip placed initially
      canopy: { ...DEFAULT_CANOPY_SETTINGS, paneHeader: { ...DEFAULT_CANOPY_SETTINGS.paneHeader, right: ["pane.status"] } },
      machines: [
        { name: null, layout: "ready" },
        { name: "offline-box", layout: "unavailable" },
      ],
      spaces: [
        { id: "sp-1", active: true, machine: null, folder: "/Users/alice/app", tabs: [{ id: "tab-1", active: true, working_since: 1_000_000 }] },
        { id: "sp-2", active: false, machine: "offline-box", folder: "/srv/app", tabs: [{ id: "tab-2", active: true, working_since: null }] },
      ],
      panes: [
        { pane: "p1", terminal: "t1", tab: "tab-1", status: "working", focused: true, program: { key: "codex", agent: true } },
        { pane: "p2", terminal: "offline-box/t2", tab: "tab-2", status: "working", focused: false, program: { key: "codex", agent: true } },
      ],
      terminals: [
        { address: "t1", pid: 7000, foreground: { pid: 7001, name: "codex", argv: ["codex"] }, turn: 2, status: "working" },
        { address: "offline-box/t2", pid: 8000, foreground: { pid: 8001, name: "codex", argv: ["codex"] }, turn: 1, status: "working" },
      ],
      focused: { pane: "p1", terminal: "t1" },
    };

    const collector = attachProbes(hub, {
      getRuntimeState: () => liveState,
      async readTextFile() {
        return null;
      },
      async exec(cmd, args, opts) {
        if (cmd === "ps") {
          psCalls.push({ args, opts });
          return { code: 0, stdout: "  7001   3.2  419840\n", stderr: "" };
        }
        return { code: 1, stdout: "", stderr: "" };
      },
    }, SESSION_PROBES);

    const unsub = hub.subscribe(() => {
      hubNotifications += 1;
    });
    const scheduler = createFakeScheduler();

    // 1. Both pane.proc and pane.turn_time disabled -> ZERO timers, ZERO ps calls
    await collector.reconcile(liveState, scheduler);
    await collector.flush();
    assert.deepEqual(scheduler.activeMs(), []);
    assert.equal(psCalls.length, 0);

    // 2. Enable pane.proc AND pane.turn_time -> the 1s clock, the 5s proc sampler and the 5s transcript retry timer start; immediate ps sample runs ONLY on ready local host (skipping unavailable remote)
    liveState.canopy = {
      ...DEFAULT_CANOPY_SETTINGS,
      paneHeader: {
        ...DEFAULT_CANOPY_SETTINGS.paneHeader,
        right: ["pane.turn_time", "pane.proc", "pane.status"],
      },
    };
    await collector.reconcile(liveState, scheduler);
    await collector.flush();
    assert.deepEqual(scheduler.activeMs(), [SESSION_ELAPSED_TICK_MS, SESSION_PROC_POLL_MS, UNBOUND_RETRY_MS]);
    assert.equal(psCalls.length, 1);
    assert.equal(psCalls[0].opts?.on ?? null, null, "must skip unavailable remote host");
    assert.equal(hub.getSnapshot().agents.t1.procCpuPct, 3.2);
    assert.equal(hub.getSnapshot().agents.t1.procRssKb, 419840);

    // Firing 1s timer notifies subscribers so elapsed clock updates
    const notifBeforeTick = hubNotifications;
    await scheduler.fire(SESSION_ELAPSED_TICK_MS);
    assert.equal(hubNotifications, notifBeforeTick + 1);

    // Firing 5s timer runs another ps probe
    await scheduler.fire(SESSION_PROC_POLL_MS);
    await collector.flush();
    assert.equal(psCalls.length, 2);

    // 3. Window becomes hidden (visible === false) -> every timer cancels immediately
    liveState.visible = false;
    hub.setVisible(false);
    await collector.reconcile(liveState, scheduler);
    assert.deepEqual(scheduler.activeMs(), []);

    // 4. Window becomes visible again, but Session finishes (status = "done") -> the 5s timers resume, 1s elapsed timer stays OFF
    liveState.visible = true;
    liveState.panes[0].status = "done";
    liveState.terminals[0].status = "done";
    hub.setVisible(true);
    await collector.reconcile(liveState, scheduler);
    await collector.flush();
    assert.deepEqual(scheduler.activeMs(), [SESSION_PROC_POLL_MS, UNBOUND_RETRY_MS]);

    // 5. Detaching the last Canopy mod cancels remaining timers
    unsub();
    await collector.detach();
    assert.deepEqual(scheduler.activeMs(), []);
  });

  it("handles Linux /proc/<pid>/fd active lock-FD, argv --conversation fallback without sqlite3, and clears Tier-2 metrics when an agent exits to a plain shell", async () => {
    const fakeRoot = {};
    const hub = acquireTelemetryHub(fakeRoot);
    let sqliteCalled = false;

    const agyTranscript = JSON.stringify({
      type: "PLANNER_RESPONSE",
      step_index: 1,
      model: "gemini-3-pro-medium",
      input_tokens: 100_000,
      cache_read_tokens: 100_000,
      output_tokens: 1_000,
    });

    const liveState = {
      home: "/home/alice",
      platform: "linux",
      visible: true,
      canopy: DEFAULT_CANOPY_SETTINGS,
      machines: [{ name: null, layout: "ready" }],
      spaces: [
        { id: "sp-1", active: true, machine: null, folder: "/home/alice/repo", tabs: [{ id: "tab-1", active: true }] },
      ],
      panes: [
        { pane: "p1", terminal: "t1", tab: "tab-1", status: "working", cwd: "/home/alice/repo", program: { key: "antigravity", agent: true } },
        { pane: "p2", terminal: "t2", tab: "tab-1", status: "idle", cwd: "/home/alice/repo", program: { key: "agy", agent: true } },
      ],
      terminals: [
        { address: "t1", pid: 9001, foreground: { pid: 9002, name: "agy", argv: ["agy"] }, turn: 1, status: "working" },
        { address: "t2", pid: 9010, foreground: { pid: 9011, name: "agy", argv: ["agy", "--conversation", "7a7a7a7a-0000-4111-8222-333333333333"] }, turn: 2, status: "idle" },
      ],
    };

    const collector = attachProbes(hub, {
      getRuntimeState: () => liveState,
      async readTextFile() {
        return null;
      },
      async exec(cmd, args) {
        const agyPath = (id) => `/home/alice/.gemini/antigravity-cli/brain/${id}/.system_generated/logs/transcript.jsonl`;
        // Linux /proc fd: t1 (pid 9002) holds conv-linux-fd's presence lock; t2 (pid 9011) holds
        // none, so locate falls back to its explicit --conversation UUID.
        if (cmd === "sh" && args[2] === "arbor-agy-locate" && args[3] === "9002") {
          return { code: 0, stdout: `conv-linux-fd\n${agyPath("conv-linux-fd")}\n`, stderr: "" };
        }
        if (cmd === "sh" && args[2] === "arbor-agy-locate" && args[3] === "9011" && args[4] === "7a7a7a7a-0000-4111-8222-333333333333") {
          return { code: 0, stdout: `7a7a7a7a-0000-4111-8222-333333333333\n${agyPath("7a7a7a7a-0000-4111-8222-333333333333")}\n`, stderr: "" };
        }
        if (cmd === "sh" && args[2] === "arbor-agy-sqlite") {
          sqliteCalled = true;
          return { code: 1, stdout: "", stderr: "" };
        }
        if (cmd === "tail" && args[1] === String(SESSION_TAIL_BYTES)) {
          if (args[2].includes("conv-linux-fd") || args[2].includes("7a7a7a7a-0000-4111-8222-333333333333")) {
            return { code: 0, stdout: agyTranscript, stderr: "" };
          }
        }
        return { code: 1, stdout: "", stderr: "" };
      },
    }, SESSION_PROBES);

    const unsub = hub.subscribe(() => {});
    const scheduler = createFakeScheduler();
    await collector.reconcile(liveState, scheduler);
    await collector.flush();

    assert.equal(sqliteCalled, false, "argv --conversation must bind without invoking sqlite3");
    assert.equal(hub.getSnapshot().agents.t1.model, "Gemini 3 Pro");
    assert.equal(hub.getSnapshot().agents.t1.effort, "medium");
    assert.equal(hub.getSnapshot().agents.t1.contextPct, 20);
    assert.equal(hub.getSnapshot().agents.t2.model, "Gemini 3 Pro");

    // Agent exits back to plain shell -> stale Tier-2 telemetry clears so chips collapse to 0px
    liveState.panes[0].program = { key: "shell", name: "zsh", shell: true, agent: false };
    liveState.panes[0].status = null;
    liveState.terminals[0].program = { key: "shell", name: "zsh", shell: true, agent: false };
    await collector.reconcile(liveState, scheduler);
    await collector.flush();

    assert.equal(hub.getSnapshot().agents.t1.model, null);
    assert.equal(hub.getSnapshot().agents.t1.contextPct, null);
    const collapsedRow = projectPaneHeaderRow({
      pane: liveState.panes[0],
      terminal: liveState.terminals[0],
      space: liveState.spaces[0],
      home: liveState.home,
      canopy: liveState.canopy,
      telemetry: hub.getSnapshot(),
      widthPx: 700,
    });
    assert.deepEqual(collapsedRow.right, []);

    unsub();
  });

  it("retries unbound Claude startup sessions on its UNBOUND_RETRY_MS timer and resolves missing PIDs via hc get", async () => {
    const fakeRoot = {};
    const hub = acquireTelemetryHub(fakeRoot);
    let nowMs = 50_000;
    let sessionReady = false;
    let hcCalls = 0;

    const liveState = {
      home: "/Users/alice",
      platform: "macos",
      visible: true,
      canopy: DEFAULT_CANOPY_SETTINGS,
      machines: [{ name: null, layout: "ready" }],
      spaces: [
        { id: "sp-1", active: true, machine: null, folder: "/Users/alice/app", tabs: [{ id: "tab-1", active: true }] },
      ],
      panes: [
        { pane: "p1", terminal: "t1", tab: "tab-1", status: "working", cwd: "/Users/alice/app", program: { key: "claude", name: "Claude Code", agent: true } },
      ],
      terminals: [
        { address: "t1", turn: 0, status: "working" }, // no pid/foreground -> falls back to hc get
      ],
    };

    const collector = attachProbes(hub, {
      getRuntimeState: () => liveState,
      now: () => nowMs,
      async hc(args) {
        hcCalls += 1;
        if (args[0] === "get" && args[1] === "t1") {
          return {
            code: 0,
            stdout: JSON.stringify({ pid: 4000, foreground: { pid: 4001, cwd: "/Users/alice/app", argv: ["claude"] } }),
            stderr: "",
          };
        }
        return { code: 1, stdout: "", stderr: "" };
      },
      async readTextFile() {
        return null;
      },
      async exec(cmd, args) {
        // Claude's pid registry for 4001 appears only once the session is ready.
        if (cmd === "sh" && args[2] === "arbor-claude-locate" && args[3] === "4001") {
          return sessionReady
            ? { code: 0, stdout: "late-sess\n/Users/alice/.claude/projects/-Users-alice-app/late-sess.jsonl\n", stderr: "" }
            : { code: 4, stdout: "", stderr: "" };
        }
        if (cmd === "tail" && args[2].includes("late-sess.jsonl")) {
          return {
            code: 0,
            stdout: JSON.stringify({
              type: "assistant",
              effort: "high",
              message: {
                id: "m1",
                model: "claude-opus-4-6",
                usage: { input_tokens: 4_000, output_tokens: 1_000, cache_read_input_tokens: 120_000, cache_creation_input_tokens: 0 },
              },
            }),
            stderr: "",
          };
        }
        return { code: 1, stdout: "", stderr: "" };
      },
    }, SESSION_PROBES);

    const unsub = hub.subscribe(() => {});
    const scheduler = createFakeScheduler();

    // Initial mount before Claude writes sessions/<pid>.json -> hc get resolves PID, returns null
    collector.reconcile(liveState, scheduler);
    await collector.flush();
    assert.equal(hcCalls, 1);
    assert.equal(hub.getSnapshot().agents.t1, undefined);

    // Claude finishes writing session JSON after 5s -> the retry timer binds Tier-2 metrics
    // without waiting for another frame
    sessionReady = true;
    nowMs += UNBOUND_RETRY_MS;
    await scheduler.fire(UNBOUND_RETRY_MS);
    await collector.flush();
    assert.equal(hub.getSnapshot().agents.t1.model, "Opus 4.6");
    assert.equal(hub.getSnapshot().agents.t1.effort, "high");
    assert.equal(hub.getSnapshot().agents.t1.contextPct, 62);

    unsub();
  });
  it("names the Account of a Claude session that has not written its transcript yet", async () => {
    const hub = acquireTelemetryHub({});
    let nowMs = 50_000;
    let transcriptWritten = false;
    const liveState = {
      home: "/Users/alice",
      platform: "macos",
      visible: true,
      canopy: DEFAULT_CANOPY_SETTINGS,
      machines: [{ name: null, layout: "ready" }],
      spaces: [
        { id: "sp-1", active: true, machine: null, folder: "/Users/alice/app", tabs: [{ id: "tab-1", active: true }] },
      ],
      panes: [
        { pane: "p1", terminal: "t1", tab: "tab-1", status: "idle", cwd: "/Users/alice/app", program: { key: "claude", name: "Claude Code", agent: true } },
      ],
      terminals: [
        { address: "t1", turn: 0, status: "idle", pid: 4000, foreground: { pid: 4001, cwd: "/Users/alice/app", argv: ["claude"] } },
      ],
    };
    const collector = attachProbes(hub, {
      getRuntimeState: () => liveState,
      now: () => nowMs,
      async readTextFile() {
        return null;
      },
      async exec(cmd, args) {
        // The isolated Account's session registry names the process from the start.
        if (cmd === "sh" && args[2] === "arbor-claude-locate" && args[3] === "4001") {
          return {
            code: 0,
            stdout: "new-sess\n/Users/alice/.claude/projects/-Users-alice-app/new-sess.jsonl\nwork\n/Users/alice/.claude-profiles\n",
            stderr: "",
          };
        }
        // Claude writes the transcript only after the first prompt.
        if (cmd === "tail" && args[2].includes("new-sess.jsonl") && transcriptWritten) {
          return {
            code: 0,
            stdout: JSON.stringify({ type: "assistant", message: { id: "m1", model: "claude-opus-4-6", usage: { input_tokens: 1_000, output_tokens: 100 } } }),
            stderr: "",
          };
        }
        return { code: 1, stdout: "", stderr: "" };
      },
    }, SESSION_PROBES);
    const unsub = hub.subscribe(() => {});
    const scheduler = createFakeScheduler();

    collector.reconcile(liveState, scheduler);
    await collector.flush();
    assert.equal(hub.getSnapshot().agents.t1?.accountId, "work", "Account known before any transcript");
    assert.equal(hub.getSnapshot().agents.t1?.model ?? null, null);

    // The session stays unbound, so the retry timer still binds its telemetry once written.
    transcriptWritten = true;
    nowMs += UNBOUND_RETRY_MS;
    await scheduler.fire(UNBOUND_RETRY_MS);
    await collector.flush();
    assert.equal(hub.getSnapshot().agents.t1.model, "Opus 4.6");
    assert.equal(hub.getSnapshot().agents.t1.accountId, "work");
    unsub();
  });
});
