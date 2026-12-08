// Asynchronous Git repository, canonical common-dir, and branch resolver.
// Zero GPUI / Herdr runtime imports; all host I/O arrives via injected ports.

import { normalizePath } from "./path-tree.js";

export const MAX_GIT_CONCURRENCY = 6;
export const DEFAULT_REFRESH_INTERVAL_MS = 15_000;
export const MAX_LOCAL_WATCHES = 32;
export const DEFAULT_LOCAL_GIT_TIMEOUT_MS = 5_000;
export const DEFAULT_REMOTE_GIT_TIMEOUT_MS = 10_000;
export const DEFAULT_STALE_INFLIGHT_MS = 15_000;

export function gitPlaceKey(machine, folder) {
  return JSON.stringify([machine ?? null, normalizePath(folder)]);
}

function collapseDotSegments(rawPath) {
  const cleaned = String(rawPath ?? "").trim().replace(/\\/g, "/");
  if (!cleaned) return "";
  const isAbsUnix = cleaned.startsWith("/");
  const winMatch = cleaned.match(/^([A-Za-z]:)(\/.*)?$/);
  const prefix = isAbsUnix ? "/" : winMatch ? `${winMatch[1]}/` : "";
  const rest = isAbsUnix ? cleaned.slice(1) : winMatch ? (winMatch[2] ?? "").replace(/^\/+/, "") : cleaned;
  const parts = rest.split("/");
  const stack = [];
  for (const part of parts) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (stack.length > 0 && stack[stack.length - 1] !== "..") {
        stack.pop();
      } else if (!prefix) {
        stack.push("..");
      }
    } else {
      stack.push(part);
    }
  }
  if (!prefix) return stack.join("/") || ".";
  return stack.length > 0 ? `${prefix}${stack.join("/")}` : prefix.length > 1 ? prefix.slice(0, -1) : "/";
}

/**
 * Resolve a path returned by `git rev-parse` (which may be relative to `cwd`
 * on Git < 2.31 without `--path-format=absolute`) into a normalized absolute path.
 */
export function resolveGitPath(cwd, rawPath) {
  const trimmed = typeof rawPath === "string" ? rawPath.trim().replace(/\\/g, "/") : "";
  const normCwd = normalizePath(cwd);
  if (!trimmed) return normCwd;
  if (trimmed.startsWith("/") || /^[A-Za-z]:\//.test(trimmed)) {
    return normalizePath(collapseDotSegments(trimmed));
  }
  const base = normCwd === "/" ? "" : normCwd;
  return normalizePath(collapseDotSegments(`${base}/${trimmed}`));
}

/**
 * Reconstruct the physical working directory from Git's physical `--show-toplevel`,
 * `--show-cdup` (empty at toplevel, or `../` repeated N times for subdirectories),
 * and the logical `folder` passed as `cwd`. This ensures relative `--git-common-dir`
 * and `--git-dir` paths resolve against the physical path even when `folder` traverses
 * a symlink (e.g. macOS `/tmp/repo` -> `/private/tmp/repo`).
 */
export function reconstructPhysicalCwd(toplevel, cdup, folder) {
  const normTop = normalizePath(toplevel);
  const normFolder = normalizePath(folder);
  if (!normTop) return normFolder;
  const trimmedCdup = typeof cdup === "string" ? cdup.trim().replace(/\\/g, "/") : "";
  if (!trimmedCdup) return normTop;
  const depth = trimmedCdup.split("/").filter((seg) => seg === "..").length;
  if (depth <= 0) return normTop;
  const folderParts = normFolder.split("/").filter(Boolean);
  if (folderParts.length < depth) return normFolder;
  const tail = folderParts.slice(-depth).join("/");
  return normalizePath(normTop === "/" ? `/${tail}` : `${normTop}/${tail}`);
}

/**
 * Derive the canonical main repository root from Git's absolute `--git-common-dir`.
 * - Standard repo: `<mainRoot>/.git` -> `<mainRoot>`
 * - Hidden bare repo: `<mainRoot>/.bare` -> `<mainRoot>`
 * - Bare repo: `<mainRoot>.git` -> `<mainRoot>`
 */
