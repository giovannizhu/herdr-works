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
  normalizeLocale,
  readSharedLocale,
} from "../mods/translate/core/i18n.js";
import { errorMessage, errorText } from "../mods/translate/core/error-text.js";
import { project } from "../mods/translate/core/loupe-engine.js";
import { LANGUAGES } from "../mods/translate/core/settings.js";
import { checkChord, editKeysText } from "../mods/translate/core/shortcut.js";
import { terminalSnapshot } from "./fixtures.js";

const MOD_DIR = fileURLToPath(new URL("../mods/translate/", import.meta.url));
const I18N_PATH = fileURLToPath(new URL("../mods/translate/core/i18n.js", import.meta.url));
const STATUS_BAR_I18N_PATH = fileURLToPath(new URL("../../status-bar-editor/mods/status-bar-editor/core/i18n.js", import.meta.url));
const AGY_RESUME_I18N_PATH = fileURLToPath(new URL("../../agy-auto-resume/mods/agy-auto-resume/core/i18n.js", import.meta.url));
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

function collectReferencedKeys() {
  const referenced = new Set();
  for (const file of sourceFiles(MOD_DIR)) {
    const src = readFileSync(file, "utf8");
    for (const m of src.matchAll(/\b(?:tr|initialTr|msg)\(\s*"([a-zA-Z0-9_.-]+)"/g)) referenced.add(m[1]);
    for (const m of src.matchAll(/\btr\.count\(\s*"([a-zA-Z0-9_.-]+)"/g)) {
      referenced.add(`${m[1]}.one`);
      referenced.add(`${m[1]}.other`);
    }
    for (const m of src.matchAll(/\brefuse\(\s*"([a-zA-Z0-9_.-]+)"/g)) referenced.add(m[1]);
    for (const m of src.matchAll(/\blabelKey:\s*"([a-zA-Z0-9_.-]+)"/g)) referenced.add(m[1]);
  }
  for (const language of LANGUAGES) referenced.add(`language.${language.code}`);
  for (const key of ["error.setup", "error.auth", "error.authV3", "error.quota", "error.offline", "error.adcExpired", "error.unknown"]) {
    referenced.add(key);
  }
  for (const key of ["quiet.notTerminal", "quiet.noView", "quiet.empty"]) referenced.add(key);
  return referenced;
}

test("core/i18n.js is byte-identical to sibling companion mods", () => {
  const own = readFileSync(I18N_PATH);
  assert.deepEqual(own, readFileSync(STATUS_BAR_I18N_PATH), "matches status-bar-editor core/i18n.js");
  assert.deepEqual(own, readFileSync(AGY_RESUME_I18N_PATH), "matches agy-auto-resume core/i18n.js");
});

test("every built-in catalog mirrors en keys, placeholders, and plural pairs", () => {
  assert.deepEqual(
    SUPPORTED_LOCALES.map((entry) => entry.code).sort(),
    Object.keys(LOCALE_CATALOGS).sort(),
  );
  assert.equal(SUPPORTED_LOCALES.length, 8);
  const enKeysRaw = Object.keys(EN);
  const enKeys = [...enKeysRaw].sort();
  assert.deepEqual(enKeysRaw, enKeys, "en.js keys are alphabetically sorted");
  for (const [code, catalog] of Object.entries(LOCALE_CATALOGS)) {
    assert.ok(Object.isFrozen(catalog), `${code} catalog is frozen`);
    assert.deepEqual(Object.keys(catalog), enKeys, `${code} keys match en in alphabetical order`);
    for (const key of enKeys) {
      assert.equal(typeof catalog[key], "string", `${code}:${key} is a string`);
      assert.ok(catalog[key].trim().length > 0, `${code}:${key} is not empty`);
      assert.deepEqual(placeholders(catalog[key]), placeholders(EN[key]), `${code}:${key} placeholders`);
    }
  }
  for (const key of enKeys) {
    if (key.endsWith(".one")) assert.ok(`${key.slice(0, -4)}.other` in EN, `${key} has .other`);
    if (key.endsWith(".other")) assert.ok(`${key.slice(0, -6)}.one` in EN, `${key} has .one`);
  }
});

test("every referenced key exists in en and no orphan keys remain", () => {
  const referenced = collectReferencedKeys();
  assert.ok(referenced.size > 100, `scan found ${referenced.size} keys`);
  for (const key of referenced) assert.ok(key in EN, `missing en key: ${key}`);
  const orphans = Object.keys(EN).filter((key) => !referenced.has(key));
  assert.deepEqual(orphans, [], `orphan en keys: ${orphans.join(", ")}`);
});

test("locale follows Arbor's shared Display Language and falls back to en", () => {
  assert.equal(readSharedLocale(null), DEFAULT_LOCALE);
  assert.equal(readSharedLocale({ shared: () => ({ locale: "ja" }) }), "ja");
  assert.equal(readSharedLocale(() => ({ locale: "zh-TW" })), "zh-TW");
  assert.equal(readSharedLocale({ shared: () => null }), "en");
  assert.equal(readSharedLocale({ shared: () => ({ locale: "pt-BR" }) }), "en");
  assert.equal(
    readSharedLocale({
      shared: () => {
        throw new Error("no shared store");
      },
    }),
    "en",
  );
  assert.equal(normalizeLocale(" de "), "de");
});

test("core modules emit descriptors that localize at render time", () => {
  assert.deepEqual(errorMessage("auth", "v3"), msg("error.authV3"));
  assert.equal(errorText("auth", "v3", "en"), EN["error.authV3"]);

  const longText = Array.from({ length: 100 }, (_, i) => `Sentence ${String(i).padStart(3, "0")} of the long paragraph. `).join("");
  const longLines = [];
  for (let at = 0; at < longText.length; at += 120) longLines.push(longText.slice(at, at + 120));
  const foldedRows = longLines.map((line, i) => (i < longLines.length - 1 ? `${line}\\` : line));
  const foldedWork = project(terminalSnapshot({ lines: foldedRows })).work;
  const sendingFold = project(terminalSnapshot({ lines: foldedRows, sending: new Set([foldedWork[0].key]) })).slots[0].fold;
  assert.deepEqual(sendingFold.head.placeholder, msg("fold.translating"));
  assert.deepEqual(sendingFold.tail.placeholder, msg("fold.notTranslated"));
  assert.equal(localizeMessage("en", sendingFold.head.placeholder), EN["fold.translating"]);
  const erroredFold = project(terminalSnapshot({ lines: foldedRows, sending: new Set([foldedWork[0].key]), error: "auth" })).slots[0].fold;
  assert.equal(erroredFold.head.placeholder, null);

  const refused = checkChord("ctrl-c", "linux");
  assert.equal(refused.ok, false);
  assert.deepEqual(refused.reason, msg("shortcut.refuse.ctrl", { chord: "ctrl-c" }));
  assert.equal(localizeMessage("en", refused.reason), "ctrl-c is a control key programs in the terminal read.");

  const badJson = editKeysText("{", { add: ["cmd-shift-y"] });
  assert.deepEqual(badJson.error, msg("shortcut.error.notJson"));
  assert.match(localizeMessage("en", badJson.error), /keys\.json/);

  const quiet = project(terminalSnapshot({ rows: null })).quiet;
  assert.deepEqual(quiet.message, msg("quiet.noView"));
  assert.equal(localizeMessage("en", quiet.message), quiet.text);

  const scroll = { total: 1, offset: 0, len: 36, from_bottom: 0 };
  const focus = { space: "s1", tab: "tab1", pane: "p2", terminal: "t2" };
  const panes = [
    { pane: "p1", terminal: "t1", tab: "tab1", title: "claude", focused: false, scroll },
    { pane: "p2", terminal: "t2", tab: "tab1", title: "codex", focused: true, scroll },
  ];
  const hud = project(terminalSnapshot({ lines: ["hi"], focus, panes })).hud;
  assert.deepEqual(hud.labelMessage, msg("hud.pane", { index: 2, total: 2, name: "codex" }));
  assert.equal(localizeMessage("en", hud.labelMessage), hud.label);
});

test("every non-English locale translates representative UI keys", () => {
  const representativeKeys = [
    "settings.title",
    "settings.languages.title",
    "settings.shortcut.title",
    "settings.provider.title",
    "settings.terms.title",
    "settings.usage.title",
    "settings.behavior.title",
    "common.settings",
    "composer.send",
    "paused.label",
    "expandCard.title",
    "error.auth",
    "setup.title",
    "quiet.notTerminal",
    "hud.reply",
  ];
  for (const [code, catalog] of Object.entries(LOCALE_CATALOGS)) {
    if (code === "en") continue;
    for (const key of representativeKeys) {
      assert.notEqual(catalog[key], EN[key], `${code}:${key} is translated (differs from en)`);
    }
  }
});

test("verbatim product, key, and file tokens stay untranslated in every locale", () => {
  const verbatimChecks = [
    ["composer.hint", ["Tab", "⌘↵", "Esc"]],
    ["error.adcExpired", ["gcloud ADC", "gcloud auth application-default login"]],
    ["settings.behavior.reopen.hint", ["Herdr"]],
    ["settings.provider.import.hint", ["GOOGLE_TRANSLATE_API_KEY"]],
    ["settings.provider.project.present", ["x-goog-user-project"]],
    ["settings.provider.storageNote", ["secrets.json"]],
    ["settings.shortcut.footerNote", ["keys.json", "Herdr"]],
    ["setup.savedHintFull", ["data/herdr-works/translate/secrets.json"]],
    ["setup.savedHintShort", ["translate/secrets.json"]],
  ];
  for (const [code, catalog] of Object.entries(LOCALE_CATALOGS)) {
    for (const [key, tokens] of verbatimChecks) {
      for (const token of tokens) {
        assert.ok(catalog[key].includes(token), `${code}:${key} preserves verbatim token "${token}"`);
      }
    }
  }
});

test("nested shortcut confirmation descriptors localize cleanly in every locale", () => {
  const confirm = msg("settings.shortcut.confirm", {
    conflicts: [
      msg("settings.shortcut.conflict.everywhere", { keys: "cmd-shift-y", action: "pane.zoom" }),
      msg("settings.shortcut.conflict.inSection", { keys: "alt-shift-t", action: "tab.new", section: "terminal" }),
    ],
    chords: msg("settings.shortcut.chordJoin", { first: "cmd-shift-y", second: "alt-shift-t" }),
  });
  const enText = localizeMessage("en", confirm);
  assert.match(enText, /cmd-shift-y runs pane\.zoom \(everywhere\); alt-shift-t runs tab\.new \(in terminal\)/);
  assert.match(enText, /cmd-shift-y and alt-shift-t/);
  for (const code of Object.keys(LOCALE_CATALOGS)) {
    const rendered = localizeMessage(code, confirm);
    assert.ok(!rendered.includes("[object Object]"), `${code} has no unformatted object`);
    assert.ok(rendered.includes("cmd-shift-y") && rendered.includes("pane.zoom"), `${code} keeps chord and action`);
    if (code !== "en") assert.notEqual(rendered, enText, `${code} localizes nested shortcut confirm`);
  }
});

test("pluralization handles singular and plural counts including French 0/1 rule", () => {
  const en = createTranslator("en");
  assert.equal(en.count("usage.cache.count", 0, { formattedCount: "0", size: "0 KB" }), "0 translations cached · 0 KB");
  assert.equal(en.count("usage.cache.count", 1, { formattedCount: "1", size: "1 KB" }), "1 translation cached · 1 KB");
  assert.equal(en.count("usage.cache.count", 2, { formattedCount: "2", size: "2 KB" }), "2 translations cached · 2 KB");

  const fr = createTranslator("fr");
  assert.equal(fr.count("usage.cache.count", 0, { formattedCount: "0", size: "0 KB" }), "0 traduction en cache · 0 KB");
  assert.equal(fr.count("usage.cache.count", 1, { formattedCount: "1", size: "1 KB" }), "1 traduction en cache · 1 KB");
  assert.equal(fr.count("usage.cache.count", 2, { formattedCount: "2", size: "2 KB" }), "2 traductions en cache · 2 KB");

  const de = createTranslator("de");
  assert.equal(de.count("usage.cache.count", 0, { formattedCount: "0", size: "0 KB" }), "0 Übersetzungen im Cache · 0 KB");
  assert.equal(de.count("usage.cache.count", 1, { formattedCount: "1", size: "1 KB" }), "1 Übersetzung im Cache · 1 KB");
  assert.equal(de.count("usage.cache.count", 2, { formattedCount: "2", size: "2 KB" }), "2 Übersetzungen im Cache · 2 KB");

  const es = createTranslator("es");
  assert.equal(es.count("usage.cache.count", 0, { formattedCount: "0", size: "0 KB" }), "0 traducciones en caché · 0 KB");
  assert.equal(es.count("usage.cache.count", 1, { formattedCount: "1", size: "1 KB" }), "1 traducción en caché · 1 KB");
  assert.equal(es.count("usage.cache.count", 2, { formattedCount: "2", size: "2 KB" }), "2 traducciones en caché · 2 KB");
});
