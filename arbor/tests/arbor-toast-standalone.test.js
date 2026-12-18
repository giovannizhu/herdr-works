// Arbor Peek without the Arbor sidebar: `arbor-toast` mounted on a layout Arbor did not author,
// where nothing has published the sidebar's shared values (settings, registry, workspace colors,
// machine homes, dock context). Toasts and the Peek Window resolve against a host whose
// `shared()` answers nothing and render against a recording GPUI stub, so the test reads what
// the surfaces actually ask GPUI to draw: English copy, a neutral accent, terminal titles, no throw.

import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

const records = [];

function makeEl() {
  const calls = [];
  records.push(calls);
  const proxy = new Proxy(
    {},
    {
      get(_target, prop) {
        if (prop === "then") return undefined;
        if (prop === "__calls") return calls;
        return (...args) => {
          calls.push([prop, args]);
          if (prop === "hover" && typeof args[0] === "function") args[0](proxy);
          if (prop === "when" && args[0] && typeof args[1] === "function") args[1](proxy);
          return proxy;
        };
      },
    },
  );
  return proxy;
}

let hook;
let views;
let model;
let peek;
let accent;

before(async () => {
  globalThis.__arborToastStandaloneMakeEl = makeEl;
  hook = registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === "gpui-kit") return { shortCircuit: true, url: "virtual:toast-standalone-gpui-kit" };
      if (specifier === "gpui-base") return { shortCircuit: true, url: "virtual:toast-standalone-gpui-base" };
      if (specifier === "herdr") return { shortCircuit: true, url: "virtual:toast-standalone-herdr" };
      return nextResolve(specifier, context);
    },
    load(url, context, nextLoad) {
      const mk = "const mk = () => globalThis.__arborToastStandaloneMakeEl();";
      if (url === "virtual:toast-standalone-gpui-kit") {
        return {
          shortCircuit: true,
          format: "module",
          source: `${mk} export class View {} export const div = mk; export const svg = mk; export const image = mk;`,
        };
      }
      if (url === "virtual:toast-standalone-gpui-base") {
        return {
          shortCircuit: true,
          format: "module",
          source: `${mk} export const h_flex = mk; export const v_flex = mk; export const Popup = { new: mk };
            export const Input = { new: mk }; export const TextView = { markdown: mk };
            export const InputState = { new: () => ({}) }; export const ScrollHandle = { new: () => ({}) };`,
        };
      }
      if (url === "virtual:toast-standalone-herdr") {
        return { shortCircuit: true, format: "module", source: "export {};" };
      }
      return nextLoad(url, context);
    },
  });
  const cards = await import("../mods/arbor-toast/toast-cards.js");
  const header = await import("../mods/arbor-toast/peek-header.js");
  views = { ...cards, ...header };
  model = await import("../mods/arbor-toast/core/toast-model.js");
  peek = await import("../mods/arbor-toast/core/peek-window.js");
  accent = await import("../mods/arbor-toast/core/accent.js");
});

after(() => hook?.deregister());

const DARK = {
  foreground: "#e6e6e6",
  muted: "#9aa0a8",
  dim: "#6b6f76",
  accent: "#5b8def",
  popover: "#1f2023",
  chrome: "#1b1c1f",
  background: "#151618",
  raised: "#26272b",
  hover: "#2c2d31",
  border: "#33353a",
  input: "#3a3c41",
  blocked: "#e5534b",
  working: "#d4a72c",
  done: "#57ab5a",
};

const CLAUDE = { key: "claude", name: "Claude Code", icon: null, tint: true, agent: true, shell: false };

/**
 * A Herdr host on a non-Arbor layout: live spaces, panes, agents and terminals, an unfocused
 * window, and a shared store nobody has written to. `sharedReads` records every key asked for.
 */
