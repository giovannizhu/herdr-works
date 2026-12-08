import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  OPEN_PIPS_SHARED_KEY,
  PEEK_ACTIONS,
  PEEK_BODY_ROLE,
  PEEK_FEED_STATUS_KEY,
  PEEK_HEADER_HEIGHT,
  PEEK_HEADER_ROLE,
  PEEK_KEY_CONTEXT,
  PEEK_OVERLAY_KEY,
  PEEK_OVERLAY_KEY_PREFIX,
  PEEK_WINDOW_BLOCKED_DEFAULT_HEIGHT,
  PEEK_WINDOW_BLOCKED_MIN_HEIGHT,
  PEEK_WINDOW_CASCADE_MOD,
  PEEK_WINDOW_CASCADE_STEP,
  PEEK_WINDOW_DEFAULT_HEIGHT,
  PEEK_WINDOW_DEFAULT_WIDTH,
  PEEK_WINDOW_MARGIN_BOTTOM,
  PEEK_WINDOW_MARGIN_RIGHT,
  applyAdaptivePeekHeight,
  applyPeekStatusOverride,
  buildCollapsedToastPayload,
  buildPeekOverlayKey,
  buildPeekOverlaySpec,
  computeAdaptivePeekHeight,
  computePeekWindowGeometry,
  executePeekCollapse,
  executePeekFocus,
  executePeekHc,
  executePeekPromote,
  extractBlockedScreenTail,
  peekKeyBindings,
  registerOpenPip,
  resolveBlockedPromptMessage,
  resolvePeekBlockedDigitInput,
  resolvePeekBodyViewModel,
  resolvePeekHeaderViewModel,
  resolvePeekKeyAction,
  resolvePeekResizeSpec,
  resolvePeekSubmitAction,
  resolvePreviewPeekTarget,
  unregisterOpenPip,
  updatePeekStatusOverrides,
} from "../mods/arbor-toast/core/peek-window.js";
import { LOCALE_CATALOGS, SUPPORTED_LOCALES } from "../mods/arbor-toast/core/i18n.js";
import { PROMPT_MAX_CHARS, promptText } from "../mods/arbor-toast/core/peek-spec.js";
import {
  dispatchToastAction,
  resolveToastViewModel,
} from "../mods/arbor-toast/core/toast-model.js";
import * as toastQueue from "../mods/arbor-toast/core/toast-queue.js";

describe("arbor-toast Peek Window — geometry & card-grade openOverlay composite spec", () => {
  it("opens 480x380 with its bottom-right corner on the toast stack's, cascading up-left, scaled by zoom, and clamped to the viewport", () => {
    assert.equal(PEEK_OVERLAY_KEY, "arbor-peek");
    assert.equal(PEEK_OVERLAY_KEY_PREFIX, "arbor-pip:");
    assert.equal(OPEN_PIPS_SHARED_KEY, "herdr-works.arbor.openPips");
    assert.equal(PEEK_HEADER_ROLE, "peek-header");
    assert.equal(PEEK_HEADER_HEIGHT, 50);
    assert.equal(PEEK_BODY_ROLE, "peek-body");
    assert.equal(PEEK_WINDOW_DEFAULT_WIDTH, 480);
    assert.equal(PEEK_WINDOW_DEFAULT_HEIGHT, 380);
    // The toast stack's card sits 12px from the right edge and 40px from the bottom (above the
    // status line); the Peek Window grows out of that same corner.
    assert.equal(PEEK_WINDOW_MARGIN_RIGHT, 12);
    assert.equal(PEEK_WINDOW_MARGIN_BOTTOM, 40);
    assert.equal(PEEK_WINDOW_CASCADE_STEP, 28);
    assert.equal(PEEK_WINDOW_CASCADE_MOD, 5);
    assert.equal(buildPeekOverlayKey("t7"), "arbor-pip:t7");
    assert.equal(buildPeekOverlayKey("  vps/t12  "), "arbor-pip:vps/t12");
    assert.equal(buildPeekOverlayKey(""), null);
    assert.equal(buildPeekOverlayKey(null), null);

    const desktop = computePeekWindowGeometry({ width: 1440, height: 900 });
    assert.equal(desktop.width, 480);
    assert.equal(desktop.height, 380);
    assert.deepEqual(desktop.at, { x: 948, y: 480 });
    assert.equal(desktop.at.x + desktop.width, 1440 - 12);
    assert.equal(desktop.at.y + desktop.height, 900 - 40);

    // Status no longer changes the size: one window for every state.
    assert.deepEqual(computePeekWindowGeometry({ width: 1440, height: 900 }, { isBlocked: true }), desktop);

    assert.deepEqual(computePeekWindowGeometry({ width: 1440, height: 900 }, { cascadeIndex: 1 }).at, { x: 920, y: 452 });
    assert.deepEqual(computePeekWindowGeometry({ width: 1440, height: 900 }, { cascadeIndex: 4 }).at, {
      x: 948 - 28 * 4,
      y: 480 - 28 * 4,
    });
    assert.deepEqual(computePeekWindowGeometry({ width: 1440, height: 900 }, { cascadeIndex: 5 }).at, desktop.at);

    const zoomed = computePeekWindowGeometry({ width: 1440, height: 900 }, { cascadeIndex: 1, zoom: 1.25 });
    assert.equal(zoomed.width, 480);
    assert.deepEqual(zoomed.at, { x: Math.round(920 * 1.25), y: Math.round(452 * 1.25) });
    assert.deepEqual(
      computePeekWindowGeometry({ width: 1440, height: 900 }, { zoom: -2, cascadeIndex: -3 }).at,
      desktop.at,
    );

    const narrow = computePeekWindowGeometry({ width: 460, height: 900 }, { cascadeIndex: 4 });
    assert.equal(narrow.width, 436);
    assert.equal(narrow.at.x, 12);

    const shortWin = computePeekWindowGeometry({ width: 1280, height: 600 });
    assert.equal(shortWin.height, 330);
    assert.equal(shortWin.at.y, 600 - 330 - 40);
    assert.equal(computePeekWindowGeometry({ width: 1000, height: 420 }).height, 231);

    const unknown = computePeekWindowGeometry(null);
    assert.equal(unknown.width, 480);
    assert.equal(unknown.height, 380);
    assert.equal(unknown.at, null);
  });

  it("builds per-terminal arbor-pip:<terminal> specs: a draggable header over the quick-reply body, with no terminal well", () => {
    const spec = buildPeekOverlaySpec(
      {
        terminal: "t7",
        workspaceKey: "local:/Users/dev/my-app",
        workspaceName: "my-app",
        accentKey: "emerald",
        branch: "feat/arbor-peek-polish",
        machine: "local",
        sessionTitle: "Upgrade Peek to PiP",
        program: { key: "claude", name: "Claude Code" },
        spaceId: "s1",
        tabId: "tab1",
        paneId: "p7",
        status: "blocked",
      },
      { width: 1440, height: 900 },
    );
    assert.equal(spec.kind, "window");
    assert.equal(spec.key, "arbor-pip:t7");
    assert.equal(spec.frame, "none");
    assert.equal(spec.width, 480);
    // Blocked permission-only cards open at compact adaptive height (~230px) anchored to the bottom-right
    assert.equal(spec.height, 230);
    assert.deepEqual(spec.at, { x: 948, y: 630 });
    assert.equal(spec.layout.type, "column");
    assert.equal(spec.layout.background, "popover");
    assert.deepEqual(spec.layout.border, { width: 1, color: "border" });
    assert.deepEqual(spec.layout.focus, { border: { width: 1, color: "accent" } });
    assert.equal(spec.layout.radius, 12);
    assert.equal(spec.layout.shadow, "lg");
    assert.equal(spec.layout.resizable, false);
    assert.equal(spec.layout.children.length, 2);

    const [header, body] = spec.layout.children;
    assert.deepEqual(header.size, { px: 50 });
    assert.equal(header.content.mod, "arbor-toast");
    assert.equal(header.content.props.role, "peek-header");
    assert.equal(header.content.props.terminal, "t7");
    assert.equal(header.content.props.machine, null);
    assert.equal(header.content.props.paneId, "p7");
    assert.deepEqual(header.content.props.program, { key: "claude", name: "Claude Code" });
    assert.equal(body.size, undefined);
    assert.equal(body.content.mod, "arbor-toast");
    assert.equal(body.content.props.role, "peek-body");
    assert.equal(body.content.props.terminal, "t7");
    assert.equal(body.content.props.status, "blocked");
    assert.equal(JSON.stringify(spec).includes('"content":{"terminal"'), false);

    const remote = buildPeekOverlaySpec({ terminal: "vps/t7", machine: "vps", status: "working" }, null);
    assert.equal(remote.key, "arbor-pip:vps/t7");
    assert.equal(remote.at, undefined);
    assert.equal(remote.layout.children[1].content.props.machine, "vps");

    const inPlace = buildPeekOverlaySpec({ terminal: "t7" }, { width: 1440, height: 900 }, { omitAt: true });
    assert.equal("at" in inPlace, false);

    assert.equal(buildPeekOverlaySpec({ terminal: "" }, { width: 1440, height: 900 }), null);
    assert.equal(buildPeekOverlaySpec(null, { width: 1440, height: 900 }), null);
  });

  it("manages the open PiP cascade registry without duplicates", () => {
    const r1 = registerOpenPip([], "t1");
    assert.deepEqual(r1, { nextOpenPips: ["t1"], cascadeIndex: 0 });
    const r2 = registerOpenPip(r1.nextOpenPips, "vps/t2");
    assert.deepEqual(r2, { nextOpenPips: ["t1", "vps/t2"], cascadeIndex: 1 });
    assert.deepEqual(registerOpenPip(r2.nextOpenPips, "t1"), { nextOpenPips: ["t1", "vps/t2"], cascadeIndex: 0 });
    const r3 = registerOpenPip(r2.nextOpenPips, "t3");
    assert.deepEqual(r3, { nextOpenPips: ["t1", "vps/t2", "t3"], cascadeIndex: 2 });
    assert.deepEqual(unregisterOpenPip(r3.nextOpenPips, "vps/t2"), ["t1", "t3"]);
    assert.deepEqual(r3.nextOpenPips, ["t1", "vps/t2", "t3"]);
  });
});

