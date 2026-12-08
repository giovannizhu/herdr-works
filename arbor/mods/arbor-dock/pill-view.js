// Focus Dock Variant A (Bottom-Rail Hierarchy — untinted chrome surface, inset bottom rail on
// inactive tabs, seamless t.background + full-width bottom bar on focused tabs) tab views:
// full-height borderless tabs (38px single-row / M1 multi-row) with zero leading dot on tabs,
// clean untinted t.chrome on inactive tabs (t.hover on hover) with inset 2px Workspace Accent
// bottom rail, crisp t.background + full-width 100% bottom Workspace Accent bar on focused tabs,
// unboxed brand/folder icons, bare multi-pane status pips, zero-overlap reserved 22px trailing slot
// (status -> x on hover), quiet strip-end + button, split-aware hover card (keeping Workspace Accent
// swatch), drop indicator, and divider views.
// Keeps `arbor-dock/main.js` focused on dock lifecycle, drag coordination, and layout orchestration.

import { div, image, svg } from "gpui-kit";
import { h_flex, v_flex, Popup } from "gpui-base";
import { ACCENT_SWATCH_RADIUS, resolveAccentHex } from "./core/accent.js";
import { isAttentionStatus, statusToken } from "./core/agent-status.js";
import {
  PILL_CAPSULE_SPECS,
  buildPillHoverCardModel,
  buildSplitPanePips,
  compositeOver,
  hexAlpha,
  resolveDividerVisualState,
  resolveDockPillVisuals,
  resolvePillDisplayTitle,
  resolvePillHoverActionSurface,
  resolveTabTrailingActionIcon,
  resolveTabTrailingSlot,
} from "./core/dock-controller.js";
import { DOCK_GEOMETRY, dockRowHeight } from "./core/dock-layout.js";
import { DEFAULT_LOCALE, createTranslator, formatCount } from "./core/i18n.js";
import { RADIUS, SPACE, TYPE, disabledInk } from "./core/scale.js";

const stop = (_e, cx) => cx.stop_propagation();
// Hover card title line box (px); the title wraps to at most two of these.
const TITLE_LINE_PX = 17;

export function pillAccentSwatch(t, accentKey, dormant) {
  return div()
    .size(6)
    .rounded(ACCENT_SWATCH_RADIUS)
    .flex_none()
    .bg(resolveAccentHex(accentKey, t))
    .when(Boolean(dormant), (el) => el.opacity(0.45));
}

export function pillProgramIcon(program, size, color) {
  if (!program?.icon) return null;
  return program.tint
    ? svg(program.icon).size(size).flex_none().text_color(color)
    : image(program.icon).w(size).h(size).flex_none();
}

function renderPillLeadingIcon(pill, visuals) {
  if (pill.kind === "session") {
    return (
      pillProgramIcon(pill.program, 14, visuals.iconColor) ??
      svg("mods/workspace-chrome/terminal.svg").size(13).flex_none().text_color(visuals.iconColor)
    );
  }
  if (pill.kind === "branch-group") {
    return svg("mods/workspace-chrome/git-branch.svg").size(13).flex_none().text_color(visuals.folderIconColor);
  }
  return svg("mods/workspace-chrome/folder.svg")
    .size(13)
    .flex_none()
    .text_color(visuals.folderIconColor);
}

export function pillStatusIndicator(t, status, dormant) {
  if (dormant || !isAttentionStatus(status)) return null;
  const color = t[statusToken(status)];
  if (status === "working") {
    return svg("mods/workspace-chrome/spinner.svg")
      .size(11)
      .flex_none()
      .text_color(color)
      .spin(900);
  }
  if (status === "blocked") {
    return div()
      .size(14)
      .rounded(RADIUS.sm)
      .flex_none()
      .flex()
      .items_center()
      .justify_center()
      .bg(hexAlpha(color, "24"))
      .text_color(color)
      .text_size(TYPE.xs)
      .font_bold()
      .child("!");
  }
  if (status === "done") {
    return div().size(6).rounded(RADIUS.pill).flex_none().bg(color);
  }
  return null;
}

