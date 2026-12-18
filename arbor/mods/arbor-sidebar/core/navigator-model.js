// Pure GPUI-free model for Arbor's two-mode Quick Switcher / Folder Navigator dialog:
// overlay spec, fuzzy ranking, path parsing, breadcrumbs, directory listing scripts and
// parsing, child-folder filtering, and keyboard landing-action resolution.

import { abbreviateHome, normalizePath, splitDisplayPath } from "./path-tree.js";
import { normalizeLocale, t } from "./i18n.js";
import { moreUrgentStatus, normalizeStatus } from "./agent-status.js";
import { compareByLastStateChange } from "./last-state-change.js";

export const SWITCHER_OVERLAY_KEY = "arbor-switcher";
export const SWITCHER_DIALOG_SIZE = Object.freeze({ width: 720, height: 520 });
export const MAX_LISTED_CHILDREN = 500;
export const LISTING_TIMEOUT_MS = 5000;

export const LANDING_ACTIONS = Object.freeze(["agent", "terminal", "sidebar"]);

/**
 * `openOverlay` spec for the unified dialog. `mode` is "switcher" or "navigator".
 */
export function buildSwitcherOverlaySpec({ mode = "switcher", machine = null, path = null, query = "" } = {}) {
  return {
    mod: "arbor-sidebar",
    kind: "dialog",
    key: SWITCHER_OVERLAY_KEY,
    width: SWITCHER_DIALOG_SIZE.width,
    height: SWITCHER_DIALOG_SIZE.height,
    props: {
      overlayMode: "switcher",
      switcherMode: mode === "navigator" ? "navigator" : "switcher",
      machine: machine ?? null,
      path: typeof path === "string" && path ? path : null,
      query: typeof query === "string" ? query : "",
    },
  };
}

// ---------------------------------------------------------------------------
// Paths
// ---------------------------------------------------------------------------

/** A query switches the Quick Switcher into path browsing when it starts with `/`, `~/`, or is `~`. */
export function isPathQuery(text) {
  if (typeof text !== "string") return false;
  return text.startsWith("/") || text.startsWith("~/") || text === "~";
}

/** Join a display or absolute directory with a child name without producing `//`. */
export function joinPath(dir, name) {
  const base = normalizePath(dir);
  const child = String(name ?? "").replace(/^\/+/, "");
  if (!child) return base;
  return base === "/" ? `/${child}` : `${base}/${child}`;
}

export function parentPath(path) {
  const p = normalizePath(path);
  if (p === "/" || p === "~") return p;
  const idx = p.lastIndexOf("/");
  if (idx < 0) return "~";
  if (idx === 0) return "/";
  return p.slice(0, idx);
}

/**
 * Split the navigator input into the directory to list and the trailing child filter.
 *   "~/work/pla" -> { dir: "~/work", filter: "pla" }
 *   "~/work/"    -> { dir: "~/work", filter: "" }
 *   "~"          -> { dir: "~",      filter: "" }
 *   "pla"        -> { dir: baseDir,  filter: "pla" } (relative to the last directory)
 */
export function parseNavigatorInput(input, baseDir = "~") {
  const raw = typeof input === "string" ? input.trim() : "";
  if (!raw) return { dir: normalizePath(baseDir), filter: "" };
  if (raw === "~") return { dir: "~", filter: "" };
  const absolute = raw.startsWith("/") || raw.startsWith("~/");
  const base = normalizePath(baseDir);
  const full = absolute ? raw : `${base === "/" ? "" : base}/${raw}`;
  const idx = full.lastIndexOf("/");
  const dirPart = idx === 0 ? "/" : full.slice(0, idx);
  return { dir: normalizePath(dirPart || "/"), filter: full.slice(idx + 1) };
}

/**
 * Clickable ancestor breadcrumbs for a display path.
 *   "~/workspace/platform" -> ~ / workspace / platform
 *   "/opt/tools"           -> / / opt / tools
 */
export function buildBreadcrumbs(displayPath) {
  const p = normalizePath(displayPath);
  const { parentSegments, basename } = splitDisplayPath(p);
  const segments = [...parentSegments, basename];
  const crumbs = [];
  let acc = "";
  for (const seg of segments) {
    if (seg === "~" || seg === "/") acc = seg;
    else acc = acc ? joinPath(acc, seg) : seg;
    crumbs.push({ label: seg, path: acc });
  }
  return crumbs;
}

