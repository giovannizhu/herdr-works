import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { agentTranscriptAdapter } from "../mods/arbor-toast/core/agent-transcripts.js";
import { PROMPT_MAX_CHARS } from "../mods/arbor-toast/core/peek-spec.js";
import {
  TAIL_SCRIPT,
  TRANSCRIPT_TAIL_BYTES,
  buildChoiceCommand,
  buildReplyCommands,
  cleanScreenText,
  createTranscriptFeed,
  parseMenuChoices,
  reconcileFeedStatus,
  resolveFeedTarget,
} from "../mods/arbor-toast/core/transcript.js";

const parseClaudeTail = (text, opts) => agentTranscriptAdapter("claude").readTurns(text, opts);
const parseCodexTail = (text, opts) => agentTranscriptAdapter("codex").readTurns(text, opts);
const parseAntigravityTail = (text, opts) => agentTranscriptAdapter("antigravity").readTurns(text, opts);

const L = (o) => JSON.stringify(o);
// The process name (`$0`) an adapter gives each script it runs: `sh -c <script> <name> ...args`.
const scriptName = (args) => args[2];
const claudeUser = (text) => L({ type: "user", message: { role: "user", content: text } });
const claudeToolResult = () =>
  L({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "x", content: "ok" }] } });
const claudeAssistant = (...content) => L({ type: "assistant", message: { role: "assistant", content } });
const turnEnd = () => L({ type: "system", subtype: "turn_duration", durationMs: 1200 });

describe("arbor-toast transcript — Claude Code tail parsing", () => {
  it("returns the text after the last tool call of a finished turn as the reply, skipping the partial first line", () => {
    const tail = [
      '"half a record from mid-file"}',
      claudeUser("old question"),
      claudeAssistant({ type: "text", text: "Old answer." }),
      turnEnd(),
      claudeUser("fix the flaky test"),
      claudeAssistant({ type: "thinking", thinking: "hmm" }),
      claudeAssistant({ type: "text", text: "Let me look." }, { type: "tool_use", name: "Bash", input: { command: "npm test", description: "Run tests" } }),
      claudeToolResult(),
      claudeAssistant({ type: "text", text: "Fixed the race.\n\nWant me to commit?" }),
      L({ type: "attachment", attachment: {} }),
      turnEnd(),
    ].join("\n");
    const out = parseClaudeTail(tail);
    assert.equal(out.reply, "Fixed the race.\n\nWant me to commit?");
    assert.equal(out.prompt, "fix the flaky test");
    assert.equal(out.interim, null);
    assert.equal(out.turnOpen, false);
    assert.deepEqual(out.activity, { tool: "Bash", detail: "Run tests" });
  });

  it("reports a running turn's newest tool call and its narration as interim, never as the reply", () => {
    const tail = [
      "",
      claudeUser("refactor the parser"),
      claudeAssistant({ type: "text", text: "Reading the module first." }, { type: "tool_use", name: "Read", input: { file_path: "/repo/src/parser.js" } }),
      claudeToolResult(),
      claudeAssistant({ type: "text", text: "Now splitting it in two." }),
    ].join("\n");
    const out = parseClaudeTail(tail);
    assert.equal(out.reply, null);
    assert.equal(out.interim, "Now splitting it in two.");
    assert.equal(out.turnOpen, true);
    assert.deepEqual(out.activity, { tool: "Read", detail: "parser.js" });
  });

  it("treats tool results, meta records, slash-command echoes and sidechains as part of the turn, not a new prompt", () => {
    const tail = [
      "",
      claudeUser("ship it"),
      claudeAssistant({ type: "text", text: "Done: pushed." }),
      L({ type: "user", isMeta: true, message: { content: "<system-reminder>x</system-reminder>" } }),
      claudeUser("<command-name>/cost</command-name>"),
      L({ type: "assistant", isSidechain: true, message: { content: [{ type: "text", text: "subagent chatter" }] } }),
      turnEnd(),
    ].join("\n");
    assert.equal(parseClaudeTail(tail).reply, "Done: pushed.");
  });

  it("survives garbage lines and an empty tail", () => {
    assert.deepEqual(parseClaudeTail(""), { prompt: null, reply: null, interim: null, activity: null, turnOpen: false, pendingTool: false });
    const out = parseClaudeTail(["", "not json", "{broken", claudeUser("hi"), claudeAssistant({ type: "text", text: "Hello." }), turnEnd()].join("\n"));
    assert.equal(out.reply, "Hello.");
  });

  it("labels tool calls by what they do, dropping MCP prefixes and long paths", () => {
    const activityOf = (name, input) =>
      parseClaudeTail(["", claudeUser("go"), claudeAssistant({ type: "tool_use", id: "t", name, input })].join("\n")).activity;
    assert.deepEqual(activityOf("Edit", { file_path: "/a/b/c/main.js" }), { tool: "Edit", detail: "main.js" });
    assert.deepEqual(activityOf("mcp__codegraph__codegraph_explore", { query: "PeekBody" }), {
      tool: "codegraph_explore",
      detail: "PeekBody",
    });
    assert.equal(activityOf("Bash", { command: "x".repeat(300) }).detail.length, 120);
  });
});

