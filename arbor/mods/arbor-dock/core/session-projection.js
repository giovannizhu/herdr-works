// Session Projection: the one rule set that turns a Herdr tab plus its panes and agents into
// what Arbor shows for a Session (lead pane, displayed title, status, Split Panes).
// GPUI-free and i18n-free (callers pass localized fallback labels). Mirrored byte-for-byte
// into arbor-sidebar, arbor-dock, and arbor-toast; MIRROR_GROUPS in tests/i18n-coverage.test.js
// guards parity. Status rules come from Agent Status (`agent-status.js`).

import { compareUrgency, moreUrgentStatus, normalizeStatus } from "./agent-status.js";

const DEFAULT_LABELS = { terminal: "Terminal", agent: "Agent", childTerminal: "Child terminal" };

// Matches Herdr's agents mod: strips leading status glyphs, spinners, separators,
// and Codex's "[ ! ] " / "[ . ] " marks while preserving brackets, quotes, and non-status emoji.
export function cleanLiveTitle(raw) {
  return (raw ?? "")
    .replace(
      /^(?:\[ [!.] \] |[✋⏳]️?(?=\s)|(?!(?:\p{Emoji}️|[#*]⃣))[^\p{L}\p{N}\p{Ps}\p{Pi}\p{Emoji_Presentation}])+/u,
      "",
    )
    .trim();
}

function isPathLike(raw) {
  const stripped = (raw ?? "").replace(/^[^\p{L}\p{N}~/]+/u, "");
  return /^[~/]|^[A-Za-z]:\\/.test(stripped);
}

/** The cleaned live title when it says something (not a path, address, or program name), else "". */
function tellingTitle(raw, terminalAddr, program) {
  const cleaned = cleanLiveTitle(raw);
  if (!cleaned) return "";
  if (terminalAddr && cleaned === terminalAddr) return "";
  if (program?.name && cleaned === program.name) return "";
  if (program?.key && cleaned.toLowerCase() === program.key.toLowerCase()) return "";
  if (isPathLike(raw)) return "";
  if (cleaned.includes("@")) return "";
  return cleaned;
}

const LEADING_SHELL_TOKEN_RE =
  /^(?:(?:\/[^\s]*\/|[a-zA-Z]:\\[^\s]*\\)?-?)?(zsh|bash|fish|sh|tcsh|ksh|nu|pwsh|csh|dash|nushell|powershell|cmd)(?:\.exe)?(?=$|[\s:·—–(\[])/i;

const NON_DESCRIPTIVE_SHELL_SUFFIX_RE =
  /^(?:(?:-+[a-zA-Z]+|\((?:login|interactive|\d+\s*[x×]\s*\d+)\)|\d+\s*[x×]\s*\d+|~(?:\/[^\s]*)?|\/[^\s]*|[A-Za-z0-9._-]+@[A-Za-z0-9._-]+(?::[^\s]*)?)(?:\s+|$))+$/i;

/**
 * Whether a displayed title names only a shell: a shell token (optionally path- or
 * login-dash-prefixed) followed only by non-descriptive suffixes such as flags, `(login)`,
 * sizes, paths, or `user@host`. `zsh -l` and `bash (login)` are generic; `zsh: npm test` is not.
 * Surfaces read the projection's `genericTitle` flag instead of judging titles themselves.
 */
export function isGenericTitle(rawTitle) {
  if (typeof rawTitle !== "string") return false;
  const trimmed = rawTitle.trim();
  if (!trimmed) return false;
  const match = LEADING_SHELL_TOKEN_RE.exec(trimmed);
  if (!match) return false;
  const remainder = trimmed
    .slice(match[0].length)
    .replace(/^\s*(?:[:·—–]|[-–—](?=\s|$))+\s*/, "")
    .trim();
  if (!remainder) return true;
  return NON_DESCRIPTIVE_SHELL_SUFFIX_RE.test(remainder);
}

/**
 * Title of one Split Pane: its `pane.rename` name (ADR 0007; Herdr sets `name` only from
 * `pane.rename`, so it is explicit whatever the text), then a telling live title, then the
 * program name or terminal address. `pane` may be a Herdr pane or a projected split entry.
 */
export function projectPaneTitle(pane, agent = null, labels = DEFAULT_LABELS) {
  const program = agent?.program ?? pane?.program ?? null;
  const paneName = pane?.name || agent?.pane_name || "";
  if (paneName) return paneName;
  const terminalAddr = agent?.address ?? pane?.terminal ?? pane?.address ?? null;
  const telling = tellingTitle(agent?.title || pane?.title || "", terminalAddr, program);
  if (telling) return telling;
  const fallback = agent || program?.agent ? labels.agent : labels.terminal;
  return program?.name || terminalAddr || fallback || DEFAULT_LABELS.terminal;
}

/** A terminal's own title (its name, then a telling live title), or null. */
export function childTerminalOwnTitle(terminal) {
  if (typeof terminal?.name === "string" && terminal.name.trim()) return terminal.name.trim();
  return tellingTitle(terminal?.title ?? "", terminal?.address ?? null, terminal?.program ?? null) || null;
}

/**
 * Title of a terminal without a pane of its own, the same on every surface. A Child Terminal
 * (one with a parent) always gets one, the title its sidebar row and its Peek Window show:
 * its own title, then its template, program name, address, then `labels.childTerminal`.
 * Any other headless terminal gets only its own title, else null, so callers fall back to
 * the Session they resolved.
 */
export function headlessTerminalTitle(terminal, labels = DEFAULT_LABELS) {
  const own = childTerminalOwnTitle(terminal);
  if (!terminal?.parent) return own;
  return (
    own ||
    terminal.template ||
    terminal.program?.name ||
    terminal.address ||
    labels.childTerminal ||
    DEFAULT_LABELS.childTerminal
  );
}

function compareSplits(a, b) {
  return (
    compareUrgency(a.status, b.status) ||
    Number(b.focused) - Number(a.focused) ||
    Number(b.isAgent) - Number(a.isAgent) ||
    b.seq - a.seq ||
    String(a.paneId ?? "").localeCompare(String(b.paneId ?? ""))
  );
}

function isFocused(record, address, focused) {
  return Boolean(
    record?.focused ||
      (focused?.pane && record?.pane && focused.pane === record.pane) ||
      (focused?.terminal && address && focused.terminal === address),
  );
}

/**
 * Project one tab into the Session Arbor shows.
 *
 * ctx.panes / ctx.agents: Herdr snapshot lists (any tab; filtered here).
 * ctx.focused: the snapshot's focused `{ pane, terminal }`, if known.
 * ctx.explicitName: the tab name set by an explicit Arbor rename, if any. It lets a name that
 *   equals the program name win; otherwise such a name is treated as a legacy launch default
 *   (new Quick Launch agent tabs stay unnamed so they revert cleanly to the shell name on exit)
 *   and a telling live title beats it.
 * ctx.labels: localized `{ terminal, agent }` fallback labels.
 *
 * Returns `{ leadPane, leadAgent, title, genericTitle, status, splits }`. `genericTitle` is true
 * when the displayed title names only a shell (see `isGenericTitle`), so surfaces can add context. `splits` lists every terminal or
 * agent pane, most urgent first: `{ pane, agent, paneId, terminal, address, program, title,
 * status, focused, isAgent, seq }` (`pane` is null for an agent whose pane is not in the snapshot).
 */
export function projectSession(tab, ctx = {}) {
  const { panes = [], agents = [], focused = null, explicitName = null } = ctx;
  const labels = { ...DEFAULT_LABELS, ...(ctx.labels ?? {}) };
  const tabPanes = panes.filter((p) => p?.tab === tab.id);
  const tabPaneIds = new Set(tabPanes.map((p) => p.pane).filter(Boolean));
  const tabAgents = agents.filter((a) => a && (a.tab === tab.id || (a.pane && tabPaneIds.has(a.pane))));
  const agentByPane = new Map();
  for (const a of tabAgents) if (a.pane && !agentByPane.has(a.pane)) agentByPane.set(a.pane, a);

  const splits = [];
  const seenPaneIds = new Set();
  for (const p of tabPanes) {
    const ag = agentByPane.get(p.pane) ?? null;
    const isAgent = Boolean(ag || p.program?.agent);
    if (!p.terminal && !isAgent) continue;
    seenPaneIds.add(p.pane);
    const terminal = p.terminal ?? ag?.address ?? null;
    splits.push({
      pane: p,
      agent: ag,
      paneId: p.pane ?? null,
      terminal,
      address: ag?.address ?? terminal,
      program: ag?.program ?? p.program ?? null,
      title: projectPaneTitle(p, ag, labels),
      status: normalizeStatus(ag?.status ?? p.status),
      focused: Boolean(ag?.focused) || isFocused(p, terminal, focused),
      isAgent,
      seq: ag?.seq ?? 0,
    });
  }
  for (const ag of tabAgents) {
    if (ag.tab !== tab.id || (ag.pane && seenPaneIds.has(ag.pane))) continue;
    splits.push({
      pane: null,
      agent: ag,
      paneId: ag.pane ?? null,
      terminal: ag.address ?? null,
      address: ag.address ?? null,
      program: ag.program ?? null,
      title: projectPaneTitle(null, ag, labels),
      status: normalizeStatus(ag.status),
      focused: isFocused(ag, ag.address, focused),
      isAgent: true,
      seq: ag.seq ?? 0,
    });
  }
  splits.sort(compareSplits);

  const topAgent = splits.find((s) => s.isAgent) ?? null;
  let leadPane = null;
  let leadAgent = null;
  if (topAgent) {
    leadPane = topAgent.pane;
    leadAgent = topAgent.agent;
  } else {
    leadPane =
      tabPanes.find((p) => p.focused && p.terminal) ?? tabPanes.find((p) => p.terminal) ?? tabPanes[0] ?? null;
  }

  let status = normalizeStatus(tab.status);
  for (const s of splits) if (s.isAgent) status = moreUrgentStatus(status, s.status);
  if (!topAgent && leadPane?.status) status = moreUrgentStatus(status, normalizeStatus(leadPane.status));

  const program = leadAgent?.program ?? leadPane?.program ?? null;
  const progName = program?.name ?? null;
  const terminalAddr = leadAgent?.address ?? leadPane?.terminal ?? null;
  const telling = tellingTitle(leadAgent?.title || leadPane?.title || "", terminalAddr, program);
  const explicit = Boolean(tab.name) && explicitName === tab.name;
  const userNamed = Boolean(tab.named) && Boolean(tab.name) && (tab.name !== progName || explicit);
  const title = userNamed ? tab.name : telling || progName || tab.name || labels.terminal;

  return { leadPane, leadAgent, title, genericTitle: isGenericTitle(title), status, splits };
}