/** Display form of an absolute folder on a machine (`~`-relative when its home is known). */
export function displayFolder(absPath, home = "") {
  return abbreviateHome(absPath, home);
}

/** Expand a `~` display path into an absolute path when the machine's home is known. */
export function expandHome(path, home = "") {
  const p = normalizePath(path);
  if (!home) return p;
  if (p === "~") return normalizePath(home);
  if (p.startsWith("~/")) return joinPath(home, p.slice(2));
  return p;
}

/**
 * Common parent of tracked Workspace folders on one machine: the deepest directory that
 * contains every Workspace's parent directory. Falls back to `~` when nothing is tracked
 * or the only common ancestor is the filesystem root.
 */
export function commonParentFolder(folders = [], home = "") {
  const parents = folders
    .filter((f) => typeof f === "string" && f.trim())
    .map((f) => parentPath(displayFolder(f, home)));
  if (parents.length === 0) return "~";
  const split = (p) => (p === "/" ? ["/"] : p.startsWith("/") ? ["/", ...p.slice(1).split("/")] : p.split("/"));
  let common = split(parents[0]);
  for (const p of parents.slice(1)) {
    const segs = split(p);
    let i = 0;
    while (i < common.length && i < segs.length && common[i] === segs[i]) i += 1;
    common = common.slice(0, i);
  }
  if (common.length === 0 || (common.length === 1 && common[0] === "/")) return "~";
  if (common[0] === "/") return `/${common.slice(1).join("/")}`;
  return common.join("/");
}

// ---------------------------------------------------------------------------
// Directory listing + mkdir (one `exec("sh")` code path for local and `{ on: machine }`)
// ---------------------------------------------------------------------------

const EXPAND_TILDE = 'p=$1; case "$p" in "~") p=$HOME ;; "~/"*) p=$HOME/${p#"~/"} ;; esac';

// Prints $HOME, then the resolved directory, then up to MAX_LISTED_CHILDREN child directory names.
export const LIST_DIRECTORY_SCRIPT = [
  EXPAND_TILDE,
  'printf "%s\\n" "$HOME"',
  'cd -- "$p" 2>/dev/null || exit 3',
  "pwd",
  `for d in * .*; do case "$d" in .|..) continue ;; esac; [ -d "$d" ] && printf "%s\\n" "$d"; done | head -n ${MAX_LISTED_CHILDREN}`,
].join("\n");

// `mkdir -p` the folder and print its resolved absolute path.
export const MAKE_DIRECTORY_SCRIPT = [EXPAND_TILDE, 'mkdir -p -- "$p" && cd -- "$p" && pwd'].join("\n");

export function buildListDirectoryCommand(path) {
  return { cmd: "sh", args: ["-c", LIST_DIRECTORY_SCRIPT, "arbor-ls", path] };
}

export function buildMakeDirectoryCommand(path) {
  return { cmd: "sh", args: ["-c", MAKE_DIRECTORY_SCRIPT, "arbor-mkdir", path] };
}

/** Parse the listing script's output: `{ ok, home, absDir, names, truncated }`. */
export function parseDirectoryListing(result) {
  const lines = String(result?.stdout ?? "")
    .split("\n")
    .map((l) => l.replace(/\r$/, ""));
  const home = lines[0]?.trim() || "";
  if (result?.code !== 0) return { ok: false, home, absDir: null, names: [], truncated: false };
  const absDir = normalizePath(lines[1]?.trim() || "/");
  const names = [...new Set(lines.slice(2).filter((l) => l && l !== "." && l !== ".."))];
  names.sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }));
  return { ok: true, home, absDir, names, truncated: names.length >= MAX_LISTED_CHILDREN };
}

/** Validate a `New Folder…` name relative to the current directory. Returns an i18n error key or null. */
export function validateFolderNameKey(name) {
  const raw = typeof name === "string" ? name.trim() : "";
  if (!raw) return "navigator.error.emptyFolderName";
  if (raw.includes("\0")) return "navigator.error.invalidFolderName";
  if (raw.startsWith("/") || raw.startsWith("~")) return "navigator.error.relativeFolderName";
  const segs = raw.split("/").filter(Boolean);
  if (segs.length === 0 || segs.some((s) => s === "." || s === "..")) return "navigator.error.invalidFolderName";
  return null;
}