export function renderSplitPanePips(t, pill) {
  const pipModel = buildSplitPanePips(pill?.splitPanes, pill?.paneCount, t);
  if (!pipModel) return null;

  return h_flex()
    .id(`arbor-pill-pips-${pill.id}`)
    .items_center()
    .gap(SPACE.s2)
    .flex_none()
    .children(
      pipModel.pips.map((pip, idx) =>
        div()
          .id(`arbor-pill-pip-${pill.id}-${idx}`)
          .size(6)
          .rounded(RADIUS.pill)
          .flex_none()
          .bg(pip.color),
      ),
    )
    .when(pipModel.overflowCount > 0, (el) =>
      el.child(
        div()
          .flex_none()
          .text_size(TYPE.xs)
          .font_semibold()
          .text_color(t.muted)
          .child(`+${pipModel.overflowCount}`),
      ),
    );
}

export function renderDropBar(t, id) {
  return div().id(id).w(2).h(20).rounded(RADIUS.pill).flex_none().bg(t.accent);
}

export function renderDockDivider(t, { drag = null, onRecordBounds } = {}) {
  const divider = resolveDividerVisualState({ drag, theme: t });
  return div()
    .id("arbor-dock-divider")
    .w(divider.width)
    .h(divider.height)
    .rounded(divider.radius)
    .mx(divider.marginX)
    .flex_none()
    .bg(divider.bg)
    .on_mouse_move((e) => {
      if (e.bounds) onRecordBounds?.(e.bounds);
    });
}

