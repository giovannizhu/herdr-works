// Tab-scoped Session rows for the sidebar: enriches the Session Projection (lead pane, title,
// status, Split Panes) with cwd, branch, focus, Child Terminals, and stable lastMeaningfulTime
// tracking. Zero GPUI / Herdr runtime imports.

import { buildChildTerminalTree, describeAttentionStatus } from "./attention.js";
import { DEFAULT_LOCALE, formatRelativeAge, t } from "./i18n.js";
import { normalizePath } from "./path-tree.js";
import { projectSession } from "./session-projection.js";
import { sessionStateStamp } from "./session-read.js";

export function updateMeaningfulTime(tracker, key, status, title, initialTime, now) {
  const prev = tracker.get(key);
  if (!prev) {
    const seeded = Number.isFinite(initialTime) && initialTime > 0 ? initialTime : now;
    tracker.set(key, { status, title, lastMeaningfulTime: seeded });
    return seeded;
  }

  const isViewSettlement = prev.status === "done" && status === "idle";
  const statusChanged = status !== prev.status && !isViewSettlement;
  const titleChanged = title !== prev.title && !isViewSettlement;

  prev.status = status;
  prev.title = title;
  if (statusChanged || titleChanged) {
    prev.lastMeaningfulTime = now;
  }
  return prev.lastMeaningfulTime;
}

