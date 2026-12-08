// GPUI-free model of the Session right-click menu: which rows it shows, its explicit popup
// height (Herdr popups need a definite height), and the text its Copy page copies.
//
// Main page:  Peek · Copy ▸ · Rename… | Split right · Split down |
//             Mark as read · Restart agent · Pin / Unpin (Sessions only) | Close
// Copy page:  ‹ Copy · Path · Resume command · Title  (never taller than the main page)
//
// Rename… is always present for Sidebar rows (with a muted "Double-click" hint) and Narrow Rail
// pucks (without the hint, since pucks focus on click and never rename on double-click).
// A Focus Dock pill (`origin: "dock"`) gets the dock's own rows instead (core/dock-menu.js).

import { dockSessionMenuRows } from "./dock-menu.js";
import { isSplitPaneKind, SESSION_MENU_LAYOUT } from "./session-rename.js";
import { isMarkedRead } from "./session-read.js";

export const SEPARATOR = "separator";

/** Ordered row ids of the main page (`SEPARATOR` marks a divider). */
export function sessionMenuRows(target = {}) {
  if (target?.origin === "dock") return dockSessionMenuRows(target.dock ?? {});
  const split = isSplitPaneKind(target?.kind);
  const rows = ["peek", "copy", "rename", SEPARATOR, "split-right", "split-down", SEPARATOR, "mark-read", "restart"];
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

/** Explicit popup height: the main page (the Copy page and rename mode always fit inside it). */
export function sessionMenuHeight(target = {}) {
  return sessionMenuRowsHeight(sessionMenuRows(target));
}

/** True when a done or blocked Session has not been marked as read since its last state change. */
export function isSessionUnread(target, dismissedDone = {}, doneStamp = 1) {
  if (target?.status !== "done" && target?.status !== "blocked") return false;
  return !isMarkedRead(dismissedDone, target?.sessionKey ?? target?.key ?? target?.tabId, doneStamp);
}

const SAFE_SHELL_WORD = /^[A-Za-z0-9_@%+=:,./-]+$/;

/** POSIX-quote one argument for a shell command line. */
export function shellQuote(arg) {
  const s = String(arg ?? "");
  if (s && SAFE_SHELL_WORD.test(s)) return s;
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

/** A shell command line for an argv (what Copy ▸ Resume command copies and Restart types). */
export function shellCommandLine(argv) {
  return Array.isArray(argv) && argv.length > 0 ? argv.map(shellQuote).join(" ") : "";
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
