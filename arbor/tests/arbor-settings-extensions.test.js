// Unit tests for generic manifest-declared Settings Extensions (ADR 0017).
// Tests run against GPUI-free core seams with fake filesystem and overlay ports.

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { registerHooks } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  SETTINGS_CHROME_HEIGHT,
  SETTINGS_DIALOG_HEIGHT,
  SETTINGS_DIALOG_WIDTH,
  SETTINGS_EXTENSION_OVERLAY_MODE,
  SETTINGS_OVERLAY_KEY,
  buildSettingsOverlaySpec,
  buildSettingsTabItems,
  discoverSettingsExtensions,
  findSettingsExtension,
  normalizeSettingsExtensions,
  openSettingsOverlay,
  resolveSettingsExtensionTitle,
  resolveSettingsTab,
} from "../mods/arbor-sidebar/core/settings-extensions.js";

function makeFakeModsHost({ appHome = "/Users/alice/.config/herdr-app", entries = [], manifests = {}, readdirError = null, readErrors = {} } = {}) {
  const calls = { readdir: [], readTextFile: [] };
  const host = {
    appHome: () => appHome,
    async readdir(dir) {
      calls.readdir.push(dir);
      if (readdirError) throw readdirError;
      return entries;
    },
    async readTextFile(filePath, opts) {
      calls.readTextFile.push({ path: filePath, opts });
      if (readErrors[filePath]) throw readErrors[filePath];
      return Object.prototype.hasOwnProperty.call(manifests, filePath) ? manifests[filePath] : null;
    },
  };
  return { host, calls };
}

describe("Settings Extension manifest discovery & malformed-manifest resilience", () => {
  it("scans appHome/mods/*/mod.json and collects only valid arborSettings declarations", async () => {
    const base = "/Users/alice/.config/herdr-app/mods";
    const { host, calls } = makeFakeModsHost({
      entries: [
        "arbor-sidebar",
        "ext-alpha",
        "ext-no-settings",
        "ext-missing-manifest",
        "ext-bad-json",
        "ext-bad-block",
        "ext-blank-id",
        "ext-blank-title",
        "ext-builtin-collision",
        "ext-read-throws",
        ".DS_Store",
        { name: "ext-dirent", isDirectory: () => true },
        { name: "README.txt", isDirectory: () => false },
      ],
      manifests: {
        [`${base}/arbor-sidebar/mod.json`]: JSON.stringify({ place: "none", title: "Arbor Sidebar" }),
        [`${base}/ext-alpha/mod.json`]: JSON.stringify({
          place: "none",
          title: "Alpha Extension",
          arborSettings: {
            id: "alpha",
            title: "Alpha",
            order: 20,
            titles: { "zh-CN": "阿尔法", ja: "アルファ", invalid: 42, empty: "   " },
          },
        }),
        [`${base}/ext-no-settings/mod.json`]: JSON.stringify({ place: "right", title: "Plain Mod" }),
        [`${base}/ext-bad-json/mod.json`]: "{ not valid json",
        [`${base}/ext-bad-block/mod.json`]: JSON.stringify({ arborSettings: ["not-an-object"] }),
        [`${base}/ext-blank-id/mod.json`]: JSON.stringify({ arborSettings: { id: "   ", title: "Blank ID" } }),
        [`${base}/ext-blank-title/mod.json`]: JSON.stringify({ arborSettings: { id: "ok", title: "  " } }),
        [`${base}/ext-builtin-collision/mod.json`]: JSON.stringify({ arborSettings: { id: "general", title: "Hijack" } }),
        [`${base}/ext-dirent/mod.json`]: JSON.stringify({
          arborSettings: { id: "dirent-ext", title: "Dirent Ext", order: 10 },
        }),
      },
      readErrors: {
        [`${base}/ext-read-throws/mod.json`]: new Error("EACCES"),
      },
    });

    const found = await discoverSettingsExtensions(host);

    assert.deepEqual(calls.readdir, [base]);
    assert.equal(calls.readTextFile.every((c) => c.opts === undefined), true, "local appHome manifests read without remote options");
    assert.deepEqual(found, [
      {
        id: "dirent-ext",
        modName: "ext-dirent",
        title: "Dirent Ext",
        order: 10,
        titles: {},
      },
      {
        id: "alpha",
        modName: "ext-alpha",
        title: "Alpha",
        order: 20,
        titles: { "zh-CN": "阿尔法", ja: "アルファ" },
      },
    ]);
  });

  it("returns an empty list gracefully when appHome is absent or mods directory cannot be read", async () => {
    assert.deepEqual(await discoverSettingsExtensions(makeFakeModsHost({ appHome: "" }).host), []);
    assert.deepEqual(
      await discoverSettingsExtensions(makeFakeModsHost({ readdirError: new Error("ENOENT") }).host),
      [],
    );
    assert.deepEqual(await discoverSettingsExtensions(null), []);
  });
});

