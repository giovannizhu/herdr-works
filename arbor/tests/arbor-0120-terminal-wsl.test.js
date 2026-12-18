import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  cleanTailLines,
  createSnippetResolver,
  formatTerminalRows,
  readTerminalRowsTail,
} from "../mods/arbor-sidebar/core/attention.js";
import {
  createToastTailReader,
  formatTerminalRows as formatToastTerminalRows,
  readTerminalRowsTail as readToastTerminalRowsTail,
} from "../mods/arbor-toast/core/toast-snippets.js";
import { resolveToastViewModel } from "../mods/arbor-toast/core/toast-model.js";
import {
  buildChoiceCommand,
  buildReplyCommands,
  createTranscriptFeed,
} from "../mods/arbor-toast/core/transcript.js";
import { agentTranscriptAdapter } from "../mods/arbor-sidebar/core/agent-transcripts.js";
import { attachProbes } from "./support/canopy-probes.js";
import { createSessionRenameCoordinator } from "../mods/arbor-sidebar/core/session-rename.js";
import { acquireTelemetryHub } from "../mods/arbor-status/core/telemetry-hub.js";
import { DEFAULT_CANOPY_SETTINGS } from "../mods/arbor-status/core/canopy-schema.js";

// The process name (`$0`) an Agent Transcript Adapter gives each script: `sh -c <script> <name> ...`.
const scriptName = (args) => args?.[2];

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ARBOR_DIR = path.resolve(__dirname, "..");

/** Build a Ghostty-shaped terminalRows row from plain text (handles CJK wide glyphs and padding). */
function makeRow(text, { wrapped = false, cols = 0 } = {}) {
  const cells = [];
  for (const ch of Array.from(text)) {
    const cp = ch.codePointAt(0);
    const wide = cp > 0x2e7f;
    cells.push({ text: ch, wide });
  }
  while (cells.length < cols) {
    cells.push({ text: "", wide: false });
  }
  return { cells, wrapped };
}

/** Build a fake host.terminalRows(terminal, from, count) backed by an array of rows. */
function makeTerminalRowsHost(rowsByTerminal) {
  const calls = [];
  return {
    calls,
    terminalRows(terminal, from, count) {
      calls.push({ terminal, from, count });
      if (!Object.prototype.hasOwnProperty.call(rowsByTerminal, terminal)) return null;
      const all = rowsByTerminal[terminal];
      if (all === null) return null;
      const total = all.length;
      const clampedFrom = Math.max(0, Math.min(total, from));
      const clampedCount = Math.max(0, Math.min(128, count));
      return {
        total,
        rows: all.slice(clampedFrom, clampedFrom + clampedCount),
      };
    },
  };
}

describe("Herdr 0.1.20 — terminalRows() row formatting and tail reader", () => {
  it("formats cells, trims trailing empty cells and blank screen rows, joins wrapped lines, and preserves wide glyphs", () => {
    const rows = [
      makeRow("Running tests...", { cols: 40 }),
      makeRow("Allow bash: npm run ", { wrapped: true }),
      makeRow("deploy --prod?", { wrapped: false, cols: 40 }),
      { cells: [{ text: "中", wide: true }, { text: "文", wide: true }, { text: "", wide: false }, { text: "OK", wide: false }, { text: "", wide: false }], wrapped: false },
      makeRow("", { cols: 40 }),
      makeRow("", { cols: 40 }),
    ];

    const lines = formatTerminalRows(rows);
    assert.deepEqual(lines, [
      "Running tests...",
      "Allow bash: npm run deploy --prod?",
      "中文 OK",
    ]);
    assert.deepEqual(formatToastTerminalRows(rows), lines);
  });

  it("reads the tail via terminalRows() with max 128-row window and falls back safely on null, missing, or throw", () => {
    const manyRows = Array.from({ length: 160 }, (_, i) => makeRow(`line-${i}`, { cols: 20 }));
    manyRows.push(makeRow("", { cols: 20 }), makeRow("", { cols: 20 }));
    const mock = makeTerminalRowsHost({ t1: manyRows, detached: null, empty: [] });

    const tail6 = readTerminalRowsTail(mock, "t1", 6);
    assert.equal(
      tail6,
      ["line-154", "line-155", "line-156", "line-157", "line-158", "line-159"].join("\n"),
    );
    assert.equal(readToastTerminalRowsTail(mock, "t1", 6), tail6);
    // Probe (0, 0) + tail read of at most 128 rows
    assert.equal(mock.calls[0].from, 0);
    assert.equal(mock.calls[0].count, 0);
    assert.equal(mock.calls[1].count, 128);
    assert.equal(mock.calls[1].from, 162 - 128);

    assert.equal(readTerminalRowsTail(mock, "detached", 6), null);
    assert.equal(readTerminalRowsTail(mock, "unknown", 6), null);
    assert.equal(readTerminalRowsTail(mock, "empty", 6), "");
    assert.equal(readTerminalRowsTail({}, "t1", 6), null);
    assert.equal(
      readTerminalRowsTail(
        {
          terminalRows() {
            throw new Error("view gone");
          },
        },
        "t1",
        6,
      ),
      null,
    );
  });
});