export function formatDuration(ms) {
  if (!Number.isFinite(ms) || ms < 0) return "";
  const m = Math.floor(ms / 60000);
  if (m < 1) return "<1m";
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h}h` : `${Math.floor(h / 24)}d`;
}

/**
 * Remembered Child Terminal fold of one Session or Split Pane row: an explicit collapse or expand
 * wins, and an untouched key follows `childTerminalsDefault` ("show" | "folded").
 */
export function isChildFoldCollapsed(key, collapsed, expanded, childTerminalsDefault = "show") {
  if (collapsed?.has(key)) return true;
  if (expanded?.has(key)) return false;
  return childTerminalsDefault === "folded";
}

/**
 * Remembered Child Terminal fold of a Session row. A single-pane Session the user never folded
 * keeps the fold its terminal had as a Split Pane, so a detached pane carries its fold along.
 */
export function isSessionChildFoldCollapsed(session, folds, childTerminalsDefault = "show") {
  const { collapsedSessionChildren, expandedSessionChildren, collapsedPaneChildren, expandedPaneChildren } = folds;
  const untouched = !collapsedSessionChildren?.has(session.key) && !expandedSessionChildren?.has(session.key);
  if (untouched && !session.expandableSplit && session.terminal) {
    return isChildFoldCollapsed(session.terminal, collapsedPaneChildren, expandedPaneChildren, childTerminalsDefault);
  }
  return isChildFoldCollapsed(session.key, collapsedSessionChildren, expandedSessionChildren, childTerminalsDefault);
}

/**
 * The one Child Terminal value a Session or Split Pane row carries: the nested `list` (tree
 * order), its `count`, the most urgent status among them (`topStatus`), and whether the row's
 * Child Terminals are `folded` out of view. `wantFolded` is the stored fold; a blocked Child
 * Terminal always forces its row open.
 */
export function childTerminalsValue({ list = [], topStatus = null } = {}, wantFolded = false) {
  const folded = Boolean(wantFolded) && !list.some((child) => child?.status === "blocked");
  return { list, count: list.length, topStatus, folded };
}

export function buildWorkspaceSessions({
  spaceEntries,
  panes,
  agents,
  terminals = [],
  focused = null,
  terminalByAddress = null,
  resolveBlockedSnippet = null,
  collapsedSessionChildren = null,
  expandedSessionChildren = null,
  collapsedPaneChildren = null,
  expandedPaneChildren = null,
  childTerminalsDefault = "show",
  collapsedSplits = null,
  activityTracker,
  now,
  explicitTabNames = null,
  locale = DEFAULT_LOCALE,
}) {
  const panesByTab = new Map();
  for (const p of panes) {
    if (!panesByTab.has(p.tab)) panesByTab.set(p.tab, []);
    panesByTab.get(p.tab).push(p);
  }

  const agentByPane = new Map();
  const agentsByTab = new Map();
  for (const a of agents) {
    if (a.pane) agentByPane.set(a.pane, a);
    if (a.tab) {
      if (!agentsByTab.has(a.tab)) agentsByTab.set(a.tab, []);
      agentsByTab.get(a.tab).push(a);
    }
  }
  // Agents that belong to a tab: mapped to it directly or running in one of its panes.
  const tabAgentsFor = (tabId, tabPanes) => {
    const own = agentsByTab.get(tabId) ?? [];
    const extra = tabPanes.map((p) => agentByPane.get(p.pane)).filter((a) => a && !own.includes(a));
    return extra.length > 0 ? [...own, ...extra] : own;
  };
  const labels = {
    terminal: t(locale, "sidebar.terminal.defaultTitle"),
    agent: t(locale, "sidebar.agent.defaultTitle"),
  };

  const sessions = [];

  for (const sp of spaceEntries) {
    for (const tab of sp.tabs ?? []) {
      const tabPanes = panesByTab.get(tab.id) ?? [];
      const projection = projectSession(tab, {
        panes: tabPanes,
        agents: tabAgentsFor(tab.id, tabPanes),
        focused,
        explicitName: explicitTabNames?.get?.(tab.id) ?? null,
        labels,
      });
      const { leadPane, leadAgent, title, genericTitle, status: aggStatus } = projection;
      const tabZoomed = Boolean(tab.zoomed);
      const splitPanes = projection.splits.map((split) => {
        const p = split.pane;
        const cwd = p?.cwd ? normalizePath(p.cwd) : sp.folder ? normalizePath(sp.folder) : null;
        const branch = typeof p?.branch === "string" && p.branch.trim() ? p.branch.trim() : null;
        return {
          kind: "split-pane",
          key: `${tab.id}:${split.paneId ?? split.terminal ?? split.address}`,
          spaceId: sp.id,
          tabId: tab.id,
          paneId: split.paneId,
          terminal: split.terminal,
          address: split.address,
          machine: sp.machine ?? null,
          cwd,
          branch,
          title: split.title,
          status: split.status,
          attention: describeAttentionStatus(split.status, locale),
          program: split.program,
          focused: split.focused,
          movable: p ? p.movable !== false : true,
          zoomed: Boolean(p?.zoomed) || tabZoomed,
          paneZoomed: Boolean(p?.zoomed),
          seq: split.seq,
          isAgent: split.isAgent,
        };
      });
      const splitAgents = splitPanes.filter((entry) => entry.isAgent);

      const leadSeq = leadAgent?.seq ?? splitAgents[0]?.seq ?? 0;
      const doneStamp = sessionStateStamp({ changedAt: tab.changed_at, seq: leadSeq });
      const agentSince =
        typeof leadAgent?.since === "number" && Number.isFinite(leadAgent.since) && leadAgent.since > 0
          ? leadAgent.since
          : null;
      const initialTime = agentSince ?? tab.changed_at ?? tab.settled_at ?? tab.working_since ?? now;
      const lastMeaningfulTime = updateMeaningfulTime(
        activityTracker,
        tab.id,
        aggStatus,
        title,
        initialTime,
        now,
      );
      const tracked = activityTracker.get(tab.id);
      if (tracked) {
        if (aggStatus === "working") {
          tracked.workingSince =
            Number.isFinite(tab.working_since) && tab.working_since > 0
              ? tab.working_since
              : (tracked.workingSince ?? agentSince ?? now);
          tracked.durationMs = null;
        } else if (aggStatus === "done") {
          const endTs =
            Number.isFinite(tab.changed_at) && tab.changed_at > 0 ? tab.changed_at : now;
          const startTs =
            Number.isFinite(tab.working_since) && tab.working_since > 0
              ? tab.working_since
              : tracked.workingSince;
          if (Number.isFinite(startTs) && endTs > startTs && tracked.durationMs == null) {
            tracked.durationMs = endTs - startTs;
          }
          tracked.workingSince = null;
        } else if (aggStatus === "idle") {
          tracked.workingSince = null;
          tracked.durationMs = null;
        }
      }

      const paneCount = Math.max(tab.panes ?? 0, tabPanes.length, splitPanes.length, 1);
      const expandableSplit = splitPanes.length > 1;
      const splitExpanded = expandableSplit && !collapsedSplits?.has(tab.id);
      const spFolderNorm = sp.folder ? normalizePath(sp.folder) : null;
      for (const entry of splitPanes) {
        entry.paneCount = Math.max(paneCount, splitPanes.length);
        entry.folder = entry.cwd || spFolderNorm;
      }
      const sessionFocused =
        Boolean(leadAgent?.focused || leadPane?.focused) ||
        splitPanes.some((entry) => entry.focused) ||
        tabPanes.some((p) => p.focused) ||
        (Boolean(sp.active) && Boolean(tab.active));

      const terminalAddr = leadAgent?.address ?? leadPane?.terminal ?? null;
      const terminalInfo = terminalAddr && terminalByAddress ? terminalByAddress.get(terminalAddr) ?? null : null;
      const attention = describeAttentionStatus(aggStatus, locale);
      const blockedInfo =
        aggStatus === "blocked" && typeof resolveBlockedSnippet === "function"
          ? resolveBlockedSnippet(terminalInfo, {
              address: terminalAddr,
              lastMeaningfulTime,
              leadSeq: leadAgent?.seq ?? splitAgents[0]?.seq ?? 0,
              locale,
            })
          : { kind: null, snippet: null, source: null };

      const rootTerminalAddresses = [
        ...new Set(
          [
            terminalAddr,
            ...splitAgents.map((sa) => sa.address),
            ...tabPanes.map((p) => p.terminal),
          ].filter(Boolean),
        ),
      ];
      const treeCtx = { terminals, panes, agents, focused, resolveBlockedSnippet, locale };
      // An expanded split nests each Child Terminal under the Split Pane that spawned it; a
      // single-pane Session or a folded split lists them all flat under the Session row.
      let sessionRoots = rootTerminalAddresses;
      const shownElsewhere = [];
      if (splitExpanded) {
        const paneRoots = new Set();
        for (const entry of splitPanes) {
          const roots = [...new Set([entry.terminal, entry.address].filter(Boolean))];
          for (const addr of roots) paneRoots.add(addr);
          const tree = buildChildTerminalTree(roots, { ...treeCtx, exclude: rootTerminalAddresses });
          entry.childTerminals = childTerminalsValue(
            tree,
            isChildFoldCollapsed(entry.address, collapsedPaneChildren, expandedPaneChildren, childTerminalsDefault),
          );
          shownElsewhere.push(...tree.list.map((child) => child.address));
        }
        // A root terminal without a Split Pane row of its own keeps its children under the Session.
        sessionRoots = rootTerminalAddresses.filter((addr) => !paneRoots.has(addr));
        shownElsewhere.push(...paneRoots);
      }
      const sessionTree = buildChildTerminalTree(sessionRoots, {
        ...treeCtx,
        exclude: shownElsewhere,
      });
      const childTerminals = childTerminalsValue(
        sessionTree,
        isSessionChildFoldCollapsed(
          { key: tab.id, terminal: terminalAddr, expandableSplit },
          { collapsedSessionChildren, expandedSessionChildren, collapsedPaneChildren, expandedPaneChildren },
          childTerminalsDefault,
        ),
      );

      const tabPaneWithCwd = tabPanes.find((p) => typeof p.cwd === "string" && p.cwd.trim()) ?? null;
      const tabPaneWithBranch = tabPanes.find((p) => typeof p.branch === "string" && p.branch.trim()) ?? null;
      const liveCwd = normalizePath(leadPane?.cwd || tabPaneWithCwd?.cwd || sp.folder || "~");
      for (const entry of splitPanes) {
        if (!entry.cwd) entry.cwd = liveCwd;
        if (!entry.folder) entry.folder = entry.cwd || liveCwd;
      }
      const paneBranch =
        (typeof leadPane?.branch === "string" && leadPane.branch.trim()) ||
        (typeof tabPaneWithBranch?.branch === "string" && tabPaneWithBranch.branch.trim()) ||
        null;
      const spaceBranch = typeof sp.branch === "string" && sp.branch.trim() ? sp.branch.trim() : null;
      const sameAsSpaceFolder = normalizePath(sp.folder || "~") === liveCwd;

      sessions.push({
        kind: "session",
        key: tab.id,
        spaceId: sp.id,
        tabId: tab.id,
        tabIndex: tab.index ?? 0,
        paneId: leadAgent?.pane ?? leadPane?.pane ?? null,
        terminal: terminalAddr,
        agentAddress: leadAgent?.address ?? (splitAgents[0]?.address ?? null),
        isAgent: splitAgents.length > 0,
        program: leadAgent?.program ?? leadPane?.program ?? null,
        title,
        genericTitle,
        cwd: liveCwd,
        folder: liveCwd,
        paneBranch,
        branch: paneBranch ?? (sameAsSpaceFolder ? spaceBranch : null),
        sameAsSpaceFolder,
        spaceBranch,
        status: aggStatus,
        attention,
        blockedKind: blockedInfo.kind ?? null,
        blockedSnippet: blockedInfo.snippet ?? null,
        blockedSnippetSource: blockedInfo.source ?? null,
        childTerminals,
        focused: sessionFocused,
        zoomed: Boolean(tab.zoomed),
        leadPaneZoomed: Boolean(leadPane?.zoomed),
        paneCount,
        splitLabel: paneCount > 1 ? `◫${paneCount}` : null,
        expandableSplit,
        splitExpanded,
        splitPanes,
        splitAgents,
        lastMeaningfulTime,
        doneStamp,
        durationMs: tracked?.durationMs ?? null,
        workingSince: aggStatus === "working" ? (tracked?.workingSince ?? null) : null,
        tabWorkingSince:
          Number.isFinite(tab.working_since) && tab.working_since > 0 ? tab.working_since : null,
        elapsedMs: Math.max(0, now - lastMeaningfulTime),
        relativeAge: formatRelativeAge(locale, Math.max(0, now - lastMeaningfulTime)),
        elapsedLabel: formatDuration(Math.max(0, now - lastMeaningfulTime)),
        leadSeq,
      });
    }
  }

  sessions.sort(
    (a, b) =>
      b.lastMeaningfulTime - a.lastMeaningfulTime ||
      b.leadSeq - a.leadSeq ||
      a.tabIndex - b.tabIndex ||
      a.tabId.localeCompare(b.tabId),
  );

  return sessions;
}

export function collectVisibleAgentOrder(machineSections) {
  const order = [];
  const seen = new Set();

  const pushAddr = (addr) => {
    if (!addr || seen.has(addr)) return;
    seen.add(addr);
    order.push(addr);
  };

  // Visible agent Child Terminals of a Session or Split Pane row, in render order. Paneless
  // (headless) ones are skipped: Herdr's next/previous agent can only land on a pane.
  const pushChildren = (row) => {
    if (row.childTerminals?.folded) return;
    for (const child of row.childTerminals?.list ?? []) {
      if (child.isAgent && child.hasPane) pushAddr(child.address);
    }
  };

  function visitSessions(sessions) {
    for (const session of sessions ?? []) {
      if (session.splitExpanded && session.splitPanes?.length > 0) {
        for (const sp of session.splitPanes) {
          if (sp.isAgent) pushAddr(sp.address);
          pushChildren(sp);
        }
      } else if (session.splitExpanded && session.splitAgents?.length > 0) {
        for (const sa of session.splitAgents) pushAddr(sa.address);
      } else if (session.agentAddress) {
        pushAddr(session.agentAddress);
      }
      pushChildren(session);
    }
  }

  function visitNodes(nodes) {
    for (const node of nodes) {
      if (node.kind === "directory-group") {
        if (!node.collapsed) visitNodes(node.children);
      } else if (node.kind === "workspace") {
        if (node.collapsed) continue;
        if (node.branchGroups?.length > 0) {
          for (const bg of node.branchGroups) {
            if (!bg.collapsed) visitSessions(bg.sessions);
          }
        } else {
          visitSessions(node.sessions);
        }
      }
    }
  }

  for (const machine of machineSections) {
    if (machine.collapsed) continue;
    visitNodes(machine.nodes);
  }

  return order;
}
