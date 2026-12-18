// Workspace Projection: turns live Herdr spaces, the Workspace registry, and machine homes into
// the sidebar tree of Workspaces, Directory Groups, Branch Groups, linked-worktree affiliation,
// and Dormant Workspaces. GPUI-free and stateless: every input arrives as data (or a read-only
// lookup such as `gitInfo`); the sidebar controller keeps UI state and the registry side effects.
//
// Two phases, because the registry reconciles in between (ADR 0001):
//   1. collectLiveWorkspaces(...)  -> live Workspace buckets keyed by canonical Workspace key
//   2. projectWorkspaceTree(...)   -> per-machine Directory Group trees, Dormant Workspaces,
//                                     dock context, and counts

import { abbreviateHome, buildDirectoryTree, normalizePath, splitDisplayPath } from "./path-tree.js";
import { moreUrgentStatus } from "./agent-status.js";
import {
  canonicalAccentIdentity,
  canonicalPathIdentity,
  resolveIdentityAccent,
  resolveRegistryEntryAccent,
} from "./accent.js";
import { canonicalWorkspaceKey } from "./registry.js";
import { expandPathVariants } from "./path-title.js";
import { describePinZone, sortPinnedFirst } from "./pin-store.js";
import { compareByLastStateChange } from "./last-state-change.js";
import { holdComparator } from "./order-hold.js";

/** Expand a leading `~` against the machine's `$HOME` (when known) and normalize. */
export function expandMachineFolder(rawPath, machineHome = "") {
  const raw = typeof rawPath === "string" ? rawPath.trim() : "";
  if (!raw) return "";
  const normHome = normalizePath(machineHome);
  if (normHome && (raw === "~" || raw.startsWith("~/"))) {
    return normalizePath(raw === "~" ? normHome : `${normHome}${raw.slice(1)}`);
  }
  return normalizePath(raw);
}

/** A space's folder: the first live pane cwd in its tabs, else its own folder, else `~`. */
export function spaceFolder(space, panes, machineHome = "") {
  const tabIds = new Set((space.tabs ?? []).map((t) => t.id));
  const liveCwd = panes.find((p) => tabIds.has(p.tab) && p.cwd)?.cwd;
  return expandMachineFolder(liveCwd || space.folder || "~", machineHome) || "~";
}

/**
 * Machine homes for one projection. `home` / `remoteHomes` come from the Herdr snapshot;
 * `localFallback` is the host's own `$HOME`; `learnedHomes` (Map machine -> home, "" when the
 * lookup settled without one) holds homes this instance looked up; `sharedHomes` is the map a
 * sibling instance mirrored (`herdr-works.arbor.machineHomes`).
 *
 * - `display(m)`: home used to abbreviate display paths (snapshot homes only).
 * - `expand(m)`: home used to expand `~` folders.
 * - `accent(m)`: home behind the machine-free accent identity (ADR 0006).
 * - `known(m)`: whether that accent home is settled.
 * - `learned(m)`: the learned/mirrored remote home ("" when unknown).
 */
export function createMachineHomes({
  home = "",
  remoteHomes = {},
  localFallback = "",
  learnedHomes = new Map(),
  sharedHomes = null,
} = {}) {
  const remote = remoteHomes ?? {};
  const learned = (m) => {
    if (m === null || m === undefined) return localFallback ?? "";
    if (learnedHomes.get(m)) return learnedHomes.get(m);
    return sharedHomes && typeof sharedHomes === "object" && typeof sharedHomes[m] === "string" ? sharedHomes[m] : "";
  };
  const remoteHome = (m) => remote[m] ?? learned(m);
  return {
    display: (m) => (m === null ? home : (remote[m] ?? "")),
    expand: (m) => (m === null || m === undefined ? (home || localFallback || "") : remoteHome(m)),
    accent: (m) => (m === null || m === undefined ? home : remoteHome(m)),
    known: (m) => m === null || m in remote || learnedHomes.has(m),
    learned,
  };
}

export function aggregateWorkspaceStatus(sessions) {
  let top = "idle";
  for (const s of sessions) top = moreUrgentStatus(top, s.status);
  return top;
}

// Pinned Sessions first in pin-list order (ADR 0009), then the rest by Last State Change (ADR 0018),
// or, under an Order Hold, in `heldOrder` (the unpinned tab ids as last shown) with new ones after.
// Each Session gets a `pinZone` drop-target record for its parent (Workspace or Branch Group).
function sortSessions(list, ranks = new Map(), parentKey = null, heldOrder = null) {
  const sorted = sortPinnedFirst(
    list,
    ranks,
    () => "session",
    (s) => s.tabId,
    heldOrder ? holdComparator(heldOrder, (s) => s.tabId, compareByLastStateChange) : compareByLastStateChange,
  );
  const zone = describePinZone(
    parentKey,
    sorted.map((s) => ({ kind: "session", key: s.tabId })),
    ranks,
  );
  sorted.forEach((s, i) => {
    s.pinZone = zone[i];
  });
  return sorted;
}

