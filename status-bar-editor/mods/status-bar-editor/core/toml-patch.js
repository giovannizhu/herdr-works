// GPUI-free, zero-dependency surgical TOML parser and patcher for Codex CLI (`~/.codex/config.toml`).
// Reads and patches ONLY `[tui]` `status_line` and `status_line_use_colors` while preserving
// all comments, blank lines, formatting, `status_line_provider`, and surrounding tables byte-for-byte.

function detectEol(rawText) {
  if (typeof rawText === "string" && rawText.includes("\r\n")) return "\r\n";
  return "\n";
}

function splitLines(rawText) {
  if (!rawText) return [];
  const normalized = rawText.replace(/\r\n/g, "\n");
  const lines = normalized.split("\n");
  if (lines.length > 0 && lines[lines.length - 1] === "") {
    lines.pop();
  }
  return lines;
}

// Strip inline `# ...` comment outside of single/double quoted strings.
// Returns `{ code, comment }` where `comment` includes leading whitespace before `#`.
function splitCodeAndComment(line) {
  let inDouble = false;
  let inSingle = false;
  let escaped = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (inDouble) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inDouble = false;
      }
      continue;
    }
    if (inSingle) {
      if (ch === "'") inSingle = false;
      continue;
    }
    if (ch === '"') {
      inDouble = true;
    } else if (ch === "'") {
      inSingle = true;
    } else if (ch === "#") {
      const codeRaw = line.slice(0, i);
      const code = codeRaw.trimEnd();
      const wsLen = codeRaw.length - code.length;
      const comment = line.slice(i - wsLen);
      return { code, comment };
    }
  }
  return { code: line.trimEnd(), comment: "" };
}

// Parse a TOML table header line like `[tui]`, `[ tui ] # comment`, `[tui.extra]`, `[[rules]]`.
// Returns `{ name: string, isArrayTable: boolean }` or `null`.
function parseTableHeader(line) {
  const { code } = splitCodeAndComment(line);
  const trimmed = code.trim();
  if (!trimmed.startsWith("[")) return null;

  let isArrayTable = false;
  let inner = "";
  if (trimmed.startsWith("[[") && trimmed.endsWith("]]")) {
    isArrayTable = true;
    inner = trimmed.slice(2, -2).trim();
  } else if (trimmed.endsWith("]")) {
    inner = trimmed.slice(1, -1).trim();
  } else {
    return null;
  }

  if (!inner) return null;
  // Normalize whitespace around dots for bare keys (e.g. `tui . extra` -> `tui.extra`)
  const segments = [];
  let i = 0;
  while (i < inner.length) {
    while (i < inner.length && /\s/.test(inner[i])) i += 1;
    if (i >= inner.length) break;
    if (inner[i] === '"' || inner[i] === "'") {
      const quote = inner[i];
      i += 1;
      let val = "";
      while (i < inner.length && inner[i] !== quote) {
        if (quote === '"' && inner[i] === "\\" && i + 1 < inner.length) {
          val += inner[i + 1];
          i += 2;
        } else {
          val += inner[i];
          i += 1;
        }
      }
      if (i >= inner.length) return null;
      i += 1;
      segments.push(val);
    } else {
      let start = i;
      while (i < inner.length && inner[i] !== "." && !/\s/.test(inner[i])) i += 1;
      segments.push(inner.slice(start, i));
    }
    while (i < inner.length && /\s/.test(inner[i])) i += 1;
    if (i < inner.length) {
      if (inner[i] !== ".") return null;
      i += 1;
    }
  }
  if (!segments.length) return null;
  return { name: segments.join("."), segments, isArrayTable };
}

