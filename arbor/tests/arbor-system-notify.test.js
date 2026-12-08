import { describe, it } from "node:test";
import assert from "node:assert/strict";

import {
  acquireSystemNotifier,
  createSystemNotifier,
} from "../mods/arbor-toast/core/system-notify.js";
import { buildPreviewToastPayloads } from "../mods/arbor-toast/core/toast-queue.js";
import { buildCollapsedToastPayload } from "../mods/arbor-toast/core/peek-window.js";

function makeTerminalRow(text, wrapped = false) {
  return {
    cells: [...text].map((ch) => ({ text: ch, wide: false })),
    wrapped,
  };
}

/**
 * 1-to-1 fake host port matching Herdr's `herdr.d.ts`.
 */
function createFakeHerdrHost(overrides = {}) {
  const sharedMap = new Map(Object.entries(overrides.shared ?? {}));
  const execCalls = [];
  const notifyCalls = [];
  const terminalRowCalls = [];

  let isChecking = overrides.checking ?? false;
  let winState =
    overrides.window !== undefined
      ? overrides.window
      : {
          platform: "macos",
          titlebar: "system",
          buttons: true,
          maximized: false,
          fullscreen: false,
          active: false,
          visible: true,
        };
  let nowMs = overrides.now ?? 10_000;
  let liveSpaces = overrides.spaces ?? [
    {
      id: "sp-1",
      index: 1,
      name: "my-app",
      named: false,
      folder: "/Users/alice/Projects/my-app",
      machine: null,
      branch: "feat/arbor-notify-93",
      active: true,
      status: "blocked",
      tabs: [
        {
          id: "tab-1",
          index: 1,
          name: "Claude Code",
          named: false,
          active: true,
          status: "blocked",
          panes: 1,
          zoomed: false,
          settled: false,
          settled_at: null,
          changed_at: 9_000,
          working_since: 5_000,
        },
        {
          id: "tab-2",
          index: 2,
          name: "Codex",
          named: false,
          active: false,
          status: "done",
          panes: 1,
          zoomed: false,
          settled: false,
          settled_at: null,
          changed_at: 9_500,
          working_since: 3_500,
        },
      ],
    },
  ];
  let livePanes = overrides.panes ?? [
    {
      pane: "p-1",
      terminal: "t-1",
      tab: "tab-1",
      title: "Fix system notify pipeline",
      name: null,
      cwd: "/Users/alice/Projects/my-app",
      branch: "feat/arbor-notify-93",
      status: "blocked",
      app: "claude-code",
      program: {
        key: "claude",
        name: "Claude Code",
        icon: null,
        tint: true,
        tile: null,
        color: null,
        shell: false,
        agent: true,
      },
      focused: true,
      zoomed: false,
      movable: false,
      program_background: null,
    },
    {
      pane: "p-2",
      terminal: "t-2",
      tab: "tab-2",
      title: "Run unit test suite",
      name: null,
      cwd: "/Users/alice/Projects/my-app",
      branch: "main",
      status: "done",
      app: "codex",
      program: {
        key: "codex",
        name: "Codex",
        icon: null,
        tint: true,
        tile: null,
        color: null,
        shell: false,
        agent: true,
      },
      focused: false,
      zoomed: false,
      movable: false,
      program_background: null,
    },
  ];
  let liveAgents = overrides.agents ?? [
    {
      address: "t-1",
      pane: "p-1",
      space: "sp-1",
      space_name: "my-app",
      tab: "tab-1",
      tab_index: 1,
      tab_name: "Claude Code",
      status: "blocked",
      since: 9_000,
      app: "claude-code",
      program: livePanes[0].program,
      title: "Fix system notify pipeline",
      pane_name: null,
      seq: 10,
      pinned: false,
      focused: true,
    },
    {
      address: "t-2",
      pane: "p-2",
      space: "sp-1",
      space_name: "my-app",
      tab: "tab-2",
      tab_index: 2,
      tab_name: "Codex",
      status: "done",
      since: 9_500,
      app: "codex",
      program: livePanes[1].program,
      title: "Run unit test suite",
      pane_name: null,
      seq: 11,
      pinned: false,
      focused: false,
    },
  ];
  let liveTerminals = overrides.terminals ?? [
    {
      address: "t-1",
      argv: ["claude"],
      state: "live",
      status: "blocked",
      status_ms: 9_000,
      parent: null,
      program: livePanes[0].program,
      report: { state: "blocked", kind: "approval", msg: "Allow git push?" },
      selection: null,
    },
    {
      address: "t-2",
      argv: ["codex"],
      state: "live",
      status: "done",
      status_ms: 9_500,
      duration_ms: 6_000,
      turn: 3,
      parent: null,
      program: livePanes[1].program,
      selection: null,
    },
  ];
  const rowsByTerminal = new Map(Object.entries(overrides.terminalRows ?? {}));

  const execImpl =
    overrides.exec ??
    (async (command, args = [], options = {}) => {
      if (command === "which" && args[0] === "terminal-notifier") {
        return { code: 1, stdout: "", stderr: "" };
      }
      return { code: 0, stdout: "", stderr: "" };
    });

  const host = {
    checking: () => isChecking,
    window: () => (winState ? { ...winState } : null),
    shared: (key) => sharedMap.get(key),
    setShared: (key, value) => {
      sharedMap.set(key, value);
      return null;
    },
    settings: () => ({ zoom: 1, ...(overrides.settings ?? {}) }),
    async exec(command, args = [], options = {}) {
      execCalls.push({ command, args: [...args], options: { ...options } });
      return execImpl(command, args, options);
    },
    terminalRows(terminal, from, count) {
      terminalRowCalls.push({ terminal, from, count });
      const lines = rowsByTerminal.get(terminal);
      if (!lines) return null;
      const rows = lines.map((line) =>
        typeof line === "string" ? makeTerminalRow(line) : line,
      );
      return {
        total: rows.length,
        rows: count === 0 ? [] : rows.slice(from, from + count),
      };
    },
    spaces: () => liveSpaces,
    panes: () => livePanes,
    agents: () => liveAgents,
    terminals: () => liveTerminals,
    home: () => overrides.home ?? "/Users/alice",
    notify: (payload) => {
      notifyCalls.push(payload);
      return "n-1";
    },
  };

  return {
    host,
    execCalls,
    notifyCalls,
    terminalRowCalls,
    sharedMap,
    now: () => nowMs,
    advance(ms) {
      nowMs += ms;
    },
    setWindow(next) {
      winState = next;
    },
    setChecking(val) {
      isChecking = Boolean(val);
    },
    setShared(key, value) {
      sharedMap.set(key, value);
    },
    setSpaces(next) {
      liveSpaces = next;
    },
    setPanes(next) {
      livePanes = next;
    },
    setAgents(next) {
      liveAgents = next;
    },
    setTerminals(next) {
      liveTerminals = next;
    },
    setTerminalRows(terminal, lines) {
      if (lines === null) rowsByTerminal.delete(terminal);
      else rowsByTerminal.set(terminal, lines);
    },
  };
}