function ensureBucket(
  bucketsByKey,
  spaceIdsByKey,
  { machineId, wsFolder, displayPath, explicitName, active, space, recordFolder, gitInfo },
) {
  const key = canonicalWorkspaceKey(machineId, wsFolder);
  const { basename } = splitDisplayPath(displayPath);
  if (!spaceIdsByKey.has(key)) spaceIdsByKey.set(key, []);
  if (space.id && !spaceIdsByKey.get(key).includes(space.id)) {
    spaceIdsByKey.get(key).push(space.id);
  }

  let bucket = bucketsByKey.get(key);
  if (!bucket) {
    bucket = {
      key,
      machine: machineId,
      folder: wsFolder,
      displayPath,
      defaultBasename: basename,
      explicitName,
      name: explicitName ?? basename,
      active: Boolean(active),
      spaceRecords: [{ space, folder: recordFolder, gitInfo: gitInfo?.isGit ? gitInfo : null, gitProbed: gitInfo !== undefined }],
      sessionRecords: [],
      emptySpaceRecords: [],
      primarySpaceId: space.id,
    };
    bucketsByKey.set(key, bucket);
  } else {
    bucket.spaceRecords.push({
      space,
      folder: recordFolder,
      gitInfo: gitInfo?.isGit ? gitInfo : null,
      gitProbed: gitInfo !== undefined,
    });
    if (active) {
      bucket.active = true;
      bucket.primarySpaceId = space.id;
    }
    if (explicitName) {
      bucket.explicitName = explicitName;
      bucket.name = explicitName;
    }
  }
  return bucket;
}

/**
 * Index the registry's persisted linked worktrees (per machine) so a layout switch can affiliate
 * a checkout with its main Workspace before live Git answers.
 */
export function buildKnownWorktreeLookup(entries, resolveHome) {
  const worktreesByMachine = new Map();
  const registeredByMachine = new Map();
  const lifecycleRank = (lc) => (lc === "active" ? 0 : lc === "dormant" ? 1 : 2);

  for (const entry of entries) {
    if (!entry || !entry.folder) continue;
    const machineId = entry.machine ?? null;
    const mHome = resolveHome(machineId);
    const mainRoot = normalizePath(expandMachineFolder(entry.folder, mHome));
    if (!mainRoot || mainRoot === "~") continue;

    if (!registeredByMachine.has(machineId)) registeredByMachine.set(machineId, new Set());
    const regSet = registeredByMachine.get(machineId);
    for (const variant of expandPathVariants(mainRoot)) {
      regSet.add(variant);
    }

    const worktrees = Array.isArray(entry.worktrees) ? entry.worktrees : [];
    if (worktrees.length === 0) continue;

    if (!worktreesByMachine.has(machineId)) worktreesByMachine.set(machineId, []);
    const list = worktreesByMachine.get(machineId);
    for (const rawWt of worktrees) {
      const wtRoot = normalizePath(expandMachineFolder(rawWt, mHome));
      if (!wtRoot || wtRoot === "~" || wtRoot === mainRoot) continue;
      const wtVariants = expandPathVariants(wtRoot);
      list.push({
        mainRoot,
        worktreeRoot: wtRoot,
        wtVariants,
        wtVariantSet: new Set(wtVariants),
        rank: lifecycleRank(entry.lifecycle),
        updateTime: entry.updateTime ?? 0,
      });
    }
  }

  for (const list of worktreesByMachine.values()) {
    list.sort(
      (a, b) =>
        a.rank - b.rank ||
        b.worktreeRoot.length - a.worktreeRoot.length ||
        b.updateTime - a.updateTime ||
        a.worktreeRoot.localeCompare(b.worktreeRoot),
    );
  }

  return { worktreesByMachine, registeredByMachine };
}

