// GPUI-free Agent Transcript Adapters: one per supported coding-agent program (Claude Code,
// Codex, Antigravity), behind one interface. Session History, the Peek Window, the session and
// Account Usage collectors, and Title Override write-through reach agent files only through
// this module.
//
// `agentTranscriptAdapter(program)` returns `null` for programs Arbor cannot read, else:
//   key, displayName, defaultRun        program identity and its plain launch argv
//   resumeArgv(run, id)                 argv that resumes conversation `id`
//   argvConversationId(argv)            the conversation id an argv names unambiguously (UUID)
//   locate(host, opts)                  -> { conversationId, path | null, accountId? } | null for a live process
//   readTurns(text, { partial })        transcript tail -> { prompt, reply, interim, activity,
//                                         turnOpen, pendingTool }
//   historyEntries(text, opts)          native file text -> Session History entries (with titles)
//   discover(host, opts)                a Workspace's native conversations on one machine
//   writeTitle(host, opts)              Title Override write-through -> "written"|"missing"|"failed"
//   readTelemetry(text) | null          transcript tail -> { model, effort, contextPct, totalTokens,
//                                         costUsd } | null; null operation = no telemetry (Codex)
//   newestTail(host, opts) | null       tail of the newest transcript on a machine, whichever
//                                         process wrote it (Codex only; Account Usage fallback)
//
// Module exports: `agentTranscriptAdapter`, `discoverNativeSessions` (every adapter's `discover`
// for one Workspace), `normalizeAgentKey` and `AGENT_PROGRAM_KEYS` (the registry). Scripts, SQL,
// path encoding and parsers are private; `readTurns` reports the whole typed prompt folded to one
// line, and the Peek Window caps it (`peek-spec.js`).
//
// `host` carries the injected I/O: `exec(cmd, args, { on, timeout })`, `readTextFile(path, { on })`,
// `readdir(path)`. Every remote call passes `{ on: machine }`; every shell script is POSIX `sh`
// that runs on GNU (Linux) and BSD (macOS) userlands alike.
//
// Mirrored byte-for-byte into arbor-sidebar, arbor-toast, arbor-pane and arbor-status, beside the
// two mirrored helper modules it imports (`platform-time.js`, `path-title.js`).

import { isNativeWindows, parseTimestampMs } from "./platform-time.js";
import { cleanTitleSnippet, expandPathVariants, normalizePath, titlesMatchFuzzy } from "./path-title.js";

export const AGENT_PROGRAM_KEYS = Object.freeze(["claude", "codex", "antigravity"]);
// Native conversations older than this are not offered to Session History.
const NATIVE_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
const SHELL_TIMEOUT_MS = 5_000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const UUID_IN_TEXT_RE = /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/i;
const SAFE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
// The Antigravity CLI keeps everything under one root (overridable per process).
const AGY_ROOT_EXPR = '${ANTIGRAVITY_APP_DATA_DIR:-$HOME/.gemini/antigravity-cli}';

// ---------------------------------------------------------------------------------------------
// Shared pure helpers
// ---------------------------------------------------------------------------------------------

function resolveWslFlag(host, wsl) {
  return Boolean(wsl ?? host?.settings?.()?.wsl);
}

/**
 * Program key of a Herdr program / agent descriptor: "claude" | "codex" | "antigravity" when any
 * of `key`, `name` or `rawApp` names a supported agent, else the first non-empty key lowercased.
 */
export function normalizeAgentKey(rawProgram, rawApp = null) {
  const candidates = [];
  if (typeof rawProgram === "string") candidates.push(rawProgram);
  else if (rawProgram && typeof rawProgram === "object") {
    if (typeof rawProgram.key === "string") candidates.push(rawProgram.key);
    if (typeof rawProgram.name === "string") candidates.push(rawProgram.name);
  }
  if (typeof rawApp === "string") candidates.push(rawApp);
  let fallback = "";
  for (const raw of candidates) {
    const key = raw.trim().toLowerCase();
    if (!key) continue;
    if (!fallback) fallback = key;
    if (key === "claude" || key === "claude-code" || key === "claude code") return "claude";
    if (key === "codex" || key === "openai-codex") return "codex";
    if (key === "antigravity" || key === "agy" || key === "google-antigravity") return "antigravity";
  }
  return fallback;
}

function isInjectedPromptWrapper(text) {
  if (!text) return true;
  const trimmed = text.trim();
  if (!trimmed) return true;
  return (
    trimmed.startsWith("<environment_context") ||
    trimmed.startsWith("<permissions instructions") ||
    trimmed.startsWith("<INSTRUCTIONS") ||
    trimmed.startsWith("<user_instructions") ||
    trimmed.startsWith("<collaboration_mode") ||
    trimmed.startsWith("<turn_aborted") ||
    trimmed.startsWith("<local-command") ||
    trimmed.startsWith("<command-name") ||
    trimmed.startsWith("<system-reminder") ||
    trimmed.startsWith("# AGENTS.md instructions")
  );
}

function decodeFileUriToPath(rawUri) {
  if (typeof rawUri !== "string" || !rawUri.trim()) return "";
  let s = rawUri.trim();
  if (s.startsWith("file://")) {
    s = s.slice("file://".length);
    if (s.startsWith("localhost/")) s = s.slice("localhost".length);
  }
  try {
    s = decodeURIComponent(s);
  } catch {
    // Keep the raw string on a malformed percent sequence
  }
  return normalizePath(s);
}

function normalizeFolderSet(targetFolders = []) {
  const set = new Set();
  for (const f of targetFolders) {
    if (typeof f === "string" && f.trim()) for (const variant of expandPathVariants(f)) set.add(variant);
  }
  return set;
}

/**
 * Claude Code keeps a project's transcripts in `~/.claude/projects/<encoded>/`, where
 * `<encoded>` is the normalized cwd with every non-alphanumeric character replaced by `-`.
 */
function encodeClaudeProjectPath(cwd) {
  const norm = normalizePath(cwd);
  return norm ? norm.replace(/[^A-Za-z0-9]/g, "-") : "";
}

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

function parseJsonLines(text, { skipFirst = false } = {}) {
  const lines = String(text ?? "").split("\n");
  if (skipFirst) lines.shift(); // a tail read usually starts mid-record
  const out = [];
  for (const line of lines) {
    const s = line.trim();
    if (!s || s[0] !== "{") continue;
    try {
      out.push(JSON.parse(s));
    } catch {}
  }
  return out;
}

/** A short label for what a tool call is doing: `{ tool, detail }`. */
function describeToolCall(name, input) {
  const tool = String(name ?? "").replace(/^mcp__[^_]+(?:_[^_]+)*__/, "") || "Tool";
  const i = input && typeof input === "object" ? input : {};
  const detail =
    i.description ||
    i.command ||
    i.cmd ||
    (i.file_path ? basename(i.file_path) : "") ||
    (i.path ? basename(i.path) : "") ||
    i.pattern ||
    i.url ||
    i.query ||
    i.prompt ||
    "";
  return { tool, detail: oneLine(Array.isArray(detail) ? detail.join(" ") : detail, 120) };
}

/** A typed prompt with whitespace folded to one line; null when empty. The Peek Window caps it. */
function promptText(raw) {
  return String(raw ?? "").replace(/\s+/g, " ").trim() || null;
}

// Antigravity wraps what the user typed: `<USER_REQUEST>…</USER_REQUEST>` followed by blocks
// it adds itself (`<ADDITIONAL_METADATA>`, `<USER_SETTINGS_CHANGE>`, …).
const AGY_REQUEST_RE = /<USER_REQUEST>([\s\S]*?)(?:<\/USER_REQUEST>|$)/;
const AGY_BLOCK_RE = /<([A-Z][A-Z0-9_]*)>[\s\S]*?(?:<\/\1>|$)/g;

/** The text the user typed into Antigravity, without the blocks the CLI wraps around it. */
function antigravityUserText(raw) {
  if (typeof raw !== "string") return "";
  const request = AGY_REQUEST_RE.exec(raw);
  if (request) return request[1].trim();
  return raw.replace(AGY_BLOCK_RE, "").trim();
}

// ---- Native title stores -------------------------------------------------------------

/** Latest `thread_name` per id from Codex `session_index.jsonl` ("" = cleared). */
function parseCodexSessionIndex(text) {
  const names = new Map();
  if (typeof text !== "string") return names;
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line.startsWith("{")) continue;
    let rec;
    try {
      rec = JSON.parse(line);
    } catch {
      continue;
    }
    const id = typeof rec?.id === "string" ? rec.id.trim() : "";
    if (!id || typeof rec.thread_name !== "string") continue;
    names.set(id, rec.thread_name.trim());
  }
  return names;
}

/** Quote a string as a protobuf text-format literal. */
function quoteProtoText(value) {
  const escaped = String(value ?? "")
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/\n/g, "\\n")
    .replace(/\r/g, "\\r")
    .replace(/\t/g, "\\t");
  return `"${escaped}"`;
}

function decodeProtoEscapes(body) {
  let pct = "";
  const pushChar = (ch) => {
    pct += encodeURIComponent(ch);
  };
  const pushByte = (n) => {
    pct += `%${(n & 0xff).toString(16).padStart(2, "0")}`;
  };
  const simple = { n: "\n", r: "\r", t: "\t", '"': '"', "'": "'", "\\": "\\", a: "\x07", b: "\b", f: "\f", v: "\v" };
  for (let i = 0; i < body.length; i += 1) {
    const ch = body[i];
    if (ch !== "\\") {
      pushChar(ch);
      continue;
    }
    const next = body[i + 1] ?? "";
    if (simple[next] != null) {
      pushChar(simple[next]);
      i += 1;
    } else if (/[0-7]/.test(next)) {
      const oct = /^[0-7]{1,3}/.exec(body.slice(i + 1))[0];
      pushByte(parseInt(oct, 8));
      i += oct.length;
    } else if (next === "x" && /^[0-9a-fA-F]{1,2}/.test(body.slice(i + 2))) {
      const hex = /^[0-9a-fA-F]{1,2}/.exec(body.slice(i + 2))[0];
      pushByte(parseInt(hex, 16));
      i += 1 + hex.length;
    } else {
      pushChar(next);
      i += 1;
    }
  }
  try {
    return decodeURIComponent(pct);
  } catch {
    return body;
  }
}

/** `title: "..."` from an Antigravity annotation `.pbtxt`, or "" when absent. */
function parseAntigravityAnnotationTitle(text) {
  if (typeof text !== "string") return "";
  const m = /^[ \t]*title[ \t]*:[ \t]*"((?:[^"\\\n]|\\.)*)"/m.exec(text);
  return m ? decodeProtoEscapes(m[1]).trim() : "";
}

// ---- Antigravity conversation index ---------------------------------------------------

/** One JSON row per Antigravity conversation, newest first (`sqlite3 -readonly`). */
const AGY_SQLITE_QUERY =
  "SELECT json_object('id', conversation_id, 'title', title, 'preview', preview, 'mtime', last_modified_time, 'uris', workspace_uris, 'parent', parent_conversation_id, 'depth', nesting_depth) FROM conversation_summaries ORDER BY last_modified_time DESC LIMIT 120;";

function parseAgyRows(sqliteStdout) {
  const rows = [];
  if (typeof sqliteStdout !== "string") return rows;
  for (const rawLine of sqliteStdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line.startsWith("{")) continue;
    let row;
    try {
      row = JSON.parse(line);
    } catch {
      continue;
    }
    const id = typeof row?.id === "string" && row.id.trim() ? row.id.trim() : null;
    if (!id) continue;
    // Nested subagent conversations are never a Session of their own.
    if ((typeof row.parent === "string" && row.parent.trim()) || Number(row.depth) > 0) continue;
    let uris = [];
    try {
      uris = typeof row.uris === "string" ? JSON.parse(row.uris) : Array.isArray(row.uris) ? row.uris : [];
    } catch {
      uris = [];
    }
    rows.push({
      id,
      title: typeof row.title === "string" ? row.title : "",
      preview: typeof row.preview === "string" ? antigravityUserText(row.preview) : "",
      mtime: parseTimestampMs(row.mtime),
      folders: Array.isArray(uris) ? uris.map(decodeFileUriToPath).filter(Boolean) : [],
    });
  }
  return rows;
}

/**
 * The Antigravity conversation an idle process in `cwd` most likely shows: the newest
 * non-subagent row for that folder whose title or preview fuzzily matches one of `titles`,
 * else the newest row for that folder. Null when no row matches the folder.
 */
