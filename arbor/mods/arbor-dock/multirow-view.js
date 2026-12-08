// M1 full-width Multi-Row Focus Dock renderer.
// Row 1 shares horizontal width with leading `< >` navigation (`navCluster`) and trailing
// `Files / Changes` controls (`rightControls`). Rows 2+ span the FULL dock width with a subtle
// `1px` top hairline (`hexAlpha(t.border, "55")`), eliminating the ~190px right-side void under
// `Files / Changes`. Non-last rows and final rows with >= 3 tabs stretch elastically (`flex_1`,
// `DOCK_GEOMETRY.filled*Width`) right up to strip-end `+`; only orphan 1–2 tab final rows stay bounded
// (`DOCK_GEOMETRY.lastRow*Width`). Every size comes from `core/dock-layout.js`.
// Keeps `arbor-dock/main.js` comfortably under the 800-line view cap.

import { div } from "gpui-kit";
import { Scrollbar, h_flex, v_flex } from "gpui-base";
import { hexAlpha } from "./core/color.js";
import {
  DOCK_GEOMETRY,
  SINGLE_ROW_SCROLL_INDICATOR,
  packMultiRowItems,
} from "./core/dock-layout.js";
import { RADIUS } from "./core/scale.js";
import { renderDropBar } from "./pill-view.js";

const pct = (fraction) => `${Math.round(Math.max(0, Math.min(1, fraction)) * 10000) / 100}%`;

/**
 * Display-only Single-Row scroll indicator: a thin track along the TOP edge of the strip viewport,
 * so it never reads as a Variant A bottom rail or the focused tab's bottom bar (ADR 0013).
 * Absolutely positioned, so showing or moving it never shifts the tabs.
 */
function renderScrollIndicator(t, indicator) {
  return div()
    .id("arbor-dock-scroll-indicator")
    .absolute()
    .top(0)
    .left(0)
    .right(0)
    .h(SINGLE_ROW_SCROLL_INDICATOR.height)
    .bg(hexAlpha(t.border, "66"))
    .child(
      div()
        .id("arbor-dock-scroll-indicator-thumb")
        .absolute()
        .top(0)
        .h_full()
        .left(pct(indicator.thumbOffset))
        .w(pct(indicator.thumbWidth))
        .rounded(RADIUS.pill)
        .bg(t.dim),
    );
}

export function buildSingleRowCallbacks(view, { scrollX, onSyncGeometry }) {
  return {
    onShellSizeChange: (sz, sizeCx) => {
      if (view.dockLayout.measure({ zoom: view.currentZoom(), shellWidth: sz.width })) sizeCx.notify();
    },
    onViewportSizeChange: (sz, sizeCx) => {
      if (view.dockLayout.measure({ zoom: view.currentZoom(), viewportWidth: sz.width })) {
        onSyncGeometry?.();
        sizeCx.notify();
      }
    },
    onStripSizeChange: (sz, sizeCx) => {
      if (view.dockLayout.measure({ zoom: view.currentZoom(), contentWidth: sz.width })) sizeCx.notify();
    },
    onWindowMouseMove: (e) => {
      if (!e.bounds) return;
      const curZoom = view.currentZoom();
      view.dockLayout.measure({ origin: { left: e.bounds.x / curZoom, top: e.bounds.y / curZoom } });
    },
    onScrollWheel: (ev, wheelCx) => {
      wheelCx.stop_propagation();
      if (view.dockLayout.wheel(ev) !== scrollX) {
        view.dismissHoverCard();
        wheelCx.notify();
      }
    },
  };
}

/**
 * Single-Row horizontally wheel-pannable Focus Dock (38px) with pure Variant A Bottom-Rail tabs and a
 * display-only top-edge scroll indicator when the tabs overflow.
 */