function renderSplitHoverCard(
  t,
  pill,
  card,
  { onDismissHoverCard, onFocusSplitPane, onDetachSplitPane, locale = DEFAULT_LOCALE } = {},
) {
  const tr = createTranslator(locale);
  const rowBaseBg = t.surface ?? t.raised;
  const focusedRowBg = t.selected ?? t.raised;
  const detachBtnHoverBg = t.hover ? compositeOver(t.hover, t.raised) : t.selected;
  const headerRight = card.branch
    ? h_flex()
        .h(18)
        .px(SPACE.s2)
        .gap(SPACE.s1)
        .items_center()
        .rounded(RADIUS.sm)
        .bg(t.raised)
        .flex_none()
        .max_w(116)
        .child(
          svg("mods/workspace-chrome/git-branch.svg")
            .size(10)
            .flex_none()
            .text_color(t.muted),
        )
        .child(
          div()
            .min_w(0)
            .truncate()
            .text_size(TYPE.sm)
            .text_color(t.muted)
            .child(card.branch),
        )
    : card.isRemote
      ? h_flex()
          .gap(SPACE.s2)
          .items_center()
          .flex_none()
          .child(svg("mods/workspace-chrome/server.svg").size(10).flex_none().text_color(t.dim))
          .child(div().text_size(TYPE.sm).text_color(t.muted).child(card.machineLabel))
      : null;

  return v_flex()
    .id(`arbor-hover-card-${pill.id}`)
    .w(286)
    .p(SPACE.s4)
    .gap(SPACE.s3)
    .rounded(RADIUS.lg)
    .bg(t.popover)
    .border(1)
    .border_color(t.border)
    .on_mouse_down("left", stop)
    .on_mouse_down("right", stop)
    .on_click(stop)
    .child(
      h_flex()
        .gap(SPACE.s3)
        .items_center()
        .min_w(0)
        .child(pillAccentSwatch(t, card.accentKey, card.dormant))
        .child(
          h_flex()
            .flex_1()
            .min_w(0)
            .gap(SPACE.s2)
            .items_center()
            .child(
              div()
                .min_w(0)
                .truncate()
                .text_size(TYPE.md)
                .font_semibold()
                .text_color(t.foreground)
                .child(card.workspaceName || card.title),
            )
            .child(
              div()
                .flex_none()
                .text_size(TYPE.sm)
                .text_color(t.muted)
                .child(`· ${formatCount(locale, "dock.hover.splitPaneCount", card.paneCount)}`),
            ),
        )
        .when(Boolean(headerRight), (row) => row.child(headerRight)),
    )
    .child(div().h(1).bg(hexAlpha(t.border, "88")))
    .child(
      v_flex()
        .gap(SPACE.s2)
        .children(
          card.splitPanes.map((pane, idx) => {
            const paneKey = pane.paneId || idx;
            const paneIcon =
              pillProgramIcon(pane.program, 12, pane.focused ? t.foreground : t.muted) ??
              svg("mods/workspace-chrome/terminal.svg")
                .size(12)
                .flex_none()
                .text_color(pane.focused ? t.foreground : t.muted);
            const paneStatusEl = pillStatusIndicator(t, pane.status, false);

            const rowBg = pane.focused ? focusedRowBg : rowBaseBg;
            const rowHoverBg = t.hover ? compositeOver(t.hover, rowBg) : rowBg;

            return h_flex()
              .id(`arbor-hover-pane-${pill.id}-${paneKey}`)
              .h(30)
              .px(SPACE.s4)
              .gap(SPACE.s3)
              .items_center()
              .rounded(RADIUS.md)
              .cursor_pointer()
              .bg(rowBg)
              .hover((s) => s.bg(rowHoverBg))
              .on_mouse_down("left", (_e, cx) => {
                cx.stop_propagation();
                onDismissHoverCard?.(cx);
                onFocusSplitPane?.(pane, cx);
              })
              .on_mouse_down("right", (_e, cx) => {
                cx.stop_propagation();
                onDismissHoverCard?.(cx);
              })
              .on_click(stop)
              .child(paneIcon)
              .child(
                div()
                  .flex_1()
                  .min_w(0)
                  .truncate()
                  .text_size(TYPE.md)
                  .when(pane.focused, (el) => el.font_medium())
                  .text_color(t.foreground)
                  .child(pane.title),
              )
              .when(Boolean(paneStatusEl), (row) => row.child(paneStatusEl))
              .when(pane.focused, (row) =>
                row.child(
                  div()
                    .px(SPACE.s3)
                    .h(18)
                    .rounded(RADIUS.sm)
                    .flex_none()
                    .flex()
                    .items_center()
                    .bg(t.raised)
                    .text_color(t.muted)
                    .text_size(TYPE.xs)
                    .font_medium()
                    .child(tr("canopy.tag.focused")),
                ),
              )
              .when(pane.canDetach, (row) =>
                row.child(
                  div()
                    .id(`arbor-hover-detach-${pill.id}-${paneKey}`)
                    .px(SPACE.s3)
                    .h(18)
                    .rounded(RADIUS.sm)
                    .flex_none()
                    .flex()
                    .items_center()
                    .cursor_pointer()
                    .bg(t.raised)
                    .text_color(t.muted)
                    .text_size(TYPE.xs)
                    .hover((s) => s.bg(detachBtnHoverBg).text_color(t.foreground))
                    .tooltip(tr("dock.hover.detachSplitPaneTooltip"))
                    .on_mouse_down("left", (_e, cx) => {
                      cx.stop_propagation();
                      onDismissHoverCard?.(cx);
                      onDetachSplitPane?.(pill, pane, cx);
                    })
                    .on_mouse_down("right", (_e, cx) => {
                      cx.stop_propagation();
                      onDismissHoverCard?.(cx);
                    })
                    .on_click(stop)
                    .child(pane.focused ? "↗" : tr("dock.hover.detachButton")),
                ),
              );
          }),
        ),
    );
}