function selectAntigravityConversationFromRows(sqliteStdout, { cwd = "", titles = [] } = {}) {
  const targetSet = new Set(expandPathVariants(cwd));
  if (targetSet.size === 0) return null;
  const candidateTitles = Array.isArray(titles) ? titles.filter((t) => typeof t === "string" && t.trim()) : [];
  let bestTitleMatch = null;
  let bestCwdMatch = null;
  for (const row of parseAgyRows(sqliteStdout)) {
    if (!row.folders.some((p) => targetSet.has(p))) continue;
    if (!bestCwdMatch || row.mtime > bestCwdMatch.mtime) bestCwdMatch = row;
    const titleMatched = candidateTitles.some(
      (t) => titlesMatchFuzzy(t, row.title) || titlesMatchFuzzy(t, row.preview),
    );
    if (titleMatched && (!bestTitleMatch || row.mtime > bestTitleMatch.mtime)) bestTitleMatch = row;
  }
  return bestTitleMatch?.id ?? bestCwdMatch?.id ?? null;
}

// ---------------------------------------------------------------------------------------------
// Host I/O helpers
// ---------------------------------------------------------------------------------------------

async function runShell(host, script, name, args = [], { machine = null, timeout = SHELL_TIMEOUT_MS } = {}) {
  if (typeof host?.exec !== "function") return { code: 127, stdout: "" };
  try {
    const res = await host.exec("sh", ["-c", script, name, ...args.map((a) => String(a ?? ""))], {
      ...(machine ? { on: machine } : {}),
      timeout,
    });
    return res && typeof res === "object" ? res : { code: 1, stdout: "" };
  } catch {
    return { code: 1, stdout: "" };
  }
}

function entryName(item) {
  return typeof item === "string" ? item : item?.name ?? "";
}

async function listDirNames(host, dirPath) {
  if (!host?.readdir) return [];
  try {
    const raw = await host.readdir(dirPath);
    return Array.isArray(raw) ? raw.map(entryName).filter(Boolean) : [];
  } catch {
    return [];
  }
}

// A transcript's text: the whole file, or its first 256 KiB plus its last 64 KiB when larger.
const JSONL_SLICE_SCRIPT =
  'f="$1"; [ -f "$f" ] || exit 1; sz=$(wc -c < "$f" 2>/dev/null | tr -d " "); if [ -n "$sz" ] && [ "$sz" -le 327680 ] 2>/dev/null; then cat "$f"; else head -c 262144 "$f"; printf "\\n"; tail -c 65536 "$f"; fi';

async function readTextSafe(host, filePath, machine) {
  if (host?.readTextFile) {
    try {
      const text = await host.readTextFile(filePath, machine ? { on: machine } : undefined);
      if (typeof text === "string" && text.length > 0) return text;
    } catch {
      // Herdr readTextFile rejects on files > 1 MiB; fall back to a bounded head+tail slice.
    }
  }
  const res = await runShell(host, JSONL_SLICE_SCRIPT, "arbor-jsonl-slice", [filePath], { machine });
  return res?.code === 0 && typeof res.stdout === "string" && res.stdout.includes("{") ? res.stdout : null;
}

// Tail of `<home>/<rel>` on `machine` ("" home = that machine's $HOME), or null.
async function readHomeFileTail(host, rel, { machine = null, home = "", bytes = 262144 } = {}) {
  const res = await runShell(
    host,
    'f="${1:-$HOME}/$2"; [ -f "$f" ] || exit 0; tail -c "$3" "$f"',
    "arbor-tail",
    [home ? normalizePath(home) : "", rel, String(bytes)],
    { machine },
  );
  return res?.code === 0 && typeof res.stdout === "string" ? res.stdout : null;
}

// Newest native entries first; entries older than NATIVE_MAX_AGE_MS dropped.
function recentFirst(entries, now) {
  const cutoff = now - NATIVE_MAX_AGE_MS;
  return entries
    .filter((e) => !(e.updatedAt > 0 && e.updatedAt < cutoff))
    .map((e) => {
      if (e.startedAt) return e;
      const { startedAt, ...rest } = e;
      return rest;
    })
    .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0) || String(a.id).localeCompare(String(b.id)));
}

function nativeEntry(program, displayName, id, fields) {
  return {
    id: `${program}:${id}`,
    program,
    programName: displayName,
    resumeSessionId: id,
    branch: null,
    ...fields,
    source: program,
  };
}

/** The conversation id after any of `flags` in `argv` when it is a UUID, else null. */
function argvIdAfterFlags(argv, flags) {
  if (!Array.isArray(argv)) return null;
  const args = argv.map((a) => String(a ?? ""));
  for (let i = 0; i < args.length; i += 1) {
    for (const flag of flags) {
      let value = null;
      if (args[i] === flag) value = args[i + 1] ?? null;
      else if (flag.startsWith("--") && args[i].startsWith(`${flag}=`)) value = args[i].slice(flag.length + 1);
      if (value && UUID_RE.test(value.trim())) return value.trim();
    }
  }
  return null;
}

function firstLines(stdout) {
  const lines = String(stdout ?? "").split("\n");
  return [lines[0]?.trim() ?? "", lines[1]?.trim() ?? ""];
}

// ---------------------------------------------------------------------------------------------
// Session telemetry: model metadata and token usage shared by the telemetry readers
// ---------------------------------------------------------------------------------------------

const VALID_EFFORTS = new Set(["low", "medium", "high", "xhigh", "max"]);

function normalizeEffort(raw) {
  if (typeof raw !== "string") return null;
  const v = raw.trim().toLowerCase();
  return VALID_EFFORTS.has(v) ? v : null;
}

function capitalizeWord(word) {
  if (!word) return "";
  return word[0].toUpperCase() + word.slice(1).toLowerCase();
}

function parseModelMetadata(rawModel) {
  if (typeof rawModel !== "string" || !rawModel.trim()) {
    return { displayName: "", effort: null, contextLimit: 200_000, pricing: null };
  }

  let s = rawModel.trim();
  const slashIdx = s.lastIndexOf("/");
  if (slashIdx >= 0) {
    s = s.slice(slashIdx + 1).trim();
  }

  let explicitContextLimit = null;
  if (/\[1m\]$/i.test(s)) {
    explicitContextLimit = 1_000_000;
    s = s.replace(/\[1m\]$/i, "").trim();
  }

  let effort = null;
  const effortMatch = s.match(/-(low|medium|high|xhigh|max)$/i);
  if (effortMatch) {
    effort = effortMatch[1].toLowerCase();
    s = s.slice(0, -effortMatch[0].length);
  }

  const strippedDate = s.replace(/-\d{8}$/, "");
  const lower = strippedDate.toLowerCase();

  // Claude 4+ family: claude-opus-4-6, claude-sonnet-4-5, claude-haiku-4-5, claude-opus-4
  let displayName = strippedDate;
  const claude4 = lower.match(/^claude-(opus|sonnet|haiku)-(\d+)(?:-(\d+))?$/);
  const claude3 = lower.match(/^claude-(\d+)(?:-(\d+))?-(opus|sonnet|haiku)$/);
  const gemini = lower.match(/^gemini-(\d+(?:[.-]\d+)?)(?:-(.+))?$/);

  if (claude4) {
    const [, family, major, minor] = claude4;
    const ver = minor ? `${major}.${minor}` : major;
    displayName = `${capitalizeWord(family)} ${ver}`;
  } else if (claude3) {
    const [, major, minor, family] = claude3;
    const ver = minor ? `${major}.${minor}` : major;
    displayName = `${capitalizeWord(family)} ${ver}`;
  } else if (gemini) {
    const [, rawVer, rest] = gemini;
    const ver = rawVer.replace(/-/g, ".");
    const tokens = rest
      ? rest
          .split("-")
          .filter((tok) => tok && tok !== "preview" && tok !== "latest" && tok !== "exp")
          .map(capitalizeWord)
      : [];
    displayName = tokens.length > 0 ? `Gemini ${ver} ${tokens.join(" ")}` : `Gemini ${ver}`;
  }

  let contextLimit = explicitContextLimit ?? 200_000;
  let pricing = null;

  if (lower.startsWith("claude-")) {
    contextLimit = explicitContextLimit ?? 200_000;
    if (/^claude-opus-4-(?:5|6)/.test(lower)) {
      pricing = { input: 5, output: 25, cacheRead: 0.5, cacheCreate: 6.25 };
    } else if (lower.includes("opus")) {
      pricing = { input: 15, output: 75, cacheRead: 1.5, cacheCreate: 18.75 };
    } else if (lower.includes("sonnet")) {
      pricing = { input: 3, output: 15, cacheRead: 0.3, cacheCreate: 3.75 };
    } else if (/^claude-haiku-4/.test(lower)) {
      pricing = { input: 1, output: 5, cacheRead: 0.1, cacheCreate: 1.25 };
    } else if (lower.includes("haiku")) {
      pricing = { input: 0.8, output: 4, cacheRead: 0.08, cacheCreate: 1.0 };
    }
  } else if (lower.startsWith("gemini-")) {
    contextLimit = explicitContextLimit ?? 1_000_000;
    if (lower.includes("flash")) {
      pricing = { input: 0.15, output: 0.6, cacheRead: 0.0375, cacheCreate: 0.15 };
    } else {
      pricing = { input: 1.25, output: 10, cacheRead: 0.3125, cacheCreate: 1.25 };
    }
  }

  return { displayName, effort, contextLimit, pricing };
}

function estimateUsageCostUsd(usage, pricing) {
  if (!pricing || !usage) return null;
  const input = Number.isFinite(usage.input) ? usage.input : 0;
  const output = Number.isFinite(usage.output) ? usage.output : 0;
  const cacheRead = Number.isFinite(usage.cacheRead) ? usage.cacheRead : 0;
  const cacheCreate = Number.isFinite(usage.cacheCreate) ? usage.cacheCreate : 0;
  return (
    (input * pricing.input +
      output * pricing.output +
      cacheRead * pricing.cacheRead +
      cacheCreate * pricing.cacheCreate) /
    1_000_000
  );
}

function readNum(v) {
  return typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : 0;
}

function aggregateTelemetryUsage({
  entries,
  latestModelRaw,
  latestEffort,
  latestContextTokens,
  latestContextLimit,
}) {
  const finalMeta = latestModelRaw ? parseModelMetadata(latestModelRaw) : null;
  let totalTokens = 0;
  let costSum = 0;
  let hasCost = false;

  for (const entry of entries) {
    const { usage, modelRaw } = entry;
    totalTokens += usage.input + usage.output + usage.cacheRead + usage.cacheCreate;
    const entryMeta = parseModelMetadata(modelRaw ?? latestModelRaw ?? "");
    const entryCost = estimateUsageCostUsd(usage, entryMeta.pricing);
    if (entryCost !== null) {
      costSum += entryCost;
      hasCost = true;
    }
  }

  const contextPct =
    latestContextTokens !== null && Number.isFinite(latestContextLimit) && latestContextLimit > 0
      ? Math.max(0, Math.min(100, Math.round((latestContextTokens / latestContextLimit) * 100)))
      : null;

  return {
    model: finalMeta?.displayName || null,
    effort: latestEffort ?? finalMeta?.effort ?? null,
    contextPct,
    totalTokens: totalTokens > 0 ? totalTokens : null,
    costUsd: hasCost ? costSum : null,
  };
}

// ---------------------------------------------------------------------------------------------
// Claude Code
// ---------------------------------------------------------------------------------------------