describe("System Notification dispatcher — gating and high-signal event filtering", () => {
  it("suppresses all dispatches when checking(), window() is null, window().active is true, or systemNotifications is false", async () => {
    const blockedToast = {
      title: "Claude Code",
      body: "Allow git push?",
      level: "warning",
      action: { name: "pane.focus", args: { pane: "p-1" } },
    };

    const fake = createFakeHerdrHost();
    const notifier = createSystemNotifier(fake.host, { now: fake.now });

    // 1. checking() === true
    fake.setChecking(true);
    const rCheck = await notifier.notify(blockedToast);
    assert.equal(rCheck.ok, false);
    assert.equal(rCheck.state, "skipped");
    assert.equal(rCheck.reason, "checking");
    assert.equal(fake.execCalls.length, 0);
    fake.setChecking(false);

    // 2. window() === null
    fake.setWindow(null);
    const rNullWin = await notifier.notify(blockedToast);
    assert.equal(rNullWin.ok, false);
    assert.equal(rNullWin.reason, "no-window");
    assert.equal(fake.execCalls.length, 0);

    // 3. window().active === true
    fake.setWindow({ platform: "macos", active: true, visible: true });
    const rActive = await notifier.notify(blockedToast);
    assert.equal(rActive.ok, false);
    assert.equal(rActive.reason, "window-active");
    assert.equal(fake.execCalls.length, 0);

    // 4. systemNotifications === false even while unfocused
    fake.setWindow({ platform: "macos", active: false, visible: false });
    fake.setShared("herdr-works.arbor.settings", { locale: "en", systemNotifications: false });
    const rDisabled = await notifier.notify(blockedToast);
    assert.equal(rDisabled.ok, false);
    assert.equal(rDisabled.reason, "disabled");
    assert.equal(fake.execCalls.length, 0);
  });

  it("dispatches when unfocused regardless of window().visible (true or false) and defaults enabled when shared settings are absent", async () => {
    const fake = createFakeHerdrHost({
      window: { platform: "macos", active: false, visible: false },
    });
    const notifier = createSystemNotifier(fake.host, { now: fake.now });

    const r1 = await notifier.notify({
      title: "Claude Code",
      body: "Allow git push?",
      level: "warning",
      action: { name: "pane.focus", args: { pane: "p-1" } },
    });
    assert.equal(r1.ok, true);
    assert.equal(r1.state, "sent");

    fake.setWindow({ platform: "macos", active: false, visible: true });
    const r2 = await notifier.notify({
      title: "Codex",
      body: "Finished tests",
      level: "success",
      action: { name: "pane.focus", args: { pane: "p-2" } },
    });
    assert.equal(r2.ok, true);
    assert.equal(r2.state, "sent");
  });

  it("accepts Session blocked/done, remote login, and generic warning/error while rejecting generic info/success, previews, and Peek collapses", async () => {
    const fake = createFakeHerdrHost({
      window: { platform: "macos", active: false, visible: true },
    });
    const notifier = createSystemNotifier(fake.host, { now: fake.now });

    // Rejected generic info & success & omitted level
    for (const badGeneric of [
      { title: "Config sync", body: "Pulled 3 layouts", level: "info" },
      { title: "Saved", body: "Settings saved", level: "success" },
      { title: "Notice", body: "Plain message" },
    ]) {
      const res = await notifier.notify(badGeneric);
      assert.equal(res.ok, false);
      assert.equal(res.state, "skipped");
      assert.equal(res.reason, "filtered");
    }

    // Rejected preview payloads and Peek collapse payloads
    const previewPayloads = buildPreviewToastPayloads({ panes: fake.host.panes() }, "stack");
    for (const payload of previewPayloads) {
      const res = await notifier.notify({ ...payload, source: "preview" });
      assert.equal(res.ok, false);
      assert.equal(res.state, "skipped");
    }
    const previewSingle = buildPreviewToastPayloads({ panes: fake.host.panes() }, "single")[0];
    const rSinglePreview = await notifier.notify(previewSingle);
    assert.equal(rSinglePreview.ok, false);
    assert.equal(rSinglePreview.reason, "synthetic");

    const collapsed = buildCollapsedToastPayload({
      status: "blocked",
      workspaceName: "my-app",
      sessionTitle: "Fix system notify pipeline",
      terminal: "t-1",
      paneId: "p-1",
      oscMsg: "Allow git push?",
    });
    const rCollapsed = await notifier.notify(collapsed);
    assert.equal(rCollapsed.ok, false);
    assert.equal(rCollapsed.reason, "synthetic");
    assert.equal(fake.execCalls.length, 0);

    // Accepted: remote login, generic warning, generic error
    const rLogin = await notifier.notify({
      title: "Remote",
      body: "devbox needs login; run hc machine login devbox",
      level: "warning",
    });
    assert.equal(rLogin.ok, true);

    const rWarn = await notifier.notify({
      title: "Disk space",
      body: "Less than 2 GB free",
      level: "warning",
    });
    assert.equal(rWarn.ok, true);

    const rErr = await notifier.notify({
      title: "Sync failed",
      body: "Could not reach remote host",
      level: "error",
    });
    assert.equal(rErr.ok, true);
  });
});

