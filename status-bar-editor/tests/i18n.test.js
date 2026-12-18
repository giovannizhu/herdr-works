import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  DEFAULT_LOCALE,
  LOCALE_CATALOGS,
  SUPPORTED_LOCALES,
  createTranslator,
  localizeMessage,
  msg,
  readSharedLocale,
} from "../mods/status-bar-editor/core/i18n.js";
import { SEGMENT_CATALOG, SEGMENT_CATEGORIES } from "../mods/status-bar-editor/core/capabilities.js";
import { CODEX_ITEM_CATEGORIES, CODEX_STATUS_LINE_ITEMS } from "../mods/status-bar-editor/core/codex-items.js";
import { PRESETS, SPLIT_DIVIDERS } from "../mods/status-bar-editor/core/schema.js";
import { getMockScenariosForTarget } from "../mods/status-bar-editor/core/mocks.js";
import {
  ADOPTION_STATES,
  codexCategoryKey,
  segmentCategoryKey,
} from "../mods/status-bar-editor/core/ui-text.js";
import { APPLY_FILE_ACTIONS } from "../mods/status-bar-editor/core/apply-transaction.js";
import { projectSettingsEntryState } from "../mods/status-bar-editor/core/settings-entry.js";

const MOD_DIR = fileURLToPath(new URL("../mods/status-bar-editor/", import.meta.url));
const EN = LOCALE_CATALOGS.en;
const placeholders = (template) => [...template.matchAll(/\{([a-zA-Z0-9_]+)\}/g)].map((m) => m[1]).sort();
const categoryId = (category) => (typeof category === "string" ? category : category?.id ?? category?.label);

function sourceFiles(dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = `${dir}${entry.name}`;
    if (entry.isDirectory()) {
      if (entry.name !== "locales") out.push(...sourceFiles(`${path}/`));
    } else if (entry.name.endsWith(".js")) {
      out.push(path);
    }
  }
  return out;
}

test("every built-in catalog mirrors en keys, placeholders, and plural pairs", () => {
  assert.deepEqual(
    SUPPORTED_LOCALES.map((entry) => entry.code).sort(),
    Object.keys(LOCALE_CATALOGS).sort(),
  );
  assert.equal(SUPPORTED_LOCALES.length, 8);
  const enKeys = Object.keys(EN).sort();
  for (const [code, catalog] of Object.entries(LOCALE_CATALOGS)) {
    assert.ok(Object.isFrozen(catalog), `${code} catalog is frozen`);
    assert.deepEqual(Object.keys(catalog).sort(), enKeys, `${code} keys match en`);
    for (const key of enKeys) {
      assert.equal(typeof catalog[key], "string", `${code}:${key} is a string`);
      assert.ok(catalog[key].trim().length > 0, `${code}:${key} is not empty`);
      assert.deepEqual(placeholders(catalog[key]), placeholders(EN[key]), `${code}:${key} placeholders`);
    }
  }
  for (const key of enKeys) {
    if (key.endsWith(".one")) assert.ok(`${key.slice(0, -4)}.other` in EN, `${key} has .other`);
  }
});

