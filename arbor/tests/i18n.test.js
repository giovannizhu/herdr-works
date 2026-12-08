import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  DEFAULT_LOCALE,
  LOCALE_CATALOGS,
  SETTINGS_SHARED_KEY,
  SUPPORTED_LOCALES,
  createTranslator,
  formatCount,
  formatRelativeAge,
  getLocaleCatalog,
  normalizeLocale,
  readSharedLocale,
  selectPluralCategory,
  t,
} from "../mods/arbor-sidebar/core/i18n.js";
import {
  ARBOR_DATA_SUBDIR,
  DEFAULT_ARBOR_SETTINGS,
  SHARED_KEYS,
  normalizeSettings,
} from "../mods/arbor-sidebar/core/storage.js";
import { DEFAULT_CANOPY_SETTINGS } from "../mods/arbor-sidebar/core/canopy-schema.js";
import {
  buildCanopyPreviewStrip,
  buildZoneChecklist,
  getChipMeta,
  getEligibleChipsForBar,
} from "../mods/arbor-sidebar/core/canopy-composer.js";
import { createArborController } from "../mods/arbor-sidebar/core/controller.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const arborDir = path.resolve(__dirname, "..");
const ALL_MODS = ["arbor-sidebar", "arbor-dock", "arbor-pane", "arbor-status", "arbor-toast"];

function extractPlaceholders(str) {
  const tokens = new Set();
  for (const m of String(str).matchAll(/\{([a-zA-Z0-9_]+)\}/g)) {
    tokens.add(m[1]);
  }
  return [...tokens].sort();
}

