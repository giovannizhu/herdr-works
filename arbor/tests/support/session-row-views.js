// Source fixture for the Session row view, which spans three sidebar modules: the shared row
// chrome, the Child Terminal rows, and the Session / Split Pane rows. Source-shape tests read
// them as one text so they keep asserting the view's wiring wherever a helper lives. Line caps
// still apply per file (see SESSION_ROW_VIEW_FILES).

import fs from "node:fs";

export const SESSION_ROW_VIEW_FILES = ["row-chrome.js", "child-terminal-rows.js", "session-rows.js"];

const sidebarFile = (name) => new URL(`../../mods/arbor-sidebar/${name}`, import.meta.url);

/** Each Session row view module's source, keyed by file name. */
export function readSessionRowViewFiles() {
  return SESSION_ROW_VIEW_FILES.map((name) => [name, fs.readFileSync(sidebarFile(name), "utf8")]);
}

/** The Session row view's source as one text, with session-rows.js last. */
export function readSessionRowViews() {
  return readSessionRowViewFiles()
    .map(([, src]) => src)
    .join("\n");
}