export function renderPillHoverCard(t, pill, handlers = {}) {
  const card = pill.hoverCard ?? buildPillHoverCardModel(pill, handlers.locale ?? DEFAULT_LOCALE);
  if (!card) return div();

  const { onHoverCardHover } = handlers;
  if (card.isSplit && Array.isArray(card.splitPanes) && card.splitPanes.length > 0) {
    return div()
      .pt(SPACE.s2)
      .on_hover((hovered, hoverCx) => onHoverCardHover?.(pill.id, hovered, hoverCx))
      .child(renderSplitHoverCard(t, pill, card, handlers));
  }

  const headerIcon =
    card.kind === "session"
      ? (pillProgramIcon(card.program, 13, t.foreground) ??
        svg("mods/workspace-chrome/terminal.svg").size(13).flex_none().text_color(t.muted))
      : svg(`mods/workspace-chrome/${card.kind === "branch-group" ? "git-branch" : "folder"}.svg`)
          .size(13)
          .flex_none()
          .text_color(card.dormant ? t.dim : t.muted);

  let badgeEl = null;
  if (card.statusBadge) {
    // `tone` is the Agent Status token (or `dormant`, which stays quiet).
    const toneColor = card.statusBadge.tone === "dormant" ? null : t[card.statusBadge.tone];
    const badgeBg = toneColor ? hexAlpha(toneColor, "22") : t.raised;
    const badgeFg = toneColor ?? t.dim;
    badgeEl = div()
      .px(SPACE.s3)
      .h(17)
      .rounded(RADIUS.sm)
      .flex_none()
      .flex()
      .items_center()
      .bg(badgeBg)
      .text_color(badgeFg)
      .text_size(TYPE.xs)
      .font_semibold()
      .child(card.statusBadge.label);
  }

  const showProjectRow = Boolean(card.workspaceName || card.branch);

  return div()
    .pt(SPACE.s2)
    .on_hover((hovered, hoverCx) => onHoverCardHover?.(pill.id, hovered, hoverCx))
    .child(
      v_flex()
        .id(`arbor-hover-card-${pill.id}`)
        .w(264)
        .p(SPACE.s4)
        .gap(SPACE.s3)
        .rounded(RADIUS.lg)
        .bg(t.popover)
        .border(1)
        .border_color(t.border)
        .on_mouse_down("left", stop)
        .on_mouse_down("right", stop)
        .on_click(stop)
        .child(
          h_flex()
            .gap(SPACE.s3)
            .items_start()
            .child(div().h(TITLE_LINE_PX).flex_none().flex().items_center().child(pillAccentSwatch(t, card.accentKey, card.dormant)))
            .child(div().h(TITLE_LINE_PX).flex_none().flex().items_center().child(headerIcon))
            .child(
              // Full title, wrapped to at most two lines (no ellipsis on the first line).
              div()
                .flex_1()
                .min_w(0)
                .whitespace_normal()
                .line_height(`${TITLE_LINE_PX}px`)
                .max_h(TITLE_LINE_PX * 2)
                .overflow_hidden()
                .text_size(TYPE.md)
                .font_semibold()
                .text_color(t.foreground)
                .child(card.title),
            )
            .when(Boolean(badgeEl), (row) => row.child(badgeEl)),
        )
        .child(div().h(1).bg(hexAlpha(t.border, "88")))
        .when(showProjectRow, (col) =>
          col.child(
            h_flex()
              .gap(SPACE.s3)
              .items_center()
              .min_w(0)
              .when(Boolean(card.workspaceName), (row) =>
                row.child(
                  h_flex()
                    .gap(SPACE.s2)
                    .items_center()
                    .min_w(0)
                    .flex_shrink_1()
                    .child(
                      svg("mods/workspace-chrome/folder.svg")
                        .size(11)
                        .flex_none()
                        .text_color(t.dim),
                    )
                    .child(
                      div()
                        .min_w(0)
                        .truncate()
                        .text_size(TYPE.sm)
                        .font_medium()
                        .text_color(t.foreground)
                        .child(card.workspaceName),
                    ),
                ),
              )
              .when(Boolean(card.branch), (row) =>
                row.child(
                  h_flex()
                    .h(18)
                    .px(SPACE.s2)
                    .gap(SPACE.s1)
                    .items_center()
                    .rounded(RADIUS.sm)
                    .bg(t.raised)
                    .min_w(0)
                    .max_w(140)
                    .child(
                      svg("mods/workspace-chrome/git-branch.svg")
                        .size(10)
                        .flex_none()
                        .text_color(t.muted),
                    )
                    .child(
                      div()
                        .min_w(0)
                        .truncate()
                        .text_size(TYPE.sm)
                        .text_color(t.muted)
                        .child(card.branch),
                    ),
                ),
              ),
          ),
        )
        .child(
          h_flex()
            .gap(SPACE.s2)
            .items_center()
            .min_w(0)
            .child(
              svg(`mods/workspace-chrome/${card.isRemote ? "server" : "monitor"}.svg`)
                .size(11)
                .flex_none()
                .text_color(t.dim),
            )
            .when(card.isRemote && Boolean(card.displayPath), (row) =>
              row
                .child(
                  div()
                    .flex_none()
                    .text_size(TYPE.sm)
                    .font_medium()
                    .text_color(t.muted)
                    .child(card.machineLabel),
                )
                .child(div().flex_none().text_size(TYPE.sm).text_color(t.dim).child("·")),
            )
            .child(
              div()
                .flex_1()
                .min_w(0)
                .truncate()
                .text_size(TYPE.sm)
                .text_color(card.isRemote && !card.displayPath ? t.muted : t.dim)
                .when(card.isRemote && !card.displayPath, (el) => el.font_medium())
                .child(card.displayPath || card.machineLabel),
            ),
        )
    );
}

