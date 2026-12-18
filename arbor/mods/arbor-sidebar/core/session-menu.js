// GPUI-free model of the Session right-click menu: which rows it shows, its explicit popup
// height (Herdr popups need a definite height), and the text its Copy page copies.
//
// Main page:  Peek · Copy ▸ · Rename… | Split right · Split down |
//             Mark as read · Add/Remove To-Do · Restart agent · [Restart with account ▸] ·
//             Pin / Unpin (Sessions only) | Close
// Copy page:  ‹ Copy · Path · Resume command · Title  (never taller than the main page)
// Accounts page: ‹ Restart with account · [note] · the machine's Accounts (scrolls past the
//             main page's height). Restart with account shows only when an account manager
//             runs on the Session's machine (core/account-restart.js).
//
// Rename… is always present for Sidebar rows (with a muted "Double-click" hint) and Narrow Rail
// pucks (without the hint, since pucks focus on click and never rename on double-click).
// A Focus Dock pill (`origin: "dock"`) gets the dock's own rows instead (core/dock-menu.js),
// with the same Restart with account row and Accounts page.

import { dockSessionMenuRows } from "./dock-menu.js";
import { isSplitPaneKind, SESSION_MENU_LAYOUT } from "./session-rename.js";
import { isMarkedRead } from "./session-read.js";

export const SEPARATOR = "separator";

