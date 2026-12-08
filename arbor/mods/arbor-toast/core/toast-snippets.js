// Pure GPUI-free OSC 7501 prompt extractor, ANSI tail line cleaner, and cached
// terminalRows / `hc read` fallback reader for `arbor-toast`. Live titles go through session-projection.js.
// Zero GPUI / Herdr runtime imports.

import { DEFAULT_LOCALE, t } from "./i18n.js";

const ANSI_RE =
  // eslint-disable-next-line no-control-regex
  /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b[@-Z\\-_]/g;
const SEPARATOR_LINE_RE = /^[\s─━═\-_*·•╭╮╰╯│┃┌┐└┘├┤┬┴┼]+$/;
const BANNER_LINE_RE = /^([=\-─━]{2,})\s*.*?\s*\1$/;
const BOILERPLATE_STATUS_RE =
  /^(?:needs(?:\s+you|\s+your\s+\w+|\s+input|\s+attention)?|waiting(?:\s+for\s+[\w\s]+)?|blocked|done|finished|completed|idle)$/i;
const MAX_TERMINAL_ROWS_COUNT = 128;

export const MAX_DETAIL_CHARS = 120;

export function formatTerminalRows(rows) {
  if (!Array.isArray(rows)) return null;
  const lines = [];
  let current = "";
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    if (!row || !Array.isArray(row.cells)) return null;
    const cells = row.cells;
    let lastNonEmpty = -1;
    for (let c = cells.length - 1; c >= 0; c -= 1) {
      const text = cells[c]?.text;
      if (typeof text === "string" && text.length > 0) {
        lastNonEmpty = c;
        break;
      }
    }
    let rowText = "";
    if (lastNonEmpty >= 0) {
      for (let c = 0; c <= lastNonEmpty; c += 1) {
        const text = cells[c]?.text;
        rowText += typeof text === "string" && text.length > 0 ? text : " ";
      }
    }
    current += rowText;
    if (!row.wrapped) {
      lines.push(current);
      current = "";
    }
  }
  if (current.length > 0) {
    lines.push(current);
  }
  while (lines.length > 0 && lines[lines.length - 1].trim() === "") {
    lines.pop();
  }
  return lines;
}

export function readTerminalRowsTail(host, terminal, maxLines = MAX_TERMINAL_ROWS_COUNT) {
  if (!terminal || typeof host?.terminalRows !== "function") return null;
  try {
    const probe = host.terminalRows(terminal, 0, 0);
    if (!probe || typeof probe !== "object") return null;
    const total = Number(probe.total);
    if (!Number.isInteger(total) || total < 0) return null;
    if (total === 0) return "";
    const count = Math.min(MAX_TERMINAL_ROWS_COUNT, total);
    const from = Math.max(0, total - count);
    const page = host.terminalRows(terminal, from, count);
    if (!page || !Array.isArray(page.rows)) return null;
    const lines = formatTerminalRows(page.rows);
    if (lines === null) return null;
    if (lines.length === 0 && from > 0) return null;
    const limit = Number.isInteger(maxLines) && maxLines > 0 ? maxLines : lines.length;
    return lines.slice(-limit).join("\n");
  } catch {
    return null;
  }
}

export function clampSingleLine(raw, maxChars = MAX_DETAIL_CHARS) {
  if (typeof raw !== "string") return "";
  const compact =
    raw
      .split(/\r?\n/)
      .map((l) => l.replace(/\s+/g, " ").trim())
      .filter(Boolean)[0] ?? "";
  if (!compact) return "";
  if (compact.length <= maxChars) return compact;
  return `${compact.slice(0, Math.max(1, maxChars - 1)).trimEnd()}…`;
}

export function stripLeadingKindPrefix(msg, kindLabel) {
  if (!msg || !kindLabel) return msg;
  const prefix = `${kindLabel.toLowerCase()}:`;
  if (msg.toLowerCase().startsWith(prefix)) {
    return msg.slice(prefix.length).trim() || msg;
  }
  return msg;
}

export function formatBlockedKind(kind, locale = DEFAULT_LOCALE) {
  if (typeof kind !== "string") return null;
  const trimmed = kind.trim();
  if (!trimmed) return null;
  const lower = trimmed.toLowerCase();
  if (lower === "permission") return t(locale, "toast.kind.permission");
  if (lower === "question") return t(locale, "toast.kind.question");
  if (lower === "auth" || lower === "authentication") return t(locale, "toast.kind.auth");
  if (lower === "approval") return t(locale, "toast.kind.approval");
  return `${trimmed[0].toUpperCase()}${trimmed.slice(1)}`;
}

function pickOscRecord(terminal) {
  if (!terminal || typeof terminal !== "object") return null;
  if (terminal.report && typeof terminal.report === "object") {
    const r = terminal.report;
    if (r.kind || (typeof r.msg === "string" && r.msg.trim())) return r;
  }
  if (terminal.records && typeof terminal.records === "object") {
    const values = Object.values(terminal.records);
    const blockedFirst = values.find(
      (r) =>
        r &&
        typeof r === "object" &&
        (r.state === "blocked" || r.state === "error") &&
        (r.kind || (typeof r.msg === "string" && r.msg.trim())),
    );
    if (blockedFirst) return blockedFirst;
    const anyWithInfo = values.find(
      (r) => r && typeof r === "object" && (r.kind || (typeof r.msg === "string" && r.msg.trim())),
    );
    if (anyWithInfo) return anyWithInfo;
  }
  return null;
}

