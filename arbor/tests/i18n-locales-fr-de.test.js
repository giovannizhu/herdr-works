import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { EN_LOCALE } from "../mods/arbor-sidebar/core/locales/en.js";
import FR_DEFAULT, { FR_LOCALE } from "../mods/arbor-sidebar/core/locales/fr.js";
import DE_DEFAULT, { DE_LOCALE } from "../mods/arbor-sidebar/core/locales/de.js";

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

const LOCALE_SPECS = [
  { code: "fr", file: "fr.js", catalog: FR_LOCALE, defaultExport: FR_DEFAULT },
  { code: "de", file: "de.js", catalog: DE_LOCALE, defaultExport: DE_DEFAULT },
];

function extractPlaceholders(template) {
  const tokens = [];
  for (const m of String(template).matchAll(/\{([a-zA-Z0-9_]+)\}/g)) {
    tokens.push(m[1]);
  }
  return tokens.sort();
}

describe("Arbor built-in French (fr) and German (de) locale catalogs", () => {
  const enKeys = Object.keys(EN_LOCALE).sort();

  it("exports frozen catalogs with 100% key set equality, non-empty strings, and matching {placeholder} tokens against EN_LOCALE", () => {
    assert.ok(enKeys.length > 0, "EN_LOCALE must not be empty");

    for (const { code, catalog, defaultExport } of LOCALE_SPECS) {
      assert.strictEqual(defaultExport, catalog, `${code} default export must match named export`);
      assert.equal(Object.isFrozen(catalog), true, `${code} catalog must be Object.freeze()'d`);

      const keys = Object.keys(catalog).sort();
      assert.deepEqual(keys, enKeys, `${code} catalog key set must match EN_LOCALE exactly`);

      for (const key of enKeys) {
        const value = catalog[key];
        assert.equal(typeof value, "string", `${code}[${key}] must be a string`);
        assert.ok(value.trim().length > 0, `${code}[${key}] must be non-empty`);
        assert.deepEqual(
          extractPlaceholders(value),
          extractPlaceholders(EN_LOCALE[key]),
          `${code}[${key}] placeholder mismatch`,
        );
      }
    }
  });

  it("stays strictly GPUI-free and mirrors fr.js and de.js byte-for-byte across all 5 Arbor mods", () => {
    const runtimeImportRe =
      /(?:import\s+(?:[^"']*?\s+from\s+)?|export\s+[^"']*?\s+from\s+|import\s*\(\s*)["'](gpui-kit|gpui-base|herdr)["']/;
    const intlRe = /\bIntl\.(?:PluralRules|RelativeTimeFormat)\b/;

    for (const { file } of LOCALE_SPECS) {
      const canonicalPath = path.join(modsDir, ALL_MODS[0], "core", "locales", file);
      const canonicalBytes = fs.readFileSync(canonicalPath, "utf8");
      assert.ok(canonicalBytes.length > 0, `canonical ${file} must be non-empty`);
      assert.equal(
        runtimeImportRe.test(canonicalBytes),
        false,
        `${file} must remain GPUI-free (no gpui-kit/gpui-base/herdr imports)`,
      );
      assert.equal(
        intlRe.test(canonicalBytes),
        false,
        `${file} must not rely on Intl.PluralRules or Intl.RelativeTimeFormat`,
      );

      for (const mod of ALL_MODS.slice(1)) {
        const peerPath = path.join(modsDir, mod, "core", "locales", file);
        const peerBytes = fs.readFileSync(peerPath, "utf8");
        assert.equal(
          peerBytes,
          canonicalBytes,
          `${mod}/core/locales/${file} must be byte-for-byte identical to ${ALL_MODS[0]}/core/locales/${file}`,
        );
      }
    }
  });

  it("preserves cross-mod OSC 7501 blocked-kind parity, proper nouns, plural grammar, and compact UI budgets", () => {
    for (const { code, catalog } of LOCALE_SPECS) {
      // Cross-mod OSC 7501 blocked-kind labels must match across Toast/Peek and Sidebar Inbox
      for (const kind of ["permission", "question", "auth"]) {
        assert.equal(
          catalog[`toast.kind.${kind}`],
          catalog[`inbox.blockedKind.${kind}`],
          `${code} mismatch between toast.kind.${kind} and inbox.blockedKind.${kind}`,
        );
      }

      // Proper nouns stay untouched
      assert.match(catalog["settings.title"], /\bArbor\b/);
      assert.ok(catalog["settings.tab.bars"].trim().length > 0);
      assert.ok(catalog["settings.tab.shortcuts"].trim().length > 0);
      assert.ok(catalog["canopy.footer.reset"].trim().length > 0);
      assert.match(catalog["canopy.system.dockBadge.detail"], /\bHerdr\b/);
      assert.match(catalog["sidebar.footer.herdrSettingsTooltip"], /\bHerdr\b/);
      assert.match(catalog["canopy.chip.pane.identity.sample"], /Claude Code/);
      assert.match(catalog["canopy.chip.pane.branch.label"], /\bGit\b/);
      assert.match(catalog["canopy.chip.global.cpu_ram.label"], /\bCPU\b.*\bRAM\b/);
      assert.match(catalog["peek.error.hcExited"], /\bhc\b/);

      // 5-button Folder Navigator footer stays compact (<= 82 chars total across all 5 buttons)
      const navFooterTotal =
        catalog["navigator.action.newFolder"].length +
        catalog["navigator.action.systemPicker"].length +
        catalog["switcher.action.startPrimaryAgent"].length +
        catalog["switcher.action.openTerminal"].length +
        catalog["switcher.action.addToSidebarOnly"].length;
      assert.ok(
        navFooterTotal <= 82,
        `${code} Folder Navigator 5-button footer is too wide (${navFooterTotal} chars)`,
      );

      // 224px Session context menu labels stay crisp and never blow the popup width
      for (const key of Object.keys(catalog).filter((k) => k.startsWith("menu.session.") || k.startsWith("menu.dock."))) {
        assert.ok(
          catalog[key].length <= 24,
          `${code}[${key}] exceeds 24-char budget for 224px menu: "${catalog[key]}"`,
        );
      }
    }

    // French .one (0/1) vs .other (>=2) plural forms
    assert.equal(FR_LOCALE["canopy.preview.agentsCount.one"], "{count} agent");
    assert.equal(FR_LOCALE["canopy.preview.agentsCount.other"], "{count} agents");
    assert.equal(FR_LOCALE["sidebar.childTerminal.show.one"], "Afficher {count} terminal enfant");
    assert.equal(FR_LOCALE["sidebar.childTerminal.show.other"], "Afficher {count} terminaux enfants");
    assert.equal(FR_LOCALE["common.time.justNow"], "à l’instant");
    assert.equal(FR_LOCALE["common.time.minutesAgo"], "il y a {count} min");

    // German .one (1) vs .other (0/>=2) plural forms
    assert.equal(DE_LOCALE["canopy.preview.agentsCount.one"], "{count} Agent");
    assert.equal(DE_LOCALE["canopy.preview.agentsCount.other"], "{count} Agents");
    assert.equal(DE_LOCALE["sidebar.childTerminal.show.one"], "{count} Unterterminal anzeigen");
    assert.equal(DE_LOCALE["sidebar.childTerminal.show.other"], "{count} Unterterminals anzeigen");
    assert.equal(DE_LOCALE["common.time.justNow"], "gerade eben");
    assert.equal(DE_LOCALE["common.time.minutesAgo"], "vor {count} Min.");
  });
});
