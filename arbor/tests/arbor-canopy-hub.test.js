import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  GIT_POLL_MS,
  TELEMETRY_HUB_SYMBOL,
  acquireTelemetryHub,
  collectActiveGitTargets,
  createGitProbe,
  createTelemetryHub,
  parseGitPorcelainV2Branch,
} from "../mods/arbor-pane/core/telemetry-hub.js";
import {
  SYSTEM_CHROME_SYMBOL,
  acquireSystemChromeSync,
  createSystemChromeSync,
  formatDockBadge,
  formatWindowTitle,
  resolveSystemChromeInput,
} from "../mods/arbor-status/core/system-chrome.js";
import { projectPaneHeaderRow } from "../mods/arbor-pane/core/telemetry-row.js";
import { DEFAULT_CANOPY_SETTINGS } from "../mods/arbor-pane/core/canopy-schema.js";

describe("VM-scoped ref-counted Telemetry Hub (ADR 0004)", () => {
  it("shares one singleton on Symbol.for('herdr-works.arbor.telemetryHub'), deduplicates probe adapters, ref-counts running, and tracks visibility", () => {
    assert.equal(TELEMETRY_HUB_SYMBOL, Symbol.for("herdr-works.arbor.telemetryHub"));

    const fakeRoot = {};
    const hubA = acquireTelemetryHub(fakeRoot);
    const hubB = acquireTelemetryHub(fakeRoot);
    assert.equal(hubA, hubB);
    assert.equal(fakeRoot[TELEMETRY_HUB_SYMBOL], hubA);

    // Registering the same probe adapter id from two mounted panes keeps only the first
    const first = { id: "machine", version: 1, cadenceMs: 1000, probe: async () => {} };
    assert.equal(hubA.registerProbe(first), first);
    assert.equal(hubB.registerProbe({ ...first }), first, "an equal version keeps the registered adapter");
    assert.equal(hubA.probeAdapter("machine"), first);
    assert.equal(hubA.isRunning(), false, "the hub stays idle until the first subscriber joins");

    let calls1 = 0;
    let calls2 = 0;
    const unsub1 = hubA.subscribe(() => {
      calls1 += 1;
    });
    assert.equal(hubA.subscriberCount(), 1);
    assert.equal(hubA.isRunning(), true);

    const unsub2 = hubB.subscribe(() => {
      calls2 += 1;
    });
    assert.equal(hubA.subscriberCount(), 2);

    // In-memory updates push to all subscribers only when data actually changes
    hubA.updateMachine("local", { cpuPct: 18, memUsedBytes: 14_000, memTotalBytes: 32_000 });
    assert.equal(calls1, 1);
    assert.equal(calls2, 1);

    // Identical payload does not re-notify
    hubA.updateMachine("local", { cpuPct: 18, memUsedBytes: 14_000, memTotalBytes: 32_000 });
    assert.equal(calls1, 1);
    assert.equal(calls2, 1);

    // Agent, git & quota updates notify once on change
    hubA.updateAgent("t1", { model: "Opus 4.6", effort: "high", contextPct: 62 });
    hubA.updateGit('["local","/repo"]', { branch: "feat/oauth", dirty: true, ahead: 3, behind: 0 });
    hubA.updateQuota(null, {
      updatedAt: 1_700_000_000_000,
      refreshing: false,
      providers: {
        claude: { provider: "claude", status: "ok", windows: [{ id: "5h", label: "5h", usedPct: 12, resetsAt: null }] },
      },
    });
    // Identical quota payload does not re-notify
    hubA.updateQuota("local", {
      updatedAt: 1_700_000_000_000,
      refreshing: false,
      providers: {
        claude: { provider: "claude", status: "ok", windows: [{ id: "5h", label: "5h", usedPct: 12, resetsAt: null }] },
      },
    });
    assert.equal(calls1, 4);
    assert.equal(calls2, 4);
    assert.equal(hubB.getSnapshot().agents.t1.model, "Opus 4.6");
    assert.equal(hubB.getSnapshot().git['["local","/repo"]'].ahead, 3);
    assert.equal(hubB.getSnapshot().quotas.local.providers.claude.windows[0].usedPct, 12);

    // Visibility is one VM-wide flag
    hubA.setVisible(false);
    assert.equal(hubB.isVisible(), false);
    hubA.setVisible(true);
    assert.equal(hubB.isVisible(), true);

    // Idempotent unsubscribe: calling unsub1 twice only decrements once
    unsub1();
    unsub1();
    assert.equal(hubA.subscriberCount(), 1);
    assert.equal(hubA.isRunning(), true);

    // Final unsubscribe stops the hub and cleans up root symbol
    unsub2();
    assert.equal(hubA.subscriberCount(), 0);
    assert.equal(hubA.isRunning(), false);
    assert.equal(fakeRoot[TELEMETRY_HUB_SYMBOL], undefined);
  });

  it("parses git status --porcelain=v2 --branch for branch, ahead/behind, and dirty state", () => {
    const dirtyAhead = parseGitPorcelainV2Branch([
      "# branch.oid 1234567890abcdef",
      "# branch.head feat/oauth",
      "# branch.upstream origin/feat/oauth",
      "# branch.ab +3 -1",
      "1 .M N... 100644 100644 100644 abc def src/app.js",
      "? untracked.txt",
    ].join("\n"));
    assert.deepEqual(dirtyAhead, {
      branch: "feat/oauth",
      ahead: 3,
      behind: 1,
      dirty: true,
    });

    const cleanNoUpstream = parseGitPorcelainV2Branch([
      "# branch.oid 1234567890abcdef",
      "# branch.head main",
    ].join("\n"));
    assert.deepEqual(cleanNoUpstream, {
      branch: "main",
      ahead: null,
      behind: null,
      dirty: false,
    });

    const detached = parseGitPorcelainV2Branch("# branch.head (detached)\n");
    assert.deepEqual(detached, {
      branch: null,
      ahead: null,
      behind: null,
      dirty: false,
    });
  });
});