describe("Settings Extension deterministic ordering, deduplication & locale title resolution", () => {
  it("orders by finite order ascending, then title ascending, then id, and deduplicates duplicate ids deterministically", async () => {
    const base = "/Users/alice/.config/herdr-app/mods";
    const manifests = {
      [`${base}/ext-unordered-b/mod.json`]: JSON.stringify({
        arborSettings: { id: "zeta", title: "Zeta" },
      }),
      [`${base}/ext-unordered-a/mod.json`]: JSON.stringify({
        arborSettings: { id: "beta", title: "Beta" },
      }),
      [`${base}/ext-order-20-b/mod.json`]: JSON.stringify({
        arborSettings: { id: "same-title-b", title: "Alpha", order: 20 },
      }),
      [`${base}/ext-order-20-a/mod.json`]: JSON.stringify({
        arborSettings: { id: "same-title-a", title: "alpha", order: 20 },
      }),
      [`${base}/ext-dup-late/mod.json`]: JSON.stringify({
        arborSettings: { id: "shared-id", title: "Shared Late", order: 50 },
      }),
      [`${base}/ext-dup-early/mod.json`]: JSON.stringify({
        arborSettings: { id: "shared-id", title: "Shared Early", order: 5 },
      }),
    };

    const forward = await discoverSettingsExtensions(
      makeFakeModsHost({ entries: Object.keys(manifests).map((p) => p.split("/").at(-2)), manifests }).host,
    );
    const reversed = await discoverSettingsExtensions(
      makeFakeModsHost({ entries: Object.keys(manifests).map((p) => p.split("/").at(-2)).reverse(), manifests }).host,
    );

    assert.deepEqual(forward, reversed, "ordering and deduplication must be independent of readdir order");
    assert.deepEqual(
      forward.map((ext) => ({ id: ext.id, modName: ext.modName, order: ext.order })),
      [
        { id: "shared-id", modName: "ext-dup-early", order: 5 },
        { id: "same-title-b", modName: "ext-order-20-b", order: 20 },
        { id: "same-title-a", modName: "ext-order-20-a", order: 20 },
        { id: "beta", modName: "ext-unordered-a", order: null },
        { id: "zeta", modName: "ext-unordered-b", order: null },
      ],
    );
  });

  it("resolves localized extension titles with exact match, base language fallback, and canonical title fallback", () => {
    const ext = {
      id: "ext-alpha",
      modName: "ext-alpha",
      title: "Alpha Tools",
      order: 10,
      titles: {
        "zh-CN": "阿尔法工具",
        zh: "阿爾法",
        ja: "アルファツール",
      },
    };

    assert.equal(resolveSettingsExtensionTitle(ext, "zh-CN"), "阿尔法工具");
    assert.equal(resolveSettingsExtensionTitle(ext, "zh-TW"), "阿爾法");
    assert.equal(resolveSettingsExtensionTitle(ext, "ja"), "アルファツール");
    assert.equal(resolveSettingsExtensionTitle(ext, "de"), "Alpha Tools");
    assert.equal(resolveSettingsExtensionTitle(ext, "en"), "Alpha Tools");
    assert.equal(resolveSettingsExtensionTitle(ext, null), "Alpha Tools");
  });

  it("projects the exact 2 built-in tabs when zero extensions exist, and appends localized extension tabs otherwise", () => {
    const builtinLabels = { general: "General", shortcuts: "Shortcuts" };

    const bareTabs = buildSettingsTabItems({ builtinLabels, extensions: [], locale: "en" });
    assert.deepEqual(
      bareTabs.map(({ id, key, label, isExtension }) => ({ id, key, label, isExtension })),
      [
        { id: "arbor-settings-tab-general", key: "general", label: "General", isExtension: false },
        { id: "arbor-settings-tab-shortcuts", key: "shortcuts", label: "Shortcuts", isExtension: false },
      ],
    );

    const extensions = normalizeSettingsExtensions([
      { id: "ext-two", modName: "my-ext-two", title: "Second", order: 20, titles: { ja: "二番目" } },
      { id: "ext-one", modName: "my-ext-one", title: "First", order: 10, titles: { ja: "一番目" } },
    ]);
    const withExts = buildSettingsTabItems({ builtinLabels, extensions, locale: "ja" });
    assert.deepEqual(
      withExts.map(({ id, key, label, isExtension }) => ({ id, key, label, isExtension })),
      [
        { id: "arbor-settings-tab-general", key: "general", label: "General", isExtension: false },
        { id: "arbor-settings-tab-shortcuts", key: "shortcuts", label: "Shortcuts", isExtension: false },
        { id: "arbor-settings-tab-ext-ext-one", key: "ext-one", label: "一番目", isExtension: true },
        { id: "arbor-settings-tab-ext-ext-two", key: "ext-two", label: "二番目", isExtension: true },
      ],
    );
  });
});

