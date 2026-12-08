// Pure GPUI-free Session History store: recorded and discovered Sessions per Workspace,
// deduplication, title overrides, and the CLI resume command. Agent file formats live behind
// the Agent Transcript Adapters (`agent-transcripts.js`).

import { DEFAULT_LOCALE, t } from "./i18n.js";
import { normalizePath } from "./path-tree.js";
import { SHARED_KEYS } from "./storage.js";
import { createHostSidecar } from "./host-sidecar.js";
import { agentTranscriptAdapter, discoverNativeSessions, normalizeAgentKey } from "./agent-transcripts.js";
import { cleanTitleSnippet as cleanSnippet, titlesMatchFuzzy } from "./path-title.js";
import { parseTimestampMs } from "./platform-time.js";
import {
  SESSION_TITLES_MEMBER,
  applyTitleOverrides,
  mergeTitleOverrideMaps,
  normalizeTitleOverrideMap,
  titleKeysForEntry,
} from "./session-titles.js";

export const HISTORY_FILENAME = "history.json";
export const MAX_HISTORY_PER_WORKSPACE = 20;
export const MAX_HISTORY_AGE_MS = 30 * 24 * 60 * 60 * 1000;

const SHARED_HISTORY_KEY = SHARED_KEYS.HISTORY ?? "herdr-works.arbor.history";

function cloneJson(value) {
  return JSON.parse(JSON.stringify(value));
}

/** "claude" | "codex" | "antigravity" for a supported agent, else the lowercased program key. */
export function normalizeProgramKey(rawProgram) {
  return normalizeAgentKey(rawProgram);
}

export function defaultProgramDisplayName(programKey, explicitName = null) {
  if (typeof explicitName === "string" && explicitName.trim()) return explicitName.trim();
  const norm = normalizeProgramKey(programKey);
  const adapter = agentTranscriptAdapter(norm);
  if (adapter) return adapter.displayName;
  if (!norm) return "Agent";
  return norm[0].toUpperCase() + norm.slice(1);
}

export function supportsCliResume(program) {
  return agentTranscriptAdapter(program) !== null;
}

export function normalizeHistoryEntry(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const program = normalizeProgramKey(raw.program);
  if (!program) return null;
  const resumeSessionId =
    typeof raw.resumeSessionId === "string" && raw.resumeSessionId.trim()
      ? raw.resumeSessionId.trim()
      : null;
  const id =
    typeof raw.id === "string" && raw.id.trim()
      ? raw.id.trim()
      : resumeSessionId
        ? `${program}:${resumeSessionId}`
        : `${program}:${raw.updatedAt ?? 0}`;
  const programName = defaultProgramDisplayName(program, raw.programName);
  const title = cleanSnippet(raw.title) || programName;
  const branch = typeof raw.branch === "string" && raw.branch.trim() ? raw.branch.trim() : null;
  const cwd = typeof raw.cwd === "string" && raw.cwd.trim() ? normalizePath(raw.cwd) : null;
  const updatedAt = parseTimestampMs(raw.updatedAt);
  // First-record time of a native transcript (0 = unknown), used to match a live Session.
  const startedAt = parseTimestampMs(raw.startedAt);

  return {
    id,
    program,
    programName,
    resumeSessionId,
    title,
    branch,
    cwd,
    updatedAt,
    ...(startedAt > 0 ? { startedAt } : {}),
    source: typeof raw.source === "string" && raw.source.trim() ? raw.source.trim() : "arbor",
  };
}

export function pruneHistoryEntries(entries = [], now = Date.now()) {
  const cutoff = now - MAX_HISTORY_AGE_MS;
  const valid = [];
  for (const raw of entries) {
    const entry = normalizeHistoryEntry(raw);
    if (!entry) continue;
    if (entry.updatedAt > 0 && entry.updatedAt < cutoff) continue;
    valid.push(entry);
  }
  valid.sort(
    (a, b) =>
      (b.updatedAt ?? 0) - (a.updatedAt ?? 0) ||
      String(a.id).localeCompare(String(b.id)),
  );
  return valid.slice(0, MAX_HISTORY_PER_WORKSPACE);
}