describe("Herdr 0.1.20 — attention.js snippet resolver terminalRows() fast path + hc read fallback", () => {
  it("resolves blocked snippets synchronously from terminalRows() with zero hc calls", async () => {
    const hcCalls = [];
    const rowsMock = makeTerminalRowsHost({
      t1: [
        makeRow("──────────────────────────", { cols: 40 }),
        makeRow("Allow bash: rm -rf ./dist?", { cols: 40 }),
        makeRow("  [y/N]", { cols: 40 }),
        makeRow("", { cols: 40 }),
        makeRow("", { cols: 40 }),
      ],
    });
    const resolver = createSnippetResolver({
      terminalRows: rowsMock.terminalRows,
      hc: async (args) => {
        hcCalls.push(args);
        return { code: 0, stdout: "should not be called" };
      },
    });

    const term = {
      address: "t1",
      state: "live",
      status: "blocked",
      status_ms: 1000,
      report: { state: "blocked", kind: "permission", msg: "" },
    };
    resolver.observeTerminals([term]);
    const res = resolver.resolve(term);

    assert.equal(res.source, "terminal-rows");
    assert.equal(res.needsFallback, false);
    assert.equal(res.snippet, "Permission: Allow bash: rm -rf ./dist?\n[y/N]");
    assert.equal(resolver.needsRefresh([term]), false);
    assert.equal(await resolver.refresh([term]), false);
    assert.equal(hcCalls.length, 0);
  });

  it("falls back to hc read when terminalRows() returns null, throws, or is absent", async () => {
    for (const variant of ["null", "throw", "absent"]) {
      const hcCalls = [];
      const host = {
        ...(variant === "null" ? { terminalRows: () => null } : {}),
        ...(variant === "throw"
          ? {
              terminalRows: () => {
                throw new Error("detached");
              },
            }
          : {}),
        hc: async (args) => {
          hcCalls.push(args);
          return { code: 0, stdout: "Confirm deploy to staging?\n" };
        },
      };
      const resolver = createSnippetResolver(host);
      const term = {
        address: "vps/t2",
        state: "live",
        status: "blocked",
        status_ms: 2000,
        report: { state: "blocked", kind: "question" },
      };
      resolver.observeTerminals([term]);

      const before = resolver.resolve(term);
      assert.equal(before.needsFallback, true, `${variant}: should need hc fallback`);
      assert.equal(resolver.needsRefresh([term]), true, `${variant}: needsRefresh`);

      const changed = await resolver.refresh([term]);
      assert.equal(changed, true, `${variant}: refresh should update`);
      assert.deepEqual(hcCalls, [["read", "vps/t2", "--lines", "6"]]);

      const after = resolver.resolve(term);
      assert.equal(after.source, "hc-read");
      assert.equal(after.snippet, "Question: Confirm deploy to staging?");
      assert.equal(after.needsFallback, false);
    }
  });

  it("never calls terminalRows() or hc() when readOnly (check-safe)", () => {
    let called = false;
    const resolver = createSnippetResolver(
      {
        terminalRows: () => {
          called = true;
          return null;
        },
        hc: async () => {
          called = true;
          return { code: 0, stdout: "" };
        },
      },
      { readOnly: true },
    );
    const term = { address: "t1", state: "live", status: "blocked", status_ms: 1 };
    resolver.observeTerminals([term]);
    const res = resolver.resolve(term);
    assert.equal(res.needsFallback, false);
    assert.equal(called, false);
    assert.equal(cleanTailLines("  hello  "), "hello");
  });
});

