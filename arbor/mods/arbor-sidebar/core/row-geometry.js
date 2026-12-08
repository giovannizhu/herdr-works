// Pure GPUI-free owner of the sidebar tree's shared row geometry. Every tree row kind (Directory
// Group, Workspace, dormant Workspace, Branch Group, Session, Split Pane, Child Terminal) ends in the same
// trailing column: 20px slots, 2px apart, 8px from the row's right edge, so pin, status, `+`, count,
// and `×` cells line up vertically whatever the row kind or hover state. Rows take these constants
// instead of numeric literals; arbor-row-geometry.test.js rejects literal trailing geometry.

import { SPACE } from "./scale.js";

/** One trailing cell (pin, status, `+`, count, `×`). */
export const TRAILING_SLOT_PX = 20;
/** Gap between adjacent trailing cells. */
export const TRAILING_SLOT_GAP = 2;
/** Right padding of every tree row: the rightmost cell's right edge sits this far from the row edge. */
export const ROW_TRAILING_PAD_PX = 8;
/** Leading chevron slot shared by Directory Group and Workspace rows. */
export const FOLD_SLOT_PX = 16;

// Directory Groups and Workspaces share one indent rule, so siblings under the same Directory Group
// line up. The step is kept tight so deep folder trees leave room for titles.
export const TREE_INDENT_BASE = 4;
export const DIR_INDENT_STEP = 8;

/** Sessions under a Branch Group start here, directly under its ⎇ icon (the spine tick fills the rest). */
export const BRANCH_SESSION_INDENT_PX = 12;

/** Sessions under a Workspace start this far right of the Workspace row's own indent. */
export const WORKSPACE_CHILDREN_INDENT_PX = 25;

/**
 * Gap after a Split Pane's spine cell on its Child Terminal rows: lands a pane child's own
 * connector under the pane's program icon center (connector 9 + row gap 6 + half the 13px icon),
 * as Session children do.
 */
export const PANE_SPINE_GAP_PX = SPACE.s6;

/** Left indent of a Directory Group or Workspace row at `depth`. */
export function treeIndent(depth = 0) {
  return TREE_INDENT_BASE + Math.max(0, Number(depth) || 0) * DIR_INDENT_STEP;
}

/**
 * Left padding of an inset Session-family row (Session, Split Pane, Child Terminal). Those rows sit
 * SPACE.s3 in from the tree edge (their `.ml`), so the pad gives that inset back to keep the icon
 * column on `indent`, never tighter than TREE_INDENT_BASE.
 */
export function insetRowPadLeft(indent) {
  return Math.max(TREE_INDENT_BASE, indent - SPACE.s3);
}

/** Distance from the row's right edge to the left edge of trailing slot `-n` (1 = rightmost). */
export function trailingSlotInset(n = 1) {
  return ROW_TRAILING_PAD_PX + n * TRAILING_SLOT_PX + (n - 1) * TRAILING_SLOT_GAP;
}
