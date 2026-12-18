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
} from "../mods/agy-auto-resume/core/i18n.js";
import { formatCountdown, formatTargetTime } from "../mods/agy-auto-resume/core/countdown.js";
import { projectHostCard, projectResumeEntry, summarizeHosts } from "../mods/agy-auto-resume/core/host-projection.js";
import { deriveHostDomainState } from "../mods/agy-auto-resume/core/controller.js";
import { createHostTarget, unwrapCliEnvelope } from "../mods/agy-auto-resume/core/protocol.js";

const MOD_DIR = fileURLToPath(new URL("../mods/agy-auto-resume/", import.meta.url));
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

test("every built-in catalog mirrors en keys, placeholders, and plural pairs", () => {
  assert.deepEqual(
    SUPPORTED_LOCALES.map((entry) => entry.code).sort(),
    Object.keys(LOCALE_CATALOGS).sort(),
  );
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

test("every key the mod references exists in the en catalog", () => {
  const referenced = new Set();
  for (const file of sourceFiles(MOD_DIR)) {
    const src = readFileSync(file, "utf8");
    for (const m of src.matchAll(/\b(?:tr|msg|t)\(\s*"([a-zA-Z0-9_.]+)"/g)) referenced.add(m[1]);
    for (const m of src.matchAll(/\btr\.count\(\s*"([a-zA-Z0-9_.]+)"/g)) {
      referenced.add(`${m[1]}.one`);
      referenced.add(`${m[1]}.other`);
    }
  }
  assert.ok(referenced.size > 60, `scan found ${referenced.size} keys`);
  for (const key of referenced) assert.ok(key in EN, `missing en key: ${key}`);
  for (let month = 1; month <= 12; month += 1) assert.ok(`date.month.${month}` in EN);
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

test("message descriptors translate at render time, nest, and pass raw text through", () => {
  const notes = [msg("note.goMissingOn", { host: "vps" }), "raw stderr line"];
  const err = msg("install.acquireFailedWithNotes", { platform: "linux/amd64", notes });
  assert.equal(
    localizeMessage("en", err),
    "Could not acquire herdr-agy-resume for linux/amd64: Go toolchain not found on vps; raw stderr line. Install Go or authenticate gh for private releases.",
  );
  assert.match(localizeMessage("zh-CN", err), /vps 上未找到 Go 工具链; raw stderr line/);
  assert.equal(localizeMessage("fr", "permission denied"), "permission denied");
  assert.equal(localizeMessage("de", null), "");
  assert.equal(createTranslator("ko").msg(msg("step.uploadingTo", { host: "vps" })), "vps(으)로 업로드 중…");
});

test("plurals pick .one/.other per locale (French treats 0 as one)", () => {
  const es = createTranslator("es");
  assert.equal(es.count("summary.ready", 1), "1 lista");
  assert.equal(es.count("summary.ready", 2), "2 listas");
  const fr = createTranslator("fr");
  assert.equal(fr.count("summary.notInstalled", 0), "0 non installée");
  assert.equal(fr.count("summary.notInstalled", 3), "3 non installées");
});

test("countdown and target time localize; English stays the default", () => {
  const now = Date.UTC(2026, 3, 8, 12, 0, 0);
  const at = new Date(now + (2 * 3600 + 5 * 60) * 1000).toISOString();
  const nextDay = new Date(now + (26 * 3600 + 5 * 60) * 1000).toISOString();
  assert.equal(formatCountdown(at, now), "2h 05m");
  assert.equal(formatCountdown(at, now, createTranslator("ja")), "2時間 05分");
  assert.equal(formatTargetTime(at, now, { utc: true }), "14:05", "same-day target omits the date");
  assert.equal(formatTargetTime(nextDay, now, { utc: true }), "Apr 9, 14:05");
  assert.equal(formatTargetTime(nextDay, now, { utc: true, tr: createTranslator("zh-CN") }), "4月9日 14:05");
  assert.equal(formatTargetTime(nextDay, now, { utc: true, tr: createTranslator("de") }), "9. Apr., 14:05");
});

test("host card and toolbar summary switch language with the translator", () => {
  const hostDomain = deriveHostDomainState({
    target: createHostTarget({ machine: null, home: "/Users/alice", platform: "macos", wsl: false }),
    probe: { kind: "timeout" },
    busy: { action: "install", detail: msg("step.uploadingTo", { host: "vps" }) },
    actionError: { message: msg("error.commandTimedOut"), manualCommand: "" },
  });
  const en = projectHostCard(hostDomain, { nowMs: 0 });
  const zh = projectHostCard(hostDomain, { nowMs: 0, tr: createTranslator("zh-CN") });
  assert.notEqual(JSON.stringify(en), JSON.stringify(zh));
  assert.ok(JSON.stringify(zh).includes("本机"), "local host label is translated");
  assert.ok(!JSON.stringify(zh).includes("[object Object]"));
  assert.ok(!JSON.stringify(en).includes("[object Object]"));
  assert.equal(typeof summarizeHosts([], createTranslator("ko")), "string");
});

test("CLI envelope fallbacks and Resume Entry retry badges localize across all 8 built-in locales", () => {
  const emptyFail = unwrapCliEnvelope({ code: 4, stdout: JSON.stringify({ ok: false }), stderr: "" });
  const nonZeroJson = unwrapCliEnvelope({ code: 9, stdout: JSON.stringify({ ok: true }), stderr: "" });
  const unexpected = unwrapCliEnvelope({ code: 0, stdout: "not json", stderr: "" });

  const enEmptyFail = localizeMessage("en", emptyFail.error);
  const enNonZeroJson = localizeMessage("en", nonZeroJson.error);
  const enUnexpected = localizeMessage("en", unexpected.error);
  const enRetry = projectResumeEntry(
    { terminalId: "t1", title: "Session A", where: "/repo/a", attempt: 2, resumeAt: "2026-04-01T10:05:00Z" },
    { nowMs: Date.parse("2026-04-01T10:00:00Z"), retryCap: 5 },
  ).retryLabel;

  for (const { code } of SUPPORTED_LOCALES) {
    const tr = createTranslator(code);
    const locEmptyFail = tr.msg(emptyFail.error);
    const locNonZeroJson = tr.msg(nonZeroJson.error);
    const locUnexpected = tr.msg(unexpected.error);
    const locRetry = projectResumeEntry(
      { terminalId: "t1", title: "Session A", where: "/repo/a", attempt: 2, resumeAt: "2026-04-01T10:05:00Z" },
      { nowMs: Date.parse("2026-04-01T10:00:00Z"), retryCap: 5, tr },
    ).retryLabel;

    for (const rendered of [locEmptyFail, locNonZeroJson, locUnexpected, locRetry]) {
      assert.ok(rendered.length > 0, `${code}: localized text must be non-empty`);
      assert.ok(!rendered.includes("[object Object]"), `${code}: no unrendered descriptor`);
      assert.ok(!/\{[a-zA-Z0-9_]+\}/.test(rendered), `${code}: no unreplaced placeholders in ${rendered}`);
    }
    assert.ok(locEmptyFail.includes("4"), `${code}: exit code 4 preserved`);
    assert.ok(locNonZeroJson.includes("9"), `${code}: exit code 9 preserved`);
    assert.ok(locRetry.includes("2") && locRetry.includes("5"), `${code}: attempt/cap preserved`);

    if (code !== "en") {
      assert.notEqual(locEmptyFail, enEmptyFail, `${code}: emptyFail translated`);
      assert.notEqual(locNonZeroJson, enNonZeroJson, `${code}: nonZeroJson translated`);
      assert.notEqual(locUnexpected, enUnexpected, `${code}: unexpected output translated`);
      assert.notEqual(locRetry, enRetry, `${code}: retry badge translated`);
    }
  }
});
