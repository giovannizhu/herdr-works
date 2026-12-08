// Pure view-model for the expanded sidebar Session row leading S3 split icon/count badge,
// trailing chrome with live-agent close safety guard, and expanded split-pane parent
// summary (GPUI-free).
//
// Trailing chrome contract (Variant C — zero-shift pin & End? geometry):
//   - At rest (!hovered):
//     unpinned + idle -> { pin: null, status: null } (0 trailing width)
//     pinned + idle   -> [pin (-2)] [empty (-1)]
//     active status   -> [pin (-2)?] [status (-1)] (compact pinned rest)
//   - On hover (hovered):
//     Live (`working` / `blocked`) closable row: NEVER hides/replaces status with ×; renders
//     left-to-right `[status (-3)] [pin/unpin or ↗ (-2)] [× (-1)]` so pin stays anchored at -2!
//     Confirming close (`End?`): renders `[status (-3)] [End? (42px covering -2 & -1)]` -> 0px status shift!
//     Idle / done closable row: `[pin/unpin or ↗ (-2)] [× (-1)]` (1-click close).
//     Child Terminal row (`childTerminalTrailingSlots`): never pinnable; hover `[status (-2)?] [× (-1)]`.
//   - Row with Child Terminals (`childToggle`): `[⌄N] [fixed reserve]`; all of the above render
//     right-aligned inside the reserve, so the toggle never moves on hover.

import { DEFAULT_LOCALE, formatCount, t } from "./i18n.js";
import { isAttentionStatus, normalizeStatus } from "./agent-status.js";
import { END_PILL_WIDTH_PX, agentCloseTarget, isGuardedTarget } from "./confirm-guard.js";
import { TRAILING_SLOT_GAP, TRAILING_SLOT_PX } from "./row-geometry.js";

export { TRAILING_SLOT_GAP, TRAILING_SLOT_PX };

/** A Session or Split Pane row that lists Child Terminals (and so carries a `⌄N` toggle). */
export function hasChildTerminals(row) {
  return (row?.childTerminals?.count ?? 0) > 0;
}

/**
 * Rows rendered below a Session row, top to bottom: in an expanded split, each Split Pane
 * followed by its unfolded Child Terminals (`spine`: the pane's tree column, `│` while sibling
 * panes follow, `""` under the last pane), then the Session's own unfolded Child Terminals
 * (`spine: null`).
 * @returns {Array<{ kind: "split-pane", pane: object, index: number, total: number } | { kind: "child-terminal", child: object, spine: string | null }>}
 */
export function sessionChildRows(session) {
  const rows = [];
  const splitPanes = session?.splitPanes ?? session?.splitAgents ?? [];
  if (session?.splitExpanded && splitPanes.length > 1) {
    splitPanes.forEach((pane, index) => {
      rows.push({ kind: "split-pane", pane, index, total: splitPanes.length });
      if (!hasChildTerminals(pane) || pane.childTerminals.folded) return;
      const spine = index === splitPanes.length - 1 ? "" : "│";
      for (const child of pane.childTerminals.list) rows.push({ kind: "child-terminal", child, spine });
    });
  }
  if (hasChildTerminals(session) && !session.childTerminals.folded) {
    for (const child of session.childTerminals.list) rows.push({ kind: "child-terminal", child, spine: null });
  }
  return rows;
}

/**
 * @param {{ pinned?: boolean, status?: string, childTerminals?: { count: number } }} row
 * `childToggle` (default: the row lists Child Terminals, `childTerminals.count > 0`) adds `toggle: { kind: "child-toggle", reservePx }`:
 * the toggle leads the trailing column and the hover chrome fills a fixed `reservePx` box to its
 * right, so pin, detach, status, ×, and End? appear without moving the toggle.
 *
 * @param {{ hovered?: boolean, pinnable?: boolean, closable?: boolean, detachable?: boolean, confirmingClose?: boolean, suppressStatus?: boolean, childToggle?: boolean }} [opts]
 * @returns {{
 *   pin: null | { kind: "glyph" } | { kind: "detach" } | { kind: "button", action: "pin" | "unpin" },
 *   status: null | { kind: "empty" } | { kind: "close", guarded?: boolean } | { kind: "status", status: string },
 *   close?: { kind: "close", guarded: true } | { kind: "confirm" },
 *   toggle?: { kind: "child-toggle", reservePx: number },
 * }}
 */
export function sessionTrailingSlots(row, opts = {}) {
  const { childToggle = hasChildTerminals(row), ...slotOpts } = opts;
  const slots = trailingSlotsFor(row, slotOpts);
  if (!childToggle) return slots;
  return { ...slots, toggle: { kind: "child-toggle", reservePx: hoverReservePx(row, slotOpts) } };
}

