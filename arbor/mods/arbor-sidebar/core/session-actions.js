// GPUI-free actions behind the Session right-click menu: Peek, split beside, mark as read,
// resolve the agent's resume command (Copy ▸ Resume command), and Restart agent.
//
// Restart agent keeps the Session's tab, panes, pins, and title: Herdr runs agents inside the
// interactive shell, which stays open after the agent exits. Restart ends the agent process
// (SIGTERM on the Session's machine), waits for the shell to take the foreground back, then
// types the agent's resume command into that shell. With no resumable conversation it refuses
// rather than starting a fresh, empty one.

import { resolveSessionDoneStamp } from "./attention.js";
import { buildPeekOverlaySpec } from "./peek-spec.js";
import { buildResumeCommand, supportsCliResume } from "./session-history.js";
import { isSessionUnread, shellCommandLine } from "./session-menu.js";
import { isSplitPaneKind, locateLiveTarget } from "./session-rename.js";

const RESTART_POLL_MS = 200;
const RESTART_TIMEOUT_MS = 6000;
// The shell needs a moment after the agent exits to print its prompt.
const SHELL_SETTLE_MS = 300;

export function createSessionActions(host = {}, deps = {}) {
  const {
    resolveLiveResumeId = null,
    getKnownAgents = () => [],
    getLocale = () => undefined,
    getDismissedDone = () => ({}),
    dismissDone = () => {},
  } = deps;

  const programKeyOf = (target, located) =>
    located?.programKey ?? target?.program?.key ?? (typeof target?.program === "string" ? target.program : null);

  /** Open Arbor's Peek Window on the Session's agent terminal. */
  function peekSession(target, snapshot = {}) {
    const located = locateLiveTarget(snapshot, target ?? {});
    const spec = buildPeekOverlaySpec(
      {
        terminal: located.address ?? target?.terminal ?? null,
        sessionTitle: target?.title ?? null,
        program: programKeyOf(target, located),
        status: target?.status ?? null,
        blockedMessage: target?.blockedSnippet ?? target?.blockedMessage ?? null,
        workspaceKey: target?.workspaceKey ?? null,
        machine: located.machine ?? target?.machine ?? null,
        spaceId: located.space?.id ?? target?.spaceId ?? null,
        tabId: located.tabId ?? null,
        paneId: located.paneId ?? null,
        isChildTerminal: isSplitPaneKind(target?.kind),
      },
      snapshot?.viewportLogical ?? null,
    );
    if (!spec) return false;
    host.openOverlay?.(spec);
    return true;
  }

  /** Split a new shell beside the Session's agent pane ("right" | "down"). */
  function splitSession(target, direction, snapshot = {}) {
    if (direction !== "right" && direction !== "down") return false;
    const pane = locateLiveTarget(snapshot, target ?? {}).paneId ?? target?.paneId ?? null;
    if (!pane) return false;
    host.run?.("pane.split", { direction, pane });
    return true;
  }

  function isUnread(target) {
    return isSessionUnread(target, getDismissedDone(), resolveSessionDoneStamp(target));
  }

  /**
   * Mark a done or blocked Session (or its Inbox item) as read: it leaves the Inbox until its
   * state changes again. Its status everywhere else is untouched.
   */
  function markSessionRead(target) {
    const key = target?.sessionKey ?? target?.key ?? target?.tabId;
    if (!key || !isUnread(target)) return false;
    dismissDone({ [key]: resolveSessionDoneStamp(target) });
    return true;
  }

  /**
   * The agent's resume command for a live Session: `{ resumable, argv, line, programKey }`, or
   * null when the Session runs no agent Arbor can resume.
   */
  async function resolveSessionResume(target, snapshot = {}, now = Date.now()) {
    const located = locateLiveTarget(snapshot, target ?? {});
    const programKey = located.programKey;
    if (!programKey || !supportsCliResume(programKey) || typeof resolveLiveResumeId !== "function") return null;
    // A tab-level Session with several agents has no single conversation to resume.
    if (!isSplitPaneKind(target?.kind) && located.agentsInTab > 1) return null;
    let resolved = null;
    try {
      resolved = await resolveLiveResumeId(snapshot, located, now);
    } catch {
      resolved = null;
    }
    if (!resolved?.resumeSessionId) return { resumable: false, argv: null, line: "", programKey };
    const cmd = buildResumeCommand({
      entry: { program: programKey, resumeSessionId: resolved.resumeSessionId, title: target?.title ?? "" },
      knownAgents: getKnownAgents(located.machine) ?? [],
      locale: getLocale(),
    });
    if (!cmd?.resumable) return { resumable: false, argv: null, line: "", programKey };
    return { resumable: true, argv: cmd.argv, line: shellCommandLine(cmd.argv), programKey };
  }

  /**
   * Restart the Session's agent in place. Resolves "restarted", "unresolved" (no resumable
   * conversation), "timeout" (the agent did not exit), or "failed".
   * `readSnapshot()` returns a fresh snapshot; `sleep(ms)` comes from the caller's async context.
   */
  async function restartSessionAgent(target, { snapshot = {}, readSnapshot = null, sleep = null, resume = null } = {}) {
    if (typeof sleep !== "function" || typeof host.exec !== "function" || typeof host.hc !== "function") return "failed";
    const located = locateLiveTarget(snapshot, target ?? {});
    if (!located.address) return "failed";
    const plan = resume ?? (await resolveSessionResume(target, snapshot));
    if (!plan?.resumable || !plan.line) return "unresolved";
    const term = (snapshot.terminals ?? []).find((t) => t.address === located.address);
    const pid = Number(term?.foreground?.pid);
    if (!Number.isInteger(pid) || pid <= 0) return "failed";

    try {
      const res = await host.exec("kill", ["-TERM", String(pid)], located.machine ? { on: located.machine } : {});
      if (res && Number.isFinite(res.code) && res.code !== 0) return "failed";
    } catch {
      return "failed";
    }

    const read = typeof readSnapshot === "function" ? readSnapshot : () => snapshot;
    let exited = false;
    for (let waited = 0; waited < RESTART_TIMEOUT_MS; waited += RESTART_POLL_MS) {
      await sleep(RESTART_POLL_MS);
      const now = (read()?.terminals ?? []).find((t) => t.address === located.address);
      if (!now) return "failed"; // the shell went away too: nothing left to type into
      if (Number(now.foreground?.pid) !== pid) {
        exited = true;
        break;
      }
    }
    if (!exited) return "timeout";
    await sleep(SHELL_SETTLE_MS);
    try {
      await host.hc(["send", "--", located.address, plan.line]);
    } catch {
      return "failed";
    }
    return "restarted";
  }

  return {
    peekSession,
    splitSession,
    isSessionUnread: isUnread,
    markSessionRead,
    resolveSessionResume,
    restartSessionAgent,
  };
}