describe("arbor-toast transcript — pending tool calls & corrected status", () => {
  const toolUse = (id, name = "Write") => claudeAssistant({ type: "tool_use", id, name, input: { file_path: "/x/notes.md" } });
  const toolResult = (id) =>
    L({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: "ok" }] } });

  it("flags a tool call that still waits for its result, and clears it once the result lands", () => {
    const open = ["", claudeUser("write notes"), toolUse("tu1")];
    assert.equal(parseClaudeTail(open.join("\n")).pendingTool, true);
    assert.equal(parseClaudeTail([...open, toolResult("tu1")].join("\n")).pendingTool, false);
  });

  it("ends the turn on a user interrupt and treats a fresh session as idle", () => {
    const interrupted = ["", claudeUser("go"), toolUse("tu1"), claudeUser("[Request interrupted by user for tool use]")];
    const out = parseClaudeTail(interrupted.join("\n"));
    assert.equal(out.turnOpen, false);
    assert.equal(out.pendingTool, false);
    assert.equal(parseClaudeTail(["", L({ type: "summary" })].join("\n")).turnOpen, false);
  });

  it("tracks Codex function calls against their outputs", () => {
    const call = L({ type: "response_item", payload: { type: "function_call", name: "shell", call_id: "c1", arguments: "{}" } });
    const out = L({ type: "response_item", payload: { type: "function_call_output", call_id: "c1", output: "ok" } });
    assert.equal(parseCodexTail(["", call].join("\n")).pendingTool, true);
    assert.equal(parseCodexTail(["", call, out].join("\n")).pendingTool, false);
    assert.equal(parseCodexTail("").turnOpen, false);
  });

  it("corrects a silent Herdr status from the transcript, but never overrides blocked, done or ended", () => {
    const feed = { source: "transcript", turnOpen: true, pendingTool: true, menu: [{ key: "1", label: "Yes" }] };
    assert.equal(reconcileFeedStatus("idle", feed), "blocked");
    assert.equal(reconcileFeedStatus("working", feed), "blocked");
    assert.equal(reconcileFeedStatus("idle", { ...feed, menu: [] }), "working");
    assert.equal(reconcileFeedStatus("unknown", { ...feed, pendingTool: false, menu: [] }), "working");
    assert.equal(reconcileFeedStatus("idle", { ...feed, turnOpen: false, pendingTool: false, menu: [] }), "idle");
    assert.equal(reconcileFeedStatus("done", feed), "done");
    assert.equal(reconcileFeedStatus("ended", feed), "ended");
    assert.equal(reconcileFeedStatus("idle", { ...feed, source: "none" }), "idle");
  });
});

