import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildLaunchCommand } from "../mods/arbor-sidebar/core/quick-launch.js";
import { resolvePeekHeaderViewModel } from "../mods/arbor-toast/core/peek-window.js";
import { projectSession as sidebarProjectSession } from "../mods/arbor-sidebar/core/session-projection.js";
import { projectSession as dockProjectSession } from "../mods/arbor-dock/core/session-projection.js";
import { projectSession as toastProjectSession } from "../mods/arbor-toast/core/session-projection.js";
import {
  formatPaletteShortcut as statusFormatPaletteShortcut,
  formatShortcut as statusFormatShortcut,
} from "../mods/arbor-status/core/telemetry-row.js";
import {
  formatPaletteShortcut as paneFormatPaletteShortcut,
  formatShortcut as paneFormatShortcut,
} from "../mods/arbor-pane/core/telemetry-row.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const modsDir = path.resolve(__dirname, "..", "mods");

const CLAUDE = { key: "claude", name: "Claude Code", agent: true, shell: false };
const CODEX = { key: "codex", name: "Codex", agent: true, shell: false };
const ZSH = { key: "zsh", name: "zsh", agent: false, shell: true };

describe("0.1.20 runtime — agents().since precedence in Peek header", () => {
  const now = 1_700_000_200_000;
  const baseProps = {
    role: "peek-header",
    overlay: "ov-1",
    terminal: "t1",
    spaceId: "s1",
    tabId: "tab1",
    paneId: "p1",
  };

  it("prefers liveAgent.since over tab.working_since, terminal.status_ms, and tab.changed_at while working or blocked", () => {
    const workingVm = resolvePeekHeaderViewModel(baseProps, {
      now,
      spaces: [
        {
          id: "s1",
          folder: "/repo",
          tabs: [
            {
              id: "tab1",
              status: "working",
              working_since: now - 180_000,
              changed_at: now - 120_000,
              settled_at: now - 90_000,
            },
          ],
        },
      ],
      panes: [{ pane: "p1", terminal: "t1", tab: "tab1", status: "working", program: CLAUDE }],
      agents: [{ address: "t1", pane: "p1", tab: "tab1", status: "working", since: now - 25_000, program: CLAUDE }],
      terminals: [{ address: "t1", status: "working", status_ms: now - 60_000 }],
    });
    assert.equal(workingVm.status, "working");
    assert.equal(workingVm.elapsedLabel, "25s");
    assert.equal(workingVm.needsLiveTick, true);

    const blockedVm = resolvePeekHeaderViewModel(baseProps, {
      now,
      spaces: [
        {
          id: "s1",
          folder: "/repo",
          tabs: [{ id: "tab1", status: "blocked", changed_at: now - 90_000, settled_at: now - 80_000 }],
        },
      ],
      panes: [{ pane: "p1", terminal: "t1", tab: "tab1", status: "blocked", program: CLAUDE }],
      agents: [{ address: "t1", pane: "p1", tab: "tab1", status: "blocked", since: now - 15_000, program: CLAUDE }],
      terminals: [{ address: "t1", status: "blocked", status_ms: now - 50_000 }],
    });
    assert.equal(blockedVm.status, "blocked");
    assert.equal(blockedVm.elapsedLabel, "15s");
    assert.equal(blockedVm.needsLiveTick, true);
  });

  it("uses ownerAgent.since for headless Child Terminals when liveAgent is absent", () => {
    const childVm = resolvePeekHeaderViewModel(
      { role: "peek-header", overlay: "ov-child", terminal: "t_sub" },
      {
        now,
        spaces: [{ id: "s1", folder: "/repo", tabs: [{ id: "tab1", status: "working", working_since: now - 120_000 }] }],
        panes: [{ pane: "p1", terminal: "t1", tab: "tab1", status: "working", program: CLAUDE }],
        agents: [{ address: "t1", pane: "p1", tab: "tab1", status: "working", since: now - 35_000, program: CLAUDE }],
        terminals: [
          { address: "t1", status: "working" },
          { address: "t_sub", parent: "t1", status: "working", status_ms: now - 75_000 },
        ],
      },
    );
    assert.equal(childVm.elapsedLabel, "35s");
    assert.equal(childVm.needsLiveTick, true);
  });

  it("falls back cleanly across invalid or missing agent.since values to tab.working_since / status_ms / changed_at / settled_at", () => {
    for (const badSince of [null, undefined, 0, -1000, NaN, Infinity, -Infinity, "1700000100000"]) {
      const vm = resolvePeekHeaderViewModel(baseProps, {
        now,
        spaces: [
          {
            id: "s1",
            folder: "/repo",
            tabs: [{ id: "tab1", status: "working", working_since: now - 42_000 }],
          },
        ],
        panes: [{ pane: "p1", terminal: "t1", tab: "tab1", status: "working" }],
        agents: [{ address: "t1", pane: "p1", tab: "tab1", status: "working", since: badSince }],
        terminals: [{ address: "t1", status: "working" }],
      });
      assert.equal(vm.elapsedLabel, "42s", `bad since=${String(badSince)} must fall back to tab.working_since`);
      assert.equal(vm.needsLiveTick, true);
    }

    // Falls back to tab.settled_at when agent.since, working_since, status_ms, and changed_at are all missing
    const settledFallback = resolvePeekHeaderViewModel(baseProps, {
      now,
      spaces: [{ id: "s1", folder: "/repo", tabs: [{ id: "tab1", status: "blocked", settled_at: now - 33_000 }] }],
      panes: [{ pane: "p1", terminal: "t1", tab: "tab1", status: "blocked" }],
      agents: [{ address: "t1", pane: "p1", tab: "tab1", status: "blocked", since: null }],
      terminals: [{ address: "t1", status: "blocked" }],
    });
    assert.equal(settledFallback.elapsedLabel, "33s");
    assert.equal(settledFallback.needsLiveTick, true);

    // Future agent.since never renders a negative duration
    const futureVm = resolvePeekHeaderViewModel(baseProps, {
      now,
      spaces: [{ id: "s1", folder: "/repo", tabs: [{ id: "tab1", status: "working" }] }],
      panes: [{ pane: "p1", terminal: "t1", tab: "tab1", status: "working" }],
      agents: [{ address: "t1", pane: "p1", tab: "tab1", status: "working", since: now + 5_000 }],
      terminals: [{ address: "t1", status: "working" }],
    });
    assert.equal(futureVm.elapsedLabel, null);
    assert.equal(futureVm.needsLiveTick, true);
  });

  it("uses agent.since for done status both as end timestamp with working_since and as fallback elapsed time without duration", () => {
    const doneWithStart = resolvePeekHeaderViewModel(baseProps, {
      now,
      spaces: [
        {
          id: "s1",
          folder: "/repo",
          tabs: [{ id: "tab1", status: "done", working_since: now - 100_000, changed_at: now - 10_000 }],
        },
      ],
      panes: [{ pane: "p1", terminal: "t1", tab: "tab1", status: "done" }],
      agents: [{ address: "t1", pane: "p1", tab: "tab1", status: "done", since: now - 60_000 }],
      terminals: [{ address: "t1", status: "done" }],
    });
    // (now - 60_000) - (now - 100_000) = 40s (uses agent.since rather than tab.changed_at = 90s)
    assert.equal(doneWithStart.elapsedLabel, "40s");
    assert.equal(doneWithStart.needsLiveTick, false);

    const doneSinceOnly = resolvePeekHeaderViewModel(baseProps, {
      now,
      spaces: [{ id: "s1", folder: "/repo", tabs: [{ id: "tab1", status: "done", changed_at: now - 90_000 }] }],
      panes: [{ pane: "p1", terminal: "t1", tab: "tab1", status: "done" }],
      agents: [{ address: "t1", pane: "p1", tab: "tab1", status: "done", since: now - 18_000 }],
      terminals: [{ address: "t1", status: "done" }],
    });
    assert.equal(doneSinceOnly.elapsedLabel, "18s");
    assert.equal(doneSinceOnly.needsLiveTick, false);
  });
});

