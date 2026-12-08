// GPUI-free Focus Dock layout cache & M1 full-width Multi-Row packer, owned by the dock view
// (main.js / multirow-view.js / drop-preview.js).
// The view pushes measured sizes, pill / divider bounds, and wheel events in; the cache answers
// pan offset, wrapped height, M1 packed rows, estimated pill boxes, and the exported Drag Runtime
// geometry (the Drag Runtime alone decides the drop slot under the pointer). It holds no domain
// state: the Dock Controller only signals `invalidate()` (through its `host.invalidateLayout`) when pins or dock pills change.

import { DOCK_NAV_CLUSTER_METRICS } from "./dock-history.js";
import { resolvePillDisplayTitle } from "./dock-visuals.js";
import { RADIUS, SPACE } from "./scale.js";

/**
 * The one owner of Focus Dock geometry. The packer, the Dock Controller (dock height
 * requests) and every dock view (pill renderer, Multi-Row view, drop preview) read these, so what
 * the packer reserves is what the views draw. Spacing and radius stay on `scale.js` steps.
 */
const BASE_GEOMETRY = {
  // Per-row heights: one row 38, two rows 35 each, three or more rows 34 each. Dock heights are
  // derived from these (`dockHeightForRows`), never stored as a second table.
  oneRowHeight: 38,
  twoRowHeight: 35,
  multiRowHeight: 34,
  // The dock grows to at most this many rows; more rows scroll inside it.
  maxVisibleRows: 3,
  // A measured strip up to this many px taller than an n-row dock still counts as n rows.
  rowFitSlack: 4,
  // Tab widths: filled rows stretch inside [filledMin, filledMax]; orphan final rows with fewer
  // than `lastRowFillThreshold` tabs stay inside [lastRowMin, lastRowMax].
  filledMinWidth: 118,
  filledMaxWidth: 420,
  lastRowFillThreshold: 3,
  lastRowMinWidth: 128,
  lastRowMaxWidth: 280,
  // Single-Row tabs share the last-row floor; `packCapWidth` caps a tab's estimated width.
  tabMinWidth: 128,
  packCapWidth: 195,
  prefixMaxWidth: 92,
  // Strip-end `+`: the drawn button plus its horizontal margin on each side.
  plusButtonWidth: 28,
  plusButtonHeight: 26,
  plusButtonMarginX: SPACE.s2,
  // Recent detach chip (shown while a pane drags over the Recent zone): fixed width, label truncates.
  detachChipWidth: 144,
  detachChipHeight: 26,
  // Row 1: lights padding floor, trailing padding, gap between its chrome groups, and the
  // optional restore-sidebar button that leads the nav cluster.
  row1PadLeft: 10,
  // Window px right of the first traffic light that the macOS lights occupy before row 1 starts.
  trafficLightsClearance: 64,
  row1PadRight: 10,
  row1Gap: 6,
  restoreSidebarButtonSize: 28,
  defaultDockWidth: 960,
  defaultRightControlsWidth: 168,
};

/** Pinned/Recent divider: a short rounded bar with a horizontal margin on each side. */
export const DOCK_DIVIDER_METRICS = Object.freeze({
  width: 2,
  height: 18,
  marginX: 6,
  radius: RADIUS.pill,
  stripGap: 0,
});

export const DOCK_GEOMETRY = Object.freeze({
  ...BASE_GEOMETRY,
  // What the packer reserves for the divider and `+`: drawn width plus both side margins.
  dividerWidth: DOCK_DIVIDER_METRICS.width + DOCK_DIVIDER_METRICS.marginX * 2,
  plusWidth: BASE_GEOMETRY.plusButtonWidth + BASE_GEOMETRY.plusButtonMarginX * 2,
  defaultNavWidth: DOCK_NAV_CLUSTER_METRICS.clusterWidth,
});

/** Width row 1 reserves for the restore-sidebar button (button plus the row-1 gap after it). */
export function restoreSidebarReservation(showRestoreSidebar) {
  return showRestoreSidebar ? DOCK_GEOMETRY.restoreSidebarButtonSize + DOCK_GEOMETRY.row1Gap : 0;
}

/** Height of each row in a dock showing `rowCount` rows. */
export function dockRowHeight(rowCount) {
  if (!(rowCount > 1)) return DOCK_GEOMETRY.oneRowHeight;
  if (rowCount === 2) return DOCK_GEOMETRY.twoRowHeight;
  return DOCK_GEOMETRY.multiRowHeight;
}

/** Total height of a dock showing `rowCount` rows. */
export function dockHeightForRows(rowCount) {
  const rows = Math.max(1, Math.floor(Number(rowCount) || 1));
  return rows * dockRowHeight(rows);
}

/**
 * Dock slot height for a measured logical Multi-Row strip height: the smallest dock (up to
 * `maxVisibleRows`) that holds it, so the dock never shows a partial row.
 */
