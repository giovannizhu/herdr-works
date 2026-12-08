// GPUI-free model for dragging Pinned Items inside the Arbor Sidebar (ADR 0009): what a row drags
// with, where over a sibling row it lands, and where the Pin Slot shows while it is dragged.

import { pinId } from "./pin-store.js";

/** The pin entry and parent key a row drags with, or null when the row is not pinnable. */
export function pinDragItem(kind, row) {
  const zone = row?.pinZone;
  if (!zone?.parentKey) return null;
  if (kind === "session") {
    return {
      parentKey: zone.parentKey,
      entry: {
        kind: "session",
        key: row.tabId,
        tabId: row.tabId,
        spaceId: row.spaceId ?? null,
        paneId: row.paneId ?? null,
        workspaceKey: row.workspaceKey ?? null,
        address: row.agentAddress ?? row.terminal ?? null,
        title: row.title ?? null,
      },
    };
  }
  if (kind === "branch-group") {
    return {
      parentKey: zone.parentKey,
      entry: {
        kind: "branch-group",
        key: row.key,
        workspaceKey: row.workspaceKey ?? null,
        folder: row.folder ?? null,
        branch: row.branch ?? null,
        machine: row.machine ?? null,
      },
    };
  }
  if (kind === "workspace") {
    return { parentKey: zone.parentKey, entry: { kind: "workspace", key: row.key } };
  }
  return null;
}

/** "before" in the upper half of `bounds`, "after" in the lower half. */
export function placeInBounds(position, bounds) {
  const y = Number(position?.y);
  const top = Number(bounds?.y);
  const h = Number(bounds?.height);
  if (!Number.isFinite(y) || !Number.isFinite(top) || !(h > 0)) return null;
  return y < top + h / 2 ? "before" : "after";
}

/** Whether a raw window position lies inside raw window `bounds`. */
export function pointInBounds(position, bounds) {
  if (!bounds) return false;
  const x = Number(position?.x);
  const y = Number(position?.y);
  return (
    Number.isFinite(x) &&
    Number.isFinite(y) &&
    x >= bounds.x &&
    x <= bounds.x + bounds.width &&
    y >= bounds.y &&
    y <= bounds.y + bounds.height
  );
}

/**
 * The Pin Slot a dragged row's parent shows from the moment the drag starts: a labelled drop
 * target on the edge of the pinned zone (before the first unpinned row, or after the last row
 * when every row is pinned). Dropping an unpinned row there pins it at the end of the pinned
 * zone; dropping a pinned row there unpins it. Returns null for rows that do not host the slot.
 * `drag` is the active drag's `pin` item (`{ parentKey, entry }`), `zone` the row's `pinZone`.
 */
export function pinSlotFor(zone, drag) {
  if (!zone?.parentKey || !drag?.entry || drag.parentKey !== zone.parentKey) return null;
  const allPinned = zone.pinned && zone.last;
  if (!zone.firstUnpinned && !allPinned) return null;
  const siblings = zone.pinnedSiblingIds ?? [];
  const mode = siblings.includes(pinId(drag.entry.kind, drag.entry.key)) ? "unpin" : "pin";
  return {
    where: zone.firstUnpinned ? "before" : "after",
    mode,
    // A synthetic sibling record for applySidebarPinDrop: "before the first unpinned row" pins at
    // the end of the pinned zone; any other unpinned spot unpins.
    target: {
      parentKey: zone.parentKey,
      kind: "pin-slot",
      key: zone.parentKey,
      pinned: false,
      firstUnpinned: mode === "pin",
      last: false,
      pinnedSiblingIds: siblings,
    },
  };
}