function standaloneHost() {
  const sharedReads = [];
  return {
    sharedReads,
    shared: (key) => {
      sharedReads.push(key);
      return undefined;
    },
    home: () => "/Users/dev",
    window: () => ({ platform: "macos", active: false, visible: true }),
    spaces: () => [
      {
        id: "s1",
        index: 1,
        name: "my-app",
        named: false,
        folder: "/Users/dev/Projects/my-app",
        machine: null,
        branch: "main",
        active: true,
        status: "blocked",
        tabs: [{ id: "tab1", index: 1, name: "1", named: false, active: true, status: "blocked", changed_at: 1_000 }],
      },
    ],
    panes: () => [
      {
        pane: "p1",
        terminal: "t1",
        tab: "tab1",
        title: "[ ! ] Fix the login redirect",
        cwd: "/Users/dev/Projects/my-app",
        branch: "main",
        status: "blocked",
        program: CLAUDE,
      },
    ],
    agents: () => [
      { address: "t1", pane: "p1", space: "s1", tab: "tab1", status: "blocked", title: "[ ! ] Fix the login redirect", program: CLAUDE },
    ],
    terminals: () => [{ address: "t1", status: "blocked", title: "[ ! ] Fix the login redirect" }],
  };
}

const BLOCKED_TOAST = {
  title: "Claude Code",
  body: "Allow bash: npm test?",
  level: "warning",
  action: { name: "pane.focus", args: { pane: "p1" } },
  overlay: "ov-1",
};

const PALETTE_HEXES = () =>
  new Set(Object.values(accent.ACCENT_PALETTE).flatMap((entry) => [entry.dark, entry.light]));

// Background colors of the 6px Workspace Accent swatches rendered since the last reset.
function swatchColors() {
  return records
    .filter((el) => el.some(([m, a]) => m === "size" && a[0] === 6) && el.some(([m]) => m === "rounded"))
    .map((el) => el.find(([m]) => m === "bg")?.[1][0]);
}