export function computeMultiRowHeight(logicalHeightPx) {
  if (!Number.isFinite(logicalHeightPx)) return dockHeightForRows(1);
  for (let rows = 1; rows < DOCK_GEOMETRY.maxVisibleRows; rows += 1) {
    if (logicalHeightPx <= dockHeightForRows(rows) + DOCK_GEOMETRY.rowFitSlack) return dockHeightForRows(rows);
  }
  return dockHeightForRows(DOCK_GEOMETRY.maxVisibleRows);
}

/** Whether a measured Multi-Row strip is taller than the tallest dock, so its rows scroll. */
export function dockHasVerticalOverflow(logicalHeightPx) {
  return (
    Number.isFinite(logicalHeightPx) &&
    logicalHeightPx > dockHeightForRows(DOCK_GEOMETRY.maxVisibleRows) + DOCK_GEOMETRY.rowFitSlack
  );
}

const DEFAULT_PILL_WIDTH = DOCK_GEOMETRY.tabMinWidth;
const DIVIDER_CENTER_OFFSET =
  DOCK_DIVIDER_METRICS.stripGap + DOCK_DIVIDER_METRICS.marginX + DOCK_DIVIDER_METRICS.width / 2;
const PILL_GAP_X = 0;
const WHEEL_LINE_PX = 28;

/** Display-only Single-Row scroll indicator geometry: a thin track along the strip viewport edge. */
export const SINGLE_ROW_SCROLL_INDICATOR = Object.freeze({ height: 2, minThumbWidth: 24 });

function validScale(zoom) {
  return Number.isFinite(zoom) && zoom > 0 ? zoom : 1;
}

function toLogical(windowPx, zoom) {
  return Math.max(0, (Number(windowPx) || 0) / validScale(zoom));
}

function boundsToBox(bounds, zoom) {
  const scale = validScale(zoom);
  return {
    left: bounds.x / scale,
    right: (bounds.x + bounds.width) / scale,
    top: bounds.y / scale,
    bottom: (bounds.y + bounds.height) / scale,
  };
}

function estimateTextWidth(text) {
  let width = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    width += code >= 0x2e80 ? 13 : 7.2;
  }
  return width;
}

/**
 * Pure, oscillation-free intrinsic packing width estimate for a Focus Dock tab.
 * Uses only immutable pill properties (label length with CJK/Latin weighting, optional
 * ambiguous-title workspace prefix, and optional split pips), never feedback from elastic
 * `flex_1` `on_size_change` measurements.
 */
export function estimateTabPackWidth(pill, options = {}) {
  const minW = Number.isFinite(options.minWidth) ? options.minWidth : DOCK_GEOMETRY.lastRowMinWidth;
  const maxW = Number.isFinite(options.maxWidth) ? options.maxWidth : DOCK_GEOMETRY.packCapWidth;
  // Variant A tab chrome: pl(12) + icon(14) + gap(6) + ml(2) + trailingSlot(22) + pr(6) + border_r(1)
  let width = 63;
  const display = resolvePillDisplayTitle(pill);
  if (display.prefix) {
    width += Math.min(DOCK_GEOMETRY.prefixMaxWidth, estimateTextWidth(display.prefix)) + estimateTextWidth(" · ");
  }
  width += estimateTextWidth(display.title);
  const paneCount = Math.max(
    Array.isArray(pill?.splitPanes) ? pill.splitPanes.length : 0,
    Number(pill?.paneCount) || 1,
  );
  if (pill?.kind === "session" && paneCount > 1) {
    const visiblePips = Math.min(6, paneCount);
    // tab gap(6) + 6px pips with gap(4) between them
    width += 6 + visiblePips * 6 + Math.max(0, visiblePips - 1) * 4;
    if (paneCount > 6) width += 18;
  }
  return Math.max(minW, Math.min(maxW, Math.round(width)));
}

/**
 * Compute 0-based strip-coordinate horizontal spans `[left, right]` for single-row items.
 */
export function computeSingleRowItemSpans({
  pinnedItems = [],
  recentItems = [],
  showDivider = false,
  widthFor = null,
} = {}) {
  const measureWidth = (pill) => {
    const custom = typeof widthFor === "function" ? widthFor(pill) : null;
    if (Number.isFinite(custom) && custom > 0) return custom;
    return estimateTabPackWidth(pill);
  };
  const spans = [];
  let cursor = 0;
  for (const pill of pinnedItems) {
    const width = measureWidth(pill);
    spans.push({ id: pill.id, pill, left: cursor, right: cursor + width });
    cursor += width + PILL_GAP_X;
  }
  if (showDivider) {
    cursor += DOCK_GEOMETRY.dividerWidth;
  }
  for (const pill of recentItems) {
    const width = measureWidth(pill);
    spans.push({ id: pill.id, pill, left: cursor, right: cursor + width });
    cursor += width + PILL_GAP_X;
  }
  return spans;
}