/** Validate a `New Folder…` name relative to the current directory. Returns a localized error string or null. */
export function validateFolderName(name, locale = "en") {
  const key = validateFolderNameKey(name);
  return key ? t(locale, key) : null;
}

/** Extract raw CLI stderr detail verbatim from an exec result or rejected error, if present. */
export function extractRawStderr(result = null, err = null) {
  const fromResult = typeof result?.stderr === "string" ? result.stderr.trim() : "";
  if (fromResult) return fromResult;
  const fromErr = typeof err?.stderr === "string" ? err.stderr.trim() : "";
  return fromErr || null;
}

/** Format a structured navigator error descriptor while preserving raw CLI stderr verbatim. */
export function formatNavigatorError(descriptor, locale = "en") {
  if (!descriptor) return null;
  if (typeof descriptor === "string") return descriptor;
  const message = descriptor.key ? t(locale, descriptor.key, descriptor.params ?? null) : "";
  const detail = typeof descriptor.detail === "string" ? descriptor.detail.trim() : "";
  if (message && detail) return t(locale, "navigator.error.withDetail", { message, detail });
  return message || detail || null;
}

/** Localized directory listing truncation notice for folders capped at `MAX_LISTED_CHILDREN`. */
export function formatTruncationNotice(locale = "en", limit = MAX_LISTED_CHILDREN) {
  return t(locale, "navigator.empty.truncated", { limit });
}

/** Localized transient `InputState` placeholders for Quick Switcher / Folder Navigator. */
export function resolveSwitcherPlaceholders(locale = "en", mode = "switcher") {
  return {
    search: t(locale, mode === "navigator" ? "navigator.input.placeholder" : "switcher.input.placeholder"),
    newFolder: t(locale, "navigator.newFolder.placeholder"),
  };
}

/** Clamp a saved UTF-16 selection range cleanly against a replacement input string length. */
export function clampInputSelection(range, textLength) {
  const len = Math.max(0, Number.isFinite(textLength) ? Math.trunc(textLength) : 0);
  if (!range || !Number.isFinite(range.start) || !Number.isFinite(range.end)) {
    return { start: len, end: len };
  }
  const start = Math.max(0, Math.min(len, Math.trunc(range.start)));
  const end = Math.max(0, Math.min(len, Math.trunc(range.end)));
  return { start: Math.min(start, end), end: Math.max(start, end) };
}

/** Release any previously retired `InputState` handles once their event callbacks have returned. */
export function releaseRetiredInputs(sw) {
  if (!sw || !Array.isArray(sw.retiredInputs) || sw.retiredInputs.length === 0) return;
  const retired = sw.retiredInputs.splice(0, sw.retiredInputs.length);
  for (const input of retired) {
    try {
      input?.release?.();
    } catch {}
  }
}

/**
 * Recreate `sw.input` only when `locale` or `mode` changes (including non-tab transitions via
 * `Tab` completion or typing/backspacing `/` or `~/`), preserving value, selection range,
 * `change`/`submit` listeners, and focus without releasing an input inside its own event dispatch.
 */