/** `{ mainRoot, worktreeRoot }` when `folder` is (inside) a known linked worktree, else null. */
export function findKnownWorktreeMatch(lookup, machineId, folder, expandHome) {
  const candidates = lookup?.worktreesByMachine?.get(machineId);
  if (!candidates || candidates.length === 0) return null;
  const normFolder = normalizePath(folder);
  if (!normFolder || normFolder === "~") return null;
  const folderVariants = expandPathVariants(normFolder);
  const registered = lookup.registeredByMachine.get(machineId);
  const normHome = normalizePath(expandHome);

  for (const variant of folderVariants) {
    for (const cand of candidates) {
      if (cand.wtVariantSet.has(variant)) {
        return { mainRoot: cand.mainRoot, worktreeRoot: cand.worktreeRoot };
      }
    }
  }

  let bestMatch = null;
  let bestPrefixLen = -1;
  for (const variant of folderVariants) {
    for (const cand of candidates) {
      for (const wtVariant of cand.wtVariants) {
        if (!wtVariant || wtVariant === "/" || wtVariant === "~" || (normHome && wtVariant === normHome)) {
          continue;
        }
        if (!variant.startsWith(`${wtVariant}/`)) continue;
        if (wtVariant.length <= bestPrefixLen) continue;
        let shadowed = false;
        if (registered) {
          for (const other of registered) {
            if (!other.startsWith(`${wtVariant}/`)) continue;
            if (variant === other || variant.startsWith(`${other}/`)) {
              shadowed = true;
              break;
            }
          }
        }
        if (!shadowed) {
          bestMatch = { mainRoot: cand.mainRoot, worktreeRoot: cand.worktreeRoot };
          bestPrefixLen = wtVariant.length;
        }
      }
    }
  }
  return bestMatch;
}

function resolveBucketForFolder(
  bucketsByKey,
  spaceIdsByKey,
  { gitInfoOf, machineId, machineHome, expandHome = machineHome, worktreeLookup = null, sp, folder, active, requireSameFolderForExplicitName = false },
) {
  const gitInfo = gitInfoOf(machineId, folder);
  const isGit = Boolean(gitInfo?.isGit);
  // Before live Git answers, fall back to persisted worktree affiliation in registry
  // so layout switches never split a known worktree into a standalone Workspace.
  const fallbackMatch =
    gitInfo === undefined ? findKnownWorktreeMatch(worktreeLookup, machineId, folder, expandHome) : null;
  const linkedFallback = Boolean(fallbackMatch);
  const wsFolder = isGit ? gitInfo.mainRoot : fallbackMatch ? fallbackMatch.mainRoot : folder;
  const checkoutRoot = isGit ? gitInfo.toplevel : fallbackMatch ? fallbackMatch.worktreeRoot : wsFolder;
  const displayPath = abbreviateHome(wsFolder, machineHome);
  const explicitName =
    sp.named &&
    sp.name &&
    !(isGit && gitInfo.linked) &&
    !linkedFallback &&
    (!requireSameFolderForExplicitName || expandMachineFolder(sp.folder || "~", expandHome) === wsFolder)
      ? sp.name
      : null;
  const bucket = ensureBucket(bucketsByKey, spaceIdsByKey, {
    machineId,
    wsFolder,
    displayPath,
    explicitName,
    active,
    space: sp,
    recordFolder: folder,
    gitInfo,
  });
  // Accent identity waits for Git (origin remote) unless the folder is never probed.
  if (gitInfo === undefined && folder !== "~") bucket.gitPending = true;
  if (isGit && gitInfo.originUrl && !bucket.originUrl) bucket.originUrl = gitInfo.originUrl;
  return { gitInfo, isGit, wsFolder, checkoutRoot, linkedFallback, bucket };
}

/**
 * Phase 1: group live spaces and their Sessions into Workspace buckets keyed by canonical
 * Workspace key. A Session lands in the Workspace of its own cwd's Git main checkout (linked
 * worktrees affiliate with their main Workspace; before Git answers, the registry's persisted
 * `worktrees` keep that affiliation across layout switches).
 *
 * - `gitInfo(machine, folder)`: live Git info, `undefined` while unprobed.
 * - `buildSessions(space)`: the space's Session rows (sessions.js `buildWorkspaceSessions`).
 * - `registryEntries`: registry entries before reconciliation (for persisted worktrees).
 * - `homes`: `createMachineHomes(...)`.
 * - `pinnedSessionKeys`: Set of pinned Session tab ids.
 *
 * Returns `{ bucketsByKey, spaceIdsByKey }`; each bucket carries `accentIdentity` (null until settled).
 */