const HIDDEN_SCROLL_INDICATOR = Object.freeze({ visible: false, thumbOffset: 0, thumbWidth: 0 });

/**
 * Pure Single-Row scroll indicator resolver. Returns whether the display-only indicator shows and
 * its thumb `thumbOffset` / `thumbWidth` as fractions of the track (the strip viewport width).
 */
export function resolveSingleRowScrollIndicator({
  scrollX = 0,
  maxScrollX = 0,
  viewportWidth = 0,
  shellWidth = 0,
  contentWidth = 0,
} = {}) {
  const finite = (n) => typeof n === "number" && Number.isFinite(n);
  if (!finite(viewportWidth) || !finite(contentWidth) || viewportWidth <= 0) {
    return { ...HIDDEN_SCROLL_INDICATOR };
  }
  const effectiveShell = finite(shellWidth) && shellWidth > 0 ? shellWidth : viewportWidth;
  const hasOverflow = contentWidth > viewportWidth + 0.5 && contentWidth > effectiveShell + 0.5;
  if (!hasOverflow) return { ...HIDDEN_SCROLL_INDICATOR };
  const minFraction = Math.min(1, SINGLE_ROW_SCROLL_INDICATOR.minThumbWidth / viewportWidth);
  const thumbWidth = Math.max(minFraction, viewportWidth / contentWidth);
  const progress =
    finite(maxScrollX) && maxScrollX > 0 && finite(scrollX)
      ? Math.max(0, Math.min(1, scrollX / maxScrollX))
      : 0;
  const thumbOffset = progress * (1 - thumbWidth);
  return { visible: true, thumbOffset, thumbWidth };
}

function isTabToken(token) {
  return token?.kind === "pinned" || token?.kind === "recent";
}

/**
 * Single-source-of-truth M1 full-width Multi-Row packer.
 * - Row 1 shares horizontal width with leading `< >` (`navWidth`) and trailing `Files / Changes`
 *   (`rightControlsWidth`), starting at `lightsPadding + navWidth + row1Gap`.
 * - Rows 2+ span the FULL dock width (`leftInset: 0`, `availableWidth: dockWidth`), eliminating the
 *   right-side void under `Files / Changes` and left indent under `< >`.
 * - Non-last rows and final rows with >= 3 tabs use `"filled"` elastic sizing (`[118, 420]`) so
 *   3+ tab rows fill 100% of dock width right up to strip-end `+`; only orphan final rows with 1–2
 *   tabs use `"last"` bounded sizing (`[128, 280]`) so 1–2 tabs never stretch into giant banners.
 */