export function syncSwitcherSearchInput(
  sw,
  {
    locale,
    mode,
    value = "",
    createInput,
    onChange = null,
    onSubmit = null,
    preserveSelection = false,
    refocus = false,
    deferRelease = false,
    scheduleRelease = null,
  } = {},
) {
  const resolvedLocale = normalizeLocale(locale);
  const resolvedMode = mode === "navigator" ? "navigator" : "switcher";
  if (sw.input && sw.inputLocale === resolvedLocale && sw.inputMode === resolvedMode) {
    return false;
  }

  const prev = sw.input ?? null;
  const nextValue = typeof value === "string" ? value : "";
  let prevRange = null;
  if (preserveSelection && prev && typeof prev.selected_range === "function") {
    try {
      prevRange = clampInputSelection(prev.selected_range(), nextValue.length);
    } catch {}
  }

  const { search } = resolveSwitcherPlaceholders(resolvedLocale, resolvedMode);
  const input = createInput({ placeholder: search, value: nextValue });
  sw.input = input;
  sw.inputLocale = resolvedLocale;
  sw.inputMode = resolvedMode;

  if (typeof onChange === "function") {
    input.on("change", (ev, cx) => {
      if (sw.input !== input) return;
      onChange(ev, cx, input);
    });
  }
  if (typeof onSubmit === "function") {
    input.on("submit", (ev, cx) => {
      if (sw.input !== input) return;
      onSubmit(ev, cx, input);
    });
  }

  const range = prevRange ?? { start: nextValue.length, end: nextValue.length };
  input.set_selected_range?.(range);
  if (refocus) {
    input.focus?.();
  }

  if (prev) {
    if (deferRelease) {
      if (!Array.isArray(sw.retiredInputs)) sw.retiredInputs = [];
      sw.retiredInputs.push(prev);
      if (typeof scheduleRelease === "function") {
        scheduleRelease(() => releaseRetiredInputs(sw));
      }
    } else {
      try {
        prev.release?.();
      } catch {}
    }
  }
  return true;
}

// ---------------------------------------------------------------------------
// Fuzzy ranking
// ---------------------------------------------------------------------------

const BOUNDARY = new Set(["/", "-", "_", ".", " ", ":", "@", "#"]);

/**
 * Score `query` against `text`: substring hits beat scattered subsequences, prefix and
 * word-boundary hits beat mid-word hits, and shorter texts win ties. `null` = no match.
 */
export function fuzzyScore(query, text) {
  const q = String(query ?? "").toLowerCase();
  const t = String(text ?? "").toLowerCase();
  if (!q) return 0;
  if (!t) return null;
  const at = t.indexOf(q);
  if (at >= 0) {
    const boundary = at === 0 || BOUNDARY.has(t[at - 1]);
    return 1000 + (at === 0 ? 300 : boundary ? 150 : 0) + (t.length === q.length ? 200 : 0) - Math.min(t.length, 200);
  }
  let score = 0;
  let ti = 0;
  let prev = -2;
  for (const ch of q) {
    const found = t.indexOf(ch, ti);
    if (found < 0) return null;
    score += 10;
    if (found === prev + 1) score += 15;
    if (found === 0 || BOUNDARY.has(t[found - 1])) score += 20;
    score -= Math.min(found - ti, 10);
    prev = found;
    ti = found + 1;
  }
  return score - Math.min(t.length, 200) / 4;
}

const KIND_ORDER = { workspace: 0, "branch-group": 2, session: 3, dormant: 4 };
const KIND_BONUS = { 0: 40, 2: 25, 3: 15, 4: 0 };

export const SWITCHER_SECTION_ORDER = Object.freeze({
  "needs-you": 0,
  pinned: 1,
  workspaces: 2,
  sessions: 3,
});

const SWITCHER_SECTION_LABEL_KEYS = Object.freeze({
  "needs-you": "switcher.section.needsYou",
  pinned: "switcher.section.pinned",
  workspaces: "switcher.section.workspaces",
  sessions: "switcher.section.sessions",
});

/** Section bucket for empty-query Quick Switcher ranking & visual headers. */
export function switcherEmptySection(item) {
  if (!item) return "sessions";
  if (item.kind === "session" && item.status === "blocked") return "needs-you";
  if (item.pinned) return "pinned";
  if (item.kind === "workspace" || item.kind === "branch-group") return "workspaces";
  return "sessions";
}

function itemRank(item) {
  if (item.kind === "workspace" && item.dormant) return KIND_ORDER.dormant;
  return KIND_ORDER[item.kind] ?? 5;
}

function itemFields(item) {
  return [
    [item.label, 1],
    [item.workspaceName, 0.8],
    [item.branch, 0.8],
    [item.displayPath, 0.6],
    [item.machine, 0.5],
    [item.program, 0.5],
  ];
}

/**
 * Rank Quick Switcher items. Every whitespace-separated token must match at least one
 * field (label, workspace, branch, path, machine, program). Empty query: blocked ("Needs you")
 * Sessions first, then Pinned items, then Workspaces / Branch Groups (Active before Dormant),
 * then other live Sessions. `recency` is a Last State Change (ADR 0018); null sorts as oldest.
 */