describe("Arbor i18n translator & locale normalization contract", () => {
  it("exposes fixed endonym descriptors and normalizes unknown or missing locales deterministically to en", () => {
    assert.equal(DEFAULT_LOCALE, "en");
    assert.equal(SETTINGS_SHARED_KEY, "herdr-works.arbor.settings");
    assert.deepEqual(SUPPORTED_LOCALES, [
      { code: "en", endonym: "English" },
      { code: "zh-CN", endonym: "简体中文" },
      { code: "zh-TW", endonym: "繁體中文" },
      { code: "ja", endonym: "日本語" },
      { code: "ko", endonym: "한국어" },
      { code: "es", endonym: "Español" },
      { code: "fr", endonym: "Français" },
      { code: "de", endonym: "Deutsch" },
    ]);

    for (const { code } of SUPPORTED_LOCALES) {
      assert.equal(normalizeLocale(code), code);
      assert.equal(normalizeLocale(`  ${code}  `), code);
    }
    assert.equal(normalizeLocale(null), "en");
    assert.equal(normalizeLocale(undefined), "en");
    assert.equal(normalizeLocale(""), "en");
    assert.equal(normalizeLocale("zh"), "en");
    assert.equal(normalizeLocale("pt-BR"), "en");
    assert.equal(normalizeLocale("it"), "en");
    assert.equal(normalizeLocale(42), "en");

    // Dynamic registry validation: adding entries to a custom supported list enables them automatically
    const extendedList = [
      ...SUPPORTED_LOCALES,
      { code: "pt-BR", endonym: "Português (Brasil)" },
      { code: "it", endonym: "Italiano" },
    ];
    assert.equal(normalizeLocale("pt-BR", extendedList), "pt-BR");
    assert.equal(normalizeLocale("  it  ", extendedList), "it");
    assert.equal(normalizeLocale("fr", new Set(["en", "fr", "de"])), "fr");
    assert.equal(normalizeLocale("es", new Set(["en", "fr", "de"])), "en");

    const i18nSrc = fs.readFileSync(path.join(arborDir, "mods", "arbor-sidebar", "core", "i18n.js"), "utf8");
    assert.equal(i18nSrc.includes('=== "zh-CN"'), false, "normalizeLocale must derive valid codes from SUPPORTED_LOCALES rather than hardcoding zh-CN");
  });

  it("translates en and zh-CN keys, interpolates {param} tokens, and falls back safely to en without throwing", () => {
    assert.equal(t("en", "settings.title"), "Arbor Settings");
    assert.equal(t("zh-CN", "settings.title"), "Arbor 设置");
    assert.equal(t("en", "settings.tab.general"), "General");
    assert.equal(t("zh-CN", "settings.tab.general"), "常规");
    assert.equal(t("en", "settings.tab.bars"), "Bars & Detectors");
    assert.equal(t("zh-CN", "settings.tab.bars"), "状态栏与探测器");
    assert.equal(t("en", "settings.tab.shortcuts"), "Shortcuts");
    assert.equal(t("zh-CN", "settings.tab.shortcuts"), "快捷键");

    assert.equal(
      t("en", "settings.section.archivedWorkspaces", { count: 3 }),
      "ARCHIVED WORKSPACES (3)",
    );
    assert.equal(
      t("zh-CN", "settings.section.archivedWorkspaces", { count: 3 }),
      "已归档工作区 (3)",
    );

    // Unknown locale falls back to canonical en
    assert.equal(t("de-DE", "settings.title"), "Arbor Settings");

    // Missing key returns the key safely without throwing
    assert.equal(t("zh-CN", "nonexistent.translation.key"), "nonexistent.translation.key");

    // Bound translator helper supports direct invocation, .t(), .count(), .relativeAge(), and .locale
    const zh = createTranslator("zh-CN");
    assert.equal(zh.locale, "zh-CN");
    assert.equal(zh("settings.archived.unarchive"), "取消归档");
    assert.equal(zh.t("settings.archived.forget"), "移除记录");

    // Missing key in a non-en catalog falls back to canonical en catalog
    const enCatalog = getLocaleCatalog("en");
    assert.equal(enCatalog["settings.title"], "Arbor Settings");
    const partialCatalogs = {
      en: { "demo.onlyEn": "Hello {name}" },
      "zh-CN": {},
    };
    assert.equal(t("zh-CN", "demo.onlyEn", { name: "Arbor" }, partialCatalogs), "Hello Arbor");
    const partialZh = createTranslator("zh-CN", { catalogs: partialCatalogs });
    assert.equal(partialZh("demo.onlyEn", { name: "Canopy" }), "Hello Canopy");
  });

  it("formats conversational relative ages across en and zh-CN without Intl.RelativeTimeFormat", () => {
    const MIN = 60_000;
    const HOUR = 60 * MIN;
    const DAY = 24 * HOUR;

    assert.equal(formatRelativeAge("en", 0), "just now");
    assert.equal(formatRelativeAge("zh-CN", 0), "刚刚");
    assert.equal(formatRelativeAge("en", 45_000), "just now");
    assert.equal(formatRelativeAge("zh-CN", 45_000), "刚刚");
    assert.equal(formatRelativeAge("en", -500), "just now");
    assert.equal(formatRelativeAge("zh-CN", -500), "刚刚");

    assert.equal(formatRelativeAge("en", 2 * MIN), "2m ago");
    assert.equal(formatRelativeAge("zh-CN", 2 * MIN), "2 分钟前");

    assert.equal(formatRelativeAge("en", 3 * HOUR), "3h ago");
    assert.equal(formatRelativeAge("zh-CN", 3 * HOUR), "3 小时前");

    assert.equal(formatRelativeAge("en", 5 * DAY), "5d ago");
    assert.equal(formatRelativeAge("zh-CN", 5 * DAY), "5 天前");

    assert.equal(formatRelativeAge("en", null), "");
    assert.equal(formatRelativeAge("zh-CN", Number.NaN), "");

    const zh = createTranslator("zh-CN");
    assert.equal(zh.relativeAge(12 * MIN), "12 分钟前");
  });

  it("formats locale-aware pluralized counts without Intl.PluralRules", () => {
    assert.equal(formatCount("en", "canopy.preview.agentsCount", 1), "1 agent");
    assert.equal(formatCount("en", "canopy.preview.agentsCount", 4), "4 agents");
    assert.equal(formatCount("zh-CN", "canopy.preview.agentsCount", 1), "1 个 Agent");
    assert.equal(formatCount("zh-CN", "canopy.preview.agentsCount", 4), "4 个 Agent");

    assert.equal(formatCount("en", "canopy.preview.needsYouCount", 1), "1 needs you");
    assert.equal(formatCount("en", "canopy.preview.needsYouCount", 3), "3 needs you");
    assert.equal(formatCount("zh-CN", "canopy.preview.needsYouCount", 3), "3 待处理");

    const en = createTranslator("en");
    assert.equal(en.count("canopy.preview.needsYouCount", 1), "1 needs you");
    const zh = createTranslator("zh-CN");
    assert.equal(zh.count("canopy.preview.needsYouCount", 1), "1 待处理");

    // Pure locale plural category rules: French treats 0 and 1 as "one"; other LTR locales use 1 only
    assert.equal(selectPluralCategory("fr", 0), "one");
    assert.equal(selectPluralCategory("fr", 1), "one");
    assert.equal(selectPluralCategory("fr", 2), "other");
    assert.equal(selectPluralCategory("fr", -1), "other");
    assert.equal(selectPluralCategory("fr", Number.NaN), "one");
    assert.equal(selectPluralCategory("en", 0), "other");
    assert.equal(selectPluralCategory("en", 1), "one");
    assert.equal(selectPluralCategory("en", 2), "other");
    assert.equal(selectPluralCategory("de", 0), "other");
    assert.equal(selectPluralCategory("de", 1), "one");
    assert.equal(selectPluralCategory("es", 0), "other");
    assert.equal(selectPluralCategory("es", 1), "one");
    assert.equal(selectPluralCategory("zh-CN", 0), "other");
    assert.equal(selectPluralCategory("zh-CN", 1), "one");

    const frCatalogs = {
      en: { "demo.agents.one": "{count} agent", "demo.agents.other": "{count} agents" },
      fr: { "demo.agents.one": "{count} agent", "demo.agents.other": "{count} agents" },
    };
    assert.equal(formatCount("fr", "demo.agents", 0, null, frCatalogs), "0 agent");
    assert.equal(formatCount("fr", "demo.agents", 1, null, frCatalogs), "1 agent");
    assert.equal(formatCount("fr", "demo.agents", 2, null, frCatalogs), "2 agents");
    assert.equal(formatCount("en", "demo.agents", 0, null, frCatalogs), "0 agents");
  });

  it("reads warm locale synchronously from shared('herdr-works.arbor.settings') across host forms", () => {
    const hostWithZh = { shared: (k) => (k === "herdr-works.arbor.settings" ? { locale: "zh-CN" } : null) };
    const hostWithJa = { shared: (k) => (k === "herdr-works.arbor.settings" ? { locale: "ja" } : null) };
    const hostWithUnknown = { shared: () => ({ locale: "pt-BR" }) };
    const hostEmpty = { shared: () => undefined };

    assert.equal(readSharedLocale(hostWithZh), "zh-CN");
    assert.equal(readSharedLocale(hostWithJa), "ja");
    assert.equal(readSharedLocale(hostWithUnknown), "en");
    assert.equal(readSharedLocale(hostEmpty), "en");
    assert.equal(readSharedLocale((k) => (k === "herdr-works.arbor.settings" ? { locale: "zh-CN" } : null)), "zh-CN");
    assert.equal(readSharedLocale({ locale: "de" }), "de");
    assert.equal(readSharedLocale(null), "en");
  });
});