// Width of the widest trailing chrome this row can show in any hover, End?, or status state.
// A child-count toggle sits left of this fixed reserve, so hover chrome never moves it.
function hoverReservePx(row, opts) {
  let widest = 0;
  const statuses = opts.closable === false ? [row?.status] : [row?.status, "working"];
  for (const status of statuses) {
    for (const state of [
      { hovered: false, confirmingClose: false },
      { hovered: true, confirmingClose: false },
      { hovered: true, confirmingClose: true },
    ]) {
      widest = Math.max(widest, cellsWidth(orderedTrailingSlots(trailingSlotsFor({ ...row, status }, { ...opts, ...state }))));
    }
  }
  return widest;
}

function cellsWidth(cells) {
  if (cells.length === 0) return 0;
  return cells.reduce((sum, cell) => sum + cell.width, 0) + TRAILING_SLOT_GAP * (cells.length - 1);
}

function trailingSlotsFor(
  row,
  {
    hovered = false,
    pinnable = true,
    closable = true,
    detachable = false,
    confirmingClose = false,
    suppressStatus = false,
  } = {},
) {
  const pinned = pinnable && Boolean(row?.pinned);
  const rawStatus = isAttentionStatus(row?.status) ? normalizeStatus(row.status) : null;
  const visibleStatus = suppressStatus ? null : rawStatus;
  // Confirm Guard decides whether closing this row's agent needs a second click.
  const guardedLive = Boolean(closable && isGuardedTarget(agentCloseTarget(null, row?.status)));
  const hoverPin = pinnable
    ? { kind: "button", action: pinned ? "unpin" : "pin" }
    : detachable
      ? { kind: "detach" }
      : null;

  if (guardedLive && confirmingClose) {
    return {
      pin: null,
      status: visibleStatus ? { kind: "status", status: visibleStatus } : null,
      close: { kind: "confirm" },
    };
  }

  if (guardedLive && hovered) {
    if (visibleStatus) {
      return {
        pin: hoverPin,
        status: { kind: "status", status: visibleStatus },
        close: { kind: "close", guarded: true },
      };
    }
    return {
      pin: hoverPin,
      status: { kind: "close", guarded: true },
    };
  }

  if (hovered) {
    return {
      pin: hoverPin,
      status: closable
        ? { kind: "close" }
        : visibleStatus
          ? { kind: "status", status: visibleStatus }
          : null,
    };
  }

  const pin = pinned ? { kind: "glyph" } : null;
  if (visibleStatus) return { pin, status: { kind: "status", status: visibleStatus } };
  // A pinned idle row keeps an empty rightmost 20px slot so the pin glyph stays aligned on hover.
  return { pin, status: pin ? { kind: "empty" } : null };
}

/**
 * Trailing slots for a Child Terminal row: never pinnable or detachable, closable on hover with
 * the Split Pane guard (two clicks for a working or blocked agent, one click otherwise).
 *
 * @param {{ status?: string }} child
 * @param {{ hovered?: boolean, confirmingClose?: boolean }} [opts]
 */
export function childTerminalTrailingSlots(child, { hovered = false, confirmingClose = false } = {}) {
  return sessionTrailingSlots(child, {
    hovered,
    confirmingClose,
    pinnable: false,
    detachable: false,
    closable: true,
  });
}

/**
 * Flatten `sessionTrailingSlots(...)` into the exact left-to-right visual cell sequence
 * (Variant C zero-shift geometry):
 * - At rest (`!slots.close`): `[pin (-2)] [status/empty (-1)]` (compact pinned rest)
 * - Hover on live (`slots.close?.kind === "close"`):
 *     `[status (-3)] [pin/unpin or ↗ (-2)] [× (-1)]` — keeps pin anchored at slot -2!
 * - Confirming close (`slots.close?.kind === "confirm"`):
 *     `[status (-3)] [End? (42px covering -2 & -1)]` — 0px horizontal shift for status!
 * - With a child-count toggle (`slots.toggle`): `[child-toggle] [reserve (fixed width) holding
 *   the cells above, right-aligned]`.
 */
export function orderedTrailingSlots(slots) {
  if (!slots) return [];
  if (slots.toggle) {
    const { toggle, ...rest } = slots;
    return [
      { kind: "child-toggle" },
      { kind: "reserve", width: toggle.reservePx, cells: orderedTrailingSlots(rest) },
    ];
  }
  const cells = [];
  if (slots.close) {
    if (slots.status) cells.push({ ...slots.status, width: TRAILING_SLOT_PX });
    if (slots.pin) cells.push({ ...slots.pin, width: TRAILING_SLOT_PX });
    cells.push({
      ...slots.close,
      width: slots.close.kind === "confirm" ? END_PILL_WIDTH_PX : TRAILING_SLOT_PX,
    });
    return cells;
  }
  if (slots.pin) cells.push({ ...slots.pin, width: TRAILING_SLOT_PX });
  if (slots.status) cells.push({ ...slots.status, width: TRAILING_SLOT_PX });
  return cells;
}

