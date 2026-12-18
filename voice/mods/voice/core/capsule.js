// Pure Capsule rules: no GPUI, no herdr imports, so `node --test` covers them.

export const TOGGLE_ACTION = "voice.toggle";
// The second Voice shortcut shows or hides the Capsule (its "Show the button when idle").
export const CAPSULE_ACTION = "voice.capsule";

// Apple's menu order, Control, Option, Shift, Command, as Herdr writes its own chords ("⇧⌘P").
const MODIFIERS = [
  ["ctrl", "⌃"],
  ["alt", "⌥"],
  ["shift", "⇧"],
  ["cmd", "⌘"],
];

function keyName(key) {
  if (key.length === 1) return key.toUpperCase();
  return key.charAt(0).toUpperCase() + key.slice(1);
}

/** An action's binding (voice.toggle unless named) from `keys()` in macOS symbols ("⇧⌘D"), or null when none is bound. */
export function shortcutLabel(keys, action = TOGGLE_ACTION) {
  const bindings = (keys ?? []).filter((k) => k?.action === action && typeof k.keys === "string");
  const binding = bindings.find((k) => k.section === "global") ?? bindings[0];
  return binding ? chordLabel(binding.keys) : null;
}

/** One chord ("cmd-shift-space") in macOS symbols ("⇧⌘Space"). */
export function chordLabel(chord) {
  const parts = String(chord).toLowerCase().split("-");
  // "cmd--" binds the minus key: an empty last part means the key itself is "-".
  const key = parts.at(-1) === "" ? "-" : parts.at(-1);
  const mods = new Set(parts.slice(0, -1));
  return MODIFIERS.filter(([name]) => mods.has(name)).map(([, sym]) => sym).join("") + keyName(key);
}

// The Capsule sizes Voice settings offers. Mini is the mic button alone; the others are pill widths.
export const CAPSULE_SIZES = Object.freeze(["mini", "narrow", "standard", "wide"]);
export const DEFAULT_CAPSULE_SIZE = "standard";
const PILL_WIDTHS = { narrow: 280, standard: 360, wide: 480 };

/** A size from settings.json, the default when unknown. */
export function capsuleSize(value) {
  return CAPSULE_SIZES.includes(value) ? value : DEFAULT_CAPSULE_SIZE;
}

/**
 * How wide the pill draws: `{ mini: true, width: null }` for the button alone, else a width. Setup's
 * buttons, and the Pending strip's Discard in Mini, need at least the standard width; the Capsule
 * goes back to its size when they are done.
 */
export function pillWidth({ size, setup = null, waiting = null }) {
  const chosen = capsuleSize(size);
  const width = PILL_WIDTHS[chosen] ?? 0;
  if (setup || (chosen === "mini" && waiting)) return { mini: false, width: Math.max(width, PILL_WIDTHS.standard) };
  return chosen === "mini" ? { mini: true, width: null } : { mini: false, width };
}

/**
 * A kind:"window" overlay grows and shrinks from its top-left corner. When the Capsule window goes
 * from `from` to `to` px wide, this is the spot (window pixels) that keeps its right edge in place,
 * or null when nothing moves or the spot is unknown.
 */
export function keepRightEdge({ spot, from, to }) {
  if (!spot || !(from > 0) || !(to > 0) || from === to) return null;
  return { x: Math.max(0, Math.round(spot.x + from - to)), y: Math.round(spot.y) };
}

// The pill sits 16 px from the right edge and 48 px from the bottom, so a layout's status bar stays
// readable. Its window is the pill plus a transparent CAPSULE_GUTTER on every side that holds the
// pill's shadow (a frameless window clips anything drawn past its bounds), so the window margin is
// the pill margin minus the gutter.
export const CAPSULE_GUTTER = 4;
export const CAPSULE_MARGIN = { right: 16 - CAPSULE_GUTTER, bottom: 48 - CAPSULE_GUTTER };

