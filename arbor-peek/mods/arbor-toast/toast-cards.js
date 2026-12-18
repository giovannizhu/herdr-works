// Pure GPUI view renderers for Arbor Toast standard cards:
// de-crowded 360px Session cards (click-to-focus + compact top-right Peek & Dismiss),
// aligned 360px remote `hc machine login` cards, and generic notification capsules.

import { div, image, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { ACCENT_SWATCH_RADIUS, isLightTheme, resolveAccentHex } from "./core/accent.js";
import { isAttentionStatus, statusToken } from "./core/agent-status.js";
import { hexAlpha } from "./core/color.js";
import { RADIUS, SPACE, TYPE } from "./core/scale.js";

export { hexAlpha };

export const STANDARD_TOAST_WIDTH = 360;
export const TOAST_STACK_GAP = SPACE.s4;
export const SESSION_CARD_PAD_X = SPACE.s8;
export const SESSION_CARD_PAD_Y = SPACE.s6;
export const SESSION_INFO_ROW_GAP = SPACE.s3;

// Generic notification level square corner (px): a named geometry constant, not a RADIUS step.
// RADIUS.sm (4) on the 8px box clamps into a circle, and a round marker would read as a status
// dot (ADR 0003), so the square keeps a 2px corner.
export const LEVEL_SQUARE_RADIUS = 2;

const stop = (_e, cx) => cx.stop_propagation();

export function renderProgramIcon(program, size, fallbackColor) {
  if (program?.icon) {
    return program.tint
      ? svg(program.icon).size(size).flex_none().text_color(fallbackColor)
      : image(program.icon).w(size).h(size).flex_none();
  }
  const key = String(program?.key ?? "").toLowerCase();
  if (key === "claude") {
    return svg("icons/claude.svg").size(size).flex_none().text_color(fallbackColor);
  }
  if (key === "codex") {
    return svg("icons/codex.svg").size(size).flex_none().text_color(fallbackColor);
  }
  if (key === "antigravity") {
    return image("icons/antigravity.svg").w(size).h(size).flex_none();
  }
  return svg("mods/workspace-chrome/terminal.svg")
    .size(size)
    .flex_none()
    .text_color(fallbackColor);
}

export function renderDismissButton(t, id, onDismiss) {
  return div()
    .id(id)
    .size(20)
    .rounded(RADIUS.sm)
    .flex_none()
    .flex()
    .items_center()
    .justify_center()
    .text_color(t.muted)
    .cursor_pointer()
    .hover((s) => s.bg(t.hover).text_color(t.foreground))
    .on_mouse_down("left", stop)
    .on_mouse_down("right", stop)
    .on_click((_e, cx) => {
      cx.stop_propagation();
      onDismiss?.(cx);
    })
    .child(svg("mods/pane/close.svg").size(10));
}

function renderCompactPeekButton(t, id, label, onPeek) {
  return h_flex()
    .id(id)
    .h(20)
    .px(SPACE.s3)
    .rounded(RADIUS.sm)
    .flex_none()
    .gap(SPACE.s2)
    .items_center()
    .justify_center()
    .border_1()
    .border_color(t.border)
    .text_size(TYPE.sm)
    .font_medium()
    .text_color(t.muted)
    .cursor_pointer()
    .hover((s) => s.bg(t.hover).text_color(t.foreground))
    .on_mouse_down("left", stop)
    .on_mouse_down("right", stop)
    .on_click((_e, cx) => {
      cx.stop_propagation();
      onPeek?.(cx);
    })
    .child(svg("mods/arbor-toast/peek.svg").size(10.5).flex_none())
    .child(label);
}

export function decorateToastCard(el, vm, t, framed, handlers = {}) {
  const light = isLightTheme(t);
  const hoverBorder = hexAlpha(t.accent, light ? "54" : "6b");

  if (framed) {
    el.w(STANDARD_TOAST_WIDTH)
      .rounded(RADIUS.lg)
      .bg(t.popover)
      .border_1()
      .border_color(t.border)
      .shadow_lg()
      .hover((s) => s.border_color(hoverBorder));
  } else {
    el.when(vm.fitHeight, (s) => s.w_full().min_h(70).flex_none())
      .when(!vm.fitHeight, (s) => s.size_full())
      .bg(t.popover);
  }

  if (vm.queueId && handlers.onHover) {
    el.on_hover((hovered, hoverCx) => handlers.onHover(vm.queueId, hovered, hoverCx));
  }

  return el
    .cursor_pointer()
    .on_mouse_down("left", stop)
    .on_mouse_down("right", stop)
    .on_click((_e, cx) => {
      cx.stop_propagation();
      handlers.onFocus?.(vm, cx);
    });
}

export function renderWorkspaceEyebrow(
  vm,
  t,
  {
    workspaceMaxW = 120,
    workspaceSoloMaxW = 220,
    branchMaxW = 126,
    branchWithMachineMaxW = 82,
    machineMaxW = 60,
  } = {},
) {
  const hasBranch = Boolean(vm.branch);
  const hasRemoteMachine = Boolean(vm.machine);
  return h_flex()
    .flex_1()
    .min_w(0)
    .items_center()
    .gap(SPACE.s2)
    .child(
      div()
        .size(6)
        .rounded(ACCENT_SWATCH_RADIUS)
        .flex_none()
        // NEUTRAL_ACCENT_KEY (Arbor Peek without the sidebar) resolves to the theme's muted ink.
        .bg(resolveAccentHex(vm.accentKey, t)),
    )
    .child(
      div()
        .max_w(hasBranch || hasRemoteMachine ? workspaceMaxW : workspaceSoloMaxW)
        .min_w(0)
        .truncate()
        .text_size(TYPE.sm)
        .font_medium()
        .text_color(t.foreground)
        .child(vm.workspaceName),
    )
    .when(hasBranch, (el) =>
      el
        .child(div().flex_none().text_size(TYPE.sm).text_color(t.dim).child("·"))
        .child(
          h_flex()
            .max_w(hasRemoteMachine ? branchWithMachineMaxW : branchMaxW)
            .min_w(0)
            .items_center()
            .gap(SPACE.s2)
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
                .child(vm.branch),
            ),
        ),
    )
    .when(hasRemoteMachine, (el) =>
      el
        .child(div().flex_none().text_size(TYPE.sm).text_color(t.dim).child("·"))
        .child(
          div()
            .max_w(machineMaxW)
            .min_w(0)
            .truncate()
            .text_size(TYPE.sm)
            .text_color(t.dim)
            .child(vm.machine),
        ),
    );
}