describe("arbor-toast transcript — Codex rollout parsing", () => {
  it("reads the final assistant message after the last function call once the task completes", () => {
    const tail = [
      "",
      L({ type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "add a test" }] } }),
      L({ type: "event_msg", payload: { type: "task_started" } }),
      L({ type: "response_item", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: "Checking." }] } }),
      L({ type: "response_item", payload: { type: "function_call", name: "shell", arguments: L({ command: ["bash", "-lc", "npm test"] }) } }),
      L({ type: "response_item", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: "Added `parser.test.js`; all green." }] } }),
      L({ type: "event_msg", payload: { type: "task_complete", last_agent_message: "Added `parser.test.js`; all green." } }),
    ].join("\n");
    const out = parseCodexTail(tail);
    assert.equal(out.reply, "Added `parser.test.js`; all green.");
    assert.equal(out.prompt, "add a test");
    assert.equal(out.turnOpen, false);
    assert.deepEqual(out.activity, { tool: "shell", detail: "bash -lc npm test" });
  });

  it("keeps a running task's narration as interim", () => {
    const tail = [
      "",
      L({ type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "go" }] } }),
      L({ type: "response_item", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: "Working on it." }] } }),
    ].join("\n");
    const out = parseCodexTail(tail);
    assert.equal(out.reply, null);
    assert.equal(out.interim, "Working on it.");
  });
});

describe("arbor-toast transcript — last prompt", () => {
  const codexPrompt = (text) =>
    ["", L({ type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text }] } })].join("\n");

  it("reads the whole typed prompt folded onto one line; capping it is the Peek Window's call", () => {
    assert.equal(parseCodexTail(codexPrompt("  fix\n\n  the   test ")).prompt, "fix the test");
    assert.equal(parseCodexTail(codexPrompt("y".repeat(1000))).prompt, "y".repeat(1000));
  });

  it("shows a long prompt in the Peek feed as one line of context, cut with an ellipsis", async () => {
    const body = codexPrompt(`${"y".repeat(1000)}\n\nmore`);
    const host = {
      now: () => 0,
      exec: async (_cmd, args) => {
        if (scriptName(args) === "arbor-codex-locate") return { code: 0, stdout: "/srv/.codex/sessions/rollout-x.jsonl\n" };
        if (args[1] === TAIL_SCRIPT) return { code: 0, stdout: `${body.length}\n${body}` };
        return { code: 1, stdout: "" };
      },
    };
    const feed = createTranscriptFeed(host, { terminal: "t9", programKey: "codex", pid: 99, cwd: "/srv" });
    assert.equal(await feed.refresh(), true);
    assert.equal(feed.state.prompt.length, PROMPT_MAX_CHARS);
    assert.ok(feed.state.prompt.endsWith("…"));
    assert.ok(!feed.state.prompt.includes("\n"));
  });

  it("keeps the prompt that opened Claude's latest turn, never a tool result or command echo", () => {
    const tail = [
      "",
      claudeUser("ship it"),
      claudeAssistant({ type: "tool_use", id: "a", name: "Bash", input: { command: "git push" } }),
      claudeToolResult(),
      claudeUser("<command-name>/clear</command-name>"),
    ].join("\n");
    assert.equal(parseClaudeTail(tail).prompt, "ship it");
  });

  it("prefers Codex's typed prompt over injected instructions and context", () => {
    const tail = [
      "",
      L({ type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "# AGENTS.md instructions for /repo\n..." }] } }),
      L({ type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "<environment_context>x</environment_context>" }] } }),
      L({ type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "rename the flag" }] } }),
      L({ type: "event_msg", payload: { type: "user_message", message: "rename the flag" } }),
      L({ type: "event_msg", payload: { type: "task_complete", last_agent_message: "Renamed." } }),
    ].join("\n");
    const out = parseCodexTail(tail);
    assert.equal(out.prompt, "rename the flag");
    assert.equal(out.reply, "Renamed.");
  });
});

