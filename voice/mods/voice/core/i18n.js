// Pure GPUI-free internationalization runtime for a companion mod (piece ADR on
// built-in locale catalogs). Follows Arbor's Display Language: the live locale is
// read from `shared("herdr-works.arbor.settings").locale` (English when Arbor is
// absent). Catalogs are this mod's own; zero GPUI/Herdr/Intl dependencies.
// Byte-identical across companion pieces that adopt it (agy-auto-resume,
// status-bar-editor); only `core/locales/*.js` differ.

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

export function normalizeLocale(raw) {
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (SUPPORTED_LOCALE_CODES.has(trimmed)) return trimmed;
  }
  return DEFAULT_LOCALE;
}

export function selectPluralCategory(locale, count) {
  const safeCount = Number.isFinite(count) ? count : 0;
  if (locale === "fr") return safeCount === 0 || safeCount === 1 ? "one" : "other";
  return safeCount === 1 ? "one" : "other";
}

// Accepts `herdr` (or anything with `shared(key)`), a `shared` function, or the
// settings object itself. Never throws; unknown or missing locales fall back to `en`.
export function readSharedLocale(source) {
  if (!source) return DEFAULT_LOCALE;
  let settings = null;
  try {
    if (typeof source === "function") settings = source(SETTINGS_SHARED_KEY);
    else if (typeof source.shared === "function") settings = source.shared(SETTINGS_SHARED_KEY);
    else if (typeof source === "object") settings = source;
  } catch {
    settings = null;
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

function resolveTemplate(locale, key, catalogs) {
  const active = catalogs?.[normalizeLocale(locale)];
  if (active && typeof active[key] === "string") return active[key];
  const fallback = catalogs?.[DEFAULT_LOCALE] ?? EN_LOCALE;
  if (fallback && typeof fallback[key] === "string") return fallback[key];
  return null;
}

export function t(locale, key, params = null, catalogs = LOCALE_CATALOGS) {
  const template = resolveTemplate(locale, key, catalogs);
  if (template === null) return String(key ?? "");
  return interpolate(template, params);
}

export function formatCount(locale, baseKey, count, params = null, catalogs = LOCALE_CATALOGS) {
  const safeCount = Number.isFinite(count) ? count : 0;
  const category = selectPluralCategory(normalizeLocale(locale), safeCount);
  const template =
    resolveTemplate(locale, `${baseKey}.${category}`, catalogs) ??
    resolveTemplate(locale, `${baseKey}.other`, catalogs) ??
    resolveTemplate(locale, baseKey, catalogs);
  if (template === null) return String(baseKey ?? "");
  return interpolate(template, { count: safeCount, ...(params ?? {}) });
}

// A Message is either a plain string (raw host/stderr text, shown verbatim) or a
// `{ key, params }` descriptor that GPUI-free core modules emit so the view can
// translate it at render time and follow live locale switches. A param may itself
// be a Message, or an array of Messages (rendered joined by "; ").
export function msg(key, params = null) {
  return params ? { key, params } : { key };
}

export function isMessage(value) {
  return Boolean(value) && typeof value === "object" && typeof value.key === "string";
}

export function localizeMessage(locale, value, catalogs = LOCALE_CATALOGS) {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  if (!isMessage(value)) return String(value);
  const params = {};
  for (const [name, raw] of Object.entries(value.params ?? {})) {
    params[name] = Array.isArray(raw)
      ? raw.map((item) => localizeMessage(locale, item, catalogs)).filter(Boolean).join("; ")
      : isMessage(raw)
        ? localizeMessage(locale, raw, catalogs)
        : raw;
  }
  return t(locale, value.key, params, catalogs);
}

export function createTranslator(locale, { catalogs = LOCALE_CATALOGS } = {}) {
  const resolved = normalizeLocale(locale);
  const translate = (key, params = null) => t(resolved, key, params, catalogs);
  translate.locale = resolved;
  translate.t = translate;
  translate.count = (baseKey, count, params = null) =>
    formatCount(resolved, baseKey, count, params, catalogs);
  translate.msg = (value) => localizeMessage(resolved, value, catalogs);
  return translate;
}