export function deriveMainRoot(commonDir, toplevel) {
  const normCommon = normalizePath(commonDir);
  const normTop = normalizePath(toplevel);
  if (!normCommon || normCommon === "~") return normTop;
  if (normCommon.endsWith("/.git")) {
    return normCommon.slice(0, -5) || "/";
  }
  if (normCommon.endsWith("/.bare")) {
    return normCommon.slice(0, -6) || "/";
  }
  if (normCommon.endsWith(".git") && normCommon.length > 4) {
    return normCommon.slice(0, -4);
  }
  return normTop || normCommon;
}

function isNotAGitRepoError(stderr = "") {
  return /not a git repository/i.test(stderr);
}

function sameGitInfo(a, b) {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.isGit === b.isGit &&
    a.toplevel === b.toplevel &&
    a.commonDir === b.commonDir &&
    a.gitDir === b.gitDir &&
    a.mainRoot === b.mainRoot &&
    a.branch === b.branch &&
    a.detached === b.detached &&
    a.linked === b.linked &&
    (a.originUrl ?? null) === (b.originUrl ?? null)
  );
}

export function createGitResolver(host = {}, options = {}) {
  const maxConcurrency = Math.max(1, options.maxConcurrency ?? MAX_GIT_CONCURRENCY);
  const refreshIntervalMs = Math.max(1000, options.refreshIntervalMs ?? DEFAULT_REFRESH_INTERVAL_MS);
  const localTimeoutMs = Math.max(1, options.localTimeoutMs ?? DEFAULT_LOCAL_GIT_TIMEOUT_MS);
  const remoteTimeoutMs = Math.max(1, options.remoteTimeoutMs ?? DEFAULT_REMOTE_GIT_TIMEOUT_MS);
  const staleInflightMs = Math.max(
    1,
    options.staleInflightMs ?? Math.max(DEFAULT_STALE_INFLIGHT_MS, Math.max(localTimeoutMs, remoteTimeoutMs) + 2000),
  );

  // placeKey -> { isGit: false } | { isGit: true, toplevel, commonDir, gitDir, mainRoot, branch, detached, linked, originUrl }
  const cache = new Map();
  // placeKey -> timestamp of last attempted check
  const checkedAt = new Map();
  // placeKey -> transient failure (unreachable remote, timeout, etc.) that should retry
  const unsure = new Set();
  // placeKey -> { promise, startedAt, abandoned, releaseSlotOnce }
  const inflight = new Map();
  // watchPath -> { handle, active: boolean }
  const watches = new Map();
  // placeKey -> { machine, folder } currently known in snapshot
  let activePlaces = new Map();
  // machineName -> boolean (whether layout was "ready" on last refresh)
  const machineReady = new Map();
  let closed = false;
  let activeSlots = 0;
  const slotQueue = [];

  function acquireSlot(record, onGrant) {
    if (activeSlots < maxConcurrency) {
      activeSlots += 1;
      onGrant(record.startedAt);
      return Promise.resolve(true);
    }
    return new Promise((resolve) => {
      const waiter = { resolve, onGrant, cancelled: false };
      record.cancelWaiter = () => {
        if (waiter.cancelled) return;
        waiter.cancelled = true;
        const idx = slotQueue.indexOf(waiter);
        if (idx >= 0) slotQueue.splice(idx, 1);
        resolve(false);
      };
      slotQueue.push(waiter);
    });
  }

  function releaseSlot(grantNow) {
    while (slotQueue.length > 0) {
      const waiter = slotQueue.shift();
      if (waiter.cancelled) continue;
      waiter.onGrant(grantNow);
      waiter.resolve(true);
      return;
    }
    activeSlots = Math.max(0, activeSlots - 1);
  }

  function evictStaleInflight(now = Date.now()) {
    const currentNow = Number.isFinite(now) ? now : Date.now();
    for (const [key, record] of [...inflight.entries()]) {
      if (currentNow - record.startedAt >= staleInflightMs) {
        record.abandoned = true;
        inflight.delete(key);
        record.releaseSlotOnce(currentNow);
      }
    }
  }

  async function probePlace(machine, folder, isCancelled = null) {
    if (!host.exec) return null;
    const timeout = machine ? remoteTimeoutMs : localTimeoutMs;
    const opts = machine
      ? { cwd: folder, on: machine, timeout }
      : { cwd: folder, on: null, timeout };

    const rev = await host.exec(
      "git",
      ["rev-parse", "--show-toplevel", "--show-cdup", "--git-common-dir", "--git-dir"],
      opts,
    );
    if (isCancelled?.()) return null;
    if (rev.code !== 0) {
      if (isNotAGitRepoError(rev.stderr)) {
        return { isGit: false };
      }
      throw new Error(rev.stderr || `git rev-parse failed (${rev.code})`);
    }

    const rawLines = (rev.stdout ?? "").replace(/\r?\n$/, "").split(/\r?\n/);
    let rawToplevel = "";
    let rawCdup = "";
    let rawCommonDir = "";
    let rawGitDir = "";
    if (rawLines.length >= 4) {
      rawToplevel = rawLines[0].trim();
      rawCdup = rawLines[1].trim();
      rawCommonDir = rawLines[2].trim();
      rawGitDir = rawLines[3].trim();
    } else {
      const compact = rawLines.map((l) => l.trim()).filter(Boolean);
      rawToplevel = compact[0] ?? "";
      rawCommonDir = compact[1] ?? "";
      rawGitDir = compact[2] ?? "";
    }

    const toplevel = rawToplevel ? resolveGitPath(folder, rawToplevel) : normalizePath(folder);
    const physicalCwd = rawLines.length >= 4
      ? reconstructPhysicalCwd(toplevel, rawCdup, folder)
      : toplevel;
    const commonDir = rawCommonDir
      ? resolveGitPath(physicalCwd, rawCommonDir)
      : normalizePath(`${toplevel}/.git`);
    const gitDir = rawGitDir ? resolveGitPath(physicalCwd, rawGitDir) : commonDir;
    const mainRoot = deriveMainRoot(commonDir, toplevel);
    const linked = gitDir !== commonDir || toplevel !== mainRoot;

    let branch = null;
    let detached = false;
    const sym = await host.exec("git", ["symbolic-ref", "--short", "HEAD"], opts);
    if (isCancelled?.()) return null;
    if (sym.code === 0 && (sym.stdout ?? "").trim()) {
      branch = sym.stdout.trim();
    } else {
      const sha = await host.exec("git", ["rev-parse", "--short", "HEAD"], opts);
      if (isCancelled?.()) return null;
      if (sha.code === 0 && (sha.stdout ?? "").trim()) {
        branch = sha.stdout.trim();
        detached = true;
      } else {
        branch = "HEAD";
        detached = true;
      }
    }

    // Same slot, sequential: the `origin` remote feeds the cross-device Workspace Accent identity.
    let originUrl = null;
    try {
      const origin = await host.exec("git", ["config", "--get", "remote.origin.url"], opts);
      if (isCancelled?.()) return null;
      if (origin.code === 0 && (origin.stdout ?? "").trim()) originUrl = origin.stdout.trim();
    } catch {
      originUrl = null;
    }

    return {
      isGit: true,
      toplevel,
      commonDir,
      gitDir,
      mainRoot,
      branch,
      detached,
      linked,
      originUrl,
    };
  }

  function get(machine, folder) {
    if (!folder || folder === "~") return undefined;
    return cache.get(gitPlaceKey(machine, folder));
  }

  async function resolvePlace(place, now = Date.now(), onUpdate) {
    const currentNow = Number.isFinite(now) ? now : Date.now();
    evictStaleInflight(currentNow);
    const key = gitPlaceKey(place.machine, place.folder);
    const existing = inflight.get(key);
    if (existing) {
      return existing.promise;
    }

    let hasSlot = false;
    let slotReleased = false;
    const record = {
      promise: null,
      startedAt: currentNow,
      abandoned: false,
      cancelWaiter: null,
      releaseSlotOnce(grantNow = currentNow) {
        if (slotReleased) return;
        slotReleased = true;
        if (!hasSlot) {
          record.cancelWaiter?.();
          return;
        }
        releaseSlot(grantNow);
      },
    };

    const wallStart = Date.now();
    const promise = (async () => {
      const acquired = await acquireSlot(record, (grantNow) => {
        hasSlot = true;
        if (Number.isFinite(grantNow)) {
          record.startedAt = Math.max(record.startedAt, grantNow);
        }
      });
      try {
        if (closed || record.abandoned || !acquired) return false;
        checkedAt.set(key, record.startedAt);
        const info = await probePlace(
          place.machine,
          place.folder,
          () => closed || record.abandoned,
        );
        if (closed || record.abandoned || !info) return false;
        unsure.delete(key);
        const prev = cache.get(key);
        if (!sameGitInfo(prev, info)) {
          cache.set(key, info);
          onUpdate?.();
          host.onChange?.();
          return true;
        }
        return false;
      } catch {
        if (closed || record.abandoned) return false;
        // Transient failure (e.g. remote host offline/timeout): preserve any last-known
        // cached Git info without blocking local rendering, and mark unsure for retry.
        unsure.add(key);
        return false;
      } finally {
        const elapsed = Math.max(0, Date.now() - wallStart);
        record.releaseSlotOnce(record.startedAt + elapsed);
        if (inflight.get(key) === record) {
          inflight.delete(key);
        }
      }
    })();

    record.promise = promise;
    inflight.set(key, record);
    return promise;
  }

  function isDue(key, now, { force = false, visible = true } = {}) {
    if (force) return true;
    if (!cache.has(key) && !unsure.has(key)) return true;
    if (!visible) return false;
    const last = checkedAt.get(key) ?? 0;
    if (now - last < refreshIntervalMs) return false;
    const entry = cache.get(key);
    return Boolean(entry?.isGit || unsure.has(key));
  }

  function collectDesiredLocalWatchPaths() {
    const desired = new Set();
    for (const [key, place] of activePlaces.entries()) {
      if (place.machine !== null) continue;
      const info = cache.get(key);
      if (!info?.isGit) continue;
      if (info.commonDir) desired.add(info.commonDir);
      if (
        info.gitDir &&
        info.gitDir !== info.commonDir &&
        (!info.commonDir || !info.gitDir.startsWith(`${info.commonDir}/`))
      ) {
        desired.add(info.gitDir);
      }
    }
    return desired;
  }

  function placesMatchingWatchPath(watchPath) {
    const matched = [];
    for (const [key, place] of activePlaces.entries()) {
      if (place.machine !== null) continue;
      const info = cache.get(key);
      if (!info?.isGit) continue;
      if (info.commonDir === watchPath || info.gitDir === watchPath) {
        matched.push({ ...place, key });
      }
    }
    return matched;
  }

  function startWatch(watchPath, spawn) {
    if (closed || !host.watchFolder || watches.has(watchPath)) return;
    if (watches.size >= MAX_LOCAL_WATCHES) return;

    let handle;
    try {
      handle = host.watchFolder(watchPath);
    } catch {
      return;
    }
    if (!handle) return;

    const entry = { handle, active: true };
    watches.set(watchPath, entry);

    const launch =
      typeof spawn === "function"
        ? spawn
        : (task) => {
            Promise.resolve().then(() => task(() => {}));
          };

    launch(async (notify) => {
      try {
        while (!closed && entry.active && watches.get(watchPath) === entry) {
          await entry.handle;
          if (closed || !entry.active || watches.get(watchPath) !== entry) return;

          const matched = placesMatchingWatchPath(watchPath);
          if (matched.length === 0) break;

          // Re-arm watch immediately so rapid consecutive checkouts aren't missed.
          let nextHandle = null;
          try {
            nextHandle = host.watchFolder(watchPath);
          } catch {
            nextHandle = null;
          }
          if (nextHandle && !closed && entry.active && watches.get(watchPath) === entry) {
            entry.handle = nextHandle;
          } else {
            entry.active = false;
          }

          await Promise.all(
            matched.map((item) => resolvePlace(item, Date.now(), notify)),
          );

          if (!nextHandle) break;
        }
      } catch {
        // Watch failed or was cancelled; low-frequency visible refresh remains as fallback.
      }
      if (watches.get(watchPath) === entry) {
        watches.delete(watchPath);
      }
    });
  }

  function syncWatches(spawn) {
    if (closed || !host.watchFolder) return;
    const desired = collectDesiredLocalWatchPaths();
    for (const [watchPath, entry] of watches.entries()) {
      if (!desired.has(watchPath)) {
        entry.active = false;
        watches.delete(watchPath);
        try {
          entry.handle?.cancel?.();
        } catch {}
      }
    }
    for (const watchPath of desired) {
      if (!watches.has(watchPath)) {
        startWatch(watchPath, spawn);
      }
    }
  }

  function findReconnectedMachines(runtimeMachines = []) {
    const reconnected = new Set();
    for (const m of runtimeMachines) {
      if (!m?.name) continue;
      const ready = m.layout === "ready";
      if (ready && machineReady.get(m.name) === false) {
        reconnected.add(m.name);
      }
    }
    return reconnected;
  }

  function recordMachineStates(runtimeMachines = []) {
    for (const m of runtimeMachines) {
      if (!m?.name) continue;
      machineReady.set(m.name, m.layout === "ready");
    }
  }

  function needsRefresh(places, { runtimeMachines = [], now = Date.now() } = {}) {
    if (closed || !host.exec) return false;
    evictStaleInflight(now);
    const reconnected = findReconnectedMachines(runtimeMachines);
    const nextKeys = new Set();
    for (const p of places) {
      if (!p.folder || p.folder === "~") continue;
      const key = gitPlaceKey(p.machine, p.folder);
      nextKeys.add(key);
      if (!inflight.has(key)) {
        if (!cache.has(key) && !unsure.has(key)) return true;
        if (p.machine && reconnected.has(p.machine)) return true;
      }
    }
    for (const key of activePlaces.keys()) {
      if (!nextKeys.has(key)) return true;
    }
    return false;
  }

  async function refreshPlaces(
    places,
    { now = Date.now(), visible = true, force = false, runtimeMachines = [], onUpdate, spawn } = {},
  ) {
    if (closed || !host.exec) return false;
    evictStaleInflight(now);

    const reconnected = findReconnectedMachines(runtimeMachines);
    recordMachineStates(runtimeMachines);

    const nextActive = new Map();
    const duePlaces = [];
    for (const p of places) {
      if (!p.folder || p.folder === "~") continue;
      const key = gitPlaceKey(p.machine, p.folder);
      if (nextActive.has(key)) continue;
      const normFolder = normalizePath(p.folder);
      nextActive.set(key, { machine: p.machine ?? null, folder: normFolder });
      const forcePlace = force || Boolean(p.machine && reconnected.has(p.machine));
      if (isDue(key, now, { force: forcePlace, visible })) {
        duePlaces.push({ machine: p.machine ?? null, folder: normFolder, key });
      }
    }
    activePlaces = nextActive;

    // Prune cache entries for folders no longer open in any space.
    for (const key of cache.keys()) {
      if (!activePlaces.has(key)) {
        cache.delete(key);
        checkedAt.delete(key);
        unsure.delete(key);
      }
    }
    syncWatches(spawn);

    if (duePlaces.length === 0) return false;

    // Resolve local folders before remote ones so slow remote hosts never starve local slots.
    duePlaces.sort((a, b) => Number(a.machine !== null) - Number(b.machine !== null));

    const results = await Promise.all(
      duePlaces.map(async (item) => {
        const changed = await resolvePlace(item, now, onUpdate);
        if (changed && item.machine === null) {
          syncWatches(spawn);
        }
        return changed;
      }),
    );
    syncWatches(spawn);
    return results.some(Boolean);
  }

  function close() {
    closed = true;
    for (const [key, record] of [...inflight.entries()]) {
      record.abandoned = true;
      inflight.delete(key);
      record.releaseSlotOnce();
    }
    for (const entry of watches.values()) {
      entry.active = false;
      try {
        entry.handle?.cancel?.();
      } catch {}
    }
    watches.clear();
  }

  return {
    get,
    needsRefresh,
    refreshPlaces,
    close,
    getActiveWatchPaths() {
      return [...watches.keys()];
    },
  };
}
