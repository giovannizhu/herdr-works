// Line Structure: the hard line breaks, list markers, and indentation of a Translation Slot, kept
// through translation (ADR 0001 leaves no colours or styles, but the shape of the text survives).
// A slot's text is one line per hard line, each `indent + marker + body`; Soft Wraps (the
// terminal's own `wrapped` rows and the rows an agent wrapped itself at the terminal width) flow
// inside a body. Only bodies are translated; the prefix is put back as it was. GPUI-free.

// A list or agent marker that opens a line: "- ", "* ", "• ", "⏺ ", "1. ", "2) ".
const MARKER = /^([-*+•●⏺◦▪‣]|\d{1,3}[.)])[^\S\n]+/;
// Canonical East Asian wide / full-width character ranges: two cells wide in a terminal, 1em in
// prose estimation, and line-breakable with no space between adjacent wide characters.
const WIDE_RANGES =
  "\\u1100-\\u115f\\u2e80-\\u303e\\u3041-\\u33ff\\u3400-\\u4dbf\\u4e00-\\u9fff" +
  "\\ua960-\\ua97f\\uac00-\\ud7a3\\uf900-\\ufaff\\ufe30-\\ufe4f\\uff00-\\uff60\\uffe0-\\uffe6";
const WIDE = new RegExp(`[${WIDE_RANGES}]`);
// Wrappable pieces inside one line (no newlines): each wide character or narrow word with its
// trailing inline whitespace, or a leading run of inline whitespace.
const PIECE = new RegExp(`[${WIDE_RANGES}][^\\S\\n]*|[^\\s${WIDE_RANGES}]+[^\\S\\n]*|[^\\S\\n]+`, "g");
// Agents wrap a little short of the terminal's last column (a margin, a scrollbar gutter).
export const WRAP_SLACK = 4;
// Prefixes are drawn in the terminal's monospace font, one cell per character.
export const PREFIX_EM = 0.6;

/** Whether `ch` is a wide (2-cell / CJK / full-width) character. */
export function isWideChar(ch) {
  return WIDE.test(String(ch ?? ""));
}

/** `line` as `{ prefix, body }`: its indentation and any list marker, then the text to translate. */
export function splitLine(line) {
  const text = String(line ?? "");
  const indent = text.length - text.trimStart().length;
  const marker = text.slice(indent).match(MARKER)?.[0] ?? "";
  const prefix = text.slice(0, indent + marker.length);
  return { prefix, body: text.slice(prefix.length) };
}

/** Whether `line` opens with a list or agent marker. */
export function hasMarker(line) {
  return MARKER.test(String(line ?? "").trimStart());
}

/** Cells `text` takes in the terminal. */
export function cellWidth(text) {
  let cells = 0;
  for (const ch of String(text ?? "")) cells += isWideChar(ch) ? 2 : 1;
  return cells;
}

/** The first word of `text` a terminal would have to fit: a wide character alone, else up to a space. */
function firstWord(text) {
  const first = [...text][0] ?? "";
  if (isWideChar(first)) return first;
  return text.match(/^[^\s]+/)?.[0] ?? "";
}

/**
 * Whether a hard row break after a row `used` cells wide, before a row whose text is `next`,
 * only wrapped text at `width` columns: the next row's first word would not have fit.
 */
export function isSoftWrap(used, next, width) {
  const word = firstWord(String(next ?? "").trimStart());
  return word !== "" && used + 1 + cellWidth(word) > width - WRAP_SLACK;
}

/** Separator between two adjacent wrapped/split pieces: none when wide meets wide, else a space. */
function joinSeparator(before, after) {
  const left = String(before ?? "");
  const right = String(after ?? "");
  if (!left || !right) return "";
  return isWideChar(left.slice(-1)) && isWideChar(right[0]) ? "" : " ";
}

/** `before` and `after` joined the way a Soft Wrap joins them: a space unless wide meets wide. */
export function joinWrapped(before, after) {
  if (!before) return after;
  if (!after) return before;
  return `${before}${joinSeparator(before, after)}${after}`;
}