export function renderSessionToast(vm, t, options = {}) {
  const { framed = true, onFocus, onPeek, onDismiss, onHover } = options;
  const cardKey = vm.queueId || vm.overlay || "inline";
  const light = isLightTheme(t);
  // Agent Status names the colour token; idle and ended stay quiet (no tinted chip).
  const isIdle = !isAttentionStatus(vm.status);
  const semanticColor = t[vm.statusToken ?? statusToken(vm.status)];
  const semanticSoftBg = isIdle
    ? t.raised
    : hexAlpha(semanticColor, light ? "1f" : "26");
  const detailNode = vm.fitHeight
    ? div().flex_1().min_w(0).whitespace_normal().line_height("16px").child(vm.detailText)
    : div().flex_1().min_w(0).truncate().child(vm.detailText);

  // De-crowded 360px standard Session toast:
  // 16x12px outer padding, 6px vertical row gap, local machine elided from eyebrow,
  // card body click focuses Session, compact Peek + Dismiss sit top-right.
  const card = v_flex()
    .id(`toast-${cardKey}`)
    .px(SESSION_CARD_PAD_X)
    .py(SESSION_CARD_PAD_Y)
    .min_w(0)
    .child(
      v_flex()
        .gap(SESSION_INFO_ROW_GAP)
        .min_w(0)
        .child(
          h_flex()
            .h(20)
            .items_center()
            .gap(SPACE.s4)
            .min_w(0)
            .child(renderWorkspaceEyebrow(vm, t))
            .child(
              h_flex()
                .flex_none()
                .items_center()
                .gap(SPACE.s2)
                .when(vm.canPeek, (el) =>
                  el.child(
                    renderCompactPeekButton(
                      t,
                      `toast-peek-${cardKey}`,
                      vm.peekLabel,
                      (clickCx) => onPeek?.(vm, clickCx),
                    ),
                  ),
                )
                .child(
                  renderDismissButton(
                    t,
                    `toast-dismiss-${cardKey}`,
                    (clickCx) => onDismiss?.(vm, clickCx),
                  ),
                ),
            ),
        )
        .child(
          h_flex()
            .h(20)
            .items_center()
            .gap(SPACE.s3)
            .min_w(0)
            .child(renderProgramIcon(vm.program, 14, t.muted))
            .child(
              div()
                .flex_1()
                .min_w(0)
                .truncate()
                .text_size(TYPE.md)
                .font_semibold()
                .text_color(t.foreground)
                .child(vm.sessionTitle),
            ),
        )
        .child(
          h_flex()
            .when(!vm.fitHeight, (el) => el.h(19).items_center())
            .when(vm.fitHeight, (el) => el.min_h(19).items_start())
            .gap(SPACE.s3)
            .min_w(0)
            .child(
              h_flex()
                .h(18)
                .px(SPACE.s3)
                .rounded(RADIUS.sm)
                .flex_none()
                .items_center()
                .bg(semanticSoftBg)
                .text_size(TYPE.sm)
                .font_semibold()
                .text_color(semanticColor)
                .child(vm.chipLabel),
            )
            .child(detailNode.text_size(TYPE.sm).text_color(t.muted)),
        ),
    );

  return decorateToastCard(card, vm, t, framed, { onFocus, onHover });
}

