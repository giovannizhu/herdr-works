// One fake Herdr window for Drag Runtime tests: Workspace `api` with a 2-pane Session (pA
// focused, pB) and a solo Session (pS), whose `run` mutates the world like Herdr would.
import { DRAG_COMMIT_KEY } from "../../mods/arbor-pane/core/pane-drag.js";

export const API = "/Users/alice/Projects/api";
export const WS_API = `local:${API}`;

/**
 * The Arbor layout's shape. `dock` / `sidebar` are `true` (mounted and shown), `"hidden"` (mounted
 * in a hidden block) or `false` (not mounted); root `movable` is absent unless given.
 */
export function makeLayout({ dock = true, sidebar = true, movable } = {}) {
  const mount = (mod, state) =>
    state ? { content: { mod }, ...(state === "hidden" ? { hidden: true } : {}) } : {};
  return {
    id: "root",
    type: "row",
    divider: { width: 1 },
    ...(movable !== undefined ? { movable } : {}),
    children: [
      { id: "sidebar", size: { px: 272 }, ...mount("arbor-sidebar", sidebar) },
      {
        id: "work",
        type: "column",
        children: [
          { id: "tabs", size: { px: 42 }, ...mount("arbor-dock", dock) },
          {
            id: "work-body",
            type: "row",
            padding: 8,
            gap: 8,
            children: [
              {
                id: "main",
                content: {
                  tab: "active",
                  pane: {
                    gap: 8,
                    header: {
                      content: { mod: "arbor-pane" },
                      program_background: true,
                      height: 30,
                      position: "top",
                      reveal: "always",
                    },
                  },
                },
              },
            ],
          },
          { id: "status", size: { px: 28 } },
        ],
      },
    ],
  };
}

/**
 * One fake Herdr window: Workspace `api` with a 2-pane Session (pA focused, pB) and a solo
 * Session (pS). `run` mutates the world like Herdr would. Each call returns a separate mod realm
 * (its own `root`) over the same shared store, like arbor-pane / arbor-sidebar / arbor-dock.
 * `layout` replaces the `makeLayout({ dock, sidebar })` tree; `world.setLayout()` swaps it later.
 */
export function makeWorld({ dock = true, sidebar = true, zoom = 1, layout = null } = {}) {
  let currentLayout = layout;
  const shared = new Map();
  const commits = [];
  const runCalls = [];
  let seq = 0;
  let focused = { space: "sp-api", tab: "tab-main", pane: "pA" };
  let spaces = [
    {
      id: "sp-api",
      name: "api",
      folder: API,
      machine: null,
      active: true,
      tabs: [
        { id: "tab-main", active: true, panes: 2, zoomed: false },
        { id: "tab-solo", active: false, panes: 1, zoomed: false },
      ],
    },
  ];
  let panes = [
    { pane: "pA", tab: "tab-main", terminal: "tA", cwd: API, title: "Claude", focused: true, zoomed: false },
    { pane: "pB", tab: "tab-main", terminal: "tB", cwd: API, title: "Shell", focused: false, zoomed: false },
    { pane: "pS", tab: "tab-solo", terminal: "tS", cwd: API, title: "Solo", focused: false, zoomed: false },
  ];
  const syncTabs = () => {
    spaces[0].tabs = spaces[0].tabs
      .map((t) => ({ ...t, panes: panes.filter((p) => p.tab === t.id).length }))
      .filter((t) => t.panes > 0);
  };
  const focusPane = (paneId) => {
    const hit = panes.find((p) => p.pane === paneId);
    if (!hit) return;
    focused = { space: "sp-api", tab: hit.tab, pane: hit.pane };
    panes = panes.map((p) => ({ ...p, focused: p.pane === paneId }));
  };

  const herdr = {
    window: () => ({ visible: true }),
    checking: () => false,
    spaces: () => spaces,
    panes: () => panes,
    focused: () => focused,
    layout: () => currentLayout ?? makeLayout({ dock, sidebar }),
    settings: () => ({ zoom }),
    shared: (k) => shared.get(k),
    setShared: (k, v) => {
      if (k === DRAG_COMMIT_KEY && v) commits.push(v);
      shared.set(k, v);
    },
    run(cmd, args) {
      runCalls.push({ cmd, args });
      if (cmd === "terminal.park") {
        panes = panes.filter((p) => p.terminal !== args.terminal);
        syncTabs();
      } else if (cmd === "terminal.keep") {
        seq += 1;
        const tab = args.place === "tab" ? `tab-new-${seq}` : focused.tab;
        if (args.place === "tab") spaces[0].tabs.push({ id: tab, active: false, panes: 1, zoomed: false });
        panes = panes.concat({ pane: `p-new-${seq}`, tab, terminal: args.terminal, cwd: API, title: "", focused: false });
        focusPane(`p-new-${seq}`);
        syncTabs();
      } else if (cmd === "tab.select") {
        spaces[0].tabs = spaces[0].tabs.map((t) => ({ ...t, active: t.id === args.id }));
        const first = panes.find((p) => p.tab === args.id);
        if (first) focusPane(first.pane);
      } else if (cmd === "pane.focus") {
        focusPane(args.pane);
      }
    },
  };

  const realm = () => ({ window: { viewport_size: () => ({ width: 1280 * zoom, height: 800 * zoom }) } });
  const setLayout = (next) => {
    currentLayout = next;
  };
  return { herdr, shared, commits, runCalls, realm, zoom, focused: () => focused, setLayout };
}