export function collectLiveWorkspaces({
  spaces = [],
  panes = [],
  homes,
  gitInfo = () => undefined,
  buildSessions = () => [],
  registryEntries = [],
  pinnedSessionKeys = new Set(),
} = {}) {
  const bucketsByKey = new Map();
  const spaceIdsByKey = new Map();
  const worktreeLookup = buildKnownWorktreeLookup(registryEntries, (m) => homes.expand(m));
  const gitInfoOf = gitInfo;

  for (const sp of spaces) {
    const machineId = sp.machine ?? null;
    const machineHome = homes.display(machineId);
    const expandHome = homes.expand(machineId);
    const tabs = sp.tabs ?? [];

    if (tabs.length > 0) {
      const builtSessions = buildSessions(sp);
      const anyTabMarkedActive = tabs.some((t) => Boolean(t.active));
      const tabById = new Map(tabs.map((t) => [t.id, t]));

      for (const sess of builtSessions) {
        const cwd = expandMachineFolder(sess.cwd || spaceFolder(sp, panes, expandHome), expandHome) || "~";
        const sessDisplayPath = abbreviateHome(cwd, machineHome);
        const tabObj = tabById.get(sess.tabId);
        const isActiveHere =
          Boolean(sess.focused) ||
          (Boolean(sp.active) && (Boolean(tabObj?.active) || !anyTabMarkedActive));

        const { gitInfo: info, isGit, checkoutRoot, linkedFallback, bucket } = resolveBucketForFolder(
          bucketsByKey,
          spaceIdsByKey,
          {
            gitInfoOf,
            machineId,
            machineHome,
            expandHome,
            worktreeLookup,
            sp,
            folder: cwd,
            active: isActiveHere,
            requireSameFolderForExplicitName: true,
          },
        );

        const resolvedBranch =
          sess.paneBranch ||
          (isGit ? info.branch : null) ||
          (sess.sameAsSpaceFolder ? sess.spaceBranch : null) ||
          null;
        const resolvedDetached = Boolean(
          isGit && info.detached && (!sess.paneBranch || sess.paneBranch === info.branch),
        );
        const linked = Boolean((isGit && info.linked) || linkedFallback);

        const decorateChildTerminals = (value) => ({
          ...value,
          list: (value?.list ?? []).map((child) => ({
            ...child,
            workspaceKey: bucket.key,
            spaceId: sess.spaceId,
            tabId: sess.tabId,
            machine: machineId,
            folder: cwd,
            terminal: child.address,
          })),
        });
        const decoratedSplitPanes = (sess.splitPanes ?? []).map((entry) => {
          const resolvedCwd = expandMachineFolder(entry.cwd || cwd, expandHome) || cwd;
          return {
            ...entry,
            workspaceKey: bucket.key,
            machine: machineId,
            cwd: resolvedCwd,
            folder: resolvedCwd,
            paneCount: Math.max(
              Number(entry.paneCount) || 0,
              Number(sess.paneCount) || 0,
              sess.splitPanes?.length || 1,
            ),
            branch: entry.branch ?? resolvedBranch,
            ...(entry.childTerminals ? { childTerminals: decorateChildTerminals(entry.childTerminals) } : {}),
          };
        });
        const decoratedSplitAgents = decoratedSplitPanes.filter((entry) => entry.isAgent);

        const decoratedSession = {
          ...sess,
          workspaceKey: bucket.key,
          machine: machineId,
          folder: cwd,
          displayPath: sessDisplayPath,
          branch: resolvedBranch,
          detached: resolvedDetached,
          checkoutRoot,
          linked,
          isGit: isGit || linkedFallback || Boolean(resolvedBranch),
          pinned: pinnedSessionKeys?.has(sess.tabId) ?? false,
          splitPanes: decoratedSplitPanes,
          splitAgents: decoratedSplitAgents,
          childTerminals: decorateChildTerminals(sess.childTerminals),
        };

        bucket.sessionRecords.push({
          session: decoratedSession,
          space: sp,
          folder: cwd,
          checkoutRoot,
          gitInfo: isGit ? info : null,
          branch: resolvedBranch,
          detached: resolvedDetached,
          linked,
          active: isActiveHere,
        });
      }
      continue;
    }

    // A space without tabs still holds its Workspace (and checkout) open.
    const folder = spaceFolder(sp, panes, expandHome);
    const { gitInfo: info, isGit, checkoutRoot, linkedFallback, bucket } = resolveBucketForFolder(
      bucketsByKey,
      spaceIdsByKey,
      {
        gitInfoOf,
        machineId,
        machineHome,
        expandHome,
        worktreeLookup,
        sp,
        folder,
        active: Boolean(sp.active),
      },
    );
    const spBranch = typeof sp.branch === "string" && sp.branch.trim() ? sp.branch.trim() : null;
    const branch = (isGit ? info.branch : null) || spBranch || null;
    bucket.emptySpaceRecords.push({
      space: sp,
      folder,
      checkoutRoot,
      gitInfo: isGit ? info : null,
      branch,
      detached: Boolean(isGit && info.detached),
      linked: Boolean((isGit && info.linked) || linkedFallback),
      active: Boolean(sp.active),
    });
  }

  for (const bucket of bucketsByKey.values()) {
    const hasGitTrue =
      bucket.spaceRecords.some((r) => Boolean(r.gitInfo?.isGit)) ||
      bucket.sessionRecords.some((r) => Boolean(r.gitInfo?.isGit || r.branch)) ||
      bucket.emptySpaceRecords.some((r) => Boolean(r.gitInfo?.isGit || r.branch));
    if (hasGitTrue) {
      bucket.isGit = true;
    } else if (
      bucket.spaceRecords.length > 0 &&
      bucket.spaceRecords.every((r) => Boolean(r.gitProbed))
    ) {
      bucket.isGit = false;
    } else {
      bucket.isGit = undefined;
    }
    // Persist only a settled identity: origin known, or Git answered and the host's $HOME is known.
    bucket.accentIdentity =
      bucket.originUrl || (!bucket.gitPending && homes.known(bucket.machine))
        ? canonicalAccentIdentity({
            originUrl: bucket.originUrl,
            folder: bucket.folder,
            home: homes.accent(bucket.machine),
          })
        : null;
  }

  return { bucketsByKey, spaceIdsByKey };
}

