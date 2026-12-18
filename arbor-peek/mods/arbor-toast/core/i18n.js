// Pure GPUI-free internationalization runtime for Arbor (ADR 0008).
// Mirrored byte-for-byte across all five Arbor mods (`arbor-sidebar`, `arbor-dock`,
// `arbor-pane`, `arbor-status`, `arbor-toast`) with zero GPUI/Herdr/Intl dependencies.

import { EN_LOCALE } from "./locales/en.js";
import { ZH_CN_LOCALE } from "./locales/zh-CN.js";
import { ZH_TW_LOCALE } from "./locales/zh-TW.js";
import { JA_LOCALE } from "./locales/ja.js";
import { KO_LOCALE } from "./locales/ko.js";
import { ES_LOCALE } from "./locales/es.js";
import { FR_LOCALE } from "./locales/fr.js";
import { DE_LOCALE } from "./locales/de.js";

export const DEFAULT_LOCALE = "en";
export const SETTINGS_SHARED_KEY = "herdr-works.arbor.settings";

export const SUPPORTED_LOCALES = Object.freeze([
  Object.freeze({ code: "en", endonym: "English" }),
  Object.freeze({ code: "zh-CN", endonym: "简体中文" }),
  Object.freeze({ code: "zh-TW", endonym: "繁體中文" }),
  Object.freeze({ code: "ja", endonym: "日本語" }),
  Object.freeze({ code: "ko", endonym: "한국어" }),
  Object.freeze({ code: "es", endonym: "Español" }),
  Object.freeze({ code: "fr", endonym: "Français" }),
  Object.freeze({ code: "de", endonym: "Deutsch" }),
]);

export const LOCALE_CATALOGS = Object.freeze({
  en: EN_LOCALE,
  "zh-CN": ZH_CN_LOCALE,
  "zh-TW": ZH_TW_LOCALE,
  ja: JA_LOCALE,
  ko: KO_LOCALE,
  es: ES_LOCALE,
  fr: FR_LOCALE,
  de: DE_LOCALE,
});

const SUPPORTED_LOCALE_CODES = new Set(SUPPORTED_LOCALES.map((entry) => entry.code));

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

export function normalizeLocale(raw, supportedLocales = null) {
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (supportedLocales instanceof Set) {
      return supportedLocales.has(trimmed) ? trimmed : DEFAULT_LOCALE;
    }
    if (Array.isArray(supportedLocales)) {
      for (const entry of supportedLocales) {
        const code = typeof entry === "string" ? entry : entry?.code;
        if (code === trimmed) return trimmed;
      }
      return DEFAULT_LOCALE;
    }
    if (SUPPORTED_LOCALE_CODES.has(trimmed)) {
      return trimmed;
    }
  }
  return DEFAULT_LOCALE;
}

export function selectPluralCategory(locale, count) {
  const safeCount = Number.isFinite(count) ? count : 0;
  const code = typeof locale === "string" ? locale.trim() : DEFAULT_LOCALE;
  if (code === "fr") {
    return safeCount === 0 || safeCount === 1 ? "one" : "other";
  }
  return safeCount === 1 ? "one" : "other";
}

export function getLocaleCatalog(locale, catalogs = LOCALE_CATALOGS) {
  const code = normalizeLocale(locale);
  return catalogs?.[code] ?? catalogs?.[DEFAULT_LOCALE] ?? EN_LOCALE;
}

export function readSharedLocale(source) {
  if (!source) return DEFAULT_LOCALE;
  let settings = null;
  if (typeof source === "function") {
    settings = source(SETTINGS_SHARED_KEY);
  } else if (typeof source.shared === "function") {
    settings = source.shared(SETTINGS_SHARED_KEY);
  } else if (typeof source === "object") {
    settings = source;
  }
  return normalizeLocale(settings?.locale);
}

function interpolate(template, params) {
  if (!params || typeof params !== "object") return template;
  return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (match, name) => {
    if (!Object.prototype.hasOwnProperty.call(params, name)) return match;
    const value = params[name];
    return value === null || value === undefined ? "" : String(value);
  });
}

function resolveCatalogCode(locale, catalogs) {
  if (catalogs && catalogs !== LOCALE_CATALOGS && typeof locale === "string") {
    const trimmed = locale.trim();
    if (trimmed && Object.prototype.hasOwnProperty.call(catalogs, trimmed)) {
      return trimmed;
    }
  }
  return normalizeLocale(locale);
}

function resolveTemplate(locale, key, catalogs = LOCALE_CATALOGS) {
  const code = resolveCatalogCode(locale, catalogs);
  const active = catalogs?.[code];
  if (active && typeof active[key] === "string") {
    return active[key];
  }
  const fallback = catalogs?.[DEFAULT_LOCALE] ?? EN_LOCALE;
  if (fallback && typeof fallback[key] === "string") {
    return fallback[key];
  }
  return null;
}

export function t(locale, key, params = null, catalogs = LOCALE_CATALOGS) {
  const template = resolveTemplate(locale, key, catalogs);
  if (template === null) return String(key ?? "");
  return interpolate(template, params);
}

export function formatCount(locale, baseKey, count, params = null, catalogs = LOCALE_CATALOGS) {
  const safeCount = Number.isFinite(count) ? count : 0;
  const resolvedLocale = resolveCatalogCode(locale, catalogs);
  const category = selectPluralCategory(resolvedLocale, safeCount);
  const preferredKey = `${baseKey}.${category}`;
  const template =
    resolveTemplate(resolvedLocale, preferredKey, catalogs) ??
    resolveTemplate(resolvedLocale, `${baseKey}.other`, catalogs) ??
    resolveTemplate(resolvedLocale, baseKey, catalogs);
  const mergedParams = params ? { count: safeCount, ...params } : { count: safeCount };
  if (template === null) return String(baseKey ?? "");
  return interpolate(template, mergedParams);
}

export function formatRelativeAge(locale, elapsedMs, catalogs = LOCALE_CATALOGS) {
  if (typeof elapsedMs !== "number" || !Number.isFinite(elapsedMs)) {
    return "";
  }
  const ms = Math.max(0, elapsedMs);
  if (ms < MINUTE_MS) {
    return t(locale, "common.time.justNow", null, catalogs);
  }
  if (ms < HOUR_MS) {
    return t(locale, "common.time.minutesAgo", { count: Math.floor(ms / MINUTE_MS) }, catalogs);
  }
  if (ms < DAY_MS) {
    return t(locale, "common.time.hoursAgo", { count: Math.floor(ms / HOUR_MS) }, catalogs);
  }
  return t(locale, "common.time.daysAgo", { count: Math.floor(ms / DAY_MS) }, catalogs);
}

export function createTranslator(locale, { catalogs = LOCALE_CATALOGS } = {}) {
  const resolved = normalizeLocale(locale);
  const translate = (key, params = null) => t(resolved, key, params, catalogs);
  translate.locale = resolved;
  translate.t = translate;
  translate.count = (baseKey, count, params = null) =>
    formatCount(resolved, baseKey, count, params, catalogs);
  translate.relativeAge = (elapsedMs) => formatRelativeAge(resolved, elapsedMs, catalogs);
  return translate;
}