// The pill, and the Pending strip that grows below it (STRIP_GAP under the pill) while Segments wait.
export const PILL_HEIGHT = 44;
export const STRIP_HEIGHT = 30;
export const STRIP_GAP = 4;
// The Capsule window with the strip showing, in logical pixels. Placement reserves this height so
// the strip never lands on the status bar or past the window's bottom edge, and the pill never has
// to move when the strip appears.
export const CAPSULE_TALL_HEIGHT = PILL_HEIGHT + STRIP_GAP + STRIP_HEIGHT + 2 * CAPSULE_GUTTER;

// The height to keep free below a spot: the reported window, or the window with the strip if taller.
function reservedHeight(size, z) {
  return Math.max(size.height, Math.round(CAPSULE_TALL_HEIGHT * z));
}

/**
 * Where the Capsule window's top left goes so it sits CAPSULE_MARGIN in from the Herdr window's
 * bottom-right corner. `viewport` is in window pixels (`window.viewport_size()`), and so is `size`, the
 * Capsule window (pill plus gutter) as `on_size_change` reports it (already zoomed); only logical
 * values (the margin, the strip's room) are scaled by `zoom`. The pill sits high enough for the Pending
 * strip to fit where the margin starts. The result is in window pixels, as `openOverlay({ at })` takes them.
 * Null without a viewport.
 */
export function bottomRightAt({ viewport, zoom, size }) {
  if (!viewport || !(viewport.width > 0) || !(viewport.height > 0)) return null;
  const z = zoom > 0 ? zoom : 1;
  return {
    x: Math.max(0, Math.round(viewport.width - size.width - CAPSULE_MARGIN.right * z)),
    y: Math.max(0, Math.round(viewport.height - reservedHeight(size, z) - CAPSULE_MARGIN.bottom * z)),
  };
}

/**
 * Herdr reopens a Capsule window at the spot it was last dropped and never moves it back inside a
 * window that has since shrunk (or a Capsule that has since widened), so part of it can open off
 * screen. Returns the remembered `spot` (window pixels, its top left) moved just far enough to fit
 * inside `viewport`, with room for the Pending strip below the pill above the bottom margin, or null when it already fits or
 * either is unknown.
 */
export function insideAt({ spot, viewport, zoom, size }) {
  if (!spot || !viewport || !(viewport.width > 0) || !(viewport.height > 0)) return null;
  // `size` comes from on_size_change, so it is already in window pixels at any zoom.
  const fit = (value, room) => Math.max(0, Math.min(Math.round(value), Math.floor(room)));
  const x = fit(spot.x, viewport.width - size.width);
  // The strip ends no lower than CAPSULE_MARGIN above the bottom edge, as at the first placement, so
  // a status bar stays readable: dropped lower, the Capsule comes back up to that line on its next open.
  const z = zoom > 0 ? zoom : 1;
  const y = fit(spot.y, viewport.height - reservedHeight(size, z) - CAPSULE_MARGIN.bottom * z);
  return x === Math.round(spot.x) && y === Math.round(spot.y) ? null : { x, y };
}

/** A window's remembered spot from Herdr's `windows.json` (`places[key]` = [x, y]), or null. Voice only reads that file. */
export function rememberedSpot(text, key) {
  let place;
  try {
    place = JSON.parse(text)?.places?.[key];
  } catch {
    return null;
  }
  if (!Array.isArray(place) || !Number.isFinite(place[0]) || !Number.isFinite(place[1])) return null;
  return { x: place[0], y: place[1] };
}

/**
 * Where the current generation's Capsule is: the spot Herdr remembers for its key, else, for a
 * generation Voice opened itself and nobody has dragged since (Herdr records a spot only after a
 * drag), the `at` it was opened at. Null when neither is known.
 */
export function currentSpot(text, current) {
  const remembered = rememberedSpot(text, capsuleKey(current));
  if (remembered) return remembered;
  const at = Number(current?.gen) > 0 ? current?.at : null;
  return at && Number.isFinite(at.x) && Number.isFinite(at.y) ? { x: at.x, y: at.y } : null;
}

// Every shown copy of a mod receives every `voice.toggle`. The claim, kept in shared state under
// RECEIVER_KEY, names the one copy that acts: the Capsule (an overlay copy, named by its overlay id)
// that opened last. Docked copies (no overlay id) never act.
export const RECEIVER_KEY = "herdr-works.voice.receiver";

