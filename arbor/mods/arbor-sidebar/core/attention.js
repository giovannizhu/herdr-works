// Pure GPUI-free 4-tier session attention, OSC 7501 -> terminalRows / hc read snippet
// resolution/caching, Inbox projection, and recursive Child Terminal hierarchy.
// Zero GPUI / Herdr runtime imports.

import { normalizeStatus, statusRank } from "./agent-status.js";
import { headlessTerminalTitle } from "./session-projection.js";
import { DEFAULT_LOCALE, formatRelativeAge, t } from "./i18n.js";
import { isMarkedRead, sessionStateStamp } from "./session-read.js";
import { compareLastStateChangeAt } from "./last-state-change.js";
import { holdComparator } from "./order-hold.js";

const MAX_SNIPPET_CHARS = 128;

const ATTENTION_TIERS = Object.freeze({
  blocked: Object.freeze({
    tier: "blocked",
    labelKey: "common.status.blocked",
    hasBadge: true,
    showSnippet: true,
    usesNativeSpin: false,
  }),
  working: Object.freeze({
    tier: "working",
    labelKey: "inbox.tier.working",
    hasBadge: true,
    showSnippet: false,
    usesNativeSpin: true,
  }),
  done: Object.freeze({
    tier: "done",
    labelKey: "inbox.tier.done",
    hasBadge: true,
    showSnippet: false,
    usesNativeSpin: false,
  }),
  idle: Object.freeze({
    tier: "idle",
    labelKey: "inbox.tier.idle",
    hasBadge: false,
    showSnippet: false,
    usesNativeSpin: false,
  }),
});

export function describeAttentionStatus(status, locale = DEFAULT_LOCALE) {
  const tier = normalizeStatus(status);
  const spec = ATTENTION_TIERS[tier];
  return {
    tier: spec.tier,
    label: t(locale, spec.labelKey),
    hasBadge: spec.hasBadge,
    showSnippet: spec.showSnippet,
    usesNativeSpin: spec.usesNativeSpin,
  };
}

export function formatBlockedKind(kind, locale = DEFAULT_LOCALE) {
  if (typeof kind !== "string") return null;
  const trimmed = kind.trim();
  if (!trimmed) return null;
  const lower = trimmed.toLowerCase();
  if (lower === "permission") return t(locale, "inbox.blockedKind.permission");
  if (lower === "question") return t(locale, "inbox.blockedKind.question");
  if (lower === "auth" || lower === "authentication") return t(locale, "inbox.blockedKind.auth");
  return `${trimmed[0].toUpperCase()}${trimmed.slice(1)}`;
}

export function truncateSnippet(text, maxChars = MAX_SNIPPET_CHARS) {
  if (typeof text !== "string") return null;
  const cleaned = text
    .split(/\r?\n/)
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .slice(0, 2)
    .join("\n");
  if (!cleaned) return null;
  if (cleaned.length <= maxChars) return cleaned;
  return `${cleaned.slice(0, Math.max(1, maxChars - 1)).trimEnd()}…`;
}

function combineKindAndMessage(kindLabel, msg) {
  const cleanMsg = truncateSnippet(msg);
  if (kindLabel && cleanMsg) {
    const prefix = `${kindLabel.toLowerCase()}:`;
    if (cleanMsg.toLowerCase().startsWith(prefix)) return cleanMsg;
    return truncateSnippet(`${kindLabel}: ${cleanMsg}`);
  }
  if (cleanMsg) return cleanMsg;
  return null;
}