export function renderSingleRowDock(
  t,
  {
    pinnedItems = [],
    recentItems = [],
    showDivider = false,
    showRecentDetach = false,
    showPlus = false,
    lightsPadding = DOCK_GEOMETRY.row1PadLeft,
    scrollX = 0,
    scrollIndicator = null,
    activeDropSlot = null,
    tabDropTarget = null,
    restoreSidebarButton = null,
    navCluster,
    rightControls,
    renderPinned,
    renderDivider,
    renderRecent,
    renderDetach,
    renderPlus,
    onShellSizeChange,
    onViewportSizeChange,
    onStripSizeChange,
    onWindowMouseMove,
    onScrollWheel,
    onCancelRightUp,
  },
) {
  const pillElements = [];
  for (let i = 0; i < pinnedItems.length; i += 1) {
    if (activeDropSlot === i) pillElements.push(renderDropBar(t, `arbor-drop-${i}`));
    pillElements.push(renderPinned(pinnedItems[i], i));
  }
  if (activeDropSlot === pinnedItems.length) {
    pillElements.push(renderDropBar(t, "arbor-drop-end"));
  }
  if (showDivider) pillElements.push(renderDivider());
  for (let j = 0; j < recentItems.length; j += 1) {
    const pill = recentItems[j];
    const tabDrop = tabDropTarget?.tabId === pill.tabId ? tabDropTarget.place : null;
    if (tabDrop === "before") pillElements.push(renderDropBar(t, `arbor-tab-drop-${pill.id}`));
    pillElements.push(renderRecent(pill, j));
    if (tabDrop === "after") pillElements.push(renderDropBar(t, `arbor-tab-drop-${pill.id}`));
  }
  if (showRecentDetach) pillElements.push(renderDetach());
  if (showPlus) pillElements.push(renderPlus());

  const pillArea = div()
    .id("arbor-dock-viewport")
    .relative()
    .flex_1()
    .min_w(0)
    .h_full()
    .overflow_hidden()
    .flex()
    .items_center()
    .on_size_change((sz, sizeCx) => onViewportSizeChange?.(sz, sizeCx))
    .on_window_mouse_move((e) => onWindowMouseMove?.(e))
    .on_scroll_wheel((ev, wheelCx) => onScrollWheel?.(ev, wheelCx))
    .on_window_mouse_up("right", (e, upCx) => onCancelRightUp?.(e, upCx))
    .child(
      h_flex()
        .id("arbor-dock-strip")
        .relative()
        .left(-scrollX)
        .h_full()
        .flex_none()
        .items_center()
        .gap(0)
        .on_size_change((sz, sizeCx) => onStripSizeChange?.(sz, sizeCx))
        .children(pillElements),
    )
    .when(Boolean(scrollIndicator?.visible), (el) => el.child(renderScrollIndicator(t, scrollIndicator)));

  const scrollShell = h_flex()
    .id("arbor-dock-scroll-shell")
    .flex_1()
    .min_w(0)
    .h_full()
    .items_center()
    .gap(0)
    .on_size_change((sz, sizeCx) => onShellSizeChange?.(sz, sizeCx))
    .child(pillArea);

  return h_flex()
    .size_full()
    .min_w(0)
    .pl(lightsPadding)
    .pr(DOCK_GEOMETRY.row1PadRight)
    .gap(DOCK_GEOMETRY.row1Gap)
    .items_center()
    .when(Boolean(restoreSidebarButton), (el) => el.child(restoreSidebarButton))
    .child(navCluster)
    .child(scrollShell)
    .child(rightControls);
}

/**
 * Pack Focus Dock items with the single-source-of-truth M1 packer and build the GPUI tree.
 * Returns `{ packed, element }` so the caller can immediately sync `wrappedHeight` without lag.
 */
