import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { LOCALE_CATALOGS, SUPPORTED_LOCALES } from "../mods/arbor-sidebar/core/i18n.js";
import { buildCollapsedToastPayload } from "../mods/arbor-toast/core/peek-window.js";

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

const CATALOG_NAMESPACES = [
  "common",
  "settings",
  "canopy",
  "switcher",
  "navigator",
  "toast",
  "peek",
  "dock",
  "drag",
  "pane",
  "telemetry",
  "status",
  "machine",
  "quota",
  "sidebar",
  "inbox",
  "todo",
  "rail",
  "menu",
  "history",
  "archive",
  "accountRestart",
];

function walkJsFiles(dir) {
  const results = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkJsFiles(full));
    } else if (entry.isFile() && entry.name.endsWith(".js")) {
      results.push(full);
    }
  }
  return results.sort();
}

function extractPlaceholders(template) {
  const tokens = new Set();
  for (const m of String(template).matchAll(/\{([a-zA-Z0-9_]+)\}/g)) {
    tokens.add(m[1]);
  }
  return [...tokens].sort();
}

function extractLiteralObjectKeys(objLiteral) {
  const keys = new Set();
  const inner = objLiteral.slice(1, -1);
  let depth = 0;
  let quote = null;
  let start = 0;
  const parts = [];
  for (let i = 0; i < inner.length; i += 1) {
    const ch = inner[i];
    if (quote) {
      if (ch === "\\" && i + 1 < inner.length) {
        i += 1;
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
    } else if (ch === "(" || ch === "[" || ch === "{") {
      depth += 1;
    } else if (ch === ")" || ch === "]" || ch === "}") {
      depth = Math.max(0, depth - 1);
    } else if (ch === "," && depth === 0) {
      parts.push(inner.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(inner.slice(start));
  for (const part of parts) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const m = /^([a-zA-Z0-9_]+)(?:\s*:|$)/.exec(trimmed);
    if (m) keys.add(m[1]);
  }
  return keys;
}

describe("Arbor whole-work static i18n coverage & integrity guard", () => {
  const expectedLocales = ["en", "zh-CN", "zh-TW", "ja", "ko", "es", "fr", "de"];
  const enCatalog = LOCALE_CATALOGS.en;
  const enKeys = new Set(Object.keys(enCatalog));
  const localeEntries = expectedLocales.map((code) => ({
    code,
    catalog: LOCALE_CATALOGS[code],
    keys: new Set(Object.keys(LOCALE_CATALOGS[code] ?? {})),
  }));

  it("scans every .js file across all 5 mods so every t/tr/formatCount key resolves in all 8 built-in locales with valid placeholders and zero orphan keys", () => {
    assert.deepEqual(
      SUPPORTED_LOCALES.map((entry) => entry.code),
      expectedLocales,
      "SUPPORTED_LOCALES must expose all 8 built-in locales in canonical order",
    );
    assert.deepEqual(
      Object.keys(LOCALE_CATALOGS),
      expectedLocales,
      "LOCALE_CATALOGS must wire all 8 built-in locales",
    );

    const allFiles = ALL_MODS.flatMap((mod) => walkJsFiles(path.join(modsDir, mod))).filter(
      (file) => !file.includes(`${path.sep}core${path.sep}locales${path.sep}`),
    );
    assert.ok(allFiles.length >= 40, `expected >= 40 JS files across 5 mods, found ${allFiles.length}`);

    const missingKeys = [];
    const placeholderErrors = [];
    const referencedKeys = new Set();
    let directCallsChecked = 0;
    let countCallsChecked = 0;

    const nsPattern = new RegExp(
      `["']((?:${CATALOG_NAMESPACES.join("|")})\\.[a-zA-Z0-9_.-]+)["']`,
      "g",
    );

    const hasKeyInAllLocales = (key) => localeEntries.every((entry) => entry.keys.has(key));

    for (const file of allFiles) {
      const rel = path.relative(arborDir, file);
      const src = fs.readFileSync(file, "utf8");

      // 1. Direct translator calls: tr("key"), tr.t("key"), translate("key")
      for (const m of src.matchAll(
        /\b(?:tr(?:\.t)?|translate)\s*\(\s*["']([a-z][a-zA-Z0-9_.-]+)["'](?:\s*,\s*(\{[^}]*\}))?\s*\)/g,
      )) {
        const key = m[1];
        const paramsObj = m[2] ?? null;
        directCallsChecked += 1;
        referencedKeys.add(key);
        if (!hasKeyInAllLocales(key)) {
          missingKeys.push(`${rel}: ${key}`);
          continue;
        }
        const expected = extractPlaceholders(enCatalog[key]);
        if (expected.length === 0 && paramsObj) {
          placeholderErrors.push(`${rel}: "${key}" takes no placeholders, received ${paramsObj}`);
        } else if (expected.length > 0 && !paramsObj) {
          placeholderErrors.push(`${rel}: "${key}" requires {${expected.join(", ")}} but received none`);
        } else if (expected.length > 0 && paramsObj) {
          const provided = extractLiteralObjectKeys(paramsObj);
          for (const token of expected) {
            if (!provided.has(token)) {
              placeholderErrors.push(`${rel}: "${key}" missing param "${token}" in ${paramsObj}`);
            }
          }
        }
      }

      // 2. Two-arg t(locale, "key", params?) calls
      for (const m of src.matchAll(
        /\bt\s*\(\s*[^,)]+,\s*["']([a-z][a-zA-Z0-9_.-]+)["'](?:\s*,\s*(\{[^}]*\}))?\s*\)/g,
      )) {
        const key = m[1];
        const paramsObj = m[2] ?? null;
        directCallsChecked += 1;
        referencedKeys.add(key);
        if (!hasKeyInAllLocales(key)) {
          missingKeys.push(`${rel}: ${key}`);
          continue;
        }
        const expected = extractPlaceholders(enCatalog[key]);
        if (expected.length === 0 && paramsObj) {
          placeholderErrors.push(`${rel}: "${key}" takes no placeholders, received ${paramsObj}`);
        } else if (expected.length > 0 && !paramsObj) {
          placeholderErrors.push(`${rel}: "${key}" requires {${expected.join(", ")}} but received none`);
        } else if (expected.length > 0 && paramsObj) {
          const provided = extractLiteralObjectKeys(paramsObj);
          for (const token of expected) {
            if (!provided.has(token)) {
              placeholderErrors.push(`${rel}: "${key}" missing param "${token}" in ${paramsObj}`);
            }
          }
        }
      }

      // 3. Pluralized count calls: tr.count("base", n) and formatCount(locale, "base", n)
      for (const m of src.matchAll(
        /\b(?:tr\.count\s*\(\s*|formatCount\s*\(\s*[^,)]+,\s*)["']([a-z][a-zA-Z0-9_.-]+)["']/g,
      )) {
        const base = m[1];
        const oneKey = `${base}.one`;
        const otherKey = `${base}.other`;
        countCallsChecked += 1;
        referencedKeys.add(oneKey);
        referencedKeys.add(otherKey);
        if (!hasKeyInAllLocales(oneKey) || !hasKeyInAllLocales(otherKey)) {
          missingKeys.push(`${rel}: count(${base}) missing .one/.other`);
        }
      }

      // 4. Indirect table-driven catalog key literals (e.g. CHIP_I18N_KEYS, ACCENT_LABEL_KEYS, PEEK_QUICK_KEYS)
      for (const m of src.matchAll(nsPattern)) {
        const key = m[1];
        if (enKeys.has(key)) {
          referencedKeys.add(key);
        } else if (enKeys.has(`${key}.one`) && enKeys.has(`${key}.other`)) {
          referencedKeys.add(`${key}.one`);
          referencedKeys.add(`${key}.other`);
        }
      }
    }

    assert.ok(directCallsChecked >= 150, `expected >= 150 static translation calls, found ${directCallsChecked}`);
    assert.ok(countCallsChecked >= 10, `expected >= 10 count translation calls, found ${countCallsChecked}`);
    assert.deepEqual(missingKeys, [], `Missing translation keys:\n${missingKeys.join("\n")}`);
    assert.deepEqual(placeholderErrors, [], `Placeholder call-site mismatches:\n${placeholderErrors.join("\n")}`);

    const orphanKeys = [...enKeys].filter((k) => !referencedKeys.has(k));
    assert.deepEqual(orphanKeys, [], `Unreferenced orphan catalog keys:\n${orphanKeys.join("\n")}`);
    for (const { code, keys } of localeEntries) {
      const extraKeys = [...keys].filter((k) => !referencedKeys.has(k));
      assert.deepEqual(extraKeys, [], `Unreferenced orphan keys in ${code}:\n${extraKeys.join("\n")}`);
    }
  });

  it("maintains 100% key, non-empty string, and {placeholder} parity across all 8 built-in locale catalogs", () => {
    const sortedEn = [...enKeys].sort();

    for (const { code, catalog, keys } of localeEntries) {
      assert.deepEqual([...keys].sort(), sortedEn, `${code} catalog keys must match en 1:1`);
      for (const key of sortedEn) {
        assert.equal(typeof catalog[key], "string", `${code}[${key}] must be a string`);
        assert.ok(catalog[key].trim().length > 0, `${code}[${key}] must be non-empty`);
        assert.deepEqual(
          extractPlaceholders(catalog[key]),
          extractPlaceholders(enCatalog[key]),
          `${code} placeholder mismatch for "${key}"`,
        );
      }
    }
  });

  it("enforces <= 800 line caps and CJK-safe pixel line_height strings across all GPUI view files", () => {
    for (const mod of ALL_MODS) {
      const viewFiles = walkJsFiles(path.join(modsDir, mod)).filter(
        (file) => !file.includes(`${path.sep}core${path.sep}`),
      );
      for (const file of viewFiles) {
        const rel = path.relative(arborDir, file);
        const src = fs.readFileSync(file, "utf8");
        const lineCount = src.split("\n").length;
        assert.ok(lineCount <= 800, `${rel} has ${lineCount} lines (cap is 800)`);

        // Guard against bare numeric pixel line heights like .line_height(16) which GPUI treats as 16x multiplier
        for (const m of src.matchAll(/\.line_height\(\s*(\d+(?:\.\d+)?)\s*\)/g)) {
          const val = Number(m[1]);
          assert.ok(
            val <= 3,
            `${rel}: bare numeric .line_height(${m[1]}) acts as a multiplier; use "${m[1]}px"`,
          );
        }
        // A bare identifier (e.g. a px constant) is just as much a multiplier; pass a "<n>px" string
        for (const m of src.matchAll(/\.line_height\(\s*([A-Za-z_$][\w$]*)\s*\)/g)) {
          assert.fail(`${rel}: .line_height(${m[1]}) passes a bare number (multiplier); use \`\${${m[1]}}px\``);
        }
      }
    }
  });

  it("localizes buildCollapsedToastPayload fallback title according to Peek Window locale", () => {
    const enPayload = buildCollapsedToastPayload({ status: "idle", locale: "en" });
    const zhPayload = buildCollapsedToastPayload({ status: "idle", locale: "zh-CN" });
    assert.equal(enPayload.title, "Session");
    assert.equal(zhPayload.title, "会话");
  });

  it("enforces cross-mod OSC 7501 blocked-kind consistency across all 8 locales, Child Terminal glossary alignment, and English-only documentation", () => {
    // Identical OSC 7501 blocked kinds must share identical labels across Toast/Peek and Sidebar Inbox
    for (const { code, catalog } of localeEntries) {
      for (const kind of ["permission", "question", "auth"]) {
        assert.equal(
          catalog[`toast.kind.${kind}`],
          catalog[`inbox.blockedKind.${kind}`],
          `${code} mismatch between toast.kind.${kind} and inbox.blockedKind.${kind}`,
        );
      }
    }

    // Glossary alignment: Child Terminal in en (matching zh-CN 子终端 and arbor/GLOSSARY.md)
    assert.equal(enCatalog["drag.action.peekWindow"], "Peek Window");
    assert.equal(enCatalog["sidebar.childTerminal.show.one"], "Show {count} child terminal");

    // AGENTS.md English-in-repo rule: Arbor's RECIPE.md, docs/recipe/*.md, GLOSSARY.md, and ADR 0008 stay strictly English (zero CJK/Kana/Hangul chars)
    const repoRoot = path.resolve(arborDir, "..");
    for (const docPath of [
      path.join(arborDir, "RECIPE.md"),
      path.join(arborDir, "GLOSSARY.md"),
      path.join(arborDir, "docs", "adr", "0008-static-builtin-locale-catalogs.md"),
      ...fs.readdirSync(path.join(arborDir, "docs", "recipe")).map((f) => path.join(arborDir, "docs", "recipe", f)),
    ]) {
      const content = fs.readFileSync(docPath, "utf8");
      assert.equal(
        /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af]/.test(content),
        false,
        `${path.relative(repoRoot, docPath)} must stay strictly English per AGENTS.md`,
      );
    }
  });
});
