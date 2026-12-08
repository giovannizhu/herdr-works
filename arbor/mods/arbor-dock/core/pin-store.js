// Pin Store (see arbor/GLOSSARY.md): the one GPUI-free owner of Pinned Items and Pin Slots.
// One manually ordered pin list holds Workspaces, Branch Groups, and Sessions (ADR 0009). The
// Focus Dock shows the whole list; the sidebar lifts each Pinned Item to the top of its own
// parent (Directory Group, Workspace, or Branch Group) in pin-list order.
//
// The live list is the window-wide `herdr-works.arbor.pins` shared value, and only a Pin Store writes it
// (compare-before-write). The one durable record is the Workspace registry's `pins` list, which
// the sidebar persists through the optional `persist` port; the dock has no durable port of its
// own and migrates its legacy localStorage copy into the shared list once (ADR 0011).
// Mirrored byte-for-byte in arbor-sidebar and arbor-dock.

export const PINS_SHARED_KEY = "herdr-works.arbor.pins";
export const PIN_KINDS = Object.freeze(["workspace", "branch-group", "session"]);

const str = (v) => (typeof v === "string" && v.trim() ? v.trim() : null);

/** Stable identity of a pin across the list: `<kind>:<key>`. */
export function pinId(kind, key) {
  return `${kind}:${key}`;
}

const idOf = (p) => pinId(p.kind, p.key);

export function normalizePinEntry(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const key = str(raw.key);
  if (!key) return null;
  if (raw.kind === "workspace") return { kind: "workspace", key };
  if (raw.kind === "branch-group") {
    return {
      kind: "branch-group",
      key,
      workspaceKey: str(raw.workspaceKey),
      folder: str(raw.folder),
      branch: str(raw.branch),
      machine: str(raw.machine),
    };
  }
  if (raw.kind === "session") {
    return {
      kind: "session",
      key,
      tabId: str(raw.tabId) ?? key,
      spaceId: str(raw.spaceId),
      paneId: str(raw.paneId),
      workspaceKey: str(raw.workspaceKey),
      address: str(raw.address),
      title: str(raw.title),
    };
  }
  return null;
}

export function normalizePinList(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  const seen = new Set();
  for (const item of raw) {
    const norm = normalizePinEntry(item);
    if (!norm) continue;
    const id = idOf(norm);
    if (seen.has(id)) continue;
    seen.add(id);
    out.push(norm);
  }
  return out;
}

/**
 * The pin entry for anything pinnable: a pin entry, a sidebar row, a Focus Dock pill, or a drag
 * source. Sessions are keyed by tab id; Workspaces by Workspace key.
 */
export function toPinEntry(item) {
  if (!item || typeof item !== "object") return null;
  if (item.kind === "workspace") return normalizePinEntry({ kind: "workspace", key: item.key ?? item.workspaceKey });
  if (item.kind === "branch-group") return normalizePinEntry(item);
  if (item.kind === "session") {
    const key = item.tabId ?? item.key;
    return normalizePinEntry({
      kind: "session",
      key,
      tabId: item.tabId ?? key,
      spaceId: item.spaceId,
      paneId: item.paneId,
      workspaceKey: item.workspaceKey,
      address: item.address ?? item.agentAddress ?? item.terminal,
      title: item.title ?? item.label,
    });
  }
  return null;
}

/** `Map<pinId, index>` over the shared pin list. */
export function pinRanks(pins) {
  const ranks = new Map();
  normalizePinList(pins).forEach((p, i) => ranks.set(idOf(p), i));
  return ranks;
}

/**
 * Order one parent's children: Pinned Items first in pin-list order, then the rest in the order
 * `compareUnpinned` gives (activity, name, …). Never reorders pinned items by activity.
 */
export function sortPinnedFirst(items, ranks, kindOf, keyOf, compareUnpinned) {
  const rankOf = (it) => ranks.get(pinId(kindOf(it), keyOf(it)));
  return [...items].sort((a, b) => {
    const ra = rankOf(a);
    const rb = rankOf(b);
    const pa = ra !== undefined;
    const pb = rb !== undefined;
    if (pa && pb) return ra - rb;
    if (pa !== pb) return pa ? -1 : 1;
    return compareUnpinned(a, b);
  });
}

/**
 * Drop-target context for each child row of one parent, in rendered order: whether it is pinned,
 * whether it is the first unpinned row (dropping "before" it lands at the end of the pinned
 * zone), and whether it is the parent's last row. `children` are `{ kind, key }` already
 * ordered by `sortPinnedFirst`.
 */
export function describePinZone(parentKey, children, ranks) {
  const pinnedSiblingIds = children.map((c) => pinId(c.kind, c.key)).filter((id) => ranks.has(id));
  let seenUnpinned = false;
  return children.map((c, i) => {
    const pinned = ranks.has(pinId(c.kind, c.key));
    const firstUnpinned = !pinned && !seenUnpinned;
    if (!pinned) seenUnpinned = true;
    const last = i === children.length - 1;
    return { parentKey, kind: c.kind, key: c.key, pinned, firstUnpinned, last, pinnedSiblingIds };
  });
}