/**
 * Concise non-duplicating parent summary for an expanded multi-pane Session row
 * (e.g. "2 panes · Claude Code + zsh" or "3 panes") instead of repeating child #1's title.
 */
export function formatExpandedSplitSummary(session, locale = DEFAULT_LOCALE) {
  const splitPanes = session?.splitPanes ?? session?.splitAgents ?? [];
  const paneCount = Math.max(splitPanes.length, Number(session?.paneCount) || 0, 2);
  const panesLabel = formatCount(locale, "sidebar.split.paneCount", paneCount);
  const seen = new Set();
  const names = [];
  for (const pane of splitPanes) {
    const raw = (pane?.program?.name ?? pane?.program?.key ?? "").trim();
    if (!raw) continue;
    const norm = raw.toLowerCase();
    if (seen.has(norm)) continue;
    seen.add(norm);
    names.push(raw);
  }
  if (names.length === 0) return panesLabel;
  const programs =
    names.length <= 3 ? names.join(" + ") : `${names.slice(0, 2).join(" + ")} +${names.length - 2}`;
  return t(locale, "sidebar.split.expandedSummary", { panes: panesLabel, programs });
}

/**
 * Pure view-model for a Session row's S3 leading 15x15px slot (GPUI-free):
 *   - Single-pane (`!expandableSplit`): normal program icon (`kind: "program"`)
 *   - Multi-pane hovered: morphs in-place into `▾` / `▸` chevron (`kind: "chevron"`)
 *   - Multi-pane expanded at rest: crisp twin-pane split glyph (`kind: "split-glyph"`)
 *   - Multi-pane collapsed at rest: S3 mini split-count frame badge (`kind: "split-count"`)
 * Right-side `◫N` badge is retired (`collapsedBadge: null`).
 *
 * @param {{ expandableSplit?: boolean, splitExpanded?: boolean, paneCount?: number }} session
 * @param {{ hovered?: boolean, locale?: string }} [opts]
 */
export function sessionSplitFoldView(session, { hovered = false, locale = DEFAULT_LOCALE } = {}) {
  const expandable = Boolean(session?.expandableSplit);
  const expanded = expandable && Boolean(session?.splitExpanded);
  const paneCount = Math.max(1, Number(session?.paneCount) || 1);
  const chevronIcon = expanded ? "chevron-down" : "chevron-right";
  const chevronTooltip = t(locale, expanded ? "sidebar.split.collapseTooltip" : "sidebar.split.expandTooltip");

  let leadSlot;
  if (!expandable) {
    leadSlot = { kind: "program" };
  } else if (hovered) {
    leadSlot = { kind: "chevron", icon: chevronIcon, tooltip: chevronTooltip };
  } else if (expanded) {
    leadSlot = { kind: "split-glyph", tooltip: chevronTooltip };
  } else {
    leadSlot = {
      kind: "split-count",
      count: paneCount,
      label: String(paneCount),
      tooltip: chevronTooltip,
    };
  }

  return {
    showChevron: expandable,
    chevronIcon,
    chevronTooltip,
    collapsedBadge: null,
    leadSlot,
  };
}

/**
 * Pure view-model for the fixed right-aligned trailing slot on collapsed Machine headers,
 * Directory Group rows, and Branch Group rows (GPUI-free).
 *
 * - Hovering an eligible row (`hovered && canAdd`) yields `{ kind: "plus" }`.
 * - At rest (`!hovered`), a collapsed row with items (`canAdd && collapsed && count > 0`)
 *   yields `{ kind: "count", label: String(count) }` (unparenthesized).
 * - Otherwise yields `{ kind: "empty" }` to preserve fixed trailing slot width (`0px` jitter).
 *
 * @param {{ collapsed?: boolean, count?: number, hovered?: boolean, canAdd?: boolean }} [opts]
 * @returns {{ kind: "plus" } | { kind: "count", label: string } | { kind: "empty" }}
 */
export function collapsedRowTrailingSlot({
  collapsed = false,
  count = 0,
  hovered = false,
  canAdd = true,
} = {}) {
  if (!canAdd) return { kind: "empty" };
  if (hovered) return { kind: "plus" };
  if (collapsed && Number(count) > 0) return { kind: "count", label: String(count) };
  return { kind: "empty" };
}

/** Drop the row hover and inline close confirmation state (menu popup / rename / focus change). */
export function clearRowHover(rowState) {
  if (!rowState) return false;
  const hadHover = Boolean(
    rowState.hoveredSession || rowState.hoveredSplitKey || rowState.hoveredChildAddress,
  );
  rowState.hoveredSession = null;
  rowState.hoveredSplitKey = null;
  rowState.hoveredChildAddress = null;
  const hadConfirm = Boolean(rowState.closeGuard?.clear?.());
  return hadHover || hadConfirm;
}