export function rankSwitcherItems(items = [], query = "", { limit = 60 } = {}) {
  const tokens = String(query ?? "")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  const scored = [];
  for (const item of items) {
    let total = 0;
    let ok = true;
    for (const token of tokens) {
      let best = null;
      for (const [text, weight] of itemFields(item)) {
        if (!text) continue;
        const s = fuzzyScore(token, text);
        if (s !== null && (best === null || s * weight > best)) best = s * weight;
      }
      if (best === null) {
        ok = false;
        break;
      }
      total += best;
    }
    if (!ok) continue;
    // Live targets outrank Dormant ones at comparable match quality; pins rank first.
    if (tokens.length) total += (item.pinned ? 60 : 0) + (KIND_BONUS[itemRank(item)] ?? 0);
    scored.push({ item, score: total });
  }
  scored.sort((a, b) => {
    if (tokens.length) {
      return (
        b.score - a.score ||
        itemRank(a.item) - itemRank(b.item) ||
        (b.item.recency ?? 0) - (a.item.recency ?? 0) ||
        String(a.item.label).localeCompare(String(b.item.label), undefined, { sensitivity: "base" })
      );
    }
    const secA = SWITCHER_SECTION_ORDER[switcherEmptySection(a.item)] ?? 9;
    const secB = SWITCHER_SECTION_ORDER[switcherEmptySection(b.item)] ?? 9;
    return (
      secA - secB ||
      Number(Boolean(b.item.pinned)) - Number(Boolean(a.item.pinned)) ||
      itemRank(a.item) - itemRank(b.item) ||
      (b.item.recency ?? 0) - (a.item.recency ?? 0) ||
      String(a.item.label).localeCompare(String(b.item.label), undefined, { sensitivity: "base" })
    );
  });
  return scored.slice(0, limit).map((s) => s.item);
}

/**
 * Interleave non-selectable uppercase section headers into empty-query Quick Switcher results
 * while preserving exact `0..results.length-1` `itemIndex` mapping for keyboard navigation.
 */
export function buildSwitcherDisplayEntries(results = [], query = "", locale = "en") {
  const list = Array.isArray(results) ? results : [];
  if (String(query ?? "").trim().length > 0) {
    return list.map((item, itemIndex) => ({ kind: "item", item, itemIndex }));
  }
  const entries = [];
  let currentSection = null;
  for (let i = 0; i < list.length; i += 1) {
    const item = list[i];
    const section = switcherEmptySection(item);
    if (section !== currentSection) {
      currentSection = section;
      entries.push({
        kind: "header",
        section,
        label: t(locale, SWITCHER_SECTION_LABEL_KEYS[section] ?? "switcher.section.sessions"),
        urgent: section === "needs-you",
      });
    }
    entries.push({ kind: "item", item, itemIndex: i });
  }
  return entries;
}

/** Map a selectable item index (`0..results.length-1`) to its visual child index for scrolling. */
export function switcherDisplayIndexForSelection(entries = [], selectedIndex = 0) {
  const idx = entries.findIndex((entry) => entry.kind === "item" && entry.itemIndex === selectedIndex);
  return idx >= 0 ? idx : Math.max(0, selectedIndex);
}

/** True when Folder Navigator prepends the inline "+ Create new folder…" action row above folder rows. */
export function showInlineCreateFolderRow(view) {
  return Boolean(
    view?.mode === "navigator" &&
    view.listing?.status === "ready" &&
    !view.newFolder?.open,
  );
}

/** Map a selectable Folder Navigator row index (`0..rows.length-1`) to its visual scroll index. */
export function navigatorDisplayIndexForSelection(view, selectedIndex = view?.selected ?? 0) {
  const offset = showInlineCreateFolderRow(view) ? 1 : 0;
  return Math.max(0, selectedIndex) + offset;
}

// ---------------------------------------------------------------------------
// Quick Switcher items from the published dock context
// ---------------------------------------------------------------------------

function topStatus(sessions) {
  let top = null;
  for (const s of sessions) {
    if (!s.status) continue;
    top = top === null ? normalizeStatus(s.status) : moreUrgentStatus(top, s.status);
  }
  return top;
}