// Track multi-line string delimiters (`"""` / `'''`) across lines so `[foo]` inside
// a multi-line string is never mistaken for a TOML table header.
function advanceMultilineStringState(line, state) {
  let active = state; // null | '"""' | "'''"
  let i = 0;
  while (i < line.length) {
    if (active) {
      if (active === '"""' && line[i] === "\\") {
        i += 2;
        continue;
      }
      if (line.startsWith(active, i)) {
        active = null;
        i += 3;
        continue;
      }
      i += 1;
      continue;
    }
    const ch = line[i];
    if (ch === "#") break;
    if (line.startsWith('"""', i)) {
      active = '"""';
      i += 3;
      continue;
    }
    if (line.startsWith("'''", i)) {
      active = "'''";
      i += 3;
      continue;
    }
    if (ch === '"') {
      i += 1;
      while (i < line.length) {
        if (line[i] === "\\") {
          i += 2;
        } else if (line[i] === '"') {
          i += 1;
          break;
        } else {
          i += 1;
        }
      }
      continue;
    }
    if (ch === "'") {
      i += 1;
      while (i < line.length && line[i] !== "'") i += 1;
      if (i < line.length) i += 1;
      continue;
    }
    i += 1;
  }
  return active;
}

// Match a key assignment at the start of a line: `<key> = <rest>`.
function parseKeyAssignment(line) {
  const m = /^(\s*)([A-Za-z0-9_-]+(?:\s*\.\s*[A-Za-z0-9_-]+)*)\s*=\s*(.*)$/.exec(line);
  if (!m) return null;
  const key = m[2].replace(/\s*\.\s*/g, ".");
  return { indent: m[1], key, rhs: m[3] };
}

// Given lines starting at `startLine` where `rhs` begins with `[` (or contains a value),
// scan balanced `[` ... `]` across lines (respecting strings & `#` comments) to find the closing line.
function scanArraySpan(lines, startLine, firstRhs) {
  let depth = 0;
  let sawOpen = false;
  let inDouble = false;
  let inSingle = false;
  let escaped = false;
  let valueChunks = [];
  let trailingComment = "";

  for (let lineIdx = startLine; lineIdx < lines.length; lineIdx += 1) {
    const chunk = lineIdx === startLine ? firstRhs : lines[lineIdx];
    let closedAt = -1;

    for (let i = 0; i < chunk.length; i += 1) {
      const ch = chunk[i];
      if (inDouble) {
        if (escaped) {
          escaped = false;
        } else if (ch === "\\") {
          escaped = true;
        } else if (ch === '"') {
          inDouble = false;
        }
        continue;
      }
      if (inSingle) {
        if (ch === "'") inSingle = false;
        continue;
      }
      if (ch === '"') {
        inDouble = true;
      } else if (ch === "'") {
        inSingle = true;
      } else if (ch === "#") {
        break;
      } else if (ch === "[") {
        sawOpen = true;
        depth += 1;
      } else if (ch === "]") {
        depth -= 1;
        if (depth === 0 && sawOpen) {
          closedAt = i;
          break;
        }
      }
    }

    if (inDouble || inSingle) {
      return { error: `Unterminated string inside status_line array on line ${lineIdx + 1}.` };
    }

    if (closedAt !== -1) {
      valueChunks.push(chunk.slice(0, closedAt + 1));
      const afterClose = chunk.slice(closedAt + 1);
      const { code: extraCode, comment } = splitCodeAndComment(afterClose);
      if (extraCode.trim()) {
        return { error: `Unexpected trailing tokens after status_line array on line ${lineIdx + 1}.` };
      }
      trailingComment = comment;
      return {
        startLine,
        endLine: lineIdx,
        rawArray: valueChunks.join("\n"),
        trailingComment,
        error: null,
      };
    }

    const { code } = splitCodeAndComment(chunk);
    valueChunks.push(code);
  }

  return { error: `Unterminated status_line array starting on line ${startLine + 1}.` };
}