function pickOscRecord(terminal) {
  if (!terminal || typeof terminal !== "object") return null;
  if (terminal.report && typeof terminal.report === "object") {
    const r = terminal.report;
    if (r.kind || (typeof r.msg === "string" && r.msg.trim())) {
      return r;
    }
  }
  if (terminal.records && typeof terminal.records === "object") {
    const values = Object.values(terminal.records);
    const blockedFirst = values.find(
      (r) =>
        r &&
        typeof r === "object" &&
        normalizeStatus(r.state) === "blocked" &&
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

export function extractOscSnippet(terminal, locale = DEFAULT_LOCALE) {
  const record = pickOscRecord(terminal);
  if (!record) return { kindLabel: null, snippet: null, hasMsg: false };
  const kindLabel = formatBlockedKind(record.kind, locale);
  const rawMsg = typeof record.msg === "string" ? record.msg.trim() : "";
  if (rawMsg) {
    return {
      kindLabel,
      snippet: combineKindAndMessage(kindLabel, rawMsg),
      hasMsg: true,
    };
  }
  return { kindLabel, snippet: null, hasMsg: false };
}

const ANSI_RE =
  // eslint-disable-next-line no-control-regex
  /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b[@-Z\\-_]/g;
const SEPARATOR_LINE_RE = /^[\s─━═\-_*·•╭╮╰╯│┃┌┐└┘├┤┬┴┼]+$/;
const BANNER_LINE_RE = /^([=\-─━]{2,})\s*.*?\s*\1$/;
const MAX_TERMINAL_ROWS_COUNT = 128;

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

export function stripAnsi(text) {
  if (typeof text !== "string") return "";
  return text.replace(ANSI_RE, "").replace(/\r/g, "");
}

export function cleanTailLines(rawStdout, maxLines = 2) {
  if (typeof rawStdout !== "string" || !rawStdout.trim()) return null;
  let source = rawStdout;
  const trimmed = rawStdout.trim();
  if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
    try {
      const parsed = JSON.parse(trimmed);
      if (typeof parsed?.text === "string") source = parsed.text;
    } catch {
      // Treat as plain terminal text
    }
  }

  const lines = stripAnsi(source)
    .split("\n")
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter((line) => line.length > 0 && !SEPARATOR_LINE_RE.test(line) && !BANNER_LINE_RE.test(line));

  if (lines.length === 0) return null;
  return truncateSnippet(lines.slice(-maxLines).join("\n"));
}

export function createSnippetResolver(host = {}, options = {}) {
  const readOnly = Boolean(options.readOnly);
  const maxConcurrent = Math.max(1, options.maxConcurrent ?? 4);
  const cache = new Map(); // cacheKey -> { text: string | null }
  const inFlight = new Map(); // cacheKey -> Promise<boolean>
  const episodes = new Map(); // address -> { blocked: boolean, episode: number }
  let closed = false;

  function isBlockedStatus(status) {
    return normalizeStatus(status) === "blocked";
  }

  function observeTerminals(terminals = []) {
    const liveAddresses = new Set();
    for (const term of terminals) {
      if (!term?.address) continue;
      liveAddresses.add(term.address);
      const blocked = term.state !== "finished" && isBlockedStatus(term.status);
      const prev = episodes.get(term.address);
      if (!prev) {
        episodes.set(term.address, { blocked, episode: blocked ? 1 : 0 });
      } else if (blocked && !prev.blocked) {
        prev.blocked = true;
        prev.episode += 1;
      } else if (!blocked && prev.blocked) {
        prev.blocked = false;
      }
    }
    for (const addr of episodes.keys()) {
      if (!liveAddresses.has(addr)) episodes.delete(addr);
    }
  }

  function transitionKey(terminal, meta = {}) {
    const addr = terminal?.address ?? meta.address ?? null;
    if (!addr) return null;
    let ep = episodes.get(addr);
    if (!ep) {
      ep = { blocked: true, episode: 1 };
      episodes.set(addr, ep);
    } else if (!ep.blocked) {
      ep.blocked = true;
      ep.episode += 1;
    }
    const stamp = Number.isFinite(terminal?.status_ms)
      ? terminal.status_ms
      : Number.isFinite(terminal?.turn)
        ? terminal.turn
        : 0;
    return `${addr}@${ep.episode}:${stamp}`;
  }

  function resolve(terminal, meta = {}) {
    const locale = meta.locale ?? DEFAULT_LOCALE;
    const osc = extractOscSnippet(terminal, locale);
    if (osc.hasMsg && osc.snippet) {
      return {
        kind: osc.kindLabel,
        snippet: osc.snippet,
        source: "osc",
        needsFallback: false,
      };
    }

    const key = transitionKey(terminal, meta);
    if (key && cache.has(key)) {
      const cached = cache.get(key);
      if (cached?.text) {
        const combined = combineKindAndMessage(osc.kindLabel, cached.text);
        return {
          kind: osc.kindLabel,
          snippet: combined,
          source: cached.source ?? "hc-read",
          needsFallback: false,
        };
      }
      return {
        kind: osc.kindLabel,
        snippet: osc.kindLabel,
        source: osc.kindLabel ? "kind" : null,
        needsFallback: false,
      };
    }

    // Synchronous zero-subprocess fast path via Herdr 0.1.20 terminalRows() when attached.
    const addr = terminal?.address ?? meta.address ?? null;
    if (key && addr && !readOnly && !closed && !inFlight.has(key)) {
      const syncRaw = readTerminalRowsTail(host, addr, 6);
      if (syncRaw !== null) {
        const text = cleanTailLines(syncRaw);
        cache.set(key, { text, source: "terminal-rows" });
        if (text) {
          return {
            kind: osc.kindLabel,
            snippet: combineKindAndMessage(osc.kindLabel, text),
            source: "terminal-rows",
            needsFallback: false,
          };
        }
        return {
          kind: osc.kindLabel,
          snippet: osc.kindLabel,
          source: osc.kindLabel ? "kind" : null,
          needsFallback: false,
        };
      }
    }

    return {
      kind: osc.kindLabel,
      snippet: osc.kindLabel,
      source: osc.kindLabel ? "kind" : null,
      needsFallback: Boolean(key && !readOnly && !inFlight.has(key)),
    };
  }

  function collectPendingTargets(blockedTerminals = []) {
    const pending = [];
    const seen = new Set();
    for (const term of blockedTerminals) {
      const addr = term?.address;
      if (!addr || seen.has(addr)) continue;
      const osc = extractOscSnippet(term);
      if (osc.hasMsg && osc.snippet) continue;
      const key = transitionKey(term);
      if (!key || cache.has(key) || inFlight.has(key)) continue;
      seen.add(addr);
      pending.push({ addr, key });
    }
    return pending;
  }

  function needsRefresh(blockedTerminals = [], opts = {}) {
    if (closed || readOnly || opts.readOnly || opts.visible === false || opts.window === null) {
      return false;
    }
    return collectPendingTargets(blockedTerminals).length > 0;
  }

  async function fetchOne(addr, key) {
    if (closed || readOnly) return false;
    const syncRaw = readTerminalRowsTail(host, addr, 6);
    if (syncRaw !== null) {
      const text = cleanTailLines(syncRaw);
      cache.set(key, { text, source: "terminal-rows" });
      return Boolean(text);
    }
    if (typeof host.hc !== "function") return false;
    try {
      const res = await host.hc(["read", addr, "--lines", "6"]);
      if (closed) return false;
      const text = res?.code === 0 ? cleanTailLines(res.stdout) : null;
      cache.set(key, { text, source: "hc-read" });
      return Boolean(text);
    } catch {
      if (!closed) cache.set(key, { text: null, source: "hc-read" });
      return false;
    }
  }

  async function refresh(blockedTerminals = [], opts = {}) {
    if (closed || readOnly || opts.readOnly || opts.visible === false || opts.window === null) {
      return false;
    }
    if (typeof host.terminalRows !== "function" && typeof host.hc !== "function") return false;

    const pending = collectPendingTargets(blockedTerminals);
    if (pending.length === 0) return false;

    let anyChanged = false;
    let cursor = 0;

    async function worker() {
      while (cursor < pending.length && !closed) {
        const item = pending[cursor];
        cursor += 1;
        if (cache.has(item.key) || inFlight.has(item.key)) continue;
        const p = fetchOne(item.addr, item.key).finally(() => {
          inFlight.delete(item.key);
        });
        inFlight.set(item.key, p);
        const changed = await p;
        if (changed) {
          anyChanged = true;
          opts.onUpdate?.();
        }
      }
    }

    const workers = Array.from({ length: Math.min(maxConcurrent, pending.length) }, () => worker());
    await Promise.all(workers);
    return anyChanged;
  }

  return {
    observeTerminals,
    resolve,
    needsRefresh,
    refresh,
    close() {
      closed = true;
      inFlight.clear();
    },
  };
}

function buildInboxTooltipContext(item, locale = DEFAULT_LOCALE) {
  const parts = [];
  if (item.workspaceName) parts.push(item.workspaceName);
  if (item.branch) parts.push(`⎇ ${item.branch}`);
  parts.push(item.machine || t(locale, "common.host.local"));
  return parts;
}

export function formatInboxBlockedTooltip(item, locale = DEFAULT_LOCALE) {
  if (!item) return "";
  return [
    item.title || t(locale, "sidebar.session.defaultTitle"),
    t(locale, "common.status.blocked"),
    ...buildInboxTooltipContext(item, locale),
  ].join(" · ");
}

export function formatInboxDoneTooltip(item, locale = DEFAULT_LOCALE) {
  if (!item) return "";
  const parts = [
    item.title || t(locale, "sidebar.session.defaultTitle"),
    ...buildInboxTooltipContext(item, locale),
    t(locale, "common.status.done"),
  ];
  if (Number.isFinite(item.elapsedMs)) {
    const age = formatRelativeAge(locale, item.elapsedMs);
    if (age) parts.push(t(locale, "sidebar.session.activeAge", { age }));
  } else if (item.relativeAge) {
    parts.push(t(locale, "sidebar.session.activeAge", { age: item.relativeAge }));
  } else if (item.elapsedLabel) {
    parts.push(t(locale, "sidebar.session.activeAgoFallback", { elapsed: item.elapsedLabel }));
  }
  return parts.join(" · ");
}

const compareInboxItems = (a, b) =>
  compareLastStateChangeAt(a, b) ||
  b.leadSeq - a.leadSeq ||
  a.workspaceName.localeCompare(b.workspaceName, undefined, { sensitivity: "base" }) ||
  a.title.localeCompare(b.title, undefined, { sensitivity: "base" });

// Newest Last State Change first; under an Order Hold, `heldKeys` (item keys as last shown) keep
// their order and new items follow.
function sortInboxItems(list, heldKeys = null) {
  return list.sort(heldKeys ? holdComparator(heldKeys, (item) => item.key, compareInboxItems) : compareInboxItems);
}

function buildInboxBaseItem(ws, group, session) {
  return {
    sessionKey: session.key,
    workspaceKey: ws.key,
    workspaceName: ws.name,
    accentKey: ws.accentKey ?? null,
    accentCustom: Boolean(ws.accentCustom),
    machine: ws.machine ?? null,
    branch: session.branch ?? group.branch ?? null,
    folder: session.folder ?? ws.folder ?? null,
    displayPath: session.displayPath ?? ws.displayPath ?? null,
    spaceId: session.spaceId,
    tabId: session.tabId,
    paneId: session.paneId,
    terminal: session.terminal,
    address: session.agentAddress ?? session.terminal ?? null,
    title: session.title,
    program: session.program,
    isAgent: Boolean(session.isAgent),
    focused: Boolean(session.focused),
    lastStateChangeAt: session.lastStateChangeAt ?? null,
    leadSeq: session.leadSeq ?? 0,
    elapsedMs: Number.isFinite(session.elapsedMs) ? session.elapsedMs : null,
    relativeAge: session.relativeAge ?? "",
    elapsedLabel: session.elapsedLabel ?? "",
  };
}

/**
 * The fixed 20px trailing slot of an Inbox row: the status pill at rest, the ✓ Mark as read
 * action on hover (same slot, so the row never shifts).
 */
export function inboxTrailingSlot(item, { hovered = false } = {}) {
  if (hovered) return { kind: "mark-read" };
  return { kind: "status", status: item?.status ?? null };
}

export function resolveSessionDoneStamp(session) {
  if (Number.isFinite(session?.doneStamp)) return session.doneStamp;
  return sessionStateStamp({ seq: session?.leadSeq });
}

// `orderHold`: under an Order Hold, `{ blocked, done }` item keys as last shown; null sorts both.
export function buildInbox(
  activeWorkspaces = [],
  { showInbox = true, dismissedDone = {}, locale = DEFAULT_LOCALE, orderHold = null } = {},
) {
  const blockedItems = [];
  const doneItems = [];

  for (const ws of activeWorkspaces) {
    const groups =
      ws.branchGroups?.length > 0
        ? ws.branchGroups.map((bg) => ({ branch: bg.branch, sessions: bg.sessions ?? [] }))
        : [{ branch: ws.inlineBranch ?? null, sessions: ws.sessions ?? [] }];

    for (const group of groups) {
      for (const session of group.sessions) {
        if (session.status === "blocked") {
          const doneStamp = resolveSessionDoneStamp(session);
          if (isMarkedRead(dismissedDone, session.key, doneStamp)) continue;
          blockedItems.push({
            ...buildInboxBaseItem(ws, group, session),
            kind: "inbox-item",
            key: `inbox:${session.key}`,
            status: "blocked",
            kindLabel: session.blockedKind ?? null,
            snippet: session.blockedSnippet ?? null,
            snippetSource: session.blockedSnippetSource ?? null,
            doneStamp,
          });
        } else if (session.status === "done") {
          const doneStamp = resolveSessionDoneStamp(session);
          if (isMarkedRead(dismissedDone, session.key, doneStamp)) continue;
          doneItems.push({
            ...buildInboxBaseItem(ws, group, session),
            kind: "inbox-done-item",
            key: `inbox-done:${session.key}`,
            status: "done",
            snippet: null,
            doneStamp,
          });
        }
      }
    }
  }

  sortInboxItems(blockedItems, orderHold?.blocked ?? null);
  sortInboxItems(doneItems, orderHold?.done ?? null);

  const blockedCount = blockedItems.length;
  const doneCount = doneItems.length;
  const count = blockedCount + doneCount;

  return {
    visible: Boolean(showInbox),
    allClear: count === 0,
    count,
    blockedCount,
    doneCount,
    emptyLabel: t(locale, "inbox.empty"),
    blockedItems,
    doneItems,
    items: blockedItems,
  };
}

function resolveChildTerminalTitle(terminal, locale = DEFAULT_LOCALE) {
  return headlessTerminalTitle(terminal, {
    childTerminal: t(locale, "sidebar.childTerminal.defaultTitle"),
  });
}

function resolveChildTerminalStatus(terminal, agent, pane) {
  if (agent?.status) return normalizeStatus(agent.status);
  if (pane?.status) return normalizeStatus(pane.status);
  // A bare terminal's `done` is not an agent turn: it shows idle.
  if (terminal.status === "done") return "idle";
  return normalizeStatus(terminal.status);
}

export function buildChildTerminalTree(
  rootAddresses = [],
  {
    terminals = [],
    panes = [],
    agents = [],
    focused = null,
    resolveBlockedSnippet = null,
    locale = DEFAULT_LOCALE,
    exclude = [],
  } = {},
) {
  const roots = rootAddresses.filter((addr) => typeof addr === "string" && addr.length > 0);
  if (roots.length === 0 || terminals.length === 0) {
    return { list: [], topStatus: null };
  }

  const childrenByParent = new Map();
  for (const term of terminals) {
    if (!term?.address || !term.parent || term.state === "finished") continue;
    if (!childrenByParent.has(term.parent)) childrenByParent.set(term.parent, []);
    childrenByParent.get(term.parent).push(term);
  }

  const paneByTerminal = new Map();
  for (const p of panes) {
    if (p?.terminal) paneByTerminal.set(p.terminal, p);
  }
  const agentByAddress = new Map();
  for (const a of agents) {
    if (a?.address) agentByAddress.set(a.address, a);
  }

  // `exclude`: terminals shown elsewhere (sibling Split Panes) never list as Child Terminals.
  const visited = new Set([...roots, ...exclude]);
  const list = [];
  let topStatus = null;

  function visit(parentAddr, lead) {
    const kids = (childrenByParent.get(parentAddr) ?? []).filter((k) => !visited.has(k.address));
    for (let i = 0; i < kids.length; i += 1) {
      const k = kids[i];
      visited.add(k.address);
      const isLast = i === kids.length - 1;
      const pane = paneByTerminal.get(k.address) ?? null;
      const agent = agentByAddress.get(k.address) ?? null;
      const status = resolveChildTerminalStatus(k, agent, pane);
      if (topStatus === null || statusRank(status) > statusRank(topStatus)) {
        topStatus = status;
      }
      const blockedInfo =
        status === "blocked" && typeof resolveBlockedSnippet === "function"
          ? resolveBlockedSnippet(k, { address: k.address, locale })
          : { kind: null, snippet: null, source: null };

      const isFocused = Boolean(
        pane?.focused ||
          agent?.focused ||
          (focused?.agent && focused.agent === k.address) ||
          (focused?.terminal && focused.terminal === k.address),
      );

      list.push({
        kind: "child-terminal",
        address: k.address,
        parent: k.parent,
        title: resolveChildTerminalTitle(k, locale),
        status,
        attention: describeAttentionStatus(status, locale),
        blockedKind: blockedInfo.kind ?? null,
        blockedSnippet: blockedInfo.snippet ?? null,
        blockedSnippetSource: blockedInfo.source ?? null,
        program: agent?.program ?? pane?.program ?? k.program ?? null,
        depth: lead.length + 1,
        lines: [...lead, isLast ? "└" : "├"],
        connector: isLast ? "└─" : "├─",
        isLast,
        hasPane: Boolean(pane),
        paneId: pane?.pane ?? null,
        isAgent: Boolean(agent),
        focused: isFocused,
      });

      visit(k.address, [...lead, isLast ? "" : "│"]);
    }
  }

  for (const rootAddr of roots) {
    visit(rootAddr, []);
  }

  return { list, topStatus };
}

export function resolveChildTerminalFocusCommand(childTerminal) {
  if (!childTerminal) return null;
  if (childTerminal.hasPane && childTerminal.paneId) {
    return { cmd: "pane.focus", args: { pane: childTerminal.paneId } };
  }
  if (childTerminal.hasPane && childTerminal.address) {
    return { cmd: "pane.focus", args: { terminal: childTerminal.address } };
  }
  if (childTerminal.address) {
    return {
      cmd: "open-peek-window",
      args: {
        terminal: childTerminal.address,
        sessionTitle: childTerminal.title ?? null,
        program: childTerminal.program ?? null,
        status: childTerminal.status ?? null,
        isChildTerminal: true,
        promoteEligible: true,
      },
    };
  }
  return null;
}
