import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { LOCALE_CATALOGS, SUPPORTED_LOCALES } from "../mods/arbor-pane/core/i18n.js";
import {
  PANE_LAUNCH_POPUP_HEIGHT,
  PANE_LAUNCH_POPUP_WIDTH,
  SHARED_DOCK_CONTEXT_KEY,
  SHARED_KNOWN_AGENTS_KEY,
  SHARED_SETTINGS_KEY,
  buildPaneLaunchCommand,
  buildPaneQuickLaunchOverlaySpec,
  computePaneLaunchAnchor,
  dispatchPanePlusClick,
  handlePanePlusPress,
  readViewportWidth,
  resolvePaneLaunchTarget,
  resolvePanePlusAction,
  resolvePanePrimaryAgent,
} from "../mods/arbor-pane/core/pane-launch.js";
import { createDragRuntime } from "../mods/arbor-pane/core/pane-drag.js";

describe("arbor-pane Quick Launch — pane-scoped target resolution", () => {
  it("resolves distinct local and remote Workspace targets from each pane's own space/pane context", () => {
    const dockContext = {
      sessions: [
        {
          tabId: "tab-local",
          spaceId: "sp-local",
          workspaceKey: "local:/Users/alice/Projects/api",
          workspaceName: "api",
          folder: "/Users/alice/Projects/api",
          machine: null,
          branch: "feat/dock",
        },
        {
          tabId: "vps/tab-remote",
          spaceId: "vps/sp-remote",
          workspaceKey: "vps:/srv/edge-router",
          workspaceName: "edge-router",
          folder: "/srv/edge-router",
          machine: "vps",
          branch: "main",
        },
      ],
    };

    const localTarget = resolvePaneLaunchTarget({
      pane: {
        pane: "p1",
        tab: "tab-local",
        terminal: "t1",
        cwd: "/Users/alice/Projects/api",
        branch: "feat/dock",
      },
      space: {
        id: "sp-local",
        name: "api",
        folder: "/Users/alice/Projects/api",
        machine: null,
        branch: "feat/dock",
      },
      dockContext,
      home: "/Users/alice",
    });

    assert.deepEqual(localTarget, {
      kind: "branch-group",
      workspaceKey: "local:/Users/alice/Projects/api",
      name: "api",
      folder: "/Users/alice/Projects/api",
      machine: null,
      branch: "feat/dock",
      spaceId: "sp-local",
    });

    const remoteTarget = resolvePaneLaunchTarget({
      pane: {
        pane: "vps/p2",
        tab: "vps/tab-remote",
        terminal: "vps/t9",
        cwd: "/srv/edge-router/",
        branch: "main",
      },
      space: {
        id: "vps/sp-remote",
        name: "edge-router",
        folder: "/srv/edge-router",
        machine: "vps",
        branch: "main",
      },
      dockContext,
      home: "/Users/alice",
    });

    assert.deepEqual(remoteTarget, {
      kind: "branch-group",
      workspaceKey: "vps:/srv/edge-router",
      name: "edge-router",
      folder: "/srv/edge-router",
      machine: "vps",
      branch: "main",
      spaceId: "vps/sp-remote",
    });
  });

  it("handles split panes with distinct working directories and falls back safely when space metadata is sparse", () => {
    // Split pane whose live cwd differs from space.folder (e.g. linked worktree or sibling directory)
    const splitTarget = resolvePaneLaunchTarget({
      pane: {
        pane: "p-wt",
        tab: "tab-1",
        cwd: "/Users/alice/worktrees/api-auth",
        branch: "feat/pkce",
      },
      space: {
        id: "sp-1",
        name: "api",
        folder: "/Users/alice/Projects/api",
        machine: null,
      },
      dockContext: null,
      home: "/Users/alice",
    });
    assert.equal(splitTarget.folder, "/Users/alice/worktrees/api-auth");
    assert.equal(splitTarget.workspaceKey, "local:/Users/alice/worktrees/api-auth");
    assert.equal(splitTarget.name, "api-auth");
    assert.equal(splitTarget.spaceId, "sp-1");
    assert.equal(splitTarget.machine, null);

    // Sparse pane (no cwd, e.g. mod pane or initializing shell) falls back to space.folder
    const sparsePaneTarget = resolvePaneLaunchTarget({
      pane: { pane: "p-mod", tab: "tab-2", cwd: null, branch: null },
      space: { id: "sp-2", name: "web-console", named: true, folder: "/Users/alice/Projects/web", machine: null },
      dockContext: null,
      home: "/Users/alice",
    });
    assert.deepEqual(sparsePaneTarget, {
      kind: "workspace",
      workspaceKey: "local:/Users/alice/Projects/web",
      name: "web-console",
      folder: "/Users/alice/Projects/web",
      machine: null,
      branch: null,
      spaceId: "sp-2",
    });

    // Sparse space (space missing completely) infers remote machine prefix and falls back to "~"
    const sparseRemoteTarget = resolvePaneLaunchTarget({
      pane: { pane: "prod-box/p4", tab: "prod-box/tab-4", terminal: "prod-box/t4", cwd: "" },
      space: null,
      dockContext: null,
      home: "/Users/alice",
    });
    assert.deepEqual(sparseRemoteTarget, {
      kind: "workspace",
      workspaceKey: null,
      name: "prod-box",
      folder: "~",
      machine: "prod-box",
      branch: null,
      spaceId: null,
    });

    // Completely sparse local pane falls back to "~"
    const bareLocalTarget = resolvePaneLaunchTarget({
      pane: { pane: "p-bare", tab: "tab-bare" },
      space: { id: "sp-bare", folder: "", machine: "" },
      dockContext: null,
      home: "/Users/alice",
    });
    assert.deepEqual(bareLocalTarget, {
      kind: "workspace",
      workspaceKey: null,
      name: "",
      folder: "~",
      machine: null,
      branch: null,
      spaceId: "sp-bare",
    });
  });
});