export function renderLoginToast(vm, t, options = {}) {
  const { framed = true, isCopied = false, onFocus, onDismiss, onHover, onCopy } = options;
  const cardKey = vm.queueId || vm.overlay || "inline";
  const light = isLightTheme(t);
  const glyphColor = t.ansi3 ?? t.accent;
  const tileBg = hexAlpha(glyphColor, light ? "1a" : "24");
  const titleNode = vm.fitHeight
    ? div().flex_1().min_w(0).whitespace_normal().line_height("16px").child(vm.title)
    : div().flex_1().min_w(0).truncate().child(vm.title);
  const copyLabel = isCopied ? vm.copiedLabel : vm.copyLabel;

  const card = h_flex()
    .id(`toast-${cardKey}`)
    .px(SPACE.s6)
    .py(SPACE.s6)
    .gap(SPACE.s6)
    .items_center()
    .child(
      div()
        .size(28)
        .rounded(RADIUS.lg)
        .flex_none()
        .flex()
        .items_center()
        .justify_center()
        .bg(tileBg)
        .child(
          svg("mods/workspace-chrome/server.svg")
            .size(14.5)
            .flex_none()
            .text_color(glyphColor),
        ),
    )
    .child(
      v_flex()
        .flex_1()
        .min_w(0)
        .gap(SPACE.s2)
        .child(
          h_flex()
            .items_center()
            .gap(SPACE.s3)
            .min_w(0)
            .child(titleNode.font_semibold().text_size(TYPE.md).text_color(t.foreground))
            .child(
              renderDismissButton(
                t,
                `toast-dismiss-${cardKey}`,
                (clickCx) => onDismiss?.(vm, clickCx),
              ),
            ),
        )
        .child(
          h_flex()
            .gap(SPACE.s4)
            .items_center()
            .min_w(0)
            .child(
              div()
                .flex_1()
                .min_w(0)
                .truncate()
                .text_size(TYPE.sm)
                .text_color(t.muted)
                .child(vm.command),
            )
            .child(
              h_flex()
                .id(`toast-login-copy-${cardKey}`)
                .h(22)
                .px(SPACE.s4)
                .rounded(RADIUS.sm)
                .flex_none()
                .items_center()
                .justify_center()
                .bg(t.raised)
                .text_size(TYPE.sm)
                .font_medium()
                .text_color(t.foreground)
                .cursor_pointer()
                .hover((s) => s.bg(t.hover))
                .on_mouse_down("left", stop)
                .on_mouse_down("right", stop)
                .on_click((_e, cx) => {
                  cx.stop_propagation();
                  onCopy?.(vm, cardKey, cx);
                })
                .child(copyLabel),
            ),
        ),
    );

  return decorateToastCard(card, vm, t, framed, { onFocus, onHover });
}

export function renderGenericToast(vm, t, options = {}) {
  const { framed = true, onFocus, onDismiss, onHover } = options;
  const cardKey = vm.queueId || vm.overlay || "inline";
  const light = isLightTheme(t);
  const hoverBorder = hexAlpha(t.accent, light ? "54" : "6b");
  const titleNode = vm.fitHeight
    ? div().flex_1().min_w(0).whitespace_normal().line_height("16px").child(vm.title)
    : div().flex_1().min_w(0).truncate().child(vm.singleLineTitle);
  const bodyNode = vm.body
    ? (vm.fitHeight
        ? div().min_w(0).whitespace_normal().line_height("16px").child(vm.body)
        : div().min_w(0).truncate().child(vm.singleLineBody)
      )
        .text_size(TYPE.md)
        .text_color(t.muted)
    : null;

  const leadingEl = vm.icon
    ? image(vm.icon).w(18).h(18).flex_none()
    : div()
        .size(8)
        .rounded(LEVEL_SQUARE_RADIUS)
        .flex_none()
        .bg(t[vm.dotToken] ?? t.accent);

  const card = h_flex()
    .id(`toast-${cardKey}`)
    .min_h(64)
    .px(SPACE.s6)
    .py(SPACE.s6)
    .gap(SPACE.s6)
    .items_center()
    .child(leadingEl)
    .child(
      v_flex()
        .flex_1()
        .min_w(0)
        .gap(SPACE.s2)
        .child(
          h_flex()
            .items_center()
            .gap(SPACE.s3)
            .min_w(0)
            .child(titleNode.font_semibold().text_size(TYPE.md).text_color(t.foreground))
            .child(
              renderDismissButton(
                t,
                `toast-dismiss-${cardKey}`,
                (clickCx) => onDismiss?.(vm, clickCx),
              ),
            ),
        )
        .when(Boolean(bodyNode), (el) => el.child(bodyNode)),
    );

  const decorated = decorateToastCard(card, vm, t, framed, { onFocus, onHover });
  if (framed) {
    decorated.hover((s) => s.bg(t.hover).border_color(hoverBorder));
  } else {
    decorated.hover((s) => s.bg(t.hover));
  }
  return decorated;
}

export function renderToastCard(vm, t, options = {}) {
  if (vm.kind === "session") {
    return renderSessionToast(vm, t, options);
  }
  if (vm.kind === "login") {
    return renderLoginToast(vm, t, options);
  }
  return renderGenericToast(vm, t, options);
}