export function renderTabTrailingSlot(
  t,
  pill,
  slot,
  { locale = DEFAULT_LOCALE, slotPx = 22, onClearDrag, onDismissHoverCard, onCloseClick } = {},
) {
  const tr = createTranslator(locale);
  const surface = resolvePillHoverActionSurface(pill, t);
  const dormant = Boolean(pill?.zone === "pinned" && pill?.dormant);

  let inner = null;
  if (slot?.kind === "status") {
    inner = pillStatusIndicator(t, slot.status, dormant);
  } else if (slot?.kind === "pin") {
    // Rest-state Pinned Item marker: same glyph, size and 20px box as the hover unpin action
    // (zero jitter on swap), but non-interactive and in disabledInk, quieter than the action's `t.dim`.
    inner = div()
      .id(`arbor-pill-pin-${pill.id}`)
      .size(20)
      .flex()
      .items_center()
      .justify_center()
      .text_color(disabledInk(t))
      .child(svg("mods/workspace-chrome/pin-off.svg").size(11.5));
  } else if (slot?.kind === "close") {
    const actionIcon = resolveTabTrailingActionIcon(pill);
    const closeTooltip =
      pill.kind === "workspace"
        ? tr("dock.action.unpinWorkspace")
        : pill.kind === "branch-group"
          ? tr("dock.action.unpinBranchGroup")
          : pill.closeAction === "close-tab"
            ? tr("dock.action.closeTab")
            : tr("dock.action.unpinSession");
    inner = div()
      .id(`arbor-pill-close-${pill.id}`)
      .size(20)
      .rounded(RADIUS.sm)
      .flex()
      .items_center()
      .justify_center()
      .cursor_pointer()
      .text_color(t.dim)
      .hover((s) => s.bg(surface.btnHoverBg).text_color(t.foreground))
      .tooltip(closeTooltip)
      .on_mouse_down("left", (_e, cx) => {
        cx.stop_propagation();
        onClearDrag?.();
        onDismissHoverCard?.(cx);
      })
      .on_mouse_down("right", (_e, cx) => {
        cx.stop_propagation();
        onDismissHoverCard?.(cx);
      })
      .on_click((_e, clickCx) => {
        clickCx.stop_propagation();
        onCloseClick?.(pill, clickCx);
      })
      .child(
        actionIcon.action === "unpin"
          ? svg("mods/workspace-chrome/pin-off.svg").size(11.5)
          : svg("mods/pane/close.svg").size(10.5),
      );
  }

  return div()
    .id(`arbor-pill-trailing-${pill.id}`)
    .size(slotPx)
    .ml(SPACE.s1)
    .flex_none()
    .flex()
    .items_center()
    .justify_center()
    .when(Boolean(inner), (el) => el.child(inner));
}

