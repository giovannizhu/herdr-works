// GPUI-free Peek Window reply feed (ADR 0010): finds a live agent's own transcript on its
// machine through its Agent Transcript Adapter (Claude Code, Codex, Antigravity), reads only
// its tail, and turns it into what the Peek Window shows above the quick-reply input: your
// last prompt, the agent's last reply, the tool it is running now, and — when it is blocked on
// a numbered menu — that menu's choices (read from the screen's menu block only). A terminal
// with no readable transcript shows its cleaned-up screen instead.
// Zero GPUI / Herdr runtime imports: every host call comes in through `host`.

import { agentTranscriptAdapter, normalizeAgentKey } from "./agent-transcripts.js";
import { promptText } from "./peek-spec.js";
import { readTerminalRowsTail } from "./toast-snippets.js";

// Bytes read from the end of a transcript. Claude Code transcripts reach tens of MB; one turn's
// records fit comfortably in this window.
export const TRANSCRIPT_TAIL_BYTES = 196_608;
// Re-resolving a transcript that was not found yet (a fresh Session writes its file late).
export const RESOLVE_RETRY_MS = 4_000;
// Remote machines have no folder watch here: poll the transcript size while the window shows.
export const REMOTE_POLL_ACTIVE_MS = 1_500;
export const REMOTE_POLL_IDLE_MS = 6_000;
// Screen fallback: lines kept from the bottom of the cleaned-up screen.
export const SCREEN_MAX_LINES = 40;

const SHELL_TIMEOUT_MS = 4_000;

function oneLine(raw, max = 140) {
  const s = String(raw ?? "").replace(/\s+/g, " ").trim();
  if (!s) return "";
  return s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s;
}

function basename(p) {
  const s = String(p ?? "").replace(/\/+$/, "");
  const i = s.lastIndexOf("/");
  return i >= 0 ? s.slice(i + 1) : s;
}

// ---------------------------------------------------------------------------------------------
// Shell scripts (run with `sh -c script arbor-peek ...args` on the agent's machine)
// ---------------------------------------------------------------------------------------------

// $1 = path, $2 = last seen size. Prints the size, then (only when it changed) the file's tail.
// Exit 3 = unchanged, 4 = missing.
export const TAIL_SCRIPT = [
  '[ -f "$1" ] || exit 4',
  's=$(wc -c < "$1" | tr -d " ")',
  'printf "%s\\n" "$s"',
  '[ "$s" = "$2" ] && exit 3',
  `tail -c ${TRANSCRIPT_TAIL_BYTES} "$1"`,
].join("\n");

// ---------------------------------------------------------------------------------------------
// Screen
// ---------------------------------------------------------------------------------------------

const SCREEN_RULE_RE = /^[\s─━═│┃╭╮╰╯┌┐└┘├┤┬┴┼╌╍┄┅\-_=~·•]*$/;

/**
 * A terminal screen read -> the text worth showing: box borders and rules dropped, blank runs
 * folded, the last SCREEN_MAX_LINES lines kept. Null when nothing is left.
 */
export function cleanScreenText(screenText) {
  const out = [];
  for (const raw of String(screenText ?? "").split("\n")) {
    const line = raw
      .replace(/\s+$/, "")
      .replace(/^(\s*)[│┃|](?: |$)/, "$1")
      .replace(/\s[│┃|]$/, "")
      .replace(/\s+$/, "");
    if (SCREEN_RULE_RE.test(line)) {
      if (out.length && out[out.length - 1] !== "") out.push("");
      continue;
    }
    out.push(line);
  }
  while (out.length && out[out.length - 1] === "") out.pop();
  const kept = out.slice(-SCREEN_MAX_LINES);
  while (kept.length && kept[0] === "") kept.shift();
  // Drop the common indent the borders left behind.
  const indent = Math.min(
    ...kept.filter((l) => l.trim()).map((l) => l.match(/^ */)[0].length),
  );
  const text = kept.map((l) => (Number.isFinite(indent) ? l.slice(indent) : l)).join("\n");
  return text.trim() ? text : null;
}

