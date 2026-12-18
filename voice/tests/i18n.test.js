import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  LOCALE_CATALOGS,
  SUPPORTED_LOCALES,
  createTranslator,
  localizeMessage,
  msg,
  readSharedLocale,
} from "../mods/voice/core/i18n.js";

// Voice settings draws the settings; the Capsule's copy of the catalog is mirrored (voice ADR 0005).
const MOD_DIRS = ["voice", "voice-settings"].map((mod) => fileURLToPath(new URL(`../mods/${mod}/`, import.meta.url)));
const EN = LOCALE_CATALOGS.en;
const placeholders = (template) => [...template.matchAll(/\{([a-zA-Z0-9_]+)\}/g)].map((m) => m[1]).sort();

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

test("every built-in catalog mirrors en keys and placeholders", () => {
  assert.deepEqual(SUPPORTED_LOCALES.map((entry) => entry.code).sort(), Object.keys(LOCALE_CATALOGS).sort());
  const enKeys = Object.keys(EN).sort();
  for (const [code, catalog] of Object.entries(LOCALE_CATALOGS)) {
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

test("every key Voice references exists in the en catalog", () => {
  const referenced = new Set();
  for (const file of MOD_DIRS.flatMap(sourceFiles)) {
    const src = readFileSync(file, "utf8");
    for (const m of src.matchAll(/\b(?:tr|msg|t)\(\s*"([a-zA-Z0-9_.]+)"/g)) referenced.add(m[1]);
    // Keys kept in lookup tables (a model's note, a setup step's label) are values of `id: "key"`.
    for (const m of src.matchAll(/:\s*"(settings\.[a-zA-Z0-9_.]+)"/g)) referenced.add(m[1]);
  }
  assert.ok(referenced.size > 20, `scan found ${referenced.size} keys`);
  for (const key of referenced) assert.ok(key in EN, `missing en key: ${key}`);
});

test("Voice settings follow Arbor's Display Language and stay English without Arbor", () => {
  assert.equal(readSharedLocale({ shared: () => null }), "en");
  assert.equal(readSharedLocale({ shared: () => ({ locale: "zh-TW" }) }), "zh-TW");
  const refusal = msg("settings.shortcut.taken", { chord: "⇧⌘D", action: "pane.split:down", section: "global" });
  assert.equal(localizeMessage("en", refusal), "⇧⌘D is already used by pane.split:down (global).");
  assert.equal(createTranslator("zh-CN").msg(refusal), "⇧⌘D 已被 pane.split:down（global）使用。");
});