describe("arbor-pane Quick Launch — modifier dispatch & multi-machine command routing", () => {
  const SAMPLE_AGENTS = [
    { key: "claude", name: "Claude Code", run: ["claude"], installed: true },
    { key: "codex", name: "Codex", run: ["codex", "--no-daemon"], installed: true },
    { key: "aider", name: "Aider", run: ["aider"], installed: false },
  ];

  it("maps plain click to menu, Shift/Cmd/Ctrl+Click to primary-agent, and Alt+Click to terminal", () => {
    assert.equal(resolvePanePlusAction({}, "macos"), "menu");
    assert.equal(resolvePanePlusAction({ shift: true }, "macos"), "primary-agent");
    assert.equal(resolvePanePlusAction({ shift: true }, "linux"), "primary-agent");
    assert.equal(resolvePanePlusAction({ platform: true }, "macos"), "primary-agent");
    assert.equal(resolvePanePlusAction({ control: true }, "macos"), "menu");
    assert.equal(resolvePanePlusAction({ control: true }, "linux"), "primary-agent");
    assert.equal(resolvePanePlusAction({ control: true }, "windows"), "primary-agent");
    assert.equal(resolvePanePlusAction({ alt: true }, "macos"), "terminal");
    assert.equal(resolvePanePlusAction({ alt: true, shift: true }, "macos"), "terminal");
  });

  it("resolves primary agent honoring defaultAgent setting and installed flag", () => {
    assert.equal(resolvePanePrimaryAgent(SAMPLE_AGENTS, null)?.key, "claude");
    assert.equal(resolvePanePrimaryAgent(SAMPLE_AGENTS, "codex")?.key, "codex");
    assert.equal(resolvePanePrimaryAgent(SAMPLE_AGENTS, "aider")?.key, "claude");
    assert.equal(resolvePanePrimaryAgent([], "codex"), null);
  });

  it("builds tab.new (with folder, never cwd) for open local/remote spaces and space.new (with machine ?? '') when unmapped", () => {
    const spaces = [
      { id: "sp-local", folder: "/Users/alice/Projects/api", machine: null, tabs: [{ id: "tab-1" }] },
      { id: "vps/sp-remote", folder: "/srv/edge", machine: "vps", tabs: [{ id: "vps/tab-1" }] },
    ];
    const panes = [
      { pane: "p1", tab: "tab-1", cwd: "/Users/alice/Projects/api" },
      { pane: "vps/p1", tab: "vps/tab-1", cwd: "/srv/edge" },
    ];

    // Local open space -> tab.new with primary agent
    const openLocal = buildPaneLaunchCommand({
      target: { spaceId: "sp-local", folder: "/Users/alice/Projects/api", machine: null },
      mode: "agent",
      agent: SAMPLE_AGENTS[0],
      spaces,
      panes,
      home: "/Users/alice",
    });
    assert.deepEqual(openLocal, {
      cmd: "tab.new",
      args: {
        space: "sp-local",
        folder: "/Users/alice/Projects/api",
        name: "Claude Code",
        argv: ["claude"],
      },
    });
    assert.equal("cwd" in openLocal.args, false);

    // Remote open space -> tab.new on remote space
    const openRemote = buildPaneLaunchCommand({
      target: { spaceId: "vps/sp-remote", folder: "/srv/edge", machine: "vps" },
      mode: "terminal",
      spaces,
      panes,
      home: "/Users/alice",
    });
    assert.deepEqual(openRemote, {
      cmd: "tab.new",
      args: {
        space: "vps/sp-remote",
        folder: "/srv/edge",
      },
    });

    // Unmapped local target -> space.new with explicit machine: "" (never null/omitted)
    const fallbackLocal = buildPaneLaunchCommand({
      target: { spaceId: null, folder: "/Users/alice/Projects/other", machine: null },
      mode: "agent",
      agent: SAMPLE_AGENTS[1],
      spaces,
      panes,
      home: "/Users/alice",
    });
    assert.deepEqual(fallbackLocal, {
      cmd: "space.new",
      args: {
        folder: "/Users/alice/Projects/other",
        machine: "",
        tab: "Codex",
        argv: ["codex", "--no-daemon"],
      },
    });

    // Unmapped remote target -> space.new preserving space.machine
    const fallbackRemote = buildPaneLaunchCommand({
      target: { spaceId: null, folder: "/srv/worker", machine: "vps" },
      mode: "terminal",
      spaces,
      panes,
      home: "/Users/alice",
    });
    assert.deepEqual(fallbackRemote, {
      cmd: "space.new",
      args: {
        folder: "/srv/worker",
        machine: "vps",
      },
    });
  });
});