/**
 * The status the Peek Window body acts on: Herdr's own, corrected by the transcript when the
 * agent's status hooks are missing or broken (Herdr then sees an open turn as idle).
 * - a numbered menu on screen while a tool call waits for its result -> "blocked"
 * - an open turn while Herdr says idle or knows nothing -> "working"
 * Herdr's "blocked", "done" and "ended" always win.
 */
export function reconcileFeedStatus(status, feed = {}) {
  const s = typeof status === "string" && status ? status : "unknown";
  if (s === "ended" || s === "blocked" || s === "done") return s;
  if (feed.source !== "transcript") return s;
  if (feed.pendingTool && Array.isArray(feed.menu) && feed.menu.length) return "blocked";
  if (s === "working") return s;
  return feed.turnOpen ? "working" : s;
}

const MENU_LINE_RE = /^\s*(?:[│┃|]\s*)?(?:[❯›>▸➜→]\s*)?(\d)[.)]\s+(.+?)\s*(?:[│┃|])?\s*$/;
const KEY_HINT_SUFFIX_RE = /\s*\((?:shift\+tab|esc|tab|enter|ctrl\+\w)\)\s*$/i;

/**
 * The numbered choices of the menu a blocked agent shows (Claude Code's `❯ 1. Yes`), from a
 * plain-text screen read. Takes the last run of consecutive numbers starting at 1, and folds a
 * wrapped label's continuation lines back in. Returns [] when the screen has no such menu.
 */
export function parseMenuChoices(screenText) {
  const lines = String(screenText ?? "").split("\n");
  let best = [];
  let run = [];
  let lastIdx = -10;
  for (let i = 0; i < lines.length; i += 1) {
    const m = MENU_LINE_RE.exec(lines[i]);
    if (m) {
      const n = Number(m[1]);
      if (n === 1) {
        if (run.length >= 2) best = run;
        run = [{ key: "1", label: m[2] }];
      } else if (run.length && n === run.length + 1) {
        run.push({ key: String(n), label: m[2] });
      } else {
        if (run.length >= 2) best = run;
        run = [];
      }
      lastIdx = i;
      continue;
    }
    // A wrapped label: an indented line right below a choice, with no number of its own.
    const cont = lines[i].replace(/^\s*[│┃|](?=\s)/, "").replace(/[│┃|]\s*$/, "");
    if (run.length && i === lastIdx + 1 && /^\s{3,}\S/.test(cont) && !/^\s*[─━╰╭]/.test(cont)) {
      run[run.length - 1].label += ` ${cont.trim()}`;
      lastIdx = i;
      continue;
    }
    if (run.length >= 2) best = run;
    run = [];
  }
  if (run.length >= 2) best = run;
  return best.map((c) => ({ key: c.key, label: oneLine(c.label.replace(KEY_HINT_SUFFIX_RE, ""), 200) }));
}

// ---------------------------------------------------------------------------------------------
// Feed: resolve once, then re-read the tail only when the file grew
// ---------------------------------------------------------------------------------------------

/**
 * One Session's reply feed. `host`: `{ exec(cmd, args, opts), hc(args), now() }`.
 * `target`: `{ terminal, machine, programKey, pid, cwd, explicitId }`.
 * State: `{ path, prompt, reply, interim, activity, turnOpen, menu, screen, source }` where
 * `source` is "transcript" | "screen" | "none". "screen": no transcript (an agent Arbor cannot
 * read, or one whose turn the transcript does not show yet), so `screen` holds the cleaned-up
 * terminal screen instead.
 */