export function extractOscInfo(terminal, locale = DEFAULT_LOCALE) {
  const rec = pickOscRecord(terminal);
  if (!rec) return { kindLabel: null, rawKind: null, enKindLabel: null, msg: null };
  const rawKind = typeof rec.kind === "string" && rec.kind.trim() ? rec.kind.trim() : null;
  const enKindLabel = formatBlockedKind(rawKind, DEFAULT_LOCALE);
  const kindLabel = formatBlockedKind(rawKind, locale);
  const rawMsg = typeof rec.msg === "string" ? clampSingleLine(rec.msg) : "";
  let msg = rawMsg ? stripLeadingKindPrefix(rawMsg, enKindLabel) : null;
  if (msg && kindLabel && kindLabel !== enKindLabel) {
    msg = stripLeadingKindPrefix(msg, kindLabel);
  }
  return { kindLabel, rawKind, enKindLabel, msg };
}

export function cleanNotificationBody(
  rawBody,
  {
    workspaceName = "",
    spaceName = "",
    sessionTitle = "",
    programName = "",
    programKey = "",
    kindLabel = null,
  } = {},
) {
  let cleaned = clampSingleLine(rawBody);
  if (!cleaned) return null;

  const knownLabels = [workspaceName, spaceName, sessionTitle, programName, programKey].filter(
    (s) => typeof s === "string" && s.trim(),
  );

  for (const prefix of knownLabels) {
    const escaped = prefix.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const sepRe = new RegExp(`^${escaped}\\s*[·—:\\-|]\\s*`, "i");
    cleaned = cleaned.replace(sepRe, "").trim();
    const statusTailRe = new RegExp(
      `^${escaped}\\s+(?=(?:is\\s+)?(?:needs\\b|waiting\\b|blocked\\b|done\\b|finished\\b|completed\\b|idle\\b))`,
      "i",
    );
    cleaned = cleaned.replace(statusTailRe, "").replace(/^is\s+/i, "").trim();
  }

  cleaned = stripLeadingKindPrefix(cleaned, kindLabel);
  if (!cleaned) return null;
  const lower = cleaned.toLowerCase();
  if (knownLabels.some((label) => lower === label.trim().toLowerCase())) {
    return null;
  }
  if (BOILERPLATE_STATUS_RE.test(cleaned)) return null;
  return cleaned;
}

export function cleanTailSingleLine(rawStdout) {
  if (typeof rawStdout !== "string" || !rawStdout.trim()) return null;
  let source = rawStdout;
  const trimmed = rawStdout.trim();
  if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
    try {
      const parsed = JSON.parse(trimmed);
      if (typeof parsed?.text === "string") source = parsed.text;
    } catch {
      // Treat as raw terminal lines
    }
  }
  const lines = source
    .replace(ANSI_RE, "")
    .replace(/\r/g, "")
    .split("\n")
    .map((l) => l.replace(/\s+/g, " ").trim())
    .filter((l) => l.length > 0 && !SEPARATOR_LINE_RE.test(l) && !BANNER_LINE_RE.test(l));
  if (lines.length === 0) return null;
  return clampSingleLine(lines[lines.length - 1]);
}

export function computeTailTransitionKey(terminal, terminalAddr) {
  if (!terminalAddr) return null;
  const stamp = Number.isFinite(terminal?.status_ms)
    ? terminal.status_ms
    : Number.isFinite(terminal?.turn)
      ? terminal.turn
      : 0;
  return `${terminalAddr}@${stamp}`;
}

export function createToastTailReader(host = {}) {
  const cache = new Map(); // tailKey -> string | null
  const inFlight = new Map(); // tailKey -> Promise<boolean>
  let closed = false;

  function snapshot() {
    return cache;
  }

  function tryReadSync(vm, env = {}) {
    if (
      closed ||
      !vm?.needsTailRead ||
      !vm.tailKey ||
      !vm.terminal ||
      env.checking ||
      env.hasWindow === false ||
      env.visible === false ||
      typeof host.terminalRows !== "function"
    ) {
      return null;
    }
    if (cache.has(vm.tailKey)) return false;
    const raw = readTerminalRowsTail(host, vm.terminal, 6);
    if (raw === null) return null;
    const text = cleanTailSingleLine(raw);
    cache.set(vm.tailKey, text);
    return Boolean(text);
  }

  async function ensure(vm, env = {}) {
    if (
      closed ||
      !vm?.needsTailRead ||
      !vm.tailKey ||
      !vm.terminal ||
      env.checking ||
      env.hasWindow === false ||
      env.visible === false
    ) {
      return false;
    }
    if (cache.has(vm.tailKey)) return false;

    const syncResult = tryReadSync(vm, env);
    if (syncResult !== null) return syncResult;

    if (typeof host.hc !== "function") return false;
    if (inFlight.has(vm.tailKey)) return inFlight.get(vm.tailKey);

    const promise = (async () => {
      try {
        const res = await host.hc(["read", vm.terminal, "--lines", "6"]);
        if (closed) return false;
        const text = res?.code === 0 ? cleanTailSingleLine(res.stdout) : null;
        cache.set(vm.tailKey, text);
        return Boolean(text);
      } catch {
        if (!closed) cache.set(vm.tailKey, null);
        return false;
      } finally {
        inFlight.delete(vm.tailKey);
      }
    })();

    inFlight.set(vm.tailKey, promise);
    return promise;
  }

  return {
    snapshot,
    tryReadSync,
    ensure,
    close() {
      closed = true;
      inFlight.clear();
    },
  };
}
