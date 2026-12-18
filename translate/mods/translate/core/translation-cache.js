// The local translation cache: an LRU map from cache key to translated text, so re-reading a
// paragraph is free. Keys are shared with the Loupe Engine, which looks translations up by the
// same key it puts on each work item. GPUI-free; the runtime persists `toJSON()`.

export const MAX_ENTRIES = 2000;
// About 2 MB of keys and translations, counted as UTF-8 bytes.
export const MAX_BYTES = 2 * 1024 * 1024;

/** UTF-8 byte length of `text` (no TextEncoder in every runtime). */
function utf8Length(text) {
  let bytes = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff) {
      bytes += 4;
      i += 1;
    } else bytes += 3;
  }
  return bytes;
}

/** cyrb53: a fast, well-mixed 53-bit string hash, as 14 hex digits. */
function hash(text) {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16).padStart(14, "0");
}

/**
 * Text as the cache sees it: spacing inside a line is one space and trailing blanks go, but
 * Line Structure (line breaks, indentation, markers) is kept, since it changes what is shown.
 */
export function normalizeText(text) {
  return String(text ?? "")
    .split(/\r?\n/)
    .map((line) => line.replace(/\s+$/, "").replace(/(\S)\s+/g, "$1 "))
    .filter((line) => line !== "")
    .join("\n");
}

/** A version stamp for a Protected Terms list; changing the list changes every key. */
export function termsVersion(terms) {
  const list = [...new Set((terms ?? []).map((t) => String(t).trim()).filter(Boolean))].sort();
  return hash(list.join("\n"));
}

/** The cache key of `{ text, direction, targetLang }` under a Protected Terms version. */
export function cacheKey({ text, direction, targetLang }, version) {
  return hash([normalizeText(text), direction, targetLang, version].join("\u0001"));
}

/**
 * `createTranslationCache({ entries?: [[key, text]], maxEntries?, maxBytes? })`: least recently
 * used entries go first once either bound is passed (the newest entry always stays).
 */
export function createTranslationCache({ entries = [], maxEntries = MAX_ENTRIES, maxBytes = MAX_BYTES } = {}) {
  const map = new Map();
  const bound = Math.max(1, Number(maxEntries) || MAX_ENTRIES);
  const byteBound = Math.max(1, Number(maxBytes) || MAX_BYTES);
  const sizeOf = (key, value) => utf8Length(key) + utf8Length(value);
  let bytes = 0;
  let changed = 0;

  function remove(key) {
    if (!map.has(key)) return;
    bytes -= sizeOf(key, map.get(key));
    map.delete(key);
  }

  function set(key, value) {
    remove(key);
    map.set(key, value);
    bytes += sizeOf(key, value);
    while (map.size > bound || (bytes > byteBound && map.size > 1)) remove(map.keys().next().value);
    changed += 1;
  }

  for (const entry of Array.isArray(entries) ? entries : []) {
    if (Array.isArray(entry) && typeof entry[0] === "string" && typeof entry[1] === "string") set(entry[0], entry[1]);
  }
  changed = 0;

  return {
    /** The cached text, marked most recently used; undefined on a miss. */
    get(key) {
      if (!map.has(key)) return undefined;
      const value = map.get(key);
      map.delete(key);
      map.set(key, value);
      return value;
    },
    /** Marks every cached key in `keys` most recently used, in order (what the Loupe shows). */
    touch(keys) {
      for (const key of Array.isArray(keys) ? keys : []) {
        if (!map.has(key)) continue;
        const value = map.get(key);
        map.delete(key);
        map.set(key, value);
      }
    },
    /** The cached text without touching recency (for rendering lookups). */
    peek(key) {
      return map.get(key);
    },
    set,
    get size() {
      return map.size;
    },
    /** UTF-8 bytes of every key and translation held. */
    get bytes() {
      return bytes;
    },
    /** Drops every entry (Settings › Clear cache). */
    clear() {
      map.clear();
      bytes = 0;
      changed += 1;
    },
    /** Grows on every write; the runtime saves when it moves. */
    get revision() {
      return changed;
    },
    toJSON() {
      return [...map.entries()];
    },
  };
}