export function renderStripEndPlusButton(
  t,
  { locale = DEFAULT_LOCALE, onMouseDownLeft, onMouseDownRight, onClick } = {},
) {
  const tr = createTranslator(locale);
  return div()
    .id("arbor-dock-strip-plus")
    .w(DOCK_GEOMETRY.plusButtonWidth)
    .h(DOCK_GEOMETRY.plusButtonHeight)
    .mx(DOCK_GEOMETRY.plusButtonMarginX)
    .rounded(RADIUS.md)
    .flex_none()
    .flex()
    .items_center()
    .justify_center()
    .cursor_pointer()
    .text_color(t.dim)
    .hover((s) => s.bg(t.hover).text_color(t.foreground))
    .tooltip(tr("dock.action.newSessionTooltip"))
    .on_mouse_down("left", (e, cx) => {
      cx.stop_propagation();
      onMouseDownLeft?.(e, cx);
    })
    .on_mouse_down("right", (e, cx) => {
      cx.stop_propagation();
      onMouseDownRight?.(e, cx);
    })
    .on_click((e, clickCx) => {
      clickCx.stop_propagation();
      onClick?.(e, clickCx);
    })
    .child(svg("mods/workspace-chrome/plus.svg").size(14));
}

export function wrapPillPopup(
  t,
  pill,
  pillEl,
  { showHoverCard = false, hoverCardHandlers = {}, locale = DEFAULT_LOCALE, rowSizing = null } = {},
) {
  return Popup.new(`arbor-pill-popup-${pill.id}`, pillEl)
    .when(rowSizing === "filled", (p) =>
      p.flex_1().min_w(DOCK_GEOMETRY.filledMinWidth).max_w(DOCK_GEOMETRY.filledMaxWidth).h_full(),
    )
    .when(rowSizing === "last", (p) =>
      p.flex_shrink_1().min_w(DOCK_GEOMETRY.lastRowMinWidth).max_w(DOCK_GEOMETRY.lastRowMaxWidth).h_full(),
    )
    .when(!rowSizing, (p) => p.flex_none())
    .anchor("top_left")
    .when(showHoverCard, (p) => p.content(renderPillHoverCard(t, pill, { ...hoverCardHandlers, locale })));
}