describe("arbor-toast Peek Window — live header projection, close-before-focus & preview target", () => {
  it("projects live status chips (Needs you / Working / Done / Idle), elapsed timer, Workspace Accent, branch, remote-only machine, and Child Terminal parent targets", () => {
    const now = 1_700_000_180_000;
    const baseProps = {
      role: "peek-header",
      overlay: "ov-peek-1",
      terminal: "t7",
      workspaceKey: "local:/Users/dev/my-app",
      workspaceName: "my-app",
      accentKey: "emerald",
      branch: "feat/old",
      machine: "local",
      sessionTitle: "Fix peek header",
      spaceId: "s1",
      tabId: "tab1",
      paneId: "p7",
      status: "blocked",
    };

    // Blocked live terminal with status_ms -> Needs you + live elapsed + program icon + needsLiveTick=true
    const blockedVm = resolvePeekHeaderViewModel(baseProps, {
      now,
      spaces: [{ id: "s1", name: "my-app", folder: "/Users/dev/my-app", machine: null, branch: "feat/arbor-peek-polish", tabs: [{ id: "tab1", status: "blocked" }] }],
      panes: [
        {
          pane: "p7",
          terminal: "t7",
          tab: "tab1",
          cwd: "/Users/dev/my-app",
          branch: "feat/arbor-peek-polish",
          status: "blocked",
          title: "[ ! ] Fix peek header",
          program: { key: "claude", name: "Claude Code", icon: "icons/claude.svg", tint: true, agent: true },
        },
      ],
      terminals: [{ address: "t7", status: "blocked", status_ms: now - 45_000, report: { kind: "permission", msg: "Allow bash: node --test" } }],
    });
    assert.equal(blockedVm.status, "blocked");
    assert.equal(blockedVm.statusLabel, "Needs you");
    assert.equal(blockedVm.statusToken, "blocked");
    assert.equal(blockedVm.elapsedLabel, "45s");
    assert.equal(blockedVm.needsLiveTick, true);
    assert.equal(blockedVm.branch, "feat/arbor-peek-polish");
    assert.equal(blockedVm.machine, null);
    assert.equal(blockedVm.accentKey, "emerald");
    assert.equal(blockedVm.program?.key, "claude");
    assert.equal(blockedVm.sessionTitle, "Fix peek header");
    assert.equal(blockedVm.overlayId, "ov-peek-1");
    assert.equal(blockedVm.spaceId, "s1");
    assert.equal(blockedVm.tabId, "tab1");
    assert.equal(blockedVm.paneId, "p7");

    // Working live terminal -> Working + elapsed from working_since + needsLiveTick=true
    const workingVm = resolvePeekHeaderViewModel(baseProps, {
      now,
      spaces: [{ id: "s1", name: "my-app", folder: "/Users/dev/my-app", machine: null, branch: "feat/arbor-peek-pip", tabs: [{ id: "tab1", status: "working", working_since: now - 125_000 }] }],
      panes: [{ pane: "p7", terminal: "t7", tab: "tab1", status: "working" }],
      terminals: [{ address: "t7", status: "working", status_ms: now - 12_000 }],
    });
    assert.equal(workingVm.status, "working");
    assert.equal(workingVm.statusLabel, "Working");
    assert.equal(workingVm.statusToken, "working");
    assert.equal(workingVm.elapsedLabel, "2m");
    assert.equal(workingVm.needsLiveTick, true);

    // Done live terminal -> Done + duration without needing 1s tick
    const doneVm = resolvePeekHeaderViewModel(baseProps, {
      now,
      spaces: [{ id: "s1", name: "my-app", folder: "/Users/dev/my-app", machine: null, tabs: [{ id: "tab1", status: "done", working_since: now - 90_000, changed_at: now - 5_000 }] }],
      panes: [{ pane: "p7", terminal: "t7", tab: "tab1", status: "done" }],
      terminals: [{ address: "t7", status: "done", duration_ms: 85_000 }],
    });
    assert.equal(doneVm.status, "done");
    assert.equal(doneVm.statusLabel, "Done");
    assert.equal(doneVm.statusToken, "done");
    assert.equal(doneVm.elapsedLabel, "1m");
    assert.equal(doneVm.needsLiveTick, false);

    // Idle remote Child Terminal walks parent chain for space/tab/pane while keeping remote machine label
    const childVm = resolvePeekHeaderViewModel(
      {
        role: "peek-header",
        overlay: "ov-peek-remote",
        terminal: "vps/t_sub",
        workspaceName: "herdr-core",
        accentKey: "cobalt",
        machine: "vps",
      },
      {
        now,
        spaces: [{ id: "vps/s2", name: "herdr-core", folder: "/srv/herdr-core", machine: "vps", branch: "main", tabs: [{ id: "vps/tab2", status: "idle" }] }],
        panes: [{ pane: "vps/p2", terminal: "vps/t2", tab: "vps/tab2", branch: "main", status: "idle" }],
        terminals: [
          { address: "vps/t2", status: "idle" },
          { address: "vps/t_sub", parent: "vps/t2", status: "idle" },
        ],
      },
    );
    assert.equal(childVm.status, "idle");
    assert.equal(childVm.statusLabel, "Idle");
    assert.equal(childVm.statusToken, "muted");
    assert.equal(childVm.elapsedLabel, null);
    assert.equal(childVm.needsLiveTick, false);
    assert.equal(childVm.machine, "vps");
    assert.equal(childVm.branch, "main");
    assert.equal(childVm.spaceId, "vps/s2");
    assert.equal(childVm.tabId, "vps/tab2");
    assert.equal(childVm.paneId, "vps/p2");

    // Peek Header prefers authoritative LWW workspaceColors from herdr-works.arbor.registry over stale dockContext/props
    const lwwVm = resolvePeekHeaderViewModel(
      {
        role: "peek-header",
        overlay: "ov-peek-lww",
        terminal: "vps/t2",
        accentKey: "rose",
        machine: "vps",
      },
      {
        now,
        spaces: [{ id: "vps/s2", name: "app", folder: "/home/alice/src/app", machine: "vps", tabs: [{ id: "vps/tab2", status: "working" }] }],
        panes: [{ pane: "vps/p2", terminal: "vps/t2", tab: "vps/tab2", cwd: "/home/alice/src/app", status: "working" }],
        terminals: [{ address: "vps/t2", status: "working" }],
        dockContext: {
          workspaces: [{ key: "vps:/home/alice/src/app", name: "app", folder: "/home/alice/src/app", machine: "vps", accentKey: "rose" }],
          sessions: [{ tabId: "vps/tab2", paneId: "vps/p2", address: "vps/t2", workspaceKey: "vps:/home/alice/src/app", accentKey: "rose" }],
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
            "github.com/acme/app": { color: "teal", updatedAt: 99 },
          },
        },
      },
    );
    assert.equal(lwwVm.accentKey, "teal");
  });

  it("executes Focus ↗ by closing the Peek overlay FIRST, then selecting Space/Tab/Pane (with agent.focus fallback and zero pane.focus{terminal})", () => {
    const calls = [];
    const host = {
      closeOverlay: (id) => calls.push(["closeOverlay", id]),
      run: (cmd, args) => calls.push(["run", cmd, args]),
    };

    // Standard model pane session: closeOverlay MUST happen first
    executePeekFocus(
      "ov-peek-9",
      { spaceId: "s1", tabId: "tab1", paneId: "p7", terminal: "t7" },
      host,
    );
    assert.deepEqual(calls, [
      ["closeOverlay", "ov-peek-9"],
      ["run", "space.select", { id: "s1" }],
      ["run", "tab.select", { id: "tab1" }],
      ["run", "pane.focus", { pane: "p7" }],
    ]);

    // Headless terminal with no model pane: closeOverlay FIRST, then agent.focus { terminal }
    const fallbackCalls = [];
    executePeekFocus(
      "ov-peek-10",
      { spaceId: null, tabId: null, paneId: null, terminal: "vps/t_headless" },
      {
        closeOverlay: (id) => fallbackCalls.push(["closeOverlay", id]),
        run: (cmd, args) => fallbackCalls.push(["run", cmd, args]),
      },
    );
    assert.deepEqual(fallbackCalls, [
      ["closeOverlay", "ov-peek-10"],
      ["run", "agent.focus", { terminal: "vps/t_headless" }],
    ]);
  });

  it("picks a live terminal target for preview-peek (explicit arg -> non-focused pane -> first live terminal)", () => {
    const snapshot = {
      focused: { space: "s1", tab: "tab1", pane: "p1", terminal: "t1" },
      spaces: [
        { id: "s1", name: "arbor", folder: "/Users/dev/arbor", machine: null, branch: "main", tabs: [{ id: "tab1", active: true, status: "idle" }] },
        { id: "s2", name: "notes", folder: "/Users/dev/notes", machine: null, branch: null, tabs: [{ id: "tab2", active: false, status: "idle" }] },
        { id: "s3", name: "herdr-core", folder: "/Users/dev/herdr-core", machine: null, branch: "feat/pip", tabs: [{ id: "tab3", active: false, status: "blocked" }] },
      ],
      panes: [
        { pane: "p1", terminal: "t1", tab: "tab1", cwd: "/Users/dev/arbor", branch: "main", status: "idle", title: "zsh" },
        { pane: "p2", terminal: "t2", tab: "tab2", cwd: "/Users/dev/notes", branch: null, status: "idle", title: "zsh" },
        { pane: "p3", terminal: "t3", tab: "tab3", cwd: "/Users/dev/herdr-core", branch: "feat/pip", status: "blocked", title: "Claude Code" },
      ],
      terminals: [
        { address: "t1", status: "idle" },
        { address: "t2", status: "idle" },
        { address: "t3", status: "blocked" },
      ],
      agents: [],
    };

    // Prefers non-focused attention pane (blocked -> working -> done -> idle) so preview-peek shows rich live state
    const autoTarget = resolvePreviewPeekTarget(snapshot);
    assert.equal(autoTarget.terminal, "t3");
    assert.equal(autoTarget.workspaceName, "herdr-core");
    assert.equal(autoTarget.branch, "feat/pip");
    assert.equal(autoTarget.machine, null);
    assert.equal(autoTarget.spaceId, "s3");
    assert.equal(autoTarget.tabId, "tab3");
    assert.equal(autoTarget.paneId, "p3");

    // Explicit terminal argument overrides auto selection
    const explicitTarget = resolvePreviewPeekTarget(snapshot, { terminal: "t1" });
    assert.equal(explicitTarget.terminal, "t1");
    assert.equal(explicitTarget.workspaceName, "arbor");
    assert.equal(explicitTarget.paneId, "p1");

    // Falls back to first live terminal when panes are empty
    const termOnly = resolvePreviewPeekTarget({
      spaces: [],
      panes: [],
      terminals: [{ address: "vps/t9", status: "blocked", title: "Remote job" }],
    });
    assert.equal(termOnly.terminal, "vps/t9");
    assert.equal(termOnly.machine, "vps");
    assert.equal(termOnly.status, "blocked");

    // Returns null when zero live terminals exist
    assert.equal(resolvePreviewPeekTarget({ spaces: [], panes: [], terminals: [] }), null);
  });
});