describe("Arbor locale catalog parity & 5-mod byte-for-byte mirror contract", () => {
  it("enforces 100% identical key sets, non-empty strings, and matching {placeholder} sets across all 8 built-in locales", () => {
    const enCatalog = LOCALE_CATALOGS.en;
    const enKeys = Object.keys(enCatalog).sort();
    assert.ok(enKeys.length > 0, "en catalog must not be empty");

    for (const { code } of SUPPORTED_LOCALES) {
      const catalog = LOCALE_CATALOGS[code];
      assert.ok(catalog, `missing LOCALE_CATALOGS entry for ${code}`);
      assert.deepEqual(Object.keys(catalog).sort(), enKeys, `${code} and en catalogs must have identical key sets`);
      for (const key of enKeys) {
        assert.equal(typeof catalog[key], "string", `${code}[${key}] must be a string`);
        assert.ok(catalog[key].trim().length > 0, `${code}[${key}] must be non-empty`);
        assert.deepEqual(
          extractPlaceholders(catalog[key]),
          extractPlaceholders(enCatalog[key]),
          `${code} placeholder mismatch for key "${key}"`,
        );
      }
    }
  });

  it("keeps core/i18n.js and all 8 core/locales/*.js files byte-for-byte identical across all 5 mods", () => {
    const mirroredFiles = [
      ["core", "i18n.js"],
      ["core", "locales", "en.js"],
      ["core", "locales", "zh-CN.js"],
      ["core", "locales", "zh-TW.js"],
      ["core", "locales", "ja.js"],
      ["core", "locales", "ko.js"],
      ["core", "locales", "es.js"],
      ["core", "locales", "fr.js"],
      ["core", "locales", "de.js"],
    ];
    for (const rel of mirroredFiles) {
      const canonical = fs.readFileSync(path.join(arborDir, "mods", "arbor-sidebar", ...rel), "utf8");
      assert.ok(canonical.length > 0, `canonical ${rel.join("/")} must exist`);
      assert.equal(/\bIntl\.(?:PluralRules|RelativeTimeFormat)\b/.test(canonical), false, `${rel.join("/")} must not rely on Intl.PluralRules or Intl.RelativeTimeFormat`);
      for (const mod of ALL_MODS.slice(1)) {
        const copy = fs.readFileSync(path.join(arborDir, "mods", mod, ...rel), "utf8");
        assert.equal(copy, canonical, `${mod}/${rel.join("/")} must be byte-for-byte identical to arbor-sidebar/${rel.join("/")}`);
      }
    }
  });
});

