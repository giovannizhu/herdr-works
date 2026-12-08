import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  createToastTailReader,
  dispatchToastAction,
  formatBlockedKind as toastFormatBlockedKind,
  resolveToastViewModel,
} from "../mods/arbor-toast/core/toast-model.js";
import {
  DEFAULT_URGENT_TIMEOUT_MS,
  TOAST_FLOATING_EDGE_INSET_PX,
  TOAST_STACK_BOTTOM_OFFSET_PX,
  TOAST_STACK_CLEARANCE_PX,
  buildPreviewToastPayloads,
  computeNextExpiryDelayMs,
  dismissToastById,
  enqueueToastPayload,
  normalizeToastQueue,
  pauseToastHover,
  pruneExpiredToasts,
  resumeToastHover,
} from "../mods/arbor-toast/core/toast-queue.js";
import { cleanLiveTitle } from "../mods/arbor-toast/core/session-projection.js";
import { formatBlockedKind as sidebarFormatBlockedKind } from "../mods/arbor-sidebar/core/attention.js";
import { createArborController } from "../mods/arbor-sidebar/core/controller.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const arborDir = path.resolve(__dirname, "..");

function stripLeadingComments(src) {
  return src.replace(/^(?:\s*\/\/[^\n]*\n)+/, "").trim();
}

describe("arbor-toast — accent parity & layout wiring", () => {
  it("wires root toast slot in layouts/arbor.json to arbor-toast and keeps accent.js identical across all 3 mods", () => {
    const layout = JSON.parse(
      fs.readFileSync(path.join(arborDir, "layouts", "arbor.json"), "utf8"),
    );
    assert.equal(layout.toast, "arbor-toast");

    const sidebarAccent = stripLeadingComments(
      fs.readFileSync(path.join(arborDir, "mods", "arbor-sidebar", "core", "accent.js"), "utf8"),
    );
    const dockAccent = stripLeadingComments(
      fs.readFileSync(path.join(arborDir, "mods", "arbor-dock", "core", "accent.js"), "utf8"),
    );
    const toastAccent = stripLeadingComments(
      fs.readFileSync(path.join(arborDir, "mods", "arbor-toast", "core", "accent.js"), "utf8"),
    );

    assert.equal(dockAccent, sidebarAccent);
    assert.equal(toastAccent, sidebarAccent);

    // Title cleaning comes from the mirrored Session Projection (byte parity:
    // arbor-session-projection.test.js); the toast copy strips status marks the same way.
    for (const [sample, cleaned] of [
      ["[ ! ] Allow bash: git status", "Allow bash: git status"],
      ["[ . ] Migrate billing table", "Migrate billing table"],
      ["✋ Claude Code", "Claude Code"],
      ["⏳ Refactoring", "Refactoring"],
      ["🚀 Ship v1.0", "🚀 Ship v1.0"],
    ]) {
      assert.equal(cleanLiveTitle(sample), cleaned);
    }
    for (const kind of ["permission", "question", "auth", "authentication", "rate_limit", ""]) {
      assert.equal(toastFormatBlockedKind(kind), sidebarFormatBlockedKind(kind));
    }
  });
});

describe("arbor-toast — login & generic notification fallbacks", () => {
  it("preserves remote machine login regex, copyable command, and dismiss action", () => {
    const vm = resolveToastViewModel(
      {
        title: "Remote machine",
        body: "devbox-01 needs login; run hc machine login devbox-01",
        level: "warning",
        overlay: "ov-login",
      },
      {},
    );

    assert.equal(vm.kind, "login");
    assert.equal(vm.machine, "devbox-01");
    assert.equal(vm.title, "devbox-01 needs a login: run");
    assert.equal(vm.command, "hc machine login devbox-01");
    assert.equal(vm.overlay, "ov-login");
  });

  it("renders compact generic capsule without dual session buttons when notify() does not target a live session", () => {
    const vm = resolveToastViewModel(
      {
        title: "Config synced\nextra line",
        body: "Pulled 3 layouts\nsecond line",
        level: "error",
        fitHeight: false,
        action: { name: "app.settings", args: {} },
        overlay: "ov-gen",
      },
      { spaces: [], panes: [], agents: [], terminals: [] },
    );

    assert.equal(vm.kind, "generic");
    assert.equal(vm.dotToken, "ansi1");
    assert.equal(vm.fitHeight, false);
    assert.equal(vm.singleLineTitle, "Config synced");
    assert.equal(vm.singleLineBody, "Pulled 3 layouts");

    const calls = [];
    dispatchToastAction(vm.cardAction, {
      run: (name, args) => calls.push(["run", name, args]),
      closeOverlay: (id) => calls.push(["close", id]),
    });
    assert.deepEqual(calls, [
      ["run", "app.settings", {}],
      ["close", "ov-gen"],
    ]);
  });
});

