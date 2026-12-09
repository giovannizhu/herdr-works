// GPUI-free Arbor sidebar controller / view-model engine.
// Receives an injected host port so all logic is testable with `node --test`.

import {
  abbreviateHome,
  joinSegments,
  normalizePath,
  splitDisplayPath,
} from "./path-tree.js";
import { compareUrgency, isLiveStatus, moreUrgentStatus, normalizeStatus } from "./agent-status.js";
import {
  buildWorkspaceSessions,
  collectVisibleAgentOrder,
  isChildFoldCollapsed,
  isSessionChildFoldCollapsed,
} from "./sessions.js";
import { createGitResolver, gitPlaceKey } from "./git-resolver.js";
import {
  canonicalPathIdentity,
  resolveIdentityAccent,
  isUnresolvedRemoteIdentity,
  resolveRegistryEntryAccent,
} from "./accent.js";
import { createAccentSync } from "./accent-sync.js";
import { CHILD_TERMINAL_FOLD_KEYS, SHARED_KEYS, createArborStorage } from "./storage.js";
import { canonicalWorkspaceKey, createWorkspaceRegistry } from "./registry.js";
import {
  collectLiveWorkspaces,
  createMachineHomes,
  expandMachineFolder,
  listTreeMachines,
  projectArchivedWorkspaces,
  projectWorkspaceTree,
  spaceFolder,
} from "./workspace-projection.js";
import {
  buildInbox,
  createSnippetResolver,
  resolveSessionDoneStamp,
  resolveChildTerminalFocusCommand,
} from "./attention.js";
import {
  buildLaunchCommand,
  buildQuickLaunchMenu,
  buildWorktreeOverlaySpec,
  resolvePlusClickAction,
  resolvePrimaryAgent,
} from "./quick-launch.js";
import { discoverNativeSessions } from "./agent-transcripts.js";
import { expandPathVariants, titlesMatchFuzzy } from "./path-title.js";
import { buildResumeCommand, createSessionHistoryStore, supportsCliResume } from "./session-history.js";
import { projectSession } from "./session-projection.js";
import { sessionStateStamp } from "./session-read.js";
import { createSessionRenameCoordinator, locateLiveTarget, normalizeTitleInput } from "./session-rename.js";
import { buildTodo, resolveTodoSessionKey } from "./session-todo.js";
import { buildPeekOverlaySpec } from "./peek-spec.js";
import { createSessionActions } from "./session-actions.js";
import { PINS_SHARED_KEY, createPinStore, pinRanks } from "./pin-store.js";
import { createHostSidecar } from "./host-sidecar.js";
import { terminalMachine } from "./live-terminal.js";
import { DEFAULT_CANOPY_SETTINGS } from "./canopy-schema.js";
import {
  applyCanopyPreset as applyCanopyPresetPure,
  moveCanopyChipAcrossBars as moveCanopyChipAcrossBarsPure,
  moveCanopyChipToSlot,
  moveCanopyChipToZone,
  placeCanopyChip as placeCanopyChipPure,
  removeCanopyChip as removeCanopyChipPure,
  stepCanopyChip as stepCanopyChipPure,
  toggleCanopyChip as toggleCanopyChipPure,
} from "./canopy-composer.js";
import { applyCanopyLayout } from "./canopy-layout.js";
import {
  buildSwitcherItems,
  buildSwitcherOverlaySpec,
  commonParentFolder,
  displayFolder,
} from "./navigator-model.js";
import { createFolderNavigator } from "./navigator.js";
import { DEFAULT_LOCALE, formatRelativeAge, normalizeLocale, t } from "./i18n.js";
import { buildRailProjection } from "./rail.js";
import {
  DEFAULT_SIDEBAR_WIDTH,
  createSidebarChrome,
  isNarrowSidebarWidth,
  resolveRailWidth,
} from "./sidebar-chrome.js";

export function findLayoutNode(node, id) {
  if (!node) return null;
  if (node.id === id) return node;
  for (const child of node.children ?? []) {
    const found = findLayoutNode(child, id);
    if (found) return found;
  }
  return null;
}

function resolveMachineState(machineName, runtimeMachines, remoteMachines) {
  if (machineName === null) {
    const localRuntime = runtimeMachines.find((m) => m.name === null);
    if (localRuntime?.layout === "loading") return "loading";
    return "connected";
  }
  const remoteInfo = remoteMachines.find((m) => m.name === machineName && !m.temporary);
  if (remoteInfo?.state) return remoteInfo.state;
  const runtimeInfo = runtimeMachines.find((m) => m.name === machineName);
  if (runtimeInfo?.layout === "ready") return "connected";
  if (runtimeInfo?.layout === "loading") return "connecting";
  return "unreachable";
}

export function describeMachineIndicator(state, locale = DEFAULT_LOCALE) {
  if (state === "connected") {
    return { state: "connected", tone: "connected", text: null, spin: false, muted: false };
  }
  if (state === "connecting" || state === "loading") {
    return { state: "connecting", tone: "working", text: t(locale, "sidebar.machine.connecting"), spin: true, muted: false };
  }
  if (state === "needs_login") {
    return { state: "needs_login", tone: "blocked", text: t(locale, "sidebar.machine.needsLogin"), spin: false, muted: false };
  }
  return { state: "unreachable", tone: "offline", text: t(locale, "sidebar.machine.offline"), spin: false, muted: true };
}

const SESSION_TOOLTIP_STATUS_KEYS = Object.freeze({
  blocked: "common.status.blocked",
  working: "common.status.working",
  done: "common.status.done",
  idle: "common.status.idle",
});

export function formatSessionTooltip(session, locale = DEFAULT_LOCALE) {
  if (!session) return "";
  const parts = [session.title || t(locale, "sidebar.session.defaultTitle")];
  const statusKey = SESSION_TOOLTIP_STATUS_KEYS[session.status] ?? "common.status.idle";
  parts.push(t(locale, statusKey));
  if (session.branch) {
    parts.push(`⎇ ${session.branch}`);
  }
  if (Number.isFinite(session.elapsedMs)) {
    const age = formatRelativeAge(locale, session.elapsedMs);
    if (age) parts.push(t(locale, "sidebar.session.activeAge", { age }));
  } else if (session.relativeAge) {
    parts.push(t(locale, "sidebar.session.activeAge", { age: session.relativeAge }));
  } else if (session.elapsedLabel) {
    parts.push(t(locale, "sidebar.session.activeAgoFallback", { elapsed: session.elapsedLabel }));
  }
  return parts.join(" · ");
}