/** Runs of consecutive pieces of one paragraph, a space between them unless wide meets wide. */
export function joinRuns(pieces) {
  const out = [];
  for (const runs of pieces) {
    if (!runs?.length) continue;
    const before = out.length ? out[out.length - 1].text : "";
    const after = runs[0].text;
    const sep = joinSeparator(before, after);
    if (sep) out.push({ text: sep, shielded: false });
    out.push(...runs);
  }
  return out;
}

/**
 * The slot text for logical lines `[{ text, used, width }]` (`used`: cells the line's last row
 * takes; `width`: the columns it wrapped at): a line continues the one before (a Soft Wrap) when
 * it has no marker, starts at that line's content column, and its first word would not have fit.
 */
export function structuredText(lines) {
  const out = [];
  for (const line of lines) {
    const text = line.text.trimEnd();
    if (!text.trim()) continue;
    const { prefix, body } = splitLine(text);
    const last = out[out.length - 1];
    if (last && !hasMarker(text) && prefix.length === last.column && isSoftWrap(last.used, body, last.width)) {
      last.body = joinWrapped(last.body, body.trim());
      last.used = line.used;
      last.width = line.width;
      continue;
    }
    out.push({ prefix, body: body.trim(), column: prefix.length, used: line.used, width: line.width });
  }
  return out.map((line) => line.prefix + line.body).join("\n");
}

/**
 * `text` as `{ body, prefixes }`: the words Google is sent, one line per line, and each line's
 * prefix kept back from it.
 */
export function bodiesOf(text) {
  const lines = String(text ?? "").split("\n").map(splitLine);
  return { body: lines.map((line) => line.body.trim()).join("\n"), prefixes: lines.map((line) => line.prefix) };
}

/**
 * A translation of `bodiesOf(...).body` with each line's prefix put back. When Google returned a
 * different number of lines, only the first prefix is placed rather than guessing the rest.
 */
export function withPrefixes(translated, prefixes) {
  if (prefixes.length < 2 && !prefixes[0]) return translated;
  const lines = String(translated ?? "").split("\n").map((line) => line.trim());
  if (lines.length === prefixes.length) return lines.map((line, i) => prefixes[i] + line).join("\n");
  return (prefixes[0] ?? "") + lines.join("\n");
}

/** Width in px of a line prefix drawn at `fontSize`. */
export function prefixWidth(prefix, fontSize) {
  return cellWidth(prefix) * PREFIX_EM * fontSize;
}

/** Breaks one line's body runs into wrappable `{ text, shielded }` pieces; Shielded Spans stay whole. */
function wrapLinePieces(runs) {
  const out = [];
  for (const run of runs) {
    if (run.shielded) {
      out.push({ text: run.text, shielded: true });
      continue;
    }
    for (const match of String(run.text ?? "").matchAll(PIECE)) {
      out.push({ text: match[0], shielded: false });
    }
  }
  return out;
}

/**
 * Translated runs `[{ text, shielded }]` (or a plain string) laid out into Line Structure lines
 * `[{ prefix, indent, marker, pieces }]`: one entry per hard newline, each line's indentation
 * and list/agent marker separated from its wrappable `{ text, shielded }` pieces. Shared by
 * overflow height estimation and GPUI translated-text rendering so wrapping cannot drift.
 */
export function layoutLines(input) {
  const runs = typeof input === "string" ? [{ text: input, shielded: false }] : Array.isArray(input) ? input : [];
  const lines = [[]];
  for (const run of runs) {
    const parts = String(run.text ?? "").split("\n");
    parts.forEach((part, i) => {
      if (i > 0) lines.push([]);
      if (part) lines[lines.length - 1].push({ text: part, shielded: Boolean(run.shielded) });
    });
  }
  return lines.map((line) => {
    const lead = line[0] && !line[0].shielded ? line[0].text : "";
    const { prefix } = splitLine(lead);
    if (!prefix) return { prefix: "", indent: "", marker: "", pieces: wrapLinePieces(line) };
    const indent = prefix.slice(0, prefix.length - prefix.trimStart().length);
    const marker = prefix.trim();
    const rest = lead.slice(prefix.length);
    const bodyRuns = rest ? [{ ...line[0], text: rest }, ...line.slice(1)] : line.slice(1);
    return { prefix, indent, marker, pieces: wrapLinePieces(bodyRuns) };
  });
}