/**
 * Machines shown in the tree: local first, then remote machines (sorted) that have live spaces,
 * are known to Herdr, or hold an active (or shown Dormant) Workspace.
 */
export function listTreeMachines({ spaces = [], runtimeMachines = [], remoteMachines = [], registryEntries = [], showDormantWorkspaces = true } = {}) {
  const remoteSet = new Set();
  for (const sp of spaces) {
    if (sp.machine) remoteSet.add(sp.machine);
  }
  for (const m of runtimeMachines) {
    if (m?.name) remoteSet.add(m.name);
  }
  for (const m of remoteMachines) {
    if (m?.name && !m.temporary) remoteSet.add(m.name);
  }
  for (const entry of registryEntries) {
    if (
      entry.machine &&
      (entry.lifecycle === "active" || (entry.lifecycle === "dormant" && showDormantWorkspaces))
    ) {
      remoteSet.add(entry.machine);
    }
  }
  const remoteNames = [...remoteSet].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }));
  return [null, ...remoteNames];
}

const latestFirst = compareByLastStateChange;

const sessionRef = (s) =>
  s ? { tabId: s.tabId, paneId: s.paneId, spaceId: s.spaceId, address: s.agentAddress ?? s.terminal ?? null } : null;

function projectActiveWorkspace(bucket, ctx) {
  const { machineId, machineHome, homes, collapsed, ranks, pinnedWorkspaceKeys, registryByKey, workspaceColors, sessionOrderHold, now } = ctx;
  const hasSessions = bucket.sessionRecords.length > 0;
  const candidateRecords = hasSessions ? bucket.sessionRecords : bucket.emptySpaceRecords;

  const distinctToplevels = new Set();
  const distinctBranches = new Set();
  const hasLinkedCheckout = candidateRecords.some((rec) => Boolean(rec.linked));
  let hasAnyGitInfo = hasLinkedCheckout;
  for (const rec of candidateRecords) {
    if (rec.gitInfo?.isGit) {
      hasAnyGitInfo = true;
      if (rec.gitInfo.toplevel) distinctToplevels.add(rec.gitInfo.toplevel);
    } else if (hasLinkedCheckout) {
      const coFolder = rec.checkoutRoot || rec.folder;
      if (coFolder) distinctToplevels.add(coFolder);
    }
    if (rec.branch) distinctBranches.add(rec.branch);
  }
  if (!hasAnyGitInfo) {
    hasAnyGitInfo = bucket.spaceRecords.some((r) => Boolean(r.gitInfo?.isGit));
  }

  const needsBranchGroups = distinctToplevels.size >= 2 || distinctBranches.size >= 2;
  let inlineBranch = null;
  let inlineDetached = false;
  let branchGroups = [];
  let wsSessions = [];
  let allSessions = [];

  if (!needsBranchGroups) {
    if (distinctBranches.size === 1) {
      inlineBranch = [...distinctBranches][0];
      inlineDetached = candidateRecords.some((r) => r.branch === inlineBranch && r.detached);
    }
    wsSessions = sortSessions(
      bucket.sessionRecords.map((r) => r.session),
      ranks,
      bucket.key,
      sessionOrderHold?.get(bucket.key) ?? null,
    );
    allSessions = wsSessions;
  } else {
    const checkoutMap = new Map();
    for (const rec of candidateRecords) {
      const coFolder = rec.gitInfo?.isGit ? rec.gitInfo.toplevel : (rec.checkoutRoot || rec.folder || bucket.folder);
      const coBranch = rec.branch || rec.gitInfo?.branch || "HEAD";
      const groupId = `${coFolder}\0${coBranch}`;
      if (!checkoutMap.has(groupId)) {
        checkoutMap.set(groupId, {
          folder: coFolder,
          branch: coBranch,
          detached: Boolean(rec.detached),
          linked: Boolean(rec.linked),
          active: Boolean(rec.active),
          primarySpaceId: rec.space.id,
          spaceIds: rec.space.id ? [rec.space.id] : [],
          sessions: rec.session ? [rec.session] : [],
        });
      } else {
        const co = checkoutMap.get(groupId);
        if (rec.session) co.sessions.push(rec.session);
        if (rec.space.id && !co.spaceIds.includes(rec.space.id)) {
          co.spaceIds.push(rec.space.id);
        }
        if (rec.active) {
          co.active = true;
          co.primarySpaceId = rec.space.id;
        }
        if (rec.linked) co.linked = true;
        if (rec.detached) co.detached = true;
      }
    }

    const checkouts = [...checkoutMap.values()];
    const folderCounts = new Map();
    for (const co of checkouts) {
      folderCounts.set(co.folder, (folderCounts.get(co.folder) ?? 0) + 1);
    }
    branchGroups = checkouts.map((co) => {
      const needsBranchSuffix = (folderCounts.get(co.folder) ?? 0) > 1;
      const bgKey = needsBranchSuffix ? `${bucket.key}#${co.folder}@${co.branch}` : `${bucket.key}#${co.folder}`;
      const sessions = sortSessions(co.sessions, ranks, bgKey, sessionOrderHold?.get(bgKey) ?? null);
      return {
        kind: "branch-group",
        key: bgKey,
        workspaceKey: bucket.key,
        machine: bucket.machine,
        folder: co.folder,
        displayPath: abbreviateHome(co.folder, machineHome),
        branch: co.branch,
        detached: co.detached,
        linked: co.linked,
        active: co.active,
        status: aggregateWorkspaceStatus(sessions),
        collapsed: collapsed.branches.has(bgKey),
        primarySpaceId: co.primarySpaceId,
        spaceIds: co.spaceIds,
        pinned: ranks.has(`branch-group:${bgKey}`),
        sessions,
      };
    });
    // Pinned Branch Groups first in pin-list order (ADR 0009), then main checkout before linked
    // worktrees, by branch name.
    branchGroups = sortPinnedFirst(
      branchGroups,
      ranks,
      () => "branch-group",
      (bg) => bg.key,
      (a, b) =>
        Number(a.linked) - Number(b.linked) ||
        a.branch.localeCompare(b.branch, undefined, { sensitivity: "base" }) ||
        a.folder.localeCompare(b.folder, undefined, { sensitivity: "base" }),
    );
    const bgZone = describePinZone(
      bucket.key,
      branchGroups.map((bg) => ({ kind: "branch-group", key: bg.key })),
      ranks,
    );
    branchGroups.forEach((bg, i) => {
      bg.pinZone = bgZone[i];
    });
    allSessions = branchGroups.flatMap((bg) => bg.sessions);
  }
  const isGit = hasAnyGitInfo || Boolean(inlineBranch) || branchGroups.length > 0;

  const regEntry = registryByKey.get(bucket.key);
  const { accentKey, accentCustom } = resolveIdentityAccent(
    regEntry?.accentIdentity ?? bucket.accentIdentity ?? canonicalPathIdentity(bucket.folder, homes.accent(machineId)),
    workspaceColors,
    regEntry?.accentColor ?? null,
  );
  // Linked-worktree Branch Groups always share their main Workspace's accent.
  for (const bg of branchGroups) {
    bg.accentKey = accentKey;
    bg.accentCustom = accentCustom;
  }
  const ws = {
    kind: "workspace",
    key: bucket.key,
    machine: bucket.machine,
    folder: bucket.folder,
    displayPath: bucket.displayPath,
    name: regEntry?.name ?? bucket.name,
    accentKey,
    accentCustom,
    active: bucket.active,
    dormant: false,
    lifecycle: "active",
    status: aggregateWorkspaceStatus(allSessions),
    isGit,
    inlineBranch,
    inlineDetached,
    branchGroups,
    spaceIds: [...new Set(bucket.spaceRecords.map((r) => r.space.id).filter(Boolean))],
    primarySpaceId: bucket.primarySpaceId,
    collapsed: collapsed.workspaces.has(bucket.key),
    pinned: pinnedWorkspaceKeys.has(bucket.key),
    pinnedOrder: regEntry?.pinnedOrder ?? null,
    updateTime: regEntry?.updateTime ?? now,
    sessions: wsSessions,
  };
  return { ws, allSessions };
}

