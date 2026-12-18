// The Loupe's toggle shortcut, as keys.json binds it: turning a recorded key press into a
// chord, deciding whether a chord is safe to take, finding what else a chord already does, and
// editing the person's keys.json text so only the lines that change move. GPUI-free; the
// Settings' Shortcut group (shortcut-settings.js) reads and writes the file and draws it.

import { msg } from "./i18n.js";

// keys.json's modifier order, as Herdr's own defaults spell chords (`cmd-alt-shift-left`).
const MODIFIERS = [
  ["control", "ctrl"],
  ["platform", "cmd"],
  ["alt", "alt"],
  ["shift", "shift"],
  ["function", "fn"],
];

// What `key` says when only a modifier went down.
const MODIFIER_KEYS = new Set(["shift", "control", "ctrl", "alt", "option", "platform", "cmd", "command", "super", "win", "function", "fn", "capslock"]);

/** The keys.json spelling of a key press (`cmd-shift-y`), or null while only modifiers are down. */
export function chordFromKeyEvent(event) {
  const key = String(event?.key ?? "").toLowerCase();
  if (!key || MODIFIER_KEYS.has(key)) return null;
  const held = MODIFIERS.filter(([field]) => event?.modifiers?.[field]).map(([, name]) => name);
  return [...held, key].join("-");
}

// Modifier spellings keys.json accepts, by the name this module uses.
const MODIFIER_ALIASES = {
  ctrl: "ctrl", control: "ctrl",
  cmd: "cmd", command: "cmd", super: "cmd", win: "cmd", platform: "cmd",
  alt: "alt", option: "alt", opt: "alt",
  shift: "shift",
  fn: "fn", function: "fn",
};

// macOS takes these before any app sees them (app switcher, Spotlight, screenshots, lock).
const MACOS_SYSTEM = new Set(["cmd-tab", "cmd-shift-tab", "cmd-space", "cmd-`", "cmd-alt-escape", "cmd-shift-3", "cmd-shift-4", "cmd-shift-5", "ctrl-cmd-q", "ctrl-cmd-space"]);

/** A chord taken apart: its modifiers (as a Set of ctrl/cmd/alt/shift/fn) and its key. */
export function parseChord(chord) {
  const text = String(chord ?? "").trim().toLowerCase();
  let parts = text.split("-");
  // A `-` key (`cmd--`) splits into two empty parts at the end.
  if (text.endsWith("--")) parts = [...parts.slice(0, -2), "-"];
  const key = parts.pop() ?? "";
  const mods = new Set(parts.map((p) => MODIFIER_ALIASES[p] ?? p));
  return { mods, key };
}

/** The chord in keys.json's modifier order, so two spellings of one press compare equal. */
export function canonicalChord(chord) {
  const { mods, key } = parseChord(chord);
  return [...MODIFIERS.map(([, name]) => name).filter((name) => mods.has(name)), key].join("-");
}

function typesCharacter(key) {
  return key === "space" || [...key].length === 1;
}

/**
 * Whether `chord` is safe to take on `platform` ("macos" | "linux" | "windows"):
 * `{ ok: true }`, or `{ ok: false, reason }` when it would take a key from typing or the system.
 */
export function checkChord(chord, platform) {
  const canonical = canonicalChord(chord);
  const { mods, key } = parseChord(canonical);
  const only = (...names) => mods.size === names.length && names.every((n) => mods.has(n));
  const refuse = (reasonKey) => ({ ok: false, reason: msg(reasonKey, { chord: canonical }) });
  const functionKey = /^f\d{1,2}$/.test(key);
  if (!functionKey && (mods.size === 0 || only("shift"))) {
    return refuse("shortcut.refuse.plainOrShift");
  }
  if (only("ctrl") && /^[a-z[\]\\]$/.test(key)) {
    return refuse("shortcut.refuse.ctrl");
  }
  if (typesCharacter(key) && platform === "macos" && (only("alt") || only("alt", "shift"))) {
    return refuse("shortcut.refuse.macosAlt");
  }
  if (typesCharacter(key) && platform !== "macos" && only("alt")) {
    return refuse("shortcut.refuse.meta");
  }
  if (typesCharacter(key) && platform === "windows" && (only("ctrl", "alt") || only("ctrl", "alt", "shift"))) {
    return refuse("shortcut.refuse.altGr");
  }
  if (platform === "macos" && MACOS_SYSTEM.has(canonical)) {
    return refuse("shortcut.refuse.macosSystem");
  }
  return { ok: true };
}

/** What the Loupe's shortcut runs. */
export const TOGGLE_ACTION = "mod.open:translate";
/** The section the Loupe's shortcut lives in. */
export const TOGGLE_SECTION = "global";
/** The chords the piece's keys.json ships. */
export const SHIPPED_CHORDS = ["cmd-shift-y", "alt-shift-t"];
// Which shipped chord is the default where. Option-shift-t types a character on macOS, and off
// macOS `cmd` is the Windows or Super key, whose chords the desktop usually keeps for itself.
const DEFAULT_BY_PLATFORM = { macos: ["cmd-shift-y"], linux: ["alt-shift-t"], windows: ["alt-shift-t"] };

