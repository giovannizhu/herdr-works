// Pure path normalization and single-child Directory Group trie compaction.
// Zero GPUI / Herdr runtime imports.

import { describePinZone, sortPinnedFirst } from "./pin-store.js";

/**
 * Normalize a POSIX-like path, collapsing duplicate slashes and stripping
 * trailing slashes (except root "/").
 */
export function normalizePath(rawPath) {
  if (!rawPath || typeof rawPath !== "string") return "~";
  let cleaned = rawPath.trim().replace(/\\/g, "/");
  if (!cleaned) return "~";
  if (cleaned === "~" || cleaned === "~/") return "~";
  cleaned = cleaned.replace(/\/+/g, "/");
  if (cleaned.length > 1 && cleaned.endsWith("/")) {
    cleaned = cleaned.slice(0, -1);
  }
  return cleaned;
}

/**
 * Replace an exact $HOME prefix with "~".
 */
export function abbreviateHome(rawPath, home) {
  const path = normalizePath(rawPath);
  if (!home || typeof home !== "string") return path;
  const normHome = normalizePath(home);
  if (!normHome || normHome === "/" || normHome === "~") return path;
  if (path === normHome) return "~";
  if (path.startsWith(`${normHome}/`)) {
    return `~${path.slice(normHome.length)}`;
  }
  return path;
}

/**
 * Split a display path into parent directory segments and basename.
 * Examples:
 *   "~"                        -> { parentSegments: [], basename: "~" }
 *   "/"                        -> { parentSegments: [], basename: "/" }
 *   "~/Projects/api"           -> { parentSegments: ["~", "Projects"], basename: "api" }
 *   "/etc/nginx"               -> { parentSegments: ["/", "etc"], basename: "nginx" }
 *   "/Users/alice2/notes"      -> { parentSegments: ["/", "Users", "alice2"], basename: "notes" }
 */
export function splitDisplayPath(displayPath) {
  const p = normalizePath(displayPath);
  if (p === "~" || p === "/") {
    return { parentSegments: [], basename: p };
  }
  if (p.startsWith("~/")) {
    const parts = p.slice(2).split("/").filter(Boolean);
    if (parts.length === 0) return { parentSegments: [], basename: "~" };
    const basename = parts.pop();
    return { parentSegments: ["~", ...parts], basename };
  }
  if (p.startsWith("/")) {
    const parts = p.slice(1).split("/").filter(Boolean);
    if (parts.length === 0) return { parentSegments: [], basename: "/" };
    const basename = parts.pop();
    return { parentSegments: ["/", ...parts], basename };
  }
  const parts = p.split("/").filter(Boolean);
  if (parts.length <= 1) return { parentSegments: [], basename: p };
  const basename = parts.pop();
  return { parentSegments: parts, basename };
}

/**
 * Join compacted trie segments into a human-readable directory label.
 * Preserves leading "/" without producing "//".
 */
export function joinSegments(segments) {
  if (!segments.length) return "";
  if (segments[0] === "/") {
    return segments.length === 1 ? "/" : `/${segments.slice(1).join("/")}`;
  }
  return segments.join("/");
}

function compareAlpha(a, b) {
  return a.localeCompare(b, undefined, { sensitivity: "base" });
}

function countWorkspaces(trieNode) {
  let count = trieNode.workspaces.length;
  for (const child of trieNode.dirs.values()) {
    count += countWorkspaces(child);
  }
  return count;
}

/**
 * Build a compacted tree of DirectoryGroupNode and WorkspaceNode items for one machine.
 */
/**
 * `pinRanks` (from `pinRanks(pins)`) lifts pinned Workspaces to the top of their own Directory
 * Group in pin-list order (ADR 0009); each Workspace gets a `pinZone` drop-target record.
 */
export function buildDirectoryTree(workspaces, { machineId, collapsedGroups, pinRanks = new Map() }) {
  const root = { segment: "", dirs: new Map(), workspaces: [] };

  for (const ws of workspaces) {
    const { parentSegments } = splitDisplayPath(ws.displayPath);
    let cursor = root;
    for (const seg of parentSegments) {
      if (!cursor.dirs.has(seg)) {
        cursor.dirs.set(seg, { segment: seg, dirs: new Map(), workspaces: [] });
      }
      cursor = cursor.dirs.get(seg);
    }
    cursor.workspaces.push(ws);
  }

  function compactDirNode(node, prefixSegments, depth) {
    const mergedSegments = [node.segment];
    let current = node;
    while (current.workspaces.length === 0 && current.dirs.size === 1) {
      const [onlyChild] = current.dirs.values();
      mergedSegments.push(onlyChild.segment);
      current = onlyChild;
    }

    const fullSegments = [...prefixSegments, ...mergedSegments];
    const fullPath = joinSegments(fullSegments);
    const label = joinSegments(mergedSegments);
    const key = `${machineId ?? "local"}:${fullPath}`;
    const collapsed = collapsedGroups.has(key);
    const totalWorkspaces = countWorkspaces(current);

    const children = collapsed
      ? []
      : projectChildren(current, fullSegments, depth + 1, key);

    return {
      kind: "directory-group",
      key,
      machine: machineId ?? null,
      label,
      fullPath,
      depth,
      collapsed,
      totalWorkspaces,
      children,
    };
  }

  function projectChildren(trieNode, prefixSegments, depth, parentKey) {
    const sorted = sortPinnedFirst(
      trieNode.workspaces,
      pinRanks,
      () => "workspace",
      (ws) => ws.key,
      (a, b) =>
        Number(Boolean(a.dormant)) - Number(Boolean(b.dormant)) ||
        compareAlpha(a.name, b.name) ||
        compareAlpha(a.key, b.key),
    );
    const zone = describePinZone(
      parentKey,
      sorted.map((ws) => ({ kind: "workspace", key: ws.key })),
      pinRanks,
    );
    const directWorkspaces = sorted.map((ws, i) => ({ ...ws, depth, pinZone: zone[i] }));

    const dirGroups = [...trieNode.dirs.values()]
      .map((child) => compactDirNode(child, prefixSegments, depth))
      .sort((a, b) => compareAlpha(a.label, b.label));

    return [...directWorkspaces, ...dirGroups];
  }

  // If absolute root "/" has no direct Workspaces of its own, promote its top-level
  // directories ("/etc", "/Users/...") to depth 0 so we don't waste a tree level on "/".
  const slashNode = root.dirs.get("/");
  if (slashNode && slashNode.workspaces.length === 0 && slashNode.dirs.size > 1) {
    root.dirs.delete("/");
    for (const [seg, child] of slashNode.dirs.entries()) {
      const promotedSeg = `/${seg}`;
      root.dirs.set(promotedSeg, { ...child, segment: promotedSeg });
    }
  }

  return projectChildren(root, [], 0, `${machineId ?? "local"}:`);
}