describe("arbor-pane Quick Launch — popup anchor & overlay spec", () => {
  it("anchors the quick-launch popup cleanly beneath the top-right + button with zoom and viewport clamping", () => {
    assert.equal(PANE_LAUNCH_POPUP_WIDTH, 248);
    assert.equal(PANE_LAUNCH_POPUP_HEIGHT, 360);

    // Top-right button at x=1260, y=42, w=54, h=22 in 1440px window at 1x zoom
    const topAnchor = computePaneLaunchAnchor(
      { bounds: { x: 1260, y: 42, width: 54, height: 22 } },
      { bottom: false, zoom: 1, viewportWidth: 1440 },
    );
    assert.deepEqual(topAnchor, {
      x: 1260 + 54 - 248,
      y: 42 + 22 + 4,
    });

    // High-zoom (1.25x) near left edge clamps x >= 8
    const clampedLeft = computePaneLaunchAnchor(
      { bounds: { x: 120, y: 40, width: 30, height: 22 } },
      { bottom: false, zoom: 1.25, viewportWidth: 1440 },
    );
    assert.deepEqual(clampedLeft, { x: 8, y: 66 });

    // Bottom pane header anchors above bounds.y
    const bottomAnchor = computePaneLaunchAnchor(
      { bounds: { x: 1100, y: 740, width: 54, height: 22 } },
      { bottom: true, zoom: 1, viewportWidth: 1440 },
    );
    assert.deepEqual(bottomAnchor, {
      x: 1100 + 54 - 248,
      y: 736,
    });

    // Right-edge clamping when button extends near viewport edge at 1x and 1.25x zoom
    const clampedRight1x = computePaneLaunchAnchor(
      { bounds: { x: 1410, y: 42, width: 54, height: 22 } },
      { bottom: false, zoom: 1, viewportWidth: 1440 },
    );
    assert.deepEqual(clampedRight1x, { x: 1440 - 248 - 8, y: 68 });

    const clampedRightZoom = computePaneLaunchAnchor(
      { bounds: { x: 1420, y: 42, width: 54, height: 22 } },
      { bottom: false, zoom: 1.25, viewportWidth: 1440 },
    );
    assert.deepEqual(clampedRightZoom, { x: 1440 - Math.round(248 * 1.25) - 8, y: 68 });

    // Position fallback also clamps against right edge when viewportWidth is known
    assert.deepEqual(
      computePaneLaunchAnchor(
        { position: { x: 1400, y: 58.6 } },
        { bottom: false, zoom: 1, viewportWidth: 1440 },
      ),
      { x: 1440 - 248 - 8, y: 63 },
    );

    // readViewportWidth reads ambient window safely and survives throws / missing window
    assert.equal(readViewportWidth({ window: { viewport_size: () => ({ width: 1440, height: 900 }) } }), 1440);
    assert.equal(
      readViewportWidth({
        window: {
          viewport_size: () => {
            throw new Error("outside host call");
          },
        },
      }),
      null,
    );
    assert.equal(readViewportWidth({}), null);
    assert.equal(readViewportWidth({ window: { viewport_size: () => ({ width: 0, height: 900 }) } }), null);

    // Falls back to event position when bounds are absent
    assert.deepEqual(
      computePaneLaunchAnchor({ position: { x: 920.4, y: 58.6 } }, { bottom: false }),
      { x: 920, y: 63 },
    );
    assert.equal(computePaneLaunchAnchor(null), null);
  });

  it("builds a bounded kind: 'popup' quick-launch overlay spec carrying pane-scoped Workspace metadata", () => {
    const target = {
      kind: "branch-group",
      workspaceKey: "vps:/srv/edge",
      name: "edge",
      folder: "/srv/edge",
      machine: "vps",
      branch: "main",
      spaceId: "vps/sp-remote",
    };
    const spec = buildPaneQuickLaunchOverlaySpec(target, { x: 1066, y: 68 });
    assert.deepEqual(spec, {
      mod: "arbor-sidebar",
      kind: "popup",
      width: 248,
      height: 360,
      at: { x: 1066, y: 68 },
      props: {
        overlayMode: "quick-launch",
        targetKind: "branch-group",
        workspaceKey: "vps:/srv/edge",
        workspaceName: "edge",
        folder: "/srv/edge",
        machine: "vps",
        branch: "main",
        spaceId: "vps/sp-remote",
      },
    });
  });
});