// Parse a TOML array of strings from `rawArray` (starting with `[` and ending with `]`).
function parseStringArrayLiteral(rawArray) {
  const src = rawArray.trim();
  if (!src.startsWith("[") || !src.endsWith("]")) {
    return { items: null, error: "status_line must be a TOML array of strings." };
  }

  const inner = src.slice(1, -1);
  const items = [];
  let i = 0;

  function skipWsAndComments() {
    while (i < inner.length) {
      const ch = inner[i];
      if (/\s/.test(ch)) {
        i += 1;
      } else if (ch === "#") {
        while (i < inner.length && inner[i] !== "\n") i += 1;
      } else {
        break;
      }
    }
  }

  skipWsAndComments();
  while (i < inner.length) {
    const ch = inner[i];
    if (ch === '"') {
      i += 1;
      let val = "";
      let closed = false;
      while (i < inner.length) {
        const c = inner[i];
        if (c === "\\") {
          i += 1;
          if (i >= inner.length) {
            return { items: null, error: "Malformed escape sequence in status_line string." };
          }
          const esc = inner[i];
          if (esc === "n") val += "\n";
          else if (esc === "t") val += "\t";
          else if (esc === "r") val += "\r";
          else if (esc === '"') val += '"';
          else if (esc === "\\") val += "\\";
          else val += esc;
          i += 1;
        } else if (c === '"') {
          i += 1;
          closed = true;
          break;
        } else {
          val += c;
          i += 1;
        }
      }
      if (!closed) {
        return { items: null, error: "Unterminated basic string inside status_line array." };
      }
      items.push(val);
    } else if (ch === "'") {
      i += 1;
      const start = i;
      while (i < inner.length && inner[i] !== "'") i += 1;
      if (i >= inner.length) {
        return { items: null, error: "Unterminated literal string inside status_line array." };
      }
      items.push(inner.slice(start, i));
      i += 1;
    } else {
      return { items: null, error: `Malformed entry inside status_line array near "${inner.slice(i, i + 16)}".` };
    }

    skipWsAndComments();
    if (i < inner.length) {
      if (inner[i] === ",") {
        i += 1;
        skipWsAndComments();
      } else {
        return { items: null, error: "Missing comma between entries in status_line array." };
      }
    }
  }

  return { items, error: null };
}

function escapeTomlBasicString(value) {
  return `"${String(value)
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/\n/g, "\\n")
    .replace(/\r/g, "\\r")
    .replace(/\t/g, "\\t")}"`;
}

export function formatTomlStatusLine(items, { indent = "", trailingComment = "" } = {}) {
  const safeItems = Array.isArray(items) ? items : [];
  if (safeItems.length === 0) {
    return [`${indent}status_line = []${trailingComment}`];
  }
  const encoded = safeItems.map((item) => escapeTomlBasicString(item));
  const singleLine = `${indent}status_line = [${encoded.join(", ")}]`;
  if (singleLine.length <= 84 && safeItems.length <= 3) {
    return [`${singleLine}${trailingComment}`];
  }
  const out = [`${indent}status_line = [`];
  for (const itemStr of encoded) {
    out.push(`${indent}  ${itemStr},`);
  }
  out.push(`${indent}]${trailingComment}`);
  return out;
}

function locateTuiSection(lines) {
  let mlState = null;
  let currentTable = "";
  let tuiStart = -1;
  let tuiEnd = -1;
  let providerTableLine = -1;
  let topLevelProviderLine = -1;
  let topLevelProviderValue = null;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (mlState) {
      mlState = advanceMultilineStringState(line, mlState);
      continue;
    }

    const header = parseTableHeader(line);
    if (header) {
      if (tuiStart !== -1 && tuiEnd === -1) {
        tuiEnd = i;
      }
      currentTable = header.name;
      if (!header.isArrayTable && header.name === "tui" && tuiStart === -1) {
        tuiStart = i;
      }
      if (header.name === "tui.status_line_provider" && providerTableLine === -1) {
        providerTableLine = i;
      }
      continue;
    }

    if (currentTable === "") {
      const assign = parseKeyAssignment(line);
      if (assign && assign.key === "tui.status_line_provider" && topLevelProviderLine === -1) {
        topLevelProviderLine = i;
        topLevelProviderValue = splitCodeAndComment(assign.rhs).code.trim();
      }
    }

    mlState = advanceMultilineStringState(line, mlState);
  }

  if (tuiStart !== -1 && tuiEnd === -1) {
    tuiEnd = lines.length;
  }

  return {
    hasTuiTable: tuiStart !== -1,
    tuiStart,
    tuiEnd,
    providerTableLine,
    topLevelProviderLine,
    topLevelProviderValue,
  };
}

