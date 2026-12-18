// GPUI-free Session rename coordinator (ADR 0007: dual-layer Session title persistence).
//
// Layer 1 (always): herdr-core state on the target machine
//   - live Session `tab.rename` / split-pane agent `pane.rename` (every attached client sees it),
//   - `hc label <terminal> herdr-works.arbor.title=<title>` (`key=` clears),
//   - `{ title, updatedAt }` records in the host sidecar `~/.config/herdr-core/herdr-works-arbor.json`
//     (`sessionTitles`) so Session History keeps the name after the Session closes.
// Layer 2 (only when the agent conversation id is unambiguous): native CLI title stores on
// `{ on: machine }`, append-only or sidecar files, never a SQLite database:
//   - Claude Code: `{"type":"custom-title",...}` line appended to the session transcript,
//   - Codex: `{"id","thread_name","updated_at"}` line appended to `~/.codex/session_index.jsonl`,
//   - Antigravity: `title: "..."` in `~/.gemini/antigravity-cli/annotations/<id>.pbtxt`
//     (all three through the Agent Transcript Adapters' `writeTitle`).
// An empty title resets: tabs/panes go back to automatic names, labels are removed, sidecar
// records become `title: null` tombstones, and native stores are cleared the same way.

import { normalizePath } from "./path-tree.js";
import { agentTranscriptAdapter } from "./agent-transcripts.js";
import { normalizeProgramKey, supportsCliResume } from "./session-history.js";
import {
  HC_TITLE_LABEL,
  SESSION_TITLES_MEMBER,
  entryTitleKey,
  mergeTitleOverrideMaps,
  resumeTitleKey,
} from "./session-titles.js";
import { isSplitPaneKind } from "./todo-membership.js";

export { isSplitPaneKind };

const NATIVE_TIMEOUT_MS = 5000;

/** Session context menu popup geometry (explicit px; Herdr popups need a definite height). */
export const SESSION_MENU_LAYOUT = Object.freeze({
  WIDTH: 224,
  PADDING: 6,
  ROW_HEIGHT: 30,
  ROW_GAP: 2,
  SEPARATOR_HEIGHT: 9,
});

/** Trim and flatten a user-typed title; "" means reset to automatic. */
export function normalizeTitleInput(raw) {
  return String(raw ?? "")
    .replace(/[\r\n\t]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 200);
}

/**
 * The conversation id an agent argv names unambiguously, or null (the program's Agent
 * Transcript Adapter decides: UUIDs only, never a `--fork-session` parent).
 */
export function argvResumeId(argv, programKey) {
  return agentTranscriptAdapter(programKey)?.argvConversationId(argv) ?? null;
}

function terminalArgvResumeId(term, programKey) {
  if (term?.foreground?.argv) return argvResumeId(term.foreground.argv, programKey);
  return argvResumeId(term?.argv, programKey);
}

// Start time (epoch seconds, on the host's own clock) of process $1: `ps -o etime=` works on Linux
// and macOS ([[dd-]hh:]mm:ss); subtracting it from `date +%s` avoids cross-host clock skew.
const PROCESS_START_SCRIPT = [
  'e=$(ps -o etime= -p "$1" 2>/dev/null | tr -d " ")',
  '[ -n "$e" ] || exit 1',
  'n=$(date +%s)',
  'printf "%s\\n" "$e" | awk -v now="$n" -F"[-:]" \'{ s = $NF + $(NF-1) * 60; if (NF >= 3) s += $(NF-2) * 3600; if (NF >= 4) s += $(NF-3) * 86400; printf "%.0f\\n", now - s }\'',
].join("\n");
// `etime` has whole-second resolution: allow that much slack before a transcript's first record.
const START_SLACK_MS = 1500;

/**
 * Locate a live Session / split-pane agent in a Herdr snapshot.
 * Returns `{ machine, space, tabId, paneId, address, programKey, cwd, agentsInTab }`.
 */