function sameOrder(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (idOf(a[i]) !== idOf(b[i])) return false;
  }
  return true;
}

// Insert `entry` at raw Pin Slot `slot` (0..length; null = end), or move it there when already
// pinned (refreshing its fields). Slots count positions in the list before the move.
function insertAtSlot(list, entry, slot) {
  const at = (n) => (slot === null || slot === undefined ? n : Math.max(0, Math.min(n, slot)));
  const existingIdx = list.findIndex((p) => idOf(p) === idOf(entry));
  if (existingIdx === -1) {
    const idx = at(list.length);
    return [...list.slice(0, idx), entry, ...list.slice(idx)];
  }
  const clamped = at(list.length);
  const target = clamped > existingIdx ? clamped - 1 : clamped;
  const without = list.filter((_, idx) => idx !== existingIdx);
  const bounded = Math.max(0, Math.min(without.length, target));
  return [...without.slice(0, bounded), { ...list[existingIdx], ...entry }, ...without.slice(bounded)];
}

// Sidebar drag of `item` onto sibling `target` (a `describePinZone` record) at `place`
// ("before" | "after"), ADR 0009. Returns the next list, or null when it changes nothing or is
// refused (cross-parent drags are refused).
// - Onto a pinned row: pin `item` (if needed) right before / after it.
// - Before the first unpinned row: pin `item` at the end of that parent's pinned zone.
// - Anywhere else in the unpinned zone: unpin `item` (unpinned rows keep their own order).
function dropInParent(list, { item, itemParentKey, target, place }) {
  const entry = normalizePinEntry(item);
  if (!entry || !target || target.parentKey !== itemParentKey) return null;
  const itemId = idOf(entry);
  const targetId = pinId(target.kind, target.key);
  if (itemId === targetId) return null;
  const wasPinned = list.some((p) => idOf(p) === itemId);
  const rest = list.filter((p) => idOf(p) !== itemId);

  // A drop that leaves the parent's own pinned order as it was changes nothing, even if a plain
  // splice would shuffle it past another parent's pins in the shared list.
  const siblingIds = target.pinnedSiblingIds ?? [];
  if (wasPinned && siblingIds.includes(itemId)) {
    const others = siblingIds.filter((id) => id !== itemId);
    let want = null;
    if (target.pinned) {
      const at = others.indexOf(targetId);
      want = [...others];
      want.splice(place === "after" ? at + 1 : at, 0, itemId);
    } else if (target.firstUnpinned && place === "before") {
      want = [...others, itemId];
    }
    if (want && want.join("\n") === siblingIds.join("\n")) return null;
  }

  if (target.pinned) {
    const at = rest.findIndex((p) => idOf(p) === targetId);
    if (at < 0) return null;
    const next = [...rest];
    next.splice(place === "after" ? at + 1 : at, 0, entry);
    return next;
  }
  if (target.firstUnpinned && place === "before") {
    const lastId = siblingIds.filter((id) => id !== itemId).at(-1);
    const at = lastId ? rest.findIndex((p) => idOf(p) === lastId) : -1;
    const next = [...rest];
    if (at >= 0) next.splice(at + 1, 0, entry);
    else next.push(entry);
    return next;
  }
  return wasPinned ? rest : null;
}

// A merge consumed Session tab `sourceTabId` into `target`: a pinned source hands its exact slot
// to the surviving Session; when both were pinned the target keeps its own slot.
function reconcileMerge(list, sourceTabId, target) {
  const targetTabId = target?.tabId ?? null;
  if (!sourceTabId || !targetTabId || sourceTabId === targetTabId) return list;
  const srcIdx = list.findIndex((p) => p.kind === "session" && p.key === sourceTabId);
  if (srcIdx === -1) return list;
  if (list.some((p) => p.kind === "session" && p.key === targetTabId)) {
    return list.filter((_, idx) => idx !== srcIdx);
  }
  const inherited = toPinEntry({ ...target, kind: "session", tabId: targetTabId });
  return [...list.slice(0, srcIdx), inherited, ...list.slice(srcIdx + 1)];
}

/** The next list for one pin operation (pure). Unknown or invalid ops return `list` unchanged. */
function nextPins(list, op, canPin) {
  switch (op?.type) {
    case "pin": {
      const entry = toPinEntry(op.item);
      if (!entry) return list;
      const pinned = list.some((p) => idOf(p) === idOf(entry));
      if (!pinned && !canPin(entry)) return list;
      return insertAtSlot(list, entry, op.slot ?? null);
    }
    case "unpin":
      return list.filter((p) => !(p.kind === op.kind && p.key === op.key));
    case "toggle": {
      const entry = toPinEntry(op.item);
      if (!entry) return list;
      if (list.some((p) => idOf(p) === idOf(entry))) return list.filter((p) => idOf(p) !== idOf(entry));
      return canPin(entry) ? [...list, entry] : list;
    }
    case "moveToSlot": {
      const from = op.from;
      if (!Number.isInteger(from) || from < 0 || from >= list.length) return list;
      return insertAtSlot(list, list[from], op.slot ?? null);
    }
    case "dropInParent":
      return dropInParent(list, op) ?? list;
    case "reconcileMerge":
      return reconcileMerge(list, op.sourceTabId, op.target);
    case "forgetWorkspace":
      return list.filter(
        (p) => !(p.kind === "workspace" && p.key === op.workspaceKey) && p.workspaceKey !== op.workspaceKey,
      );
    case "hydrate":
      // Durable or legacy pins join after the live ones, which win on conflicts.
      return normalizePinList([...list, ...normalizePinList(op.pins)]);
    default:
      return list;
  }
}

