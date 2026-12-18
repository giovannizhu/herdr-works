// Translation state of the Loupe's prose slots: the text each paragraph sends, its cache key,
// whether it is pending, translated, folded (Cost Breaker), or already in the Reading Language
// ("native"), and the deduplicated work list of cache misses shared with live-agent cards.
// GPUI-free; the Loupe Engine calls it after placing the slots.

import { isInLanguage, hasWords } from "./language.js";
import { joinRuns } from "./line-structure.js";
import { DEFAULT_PROTECTED_TERMS, findSpans } from "./shield.js";
import { cacheKey, termsVersion } from "./translation-cache.js";

export const DEFAULT_READING_LANGUAGE = "zh-CN";

// Cost Breaker: a paragraph longer than BREAKER_CHARS is translated only at its head and tail
// until the user asks for the rest, so one huge paragraph never costs a surprise.
const BREAKER_CHARS = 3500;
const PIECE_CHARS = 400;
// A cut backs off to a word boundary only this far; past it (CJK text has no spaces) it cuts hard.
const BOUNDARY_SLACK = 100;

/**
 * `{ head, middle, tail, remaining }` for a paragraph over the Cost Breaker, or null for one it
 * sends whole. `head` and `tail` are about PIECE_CHARS each, cut at whitespace when one is near;
 * `middle` is the text between them, sent only on Translate remaining, and `remaining` counts
 * its characters (the "Translate remaining (~N chars)" control).
 */
function breakParagraph(text) {
  const source = String(text ?? "");
  if (source.length <= BREAKER_CHARS) return null;
  let headEnd = PIECE_CHARS;
  const space = source.slice(0, PIECE_CHARS + 1).search(/\s\S*$/);
  if (space >= PIECE_CHARS - BOUNDARY_SLACK) headEnd = space;
  let tailStart = source.length - PIECE_CHARS;
  const after = source.slice(tailStart - 1).search(/\s/);
  if (after >= 0 && after <= BOUNDARY_SLACK) tailStart += after;
  const head = source.slice(0, headEnd).trim();
  const tail = source.slice(tailStart).trim();
  const middle = source.slice(headEnd, tailStart).trim();
  return { head, middle, tail, remaining: middle.length };
}

function lookup(translations, key) {
  if (!translations) return undefined;
  if (typeof translations.peek === "function") return translations.peek(key);
  if (typeof translations.get === "function") return translations.get(key);
  return Object.prototype.hasOwnProperty.call(translations, key) ? translations[key] : undefined;
}

/** `text` split into plain and shielded runs, finding each span the source had. */
function runsOf(text, spans) {
  const wanted = [...new Set(spans.map((span) => span.text))].sort((a, b) => b.length - a.length);
  const runs = [];
  let at = 0;
  let plain = "";
  while (at < text.length) {
    const hit = wanted.find((span) => text.startsWith(span, at));
    if (hit) {
      if (plain) runs.push({ text: plain, shielded: false });
      plain = "";
      runs.push({ text: hit, shielded: true });
      at += hit.length;
    } else {
      plain += text[at];
      at += 1;
    }
  }
  if (plain) runs.push({ text: plain, shielded: false });
  return runs;
}

/** Whether `key` is in the user's "Translate remaining" list (a Set or an array). */
function isUnfolded(unfolded, key) {
  if (!unfolded) return false;
  return typeof unfolded.has === "function" ? unfolded.has(key) : Array.isArray(unfolded) && unfolded.includes(key);
}

/**
 * Whether a prose slot still needs translation work (used by streaming settle detection so
 * live-agent projection does not inspect internal Cost Breaker fold structures).
 */
export function isPendingTranslation(slot) {
  if (slot?.kind !== "prose") return false;
  if (slot.state === "pending") return true;
  return slot.state === "folded" && !(slot.fold?.head?.runs && slot.fold?.tail?.runs);
}

/** Every cache key under which `slot` may have queued translation work (whole slot or fold pieces). */
export function slotWorkKeys(slot) {
  if (!slot) return [];
  const keys = [];
  if (slot.key) keys.push(slot.key);
  if (slot.fold) {
    for (const piece of [slot.fold.head, slot.fold.middle, slot.fold.tail]) {
      if (piece?.key) keys.push(piece.key);
    }
  }
  return keys;
}