function inspectTuiKeys(lines, tuiStart, tuiEnd) {
  let mlState = null;
  let statusLineSpan = null;
  let useColorsSpan = null;
  let providerSpan = null;
  let error = null;

  for (let i = tuiStart + 1; i < tuiEnd; i += 1) {
    const line = lines[i];
    if (mlState) {
      mlState = advanceMultilineStringState(line, mlState);
      continue;
    }

    const assign = parseKeyAssignment(line);
    if (!assign) {
      mlState = advanceMultilineStringState(line, mlState);
      continue;
    }

    if (assign.key === "status_line") {
      const { code: rhsCode } = splitCodeAndComment(assign.rhs);
      const trimmedRhs = rhsCode.trim();
      if (!trimmedRhs.startsWith("[")) {
        error = `Invalid [tui] status_line on line ${i + 1}: expected a TOML array.`;
        statusLineSpan = { startLine: i, endLine: i, indent: assign.indent, items: null, trailingComment: "" };
      } else {
        const scanned = scanArraySpan(lines, i, assign.rhs);
        if (scanned.error) {
          error = scanned.error;
          statusLineSpan = { startLine: i, endLine: i, indent: assign.indent, items: null, trailingComment: "" };
        } else {
          const parsedArr = parseStringArrayLiteral(scanned.rawArray);
          if (parsedArr.error) {
            error = parsedArr.error;
          }
          statusLineSpan = {
            startLine: scanned.startLine,
            endLine: scanned.endLine,
            indent: assign.indent,
            items: parsedArr.items,
            trailingComment: scanned.trailingComment,
          };
          i = scanned.endLine;
          continue;
        }
      }
    } else if (assign.key === "status_line_use_colors") {
      const { code, comment } = splitCodeAndComment(assign.rhs);
      const trimmed = code.trim();
      if (trimmed !== "true" && trimmed !== "false") {
        error = `Invalid [tui] status_line_use_colors on line ${i + 1}: expected a boolean (true or false).`;
        useColorsSpan = { startLine: i, endLine: i, indent: assign.indent, value: null, trailingComment: comment };
      } else {
        useColorsSpan = {
          startLine: i,
          endLine: i,
          indent: assign.indent,
          value: trimmed === "true",
          trailingComment: comment,
        };
      }
    } else if (assign.key === "status_line_provider") {
      const { code } = splitCodeAndComment(assign.rhs);
      providerSpan = { startLine: i, value: code.trim() || "configured" };
    }

    mlState = advanceMultilineStringState(line, mlState);
  }

  return { statusLineSpan, useColorsSpan, providerSpan, error };
}

export function parseTuiStatusLine(rawText) {
  if (rawText === null || rawText === undefined || rawText === "") {
    return {
      hasTuiTable: false,
      statusLine: null,
      hasStatusLineKey: false,
      useColors: null,
      hasUseColorsKey: false,
      hasStatusLineProvider: false,
      statusLineProvider: null,
      error: null,
    };
  }

  const lines = splitLines(rawText);
  const loc = locateTuiSection(lines);

  let statusLine = null;
  let hasStatusLineKey = false;
  let useColors = null;
  let hasUseColorsKey = false;
  let providerValue = null;
  let error = null;

  if (loc.hasTuiTable) {
    const keys = inspectTuiKeys(lines, loc.tuiStart, loc.tuiEnd);
    error = keys.error;
    if (keys.statusLineSpan) {
      hasStatusLineKey = true;
      statusLine = keys.statusLineSpan.items;
    }
    if (keys.useColorsSpan) {
      hasUseColorsKey = true;
      useColors = keys.useColorsSpan.value;
    }
    if (keys.providerSpan) {
      providerValue = keys.providerSpan.value;
    }
  }

  if (!providerValue && loc.providerTableLine !== -1) {
    providerValue = "[tui.status_line_provider]";
  } else if (!providerValue && loc.topLevelProviderLine !== -1) {
    providerValue = loc.topLevelProviderValue || "tui.status_line_provider";
  }

  return {
    hasTuiTable: loc.hasTuiTable,
    statusLine,
    hasStatusLineKey,
    useColors,
    hasUseColorsKey,
    hasStatusLineProvider: Boolean(providerValue),
    statusLineProvider: providerValue,
    error,
  };
}