describe("arbor-toast — live Session & Workspace enrichment", () => {
  it("resolves Workspace Accent, Workspace name, branch, remote machine, and cleaned Session title via dockContext and Child Terminal parent chain", () => {
    // Child Terminal t_sub whose parent is t1 inside a linked worktree affiliated to Workspace "my-app"
    const vm = resolveToastViewModel(
      {
        title: "✋ Claude Code",
        body: "Needs your permission",
        level: "warning",
        action: { name: "agent.focus", args: { terminal: "vps/t_sub" } },
        overlay: "ov-sub",
      },
      {
        spaces: [
          {
            id: "vps/s1",
            name: "worktree-toast",
            named: false,
            folder: "/home/dev/.worktrees/toast",
            machine: "vps",
            branch: "feat/arbor-toast",
            active: false,
            status: "blocked",
            tabs: [{ id: "vps/tab1", index: 1, name: "1", named: false, active: true, status: "blocked" }],
          },
        ],
        panes: [
          {
            pane: "vps/p1",
            terminal: "vps/t1",
            tab: "vps/tab1",
            title: "⏳ Implementing arbor-toast",
            cwd: "/home/dev/.worktrees/toast",
            branch: "feat/arbor-toast",
            status: "working",
            program: { key: "claude", name: "Claude Code", icon: "icons/claude.svg", tint: true, agent: true },
          },
        ],
        agents: [],
        terminals: [
          {
            address: "vps/t1",
            status: "working",
            title: "⏳ Implementing arbor-toast",
            program: { key: "claude", name: "Claude Code", icon: "icons/claude.svg", tint: true, agent: true },
          },
          {
            address: "vps/t_sub",
            parent: "vps/t1",
            status: "blocked",
            title: "[ ! ] Audit test coverage",
            program: { key: "claude", name: "Claude Code", icon: "icons/claude.svg", tint: true, agent: true },
            report: { kind: "permission", msg: "Run node --test arbor/tests/arbor-toast.test.js" },
          },
        ],
        dockContext: {
          workspaces: [
            {
              key: "vps:/home/dev/my-app",
              name: "my-app",
              folder: "/home/dev/my-app",
              machine: "vps",
              accentKey: "teal",
              accentCustom: true,
              inlineBranch: "feat/arbor-toast",
            },
          ],
          sessions: [
            {
              key: "vps/tab1",
              tabId: "vps/tab1",
              spaceId: "vps/s1",
              paneId: "vps/p1",
              address: "vps/t1",
              workspaceKey: "vps:/home/dev/my-app",
              workspaceName: "my-app",
              accentKey: "teal",
              branch: "feat/arbor-toast",
              machine: "vps",
              title: "Implementing arbor-toast",
              status: "working",
              program: { key: "claude", name: "Claude Code", icon: "icons/claude.svg", tint: true, agent: true },
            },
          ],
        },
      },
    );

    assert.equal(vm.kind, "session");
    assert.equal(vm.status, "blocked");
    assert.equal(vm.workspaceName, "my-app");
    assert.equal(vm.accentKey, "teal");
    assert.equal(vm.branch, "feat/arbor-toast");
    assert.equal(vm.machine, "vps");
    assert.equal(vm.sessionTitle, "Audit test coverage");
    assert.equal(vm.terminal, "vps/t_sub");
    assert.equal(vm.canPeek, true);
  });

  it("falls back to spaces/panes/agents and herdr-works.arbor.registry custom accent + worktree mapping when dockContext is absent", () => {
    const vm = resolveToastViewModel(
      {
        title: "Codex",
        body: "",
        level: "info",
        action: { name: "pane.focus", args: { pane: "p9" } },
        overlay: "ov-cold",
      },
      {
        spaces: [
          {
            id: "s9",
            name: "wt-fix",
            named: false,
            folder: "/Users/alex/.worktrees/repo-wt",
            machine: null,
            branch: "fix/header",
            active: false,
            status: "done",
            tabs: [{ id: "tab9", index: 1, name: "1", named: false, active: true, status: "done" }],
          },
        ],
        panes: [
          {
            pane: "p9",
            terminal: "t9",
            tab: "tab9",
            title: "[ . ] Polish header spacing",
            cwd: "/Users/alex/.worktrees/repo-wt",
            branch: "fix/header",
            status: "done",
            program: { key: "codex", name: "Codex", icon: "icons/codex.svg", tint: true, agent: true },
          },
        ],
        agents: [
          {
            address: "t9",
            pane: "p9",
            space: "s9",
            tab: "tab9",
            status: "done",
            title: "[ . ] Polish header spacing",
            program: { key: "codex", name: "Codex", icon: "icons/codex.svg", tint: true, agent: true },
          },
        ],
        terminals: [{ address: "t9", status: "done", title: "[ . ] Polish header spacing" }],
        registry: {
          version: 1,
          workspaces: {
            "local:/Users/alex/repo": {
              key: "local:/Users/alex/repo",
              machine: null,
              folder: "/Users/alex/repo",
              name: "repo-main",
              accentColor: "coral",
              worktrees: ["/Users/alex/.worktrees/repo-wt"],
            },
          },
        },
      },
    );

    assert.equal(vm.kind, "session");
    assert.equal(vm.status, "done");
    assert.equal(vm.workspaceName, "repo-main");
    assert.equal(vm.accentKey, "coral");
    assert.equal(vm.branch, "fix/header");
    assert.equal(vm.machine, null);
    assert.equal(vm.sessionTitle, "Polish header spacing");
    assert.equal(vm.terminal, "t9");
  });

  it("prefers authoritative LWW workspaceColors from herdr-works.arbor.registry over stale dockContext accents", () => {
    const vm = resolveToastViewModel(
      {
        title: "Codex",
        body: "Done",
        level: "success",
        action: { name: "pane.focus", args: { pane: "vps/p1" } },
        overlay: "ov-lww",
      },
      {
        spaces: [{ id: "vps/s1", name: "app", folder: "/home/alice/src/app", machine: "vps", tabs: [{ id: "vps/tab1", status: "done" }] }],
        panes: [{ pane: "vps/p1", terminal: "vps/t1", tab: "vps/tab1", cwd: "/home/alice/src/app", status: "done" }],
        agents: [],
        terminals: [{ address: "vps/t1", status: "done" }],
        dockContext: {
          workspaces: [{ key: "vps:/home/alice/src/app", name: "app", folder: "/home/alice/src/app", machine: "vps", accentKey: "rose" }],
          sessions: [{ tabId: "vps/tab1", paneId: "vps/p1", address: "vps/t1", workspaceKey: "vps:/home/alice/src/app", accentKey: "rose" }],
        },
        registry: {
          version: 1,
          workspaces: {
            "vps:/home/alice/src/app": {
              key: "vps:/home/alice/src/app",
              machine: "vps",
              folder: "/home/alice/src/app",
              name: "app",
              accentIdentity: "github.com/acme/app",
            },
          },
          workspaceColors: {
            "github.com/acme/app": { color: "amber", updatedAt: 42 },
          },
        },
      },
    );
    assert.equal(vm.kind, "session");
    assert.equal(vm.accentKey, "amber");
  });

  it("omits machine label on local Sessions (null, empty string, or 'local') while preserving remote SSH machine names", () => {
    for (const localMachine of [null, "", "   ", "local", "Local"]) {
      const vm = resolveToastViewModel(
        {
          title: "Claude Code",
          body: "Needs you",
          level: "warning",
          action: { name: "pane.focus", args: { pane: "p-local" } },
          overlay: "ov-local",
        },
        {
          spaces: [
            {
              id: "s-local",
              name: "arbor",
              folder: "/Users/dev/arbor",
              machine: localMachine,
              branch: "main",
              tabs: [{ id: "tab-local", status: "blocked" }],
            },
          ],
          panes: [
            {
              pane: "p-local",
              terminal: "t-local",
              tab: "tab-local",
              cwd: "/Users/dev/arbor",
              branch: "main",
              status: "blocked",
              title: "Refine toast layout",
            },
          ],
          terminals: [{ address: "t-local", status: "blocked" }],
        },
      );
      assert.equal(vm.kind, "session");
      assert.equal(vm.machine, null, `expected local machine ${JSON.stringify(localMachine)} to normalize to null`);
    }

    // Empty dockSession.machine should fall through to remote space.machine
    const remoteVm = resolveToastViewModel(
      {
        title: "Codex",
        body: "Done",
        level: "success",
        action: { name: "pane.focus", args: { pane: "vps/p-rem" } },
        overlay: "ov-rem",
      },
      {
        spaces: [
          {
            id: "vps/s-rem",
            name: "herdr-core",
            folder: "/srv/herdr-core",
            machine: "vps",
            branch: "main",
            tabs: [{ id: "vps/tab-rem", status: "done" }],
          },
        ],
        panes: [
          {
            pane: "vps/p-rem",
            terminal: "vps/t-rem",
            tab: "vps/tab-rem",
            cwd: "/srv/herdr-core",
            branch: "main",
            status: "done",
            title: "Sync daemon",
          },
        ],
        terminals: [{ address: "vps/t-rem", status: "done" }],
        dockContext: {
          workspaces: [],
          sessions: [
            {
              key: "vps/tab-rem",
              tabId: "vps/tab-rem",
              spaceId: "vps/s-rem",
              paneId: "vps/p-rem",
              address: "vps/t-rem",
              workspaceKey: "vps:/srv/herdr-core",
              workspaceName: "herdr-core",
              machine: "",
              status: "done",
            },
          ],
        },
      },
    );
    assert.equal(remoteVm.kind, "session");
    assert.equal(remoteVm.machine, "vps");
  });
});