function latestOf(sessions) {
  return [...sessions].sort(compareByLastStateChange)[0] ?? null;
}

function focusTarget(s) {
  if (!s) return null;
  return { tabId: s.tabId ?? null, paneId: s.paneId ?? null, spaceId: s.spaceId ?? null, address: s.address ?? null };
}

/**
 * Flatten `herdr-works.arbor.dockContext` (Active + Dormant Workspaces with accents, live Sessions)
 * plus pins into Quick Switcher items. Branch Groups are derived from Sessions whose
 * Workspace spans 2+ distinct checkout folders or branches.
 */
export function buildSwitcherItems({ dockContext = null, pins = [], locale = "en" } = {}) {
  const workspaces = Array.isArray(dockContext?.workspaces) ? dockContext.workspaces : [];
  const sessions = Array.isArray(dockContext?.sessions) ? dockContext.sessions : [];
  const pinnedWs = new Set(pins.filter((p) => p?.kind === "workspace").map((p) => p.key));
  const pinnedSessions = new Set(pins.filter((p) => p?.kind === "session").map((p) => p.key));
  const sessionsByWs = new Map();
  for (const s of sessions) {
    if (!sessionsByWs.has(s.workspaceKey)) sessionsByWs.set(s.workspaceKey, []);
    sessionsByWs.get(s.workspaceKey).push(s);
  }

  const items = [];
  for (const ws of workspaces) {
    const wsSessions = sessionsByWs.get(ws.key) ?? [];
    items.push({
      id: `ws:${ws.key}`,
      kind: "workspace",
      key: ws.key,
      workspaceKey: ws.key,
      label: ws.name,
      workspaceName: ws.name,
      displayPath: ws.displayPath ?? ws.folder,
      folder: ws.folder,
      machine: ws.machine ?? null,
      branch: ws.inlineBranch ?? null,
      accentKey: ws.accentKey ?? null,
      accentCustom: Boolean(ws.accentCustom),
      status: ws.dormant ? null : (ws.status ?? null),
      dormant: Boolean(ws.dormant),
      pinned: pinnedWs.has(ws.key),
      recency: latestOf(wsSessions)?.lastStateChangeAt ?? null,
      focus: ws.dormant ? null : focusTarget(ws.latestSession) ?? (ws.primarySpaceId ? { spaceId: ws.primarySpaceId } : null),
    });

    const groups = new Map();
    for (const s of wsSessions) {
      const gid = `${s.folder ?? ws.folder}\0${s.branch ?? ""}`;
      if (!groups.has(gid)) groups.set(gid, { folder: s.folder ?? ws.folder, branch: s.branch ?? null, sessions: [] });
      groups.get(gid).sessions.push(s);
    }
    if (groups.size >= 2) {
      for (const g of groups.values()) {
        const latest = latestOf(g.sessions);
        items.push({
          id: `bg:${ws.key}#${g.folder}@${g.branch ?? ""}`,
          kind: "branch-group",
          key: `${ws.key}#${g.folder}@${g.branch ?? ""}`,
          workspaceKey: ws.key,
          label: g.branch ? `${ws.name} ⎇ ${g.branch}` : `${ws.name} · ${splitDisplayPath(g.folder).basename}`,
          workspaceName: ws.name,
          displayPath: g.sessions[0]?.displayPath ?? g.folder,
          folder: g.folder,
          machine: ws.machine ?? null,
          branch: g.branch,
          accentKey: ws.accentKey ?? null,
          accentCustom: Boolean(ws.accentCustom),
          status: topStatus(g.sessions),
          dormant: false,
          pinned: false,
          recency: latest?.lastStateChangeAt ?? null,
          focus: focusTarget(latest),
        });
      }
    }
  }

  for (const s of sessions) {
    items.push({
      id: `session:${s.key ?? s.tabId}`,
      kind: "session",
      key: s.key ?? s.tabId,
      workspaceKey: s.workspaceKey,
      label: s.title || t(locale, "switcher.item.defaultSession"),
      untitled: !s.title,
      workspaceName: s.workspaceName ?? "",
      displayPath: s.displayPath ?? s.folder,
      folder: s.folder,
      machine: s.machine ?? null,
      branch: s.branch ?? null,
      accentKey: s.accentKey ?? null,
      accentCustom: Boolean(s.accentCustom),
      status: s.status ?? null,
      dormant: false,
      pinned: pinnedSessions.has(s.key ?? s.tabId),
      program: s.program?.name ?? null,
      programInfo: s.program ?? null,
      recency: s.lastStateChangeAt ?? null,
      focus: focusTarget(s),
    });
  }
  return items;
}