export function patchTuiStatusLine(rawText, { items = [], useColors = true } = {}) {
  const eol = detectEol(rawText);
  const boolVal = Boolean(useColors);

  if (!rawText || !rawText.trim()) {
    const outLines = [
      "[tui]",
      ...formatTomlStatusLine(items),
      `status_line_use_colors = ${boolVal ? "true" : "false"}`,
    ];
    return `${outLines.join(eol)}${eol}`;
  }

  const lines = splitLines(rawText);
  const loc = locateTuiSection(lines);

  if (!loc.hasTuiTable) {
    const out = [...lines];
    if (out.length > 0 && out[out.length - 1].trim() !== "") {
      out.push("");
    }
    out.push("[tui]");
    out.push(...formatTomlStatusLine(items));
    out.push(`status_line_use_colors = ${boolVal ? "true" : "false"}`);
    return `${out.join(eol)}${eol}`;
  }

  const keys = inspectTuiKeys(lines, loc.tuiStart, loc.tuiEnd);
  if (keys.error) {
    throw new Error(keys.error);
  }

  // Build surgical splice operations inside `[tui]` (apply bottom-to-top so indices stay valid).
  const ops = [];
  if (keys.statusLineSpan) {
    const replacement = formatTomlStatusLine(items, {
      indent: keys.statusLineSpan.indent,
      trailingComment: keys.statusLineSpan.trailingComment,
    });
    ops.push({
      start: keys.statusLineSpan.startLine,
      deleteCount: keys.statusLineSpan.endLine - keys.statusLineSpan.startLine + 1,
      insert: replacement,
    });
  }
  if (keys.useColorsSpan) {
    ops.push({
      start: keys.useColorsSpan.startLine,
      deleteCount: 1,
      insert: [
        `${keys.useColorsSpan.indent}status_line_use_colors = ${boolVal ? "true" : "false"}${keys.useColorsSpan.trailingComment}`,
      ],
    });
  }

  // Insert missing keys right before trailing blank lines of the `[tui]` table.
  const toAppend = [];
  if (!keys.statusLineSpan) {
    toAppend.push(...formatTomlStatusLine(items));
  }
  if (!keys.useColorsSpan) {
    toAppend.push(`status_line_use_colors = ${boolVal ? "true" : "false"}`);
  }
  if (toAppend.length > 0) {
    let insertAt = loc.tuiEnd;
    while (insertAt > loc.tuiStart + 1 && lines[insertAt - 1].trim() === "") {
      insertAt -= 1;
    }
    ops.push({ start: insertAt, deleteCount: 0, insert: toAppend });
  }

  ops.sort((a, b) => b.start - a.start);
  const nextLines = [...lines];
  for (const op of ops) {
    nextLines.splice(op.start, op.deleteCount, ...op.insert);
  }

  return `${nextLines.join(eol)}${eol}`;
}

export function removeTuiStatusLine(
  rawText,
  { removeStatusLine = true, removeUseColors = true } = {}
) {
  if (!rawText) return "";
  const eol = detectEol(rawText);
  const lines = splitLines(rawText);
  const loc = locateTuiSection(lines);
  if (!loc.hasTuiTable) {
    return rawText;
  }

  const keys = inspectTuiKeys(lines, loc.tuiStart, loc.tuiEnd);
  if (keys.error) {
    throw new Error(keys.error);
  }

  const ops = [];
  if (removeStatusLine && keys.statusLineSpan) {
    ops.push({
      start: keys.statusLineSpan.startLine,
      deleteCount: keys.statusLineSpan.endLine - keys.statusLineSpan.startLine + 1,
    });
  }
  if (removeUseColors && keys.useColorsSpan) {
    ops.push({
      start: keys.useColorsSpan.startLine,
      deleteCount: 1,
    });
  }
  if (ops.length === 0) return rawText;

  ops.sort((a, b) => b.start - a.start);
  const nextLines = [...lines];
  for (const op of ops) {
    nextLines.splice(op.start, op.deleteCount);
  }

  return nextLines.length ? `${nextLines.join(eol)}${eol}` : "";
}