function dockEntriesForActive(ws, allSessions, machineHome) {
  const latestSession = allSessions.length > 0 ? [...allSessions].sort(latestFirst)[0] : null;
  const workspace = {
    key: ws.key,
    name: ws.name,
    folder: ws.folder,
    displayPath: ws.displayPath,
    machine: ws.machine,
    dormant: false,
    active: ws.active,
    status: ws.status,
    isGit: ws.isGit,
    primarySpaceId: ws.primarySpaceId,
    accentKey: ws.accentKey,
    accentCustom: ws.accentCustom,
    inlineBranch: ws.inlineBranch,
    latestSession: sessionRef(latestSession),
  };
  const branchGroups = ws.branchGroups.map((bg) => ({
    key: bg.key,
    workspaceKey: ws.key,
    workspaceName: ws.name,
    branch: bg.branch,
    folder: bg.folder,
    displayPath: bg.displayPath,
    machine: ws.machine,
    status: bg.status,
    accentKey: ws.accentKey,
    accentCustom: ws.accentCustom,
    primarySpaceId: bg.primarySpaceId ?? null,
    latestSession: sessionRef([...bg.sessions].sort(latestFirst)[0]),
  }));
  const sessions = allSessions.map((s) => {
    const sessFolder = s.folder || ws.folder;
    return {
      key: s.tabId,
      tabId: s.tabId,
      spaceId: s.spaceId,
      paneId: s.paneId,
      address: s.agentAddress ?? s.terminal ?? null,
      workspaceKey: ws.key,
      workspaceName: ws.name,
      accentKey: ws.accentKey,
      accentCustom: ws.accentCustom,
      branch: s.branch ?? ws.inlineBranch ?? null,
      folder: sessFolder,
      displayPath: s.displayPath || abbreviateHome(sessFolder, machineHome),
      machine: ws.machine,
      title: s.title,
      genericTitle: Boolean(s.genericTitle),
      status: s.status,
      focused: s.focused,
      lastStateChangeAt: s.lastStateChangeAt ?? null,
      durationMs: s.durationMs ?? null,
      program: s.program
        ? {
            key: s.program.key ?? null,
            name: s.program.name ?? null,
            icon: s.program.icon ?? null,
            tint: Boolean(s.program.tint),
            agent: Boolean(s.program.agent),
          }
        : null,
    };
  });
  return { workspace, branchGroups, sessions };
}