// ---------------------------------------------------------------------------
// Machines + keyboard landing actions
// ---------------------------------------------------------------------------

/** Machine selector pills: `local` plus every non-temporary remote, badging unreachable ones. */
export function buildMachinePills({ runtimeMachines = [], remoteMachines = [], extra = [], locale = "en" } = {}) {
  const byName = new Map();
  const put = (name, state) => {
    if (!name) return;
    const prev = byName.get(name);
    if (!prev || prev === "unreachable" || state === "connected") byName.set(name, state);
  };
  for (const m of remoteMachines) {
    if (m?.name && !m.temporary) put(m.name, m.state === "connected" ? "connected" : (m.state ?? "unreachable"));
  }
  for (const m of runtimeMachines) {
    if (m?.name) put(m.name, m.layout === "ready" ? "connected" : m.layout === "loading" ? "connecting" : "unreachable");
  }
  for (const name of extra) if (name && !byName.has(name)) put(name, "unreachable");
  const remotes = [...byName.entries()]
    .sort(([a], [b]) => a.localeCompare(b, undefined, { sensitivity: "base" }))
    .map(([name, state]) => ({ id: name, label: name, state, reachable: state === "connected" }));
  return [{ id: null, label: t(locale, "navigator.machine.local"), state: "connected", reachable: true }, ...remotes];
}

/**
 * Footer Landing Action buttons for the active switcher/navigator view.
 * Live Workspaces / Sessions focus; folders and Dormant Workspaces launch or reveal.
 */
export function resolveLandingButtons(view, locale = "en") {
  const live = view?.mode === "switcher" && view.target?.item && !view.target.item.dormant;
  if (live) {
    return [
      {
        action: "agent",
        label:
          view.target.item.kind === "session"
            ? t(locale, "switcher.action.focusSession")
            : t(locale, "switcher.action.focus"),
      },
      { action: "terminal", label: t(locale, "switcher.action.openTerminal") },
    ];
  }
  const dormantItem = view?.mode === "switcher" && Boolean(view.target?.item?.dormant);
  return [
    { action: "agent", label: t(locale, "switcher.action.startPrimaryAgent") },
    { action: "terminal", label: t(locale, "switcher.action.openTerminal") },
    {
      action: "sidebar",
      label: dormantItem
        ? t(locale, "switcher.action.revealInSidebar")
        : t(locale, "switcher.action.addToSidebarOnly"),
    },
  ];
}

/**
 * Map an Enter key event to a landing action:
 * `Enter` -> "agent", `Alt+Enter` -> "terminal", `Cmd+Enter` (macOS) / `Ctrl+Enter` -> "sidebar".
 */
// GPUI's own Tab binding moves focus before a raw on_key_down sees Tab, so the dialog binds
// Tab / Shift+Tab as actions under its key context (verified live on macOS).
export const SWITCHER_KEY_CONTEXT = "ArborSwitcher";
export const SWITCHER_ACTIONS = Object.freeze({
  complete: "arbor_switcher::Complete",
  parent: "arbor_switcher::Parent",
});

export function switcherKeyBindings() {
  return [
    { keystroke: "tab", action: SWITCHER_ACTIONS.complete, context: SWITCHER_KEY_CONTEXT },
    { keystroke: "shift-tab", action: SWITCHER_ACTIONS.parent, context: SWITCHER_KEY_CONTEXT },
  ];
}

export function resolveLandingKey(event, platform = null) {
  const key = String(event?.key ?? "").toLowerCase();
  if (key !== "enter" && key !== "return") return null;
  const mods = event?.modifiers ?? {};
  if (mods.alt) return "terminal";
  const primary = platform === "macos" ? mods.platform : mods.control || mods.platform;
  if (primary) return "sidebar";
  return "agent";
}