/** The shipped chords `Reset to defaults` writes on `platform`. */
export function defaultChords(platform) {
  return [...(DEFAULT_BY_PLATFORM[platform] ?? DEFAULT_BY_PLATFORM.linux)];
}

/** The chords (as written) that toggle the Loupe, from `herdr.keys()`. */
export function toggleChords(bindings) {
  return (bindings ?? [])
    .filter((b) => b?.section === TOGGLE_SECTION && b.action === TOGGLE_ACTION)
    .map((b) => b.keys);
}

/** Every other binding on the same press as `chord`, in any section, from `herdr.keys()`. */
export function conflictsFor(chord, bindings) {
  const press = canonicalChord(chord);
  return (bindings ?? [])
    .filter((b) => b?.action !== TOGGLE_ACTION && canonicalChord(b?.keys) === press)
    .map(({ section, keys, action }) => ({ section, keys, action }));
}

// ---- keys.json text edits ----
// The file is the person's: Herdr stops upgrading it once it is edited, and people keep their
// own spacing and order. So edits splice the text of the one member that changes, found by a
// small scanner over JSON that JSON.parse has already accepted, and never re-serialize the rest.

function skipSpace(text, i) {
  while (i < text.length && /\s/.test(text[i])) i++;
  return i;
}

function skipString(text, i) {
  for (i++; i < text.length; i++) {
    if (text[i] === "\\") i++;
    else if (text[i] === '"') return i + 1;
  }
  return i;
}

function skipValue(text, i) {
  const c = text[i];
  if (c === '"') return skipString(text, i);
  if (c === "{" || c === "[") {
    let depth = 0;
    for (; i < text.length; i++) {
      const d = text[i];
      if (d === '"') i = skipString(text, i) - 1;
      else if (d === "{" || d === "[") depth++;
      else if (d === "}" || d === "]") {
        depth--;
        if (depth === 0) return i + 1;
      }
    }
    return i;
  }
  while (i < text.length && !/[\s,}\]]/.test(text[i])) i++;
  return i;
}

/** The object starting at `open` (its `{`): its members' offsets and where it closes. */
function scanObject(text, open) {
  const members = [];
  let i = skipSpace(text, open + 1);
  while (text[i] === '"') {
    const keyStart = i;
    const keyEnd = skipString(text, i);
    const valueStart = skipSpace(text, skipSpace(text, keyEnd) + 1);
    const valueEnd = skipValue(text, valueStart);
    members.push({ key: JSON.parse(text.slice(keyStart, keyEnd)), keyStart, keyEnd, valueStart, valueEnd });
    i = skipSpace(text, valueEnd);
    if (text[i] === ",") i = skipSpace(text, i + 1);
  }
  return { open, close: i, members };
}

function sectionObject(text, section) {
  const top = scanObject(text, skipSpace(text, 0));
  const member = top.members.find((m) => m.key === section);
  return member && text[member.valueStart] === "{" ? scanObject(text, member.valueStart) : null;
}

function splice(text, start, end, insert) {
  return text.slice(0, start) + insert + text.slice(end);
}

/** Replaces member `m`'s key and value. */
function rewriteMember(text, m, key, value) {
  return splice(text, m.keyStart, m.valueEnd, `${JSON.stringify(key)}${text.slice(m.keyEnd, m.valueStart)}${JSON.stringify(value)}`);
}

/** Removes `obj`'s member at `index` with one of the commas around it. */
function deleteMember(text, obj, index) {
  const m = obj.members[index];
  if (obj.members.length === 1) return splice(text, obj.open + 1, obj.close, "");
  if (index > 0) return splice(text, obj.members[index - 1].valueEnd, m.valueEnd, "");
  return splice(text, m.keyStart, obj.members[1].keyStart, "");
}

function lineIndent(text, at) {
  const lineStart = text.lastIndexOf("\n", at) + 1;
  return /^[ \t]*/.exec(text.slice(lineStart))[0];
}

/** Appends `"key": value` (value as JSON text) to `obj`, in the spacing its members already use. */
function appendMember(text, obj, key, valueText) {
  const name = JSON.stringify(key);
  const last = obj.members.at(-1);
  if (!last) {
    const outer = lineIndent(text, obj.open);
    return splice(text, obj.open + 1, obj.close, `\n${outer}  ${name}: ${valueText}\n${outer}`);
  }
  const before = obj.members.at(-2);
  const sep = before ? text.slice(before.valueEnd, last.keyStart) : `,${text.slice(obj.open + 1, last.keyStart)}`;
  const colon = text.slice(last.keyEnd, last.valueStart);
  return splice(text, last.valueEnd, last.valueEnd, `${sep}${name}${colon}${valueText}`);
}

/** A one-member section `{ "key": "value" }` laid out like its siblings after `sep`. */
function sectionText(sep, colon, key, value) {
  const member = `${JSON.stringify(key)}${colon}${JSON.stringify(value)}`;
  if (!sep.includes("\n")) return `{${member}}`;
  const indent = sep.slice(sep.lastIndexOf("\n") + 1);
  return `{\n${indent}${indent}${member}\n${indent}}`;
}