function makeSettingsHarness(initialFiles = {}, initialShared = {}) {
  const files = new Map(Object.entries(initialFiles));
  const sharedMap = new Map(Object.entries(initialShared));
  const writes = [];
  const execCalls = [];
  const host = {
    appHome: () => "/fake/herdr-home",
    home: () => "/Users/alice",
    async mkdir() {},
    async readTextFile(p) {
      return files.has(p) ? files.get(p) : null;
    },
    async writeTextFile(p, text, expected) {
      writes.push({ path: p, text, expected });
      const current = files.has(p) ? files.get(p) : null;
      if (current !== expected) throw new Error(`CAS mismatch for ${p}`);
      files.set(p, text);
      return null;
    },
    async exec(cmd, args, opts) {
      execCalls.push({ cmd, args, opts });
      return { code: 0, stdout: "", stderr: "" };
    },
    run() {},
    setAgentOrder() {},
    shared: (k) => sharedMap.get(k),
    setShared: (k, v) => sharedMap.set(k, v),
    readStorage: () => undefined,
    writeStorage() {},
  };
  return { host, files, sharedMap, writes, execCalls };
}

describe("Arbor client-local locale persistence, warm frame-1 hydration & Host Sidecar isolation", () => {
  it("normalizes missing or unknown locale to en without spawning external commands", () => {
    assert.equal(DEFAULT_ARBOR_SETTINGS.locale, "en");
    assert.equal(normalizeSettings(null).locale, "en");
    assert.equal(normalizeSettings({}).locale, "en");
    assert.equal(normalizeSettings({ locale: "pt-BR" }).locale, "en");
    assert.equal(normalizeSettings({ locale: "ja" }).locale, "ja");
    assert.equal(normalizeSettings({ locale: "zh-CN" }).locale, "zh-CN");
    assert.equal(normalizeSettings({ locale: "de" }).locale, "de");
  });

  it("persists locale to client-local settings.json, broadcasts herdr-works.arbor.settings, hydrates synchronously on frame 1, and never writes Host Sidecars", async () => {
    const settingsPath = `/fake/herdr-home/${ARBOR_DATA_SUBDIR}/settings.json`;
    const harness = makeSettingsHarness();
    const ctrl = createArborController(harness.host);
    await ctrl.loadPersistence();

    assert.equal(ctrl.registry.getSettings().locale, "en");
    assert.equal(harness.execCalls.length, 0);

    // Switch locale to zh-CN
    const updated = ctrl.registry.updateSettings({ locale: "zh-CN" });
    assert.equal(updated.locale, "zh-CN");
    assert.equal(harness.sharedMap.get(SHARED_KEYS.SETTINGS).locale, "zh-CN");
    assert.equal(readSharedLocale(harness.host), "zh-CN");

    await ctrl.flushPersistence();

    // Persisted strictly to client-local settings.json with zero exec calls and zero Host Sidecar writes
    const persisted = JSON.parse(harness.files.get(settingsPath));
    assert.equal(persisted.locale, "zh-CN");
    assert.equal(harness.execCalls.length, 0);
    assert.equal(
      harness.writes.some((w) => w.path.includes("herdr-works-arbor.json")),
      false,
      "locale must never be written to Host Sidecar herdr-works-arbor.json",
    );

    // Warm frame-1 hydration: a fresh controller or sibling mod reads zh-CN synchronously BEFORE loadPersistence()
    const warmHarness = makeSettingsHarness(
      Object.fromEntries(harness.files.entries()),
      { [SHARED_KEYS.SETTINGS]: harness.sharedMap.get(SHARED_KEYS.SETTINGS) },
    );
    const warmCtrl = createArborController(warmHarness.host);
    assert.equal(warmCtrl.registry.getSettings().locale, "zh-CN");
    assert.equal(readSharedLocale(warmHarness.host), "zh-CN");

    // Cold restart hydration: fresh shared state loads zh-CN from settings.json and broadcasts it
    const coldHarness = makeSettingsHarness(Object.fromEntries(harness.files.entries()));
    const coldCtrl = createArborController(coldHarness.host);
    assert.equal(coldCtrl.registry.getSettings().locale, "en");
    await coldCtrl.loadPersistence();
    assert.equal(coldCtrl.registry.getSettings().locale, "zh-CN");
    assert.equal(coldHarness.sharedMap.get(SHARED_KEYS.SETTINGS).locale, "zh-CN");

    // Pre-load mutation safety: changing locale before loadPersistence() resolves must not be clobbered by disk load
    const raceHarness = makeSettingsHarness({
      [settingsPath]: `${JSON.stringify({ ...DEFAULT_ARBOR_SETTINGS, locale: "en" }, null, 2)}\n`,
    });
    const raceCtrl = createArborController(raceHarness.host);
    raceCtrl.registry.updateSettings({ locale: "zh-CN" });
    await raceCtrl.loadPersistence();
    assert.equal(raceCtrl.registry.getSettings().locale, "zh-CN");
    await raceCtrl.flushPersistence();
    assert.equal(JSON.parse(raceHarness.files.get(settingsPath)).locale, "zh-CN");
  });
});