export function locateLiveTarget(snapshot = {}, session = {}) {
  const spaces = snapshot.spaces ?? [];
  const panes = snapshot.panes ?? [];
  const agents = snapshot.agents ?? [];
  const isSplit = isSplitPaneKind(session.kind);
  const tabId = session.tabId ?? (isSplit ? null : session.key) ?? null;
  const space =
    spaces.find((sp) => (sp.tabs ?? []).some((tab) => tab.id === tabId)) ??
    spaces.find((sp) => sp.id === session.spaceId) ??
    null;
  const address = isSplit
    ? session.address ?? session.terminal ?? null
    : session.agentAddress ?? session.address ?? session.terminal ?? null;
  const agent =
    (address && agents.find((a) => a.address === address)) ||
    (session.paneId && agents.find((a) => a.pane === session.paneId)) ||
    null;
  const paneId = session.paneId ?? agent?.pane ?? null;
  const pane =
    (paneId && panes.find((p) => p.pane === paneId)) ||
    (address && panes.find((p) => p.terminal === address)) ||
    null;
  const programKey = normalizeProgramKey(agent?.program ?? pane?.program ?? session.program);
  const rawCwd = pane?.cwd || session.cwd || space?.folder || "";
  return {
    machine: space?.machine ?? null,
    space,
    tabId,
    paneId,
    address,
    programKey,
    cwd: rawCwd ? normalizePath(rawCwd) : null,
    agentsInTab: tabId ? agents.filter((a) => a.tab === tabId).length : 0,
  };
}

function agentCwd(snapshot, agent) {
  const pane = (snapshot.panes ?? []).find((p) => p.pane === agent.pane || p.terminal === agent.address);
  const term = (snapshot.terminals ?? []).find((t) => t.address === agent.address);
  const raw = pane?.cwd || term?.cwd || "";
  return raw ? normalizePath(raw) : null;
}

function agentMachine(snapshot, agent) {
  const space = (snapshot.spaces ?? []).find(
    (sp) => sp.id === agent.space || (sp.tabs ?? []).some((tab) => tab.id === agent.tab),
  );
  return space?.machine ?? null;
}

// Herdr's popup layer handles Escape before a raw on_key_down, so the inline rename editor binds
// Escape as an action under its own (deeper) key context: it cancels the edit only.
export const INLINE_RENAME_KEY_CONTEXT = "ArborInlineRename";
export const INLINE_RENAME_ACTIONS = Object.freeze({ cancel: "arbor_inline_rename::Cancel" });

export function inlineRenameKeyBindings() {
  return [{ keystroke: "escape", action: INLINE_RENAME_ACTIONS.cancel, context: INLINE_RENAME_KEY_CONTEXT }];
}