describe("Herdr 0.1.20 — toast-snippets.js tail reader terminalRows() fast path + hc read fallback", () => {
  const baseSnapshot = {
    spaces: [{ id: "s1", name: "arbor", folder: "/repo", machine: null, tabs: [{ id: "tab1", status: "blocked" }] }],
    panes: [{ pane: "p1", terminal: "t2", tab: "tab1", cwd: "/repo", status: "blocked", title: "Migration" }],
    terminals: [{ address: "t2", status: "blocked", status_ms: 500 }],
  };
  const toastProps = {
    title: "Codex",
    body: "arbor · Needs you",
    level: "warning",
    action: { name: "pane.focus", args: { pane: "p1" } },
    overlay: "ov-2",
  };

  it("populates toast tail synchronously via terminalRows() with zero hc calls", async () => {
    const hcCalls = [];
    const rowsMock = makeTerminalRowsHost({
      t2: [
        makeRow("───────────────", { cols: 30 }),
        makeRow("Apply schema migration? (y/n)", { cols: 30 }),
        makeRow("", { cols: 30 }),
      ],
    });
    const reader = createToastTailReader({
      terminalRows: rowsMock.terminalRows,
      hc: async (args) => {
        hcCalls.push(args);
        return { code: 0, stdout: "unused" };
      },
    });

    const vmBefore = resolveToastViewModel(toastProps, { ...baseSnapshot, tailTextByKey: reader.snapshot() });
    assert.equal(vmBefore.needsTailRead, true);

    // Check-safe / hidden guards must not call terminalRows or hc
    assert.equal(reader.tryReadSync(vmBefore, { checking: true, hasWindow: false, visible: true }), null);
    assert.equal(rowsMock.calls.length, 0);

    // Live sync hit
    const updated = await reader.ensure(vmBefore, { checking: false, hasWindow: true, visible: true });
    assert.equal(updated, true);
    assert.equal(hcCalls.length, 0);

    const vmAfter = resolveToastViewModel(toastProps, { ...baseSnapshot, tailTextByKey: reader.snapshot() });
    assert.equal(vmAfter.detailText, "Apply schema migration? (y/n)");
    assert.equal(vmAfter.needsTailRead, false);
  });

  it("falls back to hc read when terminalRows() returns null, throws, or is absent", async () => {
    for (const variant of ["null", "throw", "absent"]) {
      const hcCalls = [];
      const reader = createToastTailReader({
        ...(variant === "null" ? { terminalRows: () => null } : {}),
        ...(variant === "throw"
          ? {
              terminalRows: () => {
                throw new Error("no view");
              },
            }
          : {}),
        hc: async (args) => {
          hcCalls.push(args);
          return { code: 0, stdout: "Approve PR merge?\n" };
        },
      });
      const vmBefore = resolveToastViewModel(toastProps, { ...baseSnapshot, tailTextByKey: reader.snapshot() });
      const updated = await reader.ensure(vmBefore, { checking: false, hasWindow: true, visible: true });
      assert.equal(updated, true, `${variant}: should resolve via hc`);
      assert.deepEqual(hcCalls, [["read", "t2", "--lines", "6"]]);
      const vmAfter = resolveToastViewModel(toastProps, { ...baseSnapshot, tailTextByKey: reader.snapshot() });
      assert.equal(vmAfter.detailText, "Approve PR merge?");
    }
  });
});