describe("arbor-pane Quick Launch — drag cancellation & end-to-end click dispatch", () => {
  function makeHost({
    spaces = [],
    panes = [],
    shared = {},
    platform = "macos",
    home = "/Users/alice",
    knownAgents = async () => [],
    layout = { id: "root", type: "row", children: [{ id: "sidebar", content: { mod: "arbor-sidebar" } }] },
  } = {}) {
    const sharedMap = new Map(Object.entries(shared));
    const runs = [];
    const overlays = [];
    const agentQueries = [];
    return {
      runs,
      overlays,
      agentQueries,
      sharedMap,
      host: {
        spaces: () => spaces,
        panes: () => panes,
        home: () => home,
        window: () => ({ platform, visible: true }),
        settings: () => ({ zoom: 1 }),
        layout: () => layout,
        shared: (k) => sharedMap.get(k),
        setShared: (k, v) => sharedMap.set(k, v),
        run: (cmd, args) => runs.push({ cmd, args }),
        openOverlay: (spec) => {
          overlays.push(spec);
          return "ov-1";
        },
        knownAgents: async (opts) => {
          agentQueries.push(opts);
          return knownAgents(opts);
        },
      },
    };
  }

  it("cancels an armed pane-header drag on + mouse-down and prevents header release from focusing or dragging", () => {
    const sharedMap = new Map();
    const dragRuntime = createDragRuntime({
      region: "pane",
      herdr: {
        spaces: () => [],
        panes: () => [{ pane: "p1", tab: "tab-1", cwd: "/Users/alice/app", focused: false }],
        focused: () => ({ space: "sp-1", tab: "tab-1", pane: "p2" }),
        layout: () => null,
        settings: () => ({ zoom: 1 }),
        shared: (k) => sharedMap.get(k),
        setShared: (k, v) => sharedMap.set(k, v),
        run: () => {},
        openOverlay: () => {},
        checking: () => false,
        window: () => ({ visible: true }),
      },
    });

    // Arm a pane drag on the header, then press the + button
    dragRuntime.press(
      { position: { x: 400, y: 50 } },
      { source: { kind: "pane", origin: "pane", paneId: "p1", tabId: "tab-1", paneCount: 2 }, meta: { paneId: "p1" } },
    );
    assert.ok(dragRuntime.getState(), "drag gesture should be armed before pressing +");

    let propagated = true;
    const anchor = handlePanePlusPress({
      event: { bounds: { x: 1180, y: 42, width: 54, height: 22 } },
      dragRuntime,
      stopPropagation: () => {
        propagated = false;
      },
      bottom: false,
      zoom: 1,
      viewportWidth: 1440,
    });

    assert.equal(propagated, false, "+ mouse-down must stop propagation");
    assert.equal(dragRuntime.getState(), null, "+ mouse-down must cancel any armed header drag");
    assert.deepEqual(anchor, { x: 1180 + 54 - 248, y: 68 });
  });

  it("dispatches plain click to anchored popup, Alt+Click to terminal, and Shift+Click to primary agent (including remote async knownAgents fallback)", async () => {
    const spaces = [
      { id: "sp-local", name: "api", folder: "/Users/alice/Projects/api", machine: null, tabs: [{ id: "tab-1" }] },
      { id: "vps/sp-edge", name: "edge", folder: "/srv/edge", machine: "vps", tabs: [{ id: "vps/tab-1" }] },
    ];
    const panes = [
      { pane: "p1", tab: "tab-1", cwd: "/Users/alice/Projects/api", branch: "main" },
      { pane: "vps/p1", tab: "vps/tab-1", cwd: "/srv/edge", branch: "prod" },
    ];

    const { host, runs, overlays, agentQueries, sharedMap } = makeHost({
      spaces,
      panes,
      shared: {
        [SHARED_SETTINGS_KEY]: { defaultAgent: "codex" },
        [SHARED_KNOWN_AGENTS_KEY]: {
          "": [
            { key: "claude", name: "Claude Code", run: ["claude"], installed: true },
            { key: "codex", name: "Codex", run: ["codex"], installed: true },
          ],
        },
        [SHARED_DOCK_CONTEXT_KEY]: { sessions: [] },
      },
      knownAgents: async ({ on }) =>
        on === "vps"
          ? [{ key: "claude", name: "Claude Code", run: ["claude"], installed: true }]
          : [],
    });

    const localTarget = resolvePaneLaunchTarget({ pane: panes[0], space: spaces[0] });
    const remoteTarget = resolvePaneLaunchTarget({ pane: panes[1], space: spaces[1] });

    // 1. Plain click on local pane -> anchored popup
    const menuRes = dispatchPanePlusClick({
      host,
      target: localTarget,
      modifiers: {},
      anchor: { x: 986, y: 68 },
    });
    assert.equal(menuRes.action, "menu");
    assert.equal(overlays.length, 1);
    assert.equal(overlays[0].kind, "popup");
    assert.equal(overlays[0].props.overlayMode, "quick-launch");
    assert.equal(overlays[0].props.spaceId, "sp-local");
    assert.equal(overlays[0].props.folder, "/Users/alice/Projects/api");
    assert.deepEqual(overlays[0].at, { x: 986, y: 68 });

    // 2. Shift+Click on local pane -> cached primary agent honoring defaultAgent ("codex")
    const shiftLocal = dispatchPanePlusClick({
      host,
      target: localTarget,
      modifiers: { shift: true },
    });
    assert.equal(shiftLocal.action, "primary-agent");
    assert.deepEqual(runs[0], {
      cmd: "tab.new",
      args: {
        space: "sp-local",
        folder: "/Users/alice/Projects/api",
        name: "Codex",
        argv: ["codex"],
      },
    });

    // 3. Alt+Click on remote pane -> direct plain terminal on remote space
    const altRemote = dispatchPanePlusClick({
      host,
      target: remoteTarget,
      modifiers: { alt: true },
    });
    assert.equal(altRemote.action, "terminal");
    assert.deepEqual(runs[1], {
      cmd: "tab.new",
      args: {
        space: "vps/sp-edge",
        folder: "/srv/edge",
      },
    });

    // 4. Shift+Click on remote pane when remote knownAgents cache is cold -> fetches with { on: "vps" } & launches
    const pendingTasks = [];
    const shiftRemote = dispatchPanePlusClick({
      host,
      target: remoteTarget,
      modifiers: { shift: true },
      spawn: (fn) => pendingTasks.push(fn()),
    });
    assert.equal(shiftRemote.action, "primary-agent");
    assert.equal(shiftRemote.needsAgents, true);
    assert.equal(pendingTasks.length, 1);
    await Promise.all(pendingTasks);

    assert.deepEqual(agentQueries, [{ on: "vps" }]);
    assert.deepEqual(runs[2], {
      cmd: "tab.new",
      args: {
        space: "vps/sp-edge",
        folder: "/srv/edge",
        name: "Claude Code",
        argv: ["claude"],
      },
    });
    assert.equal(sharedMap.get(SHARED_KNOWN_AGENTS_KEY).vps[0].key, "claude");
  });

  it("falls back to plain terminal if async knownAgents returns zero installed agents on a remote host", async () => {
    const { host, runs } = makeHost({
      spaces: [],
      panes: [],
      knownAgents: async () => [{ key: "claude", name: "Claude Code", run: ["claude"], installed: false }],
    });

    const target = {
      kind: "workspace",
      workspaceKey: "vps:/srv/empty",
      name: "empty",
      folder: "/srv/empty",
      machine: "vps",
      branch: null,
      spaceId: null,
    };
    const pending = [];
    dispatchPanePlusClick({
      host,
      target,
      modifiers: { shift: true },
      spawn: (fn) => pending.push(fn()),
    });
    await Promise.all(pending);

    assert.deepEqual(runs, [
      {
        cmd: "space.new",
        args: {
          folder: "/srv/empty",
          machine: "vps",
        },
      },
    ]);
  });
});