export function createTranscriptFeed(host = {}, target = {}) {
  const now = () => (typeof host.now === "function" ? host.now() : Date.now());
  let path = null;
  let size = "";
  let lastResolveAt = -Infinity;
  let parsed = null;
  let busy = false;
  let closed = false;
  const state = {
    path: null,
    prompt: null,
    reply: null,
    interim: null,
    activity: null,
    turnOpen: false,
    pendingTool: false,
    menu: [],
    blockedScreen: null,
    screen: null,
    source: "none",
    version: 0,
  };

  async function shell(script, args) {
    if (typeof host.exec !== "function") return { code: 127 };
    try {
      return await host.exec("sh", ["-c", script, "arbor-peek", ...args], {
        ...(target.machine ? { on: target.machine } : {}),
        timeout: SHELL_TIMEOUT_MS,
      });
    } catch {
      return { code: 1 };
    }
  }

  async function resolvePath() {
    const pid = Number(target.pid);
    const adapter = agentTranscriptAdapter(target.programKey);
    if (!adapter || !Number.isInteger(pid) || pid <= 0) return null;
    const located = await adapter.locate(host, {
      machine: target.machine ?? null,
      platform: target.platform ?? host.window?.()?.platform ?? "",
      wsl: target.wsl ?? host.settings?.()?.wsl,
      home: target.home ?? host.home?.() ?? "",
      pid,
      cwd: target.cwd ?? "",
      explicitId: target.explicitId ?? null,
    });
    return located?.path ?? null;
  }

  const snap = () =>
    JSON.stringify([
      state.prompt,
      state.reply,
      state.interim,
      state.activity,
      state.turnOpen,
      state.pendingTool,
      state.screen,
      state.source,
    ]);

  function apply(next) {
    const before = snap();
    Object.assign(state, next);
    const changed = before !== snap();
    if (changed) state.version += 1;
    return changed;
  }

  async function readTranscript() {
    if (!path) {
      if (!agentTranscriptAdapter(target.programKey)) return null;
      if (now() - lastResolveAt < RESOLVE_RETRY_MS) return null;
      lastResolveAt = now();
      path = await resolvePath();
      if (!path) return null;
      state.path = path;
      size = "";
      parsed = null;
    }
    const res = await shell(TAIL_SCRIPT, [path, size]);
    if (res?.code === 4) {
      path = null;
      state.path = null;
      size = "";
      parsed = null;
      return null;
    }
    if (res?.code === 3) return parsed;
    if (res?.code !== 0) return null;
    const out = String(res.stdout ?? "");
    const nl = out.indexOf("\n");
    const nextSize = nl >= 0 ? out.slice(0, nl).trim() : "";
    const body = nl >= 0 ? out.slice(nl + 1) : "";
    const partial = Number(nextSize) > TRANSCRIPT_TAIL_BYTES;
    size = nextSize;
    parsed = agentTranscriptAdapter(target.programKey)?.readTurns(body, { partial }) ?? null;
    return parsed;
  }

  async function readScreen() {
    if (!target.terminal) return null;
    const syncText = readTerminalRowsTail(host, target.terminal, 128);
    if (syncText !== null) {
      return cleanScreenText(syncText);
    }
    if (typeof host.hc !== "function") return null;
    try {
      const res = await host.hc(["read", target.terminal]);
      return res?.code === 0 ? cleanScreenText(res.stdout ?? "") : null;
    } catch {
      return null;
    }
  }

  /** Re-read what changed. Resolves true when the visible state changed. */
  async function refresh() {
    if (busy || closed) return false;
    busy = true;
    try {
      const t = await readTranscript();
      if (closed) return false;
      if (t && (t.prompt || t.reply || t.interim || t.activity)) {
        return apply({
          prompt: promptText(t.prompt),
          reply: t.reply,
          interim: t.interim,
          activity: t.activity,
          turnOpen: t.turnOpen,
          pendingTool: Boolean(t.pendingTool),
          screen: null,
          source: "transcript",
        });
      }
      // No transcript, or one with nothing to show yet: the screen is the best we have.
      const screen = await readScreen();
      if (closed) return false;
      return apply({
        prompt: null,
        reply: null,
        interim: null,
        activity: null,
        turnOpen: false,
        pendingTool: false,
        screen,
        source: screen ? "screen" : "none",
      });
    } finally {
      busy = false;
    }
  }

  /** Read the blocked menu's numbered choices from the screen. Resolves true when they changed. */
  async function refreshMenu() {
    if (closed || !target.terminal) return false;
    let rawScreen = readTerminalRowsTail(host, target.terminal, 30);
    if (rawScreen === null) {
      if (typeof host.hc !== "function") return false;
      let res = null;
      try {
        res = await host.hc(["read", target.terminal, "--lines", "30"]);
      } catch {
        return false;
      }
      rawScreen = res?.code === 0 ? (res.stdout ?? "") : "";
    }
    const menu = parseMenuChoices(rawScreen);
    const blockedScreen = cleanScreenText(rawScreen);
    if (
      JSON.stringify(menu) === JSON.stringify(state.menu) &&
      blockedScreen === state.blockedScreen
    ) {
      return false;
    }
    state.menu = menu;
    state.blockedScreen = blockedScreen;
    state.version += 1;
    return true;
  }

  function clearMenu() {
    if (!state.menu.length && !state.blockedScreen) return false;
    state.menu = [];
    state.blockedScreen = null;
    state.version += 1;
    return true;
  }

  function folder() {
    if (!path) return null;
    const i = path.lastIndexOf("/");
    return i > 0 ? path.slice(0, i) : null;
  }

  return {
    state,
    refresh,
    refreshMenu,
    clearMenu,
    folder,
    close() {
      closed = true;
    },
  };
}

