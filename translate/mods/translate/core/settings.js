// The user's Translate settings (settings.json): the language pair, the Protected Terms, the
// Soft Cap and manual-only mode, the per-layout alignment nudge, and whether the Loupe reopens after a restart. Every edit returns a
// new settings object; normalizeSettings() turns whatever the file holds into a valid one.
// GPUI-free.

import { DEFAULT_AGENT_LANGUAGE } from "./reply.js";
import { DEFAULT_PROTECTED_TERMS } from "./shield.js";
import { DEFAULT_READING_LANGUAGE } from "./slot-translation.js";
import { DEFAULT_SOFT_CAP } from "./usage-meter.js";

// The nudge corrects a residual pixel or two; anything larger is a geometry bug, not calibration.
export const MAX_NUDGE_PX = 40;

export const DEFAULT_SETTINGS = Object.freeze({
  languages: Object.freeze({ reading: DEFAULT_READING_LANGUAGE, agent: DEFAULT_AGENT_LANGUAGE }),
  protectedTerms: DEFAULT_PROTECTED_TERMS,
  calibration: Object.freeze({}),
  reopenOnRestart: false,
  softCap: DEFAULT_SOFT_CAP,
  manualOnly: false,
});

/** Languages offered in Settings, as Google Cloud Translation codes. */
export const LANGUAGES = Object.freeze([
  { code: "zh-CN", name: "Chinese (Simplified)" },
  { code: "zh-TW", name: "Chinese (Traditional)" },
  { code: "en", name: "English" },
  { code: "ja", name: "Japanese" },
  { code: "ko", name: "Korean" },
  { code: "es", name: "Spanish" },
  { code: "fr", name: "French" },
  { code: "de", name: "German" },
  { code: "it", name: "Italian" },
  { code: "pt", name: "Portuguese" },
  { code: "ru", name: "Russian" },
  { code: "vi", name: "Vietnamese" },
  { code: "id", name: "Indonesian" },
  { code: "tr", name: "Turkish" },
]);

/** "Chinese (Simplified)" for "zh-CN"; the code itself for a language not in the list. */
export function languageName(code) {
  return LANGUAGES.find((language) => language.code === code)?.name ?? String(code ?? "");
}

const isCode = (value) => typeof value === "string" && /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/.test(value.trim());

/** Trimmed, non-empty, unique ignoring case (the first spelling wins). */
function cleanTerms(terms) {
  const seen = new Set();
  const out = [];
  for (const term of terms) {
    if (typeof term !== "string") continue;
    const value = term.trim();
    if (!value || seen.has(value.toLowerCase())) continue;
    seen.add(value.toLowerCase());
    out.push(value);
  }
  return out;
}

function clampNudge(px) {
  return Math.max(-MAX_NUDGE_PX, Math.min(MAX_NUDGE_PX, Math.round(px)));
}

/** A valid settings object from the parsed settings.json (or anything else). */
export function normalizeSettings(json) {
  const source = json && typeof json === "object" ? json : {};
  const languages = source.languages ?? {};
  const calibration = {};
  for (const [layout, px] of Object.entries(source.calibration ?? {})) {
    if (Number.isInteger(px) && px !== 0) calibration[layout] = clampNudge(px);
  }
  return {
    languages: {
      reading: isCode(languages.reading) ? languages.reading.trim() : DEFAULT_SETTINGS.languages.reading,
      agent: isCode(languages.agent) ? languages.agent.trim() : DEFAULT_SETTINGS.languages.agent,
    },
    protectedTerms: Array.isArray(source.protectedTerms) ? cleanTerms(source.protectedTerms) : [...DEFAULT_PROTECTED_TERMS],
    calibration,
    reopenOnRestart: source.reopenOnRestart === true,
    softCap: Number.isInteger(source.softCap) && source.softCap > 0 ? source.softCap : DEFAULT_SOFT_CAP,
    manualOnly: source.manualOnly === true,
  };
}

/** Sets the Reading Language (`role` "reading") or the Agent Language ("agent"). */
export function withLanguage(settings, role, code) {
  if (!isCode(code) || (role !== "reading" && role !== "agent")) return settings;
  return { ...settings, languages: { ...settings.languages, [role]: code.trim() } };
}

export function addProtectedTerm(settings, term) {
  return { ...settings, protectedTerms: cleanTerms([...settings.protectedTerms, term]) };
}

export function removeProtectedTerm(settings, term) {
  const target = String(term ?? "").trim().toLowerCase();
  return { ...settings, protectedTerms: settings.protectedTerms.filter((t) => t.toLowerCase() !== target) };
}

export function resetProtectedTerms(settings) {
  return { ...settings, protectedTerms: [...DEFAULT_PROTECTED_TERMS] };
}

/** The nudge for `layout` (its name), in px; 0 when none is set. */
export function topOffsetFor(settings, layout) {
  const px = settings?.calibration?.[layout];
  return Number.isFinite(px) ? px : 0;
}

/** Moves `layout`'s slots by `delta` px (positive is down). */
export function nudgeLayout(settings, layout, delta) {
  if (!layout || !Number.isFinite(delta)) return settings;
  return withNudge(settings, layout, clampNudge(topOffsetFor(settings, layout) + delta));
}

export function resetNudge(settings, layout) {
  return withNudge(settings, layout, 0);
}

function withNudge(settings, layout, px) {
  const calibration = { ...settings.calibration };
  if (px) calibration[layout] = px;
  else delete calibration[layout];
  return { ...settings, calibration };
}

/** Sets the Soft Cap from typed text ("250,000"); anything but a positive whole number is ignored. */
export function withSoftCap(settings, typed) {
  const digits = String(typed ?? "").replace(/[\s,_'’]/g, "");
  if (!/^\d+$/.test(digits)) return settings;
  const cap = Number(digits);
  if (!(cap > 0) || !Number.isSafeInteger(cap)) return settings;
  return { ...settings, softCap: cap };
}

/** Manual-only mode: translate only when the user asks (never switched on automatically). */
export function withManualOnly(settings, on) {
  return { ...settings, manualOnly: on === true };
}

export function withReopen(settings, on) {
  return { ...settings, reopenOnRestart: on === true };
}

/**
 * Herdr reopens a kept window on the next start, so a tiny kept "restart marker" window stands
 * for "the Loupe was open". It exists only while the Loupe is open with reopening turned on.
 */
export function wantsRestartMarker(settings, { loupeOpen }) {
  return settings?.reopenOnRestart === true && loupeOpen === true;
}

/** What the marker does when Herdr brings it back: reopen the Loupe, and whether to stay. */
export function restoreOnStart(settings, { loupeOpen }) {
  const on = settings?.reopenOnRestart === true;
  return { openLoupe: on && !loupeOpen, keepMarker: on };
}