describe("System Notification dispatcher — localized formatting, sync terminalRows & 160-char clamp", () => {
  it("formats Session blocked/done alerts with active locale, Workspace, Session Projection, branch, and remote machine", async () => {
    const fake = createFakeHerdrHost({
      shared: { "herdr-works.arbor.settings": { locale: "zh-CN", systemNotifications: true } },
      spaces: [
        {
          id: "sp-remote",
          index: 1,
          name: "herdr-core",
          named: false,
          folder: "/srv/herdr-core",
          machine: "devbox",
          branch: "release/v2",
          active: true,
          status: "done",
          tabs: [
            {
              id: "devbox/tab-1",
              index: 1,
              name: "Codex",
              named: false,
              active: true,
              status: "done",
              panes: 1,
              zoomed: false,
              settled: false,
              settled_at: null,
              changed_at: 9_000,
              working_since: 3_000,
            },
          ],
        },
      ],
      panes: [
        {
          pane: "devbox/p-1",
          terminal: "devbox/t-1",
          tab: "devbox/tab-1",
          title: "Audit remote sync",
          name: null,
          cwd: "/srv/herdr-core",
          branch: "release/v2",
          status: "done",
          app: "codex",
          program: { key: "codex", name: "Codex", icon: null, tint: true, tile: null, color: null, shell: false, agent: true },
          focused: true,
          zoomed: false,
          movable: false,
          program_background: null,
        },
      ],
      agents: [],
      terminals: [
        {
          address: "devbox/t-1",
          argv: ["codex"],
          state: "live",
          status: "done",
          status_ms: 9_000,
          duration_ms: 6_000,
          turn: 2,
          parent: null,
          program: { key: "codex", name: "Codex", icon: null, tint: true, tile: null, color: null, shell: false, agent: true },
          selection: null,
        },
      ],
    });

    const notifier = createSystemNotifier(fake.host, { now: fake.now });
    const res = await notifier.notify({
      title: "Codex",
      body: "",
      level: "success",
      action: { name: "pane.focus", args: { pane: "devbox/p-1" } },
    });
    assert.equal(res.ok, true);

    const script = fake.execCalls.find((c) => c.command === "osascript")?.args[1] ?? "";
    // zh-CN completed chip label ("已完成") + workspace ("herdr-core")
    assert.match(script, /with title "已完成 · herdr-core"/);
    // subtitle includes Session Projection title + branch + remote machine
    assert.match(script, /subtitle "Audit remote sync · release\/v2 · devbox"/);
    // zh-CN localized finished-in detail
    assert.match(script, /display notification "耗时 6s 完成 · 2 轮"/);
  });

  it("enriches blocked Session body synchronously from attached terminalRows even when window().visible is false, and never blocks on SSH when unattached", async () => {
    const fake = createFakeHerdrHost({
      window: { platform: "macos", active: false, visible: false },
      terminals: [
        {
          address: "t-1",
          argv: ["claude"],
          state: "live",
          status: "blocked",
          status_ms: 9_000,
          parent: null,
          program: { key: "claude", name: "Claude Code", icon: null, tint: true, tile: null, color: null, shell: false, agent: true },
          report: { state: "blocked", kind: "permission", msg: "" },
          selection: null,
        },
        {
          address: "devbox/t-remote",
          argv: ["claude"],
          state: "live",
          status: "blocked",
          status_ms: 9_100,
          parent: null,
          program: { key: "claude", name: "Claude Code", icon: null, tint: true, tile: null, color: null, shell: false, agent: true },
          report: { state: "blocked", kind: "question", msg: "" },
          selection: null,
        },
      ],
      panes: [
        {
          pane: "p-1",
          terminal: "t-1",
          tab: "tab-1",
          title: "Run deploy",
          name: null,
          cwd: "/Users/alice/Projects/my-app",
          branch: null,
          status: "blocked",
          app: "claude-code",
          program: { key: "claude", name: "Claude Code", icon: null, tint: true, tile: null, color: null, shell: false, agent: true },
          focused: true,
          zoomed: false,
          movable: false,
          program_background: null,
        },
        {
          pane: "devbox/p-remote",
          terminal: "devbox/t-remote",
          tab: "tab-2",
          title: "Remote check",
          name: null,
          cwd: "/srv/api",
          branch: "main",
          status: "blocked",
          app: "claude-code",
          program: { key: "claude", name: "Claude Code", icon: null, tint: true, tile: null, color: null, shell: false, agent: true },
          focused: false,
          zoomed: false,
          movable: false,
          program_background: null,
        },
      ],
      agents: [],
      terminalRows: {
        "t-1": [
          "────────────────────────",
          "\x1b[33mPermission: Allow npm publish to registry?\x1b[0m",
        ],
      },
    });

    const notifier = createSystemNotifier(fake.host, { now: fake.now });

    // Local attached terminal with visible: false -> reads terminalRows synchronously & strips ANSI + kind prefix!
    const rLocal = await notifier.notify({
      title: "Claude Code",
      body: "Needs you",
      level: "warning",
      action: { name: "pane.focus", args: { pane: "p-1" } },
    });
    assert.equal(rLocal.ok, true);
    assert.ok(fake.terminalRowCalls.length > 0);
    const localScript = fake.execCalls.filter((c) => c.command === "osascript")[0].args[1];
    assert.match(localScript, /with title "Permission · my-app"/);
    assert.match(localScript, /subtitle "Run deploy · feat\/arbor-notify-93"/);
    assert.match(localScript, /display notification "Allow npm publish to registry\?"/);

    // Remote unattached terminal -> terminalRows returns null, dispatches immediately with localized fallback and ZERO hc/ssh execs
    const rRemote = await notifier.notify({
      title: "Claude Code",
      body: "",
      level: "warning",
      action: { name: "pane.focus", args: { pane: "devbox/p-remote" } },
    });
    assert.equal(rRemote.ok, true);
    const remoteScript = fake.execCalls.filter((c) => c.command === "osascript")[1].args[1];
    assert.match(remoteScript, /display notification "Waiting for your response"/);
    assert.equal(
      fake.execCalls.some((c) => c.command === "hc" || c.command === "ssh" || Boolean(c.options?.on)),
      false,
    );
  });

  it("clamps long notification bodies strictly to <= 160 characters and formats remote login alerts", async () => {
    const fake = createFakeHerdrHost({
      shared: { "herdr-works.arbor.settings": { locale: "ja", systemNotifications: true } },
    });
    const notifier = createSystemNotifier(fake.host, { now: fake.now });

    const longBody = `${"A".repeat(220)}\nsecond line`;
    const rLong = await notifier.notify({
      title: "Build Error\nignored second line",
      body: longBody,
      level: "error",
    });
    assert.equal(rLong.ok, true);
    const errScript = fake.execCalls.filter((c) => c.command === "osascript")[0].args[1];
    const bodyMatch = /display notification "([^"]*)" with title "([^"]*)"/.exec(errScript);
    assert.ok(bodyMatch, `unexpected osascript: ${errScript}`);
    assert.equal(bodyMatch[2], "Build Error");
    assert.equal(bodyMatch[1].length, 160);
    assert.equal(bodyMatch[1].endsWith("…"), true);

    const rLogin = await notifier.notify({
      title: "Remote",
      body: "gpu-01 needs login; run hc machine login gpu-01",
      level: "warning",
    });
    assert.equal(rLogin.ok, true);
    const loginScript = fake.execCalls.filter((c) => c.command === "osascript")[1].args[1];
    assert.match(loginScript, /display notification "hc machine login gpu-01"/);
    assert.match(loginScript, /with title "gpu-01/);
  });

  it("extracts only the first non-empty line for multi-line generic warning and error bodies", async () => {
    const fake = createFakeHerdrHost();
    const notifier = createSystemNotifier(fake.host, { now: fake.now });

    const rWarn = await notifier.notify({
      title: "Config Sync Warning",
      body: "Push conflict on themes/custom.json\nRun git pull to inspect\nDetails omitted",
      level: "warning",
    });
    assert.equal(rWarn.ok, true);

    const rErr = await notifier.notify({
      title: "Build Failed",
      body: "\n   \r\nCargo check exited with code 101\r\nerror[E0308]: mismatched types",
      level: "error",
    });
    assert.equal(rErr.ok, true);

    const scripts = fake.execCalls
      .filter((c) => c.command === "osascript")
      .map((c) => c.args[1]);
    assert.equal(scripts.length, 2);
    assert.equal(
      scripts[0],
      'display notification "Push conflict on themes/custom.json" with title "Config Sync Warning"',
    );
    assert.equal(
      scripts[1],
      'display notification "Cargo check exited with code 101" with title "Build Failed"',
    );
  });
});

describe("System Notification dispatcher — macOS native bridge, allowlist/escaping, fallback & platform adapters", () => {
  it("lazily probes and caches terminal-notifier, passes -group without -sound, and builds allowlisted shell-escaped -execute click actions", async () => {
    const fake = createFakeHerdrHost({
      exec: async (command, args) => {
        if (command === "which" && args[0] === "terminal-notifier") {
          return { code: 0, stdout: "/opt/homebrew/bin/terminal-notifier\n", stderr: "" };
        }
        return { code: 0, stdout: "", stderr: "" };
      },
    });

    const notifier = createSystemNotifier(fake.host, { now: fake.now });

    // First Session alert: probes `which terminal-notifier` once, then dispatches with allowlisted pane.focus
    const r1 = await notifier.notify({
      title: "Claude Code",
      body: "Allow git push?",
      level: "warning",
      action: { name: "pane.focus", args: { pane: "p-1" } },
    });
    assert.equal(r1.ok, true);
    assert.equal(r1.state, "sent");
    assert.equal(r1.backend, "terminal-notifier");

    // Second alert: reuses cached probe (NO second `which` call!)
    const r2 = await notifier.notify({
      title: "Codex",
      body: "Finished tests",
      level: "success",
      action: { name: "pane.focus", args: { pane: "p-2" } },
    });
    assert.equal(r2.ok, true);
    assert.equal(r2.backend, "terminal-notifier");

    const whichCalls = fake.execCalls.filter((c) => c.command === "which");
    assert.equal(whichCalls.length, 1);
    assert.deepEqual(whichCalls[0].args, ["terminal-notifier"]);
    assert.equal(whichCalls[0].options.timeout, 4_000);
    assert.equal(whichCalls[0].options.on, undefined);

    const tnCalls = fake.execCalls.filter((c) => c.command === "terminal-notifier");
    assert.equal(tnCalls.length, 2);

    const args1 = tnCalls[0].args;
    assert.equal(tnCalls[0].options.timeout, 4_000);
    assert.equal(tnCalls[0].options.on, undefined);
    assert.equal(args1.includes("-sound"), false, "must NEVER pass -sound");
    assert.equal(args1[args1.indexOf("-title") + 1], "Approval · my-app");
    assert.equal(
      args1[args1.indexOf("-subtitle") + 1],
      "Fix system notify pipeline · feat/arbor-notify-93",
    );
    assert.equal(args1[args1.indexOf("-message") + 1], "Allow git push?");
    assert.ok(args1.includes("-group"));
    assert.ok(args1[args1.indexOf("-group") + 1].length > 0);
    assert.ok(args1.includes("-execute"));
    const execCmd1 = args1[args1.indexOf("-execute") + 1];
    assert.equal(
      execCmd1,
      `open -a Herdr && herdr-app do 'pane.focus' '{"pane":"p-1"}'`,
    );

    // Generic warning with non-allowlisted action must NOT emit -execute
    const rGeneric = await notifier.notify({
      title: "Disk warning",
      body: "Low disk space",
      level: "warning",
      action: { name: "terminal.kill", args: { terminal: "t-1" } },
    });
    assert.equal(rGeneric.ok, true);
    const genericCall = fake.execCalls.filter((c) => c.command === "terminal-notifier")[2];
    assert.equal(genericCall.args.includes("-execute"), false);
    assert.equal(genericCall.args.includes("-subtitle"), false);
  });

  it("safely POSIX-escapes single quotes and shell metacharacters in allowlisted focus action targets without interpolating title or body", async () => {
    const weirdPaneId = `devbox/p'$(touch /tmp/pwned);echo "hi"`;
    const fake = createFakeHerdrHost({
      panes: [
        {
          pane: weirdPaneId,
          terminal: "t-weird",
          tab: "tab-1",
          title: `$(rm -rf /) 'evil'`,
          name: null,
          cwd: "/Users/alice/Projects/my-app",
          branch: "main",
          status: "blocked",
          app: "claude-code",
          program: { key: "claude", name: "Claude Code", icon: null, tint: true, tile: null, color: null, shell: false, agent: true },
          focused: true,
          zoomed: false,
          movable: false,
          program_background: null,
        },
      ],
      agents: [],
      terminals: [
        {
          address: "t-weird",
          argv: ["claude"],
          state: "live",
          status: "blocked",
          status_ms: 9_000,
          parent: null,
          program: { key: "claude", name: "Claude Code", icon: null, tint: true, tile: null, color: null, shell: false, agent: true },
          report: { state: "blocked", kind: "approval", msg: `Run $(whoami) 'now'?` },
          selection: null,
        },
      ],
      exec: async (command, args) => {
        if (command === "which" && args[0] === "terminal-notifier") {
          return { code: 0, stdout: "/usr/local/bin/terminal-notifier\n", stderr: "" };
        }
        return { code: 0, stdout: "", stderr: "" };
      },
    });

    const notifier = createSystemNotifier(fake.host, { now: fake.now });
    const res = await notifier.notify({
      title: `$(rm -rf /)`,
      body: `Run $(whoami) 'now'?`,
      level: "warning",
      action: { name: "pane.focus", args: { pane: weirdPaneId, injected: "evil" } },
    });
    assert.equal(res.ok, true);
    const tnCall = fake.execCalls.find((c) => c.command === "terminal-notifier");
    const execCmd = tnCall.args[tnCall.args.indexOf("-execute") + 1];
    // Never includes unallowed extra keys or user/agent title/body
    assert.equal(execCmd.includes("injected"), false);
    assert.equal(execCmd.includes("whoami"), false);
    assert.equal(execCmd.includes("rm -rf"), false);
    // Single quote inside JSON payload is escaped via '\'' inside single-quoted POSIX arg
    const expectedJson = JSON.stringify({ pane: weirdPaneId });
    const expectedEscaped = `'${expectedJson.replace(/'/g, "'\\''")}'`;
    assert.equal(execCmd, `open -a Herdr && herdr-app do 'pane.focus' ${expectedEscaped}`);
  });

  it("falls back silently to osascript when terminal-notifier exits non-zero or rejects, and escapes AppleScript literals strictly without sound", async () => {
    let tnBehavior = "nonzero";
    const fake = createFakeHerdrHost({
      exec: async (command, args) => {
        if (command === "which" && args[0] === "terminal-notifier") {
          return { code: 0, stdout: "/opt/homebrew/bin/terminal-notifier\n", stderr: "" };
        }
        if (command === "terminal-notifier") {
          if (tnBehavior === "nonzero") {
            return { code: 1, stdout: "", stderr: "notification center denied" };
          }
          throw new Error("spawn ENOENT");
        }
        return { code: 0, stdout: "", stderr: "" };
      },
    });

    const notifier = createSystemNotifier(fake.host, { now: fake.now });

    // Non-zero terminal-notifier -> falls back to osascript
    const r1 = await notifier.notify({
      title: `Warn "quote" \\ slash`,
      body: `Line 1\t"quoted" \\ \x00\x07end\nignored second line`,
      level: "warning",
    });
    assert.equal(r1.ok, true);
    assert.equal(r1.state, "sent");
    assert.equal(r1.backend, "osascript");

    const osa1 = fake.execCalls.find((c) => c.command === "osascript");
    assert.ok(osa1);
    assert.equal(osa1.options.timeout, 4_000);
    assert.equal(osa1.options.on, undefined);
    assert.equal(osa1.args[0], "-e");
    assert.equal(osa1.args[1].includes("sound name"), false);
    assert.equal(osa1.args[1].includes("subtitle"), false);
    assert.equal(
      osa1.args[1],
      'display notification "Line 1 \\"quoted\\" \\\\ end" with title "Warn \\"quote\\" \\\\ slash"',
    );

    // Rejecting terminal-notifier -> falls back cleanly to osascript and caches unavailable
    tnBehavior = "throw";
    const r2 = await notifier.notify({
      title: "Second error",
      body: "Crash recovery",
      level: "error",
    });
    assert.equal(r2.ok, true);
    assert.equal(r2.backend, "osascript");
    assert.equal(fake.notifyCalls.length, 0);
  });

  it("acts as a clean zero-exec no-op on Linux and routes Windows through powershell.exe WinRT bridge", async () => {
    const linuxFake = createFakeHerdrHost({
      window: { platform: "linux", active: false, visible: true },
    });
    const linuxNotifier = createSystemNotifier(linuxFake.host, { now: linuxFake.now });
    const rLinux = await linuxNotifier.notify({
      title: "Sync failed",
      body: "Remote unreachable",
      level: "error",
    });
    assert.equal(rLinux.ok, false);
    assert.equal(rLinux.state, "unsupported");
    assert.equal(linuxFake.execCalls.length, 0);

    const winFake = createFakeHerdrHost({
      window: { platform: "windows", active: false, visible: true },
    });
    const winNotifier = createSystemNotifier(winFake.host, { now: winFake.now });
    const rWin = await winNotifier.notify({
      title: "Sync failed",
      body: "Remote unreachable",
      level: "error",
    });
    assert.equal(rWin.ok, true);
    assert.equal(rWin.state, "sent");
    assert.equal(rWin.backend, "powershell-winrt");
    assert.equal(winFake.execCalls.length, 1);
    assert.equal(winFake.execCalls[0].command, "powershell.exe");
  });
});

describe("System Notification dispatcher — cooldown, concurrency, burst cap, fail-silent, close() & sendTest()", () => {
  it("suppresses identical per-target notifications within 5s, allows changed content immediately, and re-allows after 5s", async () => {
    const fake = createFakeHerdrHost();
    const notifier = createSystemNotifier(fake.host, { now: fake.now });

    const toast = {
      title: "Disk warning",
      body: "90% full",
      level: "warning",
    };

    const r1 = await notifier.notify(toast);
    assert.equal(r1.ok, true);

    // Same target + identical content at +2s -> suppressed by cooldown
    fake.advance(2_000);
    const r2 = await notifier.notify(toast);
    assert.equal(r2.ok, false);
    assert.equal(r2.state, "skipped");
    assert.equal(r2.reason, "cooldown");

    // Same target + changed content at +2.5s -> allowed immediately for group update
    fake.advance(500);
    const r3 = await notifier.notify({
      ...toast,
      body: "95% full",
    });
    assert.equal(r3.ok, true);

    // Identical content to r3 at +4.999s -> still suppressed
    fake.advance(4_999);
    const r4 = await notifier.notify({
      ...toast,
      body: "95% full",
    });
    assert.equal(r4.ok, false);
    assert.equal(r4.reason, "cooldown");

    // At +5.000s -> allowed again
    fake.advance(1);
    const r5 = await notifier.notify({
      ...toast,
      body: "95% full",
    });
    assert.equal(r5.ok, true);

    const osaCalls = fake.execCalls.filter((c) => c.command === "osascript");
    assert.equal(osaCalls.length, 3);
  });

  it("caps concurrent exec processes to 2 and enforces burst cap of 4 per 5s window while evicting oldest lower-priority overflow", async () => {
    let activeExecs = 0;
    let maxConcurrentExecs = 0;
    const pendingOsascript = [];

    const fake = createFakeHerdrHost({
      exec: async (command, args) => {
        if (command === "which") {
          return { code: 1, stdout: "", stderr: "" };
        }
        activeExecs += 1;
        maxConcurrentExecs = Math.max(maxConcurrentExecs, activeExecs);
        return new Promise((resolve) => {
          pendingOsascript.push({
            script: args[1],
            finish: () => {
              activeExecs -= 1;
              resolve({ code: 0, stdout: "", stderr: "" });
            },
          });
        });
      },
    });

    const notifier = createSystemNotifier(fake.host, { now: fake.now });

    const flushMicrotasks = () => new Promise((r) => setTimeout(r, 0));

    // Warm the lazy `which` probe first and advance 6s so burst window starts clean at 0.
    const warmPromise = notifier.notify({ title: "Warm", body: "init", level: "warning" });
    await flushMicrotasks();
    assert.equal(pendingOsascript.length, 1);
    pendingOsascript.shift().finish();
    await warmPromise;
    fake.advance(6_000);

    // Fire 6 distinct alerts simultaneously while exec is slow:
    // Alerts 1, 2: warning (start immediately -> slots 1 & 2)
    // Alerts 3, 4: done Session / warning (queued in slots 3 & 4)
    // Alert 5: error (higher priority than queued 3 / 4 -> evicts oldest lower-priority queued item!)
    // Alert 6: warning (same priority as remaining lowest -> dropped by burst cap)
    const p1 = notifier.notify({ title: "W1", body: "body 1", level: "warning" });
    const p2 = notifier.notify({ title: "W2", body: "body 2", level: "warning" });
    const p3 = notifier.notify({
      title: "Codex",
      body: "Done 3",
      level: "success",
      action: { name: "pane.focus", args: { pane: "p-2" } },
    });
    const p4 = notifier.notify({ title: "W4", body: "body 4", level: "warning" });
    const p5 = notifier.notify({ title: "ERR5", body: "critical 5", level: "error" });
    const p6 = notifier.notify({ title: "W6", body: "body 6", level: "warning" });

    await flushMicrotasks();
    assert.equal(pendingOsascript.length, 2, "must never exceed 2 concurrent exec spawns");
    assert.equal(maxConcurrentExecs, 2);

    // Finish first two -> next two (ERR5 prioritized + W4) start!
    pendingOsascript.shift().finish();
    pendingOsascript.shift().finish();
    await flushMicrotasks();
    assert.equal(pendingOsascript.length, 2);
    assert.equal(maxConcurrentExecs, 2);

    const drainedScripts = pendingOsascript.map((p) => p.script);
    assert.equal(
      drainedScripts.some((s) => s.includes("ERR5")),
      true,
      "higher-priority error must survive burst overflow by evicting oldest lower-priority queued item",
    );
    assert.equal(
      drainedScripts.some((s) => s.includes("Done 3")),
      false,
      "oldest lower-priority queued done notification should be evicted",
    );

    pendingOsascript.shift().finish();
    pendingOsascript.shift().finish();

    const results = await Promise.all([p1, p2, p3, p4, p5, p6]);
    assert.equal(results.filter((r) => r.ok).length, 4);
    assert.equal(results[2].ok, false);
    assert.equal(results[2].reason, "burst-overflow");
    assert.equal(results[5].ok, false);
    assert.equal(results[5].reason, "burst-cap");

    // Advance 5s -> window clears and new notifications dispatch again
    fake.advance(5_001);
    const p7 = notifier.notify({ title: "After window", body: "fresh", level: "warning" });
    await flushMicrotasks();
    assert.equal(pendingOsascript.length, 1);
    pendingOsascript.shift().finish();
    const r7 = await p7;
    assert.equal(r7.ok, true);
  });

  it("fails silently on background errors without throwing or calling notify(), and close() discards pending and in-flight callbacks cleanly", async () => {
    const releaseInFlightList = [];
    const fake = createFakeHerdrHost({
      exec: async (command) => {
        if (command === "which") {
          return { code: 0, stdout: "/opt/homebrew/bin/terminal-notifier\n", stderr: "" };
        }
        if (command === "terminal-notifier") {
          return new Promise((resolve) => {
            releaseInFlightList.push(() => resolve({ code: 1, stdout: "", stderr: "boom" }));
          });
        }
        return { code: 1, stdout: "", stderr: "osascript error" };
      },
    });

    // 1. Background failure returns structured failed result, never throws, never calls host.notify()
    const failFake = createFakeHerdrHost({
      exec: async () => {
        throw new Error("spawn failure");
      },
    });
    const failNotifier = createSystemNotifier(failFake.host, { now: failFake.now });
    const failRes = await failNotifier.notify({
      title: "Oops",
      body: "Failed alert",
      level: "error",
    });
    assert.equal(failRes.ok, false);
    assert.equal(failRes.state, "failed");
    assert.equal(failFake.notifyCalls.length, 0);

    // 2. close() cancels queued items and ignores in-flight completion without running osascript fallback
    const notifier = createSystemNotifier(fake.host, { now: fake.now });
    const pInFlight = notifier.notify({ title: "Alert 1", body: "one", level: "error" });
    const pQueued1 = notifier.notify({ title: "Alert 2", body: "two", level: "error" });
    const pQueued2 = notifier.notify({ title: "Alert 3", body: "three", level: "error" });

    // Allow `which` to resolve so in-flight `terminal-notifier` calls start (slots 1 & 2) while alert 3 stays queued
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(releaseInFlightList.length, 2);

    notifier.close();
    assert.equal(notifier.isClosed(), true);

    // Settle in-flight terminal-notifier failures AFTER close() -> must NOT invoke osascript fallback or drain alert 3!
    while (releaseInFlightList.length > 0) {
      releaseInFlightList.shift()();
    }
    const [r1, r2, r3] = await Promise.all([pInFlight, pQueued1, pQueued2]);
    assert.equal(r1.reason, "closed");
    assert.equal(r2.reason, "closed");
    assert.equal(r3.reason, "closed");
    assert.equal(
      fake.execCalls.some((c) => c.command === "osascript"),
      false,
      "must not invoke osascript fallback after close()",
    );

    // Post-close notify is a zero-exec no-op
    const callsAfterClose = fake.execCalls.length;
    const rAfter = await notifier.notify({ title: "Late", body: "late", level: "error" });
    assert.equal(rAfter.reason, "closed");
    assert.equal(fake.execCalls.length, callsAfterClose);
  });

  it("exposes sendTest() bypassing focus, settings toggle, cooldown, and burst cap, and manages VM singleton lifecycle via acquireSystemNotifier", async () => {
    const fake = createFakeHerdrHost({
      window: { platform: "macos", active: true, visible: true },
      shared: { "herdr-works.arbor.settings": { locale: "en", systemNotifications: false } },
    });
    const notifier = createSystemNotifier(fake.host, { now: fake.now });

    // Background notify is blocked because window is active and toggle is false
    const rBg = await notifier.notify({ title: "Blocked", body: "test", level: "error" });
    assert.equal(rBg.ok, false);

    // sendTest() succeeds even when focused + disabled + called repeatedly back-to-back (no cooldown/burst block)
    const t1 = await notifier.sendTest({
      title: "Arbor",
      subtitle: "System Notifications",
      body: "Working!",
    });
    assert.deepEqual(t1, { ok: true, state: "sent", backend: "osascript", reason: null });

    const t2 = await notifier.sendTest({
      title: "Arbor",
      subtitle: "System Notifications",
      body: "Working!",
    });
    assert.equal(t2.ok, true);
    assert.equal(t2.state, "sent");

    // On Linux, sendTest() reports structured unsupported
    fake.setWindow({ platform: "linux", active: true, visible: true });
    const tLinux = await notifier.sendTest();
    assert.equal(tLinux.ok, false);
    assert.equal(tLinux.state, "unsupported");
    assert.equal(tLinux.backend, "none");

    // VM singleton: reuses open instance, recreates cleanly after close()
    const fakeRoot = {};
    const s1 = acquireSystemNotifier(fake.host, { now: fake.now }, fakeRoot);
    const s2 = acquireSystemNotifier(fake.host, { now: fake.now }, fakeRoot);
    assert.equal(s1, s2);
    s1.close();
    const s3 = acquireSystemNotifier(fake.host, { now: fake.now }, fakeRoot);
    assert.notEqual(s3, s1);
    assert.equal(s3.isClosed(), false);
  });

  it("supports all 4 allowlisted focus actions (pane.focus, agent.focus, tab.select, space.select) and shares a single cold-cache which probe across concurrent dispatches", async () => {
    let releaseWhich;
    const fake = createFakeHerdrHost({
      shared: {
        "herdr-works.arbor.dockContext": {
          sessions: [
            {
              key: "tab-2",
              tabId: "tab-2",
              spaceId: "sp-1",
              paneId: "p-2",
              address: "t-2",
              workspaceKey: "local:/Users/alice/Projects/my-app",
              workspaceName: "my-app",
              title: "Run unit test suite",
              status: "done",
            },
          ],
          workspaces: [],
        },
      },
      exec: async (command, args) => {
        if (command === "which" && args[0] === "terminal-notifier") {
          return new Promise((resolve) => {
            releaseWhich = () =>
              resolve({ code: 0, stdout: "/opt/homebrew/bin/terminal-notifier\n", stderr: "" });
          });
        }
        return { code: 0, stdout: "", stderr: "" };
      },
    });
    const notifier = createSystemNotifier(fake.host, { now: fake.now });

    // Launch two dispatches simultaneously on a cold cache -> must spawn ONLY ONE `which` call!
    const pAgent = notifier.notify({
      title: "Claude Code",
      body: "Allow git push?",
      level: "warning",
      action: { name: "agent.focus", args: { terminal: "t-1" } },
    });
    const pTab = notifier.notify({
      title: "Codex",
      body: "Done!",
      level: "success",
      action: { name: "tab.select", args: { id: "tab-2" } },
    });

    await new Promise((r) => setTimeout(r, 0));
    assert.equal(fake.execCalls.filter((c) => c.command === "which").length, 1);
    releaseWhich();

    const [rAgent, rTab] = await Promise.all([pAgent, pTab]);
    assert.equal(rAgent.ok, true);
    assert.equal(rTab.ok, true);

    const rSpace = await notifier.notify({
      title: "Space alert",
      body: "Needs attention",
      level: "warning",
      action: { name: "space.select", args: { id: "sp-1" } },
    });
    assert.equal(rSpace.ok, true);

    const execCmds = fake.execCalls
      .filter((c) => c.command === "terminal-notifier")
      .map((c) => c.args[c.args.indexOf("-execute") + 1]);

    assert.equal(execCmds[0], `open -a Herdr && herdr-app do 'agent.focus' '{"terminal":"t-1"}'`);
    assert.equal(execCmds[1], `open -a Herdr && herdr-app do 'tab.select' '{"id":"tab-2"}'`);
    assert.equal(execCmds[2], `open -a Herdr && herdr-app do 'space.select' '{"id":"sp-1"}'`);
  });
});