describe("System chrome sync — deduplicated setBadge and setWindowTitle", () => {
  it("formats Dock badge and OS window title accurately across blocked, clean, branchless, and disabled states", () => {
    assert.equal(formatDockBadge(3, true), "3");
    assert.equal(formatDockBadge(0, true), "");
    assert.equal(formatDockBadge(3, false), "");

    assert.equal(
      formatWindowTitle({
        workspaceName: "herdr-cloud",
        branch: "feat/oauth",
        blockedCount: 2,
        enabled: true,
      }),
      "[!2] herdr-cloud (feat/oauth) — Arbor",
    );
    assert.equal(
      formatWindowTitle({
        workspaceName: "herdr-cloud",
        branch: "feat/oauth",
        blockedCount: 0,
        enabled: true,
      }),
      "herdr-cloud (feat/oauth) — Arbor",
    );
    assert.equal(
      formatWindowTitle({
        workspaceName: "herdr-cloud",
        branch: null,
        blockedCount: 0,
        enabled: true,
      }),
      "herdr-cloud — Arbor",
    );
    assert.equal(
      formatWindowTitle({
        workspaceName: "",
        branch: null,
        blockedCount: 1,
        enabled: true,
      }),
      "[!1] Arbor",
    );
    assert.equal(
      formatWindowTitle({
        workspaceName: "",
        branch: null,
        blockedCount: 0,
        enabled: true,
      }),
      "Arbor",
    );
    assert.equal(
      formatWindowTitle({
        workspaceName: "herdr-cloud",
        branch: "main",
        blockedCount: 1,
        enabled: false,
      }),
      null,
    );
  });

  it("calls setBadge and setWindowTitle on initial sync and only when formatted values change", () => {
    const badges = [];
    const titles = [];
    const syncer = createSystemChromeSync({
      setBadge: (v) => badges.push(v),
      setWindowTitle: (v) => titles.push(v),
    });

    const state1 = {
      workspaceName: "arbor",
      branch: "main",
      blockedCount: 0,
      dockBadgeEnabled: true,
      windowTitleEnabled: true,
    };

    // Initial startup sync applies both
    syncer.sync(state1);
    assert.deepEqual(badges, [""]);
    assert.deepEqual(titles, ["arbor (main) — Arbor"]);

    // Repeated renders with identical state make zero calls
    syncer.sync(state1);
    syncer.sync(state1);
    assert.equal(badges.length, 1);
    assert.equal(titles.length, 1);

    // Blocked count changes -> updates both
    syncer.sync({ ...state1, blockedCount: 2 });
    assert.deepEqual(badges, ["", "2"]);
    assert.deepEqual(titles, ["arbor (main) — Arbor", "[!2] arbor (main) — Arbor"]);

    // Branch changes only -> updates title only, not badge
    syncer.sync({ ...state1, blockedCount: 2, branch: "feat/canopy" });
    assert.deepEqual(badges, ["", "2"]);
    assert.deepEqual(titles, [
      "arbor (main) — Arbor",
      "[!2] arbor (main) — Arbor",
      "[!2] arbor (feat/canopy) — Arbor",
    ]);

    // Disabling settings clears badge to "" and restores title to null
    syncer.sync({
      ...state1,
      blockedCount: 2,
      branch: "feat/canopy",
      dockBadgeEnabled: false,
      windowTitleEnabled: false,
    });
    assert.deepEqual(badges, ["", "2", ""]);
    assert.deepEqual(titles, [
      "arbor (main) — Arbor",
      "[!2] arbor (main) — Arbor",
      "[!2] arbor (feat/canopy) — Arbor",
      null,
    ]);
  });

  it("shares VM-singleton system-chrome state across arbor-sidebar & arbor-status so hidden status bar never stalls badge or window title", () => {
    assert.equal(SYSTEM_CHROME_SYMBOL, Symbol.for("herdr-works.arbor.systemChrome"));
    const fakeRoot = {};
    const badges = [];
    const titles = [];

    const sidebarChrome = acquireSystemChromeSync(
      { setBadge: (v) => badges.push(`sidebar:${v}`), setWindowTitle: (v) => titles.push(`sidebar:${v}`) },
      fakeRoot,
    );
    const statusChrome = acquireSystemChromeSync(
      { setBadge: (v) => badges.push(`status:${v}`), setWindowTitle: (v) => titles.push(`status:${v}`) },
      fakeRoot,
    );

    // Startup with statusBar hidden: arbor-sidebar applies badge + title immediately
    const hiddenCanopy = {
      ...DEFAULT_CANOPY_SETTINGS,
      statusBar: { ...DEFAULT_CANOPY_SETTINGS.statusBar, visible: false },
    };
    const input1 = resolveSystemChromeInput({
      spaces: [{ id: "sp1", name: "arbor", branch: "main", active: true }],
      panes: [{ pane: "p1", branch: "feat/fix", focused: true }],
      agents: [{ status: "blocked" }],
      focused: { pane: "p1" },
      canopy: hiddenCanopy,
    });
    sidebarChrome.sync(input1);
    assert.deepEqual(badges, ["sidebar:1"]);
    assert.deepEqual(titles, ["sidebar:[!1] arbor (feat/fix) — Arbor"]);

    // If arbor-status later mounts and renders the exact same state, VM-wide dedupe prevents duplicate host calls
    statusChrome.sync(input1);
    assert.equal(badges.length, 1);
    assert.equal(titles.length, 1);

    // When statusBar hides again and blocked count changes, arbor-sidebar continues updating badge + title
    const input2 = resolveSystemChromeInput({
      spaces: [{ id: "sp1", name: "arbor", branch: "main", active: true }],
      panes: [{ pane: "p1", branch: "feat/fix", focused: true }],
      agents: [],
      focused: { pane: "p1" },
      canopy: hiddenCanopy,
    });
    sidebarChrome.sync(input2);
    assert.deepEqual(badges, ["sidebar:1", "sidebar:"]);
    assert.deepEqual(titles, [
      "sidebar:[!1] arbor (feat/fix) — Arbor",
      "sidebar:arbor (feat/fix) — Arbor",
    ]);
  });
});

