// Single terminal-row reading and segmentation seam (ADR 0001). Owns row-text extraction,
// read-window limits, box-frame stripping, paragraph boundary expansion, Passthrough Slot
// classification, and blocked-menu detection behind one interface so a transcript-backed source
// could replace plain-screen heuristics later. Plain cells only (never colour). GPUI-free.

import { cellWidth, structuredText } from "./line-structure.js";

// terminalRows() returns at most this many rows per call.
export const READ_LIMIT = 128;
// Extra rows read above and below the screen so paragraphs cut by its edge stay whole.
const READ_MARGIN = 24;
// How far past each window edge a read may grow looking for a paragraph boundary.
export const MAX_EXTRA_ROWS = 3 * READ_LIMIT;

const FENCE = /^\s*(`{3,}|~{3,})(.*)$/;

function parseFence(text) {
  const m = text.match(FENCE);
  if (!m) return null;
  const marker = m[1];
  const info = m[2].trim();
  if (marker[0] === "`" && info.includes("`")) return null;
  return { char: marker[0], len: marker.length, info };
}

function closesFence(candidate, opener) {
  return Boolean(candidate && opener)
    && candidate.char === opener.char
    && candidate.len >= opener.len
    && candidate.info === "";
}
// A diff header or hunk header: everything from here to the end of the paragraph is the diff.
const DIFF_START = /^(diff --git |@@ -\d+(,\d+)? \+\d+(,\d+)? @@|--- (a\/|\/dev\/null)|\+\+\+ (b\/|\/dev\/null)|index [0-9a-f]{7,}\.\.[0-9a-f]{7,})/;
// A stack frame or traceback header: the whole paragraph is the trace, headline included.
const TRACE = /^(\s+at \S.*(:\d+(:\d+)?\)?|\(native\)|<anonymous>\)?)\s*$|\s*Traceback \(most recent call last\):|\s+File ".+", line \d+)/;

// Lines that are never prose on their own: a horizontal rule, an agent's spinner status
// ("✻ Pondering… (esc to interrupt)", "• Working (8s • esc to interrupt)", "⠹ Installing..."),
// or an input prompt.
const LINE_PASSTHROUGH = [
  /^\s*([-─━═_*~=·•]\s*){3,}$/,
  /\besc to interrupt\b/i,
  /^\s*[\u2800-\u28ff]\s/,
  /^\s*[✻✽✶✳✢✣✤✥*·]\s+\S+(…|\.\.\.)/,
  // Shell and agent input prompts: "$ cmd", "❯ cmd", "> text", "dev@box:~/app$ cmd", "➜  app".
  // A numbered choice ("❯ 1. Yes") is a menu, not a prompt.
  /^\s*[$%❯›➜>λ](\s*$|\s+(?!\d+[.)]\s))/,
  /^[\w.-]+@[\w.-]+[:\s]\S*\s?[$#%]\s/,
  // Compact tool summaries: "⏺ Read(src/a.js)", "  ⎿  Read 12 lines", "  └ Read a.js",
  // "… +14 lines (ctrl+r to expand)", "─ Worked for 12s ───".
  /^\s*[⏺●]\s*[A-Z][\w.:-]*\(.*\)\s*$/,
  /^\s*[⏺●]\s*\S.*\(MCP\)/,
  /^\s*[⎿└├│]\s/,
  /\(ctrl\+\w+ to \w+/i,
  /^\s*[─━═]+\s.*\s[─━═]{3,}\s*$/,
  // The top or bottom edge of a box ("╭───╮", "└───┘").
  /^\s*[╭┌╔┏╰└╚┗][─━═]/,
];
// A Codex action header ("• Ran npm test", "• Edited a.js (+1 -1)", "• Explored"). It is a tool
// summary only when its output follows, it carries a line count, or it is the bare verb, so prose
// such as "• Read the failing test first" stays prose.
const CODEX_ACTION = /^\s*•\s+(Ran|Edited|Explored|Read|Searched|Listed|Updated|Added|Deleted|Created|Called|Waited|Wrote|Viewed)\b/;
const CODEX_ACTION_ALONE = /^\s*•\s+\w+\s*$|\(\+\d+ -\d+\)\s*$/;

// A list or agent bullet that opens a line of prose: "- ", "1. ", "⏺ ", "• ".
const BULLET = /^([-*+•●⏺]|\d+[.)])\s+/;
// Code is indented at least this far past the prose it follows.
const CODE_INDENT = 4;

// A framed row ("│ text │"): the text between the side borders, minus one padding space.
const FRAMED = /^\s*[│┃║](.*?)[│┃║]\s*$/;

// Blocked-menu patterns (Claude Code `❯ 1. Yes`, Codex `› 1. Yes, proceed (y)`).
const CHOICE = /^(\s*)(?:[❯›>▸➜→]\s*)?(\d)[.)]\s+(\S.*?)\s*$/;
const KEY_HINT = /\s*\((?:shift\+tab|esc|tab|enter|ctrl\+\w+)\)\s*$/i;
const EDGE = /^\s*([╭┌╔┏╰└╚┗][─━═]|[─━═]{3,})/;
// How far above the menu its question may sit (Codex leaves the command and blank rows between).
const PROMPT_REACH = 8;

const num = (value, fallback) => (Number.isFinite(Number(value)) ? Number(value) : fallback);
const indentOf = (text) => text.length - text.trimStart().length;

function rawRowText(row) {
  const cells = Array.isArray(row?.cells) ? row.cells : [];
  return cells.map((cell) => (cell?.text ? cell.text : " ")).join("");
}

/** Plain text of one `terminalRows()` row, trailing blanks trimmed. */
export function rowText(row) {
  return rawRowText(row).trimEnd();
}

/** A framed row's inner text; any other row unchanged. */
function unframed(text) {
  const inner = text.match(FRAMED)?.[1];
  return inner === undefined ? text : inner.replace(/^ /, "").trimEnd();
}

/**
 * Which rows to pass to `terminalRows()`: the visible rows plus a margin, inside the history
 * and the read limit. On the alternate screen (`scroll` null) the bottom `screenRows` rows.
 */
export function readWindow(scroll, total, screenRows = 0) {
  const rowsTotal = Math.max(0, num(total, num(scroll?.total, 0)));
  if (!scroll) {
    const count = Math.min(READ_LIMIT, rowsTotal, Math.max(0, Math.floor(num(screenRows, 0))));
    return { from: rowsTotal - count, count };
  }
  const offset = Math.max(0, num(scroll.offset, 0));
  const len = Math.max(0, num(scroll.len, 0));
  const margin = Math.max(0, Math.min(READ_MARGIN, Math.floor((READ_LIMIT - len) / 2)));
  const from = Math.max(0, offset - margin);
  const to = Math.min(rowsTotal, offset + len + margin, from + READ_LIMIT);
  return { from, count: Math.max(0, to - from) };
}

/**
 * Marks every paragraph boundary in `rows[start..end)` using the same fence and blank-row rules
 * as `blocksOf`: a blank row (after frame stripping) that neither continues a wrapped row nor sits
 * inside a fenced code block. Also reports any unclosed `openFence` and the `firstFence` seen.
 */
function scanBoundaries(rows, start = 0, end = rows.length) {
  const isBoundary = new Array(rows.length).fill(false);
  let openFence = null;
  let firstFence = null;
  for (let i = start; i < end; i += 1) {
    const text = unframed(rowText(rows[i]));
    const marker = parseFence(text);
    if (marker) {
      if (!firstFence) firstFence = marker;
      if (openFence) {
        if (closesFence(marker, openFence)) openFence = null;
      } else {
        openFence = marker;
      }
      continue;
    }
    const continues = i > start && Boolean(rows[i - 1]?.wrapped);
    if (!openFence && text.trim() === "" && !continues) {
      isBoundary[i] = true;
    }
  }
  return { isBoundary, openFence, firstFence };
}

/**
 * The rows of `window` (`{ from, count }`) grown to paragraph boundaries:
 * `{ from, total, rows, cutTop, cutBottom }`, or null when the first read fails. `cutTop` /
 * `cutBottom` mark an edge still inside a paragraph after MAX_EXTRA_ROWS (or a failed read).
 * Blank rows inside fenced code blocks never act as boundaries, matching classification.
 */
export function readParagraphs(read, window, { total, maxExtra = MAX_EXTRA_ROWS } = {}) {
  const first = read(window.from, window.count);
  if (!first || !Array.isArray(first.rows)) return null;
  const rowsTotal = Number.isFinite(first.total) ? first.total : Number(total) || 0;
  if (!first.rows.length) return { from: window.from, total: rowsTotal, rows: [], cutTop: false, cutBottom: false };
  let from = window.from;
  let rows = first.rows.slice();
  const windowEnd = window.from + first.rows.length;
  let cutTop = false;
  let cutBottom = false;

  const findTop = () => {
    const { isBoundary } = scanBoundaries(rows);
    const edge = window.from - from;
    for (let i = edge; i >= 0; i -= 1) {
      if (isBoundary[i]) return i;
    }
    return -1;
  };

  const findBottom = (start) => {
    const { isBoundary } = scanBoundaries(rows, start);
    const last = Math.max(start, windowEnd - 1 - from);
    for (let i = last; i < rows.length; i += 1) {
      if (isBoundary[i]) return i;
    }
    return -1;
  };

  const readAbove = () => {
    const grown = window.from - from;
    if (from === 0 || grown >= maxExtra) return false;
    const count = Math.min(READ_LIMIT, from, maxExtra - grown);
    const above = read(from - count, count);
    if (!above || !Array.isArray(above.rows) || above.rows.length !== count) return false;
    rows = [...above.rows, ...rows];
    from -= count;
    return true;
  };

  // Up: the window's first row has to sit at a boundary (or at row 0).
  const growUpToBoundary = () => {
    cutTop = false;
    let topAt = findTop();
    while (topAt < 0 && from > 0) {
      if (!readAbove()) {
        cutTop = true;
        break;
      }
      topAt = findTop();
    }
    return topAt >= 0 ? topAt : 0;
  };

  // Down: the window's last row has to sit at a boundary (or the terminal's last row).
  const growDownToBoundary = (start) => {
    cutBottom = false;
    let bottomAt = -1;
    for (;;) {
      bottomAt = findBottom(start);
      if (bottomAt >= 0) break;
      const end = from + rows.length;
      if (end >= rowsTotal) break;
      const grown = end - windowEnd;
      if (grown >= maxExtra) {
        cutBottom = true;
        break;
      }
      const below = read(end, Math.min(READ_LIMIT, rowsTotal - end, maxExtra - grown));
      if (!below || !Array.isArray(below.rows) || !below.rows.length) {
        cutBottom = true;
        break;
      }
      rows = [...rows, ...below.rows];
    }
    return bottomAt >= 0 ? bottomAt + 1 : rows.length;
  };

  let sliceStart = growUpToBoundary();
  let sliceEnd = growDownToBoundary(sliceStart);

  // If the slice ends with an unpaired fence or starts with a bare closing-style fence, a fence
  // may have opened above `from` (including when an unclosed streaming fence below cancels parity).
  // Grow upward within `maxExtra` to recover a matching opener; if none exists, keep the saved read.
  const sliceScan = scanBoundaries(rows, sliceStart, sliceEnd);
  if (from > 0 && (sliceScan.openFence || sliceScan.firstFence?.info === "")) {
    const saved = { from, rows, sliceStart, sliceEnd, cutTop, cutBottom };
    const anchor = from + sliceStart;
    let recovered = false;
    while (readAbove()) {
      const aboveFence = scanBoundaries(rows, 0, anchor - from).openFence;
      if (aboveFence && (!sliceScan.firstFence || closesFence(sliceScan.firstFence, aboveFence))) {
        recovered = true;
        break;
      }
    }
    if (recovered) {
      sliceStart = growUpToBoundary();
      if (!sliceScan.openFence && cutTop && !saved.cutTop) {
        ({ from, rows, sliceStart, sliceEnd, cutTop, cutBottom } = saved);
      } else {
        sliceEnd = growDownToBoundary(sliceStart);
      }
    } else {
      ({ from, rows, sliceStart, sliceEnd, cutTop, cutBottom } = saved);
    }
  }

  return {
    from: from + sliceStart,
    total: rowsTotal,
    rows: rows.slice(sliceStart, sliceEnd),
    cutTop,
    cutBottom,
  };
}

/** The column where a prose line's words start, past its indent and any bullet. */
function contentStart(text) {
  const rest = text.slice(indentOf(text));
  return indentOf(text) + (rest.match(BULLET)?.[0].length ?? 0);
}

/** Whether a line indented four or more spaces is prose: a nested list item or a hanging indent. */
function indentedProse(text, previous) {
  const rest = text.trimStart();
  if (BULLET.test(rest) && /^\p{L}/u.test(rest.replace(BULLET, ""))) return true;
  return previous?.kind === "prose" && indentOf(text) <= contentStart(previous.text);
}

/**
 * One entry per row: its absolute index, its text with any frame stripped, the row as shown
 * (`raw`), whether it wraps into the next row, and for Soft Wrap detection the cells its text
 * takes (`used`) and the columns it had (`width`: the terminal's, or a frame's inside).
 */
function linesOf(rows, from) {
  const list = Array.isArray(rows) ? rows : [];
  const cols = list.reduce((most, row) => Math.max(most, Array.isArray(row?.cells) ? row.cells.length : 0), 0);
  return list.map((row, i) => {
    const raw = rowText(row);
    const wrapped = Boolean(row?.wrapped);
    const framed = FRAMED.test(raw);
    // A soft-wrapped row keeps its trailing blanks: the space before the wrap point belongs
    // to the sentence ("and every", not "andevery").
    const text = wrapped && !framed ? rawRowText(row) : unframed(raw);
    const used = framed ? cellWidth(text.trimEnd()) : raw.length;
    // A frame's inside is the row less its two borders and their padding.
    const width = framed ? raw.length - 4 : cols;
    return { row: from + i, text, raw, wrapped, used, width };
  });
}

/**
 * Blocks of consecutive lines: a fenced block (blank lines included) is one passthrough block;
 * everything else is split at blank rows that do not continue a wrapped row.
 */
function blocksOf(lines) {
  const blocks = [];
  let current = null;
  let fence = null;
  const close = () => {
    current = null;
  };
  for (const line of lines) {
    const marker = parseFence(line.text);
    if (fence) {
      fence.lines.push(line);
      if (closesFence(marker, fence.marker) && fence.lines.length > 1) fence = null;
      continue;
    }
    if (marker) {
      close();
      fence = { kind: "passthrough", marker, lines: [line] };
      blocks.push(fence);
      continue;
    }
    const continues = current && current.lines[current.lines.length - 1].wrapped;
    if (line.text.trim() === "" && !continues) {
      close();
      continue;
    }
    if (!current) {
      current = { kind: null, lines: [] };
      blocks.push(current);
    }
    current.lines.push(line);
  }
  return blocks;
}

/**
 * Joins rows that wrap into the next one, so each entry is one logical line of output; `used`
 * and `width` are its last row's.
 */
function logicalLines(lines) {
  const out = [];
  let current = null;
  for (const line of lines) {
    if (!current) {
      current = { lines: [], text: "" };
      out.push(current);
    }
    current.lines.push(line);
    current.text += line.text;
    current.used = line.used;
    current.width = line.width;
    if (!line.wrapped) current = null;
  }
  return out;
}

/** Marks each logical line of a non-fence block `passthrough` or `prose`. */
function classifyLines(logical) {
  if (logical.some((line) => TRACE.test(line.text))) return logical.map(() => "passthrough");
  const diffAt = logical.findIndex((line) => DIFF_START.test(line.text));
  const kinds = [];
  logical.forEach((line, i) => {
    const previous = i > 0 ? { kind: kinds[i - 1], text: logical[i - 1].text } : null;
    let kind = "prose";
    if (diffAt >= 0 && i >= diffAt) kind = "passthrough";
    else if (LINE_PASSTHROUGH.some((rule) => rule.test(line.text))) kind = "passthrough";
    else if (indentOf(line.text) >= CODE_INDENT && !indentedProse(line.text, previous)) kind = "passthrough";
    kinds.push(kind);
  });
  for (let i = logical.length - 1; i >= 0; i -= 1) {
    const text = logical[i].text;
    if (!CODEX_ACTION.test(text)) continue;
    if (CODEX_ACTION_ALONE.test(text) || kinds[i + 1] === "passthrough") kinds[i] = "passthrough";
  }
  return kinds;
}

/** Splits a block into runs of logical lines of the same kind. */
function runsOf(block) {
  if (block.kind) return [block];
  const logical = logicalLines(block.lines);
  const kinds = classifyLines(logical);
  const runs = [];
  logical.forEach((line, i) => {
    const last = runs[runs.length - 1];
    if (last && last.kind === kinds[i]) last.lines.push(...line.lines);
    else runs.push({ kind: kinds[i], lines: [...line.lines] });
  });
  return runs;
}

/** The last run of choices numbered 1, 2, ... N (N >= 2), with wrapped labels folded in. */
function lastMenu(lines) {
  let best = null;
  let run = null;
  const end = () => {
    if (run && run.choices.length >= 2) best = run;
    run = null;
  };
  lines.forEach((line, i) => {
    const m = CHOICE.exec(line.text);
    if (m) {
      const n = Number(m[2]);
      if (n === 1) {
        end();
        run = { from: i, to: i + 1, indent: m[1].length, choices: [{ key: "1", label: m[3] }] };
        return;
      }
      if (run && n === run.choices.length + 1 && run.to === i) {
        run.choices.push({ key: String(n), label: m[3] });
        run.to = i + 1;
        return;
      }
      end();
      return;
    }
    // A wrapped label: an unnumbered row right below a choice, indented past its number.
    if (run && run.to === i && line.text.trim() && !EDGE.test(line.text) && line.text.search(/\S/) > run.indent + 1) {
      run.choices[run.choices.length - 1].label += ` ${line.text.trim()}`;
      run.to = i + 1;
      return;
    }
    end();
  });
  end();
  return best;
}

/** Index of the question above the menu at `menuFrom`, or -1: the nearest row ending in "?". */
function questionAbove(lines, menuFrom) {
  for (let i = menuFrom - 1; i >= 0 && i >= menuFrom - PROMPT_REACH; i -= 1) {
    const text = lines[i].text.trim();
    if (EDGE.test(lines[i].text)) break;
    if (/[?？]$/.test(text)) return i;
  }
  // No question: a paragraph right above the menu still introduces it.
  return menuFrom > 0 && lines[menuFrom - 1].text.trim() && !EDGE.test(lines[menuFrom - 1].text) ? menuFrom - 1 : -1;
}

/** The last numbered blocked-agent menu in pre-parsed `lines`, or null. */
function findMenuFromLines(lines, from) {
  const menu = lastMenu(lines);
  if (!menu) return null;
  const q = questionAbove(lines, menu.from);
  let start = q;
  // A question that wraps starts on the rows that wrap into it.
  while (start > 0 && lines[start - 1].wrapped) start -= 1;
  const prompt = q >= 0 ? lines.slice(start, q + 1).map((l) => (l.wrapped ? l.text : l.text.trim())).join("").trim() : "";
  const detail = q >= 0
    ? lines.slice(q + 1, menu.from).filter((l) => l.text.trim()).map((l) => ({ row: l.row, text: l.text }))
    : [];
  return {
    rowFrom: from + (q >= 0 ? start : menu.from),
    rowTo: from + menu.to,
    menuFrom: from + menu.from,
    prompt,
    detail,
    choices: menu.choices.map((c) => ({ key: c.key, label: c.label.replace(KEY_HINT, "").trim() })),
  };
}

/**
 * Segments plain terminal `rows` (starting at absolute row `from`) into classified Translation
 * Slots and Passthrough Slots, and when `detectMenu` is true also extracts the last numbered
 * blocked-agent menu: `{ slots, menu }`.
 */
export function segmentRows(rows, { from = 0, detectMenu = false } = {}) {
  const lines = linesOf(rows, from);
  const slots = blocksOf(lines).flatMap(runsOf).map((run) => {
    const slot = {
      kind: run.kind,
      rowFrom: run.lines[0].row,
      rowTo: run.lines[run.lines.length - 1].row + 1,
      original: run.lines.map((line) => (run.kind === "passthrough" ? line.raw : line.text)),
    };
    // The text to translate, in Line Structure: frames stripped, Soft Wraps joined, one line per
    // hard line with its indentation and list marker.
    if (run.kind === "prose") slot.text = structuredText(logicalLines(run.lines));
    return slot;
  });
  const menu = detectMenu ? findMenuFromLines(lines, from) : null;
  return { slots, menu };
}
