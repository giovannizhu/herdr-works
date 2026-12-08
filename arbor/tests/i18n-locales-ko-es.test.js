import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { EN_LOCALE } from "../mods/arbor-sidebar/core/locales/en.js";
import koDefault, { KO_LOCALE } from "../mods/arbor-sidebar/core/locales/ko.js";
import esDefault, { ES_LOCALE } from "../mods/arbor-sidebar/core/locales/es.js";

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
  { code: "ko", file: "ko.js", catalog: KO_LOCALE, defaultExport: koDefault },
  { code: "es", file: "es.js", catalog: ES_LOCALE, defaultExport: esDefault },
];

function extractPlaceholders(template) {
  const tokens = new Set();
  for (const m of String(template).matchAll(/\{([a-zA-Z0-9_]+)\}/g)) {
    tokens.add(m[1]);
  }
  return [...tokens].sort();
}

describe("Arbor ko & es built-in locale catalog parity and hygiene", () => {
  const enKeys = Object.keys(EN_LOCALE).sort();

  for (const { code, catalog, defaultExport } of LOCALE_SPECS) {
    it(`enforces 100% key equality, non-empty strings, and {placeholder} parity for ${code}`, () => {
      assert.equal(Object.isFrozen(catalog), true, `${code} catalog must be frozen`);
      assert.equal(defaultExport, catalog, `${code} default export must equal named export`);

      const keys = Object.keys(catalog).sort();
      assert.deepEqual(keys, enKeys, `${code} catalog keys must exactly match en`);

      for (const key of enKeys) {
        const value = catalog[key];
        assert.equal(typeof value, "string", `${code}[${key}] must be a string`);
        assert.ok(value.trim().length > 0, `${code}[${key}] must be non-empty`);
        assert.deepEqual(
          extractPlaceholders(value),
          extractPlaceholders(EN_LOCALE[key]),
          `${code}[${key}] placeholders must match en`,
        );
      }
    });

    it(`preserves cross-mod OSC 7501 blocked-kind consistency and proper nouns for ${code}`, () => {
      for (const kind of ["permission", "question", "auth"]) {
        assert.equal(
          catalog[`toast.kind.${kind}`],
          catalog[`inbox.blockedKind.${kind}`],
          `${code} mismatch between toast.kind.${kind} and inbox.blockedKind.${kind}`,
        );
      }

      assert.ok(catalog["settings.title"].includes("Arbor"));
      assert.ok(catalog["settings.tab.bars"].trim().length > 0);
      assert.ok(catalog["settings.tab.shortcuts"].trim().length > 0);
      assert.ok(catalog["canopy.footer.reset"].trim().length > 0);
      assert.ok(catalog["canopy.system.dockBadge.detail"].includes("Herdr"));
      assert.ok(catalog["sidebar.footer.herdrSettingsTooltip"].includes("Herdr"));
      assert.ok(catalog["sidebar.footer.arborSettingsTooltip"].includes("Arbor"));
      assert.ok(catalog["canopy.chip.pane.identity.sample"].includes("Claude Code"));
      assert.ok(catalog["canopy.chip.pane.identity.shortSample"].includes("Claude Code"));
      assert.ok(catalog["canopy.chip.pane.branch.label"].includes("Git"));
      assert.ok(catalog["canopy.chip.global.git_sync.label"].includes("Git"));
      assert.ok(catalog["canopy.chip.pane.proc.label"].includes("CPU"));
      assert.ok(catalog["canopy.chip.global.cpu_ram.label"].includes("CPU"));
      assert.ok(catalog["canopy.chip.global.cpu_ram.label"].includes("RAM"));
    });
  }

  it("uses idiomatic Korean terminology and preserves GPUI-free purity", () => {
    assert.equal(KO_LOCALE["common.time.justNow"], "방금");
    assert.equal(KO_LOCALE["common.time.minutesAgo"], "{count}분 전");
    assert.equal(KO_LOCALE["settings.tab.general"], "일반");
    assert.equal(KO_LOCALE["inbox.title"], "수신함");
    assert.equal(KO_LOCALE["switcher.tab.quickSwitcher"], "빠른 전환");
    assert.equal(KO_LOCALE["switcher.tab.folderNavigator"], "폴더 탐색");
    assert.equal(KO_LOCALE["sidebar.workspace.defaultName"], "워크스페이스");
    assert.equal(KO_LOCALE["sidebar.childTerminal.defaultTitle"], "하위 터미널");
    assert.equal(KO_LOCALE["settings.archived.unarchive"], "보관 해제");
  });

  it("respects Spanish singular/plural .one vs .other grammar and concise layout budgets", () => {
    const pluralPairs = [
      "canopy.preview.agentsCount",
      "canopy.preview.needsYouCount",
      "toast.detail.finishedInWithTurns",
      "telemetry.agents.total",
      "telemetry.agents.blocked",
      "machine.agents.total",
      "machine.agents.blocked",
      "sidebar.childTerminal.show",
      "sidebar.childTerminal.hide",
      "inbox.blockedCountTooltip",
      "inbox.doneCountTooltip",
      "rail.dormantButton.tooltip",
      "archive.subtitle.active",
    ];
    for (const base of pluralPairs) {
      assert.notEqual(
        ES_LOCALE[`${base}.one`],
        ES_LOCALE[`${base}.other`],
        `Spanish ${base}.one and ${base}.other must reflect singular vs plural grammar`,
      );
    }

    // Distinct labels for live Idle sessions vs closed Dormant workspaces
    assert.notEqual(
      ES_LOCALE["common.status.idle"],
      ES_LOCALE["common.status.dormant"],
      "Spanish Idle and Dormant labels must stay distinct",
    );

    // 5-button Navigator footer stays concise (no wider than English total of 76 chars)
    const esNavFooterTotal = [
      ES_LOCALE["navigator.action.newFolder"],
      ES_LOCALE["navigator.action.systemPicker"],
      ES_LOCALE["switcher.action.startPrimaryAgent"],
      ES_LOCALE["switcher.action.openTerminal"],
      ES_LOCALE["switcher.action.addToSidebarOnly"],
    ].reduce((sum, label) => sum + label.length, 0);
    assert.ok(
      esNavFooterTotal <= 76,
      `Spanish 5-button Navigator footer total (${esNavFooterTotal} chars) exceeds 76-char budget`,
    );

    // 216px popup menu labels stay compact
    for (const key of [
      "menu.quickLaunch.terminal",
      "menu.quickLaunch.newWorktree",
      "menu.workspace.openTerminal",
      "menu.workspace.pin",
      "menu.workspace.unpin",
      "menu.workspace.archive",
      "menu.session.renameAction",
      "menu.session.closeSession",
      "menu.session.closePane",
    ]) {
      assert.ok(
        ES_LOCALE[key].length <= 26,
        `Spanish ${key} ("${ES_LOCALE[key]}") is too long for 216px popup menu`,
      );
    }
  });

  it("keeps ko.js and es.js GPUI-free and byte-for-byte identical across all 5 Arbor mods", () => {
    const runtimeImportRe =
      /(?:import\s+(?:[^"']*?\s+from\s+)?|export\s+[^"']*?\s+from\s+|import\s*\(\s*)["'](gpui-kit|gpui-base|herdr)["']/;
    const intlRe = /\bIntl\.(?:PluralRules|RelativeTimeFormat)\b/;

    for (const { file } of LOCALE_SPECS) {
      const canonicalPath = path.join(modsDir, ALL_MODS[0], "core", "locales", file);
      const canonicalBytes = fs.readFileSync(canonicalPath, "utf8");
      assert.ok(canonicalBytes.length > 0, `canonical ${file} must be non-empty`);
      assert.equal(runtimeImportRe.test(canonicalBytes), false, `${file} must remain GPUI-free`);
      assert.equal(intlRe.test(canonicalBytes), false, `${file} must not rely on Intl`);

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
});