test("every literal key the mod references exists in the en catalog", () => {
  const referenced = new Set();
  for (const file of sourceFiles(MOD_DIR)) {
    const src = readFileSync(file, "utf8");
    for (const m of src.matchAll(/\b(?:tr|msg)\(\s*"([a-zA-Z0-9_.-]+)"/g)) referenced.add(m[1]);
    for (const m of src.matchAll(/\btr\.count\(\s*"([a-zA-Z0-9_.-]+)"/g)) {
      referenced.add(`${m[1]}.one`);
      referenced.add(`${m[1]}.other`);
    }
  }
  assert.ok(referenced.size > 300, `scan found ${referenced.size} keys`);
  for (const key of referenced) assert.ok(key in EN, `missing en key: ${key}`);
});

test("every dynamically built key resolves for the catalog data it covers", () => {
  const expected = [];
  for (const def of SEGMENT_CATALOG) {
    for (const field of ["label", "short", "description"]) expected.push(`segment.${def.type}.${field}`);
    expected.push(segmentCategoryKey(def.category));
  }
  for (const category of SEGMENT_CATEGORIES) expected.push(segmentCategoryKey(categoryId(category)));
  for (const item of CODEX_STATUS_LINE_ITEMS) {
    expected.push(`codexItem.${item.id}.label`, `codexItem.${item.id}.description`);
    expected.push(codexCategoryKey(item.category));
  }
  for (const category of CODEX_ITEM_CATEGORIES) expected.push(codexCategoryKey(categoryId(category)));
  for (const preset of PRESETS) expected.push(`preset.${preset.id}.label`, `preset.${preset.id}.description`);
  for (const scenario of [...getMockScenariosForTarget("claude"), ...getMockScenariosForTarget("antigravity")]) {
    expected.push(`scenario.${scenario.id}.label`, `scenario.${scenario.id}.short`);
  }
  for (const state of ADOPTION_STATES) {
    expected.push(`adoption.state.${state}`, `adoption.describe.${state}`, `settingsEntry.badge.${state}`);
  }
  expected.push("settingsEntry.badge.checking");
  for (const action of APPLY_FILE_ACTIONS) expected.push(`apply.action.${action}`);
  for (const action of [
    "perform",
    "applySnapshot",
    "openApply",
    "resetTarget",
    "restoreAllOriginals",
    "restoreOriginal",
    "undoLastApply",
  ]) {
    expected.push(`machineAction.${action}`);
  }
  for (const state of ["local", "connected", "connecting", "needsLogin", "unreachable"]) {
    expected.push(`machine.state.${state}`);
  }
  for (const divider of SPLIT_DIVIDERS) expected.push(`divider.${divider}`);
  for (const key of expected) assert.ok(key in EN, `missing en key: ${key}`);
});

test("locale follows Arbor's shared Display Language and falls back to en", () => {
  assert.equal(readSharedLocale(null), DEFAULT_LOCALE);
  assert.equal(readSharedLocale({ shared: () => ({ locale: "ja" }) }), "ja");
  assert.equal(readSharedLocale({ shared: () => ({ locale: "pt-BR" }) }), "en");
  assert.equal(
    readSharedLocale({
      shared: () => {
        throw new Error("no shared store");
      },
    }),
    "en",
  );
});

test("product names stay untranslated in every locale", () => {
  for (const [code, catalog] of Object.entries(LOCALE_CATALOGS)) {
    assert.equal(catalog["app.title"], "Status Bar Editor", `${code}:app.title`);
    assert.equal(catalog["common.esc"], "Esc", `${code}:common.esc`);
  }
});

test("nested descriptors render in the active locale and raw reasons pass through", () => {
  const err = msg("error.cannotAction", { action: msg("machineAction.applySnapshot"), reason: "ssh: timeout" });
  assert.equal(localizeMessage("en", err), "Cannot apply Snapshot: ssh: timeout");
  assert.match(localizeMessage("ja", err), /ssh: timeout/);
  assert.notEqual(localizeMessage("ja", err), localizeMessage("en", err));
  assert.equal(localizeMessage("de", "raw stderr"), "raw stderr");
  const fr = createTranslator("fr");
  assert.equal(fr.count("snapshots.summary.rows", 0), "0 ligne");
  assert.equal(fr.count("snapshots.summary.rows", 2), "2 lignes");
});

test("settings entry projection switches language with the translator", () => {
  const input = {
    hydrated: true,
    inspections: { claude: { adoptionState: "managed" } },
    snapshots: [],
  };
  const en = projectSettingsEntryState(input);
  const zh = projectSettingsEntryState({ ...input, tr: createTranslator("zh-CN") });
  assert.equal(en.host.label, "This computer");
  assert.notEqual(zh.host.label, en.host.label);
  assert.notEqual(zh.snapshots.label, en.snapshots.label);
  assert.notEqual(zh.summary, en.summary);
  assert.ok(!JSON.stringify(zh).includes("[object Object]"));
});