describe("Canopy composer localization (en / zh-CN)", () => {
  it("localizes all Canopy chip metadata, zone checklists, and miniature preview strips while keeping acronyms & proper nouns invariant", () => {
    // Default locale remains en
    assert.equal(getChipMeta("pane.identity").label, "Program & Title");
    assert.equal(getChipMeta("global.host").sample, "This computer");

    // zh-CN localizes labels & natural phrases while preserving proper nouns and compact telemetry acronyms
    assert.equal(getChipMeta("pane.identity", "zh-CN").label, "程序与标题");
    assert.equal(getChipMeta("pane.identity", "zh-CN").sample, "Claude Code · 实现 PKCE");
    assert.equal(getChipMeta("pane.branch", "zh-CN").label, "Git 分支");
    assert.equal(getChipMeta("pane.context", "zh-CN").label, "上下文用量");
    assert.equal(getChipMeta("pane.context", "zh-CN").shortSample, "ctx 62%");
    assert.equal(getChipMeta("pane.turn_time", "zh-CN").shortSample, "t9 · 4m12s");
    assert.equal(getChipMeta("pane.status", "zh-CN").sample, "运行中");
    assert.equal(getChipMeta("global.host", "zh-CN").label, "主机");
    assert.equal(getChipMeta("global.host", "zh-CN").shortSample, "本机");
    assert.equal(getChipMeta("global.cpu_ram", "zh-CN").label, "主机 CPU 与内存");
    assert.equal(getChipMeta("global.cpu_ram", "zh-CN").shortSample, "CPU 18% · 14.2/32G");
    assert.equal(getChipMeta("global.agents", "zh-CN").shortSample, "4 个 Agent · 1 待处理");
    assert.equal(getChipMeta("global.palette", "zh-CN").shortSample, "⌘P 命令");

    // Eligible chips, zone checklists, and preview strips thread locale cleanly
    const zhPaneChips = getEligibleChipsForBar("paneHeader", "zh-CN");
    assert.equal(zhPaneChips.find((c) => c.id === "pane.folder").label, "工作目录");

    const zhChecklist = buildZoneChecklist(DEFAULT_CANOPY_SETTINGS, "statusBar", null, "zh-CN");
    assert.equal(zhChecklist.left.find((r) => r.id === "global.host").label, "主机");
    assert.equal(zhChecklist.right.find((r) => r.id === "global.agents").label, "全局 Agent 汇总");

    const zhStatusPreview = buildCanopyPreviewStrip(DEFAULT_CANOPY_SETTINGS, "statusBar", "zh-CN");
    assert.equal(zhStatusPreview.left.find((c) => c.id === "global.host").text, "本机");
    assert.equal(zhStatusPreview.right.find((c) => c.id === "global.palette").text, "⌘P 命令");
  });
});

