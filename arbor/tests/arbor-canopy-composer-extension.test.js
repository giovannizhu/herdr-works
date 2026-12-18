// The Bars & Detectors composer reaches Arbor Settings as a Settings Extension of
// arbor-status (ADR 0017, ADR 0019).

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { registerHooks } from "node:module";

import {
  buildSettingsOverlaySpec,
  buildSettingsTabItems,
  normalizeSettingsExtensions,
  parseSettingsExtensionManifest,
  resolveSettingsTab,
} from "../mods/arbor-sidebar/core/settings-extensions.js";

const modsDir = new URL("../mods/", import.meta.url);
const readStatusManifest = () =>
  fs.readFileSync(new URL("arbor-status/mod.json", modsDir), "utf8");

// The tab's titles as Arbor Settings showed them before the move: an independent source of truth.
const BARS_TITLES = {
  en: "Bars & Detectors",
  "zh-CN": "状态栏与探测器",
  "zh-TW": "狀態列與偵測器",
  ja: "バーと検出項目",
  ko: "표시줄 및 감지기",
  es: "Barras y detectores",
  fr: "Barres et capteurs",
  de: "Leisten & Detektoren",
};

const OTHER_EXTENSION = { id: "status-line", modName: "my-status-line", title: "Aardvark", order: 60, titles: {} };
const UNORDERED_EXTENSION = { id: "another", modName: "another-mod", title: "Aaa", order: null, titles: {} };

describe("arbor-status declares the Bars & Detectors Settings Extension", () => {
  it("parses into the canopy-composer extension with its order and all 8 localized titles", () => {
    const ext = parseSettingsExtensionManifest(readStatusManifest(), "arbor-status");
    assert.deepEqual(ext, {
      id: "canopy-composer",
      modName: "arbor-status",
      title: "Bars & Detectors",
      order: 0,
      titles: BARS_TITLES,
    });
  });

  it("sorts first among extensions", () => {
    const ext = parseSettingsExtensionManifest(readStatusManifest(), "arbor-status");
    const sorted = normalizeSettingsExtensions([UNORDERED_EXTENSION, OTHER_EXTENSION, ext]);
    assert.deepEqual(sorted.map((e) => e.id), ["canopy-composer", "status-line", "another"]);
  });

  it("orders the tabs General, Shortcuts, Bars & Detectors, then other extensions", () => {
    const ext = parseSettingsExtensionManifest(readStatusManifest(), "arbor-status");
    const tabs = buildSettingsTabItems({
      builtinLabels: { general: "General", shortcuts: "Shortcuts" },
      extensions: [OTHER_EXTENSION, ext],
      locale: "de",
    });
    assert.deepEqual(
      tabs.map(({ key, label, isExtension }) => ({ key, label, isExtension })),
      [
        { key: "general", label: "General", isExtension: false },
        { key: "shortcuts", label: "Shortcuts", isExtension: false },
        { key: "canopy-composer", label: "Leisten & Detektoren", isExtension: true },
        { key: "status-line", label: "Aardvark", isExtension: true },
      ],
    );
  });

  it("keeps the ids canopy and bars reserved", () => {
    for (const id of ["canopy", "bars", "Bars"]) {
      assert.equal(
        parseSettingsExtensionManifest({ arborSettings: { id, title: "Hijack" } }, "some-mod"),
        null,
        id,
      );
    }
  });
});

describe("the legacy Canopy-settings tabs resolve to the extension tab", () => {
  const ext = parseSettingsExtensionManifest(readStatusManifest(), "arbor-status");

  it("maps canopy and bars to canopy-composer when arbor-status is installed, else to General", () => {
    assert.equal(resolveSettingsTab("canopy", [ext]), "canopy-composer");
    assert.equal(resolveSettingsTab("bars", [ext, OTHER_EXTENSION]), "canopy-composer");
    assert.equal(resolveSettingsTab("canopy", []), "general");
    assert.equal(resolveSettingsTab("bars", [OTHER_EXTENSION]), "general");
  });

  it("builds the composite dialog that embeds arbor-status for a legacy tab", () => {
    const spec = buildSettingsOverlaySpec({ settingsTab: "bars", extensions: [ext] });
    const [chrome, body] = spec.layout.children;
    assert.equal(chrome.content.props.settingsTab, "canopy-composer");
    assert.deepEqual(body.content, {
      mod: "arbor-status",
      props: { embedded: true, overlayMode: "arbor-settings-tab" },
    });
  });
});

// GPUI stubs so view modules import under node: every builder returns a chainable no-op.
function registerGpuiStubs() {
  globalThis.__canopyExtStubEl = () => {
    const proxy = new Proxy(function stub() {}, {
      get: (_t, prop) => (prop === "then" ? undefined : () => proxy),
      apply: () => proxy,
    });
    return proxy;
  };
  const stub = (names) =>
    names.map((n) => `export const ${n} = globalThis.__canopyExtStubEl();`).join("\n");
  return registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === "gpui-kit") return { shortCircuit: true, url: "virtual:canopy-ext-gpui-kit" };
      if (specifier === "gpui-base") return { shortCircuit: true, url: "virtual:canopy-ext-gpui-base" };
      if (specifier === "herdr") return { shortCircuit: true, url: "virtual:canopy-ext-herdr" };
      return nextResolve(specifier, context);
    },
    load(url, context, nextLoad) {
      if (url === "virtual:canopy-ext-gpui-kit") {
        return { shortCircuit: true, format: "module", source: `export class View {}\n${stub(["div", "svg", "image"])}` };
      }
      if (url === "virtual:canopy-ext-herdr") {
        return { shortCircuit: true, format: "module", source: "export const props = () => ({});" };
      }
      if (url === "virtual:canopy-ext-gpui-base") {
        return {
          shortCircuit: true,
          format: "module",
          source: stub(["h_flex", "v_flex", "Popover", "Popup", "Scrollbar", "ScrollHandle", "Input", "InputState"]),
        };
      }
      return nextLoad(url, context);
    },
  });
}

describe("the sidebar's legacy Canopy-settings commands open the extension tab", () => {
  for (const command of ["settings-canopy", "settings-bars"]) {
    it(`arbor-sidebar.${command} opens Arbor Settings on Bars & Detectors`, async () => {
      const hook = registerGpuiStubs();
      try {
        const { startSidebarCommandLoop } = await import(
          `${new URL("arbor-sidebar/overlays.js", modsDir).href}?t=${command}`
        );
        const commands = [command];
        const opened = [];
        const herdr = {
          nextCommand: async () => {
            if (commands.length) return commands.shift();
            throw new Error("done");
          },
          openOverlay: (spec) => {
            opened.push(spec);
            return "ov-1";
          },
        };
        const spawned = [];
        const cx = { spawn: (fn) => spawned.push(Promise.resolve().then(() => fn(cx))) };
        const ext = parseSettingsExtensionManifest(readStatusManifest(), "arbor-status");
        startSidebarCommandLoop(herdr, cx, () => false, { discoverExtensions: async () => [ext] });
        await Promise.all(spawned);

        assert.equal(opened.length, 1);
        assert.equal(opened[0].layout.children[0].content.props.settingsTab, "canopy-composer");
        assert.equal(opened[0].layout.children[1].content.mod, "arbor-status");
      } finally {
        hook.deregister();
        delete globalThis.__canopyExtStubEl;
      }
    });
  }
});
