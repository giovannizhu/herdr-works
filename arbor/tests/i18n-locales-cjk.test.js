import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { EN_LOCALE } from "../mods/arbor-sidebar/core/locales/en.js";
import ZH_TW_DEFAULT, { ZH_TW_LOCALE } from "../mods/arbor-sidebar/core/locales/zh-TW.js";
import JA_DEFAULT, { JA_LOCALE } from "../mods/arbor-sidebar/core/locales/ja.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const arborDir = path.resolve(__dirname, "..");
const modsDir = path.join(arborDir, "mods");

const ALL_MODS = [
  "arbor-sidebar",
  "arbor-dock",
  "arbor-pane",
  "arbor-status",
  "arbor-toast",
];

function extractPlaceholders(template) {
  const tokens = new Set();
  for (const m of String(template).matchAll(/\{([a-zA-Z0-9_]+)\}/g)) {
    tokens.add(m[1]);
  }
  return [...tokens].sort();
}

describe("Arbor built-in CJK locale catalogs (zh-TW & ja)", () => {
  const catalogs = [
    { code: "zh-TW", file: "zh-TW.js", catalog: ZH_TW_LOCALE, defaultExport: ZH_TW_DEFAULT },
    { code: "ja", file: "ja.js", catalog: JA_LOCALE, defaultExport: JA_DEFAULT },
  ];

  it("enforces 100% key parity, non-empty strings, frozen exports, and matching {placeholder} tokens against EN_LOCALE", () => {
    const enKeys = Object.keys(EN_LOCALE).sort();
    assert.ok(enKeys.length > 0, "EN_LOCALE must not be empty");

    for (const { code, catalog, defaultExport } of catalogs) {
      assert.equal(defaultExport, catalog, `${code} default export must reference named export`);
      assert.equal(Object.isFrozen(catalog), true, `${code} catalog must be Object.freeze()d`);

      const keys = Object.keys(catalog).sort();
      assert.deepEqual(keys, enKeys, `${code} catalog must have identical key set to EN_LOCALE`);

      for (const key of enKeys) {
        assert.equal(typeof catalog[key], "string", `${code}[${key}] must be a string`);
        assert.ok(catalog[key].trim().length > 0, `${code}[${key}] must be non-empty`);
        assert.deepEqual(
          extractPlaceholders(catalog[key]),
          extractPlaceholders(EN_LOCALE[key]),
          `${code} placeholder mismatch for key "${key}"`,
        );
      }
    }
  });

  it("keeps zh-TW.js and ja.js GPUI-free and byte-for-byte identical across all 5 Arbor mods", () => {
    const runtimeImportRe =
      /(?:import\s+(?:[^"']*?\s+from\s+)?|export\s+[^"']*?\s+from\s+|import\s*\(\s*)["'](gpui-kit|gpui-base|herdr)["']/;

    for (const { file } of catalogs) {
      const canonicalPath = path.join(modsDir, ALL_MODS[0], "core", "locales", file);
      const canonicalSrc = fs.readFileSync(canonicalPath, "utf8");
      assert.ok(canonicalSrc.length > 0, `canonical ${file} must exist and be non-empty`);
      assert.equal(
        runtimeImportRe.test(canonicalSrc),
        false,
        `${file} must remain GPUI-free (no gpui-kit / gpui-base / herdr imports)`,
      );
      assert.equal(
        /\bIntl\.(?:PluralRules|RelativeTimeFormat)\b/.test(canonicalSrc),
        false,
        `${file} must not depend on Intl.PluralRules or Intl.RelativeTimeFormat`,
      );

      for (const mod of ALL_MODS.slice(1)) {
        const peerPath = path.join(modsDir, mod, "core", "locales", file);
        const peerSrc = fs.readFileSync(peerPath, "utf8");
        assert.equal(
          peerSrc,
          canonicalSrc,
          `${mod}/core/locales/${file} must be byte-for-byte identical to arbor-sidebar/core/locales/${file}`,
        );
      }
    }
  });

  it("preserves cross-mod OSC 7501 blocked-kind parity, proper nouns, and idiomatic zh-TW / ja conventions", () => {
    for (const { code, catalog } of catalogs) {
      // Identical OSC 7501 blocked-kind labels across Toast/Peek and Sidebar Inbox
      for (const kind of ["permission", "question", "auth"]) {
        assert.equal(
          catalog[`toast.kind.${kind}`],
          catalog[`inbox.blockedKind.${kind}`],
          `${code} mismatch between toast.kind.${kind} and inbox.blockedKind.${kind}`,
        );
      }

      // Proper nouns remain untouched
      assert.match(catalog["settings.title"], /Arbor/);
      assert.ok(catalog["settings.tab.bars"].trim().length > 0);
      assert.ok(catalog["settings.tab.shortcuts"].trim().length > 0);
      assert.match(catalog["canopy.system.dockBadge.detail"], /Herdr/);
      assert.match(catalog["canopy.chip.pane.identity.sample"], /Claude Code/);
      assert.match(catalog["canopy.chip.pane.branch.label"], /Git/);
      assert.match(catalog["canopy.chip.global.cpu_ram.label"], /CPU/);
      assert.match(catalog["sidebar.branch.worktreeTooltip"], /\(worktree\)/);
      assert.match(catalog["peek.error.hcExited"], /\bhc\b/);
    }

    // Idiomatic Taiwan Traditional Chinese developer terms (no naive Simplified conversions)
    assert.equal(ZH_TW_LOCALE["settings.title"], "Arbor 設定");
    assert.equal(ZH_TW_LOCALE["settings.tab.general"], "一般");
    assert.equal(ZH_TW_LOCALE["inbox.title"], "收件匣");
    assert.equal(ZH_TW_LOCALE["settings.section.focusDock"], "焦點列");
    assert.equal(ZH_TW_LOCALE["menu.workspace.pin"], "釘選工作區");
    assert.equal(ZH_TW_LOCALE["menu.workspace.archive"], "封存工作區");
    assert.equal(ZH_TW_LOCALE["toast.kind.auth"], "身分驗證");
    const zhTwAllValues = Object.values(ZH_TW_LOCALE).join("\n");
    for (const forbiddenSimplified of ["设置", "默认", "打开", "剪贴板", "归档", "终端", "文件"]) {
      assert.equal(
        zhTwAllValues.includes(forbiddenSimplified),
        false,
        `zh-TW catalog should not contain Simplified/mainland term "${forbiddenSimplified}"`,
      );
    }

    // Idiomatic Japanese desktop IDE terminology & compact menu / footer lengths
    assert.equal(JA_LOCALE["settings.title"], "Arbor 設定");
    assert.equal(JA_LOCALE["settings.tab.general"], "一般");
    assert.equal(JA_LOCALE["inbox.title"], "受信トレイ");
    assert.equal(JA_LOCALE["settings.section.focusDock"], "フォーカスドック");
    assert.equal(JA_LOCALE["switcher.tab.quickSwitcher"], "クイックスイッチャー");
    assert.equal(JA_LOCALE["switcher.tab.folderNavigator"], "フォルダナビゲーター");
    assert.equal(JA_LOCALE["sidebar.childTerminal.defaultTitle"], "子ターミナル");

    // Guard compact menu labels (216px popup) and 5-button Navigator/Switcher action bar labels
    for (const key of [
      "menu.workspace.pin",
      "menu.workspace.unpin",
      "menu.workspace.archive",
      "menu.session.closeSession",
      "menu.session.closePane",
      "switcher.action.focusSession",
      "switcher.action.focus",
      "switcher.action.startPrimaryAgent",
      "switcher.action.openTerminal",
      "switcher.action.addToSidebarOnly",
      "switcher.action.revealInSidebar",
      "navigator.action.newFolder",
      "navigator.action.systemPicker",
    ]) {
      assert.ok(
        JA_LOCALE[key].length <= 13,
        `ja[${key}] ("${JA_LOCALE[key]}") should stay compact (<= 13 chars) to prevent clipping`,
      );
    }
  });
});