describe("arbor-toast transcript — Antigravity transcript parsing", () => {
  it("reads the prompt and the answer that closes the turn", () => {
    const tail = [
      'cut-mid-record","output_tokens":9}',
      L({ type: "USER_INPUT", content: "explain the cache" }),
      L({ type: "PLANNER_RESPONSE", step_index: 3, content: "Looking.", tool_calls: [{ name: "view_file", args: { path: "/repo/cache.go" } }] }),
      L({ type: "PLANNER_RESPONSE", step_index: 5, model: "gemini-x", content: "It is an LRU keyed by path." }),
    ].join("\n");
    const out = parseAntigravityTail(tail);
    assert.equal(out.prompt, "explain the cache");
    assert.equal(out.reply, "It is an LRU keyed by path.");
    assert.equal(out.turnOpen, false);
    assert.deepEqual(out.activity, { tool: "view_file", detail: "cache.go" });
  });

  it("reads a rollout's mtime with GNU stat before BSD stat (GNU `stat -f` prints a report)", async () => {
    let script = "";
    const host = {
      exec: async (_cmd, args) => {
        if (scriptName(args) === "arbor-codex-locate") script = args[1];
        return { code: 4, stdout: "" };
      },
    };
    await agentTranscriptAdapter("codex").locate(host, { pid: 99, cwd: "/srv" });
    const gnu = script.indexOf("stat -c %Y");
    const bsd = script.indexOf("stat -f %m");
    assert.ok(gnu >= 0 && bsd > gnu);
    assert.doesNotMatch(script, /stat -f %m[^\n]*\|\|/);
  });

  it("takes only what the user typed out of Antigravity's wrapped input", () => {
    const wrapped =
      "<USER_REQUEST>\nhi for test\n• list the files\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nThe current local time is: 2026-01-01T00:00:00Z.\n</ADDITIONAL_METADATA>\n<USER_SETTINGS_CHANGE>\nThe user changed setting Model Selection.\n</USER_SETTINGS_CHANGE>";
    const promptOf = (content) => parseAntigravityTail(["", L({ type: "USER_INPUT", content }), L({ type: "PLANNER_RESPONSE", content: "Done." })].join("\n")).prompt;
    assert.equal(promptOf("<ADDITIONAL_METADATA>x</ADDITIONAL_METADATA>\nplain ask"), "plain ask");
    assert.equal(promptOf("no tags"), "no tags");
    const tail = ["", L({ type: "USER_INPUT", content: wrapped }), L({ type: "PLANNER_RESPONSE", content: "Done." })].join("\n");
    assert.equal(parseAntigravityTail(tail).prompt, "hi for test • list the files");
  });

  it("keeps a turn open while its last step calls a tool, and tolerates records without text", () => {
    const tail = [
      "",
      L({ type: "USER_INPUT", content: "run the tests" }),
      L({ type: "PLANNER_RESPONSE", step_index: 1, input_tokens: 10, output_tokens: 2 }),
      L({ type: "PLANNER_RESPONSE", text: "Running them.", toolCalls: [{ function: { name: "run_command", arguments: L({ command: "go test ./..." }) } }] }),
    ].join("\n");
    const out = parseAntigravityTail(tail);
    assert.equal(out.reply, null);
    assert.equal(out.interim, "Running them.");
    assert.equal(out.turnOpen, true);
    assert.deepEqual(out.activity, { tool: "run_command", detail: "go test ./..." });
    assert.deepEqual(parseAntigravityTail(""), {
      prompt: null,
      reply: null,
      interim: null,
      activity: null,
      turnOpen: false,
      pendingTool: false,
    });
  });
});

describe("arbor-toast transcript — screen fallback", () => {
  it("drops box borders and rules, folds blank runs, and keeps the bottom of the screen", () => {
    const screen = [
      "╭──────────────────────╮",
      "│ Antigravity CLI      │",
      "╰──────────────────────╯",
      "",
      "",
      "  ✦ Done. Updated 3 files.",
      "────────────────────────",
      "  > ",
      "",
    ].join("\n");
    assert.equal(cleanScreenText(screen), "Antigravity CLI\n\n  ✦ Done. Updated 3 files.\n\n  >");
    assert.equal(cleanScreenText("───\n\n"), null);
    const tall = Array.from({ length: 80 }, (_, i) => `line ${i}`).join("\n");
    const kept = cleanScreenText(tall).split("\n");
    assert.equal(kept.length, 40);
    assert.equal(kept[kept.length - 1], "line 79");
  });
});

describe("arbor-toast transcript — blocked menu choices from the screen", () => {
  it("reads Claude Code's numbered permission menu, folding wrapped labels and dropping key hints", () => {
    const screen = [
      "────────────────────────────────────────",
      " Bash command",
      "   npm test",
      " Do you want to proceed?",
      " ❯ 1. Yes",
      "   2. Yes, and don't ask again for npm commands in",
      "      /repo/app",
      "   3. No, and tell Claude what to do differently (esc)",
      "",
    ].join("\n");
    assert.deepEqual(parseMenuChoices(screen), [
      { key: "1", label: "Yes" },
      { key: "2", label: "Yes, and don't ask again for npm commands in /repo/app" },
      { key: "3", label: "No, and tell Claude what to do differently" },
    ]);
  });

  it("reads boxed menus, takes the last menu on screen, and ignores lone numbered lines", () => {
    const screen = [
      "1. an old list item in the reply",
      "2. another",
      "",
      "│ ❯ 1. Approve plan │",
      "│   2. Keep planning │",
    ].join("\n");
    assert.deepEqual(parseMenuChoices(screen), [
      { key: "1", label: "Approve plan" },
      { key: "2", label: "Keep planning" },
    ]);
    assert.deepEqual(parseMenuChoices("3. not a menu\n"), []);
    assert.deepEqual(parseMenuChoices(""), []);
  });
});