describe("Arbor Peek without the Arbor sidebar", () => {
  it("resolves a blocked agent toast in English with the terminal's own title and a neutral accent", () => {
    const host = standaloneHost();
    const snapshot = model.buildHostSnapshot(host);
    assert.equal(snapshot.locale, "en");

    const vm = model.resolveToastViewModel(BLOCKED_TOAST, snapshot);
    assert.equal(vm.kind, "session");
    assert.equal(vm.locale, "en");
    assert.equal(vm.chipLabel, "Needs you");
    assert.equal(vm.workspaceName, "my-app");
    assert.equal(vm.sessionTitle, "Fix the login redirect");
    assert.equal(vm.peekLabel, "Peek");
    assert.equal(vm.accentKey, accent.NEUTRAL_ACCENT_KEY, "no workspace color without the sidebar's registry");
    assert.equal(vm.canPeek, true);
    assert.deepEqual(vm.peekAction, { type: "open-peek-window", terminal: "t1", overlay: "ov-1" });
    // System notification is worth sending while Herdr is unfocused, with no settings published.
    assert.equal(vm.worthiness.system, true);
  });

  it("renders the toast card with a neutral theme swatch instead of a workspace color", () => {
    const vm = model.resolveToastViewModel(BLOCKED_TOAST, model.buildHostSnapshot(standaloneHost()));
    records.length = 0;
    assert.doesNotThrow(() => views.renderToastCard(vm, DARK));
    const swatches = swatchColors();
    assert.equal(swatches.length, 1, "the toast eyebrow renders one accent swatch");
    assert.equal(swatches[0], DARK.muted);
    const palette = PALETTE_HEXES();
    for (const el of records) {
      for (const [m, a] of el) {
        if (m === "bg") assert.ok(!palette.has(a[0]), `no Workspace Accent palette color (${a[0]})`);
      }
    }
  });

  it("opens a Peek Window header in English with the terminal title and a neutral accent", () => {
    const snapshot = model.buildHostSnapshot(standaloneHost());
    const vm = peek.resolvePeekHeaderViewModel({ terminal: "t1", overlay: "pip-1" }, snapshot);
    assert.equal(vm.locale, "en");
    assert.equal(vm.statusLabel, "Needs you");
    assert.equal(vm.workspaceName, "my-app");
    assert.equal(vm.sessionTitle, "Fix the login redirect");
    assert.equal(vm.accentKey, accent.NEUTRAL_ACCENT_KEY);
    assert.equal(vm.closeTooltip, "Close Peek Window");

    records.length = 0;
    assert.doesNotThrow(() => views.renderPeekHeader(vm, DARK));
    assert.deepEqual(swatchColors(), [DARK.muted]);
  });

  it("collapses a Peek back to a toast that keeps the neutral accent after the terminal is gone", () => {
    const live = model.buildHostSnapshot(standaloneHost());
    const headerVm = peek.resolvePeekHeaderViewModel({ terminal: "t1", overlay: "pip-1" }, live);
    const payload = peek.buildCollapsedToastPayload(headerVm);
    const empty = model.buildHostSnapshot({ shared: () => undefined, window: () => ({ active: true }) });
    const vm = model.resolveToastViewModel({ ...payload, source: "collapse-peek" }, empty);
    assert.equal(vm.kind, "session");
    assert.equal(vm.sessionTitle, "Fix the login redirect");
    assert.equal(vm.accentKey, accent.NEUTRAL_ACCENT_KEY);
    records.length = 0;
    assert.doesNotThrow(() => views.renderToastCard(vm, DARK));
    assert.deepEqual(swatchColors(), [DARK.muted]);
  });

  it("derives a Workspace Accent only for a preview that names none, and keeps a neutral one", () => {
    const snapshot = model.buildHostSnapshot(standaloneHost());
    const preview = (extra) =>
      model.resolveToastViewModel(
        { level: "warning", previewSession: { status: "blocked", workspaceName: "my-app", ...extra } },
        snapshot,
      ).accentKey;
    assert.ok(accent.isValidAccentKey(preview({})), "a settings preview without an accent gets a palette color");
    assert.ok(accent.isValidAccentKey(preview({ accentKey: null })));
    assert.equal(preview({ accentKey: "teal" }), "teal");
    assert.equal(preview({ accentKey: accent.NEUTRAL_ACCENT_KEY }), accent.NEUTRAL_ACCENT_KEY);
  });

  it("runs only Herdr's built-in commands from Peek and toast actions, never an Arbor sidebar command", async () => {
    const snapshot = model.buildHostSnapshot(standaloneHost());
    const vm = peek.resolvePeekHeaderViewModel({ terminal: "t1", overlay: "pip-1" }, snapshot);
    const ran = [];
    const closed = [];
    const port = {
      run: (name, args) => ran.push([name, args]),
      closeOverlay: (id) => closed.push(id),
      enqueueToast: () => {},
    };
    peek.executePeekFocus(vm.overlayId, vm, port);
    peek.executePeekPromote(vm.overlayId, { ...vm, terminal: "t1" }, port);
    peek.executePeekCollapse(vm.overlayId, vm, port);
    const toastVm = model.resolveToastViewModel(BLOCKED_TOAST, snapshot);
    model.dispatchToastAction(toastVm.primaryAction, { run: port.run, closeOverlay: port.closeOverlay });

    assert.ok(ran.length > 0, "focus actions run Herdr commands");
    const builtIn = new Set(["space.select", "tab.select", "pane.focus", "agent.focus", "terminal.keep"]);
    for (const [name] of ran) {
      assert.ok(builtIn.has(name), `${name} is a built-in Herdr command`);
    }
  });

  it("reads none of the sidebar's shared values as required: a host without shared() still resolves", () => {
    const { shared: _drop, ...noShared } = standaloneHost();
    const snapshot = model.buildHostSnapshot(noShared);
    assert.equal(snapshot.locale, "en");
    assert.equal(snapshot.registry, undefined);
    assert.equal(snapshot.dockContext, undefined);
    const vm = model.resolveToastViewModel(BLOCKED_TOAST, snapshot);
    assert.equal(vm.accentKey, accent.NEUTRAL_ACCENT_KEY);
    records.length = 0;
    assert.doesNotThrow(() => views.renderToastCard(vm, DARK));
  });
});