export function packMultiRowItems({
  pinnedItems = [],
  recentItems = [],
  showDivider = false,
  showRecentDetach = false,
  showPlus = false,
  dockWidth = 0,
  lightsPadding = DOCK_GEOMETRY.row1PadLeft,
  navWidth = DOCK_GEOMETRY.defaultNavWidth,
  rightControlsWidth = DOCK_GEOMETRY.defaultRightControlsWidth,
  row1PadRight = DOCK_GEOMETRY.row1PadRight,
  row1Gap = DOCK_GEOMETRY.row1Gap,
  tabWidthFor = null,
} = {}) {
  const effectiveDockWidth =
    Number.isFinite(dockWidth) && dockWidth > 0 ? dockWidth : DOCK_GEOMETRY.defaultDockWidth;
  const padLeft = Number.isFinite(lightsPadding) && lightsPadding >= 0 ? lightsPadding : DOCK_GEOMETRY.row1PadLeft;
  const navW = Number.isFinite(navWidth) && navWidth >= 0 ? navWidth : DOCK_GEOMETRY.defaultNavWidth;
  const rightW =
    Number.isFinite(rightControlsWidth) && rightControlsWidth >= 0
      ? rightControlsWidth
      : DOCK_GEOMETRY.defaultRightControlsWidth;
  const padRight = Number.isFinite(row1PadRight) && row1PadRight >= 0 ? row1PadRight : DOCK_GEOMETRY.row1PadRight;
  const gap = Number.isFinite(row1Gap) && row1Gap >= 0 ? row1Gap : DOCK_GEOMETRY.row1Gap;

  const row1Left = padLeft + navW + gap;
  const row1AvailableWidth = Math.max(
    DOCK_GEOMETRY.filledMinWidth,
    effectiveDockWidth - padLeft - navW - rightW - padRight - gap * 2,
  );
  const extraRowAvailableWidth = Math.max(DOCK_GEOMETRY.filledMinWidth, effectiveDockWidth);

  const widthOf = (pill) => {
    const custom = typeof tabWidthFor === "function" ? tabWidthFor(pill) : null;
    if (Number.isFinite(custom) && custom > 0) return custom;
    return estimateTabPackWidth(pill);
  };

  const tokens = [];
  for (let i = 0; i < pinnedItems.length; i += 1) {
    const pill = pinnedItems[i];
    tokens.push({ kind: "pinned", index: i, id: pill.id, pill, estWidth: widthOf(pill) });
  }
  if (showDivider) {
    tokens.push({ kind: "divider", id: "arbor-dock-divider", estWidth: DOCK_GEOMETRY.dividerWidth });
  }
  for (let j = 0; j < recentItems.length; j += 1) {
    const pill = recentItems[j];
    tokens.push({ kind: "recent", index: j, id: pill.id, pill, estWidth: widthOf(pill) });
  }
  if (showRecentDetach) {
    tokens.push({
      kind: "detach",
      id: "arbor-dock-recent-detach",
      estWidth: DOCK_GEOMETRY.detachChipWidth,
    });
  }
  if (showPlus) {
    tokens.push({ kind: "plus", id: "arbor-dock-strip-plus", estWidth: DOCK_GEOMETRY.plusWidth });
  }

  const rawRows = [];
  let current = [];
  let used = 0;
  const capacityFor = (rowIdx) => (rowIdx === 0 ? row1AvailableWidth : extraRowAvailableWidth);

  for (let idx = 0; idx < tokens.length; idx += 1) {
    const tok = tokens[idx];
    const cap = capacityFor(rawRows.length);

    if (tok.kind === "divider" && current.length > 0) {
      const nextTok = tokens[idx + 1] ?? null;
      const needed = tok.estWidth + (nextTok && isTabToken(nextTok) ? nextTok.estWidth : 0);
      if (used + needed > cap) {
        rawRows.push(current);
        current = [tok];
        used = tok.estWidth;
        continue;
      }
    } else if (tok.kind === "plus" && current.length > 0 && used + tok.estWidth > cap) {
      // Keep strip-end `+` on the current row whenever its tabs can comfortably shrink to fit;
      // never create a lonely row holding only `+`.
      let minRequired = tok.estWidth;
      for (const existing of current) {
        minRequired += isTabToken(existing) ? DOCK_GEOMETRY.lastRowMinWidth : existing.estWidth;
      }
      if (minRequired <= cap) {
        current.push(tok);
        used += tok.estWidth;
        continue;
      }
      rawRows.push(current);
      current = [tok];
      used = tok.estWidth;
      continue;
    } else if (current.length > 0 && used + tok.estWidth > cap) {
      rawRows.push(current);
      current = [tok];
      used = tok.estWidth;
      continue;
    }

    current.push(tok);
    used += tok.estWidth;
  }

  if (current.length > 0 || rawRows.length === 0) {
    rawRows.push(current);
  }

  const rowHeight = dockRowHeight(rawRows.length);
  const rows = rawRows.map((items, rowIndex) => {
    const isFirst = rowIndex === 0;
    const isLast = rowIndex === rawRows.length - 1;
    const tabItems = items.filter(isTabToken);
    const sizing =
      !isLast || tabItems.length >= DOCK_GEOMETRY.lastRowFillThreshold ? "filled" : "last";
    const leftInset = isFirst ? row1Left : 0;
    const availableWidth = isFirst ? row1AvailableWidth : extraRowAvailableWidth;
    const top = rowIndex * rowHeight;
    const bottom = top + rowHeight;

    let fixedWidth = 0;
    let rawTabSum = 0;
    for (const item of items) {
      if (isTabToken(item)) rawTabSum += item.estWidth;
      else fixedWidth += item.estWidth;
    }

    const tabBudget = Math.max(0, availableWidth - fixedWidth);
    const filledWidth =
      sizing === "filled" && tabItems.length > 0
        ? Math.max(
            DOCK_GEOMETRY.filledMinWidth,
            Math.min(DOCK_GEOMETRY.filledMaxWidth, tabBudget / tabItems.length),
          )
        : null;
    const lastRowScale =
      sizing === "last" && rawTabSum > tabBudget && rawTabSum > 0 ? tabBudget / rawTabSum : 1;

    let cursorX = leftInset;
    const placedItems = items.map((item) => {
      let width = item.estWidth;
      if (isTabToken(item)) {
        width =
          filledWidth !== null
            ? filledWidth
            : Math.max(
                DOCK_GEOMETRY.lastRowMinWidth,
                Math.min(DOCK_GEOMETRY.lastRowMaxWidth, item.estWidth * lastRowScale),
              );
      }
      const box = {
        left: cursorX,
        right: cursorX + width,
        top,
        bottom,
      };
      cursorX += width;
      return { ...item, box };
    });

    return {
      rowIndex,
      isFirst,
      isLast,
      sizing,
      leftInset,
      availableWidth,
      top,
      bottom,
      items: placedItems,
    };
  });

  return {
    rows,
    rowHeight,
    totalHeight: dockHeightForRows(rows.length),
    dockWidth: effectiveDockWidth,
    row1AvailableWidth,
    extraRowAvailableWidth,
  };
}