describe("Settings Extension composite OverlaySpec generation & uninstalled-tab fallback", () => {
  const sampleExtensions = [
    { id: "ext-alpha", modName: "my-extension", title: "Alpha", order: 10, titles: { de: "Alpha DE" } },
    { id: "ext-beta", modName: "beta-mod", title: "Beta", order: 20, titles: {} },
  ];

  it("keeps built-in tab OverlaySpec single-mod and identical when zero extensions exist", () => {
    // Without arbor-status installed, the legacy Bars & Detectors tab falls back to General.
    const spec = buildSettingsOverlaySpec({ settingsTab: "bars" });
    assert.deepEqual(spec, {
      mod: "arbor-sidebar",
      kind: "dialog",
      key: SETTINGS_OVERLAY_KEY,
      width: SETTINGS_DIALOG_WIDTH,
      height: SETTINGS_DIALOG_HEIGHT,
      props: {
        overlayMode: "settings",
        settingsTab: "general",
      },
    });
  });

  it("builds a composite dialog OverlaySpec stacking Arbor chrome above the companion mod for an extension tab", () => {
    const spec = buildSettingsOverlaySpec({
      settingsTab: "ext-alpha",
      extensions: sampleExtensions,
    });

    assert.equal(spec.mod, undefined, "composite layout spec must omit top-level mod");
    assert.equal(spec.kind, "dialog");
    assert.equal(spec.key, "arbor-settings");
    assert.equal(spec.width, 580);
    assert.equal(spec.height, 640);
    assert.equal(spec.layout.type, "column");
    assert.equal(spec.layout.background, "popover");
    assert.equal(spec.layout.resizable, false);
    assert.equal(spec.layout.children.length, 2);

    const [chromeBlock, bodyBlock] = spec.layout.children;
    assert.deepEqual(chromeBlock, {
      id: "arbor-settings-chrome",
      type: "block",
      size: { px: SETTINGS_CHROME_HEIGHT },
      content: {
        mod: "arbor-sidebar",
        props: {
          overlayMode: "settings",
          chromeOnly: true,
          settingsTab: "ext-alpha",
          settingsExtensions: sampleExtensions,
        },
      },
    });
    assert.deepEqual(bodyBlock, {
      id: "arbor-settings-extension-body",
      type: "block",
      content: {
        mod: "my-extension",
        props: {
          embedded: true,
          overlayMode: SETTINGS_EXTENSION_OVERLAY_MODE,
        },
      },
    });
  });

  it("falls back safely to the default built-in general tab when a previously selected extension is uninstalled", () => {
    assert.equal(resolveSettingsTab("ext-alpha", sampleExtensions), "ext-alpha");
    assert.equal(resolveSettingsTab("ext-removed", sampleExtensions), "general");
    assert.equal(resolveSettingsTab("ext-alpha", []), "general");
    assert.equal(findSettingsExtension("general", sampleExtensions), null);
    assert.equal(findSettingsExtension("ext-removed", sampleExtensions), null);
    assert.equal(findSettingsExtension("ext-alpha", sampleExtensions)?.modName, "my-extension");

    const fallbackSpec = buildSettingsOverlaySpec({
      settingsTab: "ext-removed",
      extensions: sampleExtensions,
    });
    assert.equal(fallbackSpec.mod, "arbor-sidebar");
    assert.equal(fallbackSpec.layout, undefined);
    assert.equal(fallbackSpec.props.settingsTab, "general");
    assert.deepEqual(fallbackSpec.props.settingsExtensions, sampleExtensions);
  });

  it("dispatches built specs through the injected openOverlay port and closes a replaced dialog first", () => {
    const events = [];
    const fakeHost = {
      closeOverlay(id) {
        events.push(["close", id]);
      },
      openOverlay(spec) {
        events.push(["open", spec]);
        return "ov-174";
      },
    };
    const id = openSettingsOverlay(fakeHost, {
      settingsTab: "ext-beta",
      extensions: sampleExtensions,
      replaceOverlayId: "ov-prev",
    });
    assert.equal(id, "ov-174");
    assert.equal(events.length, 2);
    assert.deepEqual(events[0], ["close", "ov-prev"]);
    assert.equal(events[1][0], "open");
    assert.equal(events[1][1].layout.children[1].content.mod, "beta-mod");
    assert.equal(openSettingsOverlay({}, { settingsTab: "general" }), null);
  });
});