export function createArborController(host = {}, options = {}) {
  const readList = (key) => {
    try {
      const raw = host.readStorage?.(key);
      return Array.isArray(raw) ? raw : null;
    } catch {
      return null;
    }
  };
  const readSet = (key) => new Set(readList(key) ?? []);
  // A fold set stored under its earlier name still loads until the next write moves it.
  const readSetOrLegacy = (key, legacyKey) => new Set(readList(key) ?? readList(legacyKey) ?? []);
  const writeSet = (key, set) => {
    try {
      host.writeStorage?.(key, [...set]);
    } catch {}
  };

  const collapsedGroups = readSet("arbor.collapsedGroups");
  const collapsedMachines = readSet("arbor.collapsedMachines");
  const collapsedWorkspaces = readSet("arbor.collapsedWorkspaces");
  const collapsedBranches = readSet("arbor.collapsedBranches");
  // Session Child Terminal folds, keyed by Session (tab) id.
  const collapsedSessionChildren = readSetOrLegacy(
    CHILD_TERMINAL_FOLD_KEYS.collapsed,
    CHILD_TERMINAL_FOLD_KEYS.legacy.collapsed,
  );
  const expandedSessionChildren = readSetOrLegacy(
    CHILD_TERMINAL_FOLD_KEYS.expanded,
    CHILD_TERMINAL_FOLD_KEYS.legacy.expanded,
  );
  // Split Pane Child Terminal folds, keyed by the pane's terminal address (apart from Sessions').
  const collapsedPaneChildren = readSet(CHILD_TERMINAL_FOLD_KEYS.paneCollapsed);
  const expandedPaneChildren = readSet(CHILD_TERMINAL_FOLD_KEYS.paneExpanded);
  const collapsedSplits = new Set();
  // tabId -> name set by an explicit Arbor rename (wins even when it equals the program name).
  const explicitTabNames = new Map();
  const activityTracker = new Map();
  const gitResolver = createGitResolver(host, options.git);
  const storage = options.storage ?? createArborStorage(host, options.storageOptions);
  const registry = createWorkspaceRegistry(host, storage);
  // The Pin Store (ADR 0011): every sidebar pin read and write goes through it, and the sidebar is
  // the region that persists the pin list into the Workspace registry.
  const pinStore = createPinStore({
    readShared: () => host.shared?.(PINS_SHARED_KEY),
    setShared: (list) => host.setShared?.(PINS_SHARED_KEY, list),
    persist: (list) => registry.persistPins(list),
    canPin: (entry) => entry.kind !== "workspace" || registry.getWorkspace(entry.key)?.lifecycle !== "archived",
  });
  // machine -> $HOME on that host ("" when unknown), looked up once per machine for the
  // machine-free accent identity only (display paths keep their snapshot homes).
  const machineHomes = new Map();
  // The shared identity-home rule (accent.js `accentIdentityHome`): snapshot homes first,
  // then the homes learned here or mirrored by a sibling instance (`herdr-works.arbor.machineHomes`).
  const accentHome = (machine, home, remoteHomes = {}) => machineHomesFor({ home, remoteHomes }).accent(machine);
  // One host sidecar port shared by accent sync, Session History titles, and rename.
  const hostSidecar = createHostSidecar(host);
  const accentSync = createAccentSync(host, {
    registry,
    readOnly: Boolean(options.storageOptions?.readOnly),
    sidecar: hostSidecar,
  });

  function hydrateCollapsedFromRegistry() {
    const fromReg = registry.getCollapsedState();
    for (const key of fromReg.groups) collapsedGroups.add(key);
    for (const id of fromReg.machines) collapsedMachines.add(id);
    for (const key of fromReg.workspaces) collapsedWorkspaces.add(key);
    for (const key of fromReg.branches) collapsedBranches.add(key);
    for (const key of fromReg.childTerminals) {
      collapsedSessionChildren.add(key);
      expandedSessionChildren.delete(key);
    }
  }
  hydrateCollapsedFromRegistry();
  const snippetResolver = createSnippetResolver(host, {
    readOnly: Boolean(options.storageOptions?.readOnly || options.attention?.readOnly),
    ...(options.attention ?? {}),
  });
  const sessionHistory = createSessionHistoryStore(host, storage, {
    readOnly: Boolean(options.storageOptions?.readOnly),
    sidecar: hostSidecar,
  });
  const renameCoordinator = createSessionRenameCoordinator(host, {
    sessionHistory,
    sidecar: hostSidecar,
    discoverNative: (args) => discoverNativeSessions({ ...args, host }),
  });
  // Session right-click menu actions (Peek, split, mark as read, resume command, restart).
  const sessionActions = createSessionActions(host, {
    resolveLiveResumeId: renameCoordinator.resolveLiveResumeId,
    getKnownAgents: (machine) => getKnownAgents(machine),
    getLocale: () => normalizeLocale(registry.getSettings().locale),
    getDismissedDone: () => registry.getDismissedDone(),
    dismissDone: (stamps) => registry.dismissDoneSessions(stamps),
  });
  let lastLiveSpaceIdsByWorkspace = new Map();
  let lastLiveDoneStamps = new Map();
  let lastLiveSessionsByKey = new Map();
  let lastAgentOrderKey = null;
  let lastDockContextJson = null;
  const sidebarChrome = createSidebarChrome(host, options.sidebarChromeState ? { state: options.sidebarChromeState } : {});

  function readLayoutOptions(snapshot = null) {
    const raw = snapshot?.layoutOptions ?? host.layoutOptions?.() ?? null;
    return raw && typeof raw === "object" ? raw : {};
  }

  function readChildTerminalsDefault(snapshot = null) {
    return readLayoutOptions(snapshot).child_terminals === "folded" ? "folded" : "show";
  }

  // Flip one remembered Child Terminal fold; an untouched key follows `childTerminalsDefault`
  // unless the caller passes the fold the row shows (`currentlyCollapsed`).
  function flipChildFold(key, collapsed, expanded, snapshot, currentlyCollapsed = null) {
    const current = currentlyCollapsed ?? isChildFoldCollapsed(key, collapsed, expanded, readChildTerminalsDefault(snapshot));
    if (current) {
      collapsed.delete(key);
      expanded.add(key);
    } else {
      collapsed.add(key);
      expanded.delete(key);
    }
  }

  /** Fold or unfold a Session's own Child Terminals (keyed by Session id). */
  function toggleSessionChildTerminals(sessionKey, snapshot = null, currentlyCollapsed = null) {
    flipChildFold(sessionKey, collapsedSessionChildren, expandedSessionChildren, snapshot, currentlyCollapsed);
    writeSet(CHILD_TERMINAL_FOLD_KEYS.collapsed, collapsedSessionChildren);
    writeSet(CHILD_TERMINAL_FOLD_KEYS.expanded, expandedSessionChildren);
    registry.setUiCollapsed({ childTerminals: collapsedSessionChildren });
  }

  /** Fold or unfold one Split Pane's Child Terminals (keyed by the pane's terminal address). */
  function togglePaneChildTerminals(paneAddress, snapshot = null) {
    if (!paneAddress) return;
    flipChildFold(paneAddress, collapsedPaneChildren, expandedPaneChildren, snapshot);
    writeSet(CHILD_TERMINAL_FOLD_KEYS.paneCollapsed, collapsedPaneChildren);
    writeSet(CHILD_TERMINAL_FOLD_KEYS.paneExpanded, expandedPaneChildren);
  }

  /** Fold or unfold the Child Terminals of `row`, a Session or Split Pane row (its `⌄N` toggle). */
  function toggleChildTerminals(row, snapshot = null) {
    if (row?.kind === "split-pane" || row?.kind === "split-agent") togglePaneChildTerminals(row.address, snapshot);
    else if (row?.key) {
      const folds = { collapsedSessionChildren, expandedSessionChildren, collapsedPaneChildren, expandedPaneChildren };
      toggleSessionChildTerminals(row.key, snapshot, isSessionChildFoldCollapsed(row, folds, readChildTerminalsDefault(snapshot)));
    }
  }

  /** Drop Split Pane fold keys whose terminal is gone (unless its machine has not loaded yet). */
  function pruneStalePaneFolds(liveTerminals, onUnloadedMachine) {
    for (const [key, set] of [
      [CHILD_TERMINAL_FOLD_KEYS.paneCollapsed, collapsedPaneChildren],
      [CHILD_TERMINAL_FOLD_KEYS.paneExpanded, expandedPaneChildren],
    ]) {
      let changed = false;
      for (const addr of set) {
        if (liveTerminals.has(addr) || onUnloadedMachine(addr)) continue;
        set.delete(addr);
        changed = true;
      }
      if (changed) writeSet(key, set);
    }
  }

  function pruneActivityTracker(activeTabIds, now) {
    const maxAgeMs = 30 * 86400000;
    for (const [tabId, entry] of activityTracker.entries()) {
      if (!activeTabIds.has(tabId) && now - entry.lastMeaningfulTime > maxAgeMs) {
        activityTracker.delete(tabId);
      }
    }
  }

  // One space's Session rows; Session state (activity, collapsed splits, renames) stays here.
  function buildSpaceSessions(space, panes, ctx) {
    return buildWorkspaceSessions({
      spaceEntries: [space],
      panes,
      agents: ctx.agents,
      terminals: ctx.terminals,
      focused: ctx.focused,
      terminalByAddress: ctx.terminalByAddress,
      resolveBlockedSnippet: (term, meta) => snippetResolver.resolve(term, meta),
      collapsedSessionChildren,
      expandedSessionChildren,
      collapsedPaneChildren,
      expandedPaneChildren,
      childTerminalsDefault: ctx.childTerminalsDefault ?? "show",
      collapsedSplits,
      activityTracker,
      now: ctx.now,
      explicitTabNames,
      locale: ctx.locale ?? DEFAULT_LOCALE,
    });
  }

  function machineHomesFor(snapshot = {}) {
    return createMachineHomes({
      home: snapshot?.home ?? "",
      remoteHomes: snapshot?.remoteHomes ?? {},
      localFallback: host.home?.() ?? "",
      learnedHomes: machineHomes,
      sharedHomes: host.shared?.(SHARED_KEYS.MACHINE_HOMES),
    });
  }

  function project(snapshot = {}) {
    const {
      spaces = [],
      panes = [],
      agents = [],
      terminals = [],
      focused = null,
      machines: runtimeMachines = [],
      remoteMachines = [],
      layout = null,
      window: win = null,
      now = Date.now(),
    } = snapshot;

    const terminalByAddress = new Map();
    for (const term of terminals) {
      if (term?.address) terminalByAddress.set(term.address, term);
    }
    snippetResolver.observeTerminals(terminals);

    const sidebarPx = findLayoutNode(layout, "sidebar")?.size?.px ?? DEFAULT_SIDEBAR_WIDTH;
    const narrow = isNarrowSidebarWidth(sidebarPx);
    const railWidth = resolveRailWidth(win);

    const activeTabIds = new Set();
    for (const sp of spaces) {
      for (const t of sp.tabs ?? []) activeTabIds.add(t.id);
    }
    pruneActivityTracker(activeTabIds, now);

    const currentPins = pinStore.read();
    const pinnedWorkspaceKeys = new Set(
      currentPins.filter((p) => p.kind === "workspace").map((p) => p.key),
    );
    const pinnedSessionKeys = new Set(
      currentPins.filter((p) => p.kind === "session").map((p) => p.key),
    );
    const ranks = pinRanks(currentPins);

    const locale = normalizeLocale(registry.getSettings().locale);
    const childTerminalsDefault = readChildTerminalsDefault(snapshot);

    const homes = machineHomesFor(snapshot);
    const sessionBuildCtx = { agents, terminals, focused, terminalByAddress, now, locale, childTerminalsDefault };
    // Live Workspace buckets across all machines (per-Session Git affiliation), reconciled with the registry.
    const { bucketsByKey, spaceIdsByKey } = collectLiveWorkspaces({
      spaces,
      panes,
      homes,
      gitInfo: (machine, folder) => gitResolver.get(machine, folder),
      buildSessions: (space) => buildSpaceSessions(space, panes, sessionBuildCtx),
      registryEntries: registry.getEntries(),
      pinnedSessionKeys,
    });
    lastLiveSpaceIdsByWorkspace = spaceIdsByKey;

    const activeRegistryKeys = registry.reconcileLive([...bucketsByKey.values()], { now });
    const currentSettings = registry.getSettings();
    const registryEntries = registry.getEntries();
    const machineIds = listTreeMachines({
      spaces,
      runtimeMachines,
      remoteMachines,
      registryEntries,
      showDormantWorkspaces: currentSettings.showDormantWorkspaces,
    });
    const showMachineHeaders = machineIds.length > 1;
    const tree = projectWorkspaceTree({
      bucketsByKey,
      activeKeys: activeRegistryKeys,
      registryEntries,
      machineIds,
      homes,
      showDormantWorkspaces: currentSettings.showDormantWorkspaces,
      collapsed: {
        groups: collapsedGroups,
        machines: collapsedMachines,
        workspaces: collapsedWorkspaces,
        branches: collapsedBranches,
      },
      pins: { ranks, workspaceKeys: pinnedWorkspaceKeys },
      workspaceColors: registry.getWorkspaceColors(),
      reveal,
      now,
    });
    const { workspaceCount, dormantCount, sessionCount, blockedCount } = tree.counts;
    const allActiveWorkspaces = tree.activeWorkspaces;

    const railMachines = [];
    const machineSections = tree.machines.map((m) => {
      const state = resolveMachineState(m.id, runtimeMachines, remoteMachines);
      railMachines.push({
        id: m.id,
        state,
        activeWorkspaces: m.activeWorkspaces,
        dormantWorkspaces: m.dormantWorkspaces,
      });
      return {
        id: m.id,
        label: m.id ?? t(locale, "common.host.local"),
        isLocal: m.id === null,
        state,
        indicator: describeMachineIndicator(state, locale),
        loginCommand: state === "needs_login" && m.id ? `hc machine login ${m.id}` : null,
        collapsed: m.collapsed,
        totalWorkspaces: m.workspaces.length,
        nodes: m.nodes,
      };
    });

    accentSync.setConnectedMachines(
      machineSections.filter((m) => m.state === "connected").map((m) => m.id),
    );

    const archivedWorkspaces = projectArchivedWorkspaces(registry.getArchivedWorkspaces(), homes);

    const liveDoneStamps = new Map();
    // Done and blocked Sessions: a mark-as-read stamp survives pruning while either is live.
    const liveReadStamps = new Map();
    const liveSessionsByKey = new Map();
    for (const ws of allActiveWorkspaces) {
      const wsAllSessions =
        ws.branchGroups?.length > 0
          ? ws.branchGroups.flatMap((bg) => bg.sessions ?? [])
          : (ws.sessions ?? []);
      for (const s of wsAllSessions) {
        const sessionKey = resolveTodoSessionKey(s);
        if (sessionKey) liveSessionsByKey.set(sessionKey, s);
        if (s.status === "done") {
          liveDoneStamps.set(s.key, resolveSessionDoneStamp(s));
        }
        if (s.status === "done" || s.status === "blocked") {
          liveReadStamps.set(s.key, resolveSessionDoneStamp(s));
        }
      }
    }
    lastLiveDoneStamps = liveDoneStamps;
    lastLiveSessionsByKey = liveSessionsByKey;

    const localRuntime = runtimeMachines.find((m) => m && m.name === null);
    const localLoading = localRuntime?.layout === "loading";
    const readyRemoteMachines = new Set(
      runtimeMachines
        .filter((m) => m && typeof m.name === "string" && m.name && m.layout === "ready")
        .map((m) => m.name),
    );
    const unreadyRemoteMachines = new Set(
      runtimeMachines
        .filter((m) => m && typeof m.name === "string" && m.name && m.layout !== "ready")
        .map((m) => m.name),
    );
    for (const m of remoteMachines) {
      if (m?.name && !m.temporary && !readyRemoteMachines.has(m.name)) {
        unreadyRemoteMachines.add(m.name);
      }
    }

    // A key (Session key or terminal address) whose machine has not loaded yet may still be live.
    const onUnloadedMachine = (key) => {
      const machinePrefix = terminalMachine(key);
      if (machinePrefix) {
        if (unreadyRemoteMachines.has(machinePrefix)) return true;
        if (runtimeMachines.length > 0 && !readyRemoteMachines.has(machinePrefix)) return true;
        return false;
      }
      return localLoading;
    };
    registry.pruneDismissedDone(liveReadStamps, { shouldPreserve: onUnloadedMachine });
    registry.reconcileTodo(liveSessionsByKey, { shouldPreserve: onUnloadedMachine });
    // No terminals at all is a cold-start snapshot, not "every pane closed": prune nothing then.
    if (terminals.length > 0) pruneStalePaneFolds(terminalByAddress, onUnloadedMachine);

    const inbox = buildInbox(allActiveWorkspaces, {
      showInbox: currentSettings.showInbox,
      dismissedDone: registry.getDismissedDone(),
      locale,
    });
    const todo = buildTodo(allActiveWorkspaces, {
      todoMap: registry.getTodo(),
      locale,
    });
    sessionHistory.recordLiveSessions({
      workspaces: allActiveWorkspaces,
      terminals,
      now,
    });
    const agentOrder = collectVisibleAgentOrder(machineSections);
    const rail = buildRailProjection({ window: win, inbox, todo, machines: railMachines, showMachineHeaders, locale });

    return {
      locale,
      narrow,
      railWidth,
      sidebarPx,
      showMachineHeaders,
      machines: machineSections,
      inbox,
      todo,
      agentOrder,
      workspaceCount,
      dormantCount,
      sessionCount,
      blockedCount,
      doneCount: inbox.doneCount,
      rail,
      settings: currentSettings,
      pins: currentPins,
      dockContext: tree.dockContext,
      archivedWorkspaces,
    };
  }

  function sync(snapshot = {}) {
    syncSidebarMode(snapshot);
    const vm = project(snapshot);
    registry.publishCanopyIfNeeded?.();
    const orderKey = JSON.stringify(vm.agentOrder);
    if (orderKey !== lastAgentOrderKey) {
      lastAgentOrderKey = orderKey;
      host.setAgentOrder?.(vm.agentOrder);
    }
    const dockContextJson = JSON.stringify(vm.dockContext);
    if (dockContextJson !== lastDockContextJson) {
      lastDockContextJson = dockContextJson;
      host.setShared?.(SHARED_KEYS.DOCK_CONTEXT, vm.dockContext);
    }
    return vm;
  }

  function focusSession(session) {
    if (!session) return;
    if (session.paneId) {
      host.run?.("pane.focus", { pane: session.paneId });
      return;
    }
    if (session.address || session.terminal) {
      host.run?.("pane.focus", { terminal: session.address ?? session.terminal });
      return;
    }
    if (session.tabId) {
      host.run?.("tab.select", { id: session.tabId });
      return;
    }
    if (session.spaceId) {
      host.run?.("space.select", { id: session.spaceId });
    }
  }

  function closeSession(session) {
    const id = session?.tabId ?? session?.key ?? null;
    if (!id) return false;
    host.run?.("tab.close", { id });
    return true;
  }

  /**
   * Rename a live Session (`tab.rename`) or Split Pane (`session.kind === "split-pane" | "split-agent"`,
   * `pane.rename`) on its machine; "" restores automatic titles (ADR 0007).
   */
  function renameSession({ session, title, snapshot = {}, now = null } = {}) {
    if (session && session.kind !== "split-agent" && session.kind !== "split-pane") {
      const tabId = locateLiveTarget(snapshot, session).tabId;
      const clean = normalizeTitleInput(title);
      if (tabId && clean) explicitTabNames.set(tabId, clean);
      else if (tabId) explicitTabNames.delete(tabId);
    }
    return renameCoordinator.renameLive({ session, title, snapshot, now: now ?? snapshot.now ?? Date.now() });
  }

  /** Rename a Session History entry of `workspace` on the Workspace's machine. */
  function renameHistoryEntry({ workspace = null, machine = undefined, entry, title, now = Date.now() } = {}) {
    const target = machine !== undefined ? machine : (workspace?.machine ?? null);
    return renameCoordinator.renameHistory({ machine: target, entry, title, now });
  }

  function closeSplitPane(splitPane) {
    const pane = splitPane?.paneId ?? splitPane?.pane ?? null;
    if (!pane) return false;
    host.run?.("pane.close", { pane });
    return true;
  }

  /**
   * End a Child Terminal (its sidebar row's close) with `terminal.kill`, which applies Herdr's
   * parent-lifetime rules to its own children. Like `pane.focus` / `pane.close`, the address goes
   * through as-is: Herdr already prefixes remote ids with their machine (`vps/t7`).
   */
  function endChildTerminal(childTerminal) {
    const terminal = childTerminal?.address ?? childTerminal?.terminal ?? null;
    if (!terminal) return false;
    host.run?.("terminal.kill", { terminal });
    return true;
  }

  /**
   * Detach a Split Pane into its own Session (the row's detach button). The view's Drag Runtime
   * (`options.runtime`) runs the drop; without one there is nothing to run it.
   */
  async function detachSplitPane(splitPane, options = {}) {
    if (!splitPane || typeof splitPane !== "object") return { outcome: "cancelled" };
    const rawPaneCount = Number(splitPane.paneCount);
    if (Number.isFinite(rawPaneCount) && rawPaneCount <= 1) {
      return { outcome: "cancelled" };
    }
    const runtime = options.runtime ?? null;
    if (typeof runtime?.drop !== "function") return { outcome: "cancelled", reason: "no-drag-runtime" };
    const item = {
      ...splitPane,
      kind: "split-pane",
      paneId: splitPane.paneId ?? splitPane.pane ?? null,
      terminal: splitPane.terminal ?? splitPane.address ?? null,
      paneCount: Number.isFinite(rawPaneCount) ? rawPaneCount : 2,
    };
    return runtime.drop({ item }, "detach-sidebar", {
      preFocus: options.preFocus ?? null,
      sleep: options.sleep ?? null,
    });
  }

  function focusInboxItem(item) {
    focusSession(item);
  }

  function dismissInboxDone(items = null) {
    const stamps = {};
    if (Array.isArray(items)) {
      for (const item of items) {
        const key = item?.sessionKey ?? item?.key;
        if (!key) continue;
        stamps[key] = resolveSessionDoneStamp(item);
      }
    } else {
      for (const [key, stamp] of lastLiveDoneStamps.entries()) {
        stamps[key] = stamp;
      }
    }
    const keys = Object.keys(stamps);
    if (keys.length === 0) return 0;
    registry.dismissDoneSessions(stamps);
    return keys.length;
  }

  function parseTodoOpts(optsOrSnap) {
    if (!optsOrSnap || typeof optsOrSnap !== "object") return { snapshot: null, now: Date.now() };
    if (Array.isArray(optsOrSnap.spaces)) {
      return { snapshot: optsOrSnap, now: optsOrSnap.now ?? Date.now() };
    }
    return {
      snapshot: optsOrSnap.snapshot ?? null,
      now: optsOrSnap.now ?? optsOrSnap.snapshot?.now ?? Date.now(),
    };
  }

  function resolveTodoTargetSession(target, snapshot = null) {
    const key = resolveTodoSessionKey(target);
    if (!key) return null;
    if (lastLiveSessionsByKey.has(key)) return lastLiveSessionsByKey.get(key);
    if (snapshot && Array.isArray(snapshot.spaces)) {
      for (const sp of snapshot.spaces) {
        const tab = (sp?.tabs ?? []).find((tb) => tb?.id === key);
        if (!tab) continue;
        const proj = projectSession(tab, {
          panes: snapshot.panes ?? [],
          agents: snapshot.agents ?? [],
          focused: snapshot.focused ?? null,
        });
        const leadSeq = proj.leadAgent?.seq ?? proj.splits.find((s) => s.isAgent)?.seq ?? 0;
        const wsTs = Number.isFinite(tab.working_since) && tab.working_since > 0 ? tab.working_since : null;
        return {
          tabId: key,
          key,
          status: proj.status,
          doneStamp: sessionStateStamp({ changedAt: tab.changed_at, seq: leadSeq }),
          tabWorkingSince: wsTs,
          workingSince: wsTs,
          isAgent: proj.splits.some((s) => s.isAgent),
        };
      }
    }
    return target && typeof target === "object" ? target : null;
  }

  function isInTodo(target) {
    return registry.hasTodo(target);
  }

  function addToTodo(target, optsOrSnap = {}) {
    const { snapshot, now } = parseTodoOpts(optsOrSnap);
    const session = resolveTodoTargetSession(target, snapshot);
    return registry.addTodo(target, { now, session });
  }

  function removeFromTodo(target) {
    return registry.removeTodo(target);
  }

  function toggleTodo(target, optsOrSnap = {}) {
    if (registry.hasTodo(target)) {
      registry.removeTodo(target);
      return false;
    }
    const { snapshot, now } = parseTodoOpts(optsOrSnap);
    const session = resolveTodoTargetSession(target, snapshot);
    return registry.toggleTodo(target, { now, session });
  }

  function focusChildTerminal(childTerminal, snapshot = null) {
    const command = resolveChildTerminalFocusCommand(childTerminal);
    if (!command) return;
    if (command.cmd === "open-peek-window") {
      const vp = snapshot?.viewportLogical ?? null;
      const spec = buildPeekOverlaySpec(
        {
          ...command.args,
          blockedMessage: childTerminal?.blockedSnippet ?? childTerminal?.blockedMessage ?? null,
          workspaceKey: childTerminal?.workspaceKey ?? null,
          workspaceName: childTerminal?.workspaceName ?? null,
          accentKey: childTerminal?.accentKey ?? null,
          branch: childTerminal?.branch ?? null,
          machine: childTerminal?.machine ?? null,
          spaceId: childTerminal?.spaceId ?? null,
          tabId: childTerminal?.tabId ?? null,
          paneId: childTerminal?.paneId ?? null,
        },
        vp,
      );
      if (spec) host.openOverlay?.(spec);
      return;
    }
    host.run?.(command.cmd, command.args);
  }

  function focusWorkspace(workspace) {
    if (!workspace || workspace.dormant || workspace.lifecycle === "dormant") return;
    const candidates =
      workspace.branchGroups?.length > 0
        ? workspace.branchGroups.flatMap((bg) => bg.sessions ?? [])
        : (workspace.sessions ?? []);
    if (candidates.length > 0) {
      const topSession = [...candidates].sort(
        (a, b) =>
          (b.lastMeaningfulTime ?? 0) - (a.lastMeaningfulTime ?? 0) ||
          (b.leadSeq ?? 0) - (a.leadSeq ?? 0),
      )[0];
      focusSession(topSession);
      return;
    }
    if (workspace.primarySpaceId) {
      host.run?.("space.select", { id: workspace.primarySpaceId });
    }
  }

  function openWorkspace(workspace) {
    if (!workspace?.folder) return;
    registry.registerFolder({
      machine: workspace.machine ?? null,
      folder: workspace.folder,
      name: workspace.name ?? null,
    });
    host.run?.("space.new", {
      folder: workspace.folder,
      machine: workspace.machine ?? "",
    });
  }

  function openSearch() {
    return openNavigator({ mode: "switcher" });
  }

  // Folder Navigator start folder for a Machine header `+`: common parent of its tracked Workspaces, else `~`.
  function resolveNavigatorStartPath(machine = null, snapshot = {}) {
    const machineId = machine ?? null;
    const home = machineId === null ? (snapshot.home ?? host.home?.() ?? "") : getMachineHome(machineId);
    const folders = registry
      .getEntries()
      .filter((e) => (e.machine ?? null) === machineId && e.lifecycle !== "archived")
      .map((e) => e.folder);
    return commonParentFolder(folders, home);
  }

  /** Open the two-mode dialog: `{ mode: "switcher" | "navigator", machine, path, snapshot }`. */
  function openNavigator({ mode = "navigator", machine = null, path = null, query = "", snapshot = null } = {}) {
    const machineId = machine ?? null;
    let startPath = typeof path === "string" && path ? path : null;
    if (mode === "navigator" && !startPath) startPath = resolveNavigatorStartPath(machineId, snapshot ?? {});
    if (startPath && startPath.startsWith("/")) {
      const home = machineId === null ? (snapshot?.home ?? host.home?.() ?? "") : getMachineHome(machineId);
      startPath = displayFolder(startPath, home);
    }
    const spec = buildSwitcherOverlaySpec({ mode, machine: machineId, path: startPath, query });
    return host.openOverlay?.(spec) ?? null;
  }

  // Active / Dormant badges for Folder Navigator rows, keyed by absolute folder.
  function trackedFolders(machine = null) {
    const machineId = machine ?? null;
    const tracked = new Map();
    for (const e of registry.getEntries()) {
      if ((e.machine ?? null) !== machineId) continue;
      if (e.lifecycle === "active" || e.lifecycle === "dormant") tracked.set(normalizePath(e.folder), e.lifecycle);
    }
    const ctx = host.shared?.(SHARED_KEYS.DOCK_CONTEXT);
    for (const ws of Array.isArray(ctx?.workspaces) ? ctx.workspaces : []) {
      if ((ws.machine ?? null) === machineId && !ws.dormant && ws.folder) tracked.set(normalizePath(ws.folder), "active");
    }
    return tracked;
  }

  async function resolveLandingAgent(machine) {
    const defaultAgent = registry.getSettings().defaultAgent;
    const cached = resolvePrimaryAgent(getKnownAgents(machine), defaultAgent);
    if (cached) return cached;
    return resolvePrimaryAgent(await refreshKnownAgents(machine), defaultAgent);
  }

  // Landing actions never touch running terminals: they focus, or open a new tab/space via `folder`.
  async function landFolder({ machine = null, folder, name = null, kind = "workspace", workspaceKey = null }, action, snapshot) {
    if (!folder) return null;
    const target = {
      kind,
      workspaceKey: workspaceKey ?? canonicalWorkspaceKey(machine, folder),
      name: name ?? splitDisplayPath(folder).basename,
      folder,
      machine: machine ?? null,
    };
    if (action === "sidebar") {
      registry.registerFolder({ machine: target.machine, folder, name: target.name });
      return { action: "sidebar", workspaceKey: target.workspaceKey };
    }
    if (action === "agent") {
      const agent = await resolveLandingAgent(target.machine);
      if (agent) {
        const command = launchInTarget({ target, mode: "agent", agent, snapshot });
        return { action: "agent", agent: agent.key ?? null, command };
      }
      const command = launchInTarget({ target, mode: "terminal", snapshot });
      return { action: "terminal", fallback: true, command };
    }
    const command = launchInTarget({ target, mode: "terminal", snapshot });
    return { action: "terminal", command };
  }

  async function landSwitcherItem(item, action, snapshot) {
    if (!item) return null;
    const folderTarget = {
      machine: item.machine ?? null,
      folder: item.folder,
      name: item.kind === "workspace" ? item.label : item.workspaceName,
      kind: item.kind === "branch-group" ? "branch-group" : "workspace",
      workspaceKey: item.workspaceKey ?? null,
    };
    if (item.kind === "workspace" && item.dormant && action === "sidebar") {
      // Spec: Cmd/Ctrl+Enter on a Dormant Workspace is Focus/Reveal in the sidebar.
      const entry = registry.registerFolder({ machine: folderTarget.machine, folder: item.folder, name: folderTarget.name });
      if (!entry) return null;
      requestReveal(entry.key);
      return { action: "reveal", workspaceKey: entry.key };
    }
    if (item.kind === "workspace" && item.dormant) return landFolder(folderTarget, action, snapshot);
    if (action === "terminal") return landFolder(folderTarget, "terminal", snapshot);
    if (!item.focus) return null;
    focusSession(item.focus);
    return { action: "focus", item: item.id };
  }

  // ---- Reveal (Quick Switcher Cmd/Ctrl+Enter on a Dormant Workspace) ----------------------
  // The dialog is its own overlay instance, so the request travels through shared state and
  // the sidebar view consumes it (deferred, outside render) with takeReveal().
  const REVEAL_HIGHLIGHT_MS = 2500;
  const reveal = { key: null, until: 0, lastAt: 0 };

  function requestReveal(workspaceKey) {
    host.setShared?.(SHARED_KEYS.REVEAL, { workspaceKey, at: Date.now() });
  }

  function pendingReveal() {
    const req = host.shared?.(SHARED_KEYS.REVEAL);
    return req && typeof req.workspaceKey === "string" && Number(req.at) > reveal.lastAt ? req : null;
  }

  function hasPendingReveal() {
    return Boolean(pendingReveal());
  }

  /**
   * Consume a pending reveal: expand the Workspace's machine and Directory Groups, keep it
   * listed even when Dormant Workspaces are hidden, highlight it briefly, and expand a
   * collapsed Narrow Rail. Returns `{ workspaceKey, expandedRail }`, or null.
   */
  function takeReveal(snapshot = {}, now = Date.now()) {
    const req = pendingReveal();
    if (!req) return null;
    reveal.lastAt = Number(req.at);
    const entry = registry.getWorkspace(req.workspaceKey);
    if (!entry) return null;
    const machine = entry.machine ?? null;
    if (collapsedMachines.delete(machine)) {
      writeSet("arbor.collapsedMachines", collapsedMachines);
      registry.setUiCollapsed({ machines: collapsedMachines });
    }
    const machineHome = machine === null ? (snapshot.home ?? "") : (snapshot.remoteHomes?.[machine] ?? "");
    const dir = joinSegments(splitDisplayPath(abbreviateHome(entry.folder, machineHome)).parentSegments);
    const prefix = `${machine ?? "local"}:`;
    let groupsChanged = false;
    for (const groupKey of [...collapsedGroups]) {
      if (!groupKey.startsWith(prefix)) continue;
      const groupPath = groupKey.slice(prefix.length);
      const above = dir === groupPath || dir.startsWith(groupPath.endsWith("/") ? groupPath : `${groupPath}/`);
      if (above && collapsedGroups.delete(groupKey)) groupsChanged = true;
    }
    if (groupsChanged) {
      writeSet("arbor.collapsedGroups", collapsedGroups);
      registry.setUiCollapsed({ groups: collapsedGroups });
    }
    reveal.key = entry.key;
    reveal.until = now + REVEAL_HIGHLIGHT_MS;
    const sidebarNode = findLayoutNode(snapshot.layout, "sidebar");
    const sidebarPx = sidebarNode?.size?.px ?? null;
    const expandedRail =
      Boolean(sidebarNode?.hidden) || isNarrowSidebarWidth(sidebarPx);
    if (expandedRail) toggleSidebar(snapshot);
    return { workspaceKey: entry.key, expandedRail };
  }

  /**
   * Build the GPUI-free dialog session behind Quick Switcher / Folder Navigator.
   * `getSnapshot()` returns a fresh live snapshot (spaces/panes/home/machines) at landing time.
   */
  function createNavigator({ mode = "switcher", machine = null, path = null, query = "", remoteMachines = [], getSnapshot = null } = {}) {
    const snap = () => (typeof getSnapshot === "function" ? getSnapshot() ?? {} : {});
    return createFolderNavigator(
      {
        exec: (cmd, args, opts) => host.exec(cmd, args, opts),
        hc: (args) => host.hc?.(args),
        pickFolder: (opts) => host.pickFolder?.(opts),
        localHome: () => snap().home ?? host.home?.() ?? "",
        getMachineHome,
        learnMachineHome,
        runtimeMachines: () => snap().machines ?? [],
        trackedFolders,
        switcherItems: () =>
          buildSwitcherItems({
            dockContext: host.shared?.(SHARED_KEYS.DOCK_CONTEXT) ?? project(snap()).dockContext,
            pins: pinStore.read(),
          }),
        landFolder: (target, action) => landFolder(target, action, snap()),
        landItem: (item, action) => landSwitcherItem(item, action, snap()),
      },
      { mode, machine, path, query, remoteMachines },
    );
  }

  // Remote $HOME comes from the per-machine cache filled after Git probes and is
  // mirrored into `herdr-works.arbor.machineHomes` so overlay instances (the dialog) can read it.
  function getMachineHome(machine) {
    return machineHomesFor().learned(machine);
  }

  function learnMachineHome(machine, home) {
    if (!machine || typeof home !== "string" || !home.startsWith("/")) return;
    machineHomes.set(machine, home);
    const prev = host.shared?.(SHARED_KEYS.MACHINE_HOMES);
    const map = prev && typeof prev === "object" ? prev : {};
    if (map[machine] === home) return;
    host.setShared?.(SHARED_KEYS.MACHINE_HOMES, { ...map, [machine]: home });
  }

  const inFlightHistoryByWorkspace = new Map();

  function parseWorkspaceKey(key) {
    if (typeof key !== "string" || !key) return { machine: null, folder: "" };
    const idx = key.indexOf(":");
    if (idx <= 0) return { machine: null, folder: normalizePath(key) };
    const prefix = key.slice(0, idx);
    const folder = normalizePath(key.slice(idx + 1));
    return { machine: prefix === "local" ? null : prefix, folder };
  }

  function resolveTabCwd(sp, tab, panes, machineHome = "") {
    const tabPanes = panes.filter((p) => p.tab === tab.id && typeof p.cwd === "string" && p.cwd.trim());
    const preferred =
      tabPanes.find((p) => p.focused) ??
      tabPanes.find((p) => p.terminal) ??
      tabPanes[0] ??
      null;
    return expandMachineFolder(preferred?.cwd || sp.folder || "~", machineHome) || "~";
  }

  function readWorkspaceContext(workspaceKey, snapshot = null) {
    const entry = registry.getWorkspace(workspaceKey);
    const dockCtx = host.shared?.(SHARED_KEYS.DOCK_CONTEXT);
    const dockWs =
      dockCtx && Array.isArray(dockCtx.workspaces)
        ? dockCtx.workspaces.find((w) => w?.key === workspaceKey) ?? null
        : null;
    const parsedKey = parseWorkspaceKey(workspaceKey);
    const machine = entry?.machine ?? dockWs?.machine ?? parsedKey.machine ?? null;
    const folder = entry?.folder || dockWs?.folder || parsedKey.folder || "";
    const machineHome =
      machine === null
        ? (snapshot?.home ?? "")
        : (snapshot?.remoteHomes?.[machine] ?? "");
    return { entry, dockCtx, dockWs, machine, folder, machineHome };
  }

  function resolveOpenWorkspaceTargets(
    workspaceKey,
    snapshot = null,
    explicitSpaceIds = null,
    workspaceCtx = null,
  ) {
    const foundSpaces = new Set();
    const sharedSpaceIds = new Set();
    const workspaceTabIdsBySpace = new Map();
    const matchedTabIds = new Set();

    const {
      entry,
      dockCtx,
      dockWs,
      machine: targetMachine,
      folder: targetFolder,
      machineHome,
    } = workspaceCtx ?? readWorkspaceContext(workspaceKey, snapshot);
    const normHome = normalizePath(machineHome);

    const targetGitProbe = targetFolder ? gitResolver.get(targetMachine, targetFolder) : undefined;
    const isTargetGit =
      targetGitProbe?.isGit === false
        ? false
        : Boolean(
            targetGitProbe?.isGit ||
              entry?.isGit ||
              dockWs?.isGit ||
              (entry?.worktrees?.length ?? 0) > 0,
          );

    const exactOwnFolders = new Set();
    if (targetFolder) {
      for (const v of expandPathVariants(expandMachineFolder(targetFolder, machineHome))) {
        exactOwnFolders.add(v);
      }
    }
    for (const wt of entry?.worktrees ?? []) {
      for (const v of expandPathVariants(expandMachineFolder(wt, machineHome))) {
        exactOwnFolders.add(v);
      }
    }

    const otherRegisteredFolders = new Set();
    const registerOtherFolder = (rawFolder) => {
      if (!rawFolder) return;
      for (const v of expandPathVariants(expandMachineFolder(rawFolder, machineHome))) {
        if (!exactOwnFolders.has(v)) {
          otherRegisteredFolders.add(v);
        }
      }
    };
    for (const other of registry.getEntries()) {
      if (!other || other.key === workspaceKey) continue;
      if ((other.machine ?? null) !== targetMachine) continue;
      if (other.lifecycle === "archived") continue;
      registerOtherFolder(other.folder);
      for (const wt of other.worktrees ?? []) registerOtherFolder(wt);
    }
    if (dockCtx && Array.isArray(dockCtx.workspaces)) {
      for (const other of dockCtx.workspaces) {
        if (!other || other.key === workspaceKey) continue;
        if ((other.machine ?? null) !== targetMachine) continue;
        registerOtherFolder(other.folder);
      }
    }

    const dockTabOwner = new Map();
    if (dockCtx && Array.isArray(dockCtx.sessions)) {
      for (const s of dockCtx.sessions) {
        if (s?.tabId && s?.workspaceKey) {
          dockTabOwner.set(s.tabId, s.workspaceKey);
        }
      }
    }

    const explicitSpaceIdSet = new Set(
      Array.isArray(explicitSpaceIds) ? explicitSpaceIds.filter(Boolean) : [],
    );

    function folderMatchesTargetFallback(candidateFolder) {
      if (!candidateFolder || exactOwnFolders.size === 0) return false;
      const variants = expandPathVariants(expandMachineFolder(candidateFolder, machineHome));
      for (const variant of variants) {
        if (exactOwnFolders.has(variant)) return true;
      }
      if (!isTargetGit) return false;
      for (const variant of variants) {
        for (const known of exactOwnFolders) {
          if (!known || known === "/" || known === "~" || (normHome && known === normHome)) continue;
          if (!variant.startsWith(`${known}/`)) continue;
          let shadowedByDeeperWorkspace = false;
          for (const other of otherRegisteredFolders) {
            if (!other.startsWith(`${known}/`)) continue;
            if (variant === other || variant.startsWith(`${other}/`)) {
              shadowedByDeeperWorkspace = true;
              break;
            }
          }
          if (!shadowedByDeeperWorkspace) return true;
        }
      }
      return false;
    }

    function doesFolderBelongToTarget(candidateFolder) {
      if (!candidateFolder) return false;
      const expanded = expandMachineFolder(candidateFolder, machineHome);
      const gitInfo = gitResolver.get(targetMachine, expanded);
      if (gitInfo !== undefined) {
        const ownerFolder = gitInfo.isGit ? gitInfo.mainRoot : expanded;
        return canonicalWorkspaceKey(targetMachine, ownerFolder) === workspaceKey;
      }
      return folderMatchesTargetFallback(expanded);
    }

    function doesTabBelongToTarget(sp, tab, panes) {
      const tabCwd = resolveTabCwd(sp, tab, panes, machineHome);
      if (gitResolver.get(targetMachine, tabCwd) !== undefined) {
        return doesFolderBelongToTarget(tabCwd);
      }
      if (dockTabOwner.has(tab.id)) {
        return dockTabOwner.get(tab.id) === workspaceKey;
      }
      return folderMatchesTargetFallback(tabCwd);
    }

    if (Array.isArray(snapshot?.spaces)) {
      const panes = snapshot.panes ?? [];
      for (const sp of snapshot.spaces) {
        if (!sp?.id || (sp.machine ?? null) !== targetMachine) continue;
        const tabs = sp.tabs ?? [];
        if (tabs.length > 0) {
          const ownTabIds = [];
          let hasForeignTab = false;
          for (const tab of tabs) {
            if (!tab?.id) continue;
            if (doesTabBelongToTarget(sp, tab, panes)) {
              ownTabIds.push(tab.id);
            } else {
              hasForeignTab = true;
            }
          }
          if (ownTabIds.length > 0) {
            foundSpaces.add(sp.id);
            if (!workspaceTabIdsBySpace.has(sp.id)) {
              workspaceTabIdsBySpace.set(sp.id, new Set());
            }
            for (const tabId of ownTabIds) {
              workspaceTabIdsBySpace.get(sp.id).add(tabId);
              matchedTabIds.add(tabId);
            }
            if (hasForeignTab) {
              sharedSpaceIds.add(sp.id);
            }
          }
        } else {
          const spFolder = spaceFolder(sp, panes, machineHome);
          const matchesEmpty =
            explicitSpaceIdSet.has(sp.id) ||
            dockWs?.primarySpaceId === sp.id ||
            doesFolderBelongToTarget(spFolder);
          if (matchesEmpty) {
            foundSpaces.add(sp.id);
          }
        }
      }
    } else {
      for (const id of explicitSpaceIdSet) {
        foundSpaces.add(id);
      }
      if (dockWs?.primarySpaceId) {
        foundSpaces.add(dockWs.primarySpaceId);
      }
      if (dockCtx && Array.isArray(dockCtx.sessions)) {
        const spaceIdsWithOwnSessions = new Set();
        for (const s of dockCtx.sessions) {
          if (s?.workspaceKey === workspaceKey && s.spaceId) {
            foundSpaces.add(s.spaceId);
            spaceIdsWithOwnSessions.add(s.spaceId);
            if (s.tabId) {
              if (!workspaceTabIdsBySpace.has(s.spaceId)) {
                workspaceTabIdsBySpace.set(s.spaceId, new Set());
              }
              workspaceTabIdsBySpace.get(s.spaceId).add(s.tabId);
              matchedTabIds.add(s.tabId);
            }
          }
        }
        for (const s of dockCtx.sessions) {
          if (
            s?.spaceId &&
            spaceIdsWithOwnSessions.has(s.spaceId) &&
            s.workspaceKey &&
            s.workspaceKey !== workspaceKey
          ) {
            sharedSpaceIds.add(s.spaceId);
          }
        }
      }
      for (const id of lastLiveSpaceIdsByWorkspace.get(workspaceKey) ?? []) {
        foundSpaces.add(id);
      }
    }

    const spaceIds = [...foundSpaces];
    const exclusiveSpaceIds = [];
    const sharedTabIds = [];
    for (const id of spaceIds) {
      const ownTabs = workspaceTabIdsBySpace.get(id);
      if (sharedSpaceIds.has(id) && ownTabs && ownTabs.size > 0) {
        for (const tabId of ownTabs) sharedTabIds.push(tabId);
      } else {
        exclusiveSpaceIds.push(id);
      }
    }

    return { spaceIds, exclusiveSpaceIds, sharedTabIds, matchedTabIds };
  }

  function findOpenSpaceIdsForWorkspace(workspaceKey, snapshot = null, explicitSpaceIds = null) {
    return resolveOpenWorkspaceTargets(workspaceKey, snapshot, explicitSpaceIds).spaceIds;
  }

  function inspectWorkspaceArchive(workspaceKey, snapshot = null, archiveOptions = {}) {
    const locale = normalizeLocale(registry.getSettings().locale);
    const ctx = readWorkspaceContext(workspaceKey, snapshot);
    const { entry, dockCtx, dockWs, machine, folder, machineHome } = ctx;
    const displayPath = folder ? abbreviateHome(folder, machineHome) : "";
    const workspaceName =
      entry?.name ||
      dockWs?.name ||
      (displayPath ? splitDisplayPath(displayPath).basename : "") ||
      t(locale, "sidebar.workspace.defaultName");
    const wsHome = accentHome(machine, snapshot?.home ?? host.home?.() ?? "", snapshot?.remoteHomes);
    const accentKey = entry
      ? resolveRegistryEntryAccent(entry, registry.getWorkspaceColors(), wsHome).accentKey
      : dockWs?.accentKey ??
        resolveIdentityAccent(
          canonicalPathIdentity(folder || workspaceKey, wsHome),
          registry.getWorkspaceColors(),
          null,
        ).accentKey;

    const targets = resolveOpenWorkspaceTargets(
      workspaceKey,
      snapshot,
      archiveOptions?.spaceIds ?? null,
      ctx,
    );
    const activeSessions = [];

    if (Array.isArray(snapshot?.spaces)) {
      const targetSpaceIdSet = new Set(targets.spaceIds);
      const filteredSpaces = [];
      for (const sp of snapshot.spaces) {
        if (!sp?.id || !targetSpaceIdSet.has(sp.id)) continue;
        const ownedTabs = (sp.tabs ?? []).filter((t) => t?.id && targets.matchedTabIds.has(t.id));
        if (ownedTabs.length > 0) {
          filteredSpaces.push({ ...sp, tabs: ownedTabs });
        }
      }
      if (filteredSpaces.length > 0) {
        const terminals = snapshot.terminals ?? [];
        const terminalByAddress = new Map();
        for (const term of terminals) {
          if (term?.address) terminalByAddress.set(term.address, term);
        }
        const pureTracker = new Map(
          [...activityTracker.entries()].map(([k, v]) => [k, { ...v }]),
        );
        const built = buildWorkspaceSessions({
          spaceEntries: filteredSpaces,
          panes: snapshot.panes ?? [],
          agents: snapshot.agents ?? [],
          terminals,
          focused: snapshot.focused ?? null,
          terminalByAddress,
          resolveBlockedSnippet: null,
          collapsedSessionChildren,
          collapsedSplits,
          activityTracker: pureTracker,
          now: snapshot.now ?? Date.now(),
          explicitTabNames,
          locale,
        });
        for (const s of built) {
          const isPlainShell = !s.isAgent && Boolean(s.program?.shell);
          if (isPlainShell) continue;
          // The Session's most urgent live Agent Status across its lead and split agents.
          const splitAgents = Array.isArray(s.splitAgents) ? s.splitAgents : [];
          let activeStatus = null;
          for (const candidate of [s, ...splitAgents]) {
            if (!isLiveStatus(candidate?.status)) continue;
            activeStatus = activeStatus ? moreUrgentStatus(activeStatus, candidate.status) : normalizeStatus(candidate.status);
          }
          if (!activeStatus) continue;
          const leadIsActive = normalizeStatus(s.status) === activeStatus;
          const activeSplitAgent = splitAgents.find((sa) => normalizeStatus(sa?.status) === activeStatus) ?? null;
          const displayTitle = leadIsActive ? s.title : (activeSplitAgent?.title || s.title);
          const displayProgram = leadIsActive ? s.program : (activeSplitAgent?.program ?? s.program);
          activeSessions.push({
            tabId: s.tabId,
            spaceId: s.spaceId,
            paneId: s.paneId,
            address: activeSplitAgent?.address ?? s.agentAddress ?? s.terminal ?? null,
            title: displayTitle,
            status: activeStatus,
            branch: s.branch ?? null,
            program: displayProgram
              ? {
                  key: displayProgram.key ?? null,
                  name: displayProgram.name ?? null,
                  icon: displayProgram.icon ?? null,
                  tint: Boolean(displayProgram.tint),
                  agent: Boolean(displayProgram.agent),
                }
              : null,
          });
        }
      }
    } else if (dockCtx && Array.isArray(dockCtx.sessions)) {
      for (const s of dockCtx.sessions) {
        if (s?.workspaceKey !== workspaceKey) continue;
        if (!isLiveStatus(s.status)) continue;
        activeSessions.push({
          tabId: s.tabId,
          spaceId: s.spaceId,
          paneId: s.paneId ?? null,
          address: s.address ?? null,
          title: s.title || t(locale, "sidebar.session.defaultTitle"),
          status: normalizeStatus(s.status),
          branch: s.branch ?? null,
          program: s.program ?? null,
        });
      }
    }

    activeSessions.sort(
      (a, b) =>
        compareUrgency(a.status, b.status) ||
        String(a.title ?? "").localeCompare(String(b.title ?? ""), undefined, { sensitivity: "base" }) ||
        String(a.tabId ?? "").localeCompare(String(b.tabId ?? "")),
    );

    return {
      workspaceKey,
      workspaceName,
      displayPath,
      folder,
      machine,
      accentKey,
      spaceIds: targets.spaceIds,
      exclusiveSpaceIds: targets.exclusiveSpaceIds,
      sharedTabIds: targets.sharedTabIds,
      activeSessions,
      activeCount: activeSessions.length,
      requiresConfirm: activeSessions.length > 0,
    };
  }

  function archiveWorkspace(workspaceKey, snapshot = null, archiveOptions = {}) {
    let targets;
    if (!archiveOptions?.force) {
      const inspection = inspectWorkspaceArchive(workspaceKey, snapshot, archiveOptions);
      if (inspection.requiresConfirm) {
        return false;
      }
      targets = inspection;
    } else {
      targets = resolveOpenWorkspaceTargets(
        workspaceKey,
        snapshot,
        archiveOptions?.spaceIds ?? null,
      );
    }
    const { spaceIds, exclusiveSpaceIds, sharedTabIds } = targets;
    const archived = registry.archiveWorkspace(workspaceKey, {
      openSpaceIds: spaceIds,
      now: snapshot?.now ?? Date.now(),
    });
    if (archived) pinStore.apply({ type: "forgetWorkspace", workspaceKey });
    if (archived && archiveOptions?.closeSpaces !== false) {
      for (const id of exclusiveSpaceIds) {
        host.run?.("space.close", { id, confirmed: true });
      }
      for (const tabId of sharedTabIds) {
        host.run?.("tab.close", { id: tabId, confirmed: true });
      }
    }
    return archived;
  }

  function unarchiveWorkspace(workspaceKey, snapshot = null) {
    const isCurrentlyOpen = findOpenSpaceIdsForWorkspace(workspaceKey, snapshot).length > 0;
    return registry.unarchiveWorkspace(workspaceKey, {
      isCurrentlyOpen,
      now: snapshot?.now ?? Date.now(),
    });
  }

  function forgetWorkspace(workspaceKey) {
    sessionHistory.forgetWorkspace(workspaceKey);
    const forgotten = registry.forgetWorkspace(workspaceKey);
    if (forgotten) pinStore.apply({ type: "forgetWorkspace", workspaceKey });
    return forgotten;
  }

  function getKnownAgents(machine = null) {
    const cache = host.shared?.(SHARED_KEYS.KNOWN_AGENTS);
    const where = machine ?? "";
    const list = cache && typeof cache === "object" ? cache[where] : null;
    return Array.isArray(list) ? list : [];
  }

  async function refreshKnownAgents(machine = null) {
    if (options.storageOptions?.readOnly || typeof host.knownAgents !== "function") {
      return getKnownAgents(machine);
    }
    const where = machine ?? "";
    try {
      const list = await host.knownAgents({ on: machine ?? null });
      if (Array.isArray(list)) {
        const prev = host.shared?.(SHARED_KEYS.KNOWN_AGENTS);
        const next = { ...(prev && typeof prev === "object" ? prev : {}), [where]: list };
        host.setShared?.(SHARED_KEYS.KNOWN_AGENTS, next);
        return list;
      }
    } catch {
      // Keep cached list on transient error or unreachable remote machine
    }
    return getKnownAgents(machine);
  }

  function getQuickLaunchMenu(target, agentsOverride = null) {
    const machine = target?.machine ?? null;
    const agents = Array.isArray(agentsOverride) ? agentsOverride : getKnownAgents(machine);
    const settings = registry.getSettings();
    return buildQuickLaunchMenu({
      target,
      agents,
      defaultAgent: settings.defaultAgent,
      locale: settings.locale,
    });
  }

  function launchInTarget({ target, mode = "terminal", agent = null, argv = null, name = null, snapshot = {} } = {}) {
    if (!target?.folder) return null;
    const existingReg = target.workspaceKey ? registry.getWorkspace(target.workspaceKey) : null;
    if (!existingReg && target.kind !== "branch-group") {
      registry.registerFolder({
        machine: target.machine ?? null,
        folder: target.folder,
        name: target.name ?? null,
      });
    } else if (existingReg?.lifecycle === "archived" && target.workspaceKey) {
      registry.unarchiveWorkspace(target.workspaceKey, {
        isCurrentlyOpen: false,
        now: snapshot.now ?? Date.now(),
      });
    }
    const command = buildLaunchCommand({
      target,
      mode,
      agent,
      argv,
      name,
      spaces: snapshot.spaces ?? [],
      panes: snapshot.panes ?? [],
      home: snapshot.home ?? "",
    });
    host.run?.(command.cmd, command.args);
    return command;
  }

  function handlePlusClick({ target, modifiers = {}, platform = null, snapshot = {}, agents = null } = {}) {
    const action = resolvePlusClickAction(modifiers, platform ?? snapshot.window?.platform ?? null);
    if (action === "terminal") {
      const dispatched = launchInTarget({ target, mode: "terminal", snapshot });
      return { action, dispatched };
    }
    if (action === "primary-agent") {
      const machineAgents = Array.isArray(agents) ? agents : getKnownAgents(target?.machine ?? null);
      const primary = resolvePrimaryAgent(machineAgents, registry.getSettings().defaultAgent);
      if (!primary) {
        return { action: "primary-agent", dispatched: null, needsAgents: true };
      }
      const dispatched = launchInTarget({ target, mode: "agent", agent: primary, snapshot });
      return { action, agent: primary, dispatched };
    }
    return { action: "menu", menu: getQuickLaunchMenu(target, agents) };
  }

  function openWorktreeDialog(target, snapshot = {}) {
    const spec = buildWorktreeOverlaySpec(target, snapshot.spaces ?? [], snapshot.panes ?? []);
    return host.openOverlay?.(spec) ?? spec;
  }

  function filterOutLiveUnresumableEntries(entries = [], snapshot = null) {
    if (!snapshot || !Array.isArray(entries) || entries.length === 0) return entries;
    const liveIds = new Set();
    for (const term of snapshot.terminals ?? []) {
      if (term?.address && term.state !== "finished") liveIds.add(term.address);
    }
    for (const ag of snapshot.agents ?? []) {
      if (ag?.address) liveIds.add(ag.address);
    }
    for (const sp of snapshot.spaces ?? []) {
      for (const tab of sp?.tabs ?? []) {
        if (tab?.id) liveIds.add(tab.id);
      }
    }
    if (liveIds.size === 0) return entries;
    return entries.filter((e) => Boolean(e?.resumeSessionId) || !liveIds.has(e?.id));
  }

  function getRecentSessions(workspaceKey, now = Date.now(), snapshot = null) {
    const raw = sessionHistory.getHistory(workspaceKey, now);
    return filterOutLiveUnresumableEntries(raw, snapshot);
  }

  async function discoverRecentSessions({
    workspaceKey,
    folder = null,
    worktrees = null,
    machine = null,
    home = "",
    snapshot = null,
    now = Date.now(),
  } = {}) {
    if (!workspaceKey) return [];
    let pending = inFlightHistoryByWorkspace.get(workspaceKey);
    if (!pending) {
      const entry = registry.getWorkspace(workspaceKey);
      const folders = [
        folder ?? entry?.folder,
        ...(Array.isArray(worktrees) ? worktrees : (entry?.worktrees ?? [])),
      ].filter(Boolean);
      pending = sessionHistory
        .discoverWorkspaceHistory({
          workspaceKey,
          folders,
          machine: machine ?? entry?.machine ?? null,
          home,
          now,
        })
        .finally(() => {
          if (inFlightHistoryByWorkspace.get(workspaceKey) === pending) {
            inFlightHistoryByWorkspace.delete(workspaceKey);
          }
        });
      inFlightHistoryByWorkspace.set(workspaceKey, pending);
    }
    const discovered = await pending;
    return filterOutLiveUnresumableEntries(discovered, snapshot);
  }

  function resumeHistorySession({ workspace, entry, snapshot = {}, agents = null } = {}) {
    if (!workspace || !entry) return null;
    const machine = workspace.machine ?? null;
    const known = Array.isArray(agents) ? agents : getKnownAgents(machine);
    const locale = normalizeLocale(registry.getSettings().locale);
    const resumeCmd = buildResumeCommand({ entry, knownAgents: known, locale });
    const targetFolder = entry.cwd || workspace.folder;
    const dispatched = launchInTarget({
      target: {
        kind: "workspace",
        workspaceKey: workspace.key,
        folder: targetFolder,
        machine,
        name: workspace.name,
        spaceId: workspace.primarySpaceId ?? null,
      },
      mode: "resume",
      argv: resumeCmd.argv,
      name: resumeCmd.label,
      snapshot,
    });
    return { ...resumeCmd, dispatched };
  }

  async function resumeHistorySessionAsync({
    workspace,
    entry,
    snapshot = {},
    agents = null,
    home = "",
  } = {}) {
    if (!workspace || !entry) return null;
    let resolvedEntry = entry;
    if (!resolvedEntry.resumeSessionId && supportsCliResume(resolvedEntry.program) && workspace.key) {
      try {
        const discovered = await discoverRecentSessions({
          workspaceKey: workspace.key,
          folder: workspace.folder ?? null,
          machine: workspace.machine ?? null,
          home: workspace.machine ? "" : (home || snapshot.home || ""),
          snapshot,
          now: snapshot.now ?? Date.now(),
        });
        const match = discovered.find(
          (cand) =>
            cand.resumeSessionId &&
            cand.program === resolvedEntry.program &&
            (cand.id === resolvedEntry.id ||
              titlesMatchFuzzy(cand.title, resolvedEntry.title) ||
              Math.abs((cand.updatedAt ?? 0) - (resolvedEntry.updatedAt ?? 0)) <= 120_000),
        );
        if (match) {
          resolvedEntry = match;
        }
      } catch {
        // Proceed with current entry if transcript scan fails
      }
    }
    return resumeHistorySession({
      workspace,
      entry: resolvedEntry,
      snapshot,
      agents,
    });
  }

  function getArchivedWorkspaces(snapshot = {}) {
    return projectArchivedWorkspaces(registry.getArchivedWorkspaces(), machineHomesFor(snapshot));
  }


  async function loadPersistence(now = Date.now()) {
    const [regRes] = await Promise.all([registry.load(), sessionHistory.load(now)]);
    pinStore.apply({ type: "hydrate", pins: regRes?.pins ?? [] });
    hydrateCollapsedFromRegistry();
    return regRes;
  }

  async function flushPersistence(opts) {
    // Within the close() budget (`isolated`), skip remote sidecar writes and never wait on
    // work started earlier; the registry cache keeps the record and the next refresh writes
    // it back to that host. `deadline` (a promise, e.g. a cx.timer) caps the total wait.
    const work = Promise.all([
      storage.flush(opts),
      accentSync.flush({ localOnly: Boolean(opts?.isolated) }),
    ]);
    if (!opts?.deadline) {
      await work;
      return;
    }
    await Promise.race([work.catch(() => {}), Promise.resolve(opts.deadline).catch(() => {})]);
  }

  function setWorkspaceColor(workspaceKey, colorOrNull, { now = Date.now() } = {}) {
    const entry = registry.getWorkspace(workspaceKey);
    const home = accentHome(entry?.machine ?? null, host.home?.() ?? "");
    // Never key a record by a remote path identity whose $HOME is still unknown: it would
    // orphan once the home is learned and disagree with sibling mods meanwhile.
    if (isUnresolvedRemoteIdentity(entry, home)) return false;
    const result = registry.setWorkspaceColor(workspaceKey, colorOrNull, { now, home });
    if (!result) return false;
    accentSync.publish(result.identity, result.record, result.machine).catch?.(() => {});
    return true;
  }

  function getWorkspaceAccent(workspaceKey) {
    const entry = registry.getWorkspace(workspaceKey);
    if (!entry) return null;
    const home = accentHome(entry.machine ?? null, host.home?.() ?? "");
    return resolveRegistryEntryAccent(entry, registry.getWorkspaceColors(), home);
  }

  /**
   * Pull Workspace Accent overrides from settings.json and every connected host sidecar
   * (last-write-wins into the registry cache), then write newer records back. Coalesced:
   * one in flight at a time and at most once per `accentRefreshMinIntervalMs` (default 5 s).
   */
  let colorRefreshInFlight = null;
  let lastColorRefreshAt = -Infinity;
  const colorRefreshMinMs = Math.max(0, options.accentRefreshMinIntervalMs ?? 5000);
  function refreshWorkspaceColors(snapshot = {}) {
    if (colorRefreshInFlight) return colorRefreshInFlight;
    const now = Date.now();
    if (now - lastColorRefreshAt < colorRefreshMinMs) return Promise.resolve(false);
    lastColorRefreshAt = now;
    colorRefreshInFlight = runWorkspaceColorRefresh(snapshot).finally(() => {
      colorRefreshInFlight = null;
    });
    return colorRefreshInFlight;
  }

  async function runWorkspaceColorRefresh(snapshot) {
    const runtimeMachines = snapshot.machines ?? [];
    const remoteMachines = snapshot.remoteMachines ?? [];
    const entries = registry.getEntries().filter((e) => e.lifecycle !== "archived");
    const machineIds = new Set([null]);
    for (const e of entries) if (e.machine) machineIds.add(e.machine);
    for (const sp of snapshot.spaces ?? []) if (sp.machine) machineIds.add(sp.machine);
    const machines = [...machineIds].filter(
      (m) => resolveMachineState(m, runtimeMachines, remoteMachines) === "connected",
    );
    accentSync.setConnectedMachines(machines);
    const identitiesByMachine = new Map();
    for (const e of entries) {
      const machine = e.machine ?? null;
      const home = accentHome(machine, snapshot.home ?? host.home?.() ?? "", snapshot.remoteHomes);
      const { identity } = resolveRegistryEntryAccent(e, null, home);
      if (!identitiesByMachine.has(machine)) identitiesByMachine.set(machine, new Set());
      identitiesByMachine.get(machine).add(identity);
    }
    return accentSync.refresh({ machines, identitiesByMachine });
  }

  /** `sidebar_button` mode sync through the VM-wide Sidebar Chrome owner. */
  function syncSidebarMode(snapshot = {}) {
    return sidebarChrome.sync(snapshot);
  }

  function toggleSidebar(snapshot = {}) {
    sidebarChrome.toggle(snapshot);
  }

  function openLookSettings() {
    host.run?.("app.settings", { section: "look" });
  }

  /**
   * Re-fit a collapsed rail to the current window mode (76px windowed macOS, 48px otherwise),
   * e.g. after entering fullscreen. Widths the user dragged by hand are left alone.
   */
  function syncRailWidth(snapshot = {}) {
    return sidebarChrome.refitRail(snapshot);
  }

  function collectGitPlaces(snapshot = {}) {
    const spaces = snapshot.spaces ?? [];
    const panes = snapshot.panes ?? [];
    const homes = machineHomesFor(snapshot);
    const places = [];
    const seen = new Set();
    const tabToMachine = new Map();

    const addPlace = (machine, rawFolder) => {
      if (!rawFolder || typeof rawFolder !== "string") return;
      const m = machine ?? null;
      const expandHome = homes.expand(m);
      const folder = expandMachineFolder(rawFolder, expandHome);
      if (!folder || folder === "~") return;
      const key = gitPlaceKey(m, folder);
      if (seen.has(key)) return;
      seen.add(key);
      places.push({ machine: m, folder });
    };

    for (const sp of spaces) {
      const m = sp.machine ?? null;
      const expandHome = homes.expand(m);
      for (const tab of sp.tabs ?? []) {
        if (tab?.id) tabToMachine.set(tab.id, m);
      }
      addPlace(m, spaceFolder(sp, panes, expandHome));
      if (sp.folder) addPlace(m, sp.folder);
    }

    for (const pane of panes) {
      if (!pane?.cwd || !pane.tab) continue;
      if (!tabToMachine.has(pane.tab)) continue;
      addPlace(tabToMachine.get(pane.tab), pane.cwd);
    }

    return places;
  }

  function needsGitRefresh(snapshot = {}) {
    return gitResolver.needsRefresh(collectGitPlaces(snapshot), {
      runtimeMachines: snapshot.machines ?? [],
      now: snapshot.now ?? Date.now(),
    });
  }

  async function refreshGit(snapshot = {}, opts = {}) {
    const places = collectGitPlaces(snapshot);
    const visible = opts.visible ?? snapshot.window?.visible !== false;
    const now = opts.now ?? snapshot.now ?? Date.now();
    const gitChanged = await gitResolver.refreshPlaces(places, {
      ...opts,
      runtimeMachines: snapshot.machines ?? [],
      now,
      visible,
    });
    // After the Git probes (never alongside them) so the process concurrency cap holds.
    const homesChanged = visible ? await refreshMachineHomes(places, snapshot, now) : false;
    return gitChanged || homesChanged;
  }

  /**
   * Look up `$HOME` once per connected remote machine (no remote-home API exists). A failed
   * lookup is retried at most once a minute; a non-zero exit settles on "" (path heuristics).
   */
  const homeLookupAt = new Map();
  async function refreshMachineHomes(places, snapshot, now = Date.now()) {
    if (options.storageOptions?.readOnly || !host.exec) return false;
    const pending = [...new Set(places.map((p) => p.machine).filter(Boolean))].filter(
      (m) =>
        !machineHomes.has(m) &&
        now - (homeLookupAt.get(m) ?? -Infinity) >= 60_000 &&
        resolveMachineState(m, snapshot.machines ?? [], snapshot.remoteMachines ?? []) === "connected",
    );
    for (const m of pending) homeLookupAt.set(m, now);
    let changed = false;
    for (const machine of pending) {
      try {
        const res = await host.exec("sh", ["-c", 'printf %s "$HOME"'], { on: machine, timeout: 5000 });
        machineHomes.set(machine, res.code === 0 ? String(res.stdout ?? "").trim() : "");
        learnMachineHome(machine, machineHomes.get(machine));
        changed = true;
      } catch {
        // unreachable: retry on a later refresh
      }
    }
    return changed;
  }

  function collectBlockedTargets(snapshot = {}) {
    const terminals = snapshot.terminals ?? [];
    const terminalByAddress = new Map();
    for (const t of terminals) {
      if (t?.address) terminalByAddress.set(t.address, t);
    }
    const agents = snapshot.agents ?? [];
    const panes = snapshot.panes ?? [];
    const seen = new Set();
    const targets = [];
    const pushTarget = (address) => {
      if (!address || seen.has(address)) return;
      seen.add(address);
      const term = terminalByAddress.get(address) ?? { address, status: "blocked" };
      targets.push(term);
    };
    for (const a of agents) {
      if (normalizeStatus(a.status) === "blocked") pushTarget(a.address);
    }
    for (const p of panes) {
      if (normalizeStatus(p.status) === "blocked" && p.terminal) pushTarget(p.terminal);
    }
    for (const t of terminals) {
      if (t.state !== "finished" && normalizeStatus(t.status) === "blocked") {
        pushTarget(t.address);
      }
    }
    return targets;
  }

  function needsBlockedSnippetRefresh(snapshot = {}, opts = {}) {
    if (opts.window === null || snapshot.window === null) return false;
    if (Array.isArray(snapshot.terminals)) {
      snippetResolver.observeTerminals(snapshot.terminals);
    }
    const visible = opts.visible ?? snapshot.window?.visible !== false;
    return snippetResolver.needsRefresh(collectBlockedTargets(snapshot), {
      ...opts,
      visible,
      window: snapshot.window,
    });
  }

  async function refreshBlockedSnippets(snapshot = {}, opts = {}) {
    if (opts.window === null || snapshot.window === null) return false;
    if (Array.isArray(snapshot.terminals)) {
      snippetResolver.observeTerminals(snapshot.terminals);
    }
    const visible = opts.visible ?? snapshot.window?.visible !== false;
    return snippetResolver.refresh(collectBlockedTargets(snapshot), {
      ...opts,
      visible,
      window: snapshot.window,
    });
  }

  function getCanopySettings() {
    return registry.getSettings().canopy;
  }

  function syncCanopyLayout(layout = null) {
    return applyCanopyLayout(host, registry.getSettings().canopy, layout);
  }

  function updateCanopySettings(patch = {}, { layout = null, syncLayout = false } = {}) {
    const nextSettings = registry.updateSettings({ canopy: patch });
    const layoutCommands = syncLayout ? applyCanopyLayout(host, nextSettings.canopy, layout) : [];
    return { settings: nextSettings, canopy: nextSettings.canopy, layoutCommands };
  }

  function toggleCanopyChip({ bar, zone = null, chipId, enabled = undefined } = {}) {
    const nextCanopy = toggleCanopyChipPure(getCanopySettings(), { bar, zone, chipId, enabled });
    return updateCanopySettings(nextCanopy, { syncLayout: false }).canopy;
  }

  function stepCanopyChip({ bar, zone, chipId, delta = 0 } = {}) {
    const nextCanopy = stepCanopyChipPure(getCanopySettings(), { bar, zone, chipId, delta });
    return updateCanopySettings(nextCanopy, { syncLayout: false }).canopy;
  }

  function moveCanopyChip({ bar, chipId, targetZone, slotIndex = null, targetIndex = null } = {}) {
    const cur = getCanopySettings();
    const nextCanopy =
      slotIndex !== null && slotIndex !== undefined
        ? moveCanopyChipToSlot(cur, { bar, chipId, targetZone, slotIndex })
        : moveCanopyChipToZone(cur, { bar, chipId, targetZone, targetIndex });
    return updateCanopySettings(nextCanopy, { syncLayout: false }).canopy;
  }

  function placeCanopyChip({ bar, zone = null, chipId, slotIndex = null } = {}) {
    const nextCanopy = placeCanopyChipPure(getCanopySettings(), { bar, zone, chipId, slotIndex });
    return updateCanopySettings(nextCanopy, { syncLayout: false }).canopy;
  }

  function removeCanopyChip({ bar, chipId } = {}) {
    const nextCanopy = removeCanopyChipPure(getCanopySettings(), { bar, chipId });
    return updateCanopySettings(nextCanopy, { syncLayout: false }).canopy;
  }

  function moveCanopyChipAcrossBars({ fromBar, chipId, toBar, toZone, slotIndex = null } = {}) {
    const nextCanopy = moveCanopyChipAcrossBarsPure(getCanopySettings(), {
      fromBar,
      chipId,
      toBar,
      toZone,
      slotIndex,
    });
    return updateCanopySettings(nextCanopy, { syncLayout: false }).canopy;
  }

  function applyCanopyPreset(presetKey, { layout = null } = {}) {
    const nextCanopy = applyCanopyPresetPure(getCanopySettings(), presetKey);
    return updateCanopySettings(nextCanopy, { layout, syncLayout: true });
  }

  function setCanopyPaneHeader({ position, reveal, layout = null } = {}) {
    const patch = {};
    if (position !== undefined) patch.position = position;
    if (reveal !== undefined) patch.reveal = reveal;
    return updateCanopySettings({ paneHeader: patch }, { layout, syncLayout: true });
  }

  function setCanopyStatusBarVisible(visible, { layout = null } = {}) {
    return updateCanopySettings(
      { statusBar: { visible: Boolean(visible) } },
      { layout, syncLayout: true },
    );
  }

  function setCanopySystem({ dockBadge, windowTitle } = {}) {
    const patch = {};
    if (dockBadge !== undefined) patch.dockBadge = Boolean(dockBadge);
    if (windowTitle !== undefined) patch.windowTitle = Boolean(windowTitle);
    return updateCanopySettings({ system: patch }, { syncLayout: false });
  }

  function resetCanopyDefaults({ layout = null } = {}) {
    return updateCanopySettings(DEFAULT_CANOPY_SETTINGS, { layout, syncLayout: true });
  }

  function triggerSystemNotificationTest() {
    if (typeof host.run !== "function") return false;
    host.run("arbor-toast.test-system-notification");
    return true;
  }

  function getSystemNotificationTestStatus() {
    const raw = host.shared?.(SHARED_KEYS.SYSTEM_NOTIFY_TEST_STATUS);
    if (!raw || typeof raw !== "object") return null;
    const status = typeof raw.status === "string" ? raw.status : "";
    if (!["sending", "sent", "failed", "unsupported"].includes(status)) return null;
    return {
      seq: Number.isFinite(raw.seq) ? raw.seq : 0,
      status,
      detail: typeof raw.detail === "string" && raw.detail.trim() ? raw.detail.trim() : null,
      backend: typeof raw.backend === "string" && raw.backend.trim() ? raw.backend.trim() : null,
      at: Number.isFinite(raw.at) ? raw.at : 0,
    };
  }

  function close() {
    gitResolver.close();
    snippetResolver.close();
  }

  return {
    ...sessionActions,
    /** The Workspace Registry (settings, Workspace entries, pins); views read and update it directly. */
    registry,
    project,
    sync,
    loadPersistence,
    flushPersistence,
    collectGitPlaces,
    needsGitRefresh,
    refreshGit,
    needsBlockedSnippetRefresh,
    refreshBlockedSnippets,
    close,
    focusSession,
    closeSession,
    closeSplitPane,
    closeSplitAgent: closeSplitPane,
    endChildTerminal,
    detachSplitPane,
    renameSession,
    renameHistoryEntry,
    focusInboxItem,
    dismissInboxDone,
    isInTodo,
    addToTodo,
    removeFromTodo,
    toggleTodo,
    focusChildTerminal,
    focusWorkspace,
    openWorkspace,
    openSearch,
    openNavigator,
    createNavigator,
    resolveNavigatorStartPath,
    getMachineHome,
    toggleSidebar,
    syncSidebarMode,
    syncRailWidth,
    openLookSettings,
    inspectWorkspaceArchive,
    archiveWorkspace,
    unarchiveWorkspace,
    forgetWorkspace,
    setWorkspaceColor,
    getWorkspaceAccent,
    refreshWorkspaceColors,
    getKnownAgents,
    refreshKnownAgents,
    getQuickLaunchMenu,
    launchInTarget,
    handlePlusClick,
    openWorktreeDialog,
    getRecentSessions,
    discoverRecentSessions,
    resumeHistorySession,
    resumeHistorySessionAsync,
    updateCanopySettings,
    toggleCanopyChip,
    stepCanopyChip,
    moveCanopyChip,
    placeCanopyChip,
    removeCanopyChip,
    moveCanopyChipAcrossBars,
    applyCanopyPreset,
    setCanopyPaneHeader,
    setCanopyStatusBarVisible,
    setCanopySystem,
    resetCanopyDefaults,
    syncCanopyLayout,
    triggerSystemNotificationTest,
    getSystemNotificationTestStatus,
    getArchivedWorkspaces,
    /** Hand a dock Session menu command back to arbor-dock (core/dock-menu.js). */
    sendDockCommand: (cmd) => host.setShared?.(DOCK_COMMAND_KEY, cmd),
    /** The Pin Store: views read and change Pinned Items only through `pins.read/has/apply`. */
    pins: pinStore,
    hasPendingReveal,
    takeReveal,
    toggleDirectoryGroup(groupKey) {
      if (collapsedGroups.has(groupKey)) collapsedGroups.delete(groupKey);
      else collapsedGroups.add(groupKey);
      writeSet("arbor.collapsedGroups", collapsedGroups);
      registry.setUiCollapsed({ groups: collapsedGroups });
    },
    toggleMachine(machineId) {
      const id = machineId ?? null;
      if (collapsedMachines.has(id)) collapsedMachines.delete(id);
      else collapsedMachines.add(id);
      writeSet("arbor.collapsedMachines", collapsedMachines);
      registry.setUiCollapsed({ machines: collapsedMachines });
    },
    toggleWorkspace(workspaceKey) {
      const next = !collapsedWorkspaces.has(workspaceKey);
      if (next) collapsedWorkspaces.add(workspaceKey);
      else collapsedWorkspaces.delete(workspaceKey);
      writeSet("arbor.collapsedWorkspaces", collapsedWorkspaces);
      registry.setWorkspaceCollapsed(workspaceKey, next);
    },
    toggleBranchGroup(branchKey) {
      const next = !collapsedBranches.has(branchKey);
      if (next) collapsedBranches.add(branchKey);
      else collapsedBranches.delete(branchKey);
      writeSet("arbor.collapsedBranches", collapsedBranches);
      const hashIdx = typeof branchKey === "string" ? branchKey.indexOf("#") : -1;
      if (hashIdx > 0) {
        registry.setBranchCollapsed(branchKey.slice(0, hashIdx), branchKey, next);
      }
    },
    toggleSplitExpand(tabId) {
      if (collapsedSplits.has(tabId)) collapsedSplits.delete(tabId);
      else collapsedSplits.add(tabId);
    },
    toggleSessionChildTerminals,
    toggleChildTerminals,
    togglePaneChildTerminals,
  };
}