function renderDockPill(t, pill, index, state, spec) {
  const {
    locale = DEFAULT_LOCALE,
    isMultiRow = false,
    rowSizing = null,
    rowHeight = null,
    isDragging,
    isHovered,
    isHistoryTarget = false,
    showHoverCard,
    onHover,
    onSizeChange,
    onMouseMove,
    onTabMove,
    onMouseDownLeft,
    onMouseDownRight,
    hoverActionHandlers,
    hoverCardHandlers,
  } = state;
  const dormant = spec.allowDormant ? Boolean(pill.dormant) : false;
  const effectivePill = dormant === Boolean(pill.dormant) ? pill : { ...pill, dormant };
  const visuals = resolveDockPillVisuals(effectivePill, t, { hovered: isHovered, multiRow: isMultiRow });
  const hoverVisuals = effectivePill.focused
    ? null
    : resolveDockPillVisuals(effectivePill, t, { hovered: true, multiRow: isMultiRow });
  const pipsEl = pill.kind === "session" ? renderSplitPanePips(t, pill) : null;
  const trailingSlot = resolveTabTrailingSlot(effectivePill, { hovered: isHovered });
  const displayTitle = resolvePillDisplayTitle(effectivePill);
  const tabHeight = Number.isFinite(rowHeight) && rowHeight > 0
    ? rowHeight
    : isMultiRow
      ? DOCK_GEOMETRY.multiRowHeight
      : dockRowHeight(1);
  const isM1Row = rowSizing === "filled" || rowSizing === "last";
  const labelEl = displayTitle.prefix
    ? h_flex()
        .flex_1()
        .min_w(0)
        .when(!isM1Row, (el) => el.max_w(spec.labelMaxW))
        .items_center()
        .child(
          div()
            .id(`arbor-pill-prefix-${pill.id}`)
            .min_w(0)
            .max_w(DOCK_GEOMETRY.prefixMaxWidth)
            .flex_shrink_1()
            .truncate()
            .text_color(t.dim)
            .child(displayTitle.prefix),
        )
        .child(div().flex_none().text_color(t.dim).child(" · "))
        .child(div().min_w(0).flex_shrink_1().truncate().child(displayTitle.title))
    : div()
        .flex_1()
        .min_w(0)
        .when(!isM1Row, (el) => el.max_w(spec.labelMaxW))
        .truncate()
        .child(displayTitle.title);

  // Pure Variant A (Bottom-Rail Hierarchy): full-height flush tab with zero leading dot and zero
  // background tint/glow — clean untinted chrome on inactive tabs (t.hover on hover) with inset 4px
  // 2px Workspace Accent bottom rail, crisp t.background + full-width 2px/2.5px bottom bar when
  // focused, subtle right hairline, and reserved 22px trailing slot.
  const pillEl = h_flex()
    .id(`${spec.idPrefix}-${pill.id}`)
    .h(tabHeight)
    .when(isM1Row, (el) => el.w_full().min_w(0))
    .when(!isM1Row, (el) => el.min_w(DOCK_GEOMETRY.tabMinWidth).flex_none())
    .pl(spec.padLeft)
    .pr(spec.padRight)
    .gap(spec.gap)
    .items_center()
    .relative()
    .overflow_hidden()
    .border_r(1)
    .when(Boolean(visuals.bottomBorderColor), (el) => el.border_b(1))
    .border_color(visuals.rightHairlineColor)
    .when(Boolean(visuals.bg), (el) => el.bg(visuals.bg))
    .text_color(visuals.textColor)
    .text_size(spec.textSize)
    .when(visuals.fontMedium, (el) => el.font_medium())
    .cursor_pointer()
    .when(!effectivePill.focused && Boolean(hoverVisuals), (el) =>
      el.hover((s) =>
        s.bg(hoverVisuals.bg).text_color(hoverVisuals.textColor),
      ),
    )
    .when(isDragging, (el) => el.opacity(0.5))
    .on_hover((hovered, hoverCx) => onHover(pill.id, hovered, hoverCx))
    .when(spec.trackLayout, (el) =>
      el
        .on_size_change((sz) => onSizeChange(pill.id, sz))
        .on_mouse_move((e) => onMouseMove(pill.id, e)),
    )
    .when(Boolean(onTabMove), (el) => el.on_mouse_move((e, cx) => onTabMove(pill, e, cx)))
    .on_mouse_down("left", (e, cx) => onMouseDownLeft(pill, index, e, cx))
    .on_mouse_down("right", (e, cx) => onMouseDownRight(pill, e, cx))
    .child(renderPillLeadingIcon(effectivePill, visuals))
    .child(labelEl)
    .when(Boolean(pipsEl), (el) => el.child(pipsEl))
    .child(
      renderTabTrailingSlot(t, effectivePill, trailingSlot, {
        ...hoverActionHandlers,
        locale,
        slotPx: spec.trailingSlotPx,
      }),
    )
    .when(Boolean(visuals.barColor), (el) =>
      el.child(
        div()
          .id(`arbor-pill-bar-${pill.id}`)
          .absolute()
          .left(visuals.barInsetPx)
          .right(visuals.barInsetPx)
          .bottom(0)
          .h(visuals.barHeightPx)
          .when(visuals.barTopRadiusPx > 0, (bar) => bar.rounded_t(visuals.barTopRadiusPx))
          .bg(visuals.barColor),
      ),
    )
    .when(Boolean(isHistoryTarget), (el) =>
      el.child(
        div()
          .id(`arbor-pill-history-target-${pill.id}`)
          .absolute()
          .inset_0()
          .border(2)
          .border_color(t.accent)
          .bg(hexAlpha(t.accent, "14")),
      ),
    );

  return wrapPillPopup(t, pill, pillEl, { showHoverCard, hoverCardHandlers, locale, rowSizing });
}

export function renderPinnedPill(t, pill, index, state) {
  return renderDockPill(t, pill, index, state, PILL_CAPSULE_SPECS.pinned);
}

export function renderRecentPill(t, pill, index, state) {
  return renderDockPill(t, pill, index, state, PILL_CAPSULE_SPECS.recent);
}