describe("0.1.20 runtime — unnamed agent tabs & session-projection exit behavior", () => {
  const openSpaces = [
    { id: "sp-1", folder: "/Users/alice/Projects/api", machine: null, tabs: [{ id: "tab-1" }] },
  ];
  const openPanes = [{ pane: "p-1", tab: "tab-1", cwd: "/Users/alice/Projects/api" }];

  it("omits name/tab on normal agent launches while preserving explicit names for resumed or explicitly named sessions", () => {
    const normalOpen = buildLaunchCommand({
      target: { folder: "/Users/alice/Projects/api", machine: null },
      mode: "agent",
      agent: { key: "claude", name: "Claude Code", run: ["claude"] },
      spaces: openSpaces,
      panes: openPanes,
    });
    assert.deepEqual(normalOpen, {
      cmd: "tab.new",
      args: { space: "sp-1", folder: "/Users/alice/Projects/api", argv: ["claude"] },
    });
    assert.equal("name" in normalOpen.args, false);

    const normalDormant = buildLaunchCommand({
      target: { folder: "/Users/alice/Projects/fresh", machine: null },
      mode: "agent",
      agent: { key: "codex", name: "Codex", run: ["codex"] },
      spaces: openSpaces,
      panes: openPanes,
    });
    assert.deepEqual(normalDormant, {
      cmd: "space.new",
      args: { folder: "/Users/alice/Projects/fresh", machine: "", argv: ["codex"] },
    });
    assert.equal("tab" in normalDormant.args, false);

    // Whitespace-only name is ignored
    const blankName = buildLaunchCommand({
      target: { folder: "/Users/alice/Projects/api", machine: null },
      mode: "agent",
      agent: { key: "claude", name: "Claude Code", run: ["claude"] },
      name: "   ",
      spaces: openSpaces,
      panes: openPanes,
    });
    assert.equal("name" in blankName.args, false);

    // Explicit name (resumed history session) is preserved on both tab.new and space.new
    const explicitOpen = buildLaunchCommand({
      target: { folder: "/Users/alice/Projects/api", machine: null },
      mode: "resume",
      argv: ["claude", "--resume", "uuid-1"],
      name: "  Refactor OAuth  ",
      spaces: openSpaces,
      panes: openPanes,
    });
    assert.deepEqual(explicitOpen, {
      cmd: "tab.new",
      args: {
        space: "sp-1",
        folder: "/Users/alice/Projects/api",
        name: "Refactor OAuth",
        argv: ["claude", "--resume", "uuid-1"],
      },
    });

    const explicitDormant = buildLaunchCommand({
      target: { folder: "/Users/alice/Projects/fresh", machine: "vps" },
      mode: "resume",
      argv: ["codex", "resume", "uuid-2"],
      name: "Fix WAL lock",
      spaces: openSpaces,
      panes: openPanes,
    });
    assert.deepEqual(explicitDormant, {
      cmd: "space.new",
      args: {
        folder: "/Users/alice/Projects/fresh",
        machine: "vps",
        tab: "Fix WAL lock",
        argv: ["codex", "resume", "uuid-2"],
      },
    });
  });

  it("tracks active program while running and reverts cleanly to shell/live title on exit for unnamed tabs while preserving ADR 0007 overrides", () => {
    const unnamedTab = { id: "tab1", name: "2", named: false, status: "idle" };

    for (const project of [sidebarProjectSession, dockProjectSession, toastProjectSession]) {
      // 1. Agent running with generic path title -> shows active agent program name
      const runningGeneric = project(unnamedTab, {
        panes: [{ pane: "p1", tab: "tab1", terminal: "t1", title: "~/repo", status: "working", program: CLAUDE }],
        agents: [{ address: "t1", pane: "p1", tab: "tab1", status: "working", title: "~/repo", program: CLAUDE, seq: 1 }],
      });
      assert.equal(runningGeneric.title, "Claude Code");

      // 2. Agent running with telling title -> shows cleaned telling title
      const runningTelling = project(unnamedTab, {
        panes: [{ pane: "p1", tab: "tab1", terminal: "t1", title: "⏳ Ship 0.1.20", status: "working", program: CLAUDE }],
        agents: [{ address: "t1", pane: "p1", tab: "tab1", status: "working", title: "⏳ Ship 0.1.20", program: CLAUDE, seq: 2 }],
      });
      assert.equal(runningTelling.title, "Ship 0.1.20");

      // 3. Agent exits back to shell -> reverts cleanly to shell program name (no stale agent name lock-in)
      const exitedToShell = project(unnamedTab, {
        panes: [{ pane: "p1", tab: "tab1", terminal: "t1", title: "~/repo", status: null, program: ZSH }],
        agents: [],
      });
      assert.equal(exitedToShell.title, "zsh");
      assert.equal(exitedToShell.leadAgent, null);

      // 4. Shell runs another command with telling live title -> shows live title
      const shellLive = project(unnamedTab, {
        panes: [{ pane: "p1", tab: "tab1", terminal: "t1", title: "node --test", status: null, program: ZSH }],
        agents: [],
      });
      assert.equal(shellLive.title, "node --test");

      // 5. Explicit ADR 0007 Title Override persists across agent running and exit
      const renamedTab = { id: "tab1", name: "Release prep", named: true, status: "idle" };
      assert.equal(
        project(renamedTab, {
          panes: [{ pane: "p1", tab: "tab1", terminal: "t1", title: "Ship 0.1.20", status: "working", program: CODEX }],
          explicitName: "Release prep",
        }).title,
        "Release prep",
      );
      assert.equal(
        project(renamedTab, {
          panes: [{ pane: "p1", tab: "tab1", terminal: "t1", title: "~/repo", status: null, program: ZSH }],
          explicitName: "Release prep",
        }).title,
        "Release prep",
      );

      // 6. Clearing a rename (named: false) ignores any stale explicitName
      assert.equal(
        project(unnamedTab, {
          panes: [{ pane: "p1", tab: "tab1", terminal: "t1", title: "~/repo", status: null, program: ZSH }],
          explicitName: "Release prep",
        }).title,
        "zsh",
      );
    }

    // All three mirrored copies of session-projection.js must be byte-identical
    const spFiles = ["arbor-sidebar", "arbor-dock", "arbor-toast"].map((mod) =>
      fs.readFileSync(path.join(modsDir, mod, "core", "session-projection.js"), "utf8"),
    );
    assert.equal(spFiles[1], spFiles[0]);
    assert.equal(spFiles[2], spFiles[0]);
  });
});