describe("arbor-pane + New without arbor-sidebar (standalone Canopy)", () => {
  const target = {
    kind: "workspace",
    workspaceKey: "local:/Users/alice/Projects/api",
    name: "api",
    folder: "/Users/alice/Projects/api",
    machine: null,
    branch: "main",
    spaceId: "sp-local",
  };
  const ownLayout = {
    id: "root",
    type: "column",
    children: [
      { id: "main", content: { tab: "active", pane: {} } },
      { id: "status", content: { mod: "arbor-status" } },
    ],
  };
  const hostWith = (layout) => {
    const overlays = [];
    const runs = [];
    const host = {
      spaces: () => [],
      panes: () => [],
      window: () => ({ platform: "macos" }),
      layout: () => layout,
      run: (cmd, args) => runs.push({ cmd, args }),
      openOverlay: (spec) => overlays.push(spec),
    };
    return { host, overlays, runs };
  };

  it("opens Herdr's own new menu at the + button on a plain click", () => {
    const { host, overlays, runs } = hostWith(ownLayout);
    dispatchPanePlusClick({ host, target, modifiers: {}, anchor: { x: 986, y: 68 } });
    assert.deepEqual(overlays, [{ mod: "new-menu", kind: "popup", width: 250, height: 512, at: { x: 986, y: 68 } }]);
    assert.deepEqual(runs, []);
  });

  it("keeps Arbor's Quick Launch popup while the layout mounts arbor-sidebar, even hidden", () => {
    const hiddenSidebar = {
      ...ownLayout,
      children: [{ id: "sidebar", hidden: true, content: { mod: "arbor-sidebar" } }, ...ownLayout.children],
    };
    const { host, overlays } = hostWith(hiddenSidebar);
    dispatchPanePlusClick({ host, target, modifiers: {}, anchor: { x: 986, y: 68 } });
    assert.equal(overlays[0].mod, "arbor-sidebar");
    assert.equal(overlays[0].props.overlayMode, "quick-launch");
  });
});