/** The claim after a copy opens: the newest Capsule takes it. */
export function receiverOnOpen(claim, copy) {
  return copy ? copy : claim ?? null;
}

/** The claim after a copy closes: released only if that copy held it. */
export function receiverOnClose(claim, copy) {
  return copy && claim === copy ? null : claim ?? null;
}

/** The claim when a copy renders: a Capsule takes a released claim. */
export function receiverOnRender(claim, copy) {
  return claim ? claim : copy ?? null;
}

export function actsOnCommands(claim, copy) {
  return Boolean(copy) && claim === copy;
}

// A layout switch closes windows, and a kept window only comes back in the layout it was opened in.
// The closing Capsule therefore opens itself again (see voice ADR 0002). Opening the same key replaces
// the open window, which closes that one too: a close within REOPEN_GUARD_MS of Voice's own open is
// such a replacement and must not open another, or the two would replace each other forever.
export const REOPEN_GUARD_MS = 1000;
export const LAST_OPEN_KEY = "herdr-works.voice.capsuleOpenedAt";

export function shouldReopenOnClose({ closingOnPurpose, lastOpenAt, now }) {
  if (closingOnPurpose) return false;
  return !(typeof lastOpenAt === "number" && now - lastOpenAt < REOPEN_GUARD_MS);
}

export const CAPSULE_KEY = "herdr-works.voice.capsule";

// Herdr ignores `openOverlay({ at })` for a window key it already remembers a spot for, and never
// moves a remembered spot back inside the window. To move the Capsule, Voice opens it under a fresh
// key, one generation later, at the spot it needs. The current generation and its spot live in
// shared state under CAPSULE_GEN_KEY; generation 0 is mod.json's own key (what the palette opens).
export const CAPSULE_GEN_KEY = "herdr-works.voice.capsuleGen";

/** The window key of the current generation (`current` = { gen, at } from shared state, or null). */
export function capsuleKey(current) {
  const gen = Number(current?.gen) || 0;
  return gen > 0 ? `${CAPSULE_KEY}.${gen}` : CAPSULE_KEY;
}

/** The next generation, opened at `at` (window pixels). */
export function movedCapsule(current, at) {
  return { gen: (Number(current?.gen) || 0) + 1, at };
}

/** A copy is stale when it was opened under another generation's key; it hands over to the current one. */
export function isStaleCopy(props, current) {
  return (props?.key ?? CAPSULE_KEY) !== capsuleKey(current);
}

/**
 * The Capsule window, as mod.json's `overlay` declares it, under the current generation's key and
 * at `at` (window pixels), else at the generation's own spot. Herdr uses either only while it
 * remembers no spot for the key. `props.key` tells the copy which key it was opened under.
 */
export function capsuleOverlay({ current = null, at = null } = {}) {
  const key = capsuleKey(current);
  const spec = { mod: "voice", kind: "window", frame: "none", key, keep: true, props: { key } };
  const spot = at ?? current?.at ?? null;
  return spot ? { ...spec, at: spot } : spec;
}

/**
 * Whether the Capsule draws nothing: "Show the button when idle" is off and nothing is happening.
 * A Dictation (started with the shortcut), the ✓ after a commit, words waiting for their Target
 * and the Set up offer all show it.
 */
export function capsuleHidden({ showWhenIdle, phase, setup, waiting, committed }) {
  return showWhenIdle === false && phase === "idle" && !setup && !waiting && !committed;
}

// Voice settings is its own mod (voice ADR 0005), so the palette, Arbor Settings and the Capsule's
// gear all open it whether or not a Capsule is open. Its dialog matches Arbor Settings' 580 x 640.
export const SETTINGS_MOD = "voice-settings";

export function settingsOverlay() {
  return { mod: SETTINGS_MOD, kind: "dialog", width: 580, height: 640 };
}

// The manual setup steps (no Homebrew) are a dialog of the voice mod, opened from the Capsule or
// from Voice settings.
export const SETUP_STEPS_VIEW = "setup-steps";

export function setupStepsOverlay() {
  return { mod: "voice", kind: "dialog", width: 560, height: 520, props: { view: SETUP_STEPS_VIEW } };
}