describe("Hidden status bar resilience — the hub's git probe feeds pane.branch dirty *", () => {
  it("keeps pane.branch dirty * live from arbor-pane alone when the status bar never mounted", async () => {
    assert.equal(GIT_POLL_MS, 15_000);
    const hub = createTelemetryHub();
    const execCalls = [];
    let dirtyNow = true;

    const liveState = {
      visible: true,
      canopy: DEFAULT_CANOPY_SETTINGS,
      machines: [
        { name: null, layout: "ready" },
        { name: "offline-box", layout: "unavailable" },
      ],
      spaces: [
        { id: "sp1", active: true, machine: null, folder: "/Users/alice/repo", tabs: [{ id: "tab1", active: true }] },
        { id: "sp2", active: false, machine: "offline-box", folder: "/srv/off", tabs: [{ id: "tab2", active: true }] },
      ],
      panes: [
        { pane: "p1", tab: "tab1", cwd: "/Users/alice/repo", branch: "feat/canopy", status: null, program: { key: "shell", name: "zsh", shell: true } },
      ],
    };

    const targets = collectActiveGitTargets(liveState);
    assert.equal(targets.length, 1);
    assert.equal(targets[0].folder, "/Users/alice/repo");

    const ports = {
      readRuntimeState: () => liveState,
      async exec(cmd, args, opts) {
        execCalls.push({ cmd, args, opts });
        return {
          code: 0,
          stdout: [
            "# branch.head feat/canopy",
            "# branch.ab +2 -0",
            ...(dirtyNow ? ["1 .M N... 100644 100644 100644 a b file.js"] : []),
          ].join("\n"),
          stderr: "",
        };
      },
    };

    const timers = [];
    const scheduler = {
      scheduleEvery(ms, fn) {
        const entry = { ms, fn, cancelled: false };
        timers.push(entry);
        return {
          cancel() {
            entry.cancelled = true;
          },
          isDone() {
            return entry.cancelled;
          },
        };
      },
    };

    // Only arbor-pane attaches (arbor-status is hidden / unmounted)
    hub.registerProbe(createGitProbe());
    const pane = hub.attach({ ports, scheduler });
    pane.reconcile();
    await hub.flush();

    assert.equal(execCalls.length, 1);
    assert.equal(execCalls[0].cmd, "git");
    assert.equal(execCalls[0].opts.cwd, "/Users/alice/repo");
    assert.equal(timers.length, 1);
    assert.equal(timers[0].ms, GIT_POLL_MS);

    const dirtyRow = projectPaneHeaderRow({
      pane: liveState.panes[0],
      space: liveState.spaces[0],
      canopy: DEFAULT_CANOPY_SETTINGS,
      telemetry: hub.getSnapshot(),
      widthPx: 600,
    });
    assert.equal(dirtyRow.left.find((c) => c.id === "pane.branch").text, "⎇ feat/canopy*");

    // An unchanged target set does not re-probe on reconcile; the 15s timer tick does
    pane.reconcile();
    await hub.flush();
    assert.equal(execCalls.length, 1);
    dirtyNow = false;
    timers[0].fn();
    await hub.flush();
    assert.equal(execCalls.length, 2);
    const cleanRow = projectPaneHeaderRow({
      pane: liveState.panes[0],
      space: liveState.spaces[0],
      canopy: DEFAULT_CANOPY_SETTINGS,
      telemetry: hub.getSnapshot(),
      widthPx: 600,
    });
    assert.equal(cleanRow.left.find((c) => c.id === "pane.branch").text, "⎇ feat/canopy");

    await pane.detach();
    assert.equal(timers[0].cancelled, true);
  });
});