function makeRecordingEl(kind) {
  const node = {
    kind,
    id: null,
    children: [],
    onClick: null,
    onKeyDown: null,
    attrs: {},
  };
  let proxy;
  const api = {
    __node: node,
    id(v) {
      node.id = v;
      return proxy;
    },
    child(c) {
      node.children.push(c?.__node ?? c);
      return proxy;
    },
    children(list) {
      for (const c of list ?? []) node.children.push(c?.__node ?? c);
      return proxy;
    },
    when(cond, fn) {
      if (cond && typeof fn === "function") fn(proxy);
      return proxy;
    },
    on_click(fn) {
      node.onClick = fn;
      return proxy;
    },
    on_key_down(fn) {
      node.onKeyDown = fn;
      return proxy;
    },
    trigger(c) {
      node.children.push(c?.__node ?? c);
      return proxy;
    },
    content(c) {
      node.children.push(c?.__node ?? c);
      return proxy;
    },
  };
  proxy = new Proxy(api, {
    get(target, prop) {
      if (prop === "then") return undefined;
      if (prop in target) return target[prop];
      return () => proxy;
    },
  });
  return proxy;
}

function findNodeById(root, id) {
  if (!root || typeof root !== "object") return null;
  if (root.id === id) return root;
  for (const child of root.children ?? []) {
    const found = findNodeById(child, id);
    if (found) return found;
  }
  return null;
}

function collectText(node, out = []) {
  if (typeof node === "string") {
    out.push(node);
    return out;
  }
  if (!node || typeof node !== "object") return out;
  for (const child of node.children ?? []) collectText(child, out);
  return out;
}

