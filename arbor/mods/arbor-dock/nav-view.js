// Focus Dock leading `< >` Session navigation controls and right-click MRU history popup
// (`props().overlayMode === "history-menu"`).
// Keeps `arbor-dock/main.js` concise while honoring Variant A dimensions (`24x26px` buttons,
// `1x14px` separator, `window_drag` propagation stop, and explicit bounded `.h(px)` on `kind: "popup"`).

import { div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { ACCENT_SWATCH_RADIUS, resolveAccentHex } from "./core/accent.js";
import { hexAlpha } from "./core/color.js";
import {
  DOCK_NAV_CLUSTER_METRICS,
  estimateHistoryMenuHeight,
  formatNavButtonTooltip,
  formatNavShortcut,
} from "./core/dock-history.js";
import { DEFAULT_LOCALE, createTranslator } from "./core/i18n.js";
import { RADIUS, SPACE, TYPE, disabledInk } from "./core/scale.js";
import { pillStatusIndicator } from "./pill-view.js";

const stop = (_e, cx) => cx.stop_propagation();

export function anchorFromEvent(e) {
  if (e?.bounds) {
    return {
      x: Math.round(e.bounds.x),
      y: Math.round(e.bounds.y + e.bounds.height + 4),
    };
  }
  return e?.position ?? null;
}

function renderNavButton(t, { id, icon, enabled, tooltip, onClick, onRightClick, onHover, onMouseDownLeft }) {
  return div()
    .id(id)
    .w(DOCK_NAV_CLUSTER_METRICS.buttonWidth)
    .h(DOCK_NAV_CLUSTER_METRICS.buttonHeight)
    .rounded(RADIUS.sm)
    .flex_none()
    .flex()
    .items_center()
    .justify_center()
    .when(enabled, (el) =>
      el
        .cursor_pointer()
        .text_color(t.muted)
        .hover((s) => s.bg(t.hover).text_color(t.foreground)),
    )
    .when(!enabled, (el) => el.text_color(disabledInk(t)))
    .tooltip(tooltip)
    .on_hover((hovered, hoverCx) => onHover?.(hovered, hoverCx))
    .on_mouse_down("left", (e, cx) => {
      cx.stop_propagation();
      onMouseDownLeft?.(e, cx);
    })
    .on_mouse_down("right", (e, cx) => {
      cx.stop_propagation();
      onRightClick?.(anchorFromEvent(e), cx);
    })
    .on_click((_e, clickCx) => {
      clickCx.stop_propagation();
      if (enabled) onClick?.(clickCx);
    })
    .child(svg(icon).size(14).flex_none());
}

/**
 * Leading `< >` Back/Forward button cluster separated by a `1x14px` hairline before the first
 * Pinned Item. Exact logical width matches `DOCK_NAV_CLUSTER_METRICS.clusterWidth` (56px).
 */
export function renderDockNavCluster(
  t,
  nav,
  {
    locale = DEFAULT_LOCALE,
    isMultiRow = false,
    keysList = [],
    platform = "macos",
    onBack,
    onForward,
    onHoverChange,
    onOpenHistoryMenu,
    onClearDrag,
    onDismissHoverCard,
  } = {},
) {
  const canGoBack = Boolean(nav?.canGoBack);
  const canGoForward = Boolean(nav?.canGoForward);
  const backShortcut = formatNavShortcut("arbor-dock.back", keysList, platform);
  const forwardShortcut = formatNavShortcut("arbor-dock.forward", keysList, platform);
  const backTooltip = formatNavButtonTooltip("back", nav?.backTarget ?? null, {
    locale,
    shortcut: backShortcut,
    platform,
  });
  const forwardTooltip = formatNavButtonTooltip("forward", nav?.forwardTarget ?? null, {
    locale,
    shortcut: forwardShortcut,
    platform,
  });

  const preparePress = (cx) => {
    onClearDrag?.();
    onDismissHoverCard?.(cx);
  };

  return h_flex()
    .id("arbor-dock-nav-cluster")
    .w(DOCK_NAV_CLUSTER_METRICS.clusterWidth)
    .flex_none()
    .items_center()
    .child(
      renderNavButton(t, {
        id: "arbor-dock-nav-back",
        icon: "mods/workspace-chrome/chevron-left.svg",
        enabled: canGoBack,
        tooltip: backTooltip,
        onMouseDownLeft: (_e, cx) => preparePress(cx),
        onHover: (hovered, cx) => onHoverChange?.("back", hovered && canGoBack, cx),
        onClick: (cx) => onBack?.(cx),
        onRightClick: (at, cx) => {
          preparePress(cx);
          onOpenHistoryMenu?.(at, cx);
        },
      }),
    )
    .child(div().w(DOCK_NAV_CLUSTER_METRICS.buttonGap).flex_none())
    .child(
      renderNavButton(t, {
        id: "arbor-dock-nav-forward",
        icon: "mods/workspace-chrome/chevron-right.svg",
        enabled: canGoForward,
        tooltip: forwardTooltip,
        onMouseDownLeft: (_e, cx) => preparePress(cx),
        onHover: (hovered, cx) => onHoverChange?.("forward", hovered && canGoForward, cx),
        onClick: (cx) => onForward?.(cx),
        onRightClick: (at, cx) => {
          preparePress(cx);
          onOpenHistoryMenu?.(at, cx);
        },
      }),
    )
    .child(
      div()
        .id("arbor-dock-nav-sep")
        .w(DOCK_NAV_CLUSTER_METRICS.separatorWidth)
        .h(DOCK_NAV_CLUSTER_METRICS.separatorHeight)
        .ml(DOCK_NAV_CLUSTER_METRICS.separatorMarginLeft)
        .mr(DOCK_NAV_CLUSTER_METRICS.separatorMarginRight)
        .flex_none()
        .bg(t.border),
    );
}

/** Start the check-safe `nextCommand()` consumer on the primary Focus Dock instance only. */
export function startDockNavCommandLoop(view, herdr, cx) {
  if (view.overlayMode || typeof herdr.nextCommand !== "function") return;
  if (herdr.checking?.() || !herdr.window()) return;
  cx.spawn(async (spawnCx) => {
    while (!view.closed) {
      let cmd = null;
      try {
        cmd = await herdr.nextCommand();
      } catch {
        break;
      }
      if (view.closed || !cmd) break;
      const result = view.controller.handleCommand(cmd, { sessionNonce: view.sessionNonce });
      if (result) {
        view.hoveredNavButton = null;
        view.dismissHoverCard();
        try {
          spawnCx.notify();
        } catch {}
      }
    }
  });
}

/**
 * Right-click `< >` MRU history popup (`kind: "popup"`).
 * Always sets an explicit bounded pixel `.h(computedPx)` on the root per CONTRIBUTING.md §5.1.
 */
export function renderHistoryMenuPopup({
  theme: t,
  entries = [],
  locale = DEFAULT_LOCALE,
  scrollHandle = null,
  focusHandle = null,
  onSelect,
  onClose,
}) {
  const tr = createTranslator(locale);
  const list = Array.isArray(entries) ? entries : [];
  const computedHeight = estimateHistoryMenuHeight(list.length);

  const header = h_flex()
    .flex_none()
    .w_full()
    .h(30)
    .px(SPACE.s4)
    .items_center()
    .border_b(1)
    .border_color(hexAlpha(t.border, "99"))
    .child(
      div()
        .text_size(TYPE.xs)
        .font_semibold()
        .text_color(t.dim)
        .child(tr("dock.nav.historyTitle")),
    );

  const rows =
    list.length === 0
      ? [
          div()
            .id("arbor-history-menu-empty")
            .h(34)
            .px(SPACE.s4)
            .flex()
            .items_center()
            .text_size(TYPE.sm)
            .text_color(t.dim)
            .child(tr("dock.nav.historyEmpty")),
        ]
      : list.map((entry) => {
          const statusEl = pillStatusIndicator(t, entry.status, false);
          const trailingLabel =
            entry.role === "current"
              ? tr("dock.mru.tag.current")
              : entry.role === "previous"
                ? tr("dock.mru.tag.previous")
                : entry.workspaceName || "";
          return h_flex()
            .id(`arbor-history-row-${entry.tabId}`)
            .h(32)
            .px(SPACE.s4)
            .gap(SPACE.s4)
            .rounded(RADIUS.md)
            .flex_none()
            .items_center()
            .cursor_pointer()
            .hover((s) => s.bg(t.hover))
            .on_mouse_down("left", stop)
            .on_mouse_down("right", stop)
            .on_click((_e, clickCx) => {
              clickCx.stop_propagation();
              onSelect?.(entry, clickCx);
            })
            .child(
              div()
                .size(6)
                .rounded(ACCENT_SWATCH_RADIUS)
                .flex_none()
                .bg(resolveAccentHex(entry.accentKey, t)),
            )
            .child(
              div()
                .flex_1()
                .min_w(0)
                .truncate()
                .text_size(TYPE.md)
                .when(entry.role === "current", (el) => el.font_medium())
                .text_color(t.foreground)
                .child(entry.title || tr("dock.fallback.terminal")),
            )
            .when(Boolean(statusEl), (el) => el.child(statusEl))
            .when(Boolean(trailingLabel), (el) =>
              el.child(
                div()
                  .flex_none()
                  .max_w(104)
                  .truncate()
                  .text_size(TYPE.xs)
                  .text_color(t.dim)
                  .child(trailingLabel),
              ),
            );
        });

  return v_flex()
    .id("arbor-dock-history-popup")
    .w_full()
    .min_h(0)
    .h(computedHeight)
    .bg(t.popover)
    .text_color(t.foreground)
    .when(Boolean(focusHandle), (el) => el.track_focus(focusHandle))
    .on_key_down((e, keyCx) => {
      const key = String(e?.key ?? "").toLowerCase();
      if (key === "escape") {
        keyCx.stop_propagation();
        onClose?.();
      }
    })
    .child(header)
    .child(
      v_flex()
        .id("arbor-dock-history-list")
        .flex_1()
        .min_h(0)
        .p(SPACE.s3)
        .gap(SPACE.s1)
        .overflow_y_scrollbar()
        .when(Boolean(scrollHandle), (el) => el.track_scroll(scrollHandle))
        .children(rows),
    );
}