describe("0.1.20 runtime — full 0.1.19 shortcut formatting in telemetry-row.js", () => {
  const palette = (keys) => [{ section: "global", keys, action: "app.palette" }];

  it("formats secondary, super, win, fn, uppercase implicit shift, and multi-stroke chords for macOS and non-macOS", () => {
    // secondary resolves to platform (⌘) on macOS and control (Ctrl) on Linux/Windows
    assert.equal(statusFormatPaletteShortcut(palette("secondary-p"), "macos"), "⌘P commands");
    assert.equal(statusFormatPaletteShortcut(palette("secondary-p"), "linux"), "Ctrl P commands");
    assert.equal(statusFormatPaletteShortcut(palette("secondary-p"), "windows"), "Ctrl P commands");

    // super / win / cmd map to platform (⌘ on macOS, Super on Linux/Windows)
    assert.equal(statusFormatPaletteShortcut(palette("super-k"), "macos"), "⌘K commands");
    assert.equal(statusFormatPaletteShortcut(palette("super-k"), "linux"), "Super K commands");
    assert.equal(statusFormatPaletteShortcut(palette("win-k"), "macos"), "⌘K commands");
    assert.equal(statusFormatPaletteShortcut(palette("win-k"), "windows"), "Super K commands");

    // fn modifier
    assert.equal(statusFormatPaletteShortcut(palette("fn-f1"), "macos"), "FnF1 commands");
    assert.equal(statusFormatPaletteShortcut(palette("fn-f1"), "linux"), "Fn F1 commands");

    // Uppercase single ASCII letter implies shift (and deduplicates explicit shift)
    assert.equal(statusFormatPaletteShortcut(palette("cmd-P"), "macos"), "⇧⌘P commands");
    assert.equal(statusFormatPaletteShortcut(palette("secondary-P"), "macos"), "⇧⌘P commands");
    assert.equal(statusFormatPaletteShortcut(palette("secondary-P"), "linux"), "Ctrl ⇧ P commands");
    assert.equal(statusFormatPaletteShortcut(palette("shift-P"), "macos"), "⇧P commands");
    assert.equal(statusFormatPaletteShortcut(palette("shift-P"), "linux"), "⇧ P commands");

    // Canonical modifier order: control, alt, shift, platform, function
    assert.equal(statusFormatPaletteShortcut(palette("fn-cmd-shift-alt-ctrl-p"), "macos"), "⌃⌥⇧⌘FnP commands");
    assert.equal(
      statusFormatPaletteShortcut(palette("fn-cmd-shift-alt-ctrl-p"), "linux"),
      "Ctrl Alt ⇧ Super Fn P commands",
    );

    // Multi-stroke chords separated by whitespace
    assert.equal(statusFormatPaletteShortcut(palette("ctrl-a p"), "macos"), "⌃A, P commands");
    assert.equal(statusFormatPaletteShortcut(palette("ctrl-a p"), "linux"), "Ctrl A, P commands");
    assert.equal(statusFormatPaletteShortcut(palette("secondary-k   P"), "macos"), "⌘K, ⇧P commands");
    assert.equal(statusFormatPaletteShortcut(palette("secondary-k\tP"), "windows"), "Ctrl K, ⇧ P commands");
  });

  it("handles hyphen key, special key labels, key->char syntax, option alias, modifier-only strokes, and malformed strokes", () => {
    assert.equal(statusFormatShortcut("cmd--", true), "⌘-");
    assert.equal(statusFormatShortcut("ctrl--", false), "Ctrl -");
    assert.equal(statusFormatShortcut("-", true), "-");
    assert.equal(statusFormatShortcut("escape", true), "Esc");
    assert.equal(statusFormatShortcut("ctrl-pageup", false), "Ctrl Page Up");
    assert.equal(statusFormatShortcut("alt-pagedown", true), "⌥Page Down");
    assert.equal(statusFormatShortcut("option-p", true), "⌥P");
    assert.equal(statusFormatShortcut("option-p", false), "Alt P");
    assert.equal(statusFormatShortcut("cmd-k->l", true), "⌘K");
    assert.equal(statusFormatShortcut("ctrl-shift", true), "⌃⇧");
    assert.equal(statusFormatShortcut("ctrl-shift", false), "Ctrl ⇧");
    assert.equal(statusFormatShortcut("ctrl-a-b", true), "ctrl-a-b");
    assert.equal(statusFormatShortcut("", true), "");
    assert.equal(statusFormatShortcut(null, false), "");

    // Mirror parity between arbor-status and arbor-pane
    assert.equal(
      paneFormatPaletteShortcut(palette("secondary-P ctrl-k"), "linux"),
      statusFormatPaletteShortcut(palette("secondary-P ctrl-k"), "linux"),
    );
    assert.equal(paneFormatShortcut("super-P", false), statusFormatShortcut("super-P", false));
    const statusSrc = fs.readFileSync(path.join(modsDir, "arbor-status", "core", "telemetry-row.js"), "utf8");
    const paneSrc = fs.readFileSync(path.join(modsDir, "arbor-pane", "core", "telemetry-row.js"), "utf8");
    assert.equal(paneSrc, statusSrc);
  });
});