/**
 * Shared read-direction lookup and deduplicated work-queue builder for both regular Translation
 * Slots and live-agent cards. Owns Reading Language matching, Protected Term versioning, cache
 * lookup (cache, Map, or plain object), and work-queue deduplication.
 */
export function createSlotResolver(snapshot, initialWork = []) {
  const targetLang = snapshot?.languages?.reading || DEFAULT_READING_LANGUAGE;
  const terms = Array.isArray(snapshot?.protectedTerms) ? snapshot.protectedTerms : DEFAULT_PROTECTED_TERMS;
  const version = termsVersion(terms);
  const translations = snapshot?.translations;
  const work = [...initialWork];
  const listed = new Set(work.map((item) => item.key));

  const enqueue = (text, key) => {
    if (listed.has(key)) return;
    listed.add(key);
    work.push({ key, text, direction: "read", targetLang });
  };

  const resolveText = (text, { queue = true, checkNative = true } = {}) => {
    if (checkNative && (!hasWords(text) || isInLanguage(text, targetLang))) {
      return { native: true, key: null, translated: null };
    }
    const key = cacheKey({ text, direction: "read", targetLang }, version);
    const found = lookup(translations, key);
    if (typeof found === "string") return { native: false, key, translated: found };
    if (queue) enqueue(text, key);
    return { native: false, key, translated: null };
  };

  const resolveRuns = (text, options) => {
    const hit = resolveText(text, options);
    return {
      ...hit,
      runs: typeof hit.translated === "string" ? runsOf(hit.translated, findSpans(text, terms)) : null,
    };
  };

  return { work, enqueue, resolveText, resolveRuns };
}

/**
 * Adds `key`, `state`, and (when translated) `runs` to each prose slot, and lists the work:
 * `{ slots, work: [{ key, text, direction: "read", targetLang }] }`.
 * A paragraph over the Cost Breaker is `folded`: only its head and tail are sent, and
 * `slot.fold` is `{ remaining, head, middle, tail }`, each `{ key, runs }` (`runs` null while
 * pending). Once `snapshot.unfolded` lists its key, the middle is sent too, the slot stays
 * `pending` (keeping `fold`) until all three have arrived, then shows them joined.
 * A paragraph on a `rows.cutTop` / `rows.cutBottom` edge stays pending and lists no work.
 * `snapshot.languages.reading`, `snapshot.protectedTerms`, and `snapshot.translations`
 * (a cache, a Map, or a plain object of key to text) are read.
 */
export function translateSlots(slots, rows, snapshot) {
  const resolver = createSlotResolver(snapshot);
  const from = Number(rows?.from) || 0;
  const end = from + (Array.isArray(rows?.rows) ? rows.rows.length : 0);
  // A paragraph on an edge the read could not close (segmenter.js) is only a fragment.
  const cut = (slot) => (rows?.cutTop && slot.rowFrom <= from) || (rows?.cutBottom && slot.rowTo >= end);
  const out = slots.map((slot) => {
    if (slot.kind !== "prose") return slot;
    const text = typeof slot.text === "string" ? slot.text : "";
    const whole = resolver.resolveRuns(text, { queue: false });
    if (whole.native) return { ...slot, state: "native" };
    if (whole.runs) return { ...slot, key: whole.key, state: "translated", runs: whole.runs };
    if (cut(slot)) return { ...slot, key: whole.key, state: "pending" };
    const broken = breakParagraph(text);
    if (broken) {
      const piece = (pieceText, queue = true) => {
        const { key, runs } = resolver.resolveRuns(pieceText, { queue, checkNative: false });
        return { key, runs };
      };
      // Translate remaining sends only the middle; head and tail were billed already.
      const unfolded = isUnfolded(snapshot?.unfolded, whole.key);
      const fold = {
        remaining: broken.remaining,
        head: piece(broken.head),
        middle: piece(broken.middle, unfolded),
        tail: piece(broken.tail),
      };
      if (!unfolded) return { ...slot, key: whole.key, state: "folded", fold };
      if (!fold.head.runs || !fold.middle.runs || !fold.tail.runs) return { ...slot, key: whole.key, state: "pending", fold };
      return { ...slot, key: whole.key, state: "translated", runs: joinRuns([fold.head.runs, fold.middle.runs, fold.tail.runs]) };
    }
    resolver.enqueue(text, whole.key);
    return { ...slot, key: whole.key, state: "pending" };
  });
  return { slots: out, work: resolver.work };
}