export function renderMultiRowDock(
  t,
  {
    pinnedItems = [],
    recentItems = [],
    showDivider = false,
    showRecentDetach = false,
    showPlus = false,
    dockWidth = 0,
    lightsPadding = DOCK_GEOMETRY.row1PadLeft,
    navWidth = DOCK_GEOMETRY.defaultNavWidth,
    rightControlsWidth = DOCK_GEOMETRY.defaultRightControlsWidth,
    activeDropSlot = null,
    tabDropTarget = null,
    restoreSidebarButton = null,
    navCluster,
    rightControls,
    wrapScroll,
    renderPinned,
    renderDivider,
    renderRecent,
    renderDetach,
    renderPlus,
    onCancelRightUp,
  },
) {
  const packed = packMultiRowItems({
    pinnedItems,
    recentItems,
    showDivider,
    showRecentDetach,
    showPlus,
    dockWidth,
    lightsPadding,
    navWidth,
    rightControlsWidth,
  });

  const { rows, rowHeight } = packed;
  const lastPinnedIdx = pinnedItems.length - 1;

  const buildRowChildren = (row) => {
    // Rows 2+ carry `.border_t(1)` inside `.h(rowHeight)`, so inner tab height is `rowHeight - 1`
    // to prevent clipping the bottom 1px of a focused tab's 2.5px Workspace Accent bar.
    const itemRowHeight = row.isFirst ? rowHeight : Math.max(1, rowHeight - 1);
    const children = [];
    for (const item of row.items) {
      if (item.kind === "pinned") {
        if (activeDropSlot === item.index) {
          children.push(renderDropBar(t, `arbor-drop-${item.index}`));
        }
        children.push(renderPinned(item.pill, item.index, { rowSizing: row.sizing, rowHeight: itemRowHeight }));
        if (item.index === lastPinnedIdx && activeDropSlot === pinnedItems.length) {
          children.push(renderDropBar(t, "arbor-drop-end"));
        }
      } else if (item.kind === "divider") {
        children.push(renderDivider());
      } else if (item.kind === "recent") {
        const tabDrop = tabDropTarget?.tabId === item.pill.tabId ? tabDropTarget.place : null;
        if (tabDrop === "before") {
          children.push(renderDropBar(t, `arbor-tab-drop-${item.pill.id}`));
        }
        children.push(renderRecent(item.pill, item.index, { rowSizing: row.sizing, rowHeight: itemRowHeight }));
        if (tabDrop === "after") {
          children.push(renderDropBar(t, `arbor-tab-drop-${item.pill.id}`));
        }
      } else if (item.kind === "detach") {
        children.push(renderDetach());
      } else if (item.kind === "plus") {
        children.push(renderPlus());
      }
    }
    // When there are zero pinned items and an active drop targets slot 0, show drop bar at Row 1 start.
    if (row.isFirst && pinnedItems.length === 0 && activeDropSlot === 0) {
      children.unshift(renderDropBar(t, "arbor-drop-0"));
    }
    return children;
  };

  const firstRow = rows[0];
  const extraRows = rows.slice(1);
  const topHairlineColor = hexAlpha(t.border, "55");

  const row1El = h_flex()
    .id("arbor-dock-m1-row-0")
    .w_full()
    .h(rowHeight)
    .flex_none()
    .pl(lightsPadding)
    .pr(DOCK_GEOMETRY.row1PadRight)
    .gap(DOCK_GEOMETRY.row1Gap)
    .items_center()
    .when(Boolean(restoreSidebarButton), (el) => el.child(restoreSidebarButton))
    .child(navCluster)
    .child(
      h_flex()
        .id("arbor-dock-m1-row-0-tabs")
        .flex_1()
        .min_w(0)
        .h_full()
        .items_center()
        .gap(0)
        .children(buildRowChildren(firstRow)),
    )
    .child(rightControls);

  const extraRowEls = extraRows.map((row) =>
    h_flex()
      .id(`arbor-dock-m1-row-${row.rowIndex}`)
      .w_full()
      .h(rowHeight)
      .flex_none()
      .items_center()
      .gap(0)
      .border_t(1)
      .border_color(topHairlineColor)
      .children(buildRowChildren(row)),
  );

  const element = v_flex()
    .id("arbor-dock-m1-container")
    .size_full()
    .min_w(0)
    .min_h(0)
    .on_window_mouse_up("right", (e, upCx) => onCancelRightUp?.(e, upCx))
    .child(row1El)
    .when(extraRowEls.length > 0, (col) =>
      col.child(
        div()
          .w_full()
          .flex_1()
          .min_w(0)
          .min_h(0)
          .relative()
          .child(
            v_flex()
              .id("arbor-dock-wrap-viewport")
              .absolute()
              .inset_0()
              .overflow_y_scroll()
              .track_scroll(wrapScroll)
              .children(extraRowEls),
          )
          .child(Scrollbar.vertical("arbor-dock-wrap-viewport").absolute().inset_0()),
      ),
    );

  return { packed, element };
}