describe("Herdr 0.1.20 — transcript.js screen & menu terminalRows() fast path + hc read fallback", () => {
  it("reads screen fallback and blocked menu choices from terminalRows() with zero hc calls", async () => {
    const hcCalls = [];
    const rowsMock = makeTerminalRowsHost({
      t3: [
        makeRow("╭──────────────────────╮"),
        makeRow("│ Build finished       │"),
        makeRow("╰──────────────────────╯"),
        makeRow("  ❯ 1. Yes"),
        makeRow("    2. Yes, always allow for ", { wrapped: true }),
        makeRow("/repo/app", { wrapped: false }),
        makeRow("    3. No (esc)"),
        makeRow("", { cols: 24 }),
      ],
    });
    const feed = createTranscriptFeed(
      {
        terminalRows: rowsMock.terminalRows,
        hc: async (args) => {
          hcCalls.push(args);
          return { code: 0, stdout: "unused" };
        },
      },
      { terminal: "t3", programKey: "", pid: 7 },
    );

    assert.equal(await feed.refresh(), true);
    assert.equal(feed.state.source, "screen");
    assert.match(feed.state.screen, /Build finished/);
    assert.equal(await feed.refreshMenu(), true);
    assert.deepEqual(feed.state.menu, [
      { key: "1", label: "Yes" },
      { key: "2", label: "Yes, always allow for /repo/app" },
      { key: "3", label: "No" },
    ]);
    assert.equal(hcCalls.length, 0);

    // Quick-reply sending still uses hc send / hc keys per ADR 0010
    assert.deepEqual(buildReplyCommands("t3", "continue", { blocked: true }), [
      ["keys", "t3", "esc"],
      ["send", "--force", "--", "t3", "continue"],
    ]);
    assert.deepEqual(buildChoiceCommand("t3", "1"), ["keys", "t3", "1"]);
  });

  it("falls back to hc read for both screen and menu when terminalRows() returns null, throws, or is absent", async () => {
    for (const variant of ["null", "throw", "absent"]) {
      const hcCalls = [];
      const feed = createTranscriptFeed(
        {
          ...(variant === "null" ? { terminalRows: () => null } : {}),
          ...(variant === "throw"
            ? {
                terminalRows: () => {
                  throw new Error("boom");
                },
              }
            : {}),
          hc: async (args) => {
            hcCalls.push(args);
            if (args.includes("--lines")) {
              return { code: 0, stdout: " 1. Allow\n 2. Deny\n" };
            }
            return { code: 0, stdout: "│ Remote screen output │\n" };
          },
        },
        { terminal: "vps/t9", machine: "vps", programKey: "", pid: 12 },
      );

      assert.equal(await feed.refresh(), true, `${variant}: screen refresh`);
      assert.equal(feed.state.source, "screen");
      assert.equal(feed.state.screen, "Remote screen output");
      assert.equal(await feed.refreshMenu(), true, `${variant}: menu refresh`);
      assert.deepEqual(feed.state.menu, [
        { key: "1", label: "Allow" },
        { key: "2", label: "Deny" },
      ]);
      assert.deepEqual(hcCalls, [
        ["read", "vps/t9"],
        ["read", "vps/t9", "--lines", "30"],
      ]);
    }
  });
});