describe("arbor-toast — blocked prompt chip & snippet fallback priority", () => {
  it("formats blocked chip (Permission / Question / Auth / Needs you) and deduplicates chip prefix from OSC 7501 message", () => {
    const vm = resolveToastViewModel(
      {
        title: "Claude Code",
        body: "my-app · Needs you",
        level: "warning",
        action: { name: "pane.focus", args: { pane: "p1" } },
        overlay: "ov-1",
      },
      {
        spaces: [{ id: "s1", name: "my-app", folder: "/repo", machine: null, tabs: [{ id: "tab1", status: "blocked" }] }],
        panes: [{ pane: "p1", terminal: "t1", tab: "tab1", cwd: "/repo", status: "blocked", title: "Fix auth" }],
        terminals: [
          {
            address: "t1",
            status: "blocked",
            report: { kind: "permission", msg: "Permission: Allow bash: git status" },
          },
        ],
      },
    );

    assert.equal(vm.status, "blocked");
    assert.equal(vm.chipLabel, "Permission");
    assert.equal(vm.detailText, "Allow bash: git status");
    assert.equal(vm.primaryLabel, undefined);
    assert.deepEqual(vm.cardAction, vm.primaryAction);
    assert.equal(vm.canPeek, true);
    assert.equal(vm.needsTailRead, false);
  });

  it("falls back to async hc read --lines 6 when OSC 7501 msg is absent and props.body is boilerplate, skipping headless check", async () => {
    const hcCalls = [];
    const reader = createToastTailReader({
      hc: async (args) => {
        hcCalls.push(args);
        return {
          code: 0,
          stdout: "\x1b[33m───────\x1b[0m\n  Do you want to proceed with migration? (y/n)  \n",
        };
      },
    });

    const baseSnapshot = {
      spaces: [{ id: "s1", name: "arbor", folder: "/repo", machine: null, tabs: [{ id: "tab1", status: "blocked" }] }],
      panes: [{ pane: "p1", terminal: "t2", tab: "tab1", cwd: "/repo", status: "blocked", title: "Run migration" }],
      terminals: [{ address: "t2", status: "blocked", status_ms: 500 }],
    };

    const vmBefore = resolveToastViewModel(
      {
        title: "Codex",
        body: "arbor · Needs you",
        level: "warning",
        action: { name: "pane.focus", args: { pane: "p1" } },
        overlay: "ov-2",
      },
      { ...baseSnapshot, tailTextByKey: reader.snapshot() },
    );

    assert.equal(vmBefore.chipLabel, "Needs you");
    assert.equal(vmBefore.detailText, "Waiting for your response");
    assert.equal(vmBefore.needsTailRead, true);

    // Guarded when checking or no window
    const skipped = await reader.ensure(vmBefore, { checking: true, hasWindow: false, visible: true });
    assert.equal(skipped, false);
    assert.equal(hcCalls.length, 0);

    // Live window fetches once and caches per terminal transition key
    const updated = await reader.ensure(vmBefore, { checking: false, hasWindow: true, visible: true });
    assert.equal(updated, true);
    assert.deepEqual(hcCalls, [["read", "t2", "--lines", "6"]]);

    const vmAfter = resolveToastViewModel(
      {
        title: "Codex",
        body: "arbor · Needs you",
        level: "warning",
        action: { name: "pane.focus", args: { pane: "p1" } },
        overlay: "ov-2",
      },
      { ...baseSnapshot, tailTextByKey: reader.snapshot() },
    );
    assert.equal(vmAfter.detailText, "Do you want to proceed with migration? (y/n)");
    assert.equal(vmAfter.needsTailRead, false);

    // Cached on repeat call
    const repeat = await reader.ensure(vmAfter, { checking: false, hasWindow: true, visible: true });
    assert.equal(repeat, false);
    assert.equal(hcCalls.length, 1);
  });
});

