// Which Arbor mods a layout mounts: the one GPUI-free layout walker Arbor's mods share, and the
// pane-drag rule built on it (ADR 0019 amendment). Mirrored byte-for-byte in arbor-sidebar,
// arbor-dock, arbor-pane, and arbor-status (`arbor/mirrors.json`).
//
// Two questions, one walker:
// - `mountsMod`: the layout has a block for the mod, shown or hidden. Answers "is this Arbor's
//   layout" (Settings gear, `+ New` popup): a hidden sidebar is still installed and opens overlays.
// - `showsMod`: that block and every ancestor are shown. Answers "does the mod run its drop work":
//   a copy only renders, and so only executes handed-off drops, while it shows.

export const ARBOR_SIDEBAR_MOD = "arbor-sidebar";
export const ARBOR_DOCK_MOD = "arbor-dock";
export const ARBOR_PANE_MOD = "arbor-pane";
export const ARBOR_STATUS_MOD = "arbor-status";

/** Executes handed-off pane, sidebar, and dock drops (split, swap, detach, pin). */
export const DROP_EXECUTOR_MOD = ARBOR_DOCK_MOD;
/** Executes handed-off To-Do drops. */
export const SIDEBAR_EXECUTOR_MOD = ARBOR_SIDEBAR_MOD;

function findModNode(node, modName, shownOnly) {
  if (!node || typeof node !== "object") return null;
  if (shownOnly && node.hidden === true) return null;
  if (node.content?.mod === modName) return node;
  for (const key of ["children", "floating"]) {
    const list = node[key];
    if (!Array.isArray(list)) continue;
    for (const child of list) {
      const hit = findModNode(child, modName, shownOnly);
      if (hit) return hit;
    }
  }
  return null;
}

/** Whether `layout` has a block mounting `modName`, shown or hidden. */
export function mountsMod(layout, modName) {
  return Boolean(findModNode(layout, modName, false));
}

/** Whether `layout` has a block mounting `modName` that is shown along with all its ancestors. */
export function showsMod(layout, modName) {
  return Boolean(findModNode(layout, modName, true));
}

/**
 * The pane-drag rule: Canopy's pane header drags panes only while the layout shows the Drop
 * Executor. Otherwise Herdr's own grip (root `movable`) is the way to move panes, so the two are
 * never live at once and one of them always is.
 */
export function headerDragsPanes(layout) {
  return showsMod(layout, DROP_EXECUTOR_MOD);
}