function projectDormantWorkspace(entry, ctx) {
  const { machineId, machineHome, homes, pinnedWorkspaceKeys, workspaceColors, reveal, now } = ctx;
  const displayPath = abbreviateHome(entry.folder, machineHome);
  const { basename } = splitDisplayPath(displayPath);
  const { accentKey, accentCustom } = resolveRegistryEntryAccent(entry, workspaceColors, homes.accent(machineId));
  const ws = {
    kind: "workspace",
    key: entry.key,
    machine: entry.machine ?? null,
    folder: entry.folder,
    displayPath,
    name: entry.name || basename,
    accentKey,
    accentCustom,
    active: false,
    dormant: true,
    lifecycle: "dormant",
    status: null,
    isGit: false,
    inlineBranch: null,
    inlineDetached: false,
    branchGroups: [],
    spaceIds: [],
    primarySpaceId: null,
    collapsed: false,
    pinned: pinnedWorkspaceKeys.has(entry.key),
    pinnedOrder: entry.pinnedOrder ?? null,
    updateTime: entry.updateTime ?? 0,
    sessions: [],
    revealed: entry.key === reveal.key && now < reveal.until,
  };
  const dock = {
    key: ws.key,
    name: ws.name,
    folder: ws.folder,
    displayPath: ws.displayPath,
    machine: ws.machine,
    dormant: true,
    active: false,
    status: null,
    isGit: Boolean(entry.isGit),
    primarySpaceId: null,
    accentKey: ws.accentKey,
    accentCustom: ws.accentCustom,
    inlineBranch: null,
    latestSession: null,
  };
  return { ws, dock };
}

const EMPTY_SET = new Set();