describe("arbor-toast — done Session duration & streamlined card-focus + compact Peek action routing", () => {
  it("formats Completed chip, concise elapsed duration, card-body focus click, compact Peek, and Dismiss without dual bottom pill labels", () => {
    const now = 1_700_000_125_000;
    const vm = resolveToastViewModel(
      {
        title: "Antigravity",
        body: "arbor · Done",
        level: "success",
        action: { name: "pane.focus", args: { pane: "p5" } },
        overlay: "ov-done",
      },
      {
        now,
        spaces: [
          {
            id: "s5",
            name: "arbor",
            folder: "/Users/dev/arbor",
            machine: null,
            branch: "main",
            tabs: [
              {
                id: "tab5",
                status: "done",
                working_since: now - 125_000, // 2m 5s
                changed_at: now - 1_000,
              },
            ],
          },
        ],
        panes: [
          {
            pane: "p5",
            terminal: "t5",
            tab: "tab5",
            cwd: "/Users/dev/arbor",
            branch: "main",
            status: "done",
            title: "Add capsule toast mod",
            program: { key: "antigravity", name: "Antigravity", icon: "icons/antigravity.svg", tint: false, agent: true },
          },
        ],
        terminals: [{ address: "t5", status: "done", turn: 4 }],
      },
    );

    assert.equal(vm.kind, "session");
    assert.equal(vm.status, "done");
    assert.equal(vm.chipLabel, "Completed");
    assert.equal(vm.elapsedLabel, "2m");
    assert.equal(vm.detailText, "Finished in 2m · 4 turns");
    assert.equal(vm.primaryLabel, undefined);
    assert.equal(vm.canPeek, true);
    assert.deepEqual(vm.cardAction, vm.primaryAction);

    const calls = [];
    const host = {
      run: (name, args) => calls.push(["run", name, args]),
      openPeekWindow: (spec) => calls.push(["openPeekWindow", spec.terminal]),
      dismissQueueItem: (id) => calls.push(["dismissQueue", id]),
      closeOverlay: (id) => calls.push(["close", id]),
    };

    dispatchToastAction(vm.peekAction, host);
    dispatchToastAction(vm.cardAction, host);
    dispatchToastAction(vm.dismissAction, host);

    assert.deepEqual(calls, [
      ["openPeekWindow", "t5"],
      ["close", "ov-done"],
      ["run", "pane.focus", { pane: "p5" }],
      ["close", "ov-done"],
      ["close", "ov-done"],
    ]);
  });

  it("falls back cleanly to Ready for review when elapsed duration is unavailable and omits Peek when no live terminal exists", () => {
    const vm = resolveToastViewModel(
      {
        title: "Claude Code",
        body: "Done",
        level: "info",
        action: { name: "pane.focus", args: { pane: "p6" } },
        overlay: "ov-done-plain",
      },
      {
        spaces: [{ id: "s6", name: "arbor", folder: "/Users/dev/arbor", tabs: [{ id: "tab6", status: "done" }] }],
        panes: [{ pane: "p6", terminal: null, tab: "tab6", cwd: "/Users/dev/arbor", status: "done", title: "Write tests" }],
        terminals: [],
      },
    );

    assert.equal(vm.status, "done");
    assert.equal(vm.chipLabel, "Completed");
    assert.equal(vm.elapsedLabel, null);
    assert.equal(vm.detailText, "Ready for review");
    assert.equal(vm.primaryLabel, undefined);
    assert.equal(vm.canPeek, false);
    assert.equal(vm.peekAction, null);
    assert.deepEqual(vm.cardAction.action, { name: "pane.focus", args: { pane: "p6" } });
  });

  it("preserves working -> done durationMs via arbor-sidebar dockContext even after tab.working_since clears to null, strips '<Program> needs you', matches space.select, and keeps non-focus / idle info notifications generic", () => {
    const sharedMap = new Map();
    const ctrl = createArborController(
      {
        home: () => "/Users/dev",
        appHome: () => "/Users/dev/.config/herdr-app",
        shared: (k) => sharedMap.get(k),
        setShared: (k, v) => sharedMap.set(k, v),
        setAgentOrder() {},
      },
      { storageOptions: { readOnly: true } },
    );

    const t0 = 1_700_000_000_000;
    ctrl.sync({
      now: t0 + 10_000,
      spaces: [
        {
          id: "s1",
          name: "arbor",
          folder: "/Users/dev/arbor",
          branch: "feat/toast",
          tabs: [{ id: "tab1", index: 1, name: "1", status: "working", working_since: t0 }],
        },
      ],
      panes: [
        {
          pane: "p1",
          terminal: "t1",
          tab: "tab1",
          cwd: "/Users/dev/arbor",
          branch: "feat/toast",
          status: "working",
          title: "Run full suite",
          program: { key: "claude", name: "Claude Code", icon: "icons/claude.svg", tint: true, agent: true },
        },
      ],
      agents: [],
      terminals: [{ address: "t1", status: "working" }],
    });

    // Agent finishes after 3m (180s): Herdr clears working_since -> null and sets changed_at
    const doneSpaces = [
      {
        id: "s1",
        name: "arbor",
        folder: "/Users/dev/arbor",
        branch: "feat/toast",
        tabs: [{ id: "tab1", index: 1, name: "1", status: "done", working_since: null, changed_at: t0 + 180_000 }],
      },
    ];
    const donePanes = [
      {
        pane: "p1",
        terminal: "t1",
        tab: "tab1",
        cwd: "/Users/dev/arbor",
        branch: "feat/toast",
        status: "done",
        title: "Run full suite",
        program: { key: "claude", name: "Claude Code", icon: "icons/claude.svg", tint: true, agent: true },
      },
    ];
    ctrl.sync({
      now: t0 + 180_000,
      spaces: doneSpaces,
      panes: donePanes,
      agents: [],
      terminals: [{ address: "t1", status: "done", turn: 3 }],
    });

    const vmSpace = resolveToastViewModel(
      {
        title: "Run full suite",
        body: "Claude Code finished",
        level: "info",
        fitHeight: true,
        action: { name: "space.select", args: { id: "s1" } },
        overlay: "ov-sp",
      },
      {
        now: t0 + 181_000,
        spaces: doneSpaces,
        panes: donePanes,
        terminals: [{ address: "t1", status: "done", turn: 3 }],
        dockContext: sharedMap.get("herdr-works.arbor.dockContext"),
      },
    );

    assert.equal(vmSpace.kind, "session");
    assert.equal(vmSpace.fitHeight, true);
    assert.equal(vmSpace.elapsedLabel, "3m");
    assert.equal(vmSpace.detailText, "Finished in 3m · 3 turns");
    assert.equal(vmSpace.primaryLabel, undefined);
    assert.deepEqual(vmSpace.cardAction.action, { name: "space.select", args: { id: "s1" } });

    // '<Program> needs you' in body strips cleanly so hc read fallback triggers
    const vmNeeds = resolveToastViewModel(
      {
        title: "Claude Code",
        body: "Claude Code needs you",
        level: "warning",
        action: { name: "pane.focus", args: { pane: "p1" } },
        overlay: "ov-needs",
      },
      {
        spaces: [{ id: "s1", name: "arbor", folder: "/Users/dev/arbor", tabs: [{ id: "tab1", status: "blocked" }] }],
        panes: [
          {
            pane: "p1",
            terminal: "t1",
            tab: "tab1",
            cwd: "/Users/dev/arbor",
            status: "blocked",
            title: "Run full suite",
            program: { key: "claude", name: "Claude Code", icon: "icons/claude.svg", tint: true, agent: true },
          },
        ],
        terminals: [{ address: "t1", status: "blocked" }],
      },
    );
    assert.equal(vmNeeds.needsTailRead, true);
    assert.equal(vmNeeds.detailText, "Waiting for your response");

    // Non-focus terminal.kill action must NOT be hijacked as a Session Focus toast
    const vmKill = resolveToastViewModel(
      {
        title: "Kill failed",
        body: "Process busy",
        level: "warning",
        action: { name: "terminal.kill", args: { terminal: "t1" } },
        overlay: "ov-kill",
      },
      { spaces: doneSpaces, panes: donePanes, terminals: [{ address: "t1", status: "done" }] },
    );
    assert.equal(vmKill.kind, "generic");

    // Plain info notify() targeting an idle pane stays generic
    const vmIdleInfo = resolveToastViewModel(
      {
        title: "Copied file path",
        body: "src/index.js",
        level: "info",
        action: { name: "pane.focus", args: { pane: "p1" } },
        overlay: "ov-info",
      },
      {
        spaces: [{ id: "s1", name: "arbor", folder: "/Users/dev/arbor", tabs: [{ id: "tab1", status: "idle" }] }],
        panes: [{ pane: "p1", terminal: "t1", tab: "tab1", cwd: "/Users/dev/arbor", status: "idle", title: "zsh" }],
        terminals: [{ address: "t1", status: "idle" }],
      },
    );
    assert.equal(vmIdleInfo.kind, "generic");
  });
});

