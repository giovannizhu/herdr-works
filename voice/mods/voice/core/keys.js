// The default shortcut. Herdr installs nothing from a piece's keys.json, so Voice adds its one
// binding to the person's keys.json itself, once, and only when that is safe.

import { TOGGLE_ACTION } from "./capsule.js";

// ⇧⌘Space: free in Herdr's defaults and in macOS, and not Option+letter (which types characters).
export const DEFAULT_SHORTCUT = "cmd-shift-space";
// ⌥⇧⌘Space shows or hides the Capsule: the dictation chord plus the key beside ⌘.
export const DEFAULT_CAPSULE_SHORTCUT = "cmd-alt-shift-space";

/**
 * The keys.json text with a default Voice binding added to `global` (`"cmd-shift-space":
 * "voice.toggle"` unless another `{ action, chord }` is named), or null to leave the file alone: when
 * it is absent (Herdr's built-in defaults would be lost by creating it), not plain JSON, already binds
 * the action anywhere, or uses the chord in any section (a `terminal` or `layout:*` binding would win
 * over `global`).
 * `keys` is Herdr's `keys()` list ({ section, keys, action }).
 */
export function withDefaultShortcut(text, keys, { action = TOGGLE_ACTION, chord = DEFAULT_SHORTCUT } = {}) {
  if (typeof text !== "string") return null;
  const live = keys ?? [];
  if (live.some((k) => k?.action === action)) return null;
  if (live.some((k) => typeof k?.keys === "string" && normalizeChord(k.keys) === chord)) return null;
  let file;
  try {
    file = JSON.parse(text);
  } catch {
    return null;
  }
  if (!file || typeof file !== "object" || Array.isArray(file)) return null;
  for (const bindings of Object.values(file)) {
    if (!bindings || typeof bindings !== "object") continue;
    for (const [key, bound] of Object.entries(bindings)) {
      if (normalizeChord(key) === chord || bound === action) return null;
    }
  }
  const global = file.global ?? {};
  if (typeof global !== "object" || Array.isArray(global)) return null;
  return `${JSON.stringify({ ...file, global: { ...global, [chord]: action } }, null, 2)}\n`;
}

// ---- The shortcut Voice settings records ----

// The spelling Voice writes (cmd first, as Herdr's own defaults do); Herdr reads any order.
const MODIFIER_ORDER = ["cmd", "ctrl", "alt", "shift", "fn"];
const MODIFIER_ALIASES = { control: "ctrl", option: "alt", opt: "alt", command: "cmd", super: "cmd", win: "cmd", platform: "cmd", function: "fn" };
const MODIFIER_KEYS = new Set([...MODIFIER_ORDER, ...Object.keys(MODIFIER_ALIASES), "capslock", "caps_lock"]);

function splitStroke(stroke) {
  const text = String(stroke ?? "").trim().toLowerCase();
  if (!text) return null;
  // "cmd--" binds the minus key: a trailing "-" after a separator is the key itself.
  const minus = text.endsWith("--") || text === "-";
  const parts = (minus ? text.slice(0, -1) : text).split("-").filter(Boolean);
  const key = minus ? "-" : parts.pop();
  if (!key) return null;
  const mods = new Set(parts.map((part) => MODIFIER_ALIASES[part] ?? part));
  return { mods, key };
}

/** One keystroke in a fixed spelling ("shift-cmd-K" -> "cmd-shift-k"), or null when there is none. */
export function normalizeChord(stroke) {
  const parts = splitStroke(stroke);
  if (!parts) return null;
  return [...MODIFIER_ORDER.filter((name) => parts.mods.has(name)), parts.key].join("-");
}

/** Whether a key press is only a modifier going down (no key to bind yet). */
export function isModifierOnly(stroke) {
  const parts = splitStroke(stroke);
  return !parts || MODIFIER_KEYS.has(parts.key);
}

// A key that types a character with Option on a Mac keyboard: letters, digits, punctuation.
const TYPES_WITH_OPTION = /^[a-z0-9`~!@#$%^&*()_+=[\]{}\\|;:'",.<>/?-]$/;

/**
 * Why a chord cannot be the Voice shortcut, as an i18n message descriptor, or null when it can.
 * `keys` is Herdr's keys() list; `msg` builds the descriptor; `action` is the Voice action being bound
 * (its own current binding is not a clash; the other Voice shortcut is). Every section counts: a
 * `terminal` or `layout:*` binding wins over `global`, and a `mod:*` one while that mod has focus.
 */
export function shortcutProblem(chord, keys, msg, label, action = TOGGLE_ACTION) {
  const parts = splitStroke(chord);
  if (!parts) return msg("settings.shortcut.none");
  const { mods, key } = parts;
  const shown = label(chord);
  if (!mods.has("cmd") && !mods.has("ctrl") && !mods.has("alt")) return msg("settings.shortcut.needsModifier");
  if (mods.has("alt") && !mods.has("cmd") && !mods.has("ctrl") && TYPES_WITH_OPTION.test(key)) {
    return msg("settings.shortcut.optionTypes", { chord: shown });
  }
  if (mods.has("ctrl") && !mods.has("cmd") && !mods.has("alt") && /^[a-z[\]\\]$/.test(key)) {
    return msg("settings.shortcut.ctrlForPrograms", { chord: shown });
  }
  const wanted = normalizeChord(chord);
  for (const binding of keys ?? []) {
    if (typeof binding?.keys !== "string" || binding.action === action) continue;
    // A sequence ("cmd-k cmd-s") whose first stroke is this chord would swallow it too.
    const first = binding.keys.trim().split(/\s+/)[0];
    if (normalizeChord(first) !== wanted) continue;
    const used = typeof binding.action === "string" ? binding.action : binding.action?.command ?? "?";
    return msg("settings.shortcut.taken", { chord: shown, action: used, section: binding.section ?? "global" });
  }
  return null;
}

/**
 * The keys.json text with `chord` as the global binding of `action` (voice.toggle unless named; any
 * other global binding of that action removed, every other binding kept), or an error code: "missing"
 * (no file: creating one would drop Herdr's default shortcuts) or "unreadable" (not plain JSON).
 */
export function withShortcut(text, chord, action = TOGGLE_ACTION) {
  if (typeof text !== "string") return { error: "missing" };
  let file;
  try {
    file = JSON.parse(text);
  } catch {
    return { error: "unreadable" };
  }
  if (!file || typeof file !== "object" || Array.isArray(file)) return { error: "unreadable" };
  const global = file.global ?? {};
  if (typeof global !== "object" || Array.isArray(global)) return { error: "unreadable" };
  const kept = Object.fromEntries(Object.entries(global).filter(([, bound]) => bound !== action));
  return { text: `${JSON.stringify({ ...file, global: { ...kept, [chord]: action } }, null, 2)}\n` };
}