export function normalizeHistoryDoc(raw, now = Date.now()) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { version: 1, workspaces: {}, titles: {} };
  }
  const src =
    raw.workspaces && typeof raw.workspaces === "object" && !Array.isArray(raw.workspaces)
      ? raw.workspaces
      : {};
  const workspaces = {};
  for (const [workspaceKey, list] of Object.entries(src)) {
    if (!Array.isArray(list)) continue;
    const pruned = deduplicateHistory(list, [], now);
    if (pruned.length > 0) {
      workspaces[workspaceKey] = pruned;
    }
  }
  return { version: 1, workspaces, titles: normalizeTitleOverrideMap(raw.titles) };
}

/**
 * Construct the CLI resume command for a Session History entry: the agent's adapter resumes
 * `resumeSessionId` from its configured run (`agentTranscriptAdapter(...).resumeArgv`);
 * unsupported agents (or a missing resumeSessionId) launch that agent fresh in the Workspace.
 */
export function buildResumeCommand({ entry, knownAgents = [], locale = DEFAULT_LOCALE } = {}) {
  const normProgram = normalizeProgramKey(entry?.program);
  const resumeId =
    typeof entry?.resumeSessionId === "string" && entry.resumeSessionId.trim()
      ? entry.resumeSessionId.trim()
      : null;

  const matchedAgent = Array.isArray(knownAgents)
    ? knownAgents.find((a) => normalizeProgramKey(a?.key) === normProgram)
    : null;
  const programName = defaultProgramDisplayName(normProgram, entry?.programName ?? matchedAgent?.name);
  const label = cleanSnippet(entry?.title) || programName;
  const adapter = agentTranscriptAdapter(normProgram);
  const configuredRun = Array.isArray(matchedAgent?.run) && matchedAgent.run.length > 0 ? [...matchedAgent.run] : null;

  if (adapter && resumeId) {
    return {
      resumable: true,
      argv: adapter.resumeArgv(configuredRun, resumeId),
      label,
      actionLabel: t(locale, "history.action.resume"),
    };
  }

  const freshArgv = configuredRun ?? (adapter ? [...adapter.defaultRun] : normProgram ? [normProgram] : null);
  return {
    resumable: false,
    argv: freshArgv,
    label,
    actionLabel: t(locale, "history.tooltip.newSession", { program: programName }),
  };
}

function canonicalSymlinkPath(rawPath) {
  const norm = normalizePath(rawPath);
  if (norm === "/private/tmp" || norm.startsWith("/private/tmp/")) {
    return norm.slice("/private".length);
  }
  if (norm === "/private/var" || norm.startsWith("/private/var/")) {
    return norm.slice("/private".length);
  }
  return norm;
}

// A history entry title that names nothing: empty, the program key or name, or the short
// resume id. Not Session Projection's isGenericTitle (a different rule for live Session titles).
function isPlaceholderHistoryTitle(entry) {
  const title = (entry.title ?? "").trim().toLowerCase();
  if (!title) return true;
  if (title === entry.program.toLowerCase()) return true;
  if (title === (entry.programName ?? "").toLowerCase()) return true;
  if (entry.resumeSessionId && title === entry.resumeSessionId.slice(0, 8).toLowerCase()) return true;
  return false;
}

function earliestStart(a, b) {
  const starts = [a?.startedAt, b?.startedAt].filter((v) => Number.isFinite(v) && v > 0);
  return starts.length ? Math.min(...starts) : 0;
}