export function patchTuiStatusLinePartial(
  rawText,
  { includeStatusLine = false, items = [], includeUseColors = false, useColors = true } = {}
) {
  if (!includeStatusLine && !includeUseColors) {
    return removeTuiStatusLine(rawText);
  }
  if (includeStatusLine && includeUseColors) {
    return patchTuiStatusLine(rawText, { items, useColors });
  }

  const eol = detectEol(rawText);
  const boolVal = Boolean(useColors);

  if (!rawText || !rawText.trim()) {
    const outLines = ["[tui]"];
    if (includeStatusLine) outLines.push(...formatTomlStatusLine(items));
    if (includeUseColors) outLines.push(`status_line_use_colors = ${boolVal ? "true" : "false"}`);
    return `${outLines.join(eol)}${eol}`;
  }

  const lines = splitLines(rawText);
  const loc = locateTuiSection(lines);

  if (!loc.hasTuiTable) {
    const out = [...lines];
    if (out.length > 0 && out[out.length - 1].trim() !== "") {
      out.push("");
    }
    out.push("[tui]");
    if (includeStatusLine) out.push(...formatTomlStatusLine(items));
    if (includeUseColors) out.push(`status_line_use_colors = ${boolVal ? "true" : "false"}`);
    return `${out.join(eol)}${eol}`;
  }

  const keys = inspectTuiKeys(lines, loc.tuiStart, loc.tuiEnd);
  if (keys.error) {
    throw new Error(keys.error);
  }

  const ops = [];
  if (includeStatusLine) {
    if (keys.statusLineSpan) {
      ops.push({
        start: keys.statusLineSpan.startLine,
        deleteCount: keys.statusLineSpan.endLine - keys.statusLineSpan.startLine + 1,
        insert: formatTomlStatusLine(items, {
          indent: keys.statusLineSpan.indent,
          trailingComment: keys.statusLineSpan.trailingComment,
        }),
      });
    }
  } else if (keys.statusLineSpan) {
    ops.push({
      start: keys.statusLineSpan.startLine,
      deleteCount: keys.statusLineSpan.endLine - keys.statusLineSpan.startLine + 1,
      insert: [],
    });
  }

  if (includeUseColors) {
    if (keys.useColorsSpan) {
      ops.push({
        start: keys.useColorsSpan.startLine,
        deleteCount: 1,
        insert: [
          `${keys.useColorsSpan.indent}status_line_use_colors = ${boolVal ? "true" : "false"}${keys.useColorsSpan.trailingComment}`,
        ],
      });
    }
  } else if (keys.useColorsSpan) {
    ops.push({
      start: keys.useColorsSpan.startLine,
      deleteCount: 1,
      insert: [],
    });
  }

  const toAppend = [];
  if (includeStatusLine && !keys.statusLineSpan) {
    toAppend.push(...formatTomlStatusLine(items));
  }
  if (includeUseColors && !keys.useColorsSpan) {
    toAppend.push(`status_line_use_colors = ${boolVal ? "true" : "false"}`);
  }
  if (toAppend.length > 0) {
    let insertAt = loc.tuiEnd;
    while (insertAt > loc.tuiStart + 1 && lines[insertAt - 1].trim() === "") {
      insertAt -= 1;
    }
    ops.push({ start: insertAt, deleteCount: 0, insert: toAppend });
  }

  ops.sort((a, b) => b.start - a.start);
  const nextLines = [...lines];
  for (const op of ops) {
    nextLines.splice(op.start, op.deleteCount, ...op.insert);
  }
  return nextLines.length ? `${nextLines.join(eol)}${eol}` : "";
}

export function stripEmptyTuiTable(rawText) {
  if (!rawText) return "";
  const lines = splitLines(rawText);
  const loc = locateTuiSection(lines);
  if (!loc.hasTuiTable) {
    return lines.join("\n").trim();
  }
  let mlState = null;
  let hasContent = false;
  for (let i = loc.tuiStart + 1; i < loc.tuiEnd; i += 1) {
    const line = lines[i];
    if (mlState) {
      hasContent = true;
      mlState = advanceMultilineStringState(line, mlState);
      break;
    }
    if (line.trim() !== "") {
      hasContent = true;
      break;
    }
    mlState = advanceMultilineStringState(line, mlState);
  }
  if (!hasContent) {
    let start = loc.tuiStart;
    while (start > 0 && lines[start - 1].trim() === "") {
      start -= 1;
    }
    lines.splice(start, loc.tuiEnd - start);
  }
  return lines.join("\n").trim();
}