describe("Settings dialog & ArborSidebar Settings Extension view integration", () => {
  it("renders extension tabs, switches into composite dialog on click, switches back in chromeOnly mode, and closes on Esc", async () => {
    const __dirname = path.dirname(fileURLToPath(import.meta.url));
    const sidebarDir = path.resolve(__dirname, "..", "mods", "arbor-sidebar");
    globalThis.__arborExtTestMakeEl = makeRecordingEl;

    const hook = registerHooks({
      resolve(specifier, context, nextResolve) {
        if (specifier === "gpui-kit") return { shortCircuit: true, url: "virtual:arbor-ext-test-gpui-kit" };
        if (specifier === "gpui-base") return { shortCircuit: true, url: "virtual:arbor-ext-test-gpui-base" };
        return nextResolve(specifier, context);
      },
      load(url, context, nextLoad) {
        if (url === "virtual:arbor-ext-test-gpui-kit") {
          return {
            shortCircuit: true,
            format: "module",
            source: `
              const mk = (k) => () => globalThis.__arborExtTestMakeEl(k);
              export class View {}
              export const div = mk("div");
              export const svg = mk("svg");
              export const image = mk("image");
            `,
          };
        }
        if (url === "virtual:arbor-ext-test-gpui-base") {
          return {
            shortCircuit: true,
            format: "module",
            source: `
              const mk = (k) => () => globalThis.__arborExtTestMakeEl(k);
              export const h_flex = mk("h_flex");
              export const v_flex = mk("v_flex");
              export const Popover = { new: mk("Popover") };
              export const Scrollbar = { vertical: mk("Scrollbar") };
              export const ScrollHandle = { new: () => ({ release() {} }) };
            `,
          };
        }
        return nextLoad(url, context);
      },
    });

    try {
      const dialogUrl = `${pathToFileURL(path.join(sidebarDir, "settings-dialog.js")).href}?t=${Date.now()}`;
      const { renderSettingsDialog } = await import(dialogUrl);

      const theme = {
        popover: "#111111",
        chrome: "#181818",
        raised: "#222222",
        selected: "#282828",
        hover: "#303030",
        border: "#333333",
        accent: "#5b9cf6",
        accent_foreground: "#ffffff",
        foreground: "#eeeeee",
        muted: "#999999",
        dim: "#666666",
        blocked: "#e5534b",
        working: "#e3b341",
        done: "#539bf5",
      };
      const controller = {
        registry: {
          getSettings: () => ({
            locale: "ja",
            showInbox: true,
            showDormantWorkspaces: true,
            systemNotifications: true,
            dockMode: "single-row",
            defaultAgent: null,
            canopy: {},
          }),
          updateSettings() {},
        },
        getArchivedWorkspaces: () => [],
        getKnownAgents: () => [],
        getSystemNotificationTestStatus: () => null,
        flushPersistence: async () => {},
      };
      const extensions = [
        {
          id: "ext-alpha",
          modName: "my-extension",
          title: "Alpha",
          order: 10,
          titles: { ja: "アルファ設定" },
        },
      ];
      const openedTabs = [];
      let closedCount = 0;
      const overlayState = {
        settingsTab: "general",
        settingsExtensions: extensions,
        settingsChromeOnly: false,
        focusHandle: { focus() {} },
        scrollHandle: {},
      };

      const spawned = [];
      const cx = {
        notify() {},
        stop_propagation() {},
        spawn(fn) {
          spawned.push(Promise.resolve().then(fn));
        },
      };

      // 1. Full dialog renders built-in body + localized extension tab
      const fullTree = renderSettingsDialog({
        overlayState,
        theme,
        controller,
        snapshot: {},
        close: () => {
          closedCount += 1;
        },
        openSettingsTab: (tab, exts) => {
          openedTabs.push({ tab, exts });
        },
      }).__node;

      assert.ok(findNodeById(fullTree, "arbor-settings-body"), "full settings dialog must render scrollable body");
      const extTabNode = findNodeById(fullTree, "arbor-settings-tab-ext-ext-alpha");
      assert.ok(extTabNode, "extension tab must appear in tab strip");
      assert.deepEqual(collectText(extTabNode), ["アルファ設定"]);

      // Clicking the extension tab delegates to composite openSettingsTab
      extTabNode.onClick({}, cx);
      assert.equal(openedTabs.length, 1);
      assert.equal(openedTabs[0].tab, "ext-alpha");
      assert.deepEqual(openedTabs[0].exts, extensions);

      // 2. Chrome-only mode (composite header block) omits scrollable body and switches back to built-in tab via openSettingsTab
      const chromeState = {
        ...overlayState,
        settingsTab: "ext-alpha",
        settingsChromeOnly: true,
      };
      const chromeTree = renderSettingsDialog({
        overlayState: chromeState,
        theme,
        controller,
        snapshot: {},
        close: () => {
          closedCount += 1;
        },
        openSettingsTab: (tab, exts) => {
          openedTabs.push({ tab, exts });
        },
      }).__node;

      assert.equal(findNodeById(chromeTree, "arbor-settings-body"), null, "chromeOnly mode must omit built-in body");
      const shortcutsTabNode = findNodeById(chromeTree, "arbor-settings-tab-shortcuts");
      assert.ok(shortcutsTabNode);
      assert.equal(findNodeById(chromeTree, "arbor-settings-tab-bars"), null, "the built-in Bars tab is retired");
      shortcutsTabNode.onClick({}, cx);
      assert.equal(openedTabs.length, 2);
      assert.equal(openedTabs[1].tab, "shortcuts");

      // Esc in chromeOnly mode flushes and closes the composite dialog
      chromeTree.onKeyDown({ key: "Escape" }, cx);
      await Promise.all(spawned);
      assert.equal(closedCount, 1);
    } finally {
      hook.deregister();
      delete globalThis.__arborExtTestMakeEl;
    }
  });

  it("discovers extensions on ArborSidebar settings open, falls back to general if chromeOnly extension was removed, and stays check-safe", async () => {
    const __dirname = path.dirname(fileURLToPath(import.meta.url));
    const sidebarDir = path.resolve(__dirname, "..", "mods", "arbor-sidebar");
    globalThis.__arborExtMainMakeEl = makeRecordingEl;

    let currentProps = {};
    let isChecking = false;
    let currentWindow = { platform: "macos", active: true, visible: true };
    let readdirEntries = [];
    let manifests = {};
    const openedOverlays = [];
    let knownAgentsCalls = 0;
    let readdirCalls = 0;

    globalThis.__arborExtMainHerdr = {
      checking: () => isChecking,
      window: () => currentWindow,
      props: () => currentProps,
      appHome: () => "/Users/alice/.config/herdr-app",
      home: () => "/Users/alice",
      theme: () => ({
        popover: "#111111",
        chrome: "#181818",
        raised: "#222222",
        selected: "#282828",
        hover: "#303030",
        border: "#333333",
        accent: "#5b9cf6",
        accent_foreground: "#ffffff",
        foreground: "#eeeeee",
        muted: "#999999",
        dim: "#666666",
      }),
      settings: () => ({ zoom: 1 }),
      spaces: () => [],
      panes: () => [],
      agents: () => [],
      terminals: () => [],
      focused: () => null,
      machines: () => [],
      layout: () => null,
      layoutOptions: () => ({}),
      shared: () => undefined,
      setShared: () => null,
      setAgentOrder: () => null,
      setBadge: () => null,
      setWindowTitle: () => null,
      run: () => null,
      openOverlay: (spec) => {
        openedOverlays.push(spec);
        return `ov-${openedOverlays.length}`;
      },
      closeOverlay: () => null,
      knownAgents: async () => {
        knownAgentsCalls += 1;
        return [];
      },
      readTextFile: async (filePath) =>
        Object.prototype.hasOwnProperty.call(manifests, filePath) ? manifests[filePath] : null,
      writeTextFile: async () => null,
      exec: async () => ({ code: 0, stdout: "", stderr: "" }),
      hc: async () => ({ code: 0, stdout: "{}", stderr: "" }),
      watchFolder: () => Object.assign(Promise.resolve([]), { cancel() {} }),
      pickFolder: async () => null,
    };
    globalThis.__arborExtMainFs = {
      mkdir: async () => {},
      readdir: async () => {
        readdirCalls += 1;
        return readdirEntries;
      },
      writeFile: async () => {},
    };

    const hook = registerHooks({
      resolve(specifier, context, nextResolve) {
        if (specifier === "herdr") return { shortCircuit: true, url: "virtual:arbor-ext-main-herdr" };
        if (specifier === "fs/promises") return { shortCircuit: true, url: "virtual:arbor-ext-main-fs" };
        if (specifier === "gpui-kit") return { shortCircuit: true, url: "virtual:arbor-ext-main-gpui-kit" };
        if (specifier === "gpui-base") return { shortCircuit: true, url: "virtual:arbor-ext-main-gpui-base" };
        return nextResolve(specifier, context);
      },
      load(url, context, nextLoad) {
        if (url === "virtual:arbor-ext-main-herdr") {
          return {
            shortCircuit: true,
            format: "module",
            source: `
              const h = globalThis.__arborExtMainHerdr;
              export const checking = (...a) => h.checking(...a);
              export const window = (...a) => h.window(...a);
              export const props = (...a) => h.props(...a);
              export const appHome = (...a) => h.appHome(...a);
              export const home = (...a) => h.home(...a);
              export const theme = (...a) => h.theme(...a);
              export const settings = (...a) => h.settings(...a);
              export const spaces = (...a) => h.spaces(...a);
              export const panes = (...a) => h.panes(...a);
              export const agents = (...a) => h.agents(...a);
              export const terminals = (...a) => h.terminals(...a);
              export const focused = (...a) => h.focused(...a);
              export const machines = (...a) => h.machines(...a);
              export const layout = (...a) => h.layout(...a);
              export const layoutOptions = (...a) => h.layoutOptions(...a);
              export const shared = (...a) => h.shared(...a);
              export const setShared = (...a) => h.setShared(...a);
              export const setAgentOrder = (...a) => h.setAgentOrder(...a);
              export const setBadge = (...a) => h.setBadge(...a);
              export const setWindowTitle = (...a) => h.setWindowTitle(...a);
              export const run = (...a) => h.run(...a);
              export const openOverlay = (...a) => h.openOverlay(...a);
              export const closeOverlay = (...a) => h.closeOverlay(...a);
              export const knownAgents = (...a) => h.knownAgents(...a);
              export const readTextFile = (...a) => h.readTextFile(...a);
              export const writeTextFile = (...a) => h.writeTextFile(...a);
              export const exec = (...a) => h.exec(...a);
              export const hc = (...a) => h.hc(...a);
              export const watchFolder = (...a) => h.watchFolder(...a);
              export const pickFolder = (...a) => h.pickFolder(...a);
            `,
          };
        }
        if (url === "virtual:arbor-ext-main-fs") {
          return {
            shortCircuit: true,
            format: "module",
            source: `
              const f = globalThis.__arborExtMainFs;
              export const mkdir = (...a) => f.mkdir(...a);
              export const readdir = (...a) => f.readdir(...a);
              export const writeFile = (...a) => f.writeFile(...a);
            `,
          };
        }
        if (url === "virtual:arbor-ext-main-gpui-kit") {
          return {
            shortCircuit: true,
            format: "module",
            source: `
              const mk = (k) => () => globalThis.__arborExtMainMakeEl(k);
              export class View {}
              export const div = mk("div");
              export const svg = mk("svg");
              export const image = mk("image");
            `,
          };
        }
        if (url === "virtual:arbor-ext-main-gpui-base") {
          return {
            shortCircuit: true,
            format: "module",
            source: `
              const mk = (k) => () => globalThis.__arborExtMainMakeEl(k);
              export const h_flex = mk("h_flex");
              export const v_flex = mk("v_flex");
              export const Popover = { new: mk("Popover") };
              export const Popup = { new: mk("Popup") };
              export const Input = { new: mk("Input") };
              export const InputState = { new: () => ({ release() {} }) };
              export const Scrollbar = { vertical: mk("Scrollbar") };
              export const ScrollHandle = { new: () => ({ release() {}, scroll_to_item() {} }) };
            `,
          };
        }
        return nextLoad(url, context);
      },
    });

    const makeCx = (spawned) => {
      const cx = {
        notified: 0,
        notify() {
          cx.notified += 1;
        },
        focus_handle: () => ({ focus() {}, release() {} }),
        timer: { after: () => ({ cancel() {} }), every: () => ({ cancel() {} }) },
        spawn(fn) {
          spawned.push(Promise.resolve().then(() => fn(cx)));
        },
      };
      return cx;
    };

    try {
      const mainUrl = `${pathToFileURL(path.join(sidebarDir, "main.js")).href}?t=${Date.now()}`;
      const { default: ArborSidebar } = await import(mainUrl);

      // 1. Check-safe: zero readdir calls while checking() is true
      isChecking = true;
      currentProps = { overlayMode: "settings", settingsTab: "general" };
      const checkView = new ArborSidebar();
      checkView.init(currentProps, makeCx([]));
      assert.equal(readdirCalls, 0);

      // 2. Live open discovers installed extensions
      isChecking = false;
      readdirEntries = ["my-extension"];
      manifests = {
        "/Users/alice/.config/herdr-app/mods/my-extension/mod.json": JSON.stringify({
          arborSettings: { id: "ext-alpha", title: "Alpha", order: 10 },
        }),
      };
      const spawned1 = [];
      const cx1 = makeCx(spawned1);
      const liveView = new ArborSidebar();
      liveView.init(currentProps, cx1);
      await Promise.all(spawned1);
      assert.equal(liveView.overlayState.settingsExtensions.length, 1);
      assert.equal(liveView.overlayState.settingsExtensions[0].id, "ext-alpha");
      assert.ok(cx1.notified >= 1);

      // 3. chromeOnly open for an uninstalled extension falls back to single-mod general dialog and skips knownAgents
      knownAgentsCalls = 0;
      readdirEntries = [];
      manifests = {};
      currentProps = {
        overlayMode: "settings",
        chromeOnly: true,
        settingsTab: "ext-alpha",
        settingsExtensions: [{ id: "ext-alpha", modName: "my-extension", title: "Alpha", order: 10, titles: {} }],
      };
      const spawned2 = [];
      const cx2 = makeCx(spawned2);
      const staleView = new ArborSidebar();
      staleView.init(currentProps, cx2);
      await Promise.all(spawned2);
      assert.equal(knownAgentsCalls, 0, "chromeOnly header must not probe knownAgents");
      assert.equal(openedOverlays.length, 1);
      assert.equal(openedOverlays[0].mod, "arbor-sidebar");
      assert.equal(openedOverlays[0].layout, undefined);
      assert.equal(openedOverlays[0].props.settingsTab, "general");

      // 4. A full dialog opened on a legacy Canopy tab reopens on the Bars & Detectors extension (ADR 0019)
      readdirEntries = ["arbor-status"];
      manifests = {
        "/Users/alice/.config/herdr-app/mods/arbor-status/mod.json": JSON.stringify({
          arborSettings: { id: "canopy-composer", title: "Bars & Detectors", order: 0 },
        }),
      };
      currentProps = { overlayMode: "settings", settingsTab: "bars", overlay: "ov-legacy" };
      const spawned3 = [];
      const legacyView = new ArborSidebar();
      legacyView.init(currentProps, makeCx(spawned3));
      await Promise.all(spawned3);
      assert.equal(openedOverlays.length, 2);
      assert.equal(openedOverlays[1].layout.children[0].content.props.settingsTab, "canopy-composer");
      assert.equal(openedOverlays[1].layout.children[1].content.mod, "arbor-status");
    } finally {
      hook.deregister();
      delete globalThis.__arborExtMainMakeEl;
      delete globalThis.__arborExtMainHerdr;
      delete globalThis.__arborExtMainFs;
    }
  });

  it("keeps settings views <= 800 lines and records Settings Extension _Owner_ in arbor/GLOSSARY.md", () => {
    const __dirname = path.dirname(fileURLToPath(import.meta.url));
    const arborDir = path.resolve(__dirname, "..");
    const glossary = fs.readFileSync(path.join(arborDir, "GLOSSARY.md"), "utf8");
    const extSection = glossary.slice(glossary.indexOf("**Settings Extension**:"));
    assert.match(extSection, /_Owner_:\s*`mods\/arbor-sidebar\/core\/settings-extensions\.js`/);

    for (const file of ["settings-dialog.js", "overlays.js", "main.js"]) {
      const src = fs.readFileSync(path.join(arborDir, "mods", "arbor-sidebar", file), "utf8");
      assert.ok(src.split("\n").length <= 800, `${file} must stay <= 800 lines`);
    }
  });
});