function finiteNumberOrNull(v) {
  if (v === null || v === undefined || typeof v === "boolean") return null;
  if (typeof v === "string" && v.trim() === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/** Plain, serializable description of a live Session / split-pane agent for overlay props. */
export function sessionMenuTarget(session, extra = {}) {
  const program = session?.program
    ? { key: session.program.key ?? null, name: session.program.name ?? null }
    : null;
  const split = isSplitPaneKind(session?.kind);
  const canonicalKey = split
    ? (session?.key ?? null)
    : (session?.sessionKey ?? session?.tabId ?? session?.key ?? null);
  return {
    kind: split ? session.kind : "session",
    key: canonicalKey,
    sessionKey: session?.sessionKey ?? session?.tabId ?? (split ? null : (session?.key ?? null)),
    tabId: session?.tabId ?? (split ? null : (session?.sessionKey ?? session?.key ?? null)),
    spaceId: session?.spaceId ?? null,
    paneId: session?.paneId ?? null,
    address: session?.address ?? null,
    agentAddress: session?.agentAddress ?? null,
    terminal: session?.terminal ?? null,
    workspaceKey: session?.workspaceKey ?? null,
    machine: session?.machine ?? null,
    cwd: session?.cwd ?? null,
    folder: session?.folder ?? null,
    paneCount: finiteNumberOrNull(session?.paneCount),
    title: session?.title ?? "",
    status: session?.status ?? null,
    blockedSnippet: session?.blockedSnippet ?? session?.snippet ?? null,
    isAgent: Boolean(session?.isAgent),
    doneStamp: finiteNumberOrNull(session?.doneStamp),
    leadSeq: finiteNumberOrNull(session?.leadSeq),
    workingSince: finiteNumberOrNull(session?.tabWorkingSince ?? session?.workingSince),
    program,
    ...extra,
  };
}

/**
 * True when the Session menu's Rename… row should show the "Double-click" shortcut hint.
 * Only Sidebar tree rows support double-click inline rename; Narrow Rail, Inbox, To-Do, and
 * Focus Dock surfaces do not.
 */
export function sessionMenuShowsRenameHint(target = {}) {
  const origin = target?.origin ?? null;
  return !origin || origin === "sidebar";
}

/** Ordered row ids of the main page (`SEPARATOR` marks a divider). */
export function sessionMenuRows(target = {}, { accounts = false } = {}) {
  if (target?.origin === "dock") return dockSessionMenuRows(target.dock ?? {}, { accounts });
  const split = isSplitPaneKind(target?.kind);
  const rows = ["peek", "copy", "rename", SEPARATOR, "split-right", "split-down", SEPARATOR, "mark-read", "todo", "restart"];
  if (accounts) rows.push("restart-account");
  if (!split) rows.push("pin");
  rows.push(SEPARATOR, "close");
  return rows;
}

/** Ordered row ids of the Copy page. */
export const SESSION_COPY_ROWS = Object.freeze(["back", "copy-path", "copy-resume", "copy-title"]);

/** Pixel height of a list of rows, including the popup padding. */
export function sessionMenuRowsHeight(rows) {
  const L = SESSION_MENU_LAYOUT;
  const count = rows.length;
  if (count === 0) return 2 * L.PADDING;
  const body = rows.reduce((sum, id) => sum + (id === SEPARATOR ? L.SEPARATOR_HEIGHT : L.ROW_HEIGHT), 0);
  return 2 * L.PADDING + body + (count - 1) * L.ROW_GAP;
}

/**
 * Explicit popup height: the main page (the Copy page and rename mode always fit inside it).
 * `accounts`: the main page shows Restart with account.
 */
export function sessionMenuHeight(target = {}, { accounts = false } = {}) {
  return sessionMenuRowsHeight(sessionMenuRows(target, { accounts }));
}

// The Accounts page's note explaining why the user must choose (up to three lines of small text).
export const SESSION_ACCOUNT_NOTE_HEIGHT = 52;

/** Height of the Accounts page: back row, optional note, `count` Accounts, capped at `cap`. */
export function sessionAccountPageHeight({ count = 0, note = false, cap = Infinity } = {}) {
  const L = SESSION_MENU_LAYOUT;
  const items = 1 + (note ? 1 : 0) + count;
  const body = L.ROW_HEIGHT * (1 + count) + (note ? SESSION_ACCOUNT_NOTE_HEIGHT : 0) + (items - 1) * L.ROW_GAP;
  return Math.min(cap, 2 * L.PADDING + body);
}

/** True when a done or blocked Session has not been marked as read since its last state change. */
export function isSessionUnread(target, dismissedDone = {}, doneStamp = 1) {
  if (target?.status !== "done" && target?.status !== "blocked") return false;
  return !isMarkedRead(dismissedDone, target?.sessionKey ?? target?.key ?? target?.tabId, doneStamp);
}

// A leading `=` stays quoted: zsh expands an unquoted `=name` into that command's path.
const SAFE_SHELL_WORD = /^[A-Za-z0-9_@%+:,./-][A-Za-z0-9_@%+=:,./-]*$/;
// C0/C1 controls and DEL: typed into a terminal they act as keystrokes (Enter, Ctrl-C, Escape),
// and no POSIX quoting can carry them safely.
const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f]/;

/** POSIX-quote one argument for a shell command line. */
export function shellQuote(arg) {
  const s = String(arg ?? "");
  if (s && SAFE_SHELL_WORD.test(s)) return s;
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

/** True when `arg` holds a character no typed command line may carry (see CONTROL_CHARS). */
export function hasControlChars(arg) {
  return CONTROL_CHARS.test(String(arg ?? ""));
}

/**
 * A shell command line for an argv (what Copy ▸ Resume command copies and Restart types), or ""
 * when an argument holds a control character.
 */
export function shellCommandLine(argv) {
  if (!Array.isArray(argv) || argv.length === 0 || argv.some(hasControlChars)) return "";
  return argv.map(shellQuote).join(" ");
}

/**
 * The text a Copy page row copies, or "" when there is nothing to copy.
 * `resume` is the resolved `{ resumable, argv }` for the Session's agent, or null.
 */
export function sessionCopyText(row, target = {}, resume = null) {
  if (row === "copy-path") return String(target?.cwd || target?.folder || "");
  if (row === "copy-title") return String(target?.title ?? "").trim();
  if (row === "copy-resume") return resume?.resumable ? shellCommandLine(resume.argv) : "";
  return "";
}