describe("arbor-pane Quick Launch — view wiring, zero-jitter layout & 8-locale i18n", () => {
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const arborDir = path.resolve(__dirname, "..");

  it("defines localized pane.action.newSession and pane.action.newSessionTooltip across all 8 locales", () => {
    for (const { code } of SUPPORTED_LOCALES) {
      const cat = LOCALE_CATALOGS[code];
      assert.equal(typeof cat["pane.action.newSession"], "string", `${code} missing pane.action.newSession`);
      assert.ok(cat["pane.action.newSession"].trim().length > 0, `${code} empty pane.action.newSession`);
      assert.equal(
        typeof cat["pane.action.newSessionTooltip"],
        "string",
        `${code} missing pane.action.newSessionTooltip`,
      );
      assert.match(
        cat["pane.action.newSessionTooltip"],
        /\{target\}/,
        `${code} pane.action.newSessionTooltip must interpolate {target}`,
      );
    }
  });

  it("places + immediately left of Split Right / Split Down / Zoom / Close in-flow with softened divider and drag-safe press handling", () => {
    const mainSrc = fs.readFileSync(path.join(arborDir, "mods", "arbor-pane", "main.js"), "utf8");
    const runtimeSrc = fs.readFileSync(path.join(arborDir, "mods", "arbor-pane", "pane-runtime.js"), "utf8");

    assert.ok(mainSrc.split("\n").length <= 800, "arbor-pane/main.js must remain <= 800 lines");
    assert.equal(/\.\.\/arbor-/.test(mainSrc), false, "arbor-pane/main.js must have zero cross-mod imports");
    assert.equal(/\.\.\/arbor-/.test(runtimeSrc), false, "arbor-pane/pane-runtime.js must have zero cross-mod imports");

    const idxNew = mainSrc.indexOf("aph-new-");
    const idxSplitR = mainSrc.indexOf("aph-r-");
    const idxSplitD = mainSrc.indexOf("aph-d-");
    const idxZoom = mainSrc.indexOf("aph-z-");
    const idxClose = mainSrc.indexOf("aph-x-");
    assert.ok(idxNew > 0, "arbor-pane/main.js must render aph-new-${paneId}");
    assert.ok(
      idxNew < idxSplitR && idxSplitR < idxSplitD && idxSplitD < idxZoom && idxZoom < idxClose,
      "+ button must appear immediately to the left of Split Right, Split Down, Zoom, and Close",
    );

    assert.match(mainSrc, /pane\.action\.newSession/);
    assert.match(mainSrc, /pane\.action\.newSessionTooltip/);
    assert.match(mainSrc, /handlePanePlusPress/);
    assert.match(mainSrc, /dispatchPanePlusClick/);
    assert.match(mainSrc, /viewportWidth:\s*readPaneViewportWidth\(\)/);
    assert.match(runtimeSrc, /export function readPaneViewportWidth\(/);
    assert.match(mainSrc, /border_color\(hexAlpha\(t\.border,\s*"99"\)\)/);
  });
});