function valueOf(text, m) {
  return JSON.parse(text.slice(m.valueStart, m.valueEnd));
}

export function editKeysText(text, { remove = [], add = [], clear = [] } = {}) {
  let out = typeof text === "string" && text.trim() ? text : "{}\n";
  let parsed;
  try {
    parsed = JSON.parse(out);
  } catch {
    return { error: msg("shortcut.error.notJson") };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return { error: msg("shortcut.error.notObject") };
  if (TOGGLE_SECTION in parsed && (typeof parsed[TOGGLE_SECTION] !== "object" || Array.isArray(parsed[TOGGLE_SECTION]) || !parsed[TOGGLE_SECTION])) {
    return { error: msg("shortcut.error.badSection", { section: TOGGLE_SECTION }) };
  }

  // Unbind the confirmed conflicts; a global one is taken over in place below instead.
  const adding = new Set(add.map(canonicalChord));
  for (const { section, keys } of clear) {
    const press = canonicalChord(keys);
    if (section === TOGGLE_SECTION && adding.has(press)) continue;
    const obj = sectionObject(out, section);
    const index = obj?.members.findIndex((m) => canonicalChord(m.key) === press) ?? -1;
    if (index >= 0) out = deleteMember(out, obj, index);
  }

  // Chords that already toggle the Loupe stay, and a chord bound to something else is taken
  // over where it stands; a removed chord's line makes room for the next one added.
  const existing = () => sectionObject(out, TOGGLE_SECTION);
  const bound = (m) => valueOf(out, m) === TOGGLE_ACTION;
  const pending = [];
  for (const press of new Set(add.map(canonicalChord))) {
    const same = existing()?.members.find((m) => canonicalChord(m.key) === press);
    if (!same) pending.push(press);
    else if (!bound(same)) out = rewriteMember(out, same, same.key, TOGGLE_ACTION);
  }
  const removing = new Set(remove.map(canonicalChord).filter((press) => !adding.has(press)));
  for (;;) {
    const global = existing();
    const index = global?.members.findIndex((m) => removing.has(canonicalChord(m.key)) && bound(m)) ?? -1;
    if (index < 0) break;
    const m = global.members[index];
    removing.delete(canonicalChord(m.key));
    const next = pending.shift();
    out = next ? rewriteMember(out, m, next, TOGGLE_ACTION) : deleteMember(out, global, index);
  }

  for (const press of pending) {
    const global = existing();
    if (global) out = appendMember(out, global, press, JSON.stringify(TOGGLE_ACTION));
    else {
      const top = scanObject(out, skipSpace(out, 0));
      const last = top.members.at(-1);
      const sep = !last ? "\n  " : top.members.at(-2) ? out.slice(top.members.at(-2).valueEnd, last.keyStart) : `,${out.slice(top.open + 1, last.keyStart)}`;
      const colon = last ? out.slice(last.keyEnd, last.valueStart) : ": ";
      out = appendMember(out, top, TOGGLE_SECTION, sectionText(sep, colon, press, TOGGLE_ACTION));
    }
  }
  return { text: out };
}

// ---- what the Settings do with a chord ----

/**
 * What a recorded `chord` leads to, given `herdr.keys()` (`bindings`), the `platform`, and the
 * chord being changed (`from`, absent when adding one more):
 * - `{ kind: "refused", chord, reason }`: unsafe; keep recording.
 * - `{ kind: "same", chord }`: it already toggles the Loupe; nothing to write.
 * - `{ kind: "confirm", chord, conflicts, edit }`: other bindings use it; ask, then write `edit`.
 * - `{ kind: "write", chord, edit }`: free; write `edit` (for `editKeysText`) now.
 */
export function planRecorded(chord, { bindings, platform, from = null }) {
  const press = canonicalChord(chord);
  const check = checkChord(press, platform);
  if (!check.ok) return { kind: "refused", chord: press, reason: check.reason };
  if (toggleChords(bindings).some((c) => canonicalChord(c) === press)) return { kind: "same", chord: press };
  const conflicts = conflictsFor(press, bindings);
  const edit = { remove: from ? [from] : [], add: [press], clear: conflicts.map(({ section, keys }) => ({ section, keys })) };
  return conflicts.length ? { kind: "confirm", chord: press, conflicts, edit } : { kind: "write", chord: press, edit };
}

/**
 * Going back to the defaults for `platform` (`defaultChords`): the `chords`, the `edit`, and the
 * `conflicts` to confirm first (if any).
 */
export function planReset(bindings, platform) {
  const chords = defaultChords(platform);
  const conflicts = chords.flatMap((chord) => conflictsFor(chord, bindings));
  return {
    chords,
    conflicts,
    edit: {
      remove: toggleChords(bindings),
      add: [...chords],
      clear: conflicts.map(({ section, keys }) => ({ section, keys })),
    },
  };
}