describe("arbor-toast transcript — sending", () => {
  it("sends a reply as one prompt, or turns a blocked menu down with Esc first", () => {
    assert.deepEqual(buildReplyCommands("t7", "  use pnpm  "), [["send", "--", "t7", "use pnpm"]]);
    assert.deepEqual(buildReplyCommands("vps/t7", "use pnpm", { blocked: true }), [
      ["keys", "vps/t7", "esc"],
      ["send", "--force", "--", "vps/t7", "use pnpm"],
    ]);
    assert.deepEqual(buildReplyCommands("t7", "   "), []);
    assert.deepEqual(buildReplyCommands("", "x"), []);
  });

  it("picks a numbered choice with a single key press", () => {
    assert.deepEqual(buildChoiceCommand("t7", "2"), ["keys", "t7", "2"]);
    assert.equal(buildChoiceCommand("t7", "12"), null);
    assert.equal(buildChoiceCommand("", "1"), null);
  });
});

describe("arbor-toast transcript — feed target & live feed", () => {
  it("names the transcript Claude Code, Codex and Antigravity keep, and leaves other terminals to the screen", () => {
    const snapshot = {
      terminals: [
        { address: "t1", cwd: "/repo", foreground: { pid: 4242, argv: ["claude"] } },
        { address: "vps/t2", cwd: "/srv/app", foreground: { pid: 99, argv: ["codex", "resume", "0199a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b"] } },
        { address: "t3", cwd: "/repo", foreground: { pid: 7, argv: ["zsh"] } },
        { address: "t4", cwd: "/repo", foreground: { pid: 8, argv: ["/Users/u/.local/bin/claude", "--model", "x"] } },
        { address: "t5", cwd: "/repo", foreground: { pid: 9, argv: ["agy", "--resume", "7f24ddf0-e2af-4a7e-a1ad-2363a1ee0f01"] } },
      ],
      agents: [
        { address: "t1", program: "claude" },
        { address: "vps/t2", program: { key: "codex", name: "Codex" } },
      ],
    };
    assert.deepEqual(resolveFeedTarget(snapshot, "t1"), {
      terminal: "t1",
      machine: null,
      programKey: "claude",
      pid: 4242,
      cwd: "/repo",
      explicitId: null,
    });
    assert.equal(resolveFeedTarget(snapshot, "vps/t2", "vps").explicitId, "0199a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b");
    assert.equal(resolveFeedTarget(snapshot, "vps/t2", "vps").machine, "vps");
    assert.equal(resolveFeedTarget(snapshot, "t3").programKey, "");
    assert.equal(resolveFeedTarget(snapshot, "t5").programKey, "antigravity");
    assert.equal(resolveFeedTarget(snapshot, "t5").explicitId, "7f24ddf0-e2af-4a7e-a1ad-2363a1ee0f01");
    assert.equal(resolveFeedTarget(snapshot, "t4").programKey, "claude");
    assert.equal(resolveFeedTarget(snapshot, ""), null);
  });

  it("resolves the transcript once, re-reads only when its size changes, and reads menus from the screen", async () => {
    const calls = [];
    let size = 100;
    let body = ["", claudeUser("q"), claudeAssistant({ type: "text", text: "First answer." }), turnEnd()].join("\n");
    const host = {
      now: () => 0,
      exec: async (cmd, args, opts) => {
        calls.push({ name: scriptName(args), argv: args.slice(3), on: opts.on ?? null });
        if (scriptName(args) === "arbor-claude-locate") return { code: 0, stdout: "abc\n/home/u/.claude/projects/-repo/abc.jsonl\n" };
        if (args[1] === TAIL_SCRIPT) {
          if (args[4] === String(size)) return { code: 3, stdout: `${size}\n` };
          return { code: 0, stdout: `${size}\n${body}` };
        }
        return { code: 1, stdout: "" };
      },
      hc: async () => ({ code: 0, stdout: " ❯ 1. Yes\n   2. No (esc)\n" }),
    };
    const feed = createTranscriptFeed(host, { terminal: "vps/t1", machine: "vps", programKey: "claude", pid: 4242, cwd: "/repo" });

    assert.equal(await feed.refresh(), true);
    assert.equal(feed.state.reply, "First answer.");
    assert.equal(feed.state.prompt, "q");
    assert.equal(feed.state.source, "transcript");
    assert.equal(feed.folder(), "/home/u/.claude/projects/-repo");
    // pid, explicit id (none), then the cwd's candidate Claude project folders
    assert.deepEqual(calls[0], { name: "arbor-claude-locate", argv: ["4242", "", "-repo"], on: "vps" });

    // Unchanged size: one cheap call, no parse, no change
    assert.equal(await feed.refresh(), false);
    assert.equal(calls.filter((c) => c.name === "arbor-claude-locate").length, 1);

    // The file grew: the new turn's reply replaces the old one
    size = 180;
    body = ["", claudeUser("q2"), claudeAssistant({ type: "text", text: "Second answer." }), turnEnd()].join("\n");
    assert.equal(await feed.refresh(), true);
    assert.equal(feed.state.reply, "Second answer.");

    assert.equal(await feed.refreshMenu(), true);
    assert.deepEqual(feed.state.menu, [
      { key: "1", label: "Yes" },
      { key: "2", label: "No" },
    ]);
    assert.equal(typeof feed.state.blockedScreen, "string");
    assert.match(feed.state.blockedScreen, /Yes/);
    assert.equal(await feed.refreshMenu(), false);
    assert.equal(feed.clearMenu(), true);
    assert.equal(feed.state.blockedScreen, null);
    assert.equal(feed.clearMenu(), false);
  });

  it("marks a tail longer than the read window as partial, retries resolution no faster than every few seconds, and stops after close", async () => {
    let clock = 0;
    let resolves = 0;
    const host = {
      now: () => clock,
      exec: async (_cmd, args) => {
        if (scriptName(args) === "arbor-codex-locate") {
          resolves += 1;
          return { code: 4, stdout: "" };
        }
        return { code: 1, stdout: "" };
      },
    };
    const feed = createTranscriptFeed(host, { terminal: "t2", programKey: "codex", pid: 99, cwd: "/srv" });
    assert.equal(await feed.refresh(), false);
    assert.equal(await feed.refresh(), false);
    assert.equal(resolves, 1);
    clock = 10_000;
    await feed.refresh();
    assert.equal(resolves, 2);
    feed.close();
    clock = 20_000;
    await feed.refresh();
    assert.equal(resolves, 2);
    assert.ok(TRANSCRIPT_TAIL_BYTES >= 65_536);
  });

  it("shows the screen when there is no transcript to read, and asks Antigravity's adapter to locate by pid", async () => {
    const execs = [];
    const host = {
      now: () => 0,
      exec: async (_cmd, args) => {
        execs.push({ name: scriptName(args), argv: args.slice(3) });
        return { code: 4, stdout: "" };
      },
      hc: async (args) => ({ code: 0, stdout: args[0] === "read" ? "│ ✦ All set. │\n" : "" }),
    };
    const shell = createTranscriptFeed(host, { terminal: "t3", programKey: "", pid: 7 });
    assert.equal(await shell.refresh(), true);
    assert.equal(shell.state.source, "screen");
    assert.equal(shell.state.screen, "✦ All set.");
    assert.equal(execs.length, 0);

    const agy = createTranscriptFeed(host, { terminal: "t5", programKey: "antigravity", pid: 9, explicitId: null });
    await agy.refresh();
    // Presence-lock matching itself is exercised against a real process in arbor-agent-transcripts.test.js.
    assert.deepEqual(execs, [{ name: "arbor-agy-locate", argv: ["9", ""] }]);
    assert.equal(agy.state.source, "screen");
  });
});