/**
 * Create the Pin Store for one mod instance.
 *
 * Ports:
 * - `readShared()` / `setShared(list)`: the live `herdr-works.arbor.pins` value.
 * - `persist(list)` (optional, sidebar only): write the list into the Workspace registry. Called
 *   whenever the live list differs from what this store last persisted, including changes made
 *   by another region.
 * - `legacy` (optional, dock only): `{ read(), clear() }` over the old localStorage copy, merged
 *   into the live list once and then cleared. Nothing writes it again.
 * - `canPin(entry)` (optional): refuse new pins (e.g. archived Workspaces).
 *
 * Ops (`apply(op)`), each with `type`:
 * - `pin` `{ item, slot? }`: pin at raw Pin Slot `slot` (null = end), or move an already
 *   pinned item there. `item` may be a pin entry, sidebar row, dock pill, or drag source.
 * - `unpin` `{ kind, key }`; `toggle` `{ item }` (appends at the end when pinning).
 * - `moveToSlot` `{ from, slot }`: move the pin at index `from` to raw Pin Slot `slot`.
 * - `dropInParent` `{ item, itemParentKey, target, place }`: a sidebar drag (ADR 0009).
 * - `reconcileMerge` `{ sourceTabId, target }`: a merge consumed the source Session tab.
 * - `forgetWorkspace` `{ workspaceKey }`: drop a Workspace and every pin inside it.
 * - `hydrate` `{ pins }`: merge durable pins after the live ones.
 *
 * `apply` returns `{ pins, changed, pinned }` (`pinned` is the op item's pinned state after it,
 * when the op names one). Subscribers get `{ op, prev, next, changed }` after every apply.
 */
export function createPinStore({ readShared, setShared, persist = null, legacy = null, canPin = null } = {}) {
  const listeners = new Set();
  const allow = typeof canPin === "function" ? canPin : () => true;
  let lastPersistedJson = null;
  let legacyDone = !legacy;

  function persistIfChanged(list, json) {
    if (typeof persist !== "function" || json === lastPersistedJson) return;
    lastPersistedJson = json;
    persist(list.map((p) => ({ ...p })));
  }

  function write(list) {
    const json = JSON.stringify(list);
    const shared = readShared?.();
    const sharedJson = Array.isArray(shared) ? JSON.stringify(normalizePinList(shared)) : null;
    if (json !== sharedJson) {
      setShared?.(list.map((p) => ({ ...p })));
    }
    persistIfChanged(list, json);
  }

  function migrateLegacy() {
    if (legacyDone) return;
    legacyDone = true;
    let old = null;
    try {
      old = legacy.read?.();
    } catch {}
    const oldPins = normalizePinList(old);
    if (oldPins.length > 0) {
      const shared = readShared?.();
      write(nextPins(Array.isArray(shared) ? normalizePinList(shared) : [], { type: "hydrate", pins: oldPins }, allow));
    }
    if (old !== undefined && old !== null) {
      try {
        legacy.clear?.();
      } catch {}
    }
  }

  function current() {
    migrateLegacy();
    const shared = readShared?.();
    if (!Array.isArray(shared)) return [];
    const list = normalizePinList(shared);
    persistIfChanged(list, JSON.stringify(list));
    return list;
  }

  function read() {
    return current().map((p) => ({ ...p }));
  }

  function has(kind, key) {
    return current().some((p) => p.kind === kind && p.key === key);
  }

  function apply(op) {
    const prev = current();
    const next = nextPins(prev, op, allow);
    const changed = !sameOrder(prev, next) || JSON.stringify(prev) !== JSON.stringify(next);
    if (op?.type === "hydrate") {
      // Hydration always publishes and persists the merged list, even when it adds nothing.
      lastPersistedJson = null;
      write(next);
    } else if (changed) {
      write(next);
    }
    const named = op?.item ? toPinEntry(op.item) : op?.kind && op?.key ? { kind: op.kind, key: op.key } : null;
    const pinned = named ? next.some((p) => p.kind === named.kind && p.key === named.key) : undefined;
    const event = { op, prev, next, changed };
    for (const fn of [...listeners]) {
      try {
        fn(event);
      } catch {}
    }
    return { pins: next.map((p) => ({ ...p })), changed, pinned };
  }

  function subscribe(fn) {
    if (typeof fn !== "function") return () => {};
    listeners.add(fn);
    return () => listeners.delete(fn);
  }

  return { read, has, apply, subscribe };
}