describe("arbor-toast — floating Popup queue deduplication, cap, hover pause & expiry", () => {
  it("orders newest notifications first, deduplicates same-session/login targets in-place, and caps visible stack at 4", () => {
    const t0 = 1_700_000_000_000;
    let q = normalizeToastQueue(null);
    assert.deepEqual(q, []);

    q = enqueueToastPayload(q, { title: "Gen 1", body: "a", level: "info" }, { now: t0, seq: 1 });
    q = enqueueToastPayload(
      q,
      { title: "Claude Code", body: "Needs you", level: "warning", action: { name: "pane.focus", args: { pane: "p1" } } },
      { now: t0 + 100, seq: 2 },
    );
    assert.equal(q.length, 2);
    // Newest sits at index 0 (top of stack)
    assert.equal(q[0].props.title, "Claude Code");
    assert.equal(q[0].expiresAt, t0 + 100 + 8_000);
    assert.equal(q[1].props.title, "Gen 1");
    assert.equal(q[1].expiresAt, t0 + 5_000);

    // Same pane target updates in-place instead of duplicating
    q = enqueueToastPayload(
      q,
      { title: "Claude Code", body: "Done", level: "success", action: { name: "pane.focus", args: { pane: "p1" } } },
      { now: t0 + 500, seq: 3 },
    );
    assert.equal(q.length, 2);
    assert.equal(q[0].props.body, "Done");
    assert.equal(q[0].expiresAt, t0 + 500 + 5_000);

    // Push 3 more distinct items -> capped at 4, evicting oldest
    q = enqueueToastPayload(q, { title: "Gen 2", level: "info" }, { now: t0 + 600, seq: 4 });
    q = enqueueToastPayload(q, { title: "Gen 3", level: "info" }, { now: t0 + 700, seq: 5 });
    q = enqueueToastPayload(q, { title: "Gen 4", level: "info" }, { now: t0 + 800, seq: 6 });
    assert.equal(q.length, 4);
    assert.deepEqual(
      q.map((item) => item.props.title),
      ["Gen 4", "Gen 3", "Gen 2", "Claude Code"],
    );
  });

  it("freezes expiry while hovered, restores with >=1500ms grace on pointer exit, prunes expired items, and dispatches dismissQueueItem", () => {
    const t0 = 1_700_000_000_000;
    let q = enqueueToastPayload(
      [],
      { title: "Short toast", body: "hi", level: "info", timeout: 2_000 },
      { now: t0, seq: 1 },
    );
    const id = q[0].id;
    assert.equal(computeNextExpiryDelayMs(q, t0 + 500), 1_500);

    // Hover at t0 + 1200 -> 800ms remaining, paused (no timer firing needed for paused item)
    q = pauseToastHover(q, id, t0 + 1_200);
    assert.equal(q[0].paused, true);
    assert.equal(q[0].remainingMs, 800);
    assert.equal(computeNextExpiryDelayMs(q, t0 + 5_000), null);
    // Does not expire while hovered even past original deadline
    assert.equal(pruneExpiredToasts(q, t0 + 10_000).length, 1);

    // Pointer leaves at t0 + 10_000 -> min 1500ms grace window applied
    q = resumeToastHover(q, id, t0 + 10_000);
    assert.equal(q[0].paused, false);
    assert.equal(q[0].expiresAt, t0 + 11_500);
    assert.equal(computeNextExpiryDelayMs(q, t0 + 10_200), 1_300);

    // Expires cleanly at t0 + 11_500
    assert.equal(pruneExpiredToasts(q, t0 + 11_500).length, 0);

    // Explicit dismiss by id & dispatchToastAction integration
    const dismissedCalls = [];
    dispatchToastAction(
      { type: "run-and-dismiss", action: { name: "pane.focus", args: { pane: "p9" } }, queueId: id },
      {
        run: (n, a) => dismissedCalls.push(["run", n, a]),
        dismissQueueItem: (qid) => dismissedCalls.push(["dismissQueue", qid]),
      },
    );
    assert.deepEqual(dismissedCalls, [
      ["run", "pane.focus", { pane: "p9" }],
      ["dismissQueue", id],
    ]);
    assert.deepEqual(dismissToastById(q, id), []);
  });

  it("builds deterministic single and 4-card preview stacks across single-pane and empty snapshots", () => {
    const singlePaneSnapshot = {
      spaces: [{ id: "s1", name: "arbor", folder: "/Users/dev/arbor", tabs: [{ id: "tab1", status: "done" }] }],
      panes: [{ pane: "p1", terminal: "t1", tab: "tab1", cwd: "/Users/dev/arbor", status: "done", title: "zsh" }],
      terminals: [{ address: "t1", status: "done" }],
    };

    const single = buildPreviewToastPayloads(singlePaneSnapshot, "single");
    assert.equal(single.length, 1);
    const singleVm = resolveToastViewModel(single[0], singlePaneSnapshot);
    assert.equal(singleVm.kind, "session");
    assert.equal(singleVm.status, "blocked");
    assert.equal(singleVm.chipLabel, "Approval");
    assert.equal(singleVm.machine, null);
    assert.equal(singleVm.canPeek, true);
    assert.equal(singleVm.primaryLabel, undefined);

    let q = [];
    let seq = 0;
    for (const item of buildPreviewToastPayloads({}, "stack")) {
      seq += 1;
      q = enqueueToastPayload(q, item, { now: 1_700_000_000_000, seq });
    }
    assert.equal(q.length, 4);
    const vms = q.map((entry) => resolveToastViewModel({ ...entry.props, queueId: entry.id }, {}));
    assert.deepEqual(
      vms.map((vm) => (vm.kind === "session" ? `session:${vm.status}` : vm.kind)),
      ["session:blocked", "session:done", "login", "generic"],
    );
    // Preview stack exercises both local (omitted machine) and remote SSH (retained machine) Session cards
    assert.equal(vms[0].machine, null);
    assert.equal(vms[1].machine, "devbox");
    assert.equal(vms[1].elapsedLabel, "3m");
    assert.equal(vms[1].primaryLabel, undefined);
    assert.equal(vms[1].canPeek, true);
    assert.deepEqual(vms[1].cardAction, vms[1].primaryAction);
  });
});