describe("Arbor Settings view localization & static translation key-reference contract", () => {
  it("verifies every translation key referenced in Settings views and core i18n/composer modules exists in en", () => {
    const sidebarDir = path.join(arborDir, "mods", "arbor-sidebar");
    const filesToScan = [
      path.join(sidebarDir, "settings-dialog.js"),
      path.join(sidebarDir, "settings-canopy.js"),
      path.join(sidebarDir, "settings-shortcuts.js"),
      path.join(sidebarDir, "settings-notifications.js"),
      path.join(sidebarDir, "core", "canopy-composer.js"),
      path.join(sidebarDir, "core", "notifications-status.js"),
      path.join(sidebarDir, "core", "i18n.js"),
    ];
    const enKeys = new Set(Object.keys(LOCALE_CATALOGS.en));
    const missing = [];
    let checked = 0;

    for (const file of filesToScan) {
      const src = fs.readFileSync(file, "utf8");
      // Direct translator invocations: tr("key"), tr.t("key"), t(locale, "key")
      for (const m of src.matchAll(/\b(?:tr(?:\.t)?\s*\(\s*|t\s*\([^,]+,\s*)["']([a-z][a-z0-9_.-]+)["']/g)) {
        checked += 1;
        if (!enKeys.has(m[1])) {
          missing.push(`${path.relative(arborDir, file)}: ${m[1]}`);
        }
      }
      // Pluralized count invocations: tr.count("baseKey", n), formatCount(locale, "baseKey", n)
      for (const m of src.matchAll(/\b(?:tr\.count\s*\(\s*|formatCount\s*\([^,]+,\s*)["']([a-z][a-z0-9_.-]+)["']/g)) {
        checked += 1;
        if (!enKeys.has(`${m[1]}.one`) || !enKeys.has(`${m[1]}.other`)) {
          missing.push(`${path.relative(arborDir, file)}: ${m[1]}.one/.other`);
        }
      }
      // Explicit catalog key strings in CHIP_I18N_KEYS ("canopy.chip.*")
      for (const m of src.matchAll(/["'](canopy\.chip\.[a-z0-9_.-]+)["']/g)) {
        checked += 1;
        if (!enKeys.has(m[1])) {
          missing.push(`${path.relative(arborDir, file)}: ${m[1]}`);
        }
      }
    }

    assert.ok(checked >= 45, `expected >= 45 localized key references, found ${checked}`);
    assert.deepEqual(missing, [], `missing translation keys:\n${missing.join("\n")}`);
  });

  it("localizes settings-dialog.js and settings-canopy.js with top General Language Select dropdown and <= 800 line caps", () => {
    const sidebarDir = path.join(arborDir, "mods", "arbor-sidebar");
    const dialogSrc = fs.readFileSync(path.join(sidebarDir, "settings-dialog.js"), "utf8");
    const canopySrc = fs.readFileSync(path.join(sidebarDir, "settings-canopy.js"), "utf8");
    const notifSrc = fs.readFileSync(path.join(sidebarDir, "settings-notifications.js"), "utf8");

    assert.equal(dialogSrc.split("\n").length <= 800, true, "settings-dialog.js must stay <= 800 lines");
    assert.equal(canopySrc.split("\n").length <= 800, true, "settings-canopy.js must stay <= 800 lines");
    assert.equal(notifSrc.split("\n").length <= 800, true, "settings-notifications.js must stay <= 800 lines");

    // General tab places Language card first with scalable Select dropdown driven by SUPPORTED_LOCALES
    assert.match(dialogSrc, /SUPPORTED_LOCALES/);
    assert.match(dialogSrc, /\.endonym/);
    assert.match(dialogSrc, /arbor-setting-language-trigger/);
    assert.match(dialogSrc, /arbor-setting-language-\$\{opt\.code\}/);
    assert.equal(
      dialogSrc.includes("arbor-setting-locale-"),
      false,
      "settings-dialog.js must use the Select dropdown IDs instead of horizontal locale pills",
    );
    assert.match(dialogSrc, /overflow_y_scrollbar/);
    assert.match(dialogSrc, /chevron-down\.svg/);
    assert.match(dialogSrc, /check\.svg/);
    assert.match(dialogSrc, /updateSettings\(\{\s*locale:/);
    assert.match(dialogSrc, /settings\.tab\.general/);
    assert.match(dialogSrc, /settings\.tab\.bars/);
    assert.match(dialogSrc, /settings\.tab\.shortcuts/);
    assert.ok(
      dialogSrc.indexOf("settings.section.language") > 0 &&
        dialogSrc.indexOf("settings.section.language") < dialogSrc.indexOf("settings.section.workspaces"),
      "LANGUAGE card must appear before WORKSPACES in the General tab",
    );

    // No pre-i18n hardcoded English literals remain in either Settings view
    for (const forbidden of [
      '"Workspace & Dock"',
      '"Arbor Settings"',
      '"Show Inbox"',
      '"Show Dormant Workspaces"',
      '"Default Primary Coding Agent"',
      '"Focus Dock layout"',
      '"Single row"',
      '"Multi-row"',
      '"Unarchive"',
      '"Forget"',
    ]) {
      assert.equal(dialogSrc.includes(forbidden), false, `settings-dialog.js still hardcodes ${forbidden}`);
    }
    for (const forbidden of [
      '"PANE HEADER"',
      '"STATUS BAR"',
      '"SYSTEM INTEGRATION"',
      '"On Hover"',
      '"4 agents"',
      '"1 needs you"',
      '"No Telemetry Chips enabled"',
      '"Reset Canopy Defaults"',
      '"Show blocked Session count on macOS Dock badge"',
      '"Show active Workspace in OS window title"',
    ]) {
      assert.equal(canopySrc.includes(forbidden), false, `settings-canopy.js still hardcodes ${forbidden}`);
    }
    for (const forbidden of [
      '"NOTIFICATIONS"',
      '"System Notifications"',
      '"Test"',
      '"Sending…"',
      '"Sent"',
      '"Failed"',
      '"Unsupported on this OS"',
    ]) {
      assert.equal(
        notifSrc.includes(forbidden),
        false,
        `settings-notifications.js still hardcodes ${forbidden}`,
      );
    }
  });
});