// $1 = pid or "", $2 = explicit conversation id or "", $3.. = candidate encoded project dirs.
// Claude keeps `{ pid, sessionId, cwd }` per running process in `~/.claude/sessions/<pid>.json`
// (exact even with several Sessions in one folder), or in `<root>/*/home/sessions/<pid>.json`
// for an account manager's isolated profiles, where `<root>` follows the account manager's own
// rule (HERDR_ACCOUNTS_CLAUDE_ROOT, else CLAUDE_PROFILES_ROOT, else ~/.claude-profiles).
// Prints the conversation id, then its transcript path ("" while Claude has not written it yet),
// then the Account whose registry holds the process ("default", the profile folder name, or ""
// with no registry hit or no `profile.json` ownership marker beside the profile's `home`: a
// hand-made folder names no Account), then `<root>`. Exit 4 when unknown.
const CLAUDE_LOCATE_SCRIPT = [
  'id=""; rc=""; owner=""',
  'root=${HERDR_ACCOUNTS_CLAUDE_ROOT:-${CLAUDE_PROFILES_ROOT:-$HOME/.claude-profiles}}',
  '[ "$root" = / ] || root=${root%/}',
  'if [ -n "$1" ]; then',
  '  for f in "$HOME/.claude/sessions/$1.json" "$root"/*/home/sessions/"$1".json; do',
  '    [ -f "$f" ] || continue',
  '    id=$(sed -n \'s/.*"sessionId"[[:space:]]*:[[:space:]]*"\\([0-9a-fA-F-]*\\)".*/\\1/p\' "$f" | head -n 1)',
  '    if [ -n "$id" ]; then',
  '      rc=$(sed -n \'s/.*"cwd"[[:space:]]*:[[:space:]]*"\\([^"]*\\)".*/\\1/p\' "$f" | head -n 1)',
  '      case "$f" in',
  '        "$HOME/.claude/sessions/"*) owner=default ;;',
  '        *) d=${f%/home/sessions/*}; [ -f "$d/profile.json" ] && owner=${d##*/} ;;',
  '      esac',
  '      break',
  '    fi',
  '  done',
  'fi',
  '[ -n "$id" ] || id="$2"',
  '[ -n "$id" ] || exit 4',
  'shift 2',
  '[ -n "$rc" ] && set -- "$(printf "%s" "$rc" | sed "s/[^A-Za-z0-9]/-/g")" "$@"',
  'p=""',
  'for enc in "$@"; do',
  '  [ -f "$HOME/.claude/projects/$enc/$id.jsonl" ] && { p="$HOME/.claude/projects/$enc/$id.jsonl"; break; }',
  'done',
  '[ -n "$p" ] || p=$(ls -t "$HOME"/.claude/projects/*/"$id".jsonl 2>/dev/null | head -n 1)',
  'printf "%s\\n%s\\n%s\\n%s\\n" "$id" "$p" "$owner" "$root"',
].join("\n");

// Ensures the file ends with a newline before appending one JSON line ($f = file, $line = line).
const APPEND_LINE = [
  '[ -s "$f" ] && [ -n "$(tail -c 1 "$f")" ] && printf "\\n" >> "$f"',
  'printf "%s\\n" "$line" >> "$f"',
].join("\n");

// $1 = encoded project dir, $2 = session id, $3 = JSON line. Exit 4 = no transcript.
const CLAUDE_APPEND_SCRIPT = [
  'f="$HOME/.claude/projects/$1/$2.jsonl"; line="$3"',
  '[ -f "$f" ] || f=$(ls -t "$HOME"/.claude/projects/*/"$2".jsonl 2>/dev/null | head -n 1)',
  '[ -n "$f" ] && [ -f "$f" ] || exit 4',
  APPEND_LINE,
].join("\n");

const CLAUDE_IGNORE_TYPES = new Set([
  "mode",
  "permission-mode",
  "atis-latch",
  "tools-used",
  "file-history-snapshot",
  "file-history-delta",
  "api-request",
  "api-request-blob",
  "api-request-shape",
  "cost-state",
  "attachment",
  "system",
  "queue-operation",
]);