export function createSessionRenameCoordinator(host = {}, deps = {}) {
  const { sessionHistory = null, sidecar = null, discoverNative = null } = deps;

  async function writeSidecar(machine, records) {
    if (!sidecar || Object.keys(records).length === 0) return false;
    try {
      return await sidecar.update(machine, (doc) => {
        doc[SESSION_TITLES_MEMBER] = mergeTitleOverrideMaps(doc[SESSION_TITLES_MEMBER], records);
        return doc;
      });
    } catch {
      return false;
    }
  }

  async function shell(machine, script, argv) {
    if (typeof host.exec !== "function") return { code: 127 };
    try {
      return await host.exec("sh", ["-c", script, "arbor-title", ...argv], {
        ...(machine ? { on: machine } : {}),
        timeout: NATIVE_TIMEOUT_MS,
      });
    } catch {
      return { code: 1 };
    }
  }

  /** Layer 2: write one native title store. Resolves "written" | "missing" | "failed". */
  async function writeNativeTitle({ machine, programKey, resumeSessionId, title, cwd, now }) {
    const adapter = agentTranscriptAdapter(programKey);
    if (!adapter) return "failed";
    return adapter.writeTitle(host, { machine, conversationId: resumeSessionId, title, cwd, now });
  }

  /**
   * Resolve the native conversation id of a live agent, or report why it is ambiguous.
   * Explicit `--resume` / `resume <id>` / `--conversation` argv wins; otherwise the agent must
   * be the only unresumed instance of its program in that folder on that machine, and the id
   * is the newest native transcript there not claimed by an explicitly resumed neighbour.
   */
  async function claudePidSessionId(machine, pid, platform = "", home = "") {
    if (!Number.isInteger(Number(pid)) || Number(pid) <= 0) return null;
    const located = await agentTranscriptAdapter("claude").locate(host, {
      machine,
      pid,
      platform: platform || host.window?.()?.platform || "",
      wsl: host.settings?.()?.wsl,
      home: home || host.home?.() || "",
    });
    const id = located?.conversationId ?? "";
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) return null;
    // The registry that holds the pid names the Account the agent runs under (Account Restart).
    return { id, accountId: located.accountId ?? null, accountRoot: located.accountRoot ?? null };
  }

  /** Epoch ms when the live foreground process started on its host, or null when unknown. */
  async function processStartMs(machine, pid) {
    if (!Number.isInteger(Number(pid)) || Number(pid) <= 0) return null;
    const res = await shell(machine, PROCESS_START_SCRIPT, [String(Number(pid))]);
    const sec = res?.code === 0 ? Number(String(res.stdout ?? "").trim()) : NaN;
    return Number.isFinite(sec) && sec > 0 ? sec * 1000 : null;
  }

  async function resolveLiveResumeId(snapshot, located, now) {
    const terminals = snapshot.terminals ?? [];
    const term = terminals.find((t) => t.address === located.address);
    // Claude's per-process registry is exact, even for fresh Sessions sharing a folder.
    if (located.programKey === "claude" && term?.foreground?.pid) {
      const registered = await claudePidSessionId(
        located.machine,
        term.foreground.pid,
        snapshot.window?.platform ?? "",
        snapshot.home ?? "",
      );
      if (registered) {
        const owner = registered.accountId
          ? { accountId: registered.accountId, ...(registered.accountRoot ? { accountRoot: registered.accountRoot } : {}) }
          : {};
        return { resumeSessionId: registered.id, reason: "explicit", ...owner };
      }
    }
    const explicit = terminalArgvResumeId(term, located.programKey);
    if (explicit) return { resumeSessionId: explicit, reason: "explicit" };
    if (!located.cwd) return { resumeSessionId: null, reason: "unresolved" };

    const claimed = new Set();
    let unresumedPeers = 0;
    for (const agent of snapshot.agents ?? []) {
      if (normalizeProgramKey(agent.program) !== located.programKey) continue;
      if (agentMachine(snapshot, agent) !== located.machine) continue;
      if (agentCwd(snapshot, agent) !== located.cwd) continue;
      const id = terminalArgvResumeId(terminals.find((t) => t.address === agent.address), located.programKey);
      if (id) claimed.add(id);
      else unresumedPeers += 1;
    }
    if (unresumedPeers >= 2) return { resumeSessionId: null, reason: "collision" };
    if (typeof discoverNative !== "function") return { resumeSessionId: null, reason: "unresolved" };
    // Inference needs the live process start: a fresh Session with no transcript yet must
    // never pick up the previous, already closed conversation in the same folder.
    const liveStart = await processStartMs(located.machine, term?.foreground?.pid);
    if (liveStart === null) return { resumeSessionId: null, reason: "unresolved" };

    let native = [];
    try {
      native = await discoverNative({
        targetFolders: [located.cwd],
        machine: located.machine,
        home: located.machine ? "" : snapshot.home ?? host.home?.() ?? "",
        now,
      });
    } catch {
      native = [];
    }
    // Accept only the single transcript whose first record (else its last update, which can
    // only be later) is not older than the live process.
    const candidates = (native ?? []).filter(
      (e) =>
        e?.resumeSessionId &&
        e.program === located.programKey &&
        !claimed.has(e.resumeSessionId) &&
        (!e.cwd || normalizePath(e.cwd) === located.cwd) &&
        (e.startedAt || e.updatedAt || 0) >= liveStart - START_SLACK_MS,
    );
    return candidates.length === 1
      ? { resumeSessionId: candidates[0].resumeSessionId, reason: "inferred" }
      : { resumeSessionId: null, reason: "unresolved" };
  }

  async function persist({ machine, records, native }) {
    sessionHistory?.setTitleOverrides?.(records);
    const [sidecarWritten, nativeResult] = await Promise.all([
      writeSidecar(machine, records),
      native ? writeNativeTitle(native) : Promise.resolve(null),
    ]);
    return { sidecarWritten, nativeResult };
  }

  function liveTitleKeys(located, isSplit) {
    const singleAgent = isSplit || located.agentsInTab <= 1;
    const historyId = singleAgent ? located.address ?? located.paneId ?? located.tabId : located.tabId;
    const entry = entryTitleKey(located.cwd, historyId);
    return { entry, all: entry ? [entry] : [] };
  }

  function existingRecord(keys) {
    const overrides = sessionHistory?.getTitleOverrides?.() ?? {};
    let best = null;
    for (const key of keys) {
      const rec = overrides[key];
      if (rec && (!best || rec.updatedAt > best.updatedAt)) best = rec;
    }
    return best;
  }

  // The name to restore on reset: carried from the current override, else the tab / pane's own
  // name right now, unless that name is Arbor's (current override) or the new title itself.
  function priorLiveName(snapshot, located, isSplit, clean, current) {
    if (current?.title && current.baseName) return current.baseName;
    let name = null;
    if (isSplit) {
      name = (snapshot.panes ?? []).find((p) => p.pane === located.paneId)?.name ?? null;
    } else {
      const tab = (located.space?.tabs ?? []).find((t) => t.id === located.tabId);
      name = tab?.named ? tab.name ?? null : null;
    }
    if (typeof name !== "string" || !name.trim()) return null;
    if (name === clean || (current?.title && name === current.title)) return null;
    return clean ? name : null;
  }

  /** Rename a live Session (`tab.rename`) or split-pane agent (`pane.rename`). */
  async function renameLive({ session, title, snapshot = {}, now = Date.now() } = {}) {
    if (!session) return null;
    const clean = normalizeTitleInput(title);
    const located = locateLiveTarget(snapshot, session);
    const isSplit = isSplitPaneKind(session.kind);
    if (isSplit ? !located.paneId : !located.tabId) return null;
    const keys = liveTitleKeys(located, isSplit);
    const baseName = priorLiveName(snapshot, located, isSplit, clean, existingRecord(keys.all));
    // A reset renames back to the name the tab / pane had before Arbor's first rename;
    // with none, "" unnames it and Herdr shows the live title again.
    const layer1Name = clean || baseName || "";
    if (isSplit) host.run?.("pane.rename", { pane: located.paneId, name: layer1Name });
    else host.run?.("tab.rename", { id: located.tabId, name: layer1Name });
    if (located.address && typeof host.hc === "function") {
      try {
        await host.hc(["label", located.address, `${HC_TITLE_LABEL}=${clean}`]);
      } catch {}
    }

    // A tab-level rename of a multi-agent tab names the tab, not one agent conversation.
    const singleAgent = isSplit || located.agentsInTab <= 1;
    const resumable = singleAgent && located.programKey && supportsCliResume(located.programKey);
    const resolved = resumable
      ? await resolveLiveResumeId(snapshot, located, now)
      : { resumeSessionId: null, reason: "unsupported" };

    const record = clean && baseName ? { title: clean, updatedAt: now, baseName } : { title: clean || null, updatedAt: now };
    const records = {};
    const resumeKey = resumeTitleKey(located.programKey, resolved.resumeSessionId);
    if (resumeKey) records[resumeKey] = record;
    if (keys.entry) records[keys.entry] = record;

    const native = resolved.resumeSessionId
      ? {
          machine: located.machine,
          programKey: located.programKey,
          resumeSessionId: resolved.resumeSessionId,
          title: clean,
          cwd: located.cwd,
          now,
        }
      : null;
    const { sidecarWritten, nativeResult } = await persist({ machine: located.machine, records, native });
    return {
      layer1: true,
      machine: located.machine,
      title: clean,
      resumeSessionId: resolved.resumeSessionId,
      native: nativeResult ?? (resolved.reason === "explicit" || resolved.reason === "inferred" ? "failed" : resolved.reason),
      sidecarWritten,
    };
  }

  /** Rename a Session History entry on its Workspace's machine. */
  async function renameHistory({ machine = null, entry, title, now = Date.now() } = {}) {
    if (!entry) return null;
    const clean = normalizeTitleInput(title);
    const programKey = normalizeProgramKey(entry.program);
    const record = { title: clean || null, updatedAt: now };
    const records = {};
    const resumeKey = resumeTitleKey(programKey, entry.resumeSessionId);
    if (resumeKey) records[resumeKey] = record;
    const entryKey = entryTitleKey(entry.cwd ? normalizePath(entry.cwd) : null, entry.id);
    if (entryKey) records[entryKey] = record;
    const native =
      entry.resumeSessionId && supportsCliResume(programKey)
        ? { machine, programKey, resumeSessionId: entry.resumeSessionId, title: clean, cwd: entry.cwd, now }
        : null;
    const { sidecarWritten, nativeResult } = await persist({ machine, records, native });
    return {
      layer1: true,
      machine,
      title: clean,
      resumeSessionId: entry.resumeSessionId ?? null,
      native: nativeResult ?? "unsupported",
      sidecarWritten,
    };
  }

  return { renameLive, renameHistory, resolveLiveResumeId };
}