describe("Herdr 0.1.20 — Windows WSL compatibility (isNativeWindows & settings().wsl)", () => {
  it("uses POSIX sh for Claude, Codex, and Antigravity locate on Windows + WSL, and native Windows path when wsl is absent/false", async () => {
    const claude = agentTranscriptAdapter("claude");
    const codex = agentTranscriptAdapter("codex");
    const agy = agentTranscriptAdapter("antigravity");
    const uuid = "11111111-2222-4333-8444-555555555555";

    // Native Windows (wsl omitted / false): no sh exec
    const nativeExecs = [];
    const nativeHost = {
      settings: () => ({}),
      exec: async (cmd, args) => {
        nativeExecs.push({ cmd, args });
        return { code: 0, stdout: "" };
      },
      readTextFile: async (p) => {
        if (p.endsWith("/.claude/sessions/101.json")) {
          return JSON.stringify({ sessionId: uuid, cwd: "C:/Users/dev/repo" });
        }
        return null;
      },
    };
    const nativeClaude = await claude.locate(nativeHost, {
      platform: "windows",
      home: "C:\\Users\\dev",
      pid: 101,
      cwd: "C:\\Users\\dev\\repo",
    });
    assert.equal(nativeClaude?.conversationId, uuid);
    assert.equal(nativeClaude?.path, `C:/Users/dev/.claude/projects/C--Users-dev-repo/${uuid}.jsonl`);
    assert.equal(await codex.locate(nativeHost, { platform: "windows", pid: 101, cwd: "C:/Users/dev/repo" }), null);
    const nativeAgy = await agy.locate(nativeHost, {
      platform: "windows",
      home: "C:\\Users\\dev",
      explicitId: uuid,
    });
    assert.equal(
      nativeAgy?.path,
      `C:/Users/dev/.gemini/antigravity-cli/brain/${uuid}/.system_generated/logs/transcript.jsonl`,
    );
    assert.equal(nativeExecs.length, 0);

    // Windows + WSL (settings().wsl = "Ubuntu"): uses POSIX sh scripts for all 3 adapters
    const wslExecs = [];
    const wslHost = {
      settings: () => ({ wsl: "Ubuntu" }),
      exec: async (cmd, args) => {
        wslExecs.push({ cmd, name: scriptName(args) });
        if (scriptName(args) === "arbor-claude-locate") {
          return { code: 0, stdout: `${uuid}\n/home/dev/.claude/projects/-home-dev-repo/${uuid}.jsonl\n` };
        }
        if (scriptName(args) === "arbor-codex-locate") {
          return { code: 0, stdout: `/home/dev/.codex/sessions/2026/12/05/rollout-2026-12-05-${uuid}.jsonl\n` };
        }
        if (scriptName(args) === "arbor-agy-locate") {
          return { code: 0, stdout: `${uuid}\n/home/dev/.gemini/antigravity-cli/brain/${uuid}/.system_generated/logs/transcript.jsonl\n` };
        }
        return { code: 1, stdout: "" };
      },
    };

    const wslClaude = await claude.locate(wslHost, { platform: "windows", pid: 202, cwd: "/home/dev/repo" });
    assert.equal(wslClaude?.path, `/home/dev/.claude/projects/-home-dev-repo/${uuid}.jsonl`);
    const wslCodex = await codex.locate(wslHost, { platform: "windows", pid: 202, cwd: "/home/dev/repo" });
    assert.equal(wslCodex?.conversationId, uuid);
    const wslAgy = await agy.locate(wslHost, { platform: "windows", pid: 202, cwd: "/home/dev/repo" });
    assert.equal(wslAgy?.conversationId, uuid);
    assert.deepEqual(
      wslExecs.map((e) => e.cmd),
      ["sh", "sh", "sh"],
    );

    // Explicit opts.wsl: false overrides host.settings().wsl
    const overrideExecs = [];
    const overrideHost = {
      settings: () => ({ wsl: "Ubuntu" }),
      exec: async (cmd) => {
        overrideExecs.push(cmd);
        return { code: 0, stdout: "" };
      },
    };
    assert.equal(
      await codex.locate(overrideHost, { platform: "windows", wsl: false, pid: 202, cwd: "/home/dev/repo" }),
      null,
    );
    assert.equal(overrideExecs.length, 0);
  });

  it("threads settings().wsl through session-collector.js (POSIX tail + ps on Windows+WSL, PowerShell on native Windows)", async () => {
    const uuid = "11111111-2222-4333-8444-555555555555";
    const claudeLine = JSON.stringify({
      type: "assistant",
      message: {
        id: "m1",
        model: "claude-opus-4-6",
        usage: { input_tokens: 1000, output_tokens: 500, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
      },
    });

    async function runCollectorCase({ wsl }) {
      const execCalls = [];
      const hub = acquireTelemetryHub({});
      const collector = attachProbes(hub, {
        settings: () => (wsl ? { wsl: "Ubuntu" } : {}),
        exec: async (cmd, args) => {
          execCalls.push({ cmd, args });
          if (cmd === "sh" && scriptName(args) === "arbor-claude-locate") {
            return { code: 0, stdout: `${uuid}\n/home/dev/.claude/projects/-home-dev-repo/${uuid}.jsonl\n` };
          }
          if (cmd === "tail") {
            return { code: 0, stdout: `${claudeLine}\n` };
          }
          if (cmd === "ps") {
            return { code: 0, stdout: "4200 12.5 51200\n" };
          }
          if (cmd === "powershell") {
            if (args.some((a) => a.includes("Get-Content"))) {
              return { code: 0, stdout: `${claudeLine}\n` };
            }
            return { code: 0, stdout: JSON.stringify([{ pid: 4200, cpuPct: 7.5, rssBytes: 65536 * 1024 }]) };
          }
          return { code: 1, stdout: "" };
        },
        readTextFile: async () => JSON.stringify({ sessionId: uuid, cwd: "C:/Users/dev/repo" }),
      }, ["session", "session-proc"]);

      const canopyWithProc = {
        ...DEFAULT_CANOPY_SETTINGS,
        statusBar: { ...DEFAULT_CANOPY_SETTINGS.statusBar, right: ["pane.proc"] },
      };
      const state = {
        home: wsl ? "/home/dev" : "C:\\Users\\dev",
        platform: "windows",
        wsl: Boolean(wsl),
        visible: true,
        canopy: canopyWithProc,
        machines: [{ name: null, layout: "ready" }],
        spaces: [{ id: "sp1", machine: null, folder: wsl ? "/home/dev/repo" : "C:\\Users\\dev\\repo", active: true, tabs: [{ id: "tb1", active: true }] }],
        panes: [{ pane: "p1", terminal: "t1", tab: "tb1", status: "working", cwd: wsl ? "/home/dev/repo" : "C:\\Users\\dev\\repo", program: { key: "claude", name: "Claude Code", shell: false, agent: true }, focused: true }],
        terminals: [{ address: "t1", pid: 4200, foreground: { pid: 4200, argv: ["claude"], cwd: wsl ? "/home/dev/repo" : "C:\\Users\\dev\\repo" }, status: "working", turn: 1 }],
        focused: { pane: "p1", terminal: "t1" },
      };

      const unsub = hub.subscribe(() => {});
      collector.reconcile(state, null);
      await collector.flush();
      const snap = hub.getSnapshot();
      unsub();
      await collector.detach();
      return { execCalls, agent: snap.agents.t1 };
    }

    const wslRun = await runCollectorCase({ wsl: true });
    assert.ok(wslRun.execCalls.some((c) => c.cmd === "sh"), "WSL locates transcript with POSIX sh");
    assert.ok(wslRun.execCalls.some((c) => c.cmd === "tail"), "WSL reads tail with POSIX tail");
    assert.ok(wslRun.execCalls.some((c) => c.cmd === "ps"), "WSL probes proc with POSIX ps");
    assert.equal(wslRun.execCalls.some((c) => c.cmd === "powershell"), false, "WSL never spawns powershell");
    assert.equal(wslRun.agent?.model, "Opus 4.6");
    assert.equal(wslRun.agent?.procRssKb, 51200);

    const nativeRun = await runCollectorCase({ wsl: false });
    assert.ok(nativeRun.execCalls.some((c) => c.cmd === "powershell"), "Native Windows uses powershell");
    assert.equal(nativeRun.execCalls.some((c) => c.cmd === "tail"), false);
    assert.equal(nativeRun.execCalls.some((c) => c.cmd === "ps"), false);
    assert.equal(nativeRun.agent?.model, "Opus 4.6");
    assert.equal(nativeRun.agent?.procRssKb, 65536);
  });

  it("threads ports.readdir through session-collector.js for native Windows ~/.claude-profiles session fallback", async () => {
    const uuid = "11111111-2222-4333-8444-555555555555";
    const claudeLine = JSON.stringify({
      type: "assistant",
      message: {
        id: "m1",
        model: "claude-opus-4-6",
        usage: { input_tokens: 1000, output_tokens: 500, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
      },
    });
    const hub = acquireTelemetryHub({});
    const collector = attachProbes(
      hub,
      {
        settings: () => ({}),
        exec: async (cmd, args) => {
          if (cmd === "powershell" && args.some((a) => a.includes("Get-Content"))) {
            return { code: 0, stdout: `${claudeLine}\n` };
          }
          return { code: 1, stdout: "" };
        },
        readdir: async (dir) => (dir === "C:/Users/dev/.claude-profiles" ? ["work"] : []),
        readTextFile: async (p) =>
          p === "C:/Users/dev/.claude-profiles/work/home/sessions/4200.json"
            ? JSON.stringify({ sessionId: uuid, cwd: "C:/Users/dev/repo" })
            : null,
      },
      ["session"],
    );
    const state = {
      home: "C:\\Users\\dev",
      platform: "windows",
      wsl: false,
      visible: true,
      canopy: DEFAULT_CANOPY_SETTINGS,
      machines: [{ name: null, layout: "ready" }],
      spaces: [{ id: "sp1", machine: null, folder: "C:\\Users\\dev\\repo", active: true, tabs: [{ id: "tb1", active: true }] }],
      panes: [{ pane: "p1", terminal: "t1", tab: "tb1", status: "working", cwd: "C:\\Users\\dev\\repo", program: { key: "claude", name: "Claude Code", shell: false, agent: true }, focused: true }],
      terminals: [{ address: "t1", pid: 4200, foreground: { pid: 4200, argv: ["claude"], cwd: "C:\\Users\\dev\\repo" }, status: "working", turn: 1 }],
      focused: { pane: "p1", terminal: "t1" },
    };
    const unsub = hub.subscribe(() => {});
    collector.reconcile(state, null);
    await collector.flush();
    const snap = hub.getSnapshot();
    unsub();
    await collector.detach();
    assert.equal(snap.agents.t1?.model, "Opus 4.6");
  });

  it("threads settings().wsl through transcript.js and session-rename.js", async () => {
    const uuid = "11111111-2222-4333-8444-555555555555";
    const feedCalls = [];
    const feed = createTranscriptFeed(
      {
        window: () => ({ platform: "windows" }),
        settings: () => ({ wsl: "Ubuntu" }),
        exec: async (cmd, args) => {
          feedCalls.push({ cmd, name: scriptName(args) });
          if (scriptName(args) === "arbor-claude-locate") {
            return { code: 0, stdout: `${uuid}\n/home/dev/.claude/projects/-repo/${uuid}.jsonl\n` };
          }
          return { code: 4, stdout: "" };
        },
      },
      { terminal: "t1", machine: null, programKey: "claude", pid: 42, cwd: "/repo" },
    );
    await feed.refresh();
    assert.ok(feedCalls.some((c) => c.cmd === "sh" && c.name === "arbor-claude-locate"));

    const renameCalls = [];
    const rename = createSessionRenameCoordinator({
      window: () => ({ platform: "windows" }),
      settings: () => ({ wsl: "Ubuntu" }),
      exec: async (cmd, args) => {
        renameCalls.push({ cmd, name: scriptName(args) });
        if (scriptName(args) === "arbor-claude-locate") {
          return { code: 0, stdout: `${uuid}\n/home/dev/.claude/projects/-repo/${uuid}.jsonl\n` };
        }
        return { code: 1, stdout: "" };
      },
    });
    const resolved = await rename.resolveLiveResumeId(
      {
        window: { platform: "windows" },
        terminals: [{ address: "t1", foreground: { pid: 55, argv: ["claude"] } }],
        agents: [],
      },
      { address: "t1", machine: null, programKey: "claude", cwd: "/repo" },
      Date.now(),
    );
    assert.equal(resolved.resumeSessionId, uuid);
    assert.ok(renameCalls.some((c) => c.cmd === "sh" && c.name === "arbor-claude-locate"));
  });
});

describe("Herdr 0.1.20 — live host-wrapper wiring", () => {
  it("wires live herdr.terminalRows and settings().wsl in production host adapters and keeps view files <= 800 lines", () => {
    const readMod = (...parts) => fs.readFileSync(path.join(ARBOR_DIR, "mods", ...parts), "utf8");

    const toastMain = readMod("arbor-toast", "main.js");
    assert.match(toastMain, /typeof herdr\.terminalRows === "function"/);
    assert.ok(toastMain.split("\n").length <= 800, "arbor-toast/main.js <= 800 lines");

    const peekSession = readMod("arbor-toast", "peek-body-session.js");
    assert.match(peekSession, /typeof herdr\.terminalRows === "function"/);
    assert.match(peekSession, /herdr\.settings\?\.\(\)/);
    assert.match(peekSession, /herdr\.readTextFile/);
    assert.match(peekSession, /fs\.readdir/);

    const sidebarOverlays = readMod("arbor-sidebar", "overlays.js");
    assert.match(sidebarOverlays, /typeof herdr\.terminalRows === "function"/);
    assert.match(sidebarOverlays, /herdr\.settings\?\.\(\)/);

    const paneMain = readMod("arbor-pane", "main.js");
    assert.match(paneMain, /from "fs\/promises"/);
    assert.ok(paneMain.split("\n").length <= 800, "arbor-pane/main.js <= 800 lines");

    const statusMain = readMod("arbor-status", "main.js");
    assert.match(statusMain, /from "fs\/promises"/);
    assert.ok(statusMain.split("\n").length <= 800, "arbor-status/main.js <= 800 lines");

    const canopyTelemetry = readMod("arbor-pane", "core/canopy-telemetry.js");
    assert.match(canopyTelemetry, /herdr\.settings\?\.\(\)\?\.wsl/);
    assert.match(canopyTelemetry, /fs\?\.readdir/);
  });
});

describe("native Windows Claude locate follows the account manager's profiles root", () => {
  const uuid = "11111111-2222-4333-8444-555555555555";
  const hostWith = (envLines) => {
    const execs = [];
    return {
      execs,
      host: {
        settings: () => ({}),
        exec: async (cmd, args) => {
          execs.push({ cmd, args });
          if (cmd === "powershell" && args.some((a) => a.includes("HERDR_ACCOUNTS_CLAUDE_ROOT"))) {
            return { code: 0, stdout: envLines.join("\r\n") };
          }
          return { code: 1, stdout: "" };
        },
        readdir: async (dir) => (dir === "D:/accounts" || dir === "C:/Users/dev/.claude-profiles" ? ["work"] : []),
        readTextFile: async (p) => {
          if (p === "D:/accounts/work/home/sessions/4200.json" || p === "C:/Users/dev/.claude-profiles/work/home/sessions/4200.json") {
            return JSON.stringify({ sessionId: uuid, cwd: "C:/Users/dev/repo" });
          }
          if (p === "D:/accounts/work/profile.json" || p === "C:/Users/dev/.claude-profiles/work/profile.json") return "{}";
          return null;
        },
      },
    };
  };
  const locate = (host) =>
    agentTranscriptAdapter("claude").locate(host, { platform: "windows", home: "C:\\Users\\dev", pid: 4200, cwd: "C:\\Users\\dev\\repo" });

  it("uses HERDR_ACCOUNTS_CLAUDE_ROOT, then CLAUDE_PROFILES_ROOT, before ~/.claude-profiles", async () => {
    for (const lines of [["D:\\accounts\\", ""], ["", "D:\\accounts"], ["D:\\accounts", "E:\\elsewhere"]]) {
      const { host } = hostWith(lines);
      const located = await locate(host);
      assert.equal(located?.accountId, "work", JSON.stringify(lines));
      assert.equal(located?.accountRoot, "D:/accounts");
    }
    const { host } = hostWith(["", ""]);
    assert.equal((await locate(host))?.accountRoot, "C:/Users/dev/.claude-profiles");
  });

  it("reads the environment once per host", async () => {
    const { host, execs } = hostWith(["D:\\accounts", ""]);
    await locate(host);
    await locate(host);
    assert.equal(execs.filter((e) => e.cmd === "powershell").length, 1);
  });
});