describe("arbor-toast Peek Window — Session toast Peek routing & clean queue", () => {
  it("routes Session toast Peek action to dismiss toast + open native PiP window, exposes spaceId/tabId, and never invokes terminal.peek", () => {
    const vm = resolveToastViewModel(
      {
        title: "Claude Code",
        body: "Run tests?",
        level: "warning",
        action: { name: "pane.focus", args: { pane: "p1" } },
        queueId: "toast-1",
      },
      {
        spaces: [{ id: "s1", name: "arbor", folder: "/repo", machine: null, tabs: [{ id: "tab1", status: "blocked" }] }],
        panes: [{ pane: "p1", terminal: "t7", tab: "tab1", cwd: "/repo", status: "blocked", title: "Fix peek" }],
        terminals: [{ address: "t7", status: "blocked", report: { kind: "permission", msg: "Run node --test" } }],
      },
    );

    assert.equal(vm.kind, "session");
    assert.equal(vm.canPeek, true);
    assert.equal(vm.spaceId, "s1");
    assert.equal(vm.tabId, "tab1");
    assert.equal(vm.paneId, "p1");
    assert.equal(vm.peekAction.type, "open-peek-window");
    assert.equal(vm.peekAction.queueId, "toast-1");
    assert.equal(vm.peekAction.terminal, "t7");

    const calls = [];
    dispatchToastAction(vm.peekAction, {
      run: (name, args) => calls.push(["run", name, args]),
      openPeekWindow: (spec) => calls.push(["openPeekWindow", spec.terminal]),
      dismissQueueItem: (id) => calls.push(["dismissQueue", id]),
      closeOverlay: (id) => calls.push(["closeOverlay", id]),
    });
    assert.deepEqual(calls, [
      ["dismissQueue", "toast-1"],
      ["openPeekWindow", "t7"],
    ]);

    // Incoming notification with action.name === "terminal.peek" must never dispatch terminal.peek on card body click
    const vmFromPeekAction = resolveToastViewModel(
      {
        title: "Claude Code",
        body: "Needs you",
        level: "warning",
        action: { name: "terminal.peek", args: { terminal: "t7" } },
        queueId: "toast-2",
      },
      {
        spaces: [{ id: "s1", name: "arbor", folder: "/repo", machine: null, tabs: [{ id: "tab1", status: "blocked" }] }],
        panes: [{ pane: "p1", terminal: "t7", tab: "tab1", cwd: "/repo", status: "blocked", title: "Fix peek" }],
        terminals: [{ address: "t7", status: "blocked" }],
      },
    );
    assert.notEqual(vmFromPeekAction.cardAction?.action?.name, "terminal.peek");
    assert.equal(vmFromPeekAction.cardAction?.action?.name, "pane.focus");

    // Obsolete in-place Peek Card expansion APIs are removed from toast-queue.js
    assert.equal("expandToastToPeek" in toastQueue, false);
    assert.equal("collapsePeekToast" in toastQueue, false);
    assert.equal("buildPreviewPeekQueue" in toastQueue, false);
  });

  it("enforces ADR 0005 & PiP header contracts: removes dead text-polling Peek files, isolates peek-header role, preserves header drag, and bans terminal.peek / pane.focus{terminal}", () => {
    const __dirname = path.dirname(fileURLToPath(import.meta.url));
    const toastModDir = path.resolve(__dirname, "..", "mods", "arbor-toast");

    // Obsolete self-drawn text Peek Card files must be deleted
    assert.equal(fs.existsSync(path.join(toastModDir, "peek-card.js")), false);
    assert.equal(fs.existsSync(path.join(toastModDir, "core", "peek-controller.js")), false);

    // The PiP is a header over the transcript-fed quick-reply body; the footer is gone (ADR 0010)
    const peekHeaderPath = path.join(toastModDir, "peek-header.js");
    const peekBodyPath = path.join(toastModDir, "peek-body.js");
    const mainPath = path.join(toastModDir, "main.js");
    assert.equal(fs.existsSync(peekHeaderPath), true);
    assert.equal(fs.existsSync(peekBodyPath), true);
    assert.equal(fs.existsSync(path.join(toastModDir, "peek-footer.js")), false);
    assert.equal(fs.existsSync(path.join(toastModDir, "focus.svg")), true);

    const files = [
      mainPath,
      path.join(toastModDir, "toast-cards.js"),
      peekHeaderPath,
      peekBodyPath,
      path.join(toastModDir, "peek-body-session.js"),
      path.join(toastModDir, "core", "transcript.js"),
      path.join(toastModDir, "core", "agent-transcripts.js"),
      path.join(toastModDir, "core", "toast-queue.js"),
      path.join(toastModDir, "core", "toast-model.js"),
      path.join(toastModDir, "core", "toast-snippets.js"),
      path.join(toastModDir, "core", "peek-window.js"),
    ];

    for (const file of files) {
      const src = fs.readFileSync(file, "utf8").replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\//g, "");
      assert.equal(
        /run\s*\(\s*["']terminal\.peek["']/.test(src),
        false,
        `${path.basename(file)} must never invoke terminal.peek`,
      );
      assert.equal(
        /run\s*\(\s*["']pane\.focus["']\s*,\s*\{\s*terminal\b/.test(src),
        false,
        `${path.basename(file)} must never call pane.focus with { terminal }`,
      );
      assert.equal(
        /--lines["']?\s*,\s*["']?200/.test(src),
        false,
        `${path.basename(file)} must not retain obsolete hc read --lines 200 polling`,
      );
    }

    const mainSrc = fs.readFileSync(mainPath, "utf8");
    assert.match(mainSrc, /p\.role\s*===\s*PEEK_HEADER_ROLE/);
    assert.match(mainSrc, /p\.role\s*===\s*PEEK_BODY_ROLE/);
    assert.match(mainSrc, /herdr\.openOverlay\(/);
    assert.match(mainSrc, /renderPeekHeader\(/);
    assert.match(mainSrc, /this\.openPipOverlays\s*=\s*new Map\(\)/);
    assert.match(mainSrc, /OPEN_PIPS_SHARED_KEY/);
    assert.match(mainSrc, /new PeekBodySession\(/);
    assert.equal(/PEEK_FOOTER|renderPeekFooter|buildPeekStatusTransitionSpec/.test(mainSrc), false);

    // peek-header.js must NOT stop left mouse-down on the root header container (native drag),
    // must use a 20x20 icon button (the focus.svg glyph) for Focus / Promote instead of a text pill,
    // and MUST stop left & right mouse-down on Focus/Promote, Collapse ▾, and × controls.
    const headerSrc = fs.readFileSync(peekHeaderPath, "utf8");
    assert.match(headerSrc, /peek-header-focus-/);
    assert.match(headerSrc, /peek-header-promote-/);
    assert.match(headerSrc, /peek-header-collapse-/);
    assert.match(headerSrc, /peek-header-close-/);
    assert.match(headerSrc, /tooltip:\s*vm\.focusTooltip/);
    assert.match(headerSrc, /tooltip:\s*vm\.promoteTooltip/);
    assert.match(headerSrc, /\.size\(20\)/);
    assert.match(headerSrc, /svg\("mods\/arbor-toast\/focus\.svg"\)/);
    assert.equal(/Focus ↗/.test(headerSrc), false, "peek-header must not render bulky 'Focus ↗' text pill");
    assert.equal(/Promote ↗/.test(headerSrc), false, "peek-header must not render bulky 'Promote ↗' text pill");
    assert.match(headerSrc, /renderProgramIcon/);
    assert.match(headerSrc, /on_mouse_down\(["']left["'],\s*stop\)/);
    assert.match(headerSrc, /on_mouse_down\(["']right["'],\s*stop\)/);

    // The body's choice rows and send button MUST stop mouse-down so the window doesn't drag.
    const bodySrc = fs.readFileSync(peekBodyPath, "utf8");
    assert.match(bodySrc, /peek-choice-/);
    assert.match(bodySrc, /on_mouse_down\(["']left["'],\s*stop\)/);
    assert.match(bodySrc, /overflow_y_scrollbar\(\)/);
    assert.equal(/onToggleExpanded|showFull|showMore/.test(bodySrc), false);
  });
});

describe("arbor-toast Peek Window — Collapse to Toast, quick-reply body & sending", () => {
  it("collapses a PiP Peek Window back to a standard 360px Session toast in herdr-works.arbor.toastQueue and closes the overlay", () => {
    const vm = {
      overlayId: "ov-peek-12",
      terminal: "t7",
      workspaceKey: "local:/Users/dev/my-app",
      workspaceName: "my-app",
      accentKey: "emerald",
      branch: "feat/arbor-peek-polish",
      machine: null,
      sessionTitle: "Fix peek card",
      program: { key: "claude", name: "Claude Code" },
      spaceId: "s1",
      tabId: "tab1",
      paneId: "p7",
      status: "blocked",
      blockedKindLabel: "Permission",
      blockedMessage: "Allow bash: node --test",
    };

    const payload = buildCollapsedToastPayload(vm);
    assert.equal(payload.level, "warning");
    assert.equal(payload.body, "Allow bash: node --test");
    assert.deepEqual(payload.action, { name: "pane.focus", args: { pane: "p7" } });
    assert.equal(payload.previewSession.status, "blocked");
    assert.equal(payload.previewSession.oscKindLabel, "Permission");
    assert.equal(payload.previewSession.oscMsg, "Allow bash: node --test");
    assert.equal(payload.previewSession.terminal, "t7");
    assert.equal(payload.previewSession.workspaceName, "my-app");

    // Restored payload resolves into a 360px Session toast with canPeek=true even when live status is idle/working
    const workingPayload = buildCollapsedToastPayload({
      ...vm,
      status: "working",
      blockedKindLabel: null,
      blockedMessage: null,
    });
    assert.equal(workingPayload.level, "info");
    const restoredVm = resolveToastViewModel(
      { ...workingPayload, queueId: "toast-restored" },
      { spaces: [], panes: [], terminals: [{ address: "t7", status: "working" }] },
    );
    assert.equal(restoredVm.kind, "session");
    assert.equal(restoredVm.status, "working");
    assert.equal(restoredVm.chipLabel, "Working");
    assert.equal(restoredVm.canPeek, true);
    assert.equal(restoredVm.workspaceName, "my-app");
    assert.equal(restoredVm.sessionTitle, "Fix peek card");

    // executePeekCollapse enqueues toast into queue and closes overlay
    const calls = [];
    executePeekCollapse("ov-peek-12", vm, {
      enqueueToast: (p) => calls.push(["enqueue", p.previewSession?.terminal, p.level]),
      closeOverlay: (id) => calls.push(["closeOverlay", id]),
    });
    assert.deepEqual(calls, [
      ["enqueue", "t7", "warning"],
      ["closeOverlay", "ov-peek-12"],
    ]);
  });

  it("projects the body's blocked prompt from OSC 7501 and keeps each Peek Window's corrected status apart", () => {
    const snap = {
      now: 1_700_000_200_000,
      panes: [{ pane: "p7", terminal: "t7", tab: "tab1", cwd: "/Users/dev/my-app", status: "blocked" }],
      terminals: [
        { address: "t7", status: "blocked", report: { kind: "permission", msg: "Permission: Allow bash: npm test" } },
      ],
    };
    const blocked = resolvePeekBodyViewModel({ role: "peek-body", overlay: "ov-1", terminal: "t7", paneId: "p7" }, snap);
    assert.equal(blocked.status, "blocked");
    assert.equal(blocked.blockedKindLabel, "Permission");
    assert.equal(blocked.blockedMessage, "Allow bash: npm test");
    assert.equal("expanded" in blocked, false);

    const working = resolvePeekBodyViewModel(
      { terminal: "t7" },
      { ...snap, terminals: [{ address: "t7", status: "working" }] },
    );
    assert.equal(working.status, "working");
    assert.equal(working.blockedKindLabel, null);
    assert.equal(working.blockedMessage, null);

    assert.equal(PEEK_FEED_STATUS_KEY, "herdr-works.arbor.peekFeedStatus");
    let map = updatePeekStatusOverrides(null, "t7", "working");
    map = updatePeekStatusOverrides(map, "vps/t9", "blocked");
    assert.deepEqual(map, { t7: "working", "vps/t9": "blocked" });
    assert.deepEqual(updatePeekStatusOverrides(map, "t7", null), { "vps/t9": "blocked" });
    assert.deepEqual(updatePeekStatusOverrides(map, "t7", "bogus"), { "vps/t9": "blocked" });
    assert.deepEqual(map, { t7: "working", "vps/t9": "blocked" });

    const idleHeader = resolvePeekHeaderViewModel({ overlay: "ov-1", terminal: "t7" }, {
      ...snap,
      terminals: [{ address: "t7", status: "idle" }],
    });
    const corrected = applyPeekStatusOverride(idleHeader, map);
    assert.equal(corrected.status, "working");
    assert.equal(corrected.statusLabel, "Working");
    // Another window's entry never leaks into this one.
    assert.equal(applyPeekStatusOverride(idleHeader, { t8: "blocked" }), idleHeader);
    assert.equal(applyPeekStatusOverride(idleHeader, null), idleHeader);
  });

  it("sends replies and choices through hc in order, pausing between calls and stopping at the first failure", async () => {
    const calls = [];
    const host = {
      hc: async (args) => {
        calls.push(["hc", args]);
        return args[0] === "fail" ? { code: 2, stderr: "" } : { code: 0, stdout: "" };
      },
      sleep: async (ms) => calls.push(["sleep", ms]),
    };
    const live = { checking: false, hasWindow: true, pauseMs: 120 };

    assert.deepEqual(await executePeekHc([["keys", "t7", "esc"], ["send", "--", "t7", "do this instead"]], host, live), {
      ok: true,
      error: null,
    });
    assert.deepEqual(calls, [
      ["hc", ["keys", "t7", "esc"]],
      ["sleep", 120],
      ["hc", ["send", "--", "t7", "do this instead"]],
    ]);

    calls.length = 0;
    const failed = await executePeekHc([["fail"], ["keys", "t7", "enter"]], host, live);
    assert.deepEqual(failed, { ok: false, error: "hc exited (2)" });
    assert.equal(calls.length, 1);

    calls.length = 0;
    assert.equal((await executePeekHc([["keys", "t7", "enter"]], host, { checking: true })).ok, false);
    assert.equal((await executePeekHc([], host, live)).error, "Send failed");
    assert.equal(calls.length, 0);
  });

  it("exposes Promote to Session for headless Child Terminals and closes Peek Window before terminal.keep({ place: 'tab' })", () => {
    const snapshot = {
      spaces: [{ id: "sp-1", name: "arbor", folder: "/repo", machine: null, tabs: [{ id: "tab-1", name: "Main" }] }],
      panes: [{ pane: "p1", tab: "tab-1", terminal: "t1", cwd: "/repo", title: "Parent" }],
      terminals: [
        { address: "t1", status: "working", title: "Parent" },
        { address: "t2", parent: "t1", status: "working", title: "Background Worker" },
      ],
    };

    const childHeader = resolvePeekHeaderViewModel(
      { overlay: "ov-child", terminal: "t2", isChildTerminal: true },
      snapshot,
    );
    assert.equal(childHeader.isChildTerminal, true);
    assert.equal(childHeader.canPromoteToSession, true);

    const parentHeader = resolvePeekHeaderViewModel(
      { overlay: "ov-parent", terminal: "t1", paneId: "p1" },
      snapshot,
    );
    assert.equal(parentHeader.isChildTerminal, false);
    assert.equal(parentHeader.canPromoteToSession, false);

    const seq = [];
    executePeekPromote("ov-child", childHeader, {
      closeOverlay: (id) => seq.push(["closeOverlay", id]),
      run: (cmd, args) => seq.push(["run", cmd, args]),
    });
    assert.deepEqual(seq, [
      ["closeOverlay", "ov-child"],
      ["run", "terminal.keep", { terminal: "t2", place: "tab" }],
    ]);
  });

  it("keeps core/peek-spec.js byte-for-byte identical across arbor-toast, arbor-sidebar, arbor-dock, and arbor-pane and defaults isChildTerminal to false", () => {
    const __dirname = path.dirname(fileURLToPath(import.meta.url));
    const mods = ["arbor-toast", "arbor-sidebar", "arbor-dock", "arbor-pane"];
    const contents = mods.map((mod) =>
      fs.readFileSync(path.resolve(__dirname, "..", "mods", mod, "core", "peek-spec.js"), "utf8"),
    );
    for (let i = 1; i < mods.length; i += 1) {
      assert.equal(
        contents[i],
        contents[0],
        `${mods[i]}/core/peek-spec.js must match arbor-toast/core/peek-spec.js byte-for-byte`,
      );
    }

    const regularSpec = buildPeekOverlaySpec(
      { address: "t9", title: "Regular Session", machine: "local" },
      { width: 1440, height: 900 },
    );
    assert.equal(regularSpec.layout.children[0].content.props.isChildTerminal, false);
    assert.equal(regularSpec.layout.children[0].content.props.promoteEligible, false);
    assert.equal(regularSpec.layout.children[0].content.props.machine, null);
    assert.equal(regularSpec.layout.children[0].content.props.sessionTitle, "Regular Session");

    const childSpec = buildPeekOverlaySpec(
      { terminal: "vps/t10", label: "Worker", machine: "vps", isChildTerminal: true },
      { width: 1440, height: 900 },
    );
    assert.equal(childSpec.layout.children[0].content.props.isChildTerminal, true);
    assert.equal(childSpec.layout.children[0].content.props.promoteEligible, true);
    assert.equal(childSpec.layout.children[0].content.props.machine, "vps");
    assert.equal(childSpec.layout.children[0].content.props.sessionTitle, "Worker");
  });
});

describe("arbor-toast Peek Window — Variant A P0 fixes (blocked fallback, adaptive height, keyboard dispatch, inline error, alignment & Needs you parity)", () => {
  it("preserves s.blockedMessage tail fallback in resolvePeekBodyViewModel and falls back to feed.screen / feed.blockedScreen so blocked cards never render an empty void", () => {
    // 1. Cached hc read / terminalRows tail in snapshot.tailTextByKey is preserved when OSC report.msg is absent
    const tailSnap = {
      now: 1_700_000_200_000,
      spaces: [{ id: "s1", name: "arbor", folder: "/repo", tabs: [{ id: "tab1", status: "blocked" }] }],
      panes: [{ pane: "p7", terminal: "t7", tab: "tab1", cwd: "/repo", status: "blocked" }],
      terminals: [{ address: "t7", status: "blocked", status_ms: 42_000 }],
      tailTextByKey: new Map([["t7@42000", "Allow bash: git push origin main?"]]),
    };
    const fromTail = resolvePeekBodyViewModel(
      { role: "peek-body", overlay: "ov-1", terminal: "t7", paneId: "p7" },
      tailSnap,
    );
    assert.equal(fromTail.status, "blocked");
    assert.equal(fromTail.blockedKindLabel, "Needs you");
    assert.equal(fromTail.blockedMessage, "Allow bash: git push origin main?");
    assert.equal(fromTail.blockedMessageIsFallback, false);
    assert.equal(fromTail.needsTailRead, false);
    assert.equal(fromTail.spaceId, "s1");
    assert.equal(fromTail.tabId, "tab1");
    assert.equal(fromTail.paneId, "p7");
    assert.equal(resolveBlockedPromptMessage(fromTail, { menu: [], interim: null, screen: null }), "Allow bash: git push origin main?");

    // Also strips matching kind prefix from cached tail when OSC kind is present without OSC msg
    const fromKindTail = resolvePeekBodyViewModel(
      { role: "peek-body", overlay: "ov-1", terminal: "t7", paneId: "p7" },
      {
        ...tailSnap,
        terminals: [{ address: "t7", status: "blocked", status_ms: 42_000, report: { kind: "permission" } }],
        tailTextByKey: new Map([["t7@42000", "Permission: Allow bash: git push origin main?"]]),
      },
    );
    assert.equal(fromKindTail.blockedKindLabel, "Permission");
    assert.equal(fromKindTail.blockedMessage, "Allow bash: git push origin main?");

    // 2. Without OSC or cached tail, resolvePeekBodyViewModel requests tail read & returns localized fallback,
    //    while resolveBlockedPromptMessage prefers feed.interim -> feed.screen / feed.blockedScreen -> localized fallback
    const noOscSnap = {
      ...tailSnap,
      tailTextByKey: new Map(),
    };
    const noOsc = resolvePeekBodyViewModel(
      { role: "peek-body", overlay: "ov-1", terminal: "t7", paneId: "p7" },
      noOscSnap,
    );
    assert.equal(noOsc.blockedMessage, "Waiting for your response");
    assert.equal(noOsc.blockedMessageIsFallback, true);
    assert.equal(noOsc.needsTailRead, true);
    assert.equal(noOsc.tailKey, "t7@42000");

    // feed.interim beats generic fallback
    assert.equal(
      resolveBlockedPromptMessage(noOsc, { interim: "Need permission to run cargo test.", menu: [], screen: "ignored" }),
      "Need permission to run cargo test.",
    );

    // feed.screen tail beats generic fallback when both blockedMessage (concrete) and feed.interim are empty
    const screenText = [
      "╭──────────────────────╮",
      "│ Bash command         │",
      "│   npm run build      │",
      "│ Allow command? [y/N] │",
      "╰──────────────────────╯",
      " > ",
    ].join("\n");
    assert.equal(
      resolveBlockedPromptMessage(noOsc, { interim: null, menu: [], screen: screenText }),
      "Bash command\nnpm run build\nAllow command? [y/N]",
    );

    // feed.blockedScreen strips trailing numbered choices when feed.menu already renders them
    const menuScreen = [
      "────────────────────────",
      " Bash command",
      "   rm -rf dist",
      " Do you want to proceed?",
      " ❯ 1. Yes",
      "   2. No (esc)",
    ].join("\n");
    assert.equal(
      extractBlockedScreenTail(menuScreen, { stripMenu: true }),
      "Bash command\nrm -rf dist\nDo you want to proceed?",
    );
    assert.equal(
      resolveBlockedPromptMessage(noOsc, {
        interim: null,
        screen: null,
        blockedScreen: menuScreen,
        menu: [
          { key: "1", label: "Yes" },
          { key: "2", label: "No" },
        ],
      }),
      "Bash command\nrm -rf dist\nDo you want to proceed?",
    );

    // Completely empty feed still shows localized fallback rather than an empty void
    assert.equal(
      resolveBlockedPromptMessage({ status: "blocked", locale: "en", blockedMessage: null }, { interim: null, menu: [], screen: null }),
      "Waiting for your response",
    );
  });

  it("adapts blocked permission Peek Window height to ~210-250px while keeping bottom-right anchoring and full 380px height for replies/menus", () => {
    const compactShort = computeAdaptivePeekHeight({
      status: "blocked",
      oscMsg: "Allow bash: npm test",
    });
    assert.ok(
      compactShort >= PEEK_WINDOW_BLOCKED_MIN_HEIGHT && compactShort <= 250,
      `expected compact blocked height in [220, 250], got ${compactShort}`,
    );
    assert.equal(PEEK_WINDOW_BLOCKED_DEFAULT_HEIGHT, 236);

    const compactNoMsg = computeAdaptivePeekHeight({ status: "blocked" });
    assert.ok(compactNoMsg >= 220 && compactNoMsg <= 250);

    const tallerMenu = computeAdaptivePeekHeight(
      { status: "blocked", oscMsg: "Choose deployment target\nProduction cluster eu-west-1" },
      { menuCount: 4 },
    );
    assert.ok(tallerMenu > compactShort && tallerMenu <= PEEK_WINDOW_DEFAULT_HEIGHT);

    // Non-blocked states and long replies keep full 380px height
    assert.equal(computeAdaptivePeekHeight({ status: "working" }), PEEK_WINDOW_DEFAULT_HEIGHT);
    assert.equal(computeAdaptivePeekHeight({ status: "done" }), PEEK_WINDOW_DEFAULT_HEIGHT);
    assert.equal(
      computeAdaptivePeekHeight({ status: "blocked" }, { hasLongReply: true }),
      PEEK_WINDOW_DEFAULT_HEIGHT,
    );

    // buildPeekOverlaySpec itself produces compact adaptive height for blocked targets (covering
    // Sidebar right-click Peek, Inbox/Child Terminal Peek, and drag-to-Peek, not just toast clicks)
    const viewport = { width: 1440, height: 900 };
    const meta = { terminal: "t7", status: "blocked", oscMsg: "Allow bash: git status" };
    const baseSpec = buildPeekOverlaySpec(meta, viewport, { zoom: 1, cascadeIndex: 0 });
    assert.equal(baseSpec.height, compactShort);
    assert.equal(baseSpec.at.y + baseSpec.height, viewport.height - PEEK_WINDOW_MARGIN_BOTTOM);
    const adapted = applyAdaptivePeekHeight(baseSpec, meta, viewport, { zoom: 1, cascadeIndex: 0 });
    assert.equal(adapted.height, compactShort);
    assert.equal(adapted.at.x, baseSpec.at.x);
    assert.equal(adapted.at.y + adapted.height, viewport.height - PEEK_WINDOW_MARGIN_BOTTOM);

    // blockedSnippet forwarded from sidebar also sizes compactly and propagates to body props
    const sidebarBlockedSpec = buildPeekOverlaySpec(
      { terminal: "t9", status: "blocked", blockedSnippet: "Allow bash: cargo test" },
      viewport,
    );
    assert.equal(sidebarBlockedSpec.height, compactShort);
    assert.equal(sidebarBlockedSpec.layout.children[1].content.props.blockedMessage, "Allow bash: cargo test");

    // Working spec stays at full 380px height
    const workingMeta = { terminal: "t8", status: "working" };
    const workingBase = buildPeekOverlaySpec(workingMeta, viewport);
    const workingAdapted = applyAdaptivePeekHeight(workingBase, workingMeta, viewport);
    assert.equal(workingBase.height, PEEK_WINDOW_DEFAULT_HEIGHT);
    assert.equal(workingAdapted.height, PEEK_WINDOW_DEFAULT_HEIGHT);
    assert.deepEqual(workingAdapted.at, workingBase.at);
  });

  it("wires Enter (Approve / choice 1), Esc (Reject when blocked+empty, Close when non-blocked), 1-9 menu choices, and Cmd+W close", () => {
    const menu = [
      { key: "1", label: "Yes" },
      { key: "2", label: "Yes, always" },
      { key: "3", label: "No" },
    ];

    // Enter via composer submit: blocked + empty -> Approve (no menu) or choice 1 (menu)
    assert.deepEqual(resolvePeekSubmitAction("", { status: "blocked", menu: [] }), {
      type: "command",
      command: { kind: "key", key: "enter" },
    });
    assert.deepEqual(resolvePeekSubmitAction("   ", { status: "blocked", menu }), {
      type: "command",
      command: { kind: "choice", key: "1" },
    });
    assert.deepEqual(resolvePeekSubmitAction("run tests instead", { status: "blocked", menu }), {
      type: "reply",
      text: "run tests instead",
      blocked: true,
    });
    assert.equal(resolvePeekSubmitAction("", { status: "working", menu: [] }), null);
    assert.equal(resolvePeekSubmitAction("hi", { status: "ended", menu: [] }), null);

    // onKey: Enter when blocked + empty
    assert.deepEqual(
      resolvePeekKeyAction({ key: "enter" }, { status: "blocked", hasText: false, menu: [] }),
      { type: "command", command: { kind: "key", key: "enter" } },
    );
    assert.deepEqual(
      resolvePeekKeyAction({ key: "enter" }, { status: "blocked", hasText: false, menu }),
      { type: "command", command: { kind: "choice", key: "1" } },
    );

    // onKey: Escape when blocked + empty -> Reject (never closes window!)
    assert.deepEqual(
      resolvePeekKeyAction({ key: "escape" }, { status: "blocked", hasText: false, menu: [] }),
      { type: "command", command: { kind: "key", key: "esc" } },
    );
    // onKey: Escape when blocked + draft text -> clears draft without closing or rejecting
    assert.deepEqual(
      resolvePeekKeyAction({ key: "escape" }, { status: "blocked", hasText: true, menu: [] }),
      { type: "clear-input" },
    );
    // onKey: Escape when non-blocked -> closes window
    assert.deepEqual(
      resolvePeekKeyAction({ key: "escape" }, { status: "working", hasText: false, menu: [] }),
      { type: "close" },
    );
    assert.deepEqual(
      resolvePeekKeyAction({ key: "escape" }, { status: "done", hasText: true, menu: [] }),
      { type: "close" },
    );

    // Cmd+W always closes window (even when blocked + empty)
    assert.deepEqual(
      resolvePeekKeyAction(
        { key: "w", modifiers: { platform: true } },
        { status: "blocked", hasText: false, menu },
      ),
      { type: "close" },
    );

    // 1-9 menu choices when blocked + empty (both onKey and focused Input digit interception)
    assert.deepEqual(
      resolvePeekKeyAction({ key: "2" }, { status: "blocked", hasText: false, menu }),
      { type: "command", command: { kind: "choice", key: "2" } },
    );
    assert.equal(
      resolvePeekKeyAction({ key: "9" }, { status: "blocked", hasText: false, menu }),
      null,
    );
    assert.equal(
      resolvePeekKeyAction({ key: "2" }, { status: "blocked", hasText: true, menu }),
      null,
    );
    assert.deepEqual(
      resolvePeekBlockedDigitInput("3", false, { status: "blocked", menu }),
      { kind: "choice", key: "3" },
    );
    assert.equal(resolvePeekBlockedDigitInput("3", true, { status: "blocked", menu }), null);
    assert.equal(resolvePeekBlockedDigitInput("1", false, { status: "blocked", menu: [] }), null);
    assert.equal(resolvePeekBlockedDigitInput("a", false, { status: "blocked", menu }), null);
  });

  it("renders inline error strip with Focus action instead of composer error tooltip, aligns peek-header px(8) with peek-body px(8), and unifies 'Needs you' across all 8 locales", () => {
    const __dirname = path.dirname(fileURLToPath(import.meta.url));
    const toastModDir = path.resolve(__dirname, "..", "mods", "arbor-toast");
    const headerSrc = fs.readFileSync(path.join(toastModDir, "peek-header.js"), "utf8");
    const bodySrc = fs.readFileSync(path.join(toastModDir, "peek-body.js"), "utf8");
    const sessionSrc = fs.readFileSync(path.join(toastModDir, "peek-body-session.js"), "utf8");

    // 6px left padding alignment fixed: header matches body's px(8)
    assert.match(headerSrc, /\.px\(SPACE\.s4\)/);
    assert.match(bodySrc, /\.px\(SPACE\.s4\)/);
    assert.equal(/\.px\(SPACE\.s1\)/.test(headerSrc), false, "peek-header.js must not use 2px side padding");

    // Inline error banner above composer with clickable Focus button (and no tooltip-only ui.error on composer)
    assert.match(bodySrc, /peek-error-/);
    assert.match(bodySrc, /peek-error-focus-/);
    assert.match(bodySrc, /ui\.labels\.errorBanner/);
    assert.match(bodySrc, /ui\.labels\.focusAction/);
    assert.match(bodySrc, /handlers\.onFocus/);
    assert.equal(
      /\.tooltip\(ui\.error\)/.test(bodySrc),
      false,
      "peek-body.js must not hide send errors in a hover-only tooltip on the composer",
    );
    assert.match(sessionSrc, /peek\.error\.unreachable/);
    assert.match(sessionSrc, /peek\.error\.focus/);
    assert.match(sessionSrc, /executePeekFocus/);

    // "Needs you" parity across all 8 locales
    assert.equal(LOCALE_CATALOGS.en["peek.status.blocked"], "Needs you");
    for (const loc of SUPPORTED_LOCALES) {
      const cat = LOCALE_CATALOGS[loc.code];
      assert.equal(
        cat["peek.status.blocked"],
        cat["common.status.blocked"],
        `${loc.code}: peek.status.blocked must match common.status.blocked`,
      );
      assert.equal(
        cat["peek.status.blocked"],
        cat["toast.status.needsYou"],
        `${loc.code}: peek.status.blocked must match toast.status.needsYou`,
      );
      assert.ok(
        typeof cat["peek.error.unreachable"] === "string" && cat["peek.error.unreachable"].trim().length > 0,
        `${loc.code}: missing peek.error.unreachable`,
      );
      assert.ok(
        typeof cat["peek.error.focus"] === "string" && cat["peek.error.focus"].trim().length > 0,
        `${loc.code}: missing peek.error.focus`,
      );
    }

    // Scoped key_context + cx.bind_keys + on_action intercepts Cmd+W before Herdr's global tab.close
    assert.equal(PEEK_KEY_CONTEXT, "ArborPeekBody");
    assert.equal(PEEK_ACTIONS.close, "arbor-peek::close");
    assert.deepEqual(peekKeyBindings(), [
      { keystroke: "cmd-w", action: "arbor-peek::close", context: "ArborPeekBody" },
    ]);
    assert.match(bodySrc, /\.key_context\(PEEK_KEY_CONTEXT\)/);
    assert.match(bodySrc, /\.on_action\(PEEK_ACTIONS\.close/);
    assert.match(sessionSrc, /cx\?\.bind_keys\s*===\s*"function"/);
    assert.match(sessionSrc, /cx\.bind_keys\(peekKeyBindings\(\)\)/);
    assert.match(sessionSrc, /onClose:\s*\(\)\s*=>\s*this\.closeOverlayWindow\(\)/);

    // applyPeekStatusOverride also projects "Needs you"
    const idleHeader = resolvePeekHeaderViewModel({ overlay: "ov-1", terminal: "t7" }, {
      terminals: [{ address: "t7", status: "idle" }],
    });
    const blockedOverride = applyPeekStatusOverride(idleHeader, { t7: "blocked" }, "en");
    assert.equal(blockedOverride.statusLabel, "Needs you");
    assert.equal(blockedOverride.blockedKindLabel, "Needs you");
  });
});

describe("arbor-toast Peek Window — every blocked choice visible", () => {
  const viewport = { width: 1440, height: 900 };
  // Window chrome (10px padding top and bottom, 50px header, 8px gap) + composer (34px) + the
  // two 8px gaps around the choices block + one 26px row per choice with 2px between rows.
  const minHeightFor = (choices, messageLines = 1) =>
    20 + 50 + 8 + 34 + 16 + choices * 26 + (choices - 1) * 2 + 18 + messageLines * 18;

  it("sizes 3 and 4 choices with room for every row, within the 6-choice and max-height caps", () => {
    const meta = { status: "blocked", oscMsg: "Allow bash: rm -rf dist" };
    for (const n of [3, 4]) {
      const h = computeAdaptivePeekHeight(meta, { menuCount: n });
      assert.ok(h >= minHeightFor(n), `${n} choices: ${h}px < ${minHeightFor(n)}px`);
    }
    assert.ok(computeAdaptivePeekHeight(meta, { menuCount: 4 }) > computeAdaptivePeekHeight(meta, { menuCount: 3 }));
    // 6-choice cap: 9 choices size like 6; never above the default height.
    assert.equal(
      computeAdaptivePeekHeight(meta, { menuCount: 9 }),
      computeAdaptivePeekHeight(meta, { menuCount: 6 }),
    );
    assert.ok(computeAdaptivePeekHeight(meta, { menuCount: 6 }) <= PEEK_WINDOW_DEFAULT_HEIGHT);
  });

  it("reapplies height and bottom-anchored cascaded position when the parsed menu count changes", () => {
    const props = { role: PEEK_BODY_ROLE, overlay: "ov-1", terminal: "t7", status: "blocked", oscMsg: "Allow bash: rm -rf dist" };
    const openPips = ["t3", "t7"];
    const spec = resolvePeekResizeSpec(props, {
      status: "blocked",
      menuCount: 3,
      viewport,
      zoom: 2,
      openPips,
      draft: "half typed",
    });
    assert.ok(spec, "a newly read 3-choice menu resizes the window");
    assert.equal(spec.key, "arbor-pip:t7");
    assert.ok(spec.height >= minHeightFor(3));
    // Cascade slot 1 (t7 is second open Peek), bottom-anchored, in window pixels (zoom 2).
    assert.equal(spec.at.y, (viewport.height - spec.height - PEEK_WINDOW_MARGIN_BOTTOM - PEEK_WINDOW_CASCADE_STEP) * 2);
    assert.equal(
      spec.at.x,
      (viewport.width - PEEK_WINDOW_DEFAULT_WIDTH - PEEK_WINDOW_MARGIN_RIGHT - PEEK_WINDOW_CASCADE_STEP) * 2,
    );
    // The reopened body knows what it was sized for, and keeps the half-typed reply.
    const bodyProps = spec.layout.children[1].content.props;
    assert.equal(bodyProps.menuCount, 3);
    assert.equal(bodyProps.draft, "half typed");
    assert.equal(spec.layout.children[0].content.props.draft, undefined);

    // Same count again: nothing to do (no reopen loop).
    assert.equal(
      resolvePeekResizeSpec({ ...props, menuCount: 3 }, { status: "blocked", menuCount: 3, viewport, openPips }),
      null,
    );
    // Counts past the 6-choice cap size the same, so they never reopen.
    assert.equal(
      resolvePeekResizeSpec({ ...props, menuCount: 6 }, { status: "blocked", menuCount: 8, viewport, openPips }),
      null,
    );
    // A different menu resizes again.
    assert.ok(resolvePeekResizeSpec({ ...props, menuCount: 3 }, { status: "blocked", menuCount: 4, viewport, openPips }));
    // Menu not read yet, or no viewport: leave the window alone. Not blocked: the non-blocked
    // height (arbor-peek-review-fixes.test.js covers the way back).
    assert.equal(resolvePeekResizeSpec(props, { status: "blocked", menuCount: 0, viewport, openPips }), null);
    assert.equal(
      resolvePeekResizeSpec(props, { status: "working", menuCount: 3, viewport, openPips }).height,
      PEEK_WINDOW_DEFAULT_HEIGHT,
    );
    assert.equal(resolvePeekResizeSpec(props, { status: "blocked", menuCount: 3, viewport: null, openPips }), null);

    // Viewport cap (55%) still holds.
    const small = { width: 1000, height: 420 };
    const capped = resolvePeekResizeSpec(props, { status: "blocked", menuCount: 6, viewport: small, openPips: ["t7"] });
    assert.equal(capped.height, Math.floor(420 * 0.55));
    assert.equal(capped.at.y, 420 - capped.height - PEEK_WINDOW_MARGIN_BOTTOM);
    // Once both heights hit the cap, a bigger menu has nothing to resize.
    assert.equal(
      resolvePeekResizeSpec({ ...props, menuCount: 5 }, { status: "blocked", menuCount: 6, viewport: { width: 1000, height: 300 }, openPips: ["t7"] }),
      null,
    );
  });

  it("renders menu choices in a fixed block between the scroll column and the composer, and reapplies the window size from the body", () => {
    const __dirname = path.dirname(fileURLToPath(import.meta.url));
    const toastModDir = path.resolve(__dirname, "..", "mods", "arbor-toast");
    const strip = (src) => src.replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\//g, "");
    const bodySrc = strip(fs.readFileSync(path.join(toastModDir, "peek-body.js"), "utf8"));
    const sessionSrc = strip(fs.readFileSync(path.join(toastModDir, "peek-body-session.js"), "utf8"));

    const root = bodySrc.slice(bodySrc.indexOf("export function renderPeekBody"));
    const scrollAt = root.indexOf("peek-body-scroll-");
    const choicesAt = root.indexOf("renderBlockedChoices(");
    const composerAt = root.indexOf("renderComposer(");
    assert.ok(scrollAt > 0, "body keeps one scroll column");
    assert.ok(choicesAt > scrollAt, "choices render after (outside) the scroll column");
    assert.ok(composerAt > choicesAt, "choices render above the composer");
    // The scrolling content no longer carries the rows.
    const blocked = bodySrc.slice(bodySrc.indexOf("function renderBlocked("), bodySrc.indexOf("function renderBlockedChoices("));
    assert.equal(/renderChoiceRow\(/.test(blocked), false, "renderBlocked must not render the choice rows");
    // Rows stay clickable and Enter still picks choice 1.
    assert.match(bodySrc, /onPick: \(cx\) => handlers\.onCommand\?\.\(c\.command, cx\)/);
    assert.deepEqual(resolvePeekSubmitAction("", { status: "blocked", menu: [{ key: "1", label: "Yes" }, { key: "2", label: "No" }, { key: "3", label: "Ask" }] }), {
      type: "command",
      command: { kind: "choice", key: "1" },
    });

    // The body applies the resize under the same key when the parsed menu count changes.
    assert.match(sessionSrc, /resolvePeekResize\(/);
    assert.match(sessionSrc, /herdr\.openOverlay\(/);
    assert.match(sessionSrc, /OPEN_PIPS_SHARED_KEY/);
  });
});

describe("arbor-toast Peek Window — no In-App Toast for a terminal whose Peek is open", () => {
  const sessionToast = (action, title = "Done") => ({
    title,
    body: "",
    level: "info",
    action,
  });

  it("leaves the queue unchanged for a toast targeting an open-Peek terminal", () => {
    const existing = toastQueue.enqueueToastPayload([], sessionToast({ name: "agent.focus", args: { terminal: "t9" } }), {
      now: 1_000,
      seq: 1,
    });
    const next = toastQueue.enqueueToastPayload(
      existing,
      sessionToast({ name: "agent.focus", args: { terminal: "t7" } }),
      { now: 2_000, seq: 2, openPeekTerminals: ["t7"] },
    );
    assert.deepEqual(next, existing);
  });

  it("still enqueues a toast for another terminal while a different terminal's Peek is open", () => {
    const next = toastQueue.enqueueToastPayload(
      [],
      sessionToast({ name: "agent.focus", args: { terminal: "t9" } }, "Other session"),
      { now: 2_000, seq: 2, openPeekTerminals: ["t7"] },
    );
    assert.equal(next.length, 1);
    assert.equal(next[0].props.title, "Other session");
  });

  it("resolves a pane-targeted toast to its terminal through the live panes before the check", () => {
    const panes = [
      { pane: "p1", terminal: "t9", tab: "tab1" },
      { pane: "p2", terminal: "t7", tab: "tab1" },
    ];
    const skipped = toastQueue.enqueueToastPayload(
      [],
      sessionToast({ name: "pane.focus", args: { pane: "p2" } }),
      { now: 2_000, seq: 2, openPeekTerminals: ["t7"], panes },
    );
    assert.deepEqual(skipped, []);

    const kept = toastQueue.enqueueToastPayload(
      [],
      sessionToast({ name: "pane.focus", args: { pane: "p1" } }),
      { now: 2_000, seq: 3, openPeekTerminals: ["t7"], panes },
    );
    assert.equal(kept.length, 1);
  });

  it("leaves non-session toasts (remote login, general alerts) unaffected by open Peeks", () => {
    const login = toastQueue.enqueueToastPayload(
      [],
      { title: "Login", body: "vps needs login; run hc machine login vps", level: "warning" },
      { now: 2_000, seq: 2, openPeekTerminals: ["t7"] },
    );
    assert.equal(login.length, 1);
    const alert = toastQueue.enqueueToastPayload(
      login,
      { title: "Theme reloaded", body: "", level: "info", action: { name: "tab.select", args: { tab: "tab1" } } },
      { now: 2_100, seq: 3, openPeekTerminals: ["t7"] },
    );
    assert.equal(alert.length, 2);
  });

  it("wires the shared open-Peek registry into the forward, after and independent of the System Notification", () => {
    const testDir = path.dirname(fileURLToPath(import.meta.url));
    const mainSrc = fs.readFileSync(path.join(testDir, "..", "mods", "arbor-toast", "main.js"), "utf8");

    const forwardStart = mainSrc.indexOf("forwardToHostQueue(p, cx) {");
    assert.ok(forwardStart > 0, "forwardToHostQueue exists");
    const forwardBody = mainSrc.slice(forwardStart, mainSrc.indexOf("\n  }\n", forwardStart));
    assert.match(forwardBody, /openPeekTerminals:\s*herdr\.shared\(OPEN_PIPS_SHARED_KEY\)/);
    assert.match(forwardBody, /panes:\s*herdr\.panes\(\)/);

    // The System Notification fires before (and not inside) the forward, so a skipped toast
    // still alerts the user while Herdr is out of focus.
    const notifyIdx = mainSrc.indexOf(".notify(p)");
    const forwardCallIdx = mainSrc.indexOf("this.forwardToHostQueue(p, cx)");
    assert.ok(notifyIdx > 0 && forwardCallIdx > notifyIdx);
    assert.equal(/notify|systemNotifier/i.test(forwardBody.replace(/cx\.notify/g, "")), false);
  });

  it("Collapse-to-Toast unregisters the Peek before enqueueing its own toast", () => {
    const testDir = path.dirname(fileURLToPath(import.meta.url));
    const mainSrc = fs.readFileSync(path.join(testDir, "..", "mods", "arbor-toast", "main.js"), "utf8");
    const collapseSites = [...mainSrc.matchAll(/executePeekCollapse\(/g)].map((m) => m.index);
    assert.ok(collapseSites.length >= 2);
    for (const idx of collapseSites) {
      const before = mainSrc.slice(Math.max(0, idx - 900), idx);
      const lastUnregister = before.lastIndexOf("this.unregisterPipTerminal(");
      assert.ok(lastUnregister >= 0, "collapse unregisters the Peek first");
      assert.equal(before.slice(lastUnregister).includes("enqueueToastPayload"), false);
    }
  });
});

describe("Peek Window — last prompt as context", () => {
  it("folds a prompt onto one line, cuts it at PROMPT_MAX_CHARS with an ellipsis, and drops empty ones", () => {
    assert.equal(promptText("  fix\n\n  the   test "), "fix the test");
    assert.equal(promptText("   "), null);
    assert.equal(promptText(null), null);
    const long = promptText("x".repeat(1000));
    assert.equal(long.length, PROMPT_MAX_CHARS);
    assert.ok(long.endsWith("…"));
    assert.equal(promptText("x".repeat(PROMPT_MAX_CHARS)), "x".repeat(PROMPT_MAX_CHARS));
  });
});