describe("Toast cards — no hover tooltip over content & upward stack offset", () => {
  it("attaches no tooltip to Toast cards (the hover highlight stays)", () => {
    const src = fs.readFileSync(new URL("../mods/arbor-toast/toast-cards.js", import.meta.url), "utf8");
    assert.equal(/\.tooltip\(/.test(src), false);
    assert.match(src, /\.hover\(\(s\) => s\.border_color\(hoverBorder\)\)/);
  });

  it("lifts the bottom-right toast stack into 56-64px clearance above Status Bar without changing the 8s urgent timeout", () => {
    assert.equal(TOAST_FLOATING_EDGE_INSET_PX, 12);
    assert.equal(TOAST_STACK_BOTTOM_OFFSET_PX, 48);
    assert.equal(TOAST_STACK_CLEARANCE_PX, 60);
    assert.ok(TOAST_STACK_CLEARANCE_PX >= 56 && TOAST_STACK_CLEARANCE_PX <= 64);
    assert.equal(DEFAULT_URGENT_TIMEOUT_MS, 8_000);

    const toastMainSrc = fs.readFileSync(new URL("../mods/arbor-toast/main.js", import.meta.url), "utf8");
    assert.match(toastMainSrc, /\.id\("arbor-toast-stack"\)\s*\.pb\(TOAST_STACK_BOTTOM_OFFSET_PX\)/);
  });
});
