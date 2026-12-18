// Shielded Spans: the parts of a paragraph that must come back from translation verbatim
// (inline code, URLs, paths, flags, SCREAMING_SNAKE names, code identifiers, Protected Terms).
// Spans travel to Google as short non-digit placeholder tags inside `format: html`; a bare digit
// placeholder made ZH to EN translations insert "code " before it. GPUI-free.

export const DEFAULT_PROTECTED_TERMS = Object.freeze(["Herdr", "GPUI", "Arbor", "Ghostty", "worktree", "JSON", "API", "CLI", "SSH", "PR", "ADR"]);

// Abbreviations that look like dotted identifiers but are prose.
const PROSE_DOTTED = new Set(["e.g", "i.e", "a.m", "p.m", "vs", "etc"]);

const PATTERNS = [
  /`[^`\n]+`/g, // inline code
  /\bhttps?:\/\/[^\s<>"'`]+/g, // URLs
  /(?<![\w.~@-])(?:~|\.{1,2})?\/[\w.@-]+(?:\/[\w.@-]*)*/g, // absolute and dot-relative paths, starting a token ("and/or" is prose)
  /\b[\w.@-]+(?:\/[\w.@-]+)+/g, // relative paths (filtered below)
  /(?<![\w-])--?[A-Za-z][\w-]*/g, // CLI flags
  /\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\b/g, // SCREAMING_SNAKE
  /\b[A-Za-z_$][\w$-]*(?:\.[A-Za-z_$][\w$-]*)+(?:\(\))?/g, // dotted names, file names, member calls
  /\b[A-Za-z_$][\w$]*\(\)/g, // calls
  /\b[a-z][a-z0-9]*(?:[A-Z][a-z0-9]*)+\b/g, // camelCase
  /\b[A-Z][a-z0-9]+(?:[A-Z][a-z0-9]*)+\b/g, // PascalCase with an inner capital
  /\b[a-z][a-z0-9]*(?:_[a-z0-9]+)+\b/g, // snake_case
];

const TRAILING_PUNCTUATION = /[.,;:!?)\]}'"]$/;

/** Drops a sentence's closing punctuation, keeping brackets the span itself opened. */
function trimTrailing(value) {
  let out = value;
  while (TRAILING_PUNCTUATION.test(out)) {
    const last = out[out.length - 1];
    const open = { ")": "(", "]": "[", "}": "{" }[last];
    if (open && out.split(open).length > out.split(last).length - 1) break;
    out = out.slice(0, -1);
  }
  return out;
}

function keep(match) {
  const text = match.text;
  if (text.includes("/") && !/^(?:~|\.{0,2}\/|https?:)/.test(text)) {
    // A relative path needs a file extension or at least two separators ("and/or" is prose).
    if (!/\.[A-Za-z0-9]{1,6}$/.test(text) && (text.match(/\//g) ?? []).length < 2) return false;
  }
  if (/^[A-Za-z_$][\w$-]*(?:\.[A-Za-z_$][\w$-]*)+$/.test(text) && PROSE_DOTTED.has(text.toLowerCase())) return false;
  return text.length > 1;
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Shielded Spans in `text`, sorted, non-overlapping: `[{ start, end, text }]`. */
export function findSpans(text, protectedTerms = DEFAULT_PROTECTED_TERMS) {
  const source = String(text ?? "");
  const found = [];
  const collect = (regex) => {
    for (const m of source.matchAll(regex)) {
      let value = m[0];
      // A sentence's closing punctuation is not part of a URL or path.
      if (!value.startsWith("`")) value = trimTrailing(value);
      if (value) found.push({ start: m.index, end: m.index + value.length, text: value });
    }
  };
  PATTERNS.forEach(collect);
  const terms = [...new Set((protectedTerms ?? []).map((t) => String(t).trim()).filter(Boolean))];
  terms.sort((a, b) => b.length - a.length);
  if (terms.length) collect(new RegExp(`(?<![\\w-])(?:${terms.map(escapeRegExp).join("|")})(?![\\w-])`, "gi"));
  found.sort((a, b) => a.start - b.start || b.end - a.end);
  const spans = [];
  for (const span of found) {
    if (!keep(span)) continue;
    const last = spans[spans.length - 1];
    if (last && span.start < last.end) continue;
    spans.push(span);
  }
  return spans;
}

const escapeHtml = (text) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

const tag = (n) => `<b translate="no">Z${n}</b>`;

/** `text` as the html Google receives: prose escaped, spans as placeholders, rows as `<br>`. */
export function toHtml(text, spans) {
  let out = "";
  let at = 0;
  spans.forEach((span, n) => {
    out += escapeHtml(text.slice(at, span.start)) + tag(n);
    at = span.end;
  });
  out += escapeHtml(text.slice(at));
  return out.replace(/\r?\n/g, "<br>");
}

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'", nbsp: " " };

function unescapeHtml(text) {
  return text.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (whole, name) => {
    if (name[0] === "#") {
      const code = name[1] === "x" || name[1] === "X" ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : whole;
    }
    return ENTITIES[name] ?? whole;
  });
}

const PLACEHOLDER = /<b\b[^>]*>\s*Z(\d+)\s*<\/b>/g;

/**
 * Plain text from Google's html: placeholders back to their spans (in whatever order the
 * translation put them), `<br>` to newlines, entities unescaped. `sentHtml` is what was sent,
 * so a "code " Google inserted before a placeholder is dropped unless the source had it.
 */
export function fromHtml(html, spans, sentHtml = "") {
  const hadCodeBefore = new Set();
  for (const m of sentHtml.matchAll(PLACEHOLDER)) {
    if (/\bcode\s*$/i.test(sentHtml.slice(0, m.index))) hadCodeBefore.add(Number(m[1]));
  }
  const used = new Set();
  const marker = (n) => `\u0000${n}\u0000`;
  let text = String(html ?? "").replace(/(\bcode\s+)?<b\b[^>]*>\s*Z(\d+)\s*<\/b>/gi, (whole, code, digits) => {
    const n = Number(digits);
    if (!spans[n]) return whole;
    used.add(n);
    return (code && hadCodeBefore.has(n) ? code : "") + marker(n);
  });
  text = text.replace(/<br\s*\/?>/gi, "\n").replace(/<\/?[a-zA-Z][^>]*>/g, "");
  text = unescapeHtml(text);
  text = text.replace(/\u0000(\d+)\u0000/g, (_m, digits) => spans[Number(digits)].text);
  const lost = spans.filter((_span, n) => !used.has(n)).map((span) => span.text);
  return lost.length ? `${text} ${lost.join(" ")}` : text;
}