export function createDockLayout() {
  let viewportWidth = 0;
  let shellWidth = 0;
  let dockWidth = 0;
  let rightControlsWidth = DOCK_GEOMETRY.defaultRightControlsWidth;
  let viewportLeft = null;
  let viewportTop = null;
  let contentWidth = 0;
  let scrollX = 0;
  let wrappedHeight = dockHeightForRows(1);
  let dockMode = "single-row";
  const pillWidths = new Map();
  const pillBounds = new Map();
  let recordedDividerX = null;
  let recordedDividerBounds = null;
  let lastLayoutSig = null;

  /** Drop recorded pill / divider bounds; the next estimate falls back to measured widths. */
  function invalidate() {
    pillBounds.clear();
    recordedDividerX = null;
    recordedDividerBounds = null;
  }

  function currentMaxScrollX() {
    if (shellWidth > 0 && contentWidth <= shellWidth + 0.5) return 0;
    return Math.max(0, contentWidth - viewportWidth);
  }

  function clampScrollX() {
    const maxScrollX = currentMaxScrollX();
    const clamped = Math.max(0, Math.min(maxScrollX, scrollX));
    const changed = clamped !== scrollX;
    scrollX = clamped;
    if (changed) invalidate();
    return changed;
  }

  /**
   * Push measured sizes. `viewportWidth`, `shellWidth`, `dockWidth`, `rightControlsWidth`,
   * `contentWidth`, and `wrappedHeight` are window pixels (divided by `zoom`); `origin` is the
   * logical `{ left, top }`. Returns true when a re-render is needed (size or clamped pan changed).
   */
  function measure({
    zoom = 1,
    viewportWidth: vw,
    shellWidth: sw,
    dockWidth: dw,
    rightControlsWidth: rcw,
    contentWidth: cw,
    wrappedHeight: wh,
    origin,
  } = {}) {
    let changed = false;
    if (sw !== undefined) {
      const next = toLogical(sw, zoom);
      const widthChanged = Math.abs(next - shellWidth) >= 0.5;
      shellWidth = next;
      const scrollChanged = clampScrollX();
      if (widthChanged) invalidate();
      changed = changed || widthChanged || scrollChanged;
    }
    if (vw !== undefined) {
      const next = toLogical(vw, zoom);
      const widthChanged = Math.abs(next - viewportWidth) >= 0.5;
      viewportWidth = next;
      const scrollChanged = clampScrollX();
      if (widthChanged) invalidate();
      changed = changed || widthChanged || scrollChanged;
    }
    if (dw !== undefined) {
      const next = toLogical(dw, zoom);
      const widthChanged = Math.abs(next - dockWidth) >= 0.5;
      if (widthChanged) {
        dockWidth = next;
        invalidate();
      }
      changed = changed || widthChanged;
    }
    if (rcw !== undefined) {
      const next = toLogical(rcw, zoom);
      const widthChanged = Math.abs(next - rightControlsWidth) >= 0.5;
      if (widthChanged) {
        rightControlsWidth = next;
        invalidate();
      }
      changed = changed || widthChanged;
    }
    if (cw !== undefined) {
      const next = toLogical(cw, zoom);
      const widthChanged = Math.abs(next - contentWidth) >= 0.5;
      contentWidth = next;
      const scrollChanged = clampScrollX();
      changed = changed || widthChanged || scrollChanged;
    }
    if (wh !== undefined) {
      const next = toLogical(wh, zoom);
      const heightChanged = Math.abs(next - wrappedHeight) >= 0.5;
      wrappedHeight = next;
      if (heightChanged) invalidate();
      changed = changed || heightChanged;
    }
    if (origin) {
      let moved = false;
      if (Number.isFinite(origin.left) && origin.left !== viewportLeft) {
        viewportLeft = origin.left;
        moved = true;
      }
      if (Number.isFinite(origin.top) && origin.top !== viewportTop) {
        viewportTop = origin.top;
        moved = true;
      }
      if (moved) invalidate();
      changed = changed || moved;
    }
    return changed;
  }

  /** Record a pill's measured width and/or hovered window-pixel bounds. */
  function recordPill(pillId, { width, bounds } = {}, zoom = 1) {
    if (!pillId) return;
    if (width !== undefined) {
      const next = toLogical(width, zoom);
      if (next > 0) pillWidths.set(pillId, next);
    }
    if (bounds) pillBounds.set(pillId, boundsToBox(bounds, zoom));
  }

  function recordDivider(bounds, zoom = 1) {
    if (!bounds) return;
    const scale = validScale(zoom);
    recordedDividerX = (bounds.x + bounds.width / 2) / scale;
    recordedDividerBounds = boundsToBox(bounds, zoom);
  }

  /** Follow the Dock Mode setting; switching back to Single-Row resets the pan. */
  function setDockMode(mode) {
    const next = mode === "multi-row" ? "multi-row" : "single-row";
    if (next === dockMode) return false;
    dockMode = next;
    invalidate();
    if (next === "single-row") scrollX = 0;
    return true;
  }

  /** Single-Row wheel pan; returns the new scrollX (clamped to the content overflow). */
  function wheel(event) {
    if (!event) return scrollX;
    let rawDelta = 0;
    if (event.delta_lines) {
      const lx = Number(event.delta_lines.x) || 0;
      const ly = Number(event.delta_lines.y) || 0;
      rawDelta = (Math.abs(lx) > Math.abs(ly) ? lx : ly) * WHEEL_LINE_PX;
    } else if (event.delta) {
      const dx = Number(event.delta.x) || 0;
      const dy = Number(event.delta.y) || 0;
      rawDelta = Math.abs(dx) > Math.abs(dy) ? dx : dy;
    }
    const maxScrollX = currentMaxScrollX();
    const next = Math.max(0, Math.min(maxScrollX, scrollX - rawDelta));
    if (next !== scrollX) {
      scrollX = next;
      invalidate();
    }
    return scrollX;
  }

  /** Pan the Single-Row strip minimally so the target pill (including its trailing slot) is unclipped. */
  function ensurePillVisible(
    pillId,
    { pinnedItems = [], recentItems = [], showDivider = false, margin = 8 } = {},
  ) {
    if (dockMode !== "single-row" || !pillId || viewportWidth <= 0) return false;
    const maxScrollX = currentMaxScrollX();
    if (maxScrollX <= 0.5) return false;
    const spans = computeSingleRowItemSpans({
      pinnedItems,
      recentItems,
      showDivider,
      widthFor: (pill) => pillWidths.get(pill.id) ?? estimateTabPackWidth(pill),
    });
    const target = spans.find((s) => s.id === pillId);
    if (!target) return false;
    let next = scrollX;
    if (target.left < scrollX) {
      next = Math.max(0, target.left - margin);
    } else if (target.right > scrollX + viewportWidth) {
      next = Math.min(maxScrollX, target.right - viewportWidth + margin);
    }
    next = Math.max(0, Math.min(maxScrollX, next));
    if (Math.abs(next - scrollX) >= 0.5) {
      scrollX = next;
      invalidate();
      return true;
    }
    return false;
  }

  /** Current Single-Row scroll indicator model (re-clamped to the latest measured sizes). */
  function scrollIndicator() {
    clampScrollX();
    return resolveSingleRowScrollIndicator({
      scrollX,
      maxScrollX: currentMaxScrollX(),
      viewportWidth,
      shellWidth,
      contentWidth,
    });
  }

  /** Current pan state (re-clamped to the latest measured sizes). */
  function scroll() {
    clampScrollX();
    return { scrollX, maxScrollX: currentMaxScrollX(), viewportWidth, contentWidth };
  }

  /** Logical height of the wrapped Multi-Row pill strip, for the Dock Controller's height request. */
  function rows() {
    return { wrappedHeight };
  }

  /** Measured logical M1 chrome metrics for the view's `packMultiRowItems` call. */
  function metrics() {
    return { dockWidth, rightControlsWidth, viewportWidth, contentWidth, wrappedHeight };
  }

  function originXFor(dockBounds, lightsPadding, leadingOffset = 0) {
    if (Number.isFinite(viewportLeft)) return viewportLeft;
    const lead = Number.isFinite(leadingOffset) && leadingOffset > 0 ? leadingOffset : 0;
    return Number.isFinite(dockBounds?.x) ? dockBounds.x + lightsPadding + lead : lightsPadding + lead;
  }

  function estimateMultiRowM1({
    pinnedItems = [],
    recentItems = [],
    lightsPadding = DOCK_GEOMETRY.row1PadLeft,
    leadingOffset = 0,
    dockBounds = null,
  }) {
    const dockLeft = Number.isFinite(dockBounds?.x)
      ? dockBounds.x
      : Number.isFinite(viewportLeft)
        ? viewportLeft
        : 0;
    const dockTop = Number.isFinite(dockBounds?.y)
      ? dockBounds.y
      : Number.isFinite(viewportTop)
        ? viewportTop
        : 0;
    const effectiveDockWidth = dockWidth > 0 ? dockWidth : Number(dockBounds?.width) || 0;
    const navW =
      Number.isFinite(leadingOffset) && leadingOffset > 0
        ? leadingOffset
        : DOCK_GEOMETRY.defaultNavWidth;
    const packed = packMultiRowItems({
      pinnedItems,
      recentItems,
      showDivider: pinnedItems.length > 0 && recentItems.length > 0,
      showPlus: true,
      dockWidth: effectiveDockWidth,
      lightsPadding,
      navWidth: navW,
      rightControlsWidth,
    });

    const out = new Array(pinnedItems.length);
    let divX = recordedDividerX;
    let divBounds = recordedDividerBounds;

    for (const row of packed.rows) {
      for (const item of row.items) {
        if (item.kind === "pinned") {
          const recorded = pillBounds.get(item.pill.id);
          out[item.index] = recorded ?? {
            left: dockLeft + item.box.left,
            right: dockLeft + item.box.right,
            top: dockTop + item.box.top,
            bottom: dockTop + item.box.bottom,
          };
        } else if (item.kind === "divider" && !divBounds) {
          const divInsetY = Math.round((packed.rowHeight - DOCK_DIVIDER_METRICS.height) / 2);
          const dx = dockLeft + item.box.left + DOCK_DIVIDER_METRICS.marginX;
          const dy = dockTop + item.box.top;
          divBounds = {
            left: dx,
            right: dx + DOCK_DIVIDER_METRICS.width,
            top: dy + divInsetY,
            bottom: dy + divInsetY + DOCK_DIVIDER_METRICS.height,
          };
          divX = dx + DOCK_DIVIDER_METRICS.width / 2;
        }
      }
    }

    if (!divBounds && out.length > 0) {
      const lastBox = out[out.length - 1];
      const divInsetY = Math.round((packed.rowHeight - DOCK_DIVIDER_METRICS.height) / 2);
      const dx = lastBox.right + DOCK_DIVIDER_METRICS.marginX;
      divBounds = {
        left: dx,
        right: dx + DOCK_DIVIDER_METRICS.width,
        top: lastBox.top + divInsetY,
        bottom: lastBox.top + divInsetY + DOCK_DIVIDER_METRICS.height,
      };
      divX = dx + DOCK_DIVIDER_METRICS.width / 2;
    }

    return { pinnedBounds: out, dividerX: divX, dividerBounds: divBounds };
  }

  function estimateMultiRowFallback(pinnedItems, originX, dockBounds) {
    const rowHeight = DOCK_GEOMETRY.multiRowHeight;
    const gapX = PILL_GAP_X;
    const gapY = 0;
    const originY = Number.isFinite(viewportTop)
      ? viewportTop
      : Number.isFinite(dockBounds?.y)
        ? dockBounds.y
        : 0;
    const maxRight = viewportWidth > 0 ? originX + viewportWidth : Infinity;
    const out = [];
    let cursorX = originX;
    let cursorY = originY;

    for (const pill of pinnedItems) {
      const recorded = pillBounds.get(pill.id);
      if (recorded) {
        out.push(recorded);
        cursorX = recorded.right + gapX;
        cursorY = recorded.top;
      } else {
        const width = pillWidths.get(pill.id) ?? DEFAULT_PILL_WIDTH;
        if (cursorX > originX && cursorX + width > maxRight) {
          cursorX = originX;
          cursorY += rowHeight + gapY;
        }
        const box = { left: cursorX, right: cursorX + width, top: cursorY, bottom: cursorY + rowHeight };
        out.push(box);
        cursorX = box.right + gapX;
      }
    }

    let divX = recordedDividerX;
    let divBounds = recordedDividerBounds;
    if (!divBounds && out.length > 0) {
      const divInsetY = Math.round((rowHeight - DOCK_DIVIDER_METRICS.height) / 2);
      let dx = cursorX + DOCK_DIVIDER_METRICS.marginX;
      let dy = cursorY;
      if (dx + DOCK_DIVIDER_METRICS.width + DOCK_DIVIDER_METRICS.marginX > maxRight) {
        dx = originX + DOCK_DIVIDER_METRICS.marginX;
        dy += rowHeight + gapY;
      }
      divBounds = {
        left: dx,
        right: dx + DOCK_DIVIDER_METRICS.width,
        top: dy + divInsetY,
        bottom: dy + divInsetY + DOCK_DIVIDER_METRICS.height,
      };
      divX = dx + DOCK_DIVIDER_METRICS.width / 2;
    }
    return { pinnedBounds: out, dividerX: divX, dividerBounds: divBounds };
  }

  function estimateSingleRow(pinnedItems, originX, sx) {
    const out = [];
    let cursor = originX - sx;
    for (const pill of pinnedItems) {
      const recorded = pillBounds.get(pill.id);
      if (recorded) {
        out.push(recorded);
        cursor = recorded.right + PILL_GAP_X;
      } else {
        const width = pillWidths.get(pill.id) ?? DEFAULT_PILL_WIDTH;
        out.push({ left: cursor, right: cursor + width });
        cursor += width + PILL_GAP_X;
      }
    }
    const fallbackDividerX =
      out.length > 0
        ? out[out.length - 1].right + DIVIDER_CENTER_OFFSET
        : null;
    return {
      pinnedBounds: out,
      dividerX: recordedDividerX ?? fallbackDividerX,
      dividerBounds: recordedDividerBounds,
    };
  }

  /**
   * Logical boxes of the Pinned pills plus the divider: hovered bounds when recorded, otherwise
   * synthesized from measured widths (M1 full-width rows in Multi-Row mode when `dockWidth` is known).
   */
  function pinnedLayout({
    pinnedItems = [],
    recentItems = [],
    dockMode: mode = dockMode,
    scrollX: sx = scrollX,
    lightsPadding = DOCK_GEOMETRY.row1PadLeft,
    leadingOffset = 0,
    dockBounds = null,
  } = {}) {
    const ids = pinnedItems.map((p) => p.id).join("|");
    const sig = `${ids}::${mode}::${Math.round(sx)}::${Math.round(viewportWidth)}::${Math.round(dockWidth)}::${Math.round(rightControlsWidth)}::${Math.round(lightsPadding)}::${Math.round(leadingOffset)}`;
    if (sig !== lastLayoutSig) {
      lastLayoutSig = sig;
      invalidate();
    }
    if (mode === "multi-row") {
      if (dockWidth > 0) {
        return estimateMultiRowM1({ pinnedItems, recentItems, lightsPadding, leadingOffset, dockBounds });
      }
      const originX = originXFor(dockBounds, lightsPadding, leadingOffset);
      return estimateMultiRowFallback(pinnedItems, originX, dockBounds);
    }
    const originX = originXFor(dockBounds, lightsPadding, leadingOffset);
    return estimateSingleRow(pinnedItems, originX, sx);
  }

  /** Window-absolute logical dock geometry published to the Drag Runtime's dock region. */
  function exportLayout({
    pinnedItems = [],
    recentItems = [],
    dockMode: mode = dockMode,
    scrollX: sx = scrollX,
    lightsPadding = DOCK_GEOMETRY.row1PadLeft,
    leadingOffset = 0,
    dockBounds = null,
  } = {}) {
    const est = pinnedLayout({
      pinnedItems,
      recentItems,
      dockMode: mode,
      scrollX: sx,
      lightsPadding,
      leadingOffset,
      dockBounds,
    });
    const pinnedBounds = est.pinnedBounds.map((box, idx) => ({
      ...box,
      pinIndex: Number.isFinite(pinnedItems[idx]?.pinIndex) ? pinnedItems[idx].pinIndex : idx,
    }));
    const hasDivider = pinnedItems.length > 0 && recentItems.length > 0;
    const isMultiRow = mode === "multi-row";
    const lead = Number.isFinite(leadingOffset) && leadingOffset > 0 ? leadingOffset : 0;
    const areaLeft =
      isMultiRow && dockWidth > 0 && Number.isFinite(dockBounds?.x)
        ? dockBounds.x
        : originXFor(dockBounds, lightsPadding, lead);
    const areaTop = Number.isFinite(dockBounds?.y)
      ? dockBounds.y
      : Number.isFinite(viewportTop)
        ? Math.max(0, viewportTop)
        : 0;
    const areaHeight =
      Number.isFinite(dockBounds?.height) && dockBounds.height > 0
        ? dockBounds.height
        : dockHeightForRows(1);
    const fallbackWidth = Number.isFinite(dockBounds?.width)
      ? isMultiRow && dockWidth > 0
        ? dockBounds.width
        : Math.max(0, dockBounds.width - lightsPadding - lead - 160)
      : 0;
    const areaWidth = isMultiRow && dockWidth > 0 ? dockWidth : viewportWidth > 0 ? viewportWidth : fallbackWidth;

    return {
      dockMode: isMultiRow ? "multi-row" : "single-row",
      pillAreaBounds:
        areaWidth > 0 && areaHeight > 0
          ? { x: areaLeft, y: areaTop, width: areaWidth, height: areaHeight }
          : null,
      pinnedBounds,
      dividerX: hasDivider ? est.dividerX : null,
      dividerBounds: hasDivider ? est.dividerBounds : null,
      // Where the divider centre sits right of the last Pinned Item; the Drag Runtime's pin/Recent
      // boundary when no divider is published.
      dividerOffset: DIVIDER_CENTER_OFFSET,
      pinnedCount: pinnedItems.length,
      recentCount: recentItems.length,
    };
  }

  return {
    measure,
    recordPill,
    recordDivider,
    invalidate,
    setDockMode,
    wheel,
    ensurePillVisible,
    scrollIndicator,
    scroll,
    rows,
    metrics,
    pinnedLayout,
    exportLayout,
  };
}