/**
 * Phase 2: the sidebar tree after the registry reconciled the live buckets.
 *
 * - `bucketsByKey`: from `collectLiveWorkspaces`; `activeKeys`: registry keys kept live.
 * - `registryEntries`: registry entries after reconciliation (Dormant Workspaces, names, accents).
 * - `machineIds`: from `listTreeMachines`.
 * - `collapsed`: `{ groups, machines, workspaces, branches }` Sets (UI state).
 * - `pins`: `{ ranks, workspaceKeys }` (pins.js `pinRanks`, pinned Workspace keys).
 * - `reveal`: `{ key, until }` keeps one Dormant Workspace listed while hidden and highlights it.
 * - `sessionOrderHold`: under an Order Hold, a Map of parent key (Workspace or Branch Group) to its
 *   unpinned Session tab ids as last shown; null sorts every parent by Last State Change.
 *
 * Returns `{ machines: [{ id, collapsed, activeWorkspaces, dormantWorkspaces, workspaces, nodes }],
 * activeWorkspaces, dockContext, counts }`. `dormantWorkspaces` lists every Dormant Workspace (for
 * the Narrow Rail); `workspaces` / `nodes` only the shown ones.
 */
export function projectWorkspaceTree({
  bucketsByKey = new Map(),
  activeKeys = EMPTY_SET,
  registryEntries = [],
  machineIds = [null],
  homes,
  showDormantWorkspaces = true,
  collapsed = {},
  pins = {},
  workspaceColors = null,
  reveal = { key: null, until: 0 },
  sessionOrderHold = null,
  now = Date.now(),
} = {}) {
  const collapsedSets = {
    groups: collapsed.groups ?? EMPTY_SET,
    machines: collapsed.machines ?? EMPTY_SET,
    workspaces: collapsed.workspaces ?? EMPTY_SET,
    branches: collapsed.branches ?? EMPTY_SET,
  };
  const ranks = pins.ranks ?? new Map();
  const pinnedWorkspaceKeys = pins.workspaceKeys ?? EMPTY_SET;
  const registryByKey = new Map(registryEntries.map((e) => [e.key, e]));

  const counts = { workspaceCount: 0, dormantCount: 0, sessionCount: 0, blockedCount: 0 };
  const allActiveWorkspaces = [];
  const dockContext = { workspaces: [], sessions: [], branchGroups: [] };

  const machines = machineIds.map((machineId) => {
    const machineHome = homes.display(machineId);
    const ctx = {
      machineId,
      machineHome,
      homes,
      collapsed: collapsedSets,
      ranks,
      pinnedWorkspaceKeys,
      registryByKey,
      workspaceColors,
      reveal,
      sessionOrderHold,
      now,
    };

    const activeWorkspaces = [...bucketsByKey.values()]
      .filter((b) => b.machine === machineId && activeKeys.has(b.key))
      .map((bucket) => {
        const { ws, allSessions } = projectActiveWorkspace(bucket, ctx);
        counts.sessionCount += allSessions.length;
        for (const s of allSessions) {
          if (s.status === "blocked") counts.blockedCount += 1;
        }
        const dock = dockEntriesForActive(ws, allSessions, machineHome);
        dockContext.workspaces.push(dock.workspace);
        dockContext.branchGroups.push(...dock.branchGroups);
        dockContext.sessions.push(...dock.sessions);
        allActiveWorkspaces.push(ws);
        return ws;
      });

    // Dormant Workspaces stay in place in their Directory Group (hidden unless shown or revealed).
    const shownDormant = [];
    const dormantWorkspaces = [];
    for (const entry of registryEntries) {
      if ((entry.machine ?? null) !== machineId) continue;
      if (entry.lifecycle !== "dormant") continue;
      if (activeKeys.has(entry.key)) continue;
      counts.dormantCount += 1;
      const { ws, dock } = projectDormantWorkspace(entry, ctx);
      dockContext.workspaces.push(dock);
      dormantWorkspaces.push(ws);
      if (!showDormantWorkspaces && entry.key !== reveal.key) continue;
      shownDormant.push(ws);
    }

    const workspaces = [...activeWorkspaces, ...shownDormant];
    counts.workspaceCount += workspaces.length;
    const isCollapsed = collapsedSets.machines.has(machineId);
    const nodes = isCollapsed
      ? []
      : buildDirectoryTree(workspaces, { machineId, collapsedGroups: collapsedSets.groups, pinRanks: ranks });
    return { id: machineId, collapsed: isCollapsed, activeWorkspaces, dormantWorkspaces, workspaces, nodes };
  });

  return { machines, activeWorkspaces: allActiveWorkspaces, dockContext, counts };
}

/** Archived Workspaces with display paths abbreviated against their machine's home. */
export function projectArchivedWorkspaces(entries = [], homes) {
  return entries.map((entry) => ({ ...entry, displayPath: abbreviateHome(entry.folder, homes.display(entry.machine)) }));
}