const CLAUDE_INTERRUPT_RE = /^\s*\[Request interrupted/;

function claudeUserText(rec) {
  const c = rec?.message?.content;
  if (typeof c === "string") return c;
  if (!Array.isArray(c)) return "";
  return c.map((b) => (b?.type === "text" ? b.text ?? "" : "")).join("");
}

function isClaudeInterrupt(rec) {
  return rec?.type === "user" && !rec.isSidechain && CLAUDE_INTERRUPT_RE.test(claudeUserText(rec));
}

function isClaudeUserPrompt(rec) {
  if (rec?.type !== "user" || rec.isMeta || rec.isSidechain || isClaudeInterrupt(rec)) return false;
  const c = rec.message?.content;
  if (typeof c === "string") return !/^\s*<(command-|local-command-|system-reminder)/.test(c);
  if (!Array.isArray(c)) return false;
  return c.some((b) => b?.type === "text") && !c.some((b) => b?.type === "tool_result");
}

/**
 * Claude Code JSONL tail -> `{ prompt, reply, interim, activity, turnOpen, pendingTool }`.
 * `reply`: text the agent wrote after its last tool call in the latest turn (its answer).
 * `interim`: the newest text block of a turn still running (its narration so far).
 * `activity`: the newest tool call of the latest turn.
 * `pendingTool`: a tool call of an open turn still waits for its result (running, or held on a
 * permission prompt).
 */
function readClaudeTurns(text, { partial = true } = {}) {
  const recs = parseJsonLines(text, { skipFirst: partial });
  let start = -1;
  for (let i = recs.length - 1; i >= 0; i -= 1) {
    if (isClaudeUserPrompt(recs[i])) {
      start = i;
      break;
    }
  }
  const prompt = start >= 0 ? promptText(claudeUserText(recs[start])) : null;
  const turn = recs.slice(start + 1);
  let texts = [];
  let activity = null;
  let ended = false;
  let sawAssistant = false;
  const pending = new Set();
  for (const rec of turn) {
    if (rec?.type === "system" && (rec.subtype === "turn_duration" || rec.subtype === "stop_hook_summary")) {
      ended = true;
    }
    if (isClaudeInterrupt(rec)) ended = true;
    if (rec?.type === "user" && !rec.isSidechain && Array.isArray(rec.message?.content)) {
      for (const b of rec.message.content) if (b?.type === "tool_result") pending.delete(b.tool_use_id);
    }
    if (rec?.type !== "assistant" || rec.isSidechain) continue;
    sawAssistant = true;
    const blocks = Array.isArray(rec.message?.content) ? rec.message.content : [];
    for (const b of blocks) {
      if (b?.type === "tool_use") {
        activity = describeToolCall(b.name, b.input);
        if (b.id) pending.add(b.id);
        texts = [];
      } else if (b?.type === "text" && typeof b.text === "string" && b.text.trim()) {
        texts.push(b.text.trim());
      }
    }
  }
  // A tail with no prompt and no answer (a fresh session) has no turn running.
  if (start < 0 && !sawAssistant) ended = true;
  const finalText = texts.join("\n\n").trim() || null;
  return {
    prompt,
    reply: ended ? finalText : null,
    interim: ended ? null : finalText,
    activity,
    turnOpen: !ended,
    pendingTool: !ended && pending.size > 0,
  };
}

function extractClaudeHistoryUserText(content) {
  if (typeof content === "string") return isInjectedPromptWrapper(content) ? "" : cleanTitleSnippet(content);
  if (Array.isArray(content)) {
    const parts = [];
    for (const block of content) {
      if (!block || typeof block !== "object" || block.type === "tool_result") continue;
      if ((block.type === "text" || block.type === "input_text") && typeof block.text === "string") {
        if (!isInjectedPromptWrapper(block.text)) parts.push(block.text);
      }
    }
    return cleanTitleSnippet(parts.join(" "));
  }
  return "";
}

function extractJsonStringField(prefix, fieldName) {
  const re = new RegExp(`"${fieldName}"\\s*:\\s*("(?:\\\\.|[^"\\\\])*")`);
  const match = re.exec(prefix);
  if (!match) return null;
  try {
    const val = JSON.parse(match[1]);
    return typeof val === "string" && val.trim() ? val.trim() : null;
  } catch {
    return null;
  }
}

/**
 * A Claude Code transcript -> its Session History entry. Title precedence: an explicit
 * `custom-title` (the last one wins; "" restores automatic titles), Claude's `ai-title`, a
 * `summary`, the `last-prompt`, the first real user message, else the id's first 8 chars.
 */
function claudeHistoryEntries(text, { fallbackId = null } = {}) {
  if (typeof text !== "string" || !text.trim()) return [];
  let sessionId = fallbackId;
  let cwd = null;
  let branch = null;
  let updatedAt = 0;
  let startedAt = 0;
  let customTitle = "";
  let aiTitle = "";
  let summary = "";
  let lastPrompt = "";
  let firstUserText = "";
  const seeTimestamp = (ts) => {
    if (ts > updatedAt) updatedAt = ts;
    if (ts > 0 && (!startedAt || ts < startedAt)) startedAt = ts;
  };

  for (const rawLine of text.split("\n")) {
    const line = rawLine.trim();
    if (!line || !line.startsWith("{")) continue;
    let rec;
    try {
      rec = JSON.parse(line);
    } catch {
      // Oversized lines cut by a head/tail slice still carry header metadata in their prefix
      const prefix = line.slice(0, 4096);
      const sid = extractJsonStringField(prefix, "sessionId");
      if (sid) sessionId = sid;
      const rawCwd = extractJsonStringField(prefix, "cwd");
      if (rawCwd) cwd = normalizePath(rawCwd);
      const rawBranch = extractJsonStringField(prefix, "gitBranch");
      if (rawBranch) branch = rawBranch;
      seeTimestamp(parseTimestampMs(extractJsonStringField(prefix, "timestamp")));
      continue;
    }
    if (!rec || typeof rec !== "object") continue;
    if (typeof rec.sessionId === "string" && rec.sessionId.trim()) sessionId = rec.sessionId.trim();
    if (typeof rec.cwd === "string" && rec.cwd.trim()) cwd = normalizePath(rec.cwd);
    if (typeof rec.gitBranch === "string" && rec.gitBranch.trim()) branch = rec.gitBranch.trim();
    seeTimestamp(parseTimestampMs(rec.timestamp));
    if (rec.type && CLAUDE_IGNORE_TYPES.has(rec.type)) continue;

    if (rec.type === "custom-title" && typeof rec.customTitle === "string") {
      customTitle = cleanTitleSnippet(rec.customTitle);
    } else if (rec.type === "ai-title" && typeof rec.aiTitle === "string") {
      const cleaned = cleanTitleSnippet(rec.aiTitle);
      if (cleaned) aiTitle = cleaned;
    } else if (rec.type === "summary" && typeof rec.summary === "string") {
      const cleaned = cleanTitleSnippet(rec.summary);
      if (cleaned) summary = cleaned;
    } else if (rec.type === "last-prompt" && typeof rec.lastPrompt === "string") {
      const cleaned = cleanTitleSnippet(rec.lastPrompt);
      if (cleaned && !isInjectedPromptWrapper(cleaned)) lastPrompt = cleaned;
    } else if (rec.type === "user" && !rec.isSidechain && !rec.isMeta && !firstUserText) {
      const candidate = extractClaudeHistoryUserText(rec.message?.content);
      if (candidate) firstUserText = candidate;
    }
  }

  if (!sessionId || !cwd) return [];
  return [
    nativeEntry("claude", "Claude Code", sessionId, {
      title: customTitle || aiTitle || summary || lastPrompt || firstUserText || sessionId.slice(0, 8),
      branch,
      cwd,
      updatedAt,
      ...(startedAt ? { startedAt } : {}),
    }),
  ];
}

function interleaveByDirectory(paths, maxFiles) {
  const byDir = new Map();
  for (const p of paths) {
    const slash = p.lastIndexOf("/");
    const dir = slash >= 0 ? p.slice(0, slash) : "";
    if (!byDir.has(dir)) byDir.set(dir, []);
    byDir.get(dir).push(p);
  }
  const queues = [...byDir.values()];
  if (queues.length <= 1) return paths.slice(0, maxFiles);
  const out = [];
  let idx = 0;
  while (out.length < maxFiles) {
    let added = false;
    for (const q of queues) {
      if (idx < q.length) {
        out.push(q[idx]);
        added = true;
        if (out.length >= maxFiles) break;
      }
    }
    if (!added) break;
    idx += 1;
  }
  return out;
}

async function listClaudeFilesByMtime(host, dirs, { machine = null, maxFiles = 40 } = {}) {
  if (dirs.length === 0) return [];
  const limit = Math.max(1, Math.floor(maxFiles));
  const script = machine
    ? 'limit="$1"; shift; for d in "$@"; do dir="$HOME/.claude/projects/$d"; [ -d "$dir" ] && ls -1t "$dir"/*.jsonl 2>/dev/null | head -n "$limit"; done'
    : 'limit="$1"; shift; for d in "$@"; do [ -d "$d" ] && ls -1t "$d"/*.jsonl 2>/dev/null | head -n "$limit"; done';
  const res = await runShell(host, script, "arbor-claude-scan", [String(limit), ...dirs], { machine, timeout: 6000 });
  if (res?.code !== 0 || !res.stdout) return [];
  const files = [];
  for (const line of String(res.stdout).split("\n")) {
    const p = line.trim();
    if (p.endsWith(".jsonl")) files.push(p);
  }
  return interleaveByDirectory(files, limit);
}

// Claude Code transcripts (`~/.claude/projects/<encoded>/*.jsonl`) of `targetFolders`, each
// verified by the `cwd` its records carry.
async function discoverClaude(host, { targetFolders = [], home = "", machine = null, now = Date.now(), maxFiles = 40 } = {}) {
  const targetSet = normalizeFolderSet(targetFolders);
  if (targetSet.size === 0) return [];
  const encodedDirs = [...new Set([...targetSet].map(encodeClaudeProjectPath))];
  const candidateFiles = [];

  if (machine) {
    candidateFiles.push(...(await listClaudeFilesByMtime(host, encodedDirs, { machine, maxFiles })));
  } else if (home) {
    const baseDir = `${normalizePath(home)}/.claude/projects`;
    const allDirs = await listDirNames(host, baseDir);
    const matchingDirs = allDirs.length > 0 ? allDirs.filter((d) => encodedDirs.includes(d)) : encodedDirs;
    const localDirPaths = matchingDirs.map((d) => `${baseDir}/${d}`);
    const byMtime = await listClaudeFilesByMtime(host, localDirPaths, { machine: null, maxFiles });
    if (byMtime.length > 0) {
      candidateFiles.push(...byMtime);
    } else {
      for (const dirPath of localDirPaths) {
        const files = (await listDirNames(host, dirPath)).filter((f) => f.endsWith(".jsonl")).sort().reverse();
        for (const fname of files) {
          candidateFiles.push(`${dirPath}/${fname}`);
          if (candidateFiles.length >= maxFiles) break;
        }
        if (candidateFiles.length >= maxFiles) break;
      }
    }
  }

  const results = [];
  for (const filePath of candidateFiles.slice(0, maxFiles)) {
    const text = await readTextSafe(host, filePath, machine);
    if (!text) continue;
    const stem = filePath.split("/").pop()?.replace(/\.jsonl$/, "") ?? null;
    for (const entry of claudeHistoryEntries(text, { fallbackId: stem })) {
      if (targetSet.has(normalizePath(entry.cwd))) results.push(entry);
    }
  }
  return recentFirst(results, now);
}

async function readClaudeSessionRegistry(host, filePath) {
  try {
    const raw = await host.readTextFile(filePath);
    if (typeof raw !== "string" || !raw.trim()) return null;
    const doc = JSON.parse(raw);
    const sessionId = typeof doc?.sessionId === "string" && doc.sessionId.trim() ? doc.sessionId.trim() : null;
    if (!sessionId) return null;
    const cwd = typeof doc?.cwd === "string" ? doc.cwd : "";
    return { sessionId, cwd };
  } catch {
    return null;
  }
}

// Native Windows runs no locate script, so the account manager's root rule (HERDR_ACCOUNTS_CLAUDE_ROOT,
// else CLAUDE_PROFILES_ROOT, else ~/.claude-profiles) reads both variables through one PowerShell call,
// once per host: Herdr's environment does not change while it runs. A failed read is not cached.
const WINDOWS_PROFILES_ROOT_PS = "Write-Output $env:HERDR_ACCOUNTS_CLAUDE_ROOT; Write-Output $env:CLAUDE_PROFILES_ROOT";
const windowsProfilesRoots = new WeakMap(); // host -> Promise<string | null>

async function nativeWindowsClaudeProfilesRoot(host, normHome) {
  const fallback = `${normHome}/.claude-profiles`;
  if (typeof host?.exec !== "function") return fallback;
  let pending = windowsProfilesRoots.get(host);
  if (!pending) {
    pending = (async () => {
      try {
        const res = await host.exec("powershell", ["-NoProfile", "-Command", WINDOWS_PROFILES_ROOT_PS], {
          timeout: SHELL_TIMEOUT_MS,
        });
        if (res?.code !== 0) return null;
        const raw = String(res.stdout ?? "").split(/\r?\n/).map((l) => l.trim()).find(Boolean) ?? "";
        return raw;
      } catch {
        return null;
      }
    })();
    windowsProfilesRoots.set(host, pending);
  }
  const raw = await pending;
  if (raw === null) {
    windowsProfilesRoots.delete(host);
    return fallback;
  }
  if (!raw) return fallback;
  const root = normalizePath(raw.startsWith("~/") || raw.startsWith("~\\") ? `${normHome}/${raw.slice(2)}` : raw);
  return root && root !== "/" ? root.replace(/\/+$/, "") : fallback;
}

async function locateClaude(
  host,
  { machine = null, platform = "", wsl = undefined, home = "", pid = null, cwd = "", argv = null, explicitId = null } = {},
) {
  const fgPid = Number.isInteger(Number(pid)) && Number(pid) > 0 ? String(Number(pid)) : "";
  const explicit = claudeAdapter.argvConversationId(argv) ?? (UUID_RE.test(explicitId ?? "") ? explicitId : null);
  const encodedDirs = [...new Set(expandPathVariants(cwd).map(encodeClaudeProjectPath).filter(Boolean))];
  if (isNativeWindows(platform, machine, resolveWslFlag(host, wsl))) {
    const normHome = normalizePath(home);
    if (!normHome) return null;
    let id = null;
    let regCwd = "";
    let owner = "";
    let ownerRoot = "";
    if (fgPid && typeof host?.readTextFile === "function") {
      let found = await readClaudeSessionRegistry(host, `${normHome}/.claude/sessions/${fgPid}.json`);
      if (found) owner = "default";
      else {
        const profilesRoot = await nativeWindowsClaudeProfilesRoot(host, normHome);
        const profiles = (await listDirNames(host, profilesRoot))
          .filter((name) => name && name !== "." && name !== ".." && !name.includes("/") && !name.includes("\\"))
          .sort();
        for (const profile of profiles) {
          found = await readClaudeSessionRegistry(host, `${profilesRoot}/${profile}/home/sessions/${fgPid}.json`);
          if (found) {
            // Only the account manager's ownership marker makes the folder an Account.
            if (await hasProfileMarker(host, `${profilesRoot}/${profile}`)) {
              owner = profile;
              ownerRoot = profilesRoot;
            }
            break;
          }
        }
      }
      if (found) {
        id = found.sessionId;
        regCwd = found.cwd;
      }
    }
    id = id ?? explicit;
    const dir = encodeClaudeProjectPath(regCwd) || encodedDirs[0];
    if (!id) return null;
    return withOwner({ conversationId: id, path: dir ? `${normHome}/.claude/projects/${dir}/${id}.jsonl` : null }, owner, ownerRoot);
  }
  const res = await runShell(host, CLAUDE_LOCATE_SCRIPT, "arbor-claude-locate", [fgPid, explicit ?? "", ...encodedDirs], {
    machine,
  });
  if (res?.code !== 0) return null;
  const [id, path] = firstLines(res.stdout);
  const [, , owner = "", root = ""] = String(res.stdout ?? "").split("\n").map((l) => l.trim());
  return id ? withOwner({ conversationId: id, path: path || null }, owner, root) : null;
}

async function hasProfileMarker(host, dir) {
  try {
    const raw = await host.readTextFile(`${dir}/profile.json`);
    return typeof raw === "string" && raw.trim().length > 0;
  } catch {
    return false;
  }
}

// `accountId`: the Account whose private session registry holds the live process ("default" for
// Claude's own home, else the isolated profile's folder name), only when a registry entry matched.
// `accountRoot`: the profiles root that isolated Account was found under (never for "default"),
// so a caller can refuse an owner found under a root other than the account manager's.
function withOwner(located, owner, root = "") {
  if (!owner) return located;
  return owner !== "default" && root ? { ...located, accountId: owner, accountRoot: root } : { ...located, accountId: owner };
}

async function writeClaudeTitle(host, { machine = null, conversationId, title = "", cwd = "" } = {}) {
  const line = JSON.stringify({ type: "custom-title", customTitle: title, sessionId: conversationId });
  return runShell(host, CLAUDE_APPEND_SCRIPT, "arbor-title", [encodeClaudeProjectPath(cwd ?? ""), conversationId, line], {
    machine,
  });
}

// Session telemetry of a Claude Code transcript tail: main-chain assistant usage, deduplicated by
// message id (streamed chunks share one), with context % of the latest turn.
function parseClaudeTelemetryJsonl(text) {
  if (typeof text !== "string" || !text.trim()) return null;

  const byMessageId = new Map();
  let latestModelRaw = null;
  let latestEffort = null;
  let latestContextTokens = null;
  let latestContextLimit = null;
  let syntheticIdx = 0;

  for (const rawLine of text.split("\n")) {
    const line = rawLine.trim();
    if (!line || !line.startsWith("{")) continue;
    let rec;
    try {
      rec = JSON.parse(line);
    } catch {
      continue;
    }
    if (!rec || typeof rec !== "object") continue;
    if (rec.type !== "assistant" || rec.isSidechain === true) continue;

    const msg = rec.message && typeof rec.message === "object" ? rec.message : null;
    if (!msg) continue;

    const modelRaw = typeof msg.model === "string" && msg.model.trim() ? msg.model.trim() : null;
    const meta = modelRaw ? parseModelMetadata(modelRaw) : null;
    if (modelRaw) {
      latestModelRaw = modelRaw;
    }

    const recEffort =
      normalizeEffort(rec.effort) ??
      normalizeEffort(rec.perTurnEffort) ??
      normalizeEffort(msg.output_config?.effort) ??
      normalizeEffort(rec.params?.output_config?.effort) ??
      meta?.effort ??
      null;
    if (recEffort) {
      latestEffort = recEffort;
    }

    const u = msg.usage && typeof msg.usage === "object" ? msg.usage : null;
    if (u) {
      const usage = {
        input: readNum(u.input_tokens),
        output: readNum(u.output_tokens),
        cacheRead: readNum(u.cache_read_input_tokens),
        cacheCreate: readNum(u.cache_creation_input_tokens),
      };
      const hasAnyTokenField =
        typeof u.input_tokens === "number" ||
        typeof u.output_tokens === "number" ||
        typeof u.cache_read_input_tokens === "number" ||
        typeof u.cache_creation_input_tokens === "number";
      if (hasAnyTokenField) {
        const key =
          typeof msg.id === "string" && msg.id.trim()
            ? msg.id.trim()
            : `anon:${syntheticIdx++}`;
        byMessageId.set(key, { modelRaw: modelRaw ?? latestModelRaw, usage });

        const ctxTokens = usage.input + usage.cacheRead + usage.cacheCreate;
        const limitMeta = parseModelMetadata(modelRaw ?? latestModelRaw ?? "");
        let limit = limitMeta.contextLimit;
        if (ctxTokens > limit && limit === 200_000 && /^claude-(?:opus|sonnet)-4-6/i.test(modelRaw ?? "")) {
          limit = 1_000_000;
        }
        latestContextTokens = ctxTokens;
        latestContextLimit = limit;
      }
    }
  }

  if (!latestModelRaw && byMessageId.size === 0) return null;

  return aggregateTelemetryUsage({
    entries: byMessageId.values(),
    latestModelRaw,
    latestEffort,
    latestContextTokens,
    latestContextLimit,
  });
}

const claudeAdapter = {
  key: "claude",
  displayName: "Claude Code",
  defaultRun: Object.freeze(["claude"]),
  resumeArgv(run, id) {
    const base = Array.isArray(run) && run.length > 0 ? [...run] : ["claude"];
    return [...base, "--resume", id];
  },
  // `claude -r <text>` is a picker search term, and `--fork-session` starts a new conversation
  // (the id in argv is only its parent), so only a UUID without a fork names this conversation.
  argvConversationId(argv) {
    if (Array.isArray(argv) && argv.some((a) => String(a ?? "") === "--fork-session")) return null;
    return argvIdAfterFlags(argv, ["--resume", "-r", "--session-id"]);
  },
  locate: locateClaude,
  readTurns: readClaudeTurns,
  historyEntries: claudeHistoryEntries,
  discover: discoverClaude,
  readTelemetry: parseClaudeTelemetryJsonl,
  newestTail: null,
  writeTitleCommand: writeClaudeTitle,
};

// ---------------------------------------------------------------------------------------------
// Codex
// ---------------------------------------------------------------------------------------------

// $1 = pid, $2 = cwd, $3 = explicit conversation id or "". Prints the Codex rollout file of that
// process: the explicit id's file, else the newest rollout for `cwd` written since the process
// started. Exit 4 when unknown.
const CODEX_LOCATE_SCRIPT = [
  'root="$HOME/.codex/sessions"',
  '[ -d "$root" ] || exit 4',
  'if [ -n "$3" ]; then',
  '  p=$(find "$root" -name "rollout-*$3.jsonl" 2>/dev/null | head -n 1)',
  '  [ -n "$p" ] && { printf "%s\\n" "$p"; exit 0; }',
  'fi',
  '[ -n "$1" ] || exit 4',
  'e=$(ps -o etime= -p "$1" 2>/dev/null | tr -d " ")',
  '[ -n "$e" ] || exit 4',
  'now=$(date +%s)',
  'start=$(printf "%s\\n" "$e" | awk -v now="$now" -F"[-:]" \'{ s = $NF + $(NF-1) * 60; if (NF >= 3) s += $(NF-2) * 3600; if (NF >= 4) s += $(NF-3) * 86400; printf "%.0f\\n", now - s - 2 }\')',
  'for p in $(ls -t $(find "$root" -name "rollout-*.jsonl" 2>/dev/null) 2>/dev/null | head -n 40); do',
  // GNU first: GNU `stat -f` means --file-system and prints a report before failing.
  '  m=$(stat -c %Y "$p" 2>/dev/null) || m=$(stat -f %m "$p" 2>/dev/null)',
  '  [ -n "$m" ] && [ "$m" -ge "$start" ] || continue',
  '  head -c 8192 "$p" | grep -F "\\"cwd\\":\\"$2\\"" >/dev/null 2>&1 && { printf "%s\\n" "$p"; exit 0; }',
  'done',
  'exit 4',
].join("\n");

// $1 = JSON line. Exit 4 = Codex has never run on this machine.
const CODEX_APPEND_SCRIPT = [
  'd="$HOME/.codex"; [ -d "$d" ] || exit 4',
  'f="$d/session_index.jsonl"; line="$1"',
  APPEND_LINE,
].join("\n");

function codexText(content) {
  if (!Array.isArray(content)) return "";
  return content
    .map((c) => (c?.type === "output_text" || c?.type === "input_text" || c?.type === "text" ? c.text ?? "" : ""))
    .join("")
    .trim();
}

// Codex sends AGENTS.md and environment context as user messages of their own.
const CODEX_INJECTED_RE = /^#\s*AGENTS\.md instructions/i;

/** Codex rollout JSONL tail -> the same shape as Claude's turns. */
function readCodexTurns(text, { partial = true } = {}) {
  const recs = parseJsonLines(text, { skipFirst: partial });
  let prompt = null;
  let texts = [];
  let activity = null;
  let ended = true;
  const pending = new Set();
  for (const rec of recs) {
    const p = rec?.payload ?? {};
    if (rec?.type === "response_item" && p.type === "message" && p.role === "user") {
      const t = codexText(p.content);
      if (t && !t.startsWith("<") && !CODEX_INJECTED_RE.test(t)) {
        prompt = promptText(t);
        texts = [];
        activity = null;
        ended = false;
        pending.clear();
      }
    } else if (rec?.type === "response_item" && (p.type === "function_call_output" || p.type === "custom_tool_call_output")) {
      pending.delete(p.call_id);
    } else if (rec?.type === "response_item" && p.type === "message" && p.role === "assistant") {
      const t = codexText(p.content);
      if (t) {
        texts.push(t);
        ended = false;
      }
    } else if (rec?.type === "response_item" && (p.type === "function_call" || p.type === "custom_tool_call")) {
      let input = {};
      try {
        input = typeof p.arguments === "string" ? JSON.parse(p.arguments) : p.arguments ?? p.input ?? {};
      } catch {
        input = { command: String(p.arguments ?? "") };
      }
      activity = describeToolCall(p.name, input);
      if (p.call_id) pending.add(p.call_id);
      ended = false;
      texts = [];
    } else if (rec?.type === "event_msg" && (p.type === "task_complete" || p.type === "turn_complete" || p.type === "turn_aborted")) {
      ended = true;
      if (!texts.length && typeof p.last_agent_message === "string") texts.push(p.last_agent_message.trim());
    } else if (rec?.type === "event_msg" && p.type === "task_started") {
      ended = false;
    } else if (rec?.type === "event_msg" && p.type === "user_message" && typeof p.message === "string") {
      // The prompt exactly as typed (the response_item copy may carry injected context).
      prompt = promptText(p.message) ?? prompt;
    }
  }
  const finalText = texts.join("\n\n").trim() || null;
  return {
    prompt,
    reply: ended ? finalText : null,
    interim: ended ? null : finalText,
    activity,
    turnOpen: !ended,
    pendingTool: !ended && pending.size > 0,
  };
}

/**
 * A Codex rollout -> its Session History entry, titled by the first typed prompt. Sub-agent
 * threads (`parent_thread_id` / `source: "subagent"`) yield none. Thread names from
 * `session_index.jsonl` are applied by `discover`.
 */
function codexHistoryEntries(text, { fallbackId = null } = {}) {
  if (typeof text !== "string" || !text.trim()) return [];
  let sessionId = fallbackId;
  let cwd = null;
  let branch = null;
  let updatedAt = 0;
  let startedAt = 0;
  let userMessagePrompt = "";
  let responseUserPrompt = "";
  const seeTimestamp = (ts) => {
    if (ts > updatedAt) updatedAt = ts;
    if (ts > 0 && (!startedAt || ts < startedAt)) startedAt = ts;
  };

  for (const rawLine of text.split("\n")) {
    const line = rawLine.trim();
    if (!line || !line.startsWith("{")) continue;
    let rec;
    try {
      rec = JSON.parse(line);
    } catch {
      continue;
    }
    if (!rec || typeof rec !== "object") continue;
    seeTimestamp(parseTimestampMs(rec.timestamp));
    const payload = rec.payload ?? {};

    if (rec.type === "session_meta") {
      if (payload.parent_thread_id || payload.source === "subagent" || payload.thread_source === "subagent") return [];
      if (typeof payload.id === "string" && payload.id.trim()) sessionId = payload.id.trim();
      else if (typeof payload.session_id === "string" && payload.session_id.trim()) sessionId = payload.session_id.trim();
      if (typeof payload.cwd === "string" && payload.cwd.trim()) cwd = normalizePath(payload.cwd);
      if (typeof payload.git?.branch === "string" && payload.git.branch.trim()) branch = payload.git.branch.trim();
      seeTimestamp(parseTimestampMs(payload.timestamp));
    } else if (rec.type === "turn_context") {
      if (!cwd && typeof payload.cwd === "string" && payload.cwd.trim()) cwd = normalizePath(payload.cwd);
      if (!branch && typeof payload.git?.branch === "string" && payload.git.branch.trim()) branch = payload.git.branch.trim();
    } else if (rec.type === "event_msg") {
      if (payload.type === "user_message" && !userMessagePrompt) {
        const msg = typeof payload.message === "string" ? payload.message : payload.prompt;
        if (typeof msg === "string" && !isInjectedPromptWrapper(msg)) {
          const cleaned = cleanTitleSnippet(msg);
          if (cleaned) userMessagePrompt = cleaned;
        }
      } else if (payload.type === "task_complete") {
        const compTs = parseTimestampMs(payload.completed_at);
        if (compTs > updatedAt) updatedAt = compTs;
      }
    } else if (rec.type === "response_item") {
      if (payload.type === "message" && payload.role === "user" && !responseUserPrompt) {
        for (const block of Array.isArray(payload.content) ? payload.content : []) {
          if (!block || typeof block !== "object") continue;
          if ((block.type === "input_text" || block.type === "text") && typeof block.text === "string" && !isInjectedPromptWrapper(block.text)) {
            const cleaned = cleanTitleSnippet(block.text);
            if (cleaned) {
              responseUserPrompt = cleaned;
              break;
            }
          }
        }
      }
    }
  }

  if (!sessionId || !cwd) return [];
  return [
    nativeEntry("codex", "Codex", sessionId, {
      title: userMessagePrompt || responseUserPrompt || sessionId.slice(0, 8),
      branch,
      cwd,
      updatedAt,
      ...(startedAt ? { startedAt } : {}),
    }),
  ];
}

function isDateDirWithinWindow(year, month, day, now) {
  const y = Number(year);
  const m = Number(month);
  const d = Number(day);
  if (!Number.isInteger(y) || !Number.isInteger(m) || !Number.isInteger(d)) return true;
  return Date.UTC(y, m - 1, d, 23, 59, 59) >= now - NATIVE_MAX_AGE_MS - 86_400_000;
}

// Codex rollouts (`~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl`) of `targetFolders`, matched
// by `session_meta.payload.cwd`, titled by `codex resume` thread names when set.
async function discoverCodex(host, { targetFolders = [], home = "", machine = null, now = Date.now(), maxFiles = 60 } = {}) {
  const targetSet = normalizeFolderSet(targetFolders);
  if (targetSet.size === 0) return [];
  const candidateFiles = [];

  if (machine) {
    const res = await runShell(
      host,
      'find "$HOME/.codex/sessions" -maxdepth 4 -type f -name "rollout-*.jsonl" -mtime -31 2>/dev/null | sort -r | head -n 60',
      "arbor-codex-scan",
      [],
      { machine, timeout: 6000 },
    );
    if (res?.code === 0 && res.stdout) {
      for (const line of String(res.stdout).split("\n")) {
        const p = line.trim();
        if (p.endsWith(".jsonl")) candidateFiles.push(p);
      }
    }
  } else if (home) {
    const baseDir = `${normalizePath(home)}/.codex/sessions`;
    const years = (await listDirNames(host, baseDir)).sort().reverse();
    for (const year of years) {
      if (candidateFiles.length >= maxFiles) break;
      const yearPath = `${baseDir}/${year}`;
      const months = (await listDirNames(host, yearPath)).sort().reverse();
      for (const month of months) {
        if (candidateFiles.length >= maxFiles) break;
        const monthPath = `${yearPath}/${month}`;
        const days = (await listDirNames(host, monthPath)).sort().reverse();
        for (const day of days) {
          if (candidateFiles.length >= maxFiles) break;
          if (!isDateDirWithinWindow(year, month, day, now)) continue;
          const dayPath = `${monthPath}/${day}`;
          const files = (await listDirNames(host, dayPath))
            .filter((f) => f.startsWith("rollout-") && f.endsWith(".jsonl"))
            .sort()
            .reverse();
          for (const fname of files) {
            candidateFiles.push(`${dayPath}/${fname}`);
            if (candidateFiles.length >= maxFiles) break;
          }
        }
      }
    }
  }

  const results = [];
  for (const filePath of candidateFiles.slice(0, maxFiles)) {
    const text = await readTextSafe(host, filePath, machine);
    if (!text) continue;
    for (const entry of codexHistoryEntries(text)) {
      if (targetSet.has(normalizePath(entry.cwd))) results.push(entry);
    }
  }

  // `codex resume` thread names (the latest line per id wins; "" clears).
  if (results.length > 0) {
    const names = parseCodexSessionIndex(
      await readHomeFileTail(host, ".codex/session_index.jsonl", { machine, home: machine ? "" : home }),
    );
    for (const entry of results) {
      const name = cleanTitleSnippet(names.get(entry.resumeSessionId) ?? "");
      if (name) entry.title = name;
    }
  }
  return recentFirst(results, now);
}

async function locateCodex(
  host,
  { machine = null, platform = "", wsl = undefined, pid = null, cwd = "", argv = null, explicitId = null } = {},
) {
  if (isNativeWindows(platform, machine, resolveWslFlag(host, wsl))) return null;
  const fgPid = Number.isInteger(Number(pid)) && Number(pid) > 0 ? String(Number(pid)) : "";
  const explicit = codexAdapter.argvConversationId(argv) ?? (UUID_RE.test(explicitId ?? "") ? explicitId : null);
  if (!fgPid && !explicit) return null;
  const res = await runShell(host, CODEX_LOCATE_SCRIPT, "arbor-codex-locate", [fgPid, normalizePath(cwd), explicit ?? ""], {
    machine,
  });
  if (res?.code !== 0) return null;
  const [path] = firstLines(res.stdout);
  if (!path) return null;
  return { conversationId: UUID_IN_TEXT_RE.exec(path)?.[1] ?? explicit ?? null, path };
}

async function writeCodexTitle(host, { machine = null, conversationId, title = "", now = Date.now() } = {}) {
  const line = JSON.stringify({
    id: conversationId,
    thread_name: title,
    updated_at: new Date(now).toISOString().replace(/\.(\d{3})Z$/, ".$1000Z"),
  });
  return runShell(host, CODEX_APPEND_SCRIPT, "arbor-title", [line], { machine });
}

// $1 = bytes. Prints the last $1 bytes of the newest rollout under $CODEX_HOME (default
// ~/.codex): dated YYYY/MM/DD folders first, then one-level folders. Exit 4 when there is none.
const CODEX_NEWEST_TAIL_SCRIPT = [
  'codex_home="${CODEX_HOME:-$HOME/.codex}"',
  'f=$(ls -1t "$codex_home"/sessions/*/*/*/rollout-*.jsonl 2>/dev/null | head -n 1)',
  '[ -n "$f" ] || f=$(ls -1t "$codex_home"/sessions/*/rollout-*.jsonl 2>/dev/null | head -n 1)',
  '[ -n "$f" ] && [ -f "$f" ] || exit 4',
  'tail -c "$1" "$f"',
].join("\n");

// The tail of the machine's most recently written rollout, whichever process wrote it, or null.
async function newestCodexRolloutTail(host, { machine = null, bytes = 131_072, timeout = SHELL_TIMEOUT_MS } = {}) {
  const res = await runShell(host, CODEX_NEWEST_TAIL_SCRIPT, "arbor-codex-newest-tail", [bytes], { machine, timeout });
  return res?.code === 0 && typeof res.stdout === "string" && res.stdout.trim() ? res.stdout : null;
}

const codexAdapter = {
  key: "codex",
  displayName: "Codex",
  defaultRun: Object.freeze(["codex"]),
  resumeArgv(run, id) {
    const filtered = Array.isArray(run) ? run.filter((arg) => arg !== "--no-daemon") : [];
    return [...(filtered.length > 0 ? filtered : ["codex"]), "resume", id];
  },
  // `codex resume <name>` may be a thread name: only a UUID names the conversation.
  argvConversationId(argv) {
    return argvIdAfterFlags(argv, ["resume"]);
  },
  locate: locateCodex,
  readTurns: readCodexTurns,
  historyEntries: codexHistoryEntries,
  discover: discoverCodex,
  // Codex rollouts carry no per-turn model usage Arbor can read.
  readTelemetry: null,
  newestTail: newestCodexRolloutTail,
  writeTitleCommand: writeCodexTitle,
};

// ---------------------------------------------------------------------------------------------
// Antigravity
// ---------------------------------------------------------------------------------------------

// $1 = pid or "", $2 = explicit conversation id or "". The conversation whose presence lock the
// process holds open (`/proc/<pid>/fd` on Linux, `lsof` on macOS), else the explicit id. Prints
// the id, then its transcript path ("" while not written yet). Exit 4 when unknown.
const ANTIGRAVITY_LOCATE_SCRIPT = [
  `root="${AGY_ROOT_EXPR}"`,
  'id=""',
  'if [ -n "$1" ]; then',
  '  id=$( { if [ -d "/proc/$1/fd" ]; then for f in /proc/"$1"/fd/*; do readlink "$f"; done; else lsof -Fn -p "$1"; fi; } 2>/dev/null | sed -n \'s#.*/presence/\\([^/]*\\)\\.lock$#\\1#p\' | head -n 1)',
  'fi',
  '[ -n "$id" ] || id="$2"',
  '[ -n "$id" ] || exit 4',
  'p="$root/brain/$id/.system_generated/logs/transcript.jsonl"',
  '[ -f "$p" ] || p=""',
  'printf "%s\\n%s\\n" "$id" "$p"',
].join("\n");

// $1 = SQL. Rows of `conversation_summaries.db`; exit non-zero when the CLI or sqlite3 is absent.
const AGY_SQLITE_SCRIPT = `db="${AGY_ROOT_EXPR}/conversation_summaries.db"; [ -f "$db" ] && command -v sqlite3 >/dev/null 2>&1 && sqlite3 -readonly "$db" "$1"`;

// $1 = conversation id, $2 = `title: "..."` line ("" removes the title). Other fields survive.
const AGY_ANNOTATION_SCRIPT = [
  `d="${AGY_ROOT_EXPR}"; [ -d "$d" ] || exit 4`,
  'a="$d/annotations"; mkdir -p "$a" || exit 1',
  'f="$a/$1.pbtxt"; t="$f.tmp.$$"',
  'if [ -f "$f" ]; then grep -v "^[[:space:]]*title[[:space:]]*:" "$f" > "$t"; else : > "$t"; fi',
  '[ -n "$2" ] && printf "%s\\n" "$2" >> "$t"',
  'if [ -s "$t" ]; then mv -f "$t" "$f"; else rm -f "$t" "$f"; fi',
].join("\n");

// $@ = conversation ids. Each annotation as `\036<id>\n<first 64 KiB>`.
const AGY_ANNOTATIONS_READ_SCRIPT = [
  `b="${AGY_ROOT_EXPR}/annotations"`,
  'for id in "$@"; do f="$b/$id.pbtxt"; [ -f "$f" ] || continue',
  'printf "\\036%s\\n" "$id"; head -c 65536 "$f"; printf "\\n"; done; exit 0',
].join("\n");

function agyText(rec) {
  for (const k of ["content", "text", "response", "message", "output"]) {
    const v = rec?.[k];
    if (typeof v === "string" && v.trim()) return v.trim();
    if (Array.isArray(v)) {
      const joined = v
        .map((b) => (typeof b === "string" ? b : typeof b?.text === "string" ? b.text : ""))
        .join("")
        .trim();
      if (joined) return joined;
    }
  }
  return "";
}

function agyToolCalls(rec) {
  for (const k of ["tool_calls", "toolCalls", "function_calls", "functionCalls"]) {
    if (Array.isArray(rec?.[k]) && rec[k].length) return rec[k];
  }
  return [];
}

/**
 * Antigravity CLI `transcript.jsonl` tail -> the same shape as Claude's turns. A `USER_INPUT`
 * record opens a turn; a `PLANNER_RESPONSE` that calls tools keeps it open, and one that only
 * answers closes it.
 */
function readAntigravityTurns(text, { partial = true } = {}) {
  const recs = parseJsonLines(text, { skipFirst: partial });
  let prompt = null;
  let texts = [];
  let narration = null; // text that came with the latest tool call
  let activity = null;
  let open = false;
  for (const rec of recs) {
    const type = String(rec?.type ?? "").toUpperCase();
    if (type === "USER_INPUT") {
      const t = antigravityUserText(agyText(rec));
      if (!t) continue;
      prompt = promptText(t);
      texts = [];
      narration = null;
      activity = null;
      open = true;
    } else if (type === "PLANNER_RESPONSE") {
      const t = agyText(rec);
      const calls = agyToolCalls(rec);
      if (calls.length) {
        const c = calls[calls.length - 1];
        const fn = c?.function ?? c;
        let input = fn?.args ?? fn?.arguments ?? fn?.input ?? {};
        if (typeof input === "string") {
          try {
            input = JSON.parse(input);
          } catch {
            input = { command: input };
          }
        }
        activity = describeToolCall(fn?.name, input);
        texts = [];
        narration = t || null;
        open = true;
      } else if (t) {
        texts.push(t);
        open = false;
      }
    }
  }
  const finalText = texts.join("\n\n").trim() || null;
  return {
    prompt,
    reply: open ? null : finalText,
    interim: open ? finalText || narration : null,
    activity,
    turnOpen: open,
    pendingTool: false,
  };
}

/** What the user typed, as a history title: the CLI's wrapper blocks dropped. */
function antigravityTitleText(raw) {
  const typed = antigravityUserText(raw);
  return isInjectedPromptWrapper(typed) ? "" : cleanTitleSnippet(typed);
}

/**
 * The Antigravity CLI's `history.jsonl` (one line per prompt) -> one Session History entry per
 * conversation in `targetFolders`, titled by its first typed prompt.
 */
function antigravityHistoryEntries(text, { targetFolders = [], now = Date.now() } = {}) {
  if (typeof text !== "string" || !text.trim()) return [];
  const targetSet = normalizeFolderSet(targetFolders);
  if (targetSet.size === 0) return [];
  const byConvId = new Map();
  for (const rawLine of text.split("\n")) {
    const line = rawLine.trim();
    if (!line || !line.startsWith("{")) continue;
    let rec;
    try {
      rec = JSON.parse(line);
    } catch {
      continue;
    }
    if (!rec || typeof rec !== "object") continue;
    const convId = typeof rec.conversationId === "string" && rec.conversationId.trim() ? rec.conversationId.trim() : null;
    const workspace = typeof rec.workspace === "string" && rec.workspace.trim() ? decodeFileUriToPath(rec.workspace) : "";
    if (!convId || !workspace || !targetSet.has(workspace)) continue;
    const ts = parseTimestampMs(rec.timestamp);
    const display = typeof rec.display === "string" ? antigravityTitleText(rec.display) : "";
    const prev = byConvId.get(convId);
    if (!prev) {
      byConvId.set(
        convId,
        nativeEntry("antigravity", "Antigravity", convId, {
          title: display || convId.slice(0, 8),
          cwd: workspace,
          updatedAt: ts,
          ...(ts > 0 ? { startedAt: ts } : {}),
        }),
      );
    } else {
      if (prev.title === convId.slice(0, 8) && display) prev.title = display;
      if (ts > 0 && (!prev.startedAt || ts < prev.startedAt)) prev.startedAt = ts;
      if (ts > prev.updatedAt) prev.updatedAt = ts;
      prev.cwd = workspace;
    }
  }
  return recentFirst([...byConvId.values()], now);
}

// Antigravity annotation titles for `ids` in one bounded shell call: Map(id -> title).
async function readAntigravityAnnotationTitles(host, ids, { machine = null } = {}) {
  const titles = new Map();
  const safe = ids.filter((id) => SAFE_ID_RE.test(id)).slice(0, 120);
  if (safe.length === 0) return titles;
  const res = await runShell(host, AGY_ANNOTATIONS_READ_SCRIPT, "arbor-agy-annotations", safe, { machine });
  if (res?.code !== 0 || typeof res.stdout !== "string") return titles;
  for (const chunk of res.stdout.split("\u001e")) {
    const nl = chunk.indexOf("\n");
    if (nl <= 0) continue;
    const id = chunk.slice(0, nl).trim();
    const title = cleanTitleSnippet(parseAntigravityAnnotationTitle(chunk.slice(nl + 1)));
    if (safe.includes(id) && title) titles.set(id, title);
  }
  return titles;
}

// Antigravity conversations of `targetFolders`: `conversation_summaries.db` rows (when sqlite3
// exists), then `history.jsonl`, then titles from `annotations/<id>.pbtxt`.
async function discoverAntigravity(host, { targetFolders = [], home = "", machine = null, now = Date.now() } = {}) {
  const targetSet = normalizeFolderSet(targetFolders);
  if (targetSet.size === 0) return [];
  const byId = new Map();

  const sql = await runShell(host, AGY_SQLITE_SCRIPT, "arbor-agy-sqlite", [AGY_SQLITE_QUERY], { machine });
  if (sql?.code === 0) {
    for (const row of parseAgyRows(sql.stdout)) {
      const cwd = row.folders.find((p) => targetSet.has(p));
      if (!cwd) continue;
      byId.set(
        row.id,
        nativeEntry("antigravity", "Antigravity", row.id, {
          title: cleanTitleSnippet(row.title) || cleanTitleSnippet(row.preview) || row.id.slice(0, 8),
          cwd,
          updatedAt: row.mtime,
        }),
      );
    }
  }

  const historyText =
    !machine && home
      ? await readTextSafe(host, `${normalizePath(home)}/.gemini/antigravity-cli/history.jsonl`, null)
      : await (async () => {
          const res = await runShell(host, `f="${AGY_ROOT_EXPR}/history.jsonl"; [ -f "$f" ] && tail -c 262144 "$f"`, "arbor-agy-history", [], {
            machine,
          });
          return res?.code === 0 && typeof res.stdout === "string" ? res.stdout : null;
        })();
  for (const item of antigravityHistoryEntries(historyText, { targetFolders, now })) {
    const prev = byId.get(item.resumeSessionId);
    if (!prev) {
      byId.set(item.resumeSessionId, item);
      continue;
    }
    if (prev.title === item.resumeSessionId.slice(0, 8) && item.title) prev.title = item.title;
    if ((item.updatedAt ?? 0) > (prev.updatedAt ?? 0)) prev.updatedAt = item.updatedAt;
    if (item.startedAt && (!prev.startedAt || item.startedAt < prev.startedAt)) prev.startedAt = item.startedAt;
  }

  if (byId.size > 0) {
    for (const [cid, title] of await readAntigravityAnnotationTitles(host, [...byId.keys()], { machine })) {
      byId.get(cid).title = title;
    }
  }
  return recentFirst([...byId.values()], now);
}

async function locateAntigravity(
  host,
  {
    machine = null,
    platform = "",
    wsl = undefined,
    home = "",
    pid = null,
    cwd = "",
    argv = null,
    explicitId = null,
    guessByFolder = false,
    titles = [],
  } = {},
) {
  const fgPid = Number.isInteger(Number(pid)) && Number(pid) > 0 ? String(Number(pid)) : "";
  const explicit = antigravityAdapter.argvConversationId(argv) ?? (UUID_RE.test(explicitId ?? "") ? explicitId : null);
  if (isNativeWindows(platform, machine, resolveWslFlag(host, wsl))) {
    const normHome = normalizePath(home);
    if (!explicit || !normHome) return null;
    return {
      conversationId: explicit,
      path: `${normHome}/.gemini/antigravity-cli/brain/${explicit}/.system_generated/logs/transcript.jsonl`,
    };
  }
  const run = async (p, id) => {
    const res = await runShell(host, ANTIGRAVITY_LOCATE_SCRIPT, "arbor-agy-locate", [p, id], { machine });
    if (res?.code !== 0) return null;
    const [found, path] = firstLines(res.stdout);
    return found ? { conversationId: found, path: path || null } : null;
  };
  const located = await run(fgPid, explicit ?? "");
  if (located || !guessByFolder || !normalizePath(cwd)) return located;
  // An idle process holds no presence lock: guess its conversation from the folder's index.
  const sql = await runShell(host, AGY_SQLITE_SCRIPT, "arbor-agy-sqlite", [AGY_SQLITE_QUERY], { machine });
  const guessed = sql?.code === 0 ? selectAntigravityConversationFromRows(sql.stdout, { cwd, titles }) : null;
  return guessed && SAFE_ID_RE.test(guessed) ? run("", guessed) : null;
}

async function writeAntigravityTitle(host, { machine = null, conversationId, title = "" } = {}) {
  return runShell(host, AGY_ANNOTATION_SCRIPT, "arbor-title", [conversationId, title ? `title: ${quoteProtoText(title)}` : ""], {
    machine,
  });
}

// Session telemetry of an Antigravity transcript tail: PLANNER_RESPONSE usage, deduplicated by
// step index.
function parseAntigravityTelemetryJsonl(text) {
  if (typeof text !== "string" || !text.trim()) return null;

  const byStep = new Map();
  let latestModelRaw = null;
  let latestEffort = null;
  let latestContextTokens = null;
  let latestContextLimit = null;
  let syntheticIdx = 0;

  for (const rawLine of text.split("\n")) {
    const line = rawLine.trim();
    if (!line || !line.startsWith("{")) continue;
    let rec;
    try {
      rec = JSON.parse(line);
    } catch {
      continue;
    }
    if (!rec || typeof rec !== "object") continue;
    if (rec.type !== "PLANNER_RESPONSE") continue;

    const modelRaw = typeof rec.model === "string" && rec.model.trim() ? rec.model.trim() : null;
    const meta = modelRaw ? parseModelMetadata(modelRaw) : null;
    if (modelRaw) {
      latestModelRaw = modelRaw;
    }
    const recEffort = normalizeEffort(rec.effort) ?? meta?.effort ?? null;
    if (recEffort) {
      latestEffort = recEffort;
    }

    const hasTokenField =
      typeof rec.input_tokens === "number" ||
      typeof rec.output_tokens === "number" ||
      typeof rec.cache_read_tokens === "number" ||
      typeof rec.cache_creation_tokens === "number";

    if (hasTokenField) {
      const usage = {
        input: readNum(rec.input_tokens),
        output: readNum(rec.output_tokens),
        cacheRead: readNum(rec.cache_read_tokens),
        cacheCreate: readNum(rec.cache_creation_tokens),
      };
      const key = Number.isFinite(rec.step_index)
        ? `step:${rec.step_index}`
        : `anon:${syntheticIdx++}`;
      byStep.set(key, { modelRaw: modelRaw ?? latestModelRaw, usage });

      const ctxTokens = usage.input + usage.cacheRead + usage.cacheCreate;
      const limitMeta = parseModelMetadata(modelRaw ?? latestModelRaw ?? "");
      latestContextTokens = ctxTokens;
      latestContextLimit = limitMeta.contextLimit;
    }
  }

  if (!latestModelRaw && byStep.size === 0) return null;

  return aggregateTelemetryUsage({
    entries: byStep.values(),
    latestModelRaw,
    latestEffort,
    latestContextTokens,
    latestContextLimit,
  });
}

const antigravityAdapter = {
  key: "antigravity",
  displayName: "Antigravity",
  defaultRun: Object.freeze(["agy"]),
  resumeArgv(run, id) {
    const base = Array.isArray(run) && run.length > 0 ? [...run] : ["agy"];
    return [...base, "--resume", id];
  },
  argvConversationId(argv) {
    return argvIdAfterFlags(argv, ["--conversation", "--resume", "-r"]);
  },
  locate: locateAntigravity,
  readTurns: readAntigravityTurns,
  historyEntries: antigravityHistoryEntries,
  discover: discoverAntigravity,
  readTelemetry: parseAntigravityTelemetryJsonl,
  newestTail: null,
  writeTitleCommand: writeAntigravityTitle,
};

// ---------------------------------------------------------------------------------------------
// Lookup
// ---------------------------------------------------------------------------------------------

const ADAPTERS = new Map(
  [claudeAdapter, codexAdapter, antigravityAdapter].map((adapter) => {
    const { writeTitleCommand, ...rest } = adapter;
    const full = Object.freeze({
      ...rest,
      /**
       * Title Override write-through to the agent's own title store on `machine` (ADR 0007):
       * append-only or sidecar files, never a database. "" clears the title. Resolves
       * "written", "missing" (the agent's store or transcript is absent), or "failed".
       */
      async writeTitle(host, opts = {}) {
        if (!SAFE_ID_RE.test(String(opts.conversationId ?? ""))) return "failed";
        const res = await writeTitleCommand(host, opts);
        if (res?.code === 0) return "written";
        return res?.code === 4 ? "missing" : "failed";
      },
    });
    return [adapter.key, full];
  }),
);

/** The Agent Transcript Adapter for a program (key, name, alias or descriptor), or null. */
export function agentTranscriptAdapter(rawProgram) {
  return ADAPTERS.get(normalizeAgentKey(rawProgram)) ?? null;
}

// ---------------------------------------------------------------------------------------------
// Whole-machine scan: every adapter's discovery in one python3 process
// ---------------------------------------------------------------------------------------------

const NATIVE_SCAN_PYTHON = String.raw`
import codecs, glob, json, os, re, sqlite3, sys
from datetime import datetime, timezone
from urllib.parse import unquote

home_arg = sys.argv[1] if len(sys.argv) > 1 else ""
home = home_arg or os.path.expanduser("~")
raw_targets = sys.argv[2:]

def norm(p):
    if not p: return ""
    s = p.strip().replace("\\", "/")
    while "//" in s: s = s.replace("//", "/")
    return s[:-1] if len(s) > 1 and s.endswith("/") else s

def decode_uri(u):
    if not isinstance(u, str) or not u.strip(): return ""
    s = u.strip()
    if s.startswith("file://"):
        s = s[7:]
        if s.startswith("localhost/"): s = s[9:]
    try: s = unquote(s)
    except Exception: pass
    return norm(s)

target_set = set()
for t in raw_targets:
    n = norm(t)
    if not n: continue
    target_set.add(n)
    if n == "/tmp" or n.startswith("/tmp/"): target_set.add("/private" + n)
    elif n == "/private/tmp" or n.startswith("/private/tmp/"): target_set.add(n[8:])
    elif n == "/var" or n.startswith("/var/"): target_set.add("/private" + n)
    elif n == "/private/var" or n.startswith("/private/var/"): target_set.add(n[8:])

WRAPPERS = (
    "<environment_context", "<permissions instructions", "<INSTRUCTIONS",
    "<user_instructions", "<collaboration_mode", "<turn_aborted",
    "<local-command", "<command-name", "<system-reminder", "# AGENTS.md instructions"
)
CLAUDE_IGNORE = {
    "mode", "permission-mode", "atis-latch", "tools-used",
    "file-history-snapshot", "file-history-delta", "api-request",
    "api-request-blob", "api-request-shape", "cost-state",
    "attachment", "system", "queue-operation"
}

def clean(raw, limit=120):
    if not isinstance(raw, str): return ""
    c = " ".join(raw.split())
    if not c: return ""
    return (c[:limit - 1].rstrip() + "…") if len(c) > limit else c

def is_wrapper(txt):
    if not isinstance(txt, str): return True
    s = txt.strip()
    return (not s) or any(s.startswith(w) for w in WRAPPERS)

AGY_REQ = re.compile(r"<USER_REQUEST>([\s\S]*?)(?:</USER_REQUEST>|\Z)")
AGY_BLOCK = re.compile(r"<([A-Z][A-Z0-9_]*)>[\s\S]*?(?:</\1>|\Z)")

def agy_user_text(raw):
    if not isinstance(raw, str): return ""
    m = AGY_REQ.search(raw)
    if m: return m.group(1).strip()
    return AGY_BLOCK.sub("", raw).strip()

def parse_ts(v):
    if isinstance(v, (int, float)):
        return int(v * 1000) if 0 < v < 1e12 else int(v)
    if isinstance(v, str) and v.strip():
        s = v.strip()
        if s.endswith("Z"): s = s[:-1] + "+00:00"
        s = re.sub(r"(\.\d{6})\d+", r"\1", s)
        try: return int(datetime.fromisoformat(s).timestamp() * 1000)
        except Exception: return 0
    return 0

def read_slice_lines(path, head_bytes=262144, tail_bytes=65536):
    st = os.stat(path)
    sz = st.st_size
    mtime_ms = int(st.st_mtime * 1000)
    with open(path, "rb") as fp:
        if sz <= head_bytes + tail_bytes:
            data = fp.read().decode("utf-8", "ignore")
            return data.splitlines(), mtime_ms
        head = fp.read(head_bytes).decode("utf-8", "ignore").splitlines()
        fp.seek(max(0, sz - tail_bytes))
        tail = fp.read(tail_bytes).decode("utf-8", "ignore").splitlines()
        if tail: tail = tail[1:]
        return head + tail, mtime_ms

def extract_str_field(prefix, key):
    m = re.search(r'"' + re.escape(key) + r'"\s*:\s*("(?:\\.|[^"\\])*")', prefix)
    if not m: return None
    try:
        v = json.loads(m.group(1))
        return v.strip() if isinstance(v, str) and v.strip() else None
    except Exception:
        return None

entries = []

# 1. Claude Code transcripts
encoded_dirs = sorted({re.sub(r"[^A-Za-z0-9]", "-", t) for t in target_set})
claude_candidates = []
claude_base = os.path.join(home, ".claude", "projects")
for ed in encoded_dirs:
    dpath = os.path.join(claude_base, ed)
    if not os.path.isdir(dpath): continue
    try:
        files = [os.path.join(dpath, f) for f in os.listdir(dpath) if f.endswith(".jsonl")]
        files.sort(key=lambda p: os.path.getmtime(p), reverse=True)
        claude_candidates.extend(files[:24])
    except Exception:
        pass

claude_candidates.sort(key=lambda p: os.path.getmtime(p), reverse=True)
for fpath in claude_candidates[:32]:
    try:
        lines, mtime_ms = read_slice_lines(fpath)
    except Exception:
        continue
    sid = os.path.basename(fpath)[:-6] or None
    cwd = branch = None
    updated = started = 0
    ctitle = atitle = summary = lprompt = fuser = ""
    for line in lines:
        s = line.strip()
        if not s.startswith("{"): continue
        try:
            rec = json.loads(s)
        except Exception:
            pfx = s[:4096]
            psid = extract_str_field(pfx, "sessionId")
            if psid: sid = psid
            pcwd = extract_str_field(pfx, "cwd")
            if pcwd: cwd = norm(pcwd)
            pbr = extract_str_field(pfx, "gitBranch")
            if pbr: branch = pbr
            pts = parse_ts(extract_str_field(pfx, "timestamp"))
            if pts > updated: updated = pts
            if pts > 0 and (not started or pts < started): started = pts
            continue
        if not isinstance(rec, dict): continue
        if isinstance(rec.get("sessionId"), str) and rec["sessionId"].strip():
            sid = rec["sessionId"].strip()
        if isinstance(rec.get("cwd"), str) and rec["cwd"].strip():
            cwd = norm(rec["cwd"])
        if isinstance(rec.get("gitBranch"), str) and rec["gitBranch"].strip():
            branch = rec["gitBranch"].strip()
        ts = parse_ts(rec.get("timestamp"))
        if ts > updated: updated = ts
        if ts > 0 and (not started or ts < started): started = ts
        rtype = rec.get("type")
        if rtype in CLAUDE_IGNORE: continue
        if rtype == "custom-title" and isinstance(rec.get("customTitle"), str):
            ctitle = clean(rec["customTitle"])
        elif rtype == "ai-title" and isinstance(rec.get("aiTitle"), str):
            c = clean(rec["aiTitle"])
            if c: atitle = c
        elif rtype == "summary" and isinstance(rec.get("summary"), str):
            c = clean(rec["summary"])
            if c: summary = c
        elif rtype == "last-prompt" and isinstance(rec.get("lastPrompt"), str):
            c = clean(rec["lastPrompt"])
            if c and not is_wrapper(c): lprompt = c
        elif rtype == "user" and not rec.get("isSidechain") and not rec.get("isMeta") and not fuser:
            content = (rec.get("message") or {}).get("content")
            if isinstance(content, str) and not is_wrapper(content):
                fuser = clean(content)
            elif isinstance(content, list):
                parts = []
                for b in content:
                    if isinstance(b, dict) and b.get("type") in ("text", "input_text") and isinstance(b.get("text"), str) and not is_wrapper(b["text"]):
                        parts.append(b["text"])
                fuser = clean(" ".join(parts))
    if not sid or not cwd or cwd not in target_set:
        continue
    title = ctitle or atitle or summary or lprompt or fuser or sid[:8]
    entries.append({
        "id": f"claude:{sid}",
        "program": "claude",
        "programName": "Claude Code",
        "resumeSessionId": sid,
        "title": title,
        "branch": branch,
        "cwd": cwd,
        "updatedAt": updated or mtime_ms,
        "startedAt": started,
        "source": "claude",
    })

# 2. Codex transcripts (inspect line 0 session_meta first to skip unrelated folders immediately)
codex_base = os.path.join(home, ".codex", "sessions")
codex_files = []
if os.path.isdir(codex_base):
    try:
        years = sorted(os.listdir(codex_base), reverse=True)
        for y in years[:2]:
            yp = os.path.join(codex_base, y)
            if not os.path.isdir(yp): continue
            for m in sorted(os.listdir(yp), reverse=True):
                mp = os.path.join(yp, m)
                if not os.path.isdir(mp): continue
                for d in sorted(os.listdir(mp), reverse=True):
                    dp = os.path.join(mp, d)
                    if not os.path.isdir(dp): continue
                    for fn in sorted(os.listdir(dp), reverse=True):
                        if fn.startswith("rollout-") and fn.endswith(".jsonl"):
                            codex_files.append(os.path.join(dp, fn))
                            if len(codex_files) >= 120: break
                    if len(codex_files) >= 120: break
                if len(codex_files) >= 120: break
            if len(codex_files) >= 120: break
    except Exception:
        pass

codex_names = {}
codex_index = os.path.join(home, ".codex", "session_index.jsonl")
if os.path.isfile(codex_index):
    try:
        ilines, _ = read_slice_lines(codex_index, 65536, 262144)
        for line in ilines:
            s = line.strip()
            if not s.startswith("{"): continue
            try:
                rec = json.loads(s)
            except Exception:
                continue
            if isinstance(rec, dict) and isinstance(rec.get("id"), str) and isinstance(rec.get("thread_name"), str):
                codex_names[rec["id"].strip()] = clean(rec["thread_name"])
    except Exception:
        pass

matched_codex = 0
for fpath in codex_files:
    if matched_codex >= 24: break
    try:
        with open(fpath, "rb") as fp:
            first_raw = fp.readline(65536).decode("utf-8", "ignore").strip()
        if not first_raw.startswith("{"): continue
        first_rec = json.loads(first_raw)
        if first_rec.get("type") == "session_meta":
            pl0 = first_rec.get("payload") or {}
            if pl0.get("parent_thread_id") or pl0.get("source") == "subagent" or pl0.get("thread_source") == "subagent":
                continue
            cwd0 = norm(pl0.get("cwd") or "")
            if cwd0 and cwd0 not in target_set:
                continue
        lines, mtime_ms = read_slice_lines(fpath)
    except Exception:
        continue
    sid = cwd = branch = None
    updated = started = 0
    uprompt = rprompt = ""
    skip = False
    for line in lines:
        s = line.strip()
        if not s.startswith("{"): continue
        try:
            rec = json.loads(s)
        except Exception:
            pfx = s[:4096]
            psid = extract_str_field(pfx, "sessionId")
            if psid: sid = psid
            pcwd = extract_str_field(pfx, "cwd")
            if pcwd: cwd = norm(pcwd)
            pbr = extract_str_field(pfx, "gitBranch")
            if pbr: branch = pbr
            pts = parse_ts(extract_str_field(pfx, "timestamp"))
            if pts > updated: updated = pts
            continue
        if not isinstance(rec, dict): continue
        ts = parse_ts(rec.get("timestamp"))
        if ts > updated: updated = ts
        if ts > 0 and (not started or ts < started): started = ts
        rtype = rec.get("type")
        pl = rec.get("payload") or {}
        if not isinstance(pl, dict): pl = {}
        if rtype == "session_meta":
            if pl.get("parent_thread_id") or pl.get("source") == "subagent" or pl.get("thread_source") == "subagent":
                skip = True
                break
            sid = (pl.get("id") or pl.get("session_id") or "").strip() or sid
            if pl.get("cwd"): cwd = norm(pl["cwd"])
            gb = (pl.get("git") or {}).get("branch") if isinstance(pl.get("git"), dict) else None
            if isinstance(gb, str) and gb.strip(): branch = gb.strip()
            mts = parse_ts(pl.get("timestamp"))
            if mts > updated: updated = mts
            if mts > 0 and (not started or mts < started): started = mts
        elif rtype == "turn_context":
            if not cwd and pl.get("cwd"): cwd = norm(pl["cwd"])
            gb = (pl.get("git") or {}).get("branch") if isinstance(pl.get("git"), dict) else None
            if not branch and isinstance(gb, str) and gb.strip(): branch = gb.strip()
        elif rtype == "event_msg":
            pt = pl.get("type")
            if pt == "user_message" and not uprompt:
                msg = pl.get("message") if isinstance(pl.get("message"), str) else pl.get("prompt")
                if isinstance(msg, str) and not is_wrapper(msg):
                    c = clean(msg)
                    if c: uprompt = c
            elif pt == "task_complete":
                cts = parse_ts(pl.get("completed_at"))
                if cts > updated: updated = cts
        elif rtype == "response_item":
            if pl.get("type") == "message" and pl.get("role") == "user" and not rprompt:
                for b in (pl.get("content") or []):
                    if isinstance(b, dict) and b.get("type") in ("input_text", "text") and isinstance(b.get("text"), str) and not is_wrapper(b["text"]):
                        c = clean(b["text"])
                        if c:
                            rprompt = c
                            break
    if skip or not sid or not cwd or cwd not in target_set:
        continue
    matched_codex += 1
    title = codex_names.get(sid) or uprompt or rprompt or sid[:8]
    entries.append({
        "id": f"codex:{sid}",
        "program": "codex",
        "programName": "Codex",
        "resumeSessionId": sid,
        "title": title,
        "branch": branch,
        "cwd": cwd,
        "updatedAt": updated or mtime_ms,
        "startedAt": started,
        "source": "codex",
    })

# 3. Antigravity (agy) conversations (SQLite conversation_summaries.db + history.jsonl)
agy_env = os.environ.get("ANTIGRAVITY_APP_DATA_DIR")
agy_base = agy_env if (agy_env and not home_arg) else os.path.join(home, ".gemini", "antigravity-cli")
agy_by_id = {}

agy_db = os.path.join(agy_base, "conversation_summaries.db")
if os.path.isfile(agy_db):
    try:
        conn = sqlite3.connect(f"file:{agy_db}?mode=ro", uri=True, timeout=0.5)
        try:
            rows = conn.execute(
                "SELECT conversation_id, title, preview, last_modified_time, workspace_uris, parent_conversation_id, nesting_depth "
                "FROM conversation_summaries ORDER BY last_modified_time DESC LIMIT 120"
            ).fetchall()
        finally:
            conn.close()
        for cid, rtitle, rpreview, rmtime, ruris, rparent, rdepth in rows:
            if not isinstance(cid, str) or not cid.strip(): continue
            cid = cid.strip()
            if (isinstance(rparent, str) and rparent.strip()) or (rdepth and int(rdepth) > 0):
                continue
            try:
                uri_list = json.loads(ruris) if isinstance(ruris, str) else []
            except Exception:
                uri_list = []
            mcwd = None
            if isinstance(uri_list, list):
                for u in uri_list:
                    dp = decode_uri(u)
                    if dp and dp in target_set:
                        mcwd = dp
                        break
            if not mcwd: continue
            title = clean(rtitle) or clean(agy_user_text(rpreview)) or cid[:8]
            agy_by_id[cid] = {
                "id": f"antigravity:{cid}",
                "program": "antigravity",
                "programName": "Antigravity",
                "resumeSessionId": cid,
                "title": title,
                "branch": None,
                "cwd": mcwd,
                "updatedAt": parse_ts(rmtime),
                "source": "antigravity",
            }
    except Exception:
        pass

agy_hist = os.path.join(agy_base, "history.jsonl")
if os.path.isfile(agy_hist):
    try:
        hlines, hmtime_ms = read_slice_lines(agy_hist)
        for line in hlines:
            s = line.strip()
            if not s.startswith("{"): continue
            try:
                rec = json.loads(s)
            except Exception:
                continue
            if not isinstance(rec, dict): continue
            cid = rec.get("conversationId")
            ws = decode_uri(rec.get("workspace") or "")
            if not isinstance(cid, str) or not cid.strip() or not ws or ws not in target_set:
                continue
            cid = cid.strip()
            ts = parse_ts(rec.get("timestamp")) or hmtime_ms
            disp = agy_user_text(rec.get("display"))
            dclean = clean(disp) if disp and not is_wrapper(disp) else ""
            prev = agy_by_id.get(cid)
            if not prev:
                agy_by_id[cid] = {
                    "id": f"antigravity:{cid}",
                    "program": "antigravity",
                    "programName": "Antigravity",
                    "resumeSessionId": cid,
                    "title": dclean or cid[:8],
                    "branch": None,
                    "cwd": ws,
                    "updatedAt": ts,
                    "startedAt": ts,
                    "source": "antigravity",
                }
            else:
                if prev["title"] == cid[:8] and dclean:
                    prev["title"] = dclean
                if ts > (prev.get("updatedAt") or 0):
                    prev["updatedAt"] = ts
                if ts > 0 and (not prev.get("startedAt") or ts < prev["startedAt"]):
                    prev["startedAt"] = ts
    except Exception:
        pass

agy_ann = os.path.join(agy_base, "annotations")
for cid, item in agy_by_id.items():
    apath = os.path.join(agy_ann, cid + ".pbtxt")
    if not os.path.isfile(apath): continue
    try:
        with open(apath, "rb") as fp:
            atext = fp.read(65536).decode("utf-8", "ignore")
        m = re.search(r'^[ \t]*title[ \t]*:[ \t]*"((?:[^"\\\n]|\\.)*)"', atext, re.M)
        if m:
            at = clean(codecs.escape_decode(m.group(1).encode("utf-8"))[0].decode("utf-8", "ignore"))
            if at: item["title"] = at
    except Exception:
        pass

entries.extend(agy_by_id.values())

print(json.dumps({"arborTranscriptScan": 1, "entries": entries}))
`;

async function scanNativeFast(host, { targetFolders, home, machine, now }) {
  if (typeof host?.exec !== "function") return null;
  try {
    const res = await host.exec("python3", ["-c", NATIVE_SCAN_PYTHON, machine ? "" : home || "", ...targetFolders], {
      ...(machine ? { on: machine } : {}),
      timeout: SHELL_TIMEOUT_MS,
    });
    if (res?.code === 0 && typeof res.stdout === "string" && res.stdout.includes('"arborTranscriptScan"')) {
      const parsed = JSON.parse(res.stdout.trim());
      if (parsed?.arborTranscriptScan === 1 && Array.isArray(parsed.entries)) return recentFirst(parsed.entries, now);
    }
  } catch {
    // Fall back to the per-adapter scanners when python3 is unavailable or mocked
  }
  return null;
}

/**
 * Native agent conversations (every adapter) in `targetFolders` on `machine`, newest first:
 * one bounded python3 scan, falling back to each adapter's `discover`.
 */
export async function discoverNativeSessions({
  targetFolders = [],
  home = "",
  machine = null,
  host = {},
  wsl = undefined,
  now = Date.now(),
} = {}) {
  const folders = [...new Set(targetFolders.map(normalizePath).filter(Boolean))];
  if (folders.length === 0) return [];
  const opts = { targetFolders: folders, home, machine, wsl: resolveWslFlag(host, wsl), now };
  const fast = await scanNativeFast(host, opts);
  if (fast) return fast;
  const perAgent = await Promise.all([...ADAPTERS.values()].map((adapter) => adapter.discover(host, opts)));
  return perAgent.flat();
}