// ---------------------------------------------------------------------------------------------
// Sending
// ---------------------------------------------------------------------------------------------

/**
 * The `hc` calls that deliver a quick reply. While blocked on a menu, Esc first turns the menu
 * down ("tell the agent what to do instead"), then the text goes in as the next prompt.
 */
export function buildReplyCommands(terminal, text, { blocked = false } = {}) {
  const target = typeof terminal === "string" ? terminal.trim() : "";
  const body = String(text ?? "").trim();
  if (!target || !body) return [];
  const send = ["send", ...(blocked ? ["--force"] : []), "--", target, body];
  return blocked ? [["keys", target, "esc"], send] : [send];
}

/** The `hc` call that picks numbered choice `key` on a blocked menu. */
export function buildChoiceCommand(terminal, key) {
  const target = typeof terminal === "string" ? terminal.trim() : "";
  const k = String(key ?? "").trim();
  if (!target || !/^\d$/.test(k)) return null;
  return ["keys", target, k];
}

// ---------------------------------------------------------------------------------------------
// Target
// ---------------------------------------------------------------------------------------------

/**
 * What a feed needs about a live terminal, from a Herdr snapshot (`terminals`, `agents`):
 * `{ terminal, machine, programKey, pid, cwd, explicitId }`. `programKey` is "claude",
 * "codex" or "antigravity" when Arbor can read that agent's transcript, else "" (the feed then
 * shows the screen). Null without a terminal address.
 */
export function resolveFeedTarget(snapshot = {}, terminal, machine = null) {
  const addr = typeof terminal === "string" ? terminal.trim() : "";
  if (!addr) return null;
  const term = (snapshot.terminals ?? []).find((t) => t?.address === addr) ?? null;
  const agent = (snapshot.agents ?? []).find((a) => a?.address === addr) ?? null;
  // Herdr's agent detection first; else the foreground program itself (an agent started
  // without Herdr's status hooks still runs as `claude` / `codex` / `agy`).
  const fgName = basename(term?.foreground?.argv?.[0] ?? "");
  const programKey =
    [agent?.app, agent?.program, term?.program, fgName]
      .map((p) => normalizeAgentKey(p))
      .find((k) => agentTranscriptAdapter(k)) ?? "";
  const pid = Number(term?.foreground?.pid ?? term?.pid);
  const argv = term?.foreground?.argv ?? term?.argv ?? null;
  return {
    terminal: addr,
    machine: machine || null,
    programKey,
    pid: Number.isInteger(pid) && pid > 0 ? pid : null,
    cwd: term?.cwd ?? null,
    explicitId: agentTranscriptAdapter(programKey)?.argvConversationId(argv) ?? null,
  };
}