function mergeTwoEntries(primary, secondary) {
  const newer = (primary.updatedAt ?? 0) >= (secondary.updatedAt ?? 0) ? primary : secondary;
  const older = newer === primary ? secondary : primary;

  const title = !isPlaceholderHistoryTitle(newer)
    ? newer.title
    : !isPlaceholderHistoryTitle(older)
      ? older.title
      : newer.title || older.title;

  return {
    id: primary.resumeSessionId ? primary.id : secondary.resumeSessionId ? secondary.id : primary.id,
    program: primary.program,
    programName: primary.programName || secondary.programName,
    resumeSessionId: primary.resumeSessionId || secondary.resumeSessionId || null,
    title,
    branch: newer.branch || older.branch || null,
    cwd: newer.cwd || older.cwd || null,
    updatedAt: Math.max(primary.updatedAt ?? 0, secondary.updatedAt ?? 0),
    ...(earliestStart(primary, secondary) ? { startedAt: earliestStart(primary, secondary) } : {}),
    source: primary.resumeSessionId ? primary.source : secondary.resumeSessionId ? secondary.source : primary.source,
  };
}

/**
 * Merge and deduplicate Arbor-recorded sessions against native Claude Code / Codex transcripts.
 * Deduplicates by `(program, resumeSessionId)` first, then fuzzy-matches recorded entries
 * lacking `resumeSessionId` against native transcripts with the same program + cwd and
 * matching title or close timestamp (<= 2 minutes).
 */
export function deduplicateHistory(recordedEntries = [], nativeEntries = [], now = Date.now()) {
  const byResumeKey = new Map();
  const mergedList = [];

  for (const raw of nativeEntries) {
    const entry = normalizeHistoryEntry(raw);
    if (!entry) continue;
    if (entry.resumeSessionId) {
      const key = `${entry.program}:${entry.resumeSessionId}`;
      const existing = byResumeKey.get(key);
      if (existing) {
        const merged = mergeTwoEntries(existing, entry);
        byResumeKey.set(key, merged);
        const idx = mergedList.indexOf(existing);
        if (idx >= 0) mergedList[idx] = merged;
      } else {
        byResumeKey.set(key, entry);
        mergedList.push(entry);
      }
    } else {
      mergedList.push(entry);
    }
  }

  for (const raw of recordedEntries) {
    const rec = normalizeHistoryEntry(raw);
    if (!rec) continue;

    if (rec.resumeSessionId) {
      const key = `${rec.program}:${rec.resumeSessionId}`;
      const existing = byResumeKey.get(key);
      if (existing) {
        const merged = mergeTwoEntries(existing, rec);
        byResumeKey.set(key, merged);
        const idx = mergedList.indexOf(existing);
        if (idx >= 0) mergedList[idx] = merged;
        continue;
      }
      byResumeKey.set(key, rec);
      mergedList.push(rec);
      continue;
    }

    // Fuzzy match recorded entry without resumeSessionId against native resumable entry
    const recCanonCwd = rec.cwd ? canonicalSymlinkPath(rec.cwd) : null;
    const fuzzyIndex = mergedList.findIndex((cand) => {
      if (!cand.resumeSessionId) return false;
      if (cand.program !== rec.program) return false;
      if (cand.cwd && recCanonCwd && canonicalSymlinkPath(cand.cwd) !== recCanonCwd) return false;
      const sameTitle = !isPlaceholderHistoryTitle(rec) && titlesMatchFuzzy(cand.title, rec.title);
      const closeTime = Math.abs((cand.updatedAt ?? 0) - (rec.updatedAt ?? 0)) <= 120_000;
      return sameTitle || closeTime;
    });

    if (fuzzyIndex >= 0) {
      const matched = mergedList[fuzzyIndex];
      const merged = mergeTwoEntries(matched, rec);
      mergedList[fuzzyIndex] = merged;
      byResumeKey.set(`${merged.program}:${merged.resumeSessionId}`, merged);
      continue;
    }

    // Drop generic-titled Arbor shell placeholders (e.g. "Antigravity" / "Claude Code") once real resumable transcripts exist for that (program, cwd)
    if (
      rec.source === "arbor" &&
      isPlaceholderHistoryTitle(rec) &&
      mergedList.some(
        (cand) =>
          cand.resumeSessionId &&
          cand.program === rec.program &&
          (!cand.cwd || !recCanonCwd || canonicalSymlinkPath(cand.cwd) === recCanonCwd),
      )
    ) {
      continue;
    }

    // Collapse repeated non-resumable entries sharing the same terminal/tab id or (program, cwd, title)
    const dupNonResumableIdx = mergedList.findIndex((cand) => {
      if (cand.resumeSessionId) return false;
      if (cand.program !== rec.program) return false;
      if (cand.id === rec.id) return true;
      if (
        !isPlaceholderHistoryTitle(rec) &&
        titlesMatchFuzzy(cand.title, rec.title) &&
        (cand.cwd ? canonicalSymlinkPath(cand.cwd) : null) === recCanonCwd
      ) {
        return true;
      }
      return false;
    });

    if (dupNonResumableIdx >= 0) {
      mergedList[dupNonResumableIdx] = mergeTwoEntries(mergedList[dupNonResumableIdx], rec);
    } else {
      mergedList.push(rec);
    }
  }

  return pruneHistoryEntries(mergedList, now);
}
export function createSessionHistoryStore(host = {}, storage = null, options = {}) {
  const readOnly = Boolean(options.readOnly);
  const sidecar = options.sidecar ?? createHostSidecar(host);
  let doc = { version: 1, workspaces: {}, titles: {} };
  let lastSharedJson = null;
  let diskLoaded = false;
  const discoveredByWorkspace = new Map();
  const activeAgentSnapshots = new Map();

  adoptFromShared();

  function adoptFromShared() {
    const sharedDoc = host.shared?.(SHARED_HISTORY_KEY);
    if (sharedDoc && typeof sharedDoc === "object") {
      const normalized = normalizeHistoryDoc(sharedDoc);
      const json = JSON.stringify(normalized);
      if (json !== lastSharedJson) {
        doc = normalized;
        lastSharedJson = json;
      }
    }
  }

  function publish({ persist = true } = {}) {
    const normalized = normalizeHistoryDoc(doc);
    doc = normalized;
    const json = JSON.stringify(normalized);
    if (json !== lastSharedJson) {
      lastSharedJson = json;
      host.setShared?.(SHARED_HISTORY_KEY, cloneJson(normalized));
    }
    if (persist && !readOnly) {
      storage?.scheduleSaveJson?.(HISTORY_FILENAME, normalized);
    }
  }

  async function load(now = Date.now()) {
    if (!storage || readOnly) {
      diskLoaded = true;
      return cloneJson(doc);
    }
    const loaded = await storage.readJsonFile(HISTORY_FILENAME, (raw) =>
      normalizeHistoryDoc(raw, now),
    );
    diskLoaded = true;

    const mergedTitles = mergeTitleOverrideMaps(loaded.titles, doc.titles);
    const mergedWorkspaces = { ...loaded.workspaces };
    for (const [wsKey, liveList] of Object.entries(doc.workspaces)) {
      mergedWorkspaces[wsKey] = deduplicateHistory(
        [...(mergedWorkspaces[wsKey] ?? []), ...liveList],
        [],
        now,
      );
    }

    const hadPending = Boolean(storage.hasPendingWrites?.());
    const mergedDoc = normalizeHistoryDoc(
      { version: 1, workspaces: mergedWorkspaces, titles: mergedTitles },
      now,
    );
    const changed = JSON.stringify(mergedDoc) !== JSON.stringify(loaded);
    doc = mergedDoc;
    publish({ persist: changed || hadPending });
    return cloneJson(doc);
  }

  function upsertEntry(workspaceKey, entry, now) {
    const norm = normalizeHistoryEntry(entry);
    if (!norm) return false;
    const list = doc.workspaces[workspaceKey] ?? [];
    const existingIdx = list.findIndex(
      (e) =>
        e.id === norm.id ||
        (norm.resumeSessionId &&
          e.resumeSessionId &&
          e.program === norm.program &&
          e.resumeSessionId === norm.resumeSessionId),
    );

    if (existingIdx >= 0) {
      const prev = list[existingIdx];
      const merged = {
        ...prev,
        ...norm,
        resumeSessionId: norm.resumeSessionId ?? prev.resumeSessionId ?? null,
        branch: norm.branch ?? prev.branch ?? null,
        cwd: norm.cwd ?? prev.cwd ?? null,
        updatedAt: Math.max(prev.updatedAt ?? 0, norm.updatedAt ?? 0),
      };
      const meaningfulDiff =
        prev.title !== merged.title ||
        prev.branch !== merged.branch ||
        prev.cwd !== merged.cwd ||
        prev.program !== merged.program ||
        prev.resumeSessionId !== merged.resumeSessionId ||
        Math.abs((merged.updatedAt ?? 0) - (prev.updatedAt ?? 0)) >= 30_000;
      list[existingIdx] = merged;
      doc.workspaces[workspaceKey] = pruneHistoryEntries(list, now);
      return meaningfulDiff;
    }

    doc.workspaces[workspaceKey] = pruneHistoryEntries([...list, norm], now);
    return true;
  }

  /**
   * Record live and newly closed agent sessions across active Workspaces.
   */
  function recordLiveSessions({ workspaces = [], terminals = [], now = Date.now() } = {}) {
    adoptFromShared();
    const terminalByAddr = new Map();
    for (const term of terminals ?? []) {
      if (term?.address) terminalByAddr.set(term.address, term);
    }

    let dirty = false;
    const seenLiveKeys = new Set();

    const recordAgentItem = ({ workspaceKey, folder, branch, id, program, title, terminalAddr, updatedAt }) => {
      const programKey = normalizeProgramKey(program);
      if (!programKey) return;
      const term = terminalAddr ? terminalByAddr.get(terminalAddr) : null;
      const resumeSessionId = agentTranscriptAdapter(programKey)?.argvConversationId(term?.argv) ?? null;
      const cwd = term?.cwd ? normalizePath(term.cwd) : folder ? normalizePath(folder) : null;
      const liveKey = `${workspaceKey}::${id}`;
      seenLiveKeys.add(liveKey);

      const snapshotEntry = {
        id,
        program: programKey,
        programName: defaultProgramDisplayName(programKey, program?.name),
        resumeSessionId,
        title: cleanSnippet(title) || defaultProgramDisplayName(programKey, program?.name),
        branch: branch ?? null,
        cwd,
        updatedAt: updatedAt || now,
        source: "arbor",
      };
      activeAgentSnapshots.set(liveKey, { workspaceKey, entry: snapshotEntry });
      if (upsertEntry(workspaceKey, snapshotEntry, now)) {
        dirty = true;
      }
    };

    for (const ws of workspaces) {
      if (!ws?.key || ws.dormant) continue;
      const groups =
        ws.branchGroups?.length > 0
          ? ws.branchGroups.map((bg) => ({
              folder: bg.folder || ws.folder,
              branch: bg.branch ?? null,
              sessions: bg.sessions ?? [],
            }))
          : [
              {
                folder: ws.folder,
                branch: ws.inlineBranch ?? null,
                sessions: ws.sessions ?? [],
              },
            ];

      for (const group of groups) {
        for (const session of group.sessions) {
          if (!session?.isAgent) continue;
          if (session.splitAgents?.length > 1) {
            for (const sa of session.splitAgents) {
              recordAgentItem({
                workspaceKey: ws.key,
                folder: group.folder,
                branch: group.branch,
                id: sa.address || sa.paneId || `${session.key}:${sa.title}`,
                program: sa.program,
                title: sa.title,
                terminalAddr: sa.address || sa.terminal,
                updatedAt: session.lastMeaningfulTime || now,
              });
            }
          } else {
            recordAgentItem({
              workspaceKey: ws.key,
              folder: group.folder,
              branch: group.branch,
              id: session.agentAddress || session.key,
              program: session.program,
              title: session.title,
              terminalAddr: session.agentAddress || session.terminal,
              updatedAt: session.lastMeaningfulTime || now,
            });
          }
        }
      }
    }

    // Flush final snapshot for any previously live agent session that just closed
    for (const [liveKey, prev] of activeAgentSnapshots.entries()) {
      if (seenLiveKeys.has(liveKey)) continue;
      activeAgentSnapshots.delete(liveKey);
      if (upsertEntry(prev.workspaceKey, { ...prev.entry, updatedAt: Math.max(prev.entry.updatedAt, now) }, now)) {
        dirty = true;
      }
    }

    if (dirty) {
      publish({ persist: true });
    }
  }

  function getHistory(workspaceKey, now = Date.now()) {
    adoptFromShared();
    const recorded = doc.workspaces[workspaceKey] ?? [];
    const native = discoveredByWorkspace.get(workspaceKey) ?? [];
    return applyTitleOverrides(deduplicateHistory(recorded, native, now), doc.titles);
  }

  /**
   * Merge Session title override records (LWW). A reset tombstone also demotes stored
   * entries that still carry the title it replaces, so automatic titles win the next merge.
   */
  function setTitleOverrides(records = {}) {
    adoptFromShared();
    const before = doc.titles ?? {};
    const next = mergeTitleOverrideMaps(before, records);
    if (JSON.stringify(next) === JSON.stringify(before)) return false;
    for (const [key, rec] of Object.entries(next)) {
      const previousTitle = before[key]?.title;
      if (rec.title !== null || !previousTitle || rec.updatedAt === before[key].updatedAt) continue;
      for (const list of Object.values(doc.workspaces)) {
        for (const entry of list) {
          if (entry.title === previousTitle && titleKeysForEntry(entry).includes(key)) {
            entry.title = entry.programName;
          }
        }
      }
    }
    doc.titles = next;
    publish({ persist: true });
    return true;
  }

  function getTitleOverrides() {
    adoptFromShared();
    return cloneJson(doc.titles ?? {});
  }

  async function discoverWorkspaceHistory({
    workspaceKey,
    folders = [],
    machine = null,
    home = "",
    now = Date.now(),
  } = {}) {
    adoptFromShared();
    if (readOnly || !workspaceKey) {
      return getHistory(workspaceKey, now);
    }
    const [nativeEntries, sidecarDoc] = await Promise.all([
      discoverNativeSessions({
        targetFolders: folders,
        home,
        machine,
        host,
        wsl: host.settings?.()?.wsl,
        now,
      }),
      sidecar.read(machine).catch(() => null),
    ]);
    // Renames made by other clients attached to this machine (host sidecar, LWW).
    if (sidecarDoc?.[SESSION_TITLES_MEMBER]) {
      setTitleOverrides(sidecarDoc[SESSION_TITLES_MEMBER]);
    }

    discoveredByWorkspace.set(workspaceKey, nativeEntries);

    const recorded = doc.workspaces[workspaceKey] ?? [];
    const merged = deduplicateHistory(recorded, nativeEntries, now);
    if (JSON.stringify(merged) !== JSON.stringify(recorded)) {
      doc.workspaces[workspaceKey] = merged;
      publish({ persist: true });
    }
    return applyTitleOverrides(merged, doc.titles);
  }

  function forgetWorkspace(workspaceKey) {
    adoptFromShared();
    discoveredByWorkspace.delete(workspaceKey);
    if (!doc.workspaces[workspaceKey]) return false;
    delete doc.workspaces[workspaceKey];
    publish({ persist: true });
    return true;
  }

  return {
    load,
    isLoaded: () => diskLoaded,
    recordLiveSessions,
    getHistory,
    setTitleOverrides,
    getTitleOverrides,
    discoverWorkspaceHistory,
    forgetWorkspace,
  };
}
