// GPUI Telemetry Chip renderers for `arbor-pane` (`30px` Canopy Pane Header).
// Keeps pane-scoped chips (`pane.*`) and static global readouts (`cpu_ram`, `git_sync`, `disk`, `net`)
// pointer-transparent for pane click-to-focus & drag, while enabling click actions for interactive
// global chips (`host`, `agents`, `global_quota`, `palette`) matching `arbor-status`.

import { div, image, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { hexAlpha } from "./core/color.js";
import { RADIUS, SPACE, TYPE, readyInk } from "./core/scale.js";
import { ACCOUNT_BADGE_MAX_WIDTH } from "./core/telemetry-row.js";

const stop = (_e, cx) => cx.stop_propagation();

// Non-attention host health colors (ADR 0003 / CONTRIBUTING.md §4.3):
// never reuses live agent attention tokens (`working`, `blocked`, `done`).
function resolveHostHealthColors(t, health, surfaceHex = null) {
  if (health === "ready") {
    // The chip sits on the pane header (`background`), not the window chrome.
    const ready = readyInk(t, surfaceHex || t?.background);
    return { icon: ready, badgeText: t.dim, badgeBg: null };
  }
  if (health === "unavailable") {
    const err = t.ansi1 ?? t.dim;
    return { icon: err, badgeText: err, badgeBg: hexAlpha(err, "22") };
  }
  return { icon: t.dim, badgeText: t.muted, badgeBg: hexAlpha(t.dim, "22") };
}

function renderProgramIcon(chip, size, color) {
  const iconPath = chip.programIcon || chip.program?.icon || null;
  if (!iconPath) return null;
  const shouldTint = chip.programIcon ? Boolean(chip.programTint) : Boolean(chip.program?.tint);
  return shouldTint
    ? svg(iconPath).size(size).flex_none().text_color(color)
    : image(iconPath).w(size).h(size).flex_none();
}

export function renderStaticPaneChip(t, chip, narrow = false) {
  if (chip.kind === "identity") {
    const pic = renderProgramIcon(chip, 14, t.dim);
    return h_flex()
      .min_w(0)
      .gap(SPACE.s3)
      .items_center()
      .when(Boolean(pic), (el) => el.child(pic))
      .child(
        div()
          .min_w(0)
          .truncate()
          .when(!narrow && Boolean(chip.detail), (el) => el.flex_none())
          .font_medium()
          .text_color(t.foreground)
          .child(chip.programName),
      )
      .when(Boolean(chip.account?.label), (el) =>
        // Account Bridge badge: the Account this session runs under (static, pointer-transparent).
        el.child(
          div()
            .flex_none()
            .max_w(narrow ? ACCOUNT_BADGE_MAX_WIDTH.narrow : ACCOUNT_BADGE_MAX_WIDTH.wide)
            .truncate()
            .px(SPACE.s2)
            .rounded(RADIUS.sm)
            .border_1()
            .border_color(t.border)
            .text_size(TYPE.sm)
            .text_color(t.muted)
            .child(chip.account.label),
        ),
      )
      .when(!narrow && Boolean(chip.detail), (el) =>
        el
          .child(div().flex_none().text_color(t.dim).child("·"))
          .child(div().min_w(0).truncate().text_color(t.muted).child(chip.detail)),
      );
  }

  if (chip.kind === "branch" || chip.kind === "git_sync") {
    const label =
      chip.kind === "branch" && chip.branch
        ? `${chip.branch}${chip.dirty ? "*" : ""}`
        : chip.text.replace(/^⎇\s*/, "");
    return h_flex()
      .min_w(0)
      .gap(SPACE.s2)
      .items_center()
      .child(svg("mods/workspace-chrome/git-branch.svg").size(11).flex_none().text_color(t.dim))
      .child(div().min_w(0).truncate().text_color(t.muted).child(label));
  }

  if (chip.kind === "folder") {
    return div().min_w(0).truncate().text_color(t.dim).child(chip.text);
  }

  if (chip.kind === "context") {
    const fillPx = Math.max(2, Math.round((28 * chip.pct) / 100));
    const meterColor = chip.critical ? (t.ansi3 ?? t.muted) : t.muted;
    return h_flex()
      .flex_none()
      .gap(SPACE.s2)
      .items_center()
      .child(div().text_size(TYPE.sm).text_color(meterColor).child(chip.text))
      .child(
        div().w(28).h(4).rounded(RADIUS.pill).overflow_hidden().bg(t.border)
          .child(div().h(4).w(fillPx).rounded(RADIUS.pill).bg(meterColor)),
      );
  }

  if (chip.kind === "cpu_ram") {
    const hasBar = Number.isFinite(chip.memPct);
    const fillPx = hasBar ? Math.max(2, Math.round((22 * chip.memPct) / 100)) : 0;
    const meterColor = chip.critical ? (t.ansi3 ?? t.muted) : t.muted;
    return h_flex()
      .flex_none()
      .gap(SPACE.s2)
      .items_center()
      .text_size(TYPE.sm)
      .when(Boolean(chip.cpuText), (el) =>
        el.child(div().text_color(t.muted).child(chip.cpuText)),
      )
      .when(Boolean(chip.cpuText && chip.ramText), (el) =>
        el.child(div().text_color(t.dim).child("·")),
      )
      .when(Boolean(chip.ramText), (el) =>
        el.child(div().text_color(meterColor).child(chip.ramText)),
      )
      .when(hasBar, (el) =>
        el.child(
          div()
            .w(22)
            .h(4)
            .rounded(RADIUS.pill)
            .overflow_hidden()
            .bg(t.border)
            .child(div().h(4).w(fillPx).rounded(RADIUS.pill).bg(meterColor)),
        ),
      );
  }

  if (chip.kind === "status") {
    // Status colour is the Agent Status token the row resolved (core/agent-status.js).
    const ink = t[chip.token] ?? t.muted;
    if (chip.status === "working") {
      return svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(ink).spin(900);
    }
    if (chip.status === "blocked") {
      if (narrow) {
        return div().size(16).flex_none().rounded(RADIUS.sm).flex().items_center().justify_center()
          .bg(hexAlpha(ink, "26")).text_size(TYPE.xs).font_bold().text_color(ink).child("!");
      }
      return div().flex_none().px(SPACE.s3).h(18).flex().items_center().rounded(RADIUS.sm)
        .bg(hexAlpha(ink, "26")).text_size(TYPE.xs).font_semibold().text_color(ink).child(chip.text);
    }
    if (chip.status === "done") {
      return div().size(7).flex_none().rounded(RADIUS.pill).bg(ink);
    }
    return null;
  }

  if (chip.kind === "quota") {
    const color = chip.empty ? t.dim : chip.critical ? (t.ansi3 ?? t.muted) : t.muted;
    return div().flex_none().text_size(TYPE.sm).text_color(color).child(chip.text);
  }

  return div()
    .flex_none()
    .text_size(TYPE.sm)
    .text_color(chip.critical ? (t.ansi3 ?? t.muted) : t.muted)
    .child(chip.text);
}

export function renderPaneChip(t, chip, options = {}) {
  const {
    paneId = "",
    narrow = false,
    tr = (k) => k,
    onCancelDrag = null,
    onRecordChipPress = null,
    onOpenMachineSummary = null,
    onOpenAccountUsage = null,
    onFocusBlocked = null,
    onOpenPalette = null,
  } = options;

  const stopAndCancelDrag = (e, downCx) => {
    onCancelDrag?.();
    stop(e, downCx);
  };

  const recordAndStopPress = (e, downCx) => {
    onRecordChipPress?.(e);
    stopAndCancelDrag(e, downCx);
  };

  if (chip.kind === "host") {
    const healthColors = resolveHostHealthColors(t, chip.health, t.background);
    return h_flex()
      .id(`aph-host-${paneId}`)
      .flex_none()
      .gap(SPACE.s3)
      .items_center()
      .rounded(RADIUS.sm)
      .px(SPACE.s2)
      .h(20)
      .text_size(TYPE.sm)
      .cursor_pointer()
      .hover((s) => s.bg(t.hover))
      .tooltip(tr("status.host.tooltip"))
      .on_mouse_down("left", recordAndStopPress)
      .on_mouse_up("left", stop)
      .on_mouse_down("right", stopAndCancelDrag)
      .on_click((e, clickCx) => {
        clickCx.stop_propagation();
        onOpenMachineSummary?.(e);
      })
      .child(svg(`mods/workspace-chrome/${chip.icon}.svg`).size(13).flex_none().text_color(healthColors.icon))
      .child(div().text_color(t.muted).child(chip.text))
      .when(Boolean(chip.badge), (el) =>
        el.child(
          div()
            .px(SPACE.s2)
            .h(16)
            .rounded(RADIUS.sm)
            .flex()
            .items_center()
            .bg(healthColors.badgeBg)
            .text_size(TYPE.xs)
            .font_semibold()
            .text_color(healthColors.badgeText)
            .child(chip.badge),
        ),
      );
  }

  if (chip.kind === "agents") {
    const clickable = Boolean(chip.action?.kind === "focus-blocked");
    return h_flex()
      .id(`aph-agents-${paneId}`)
      .flex_none()
      .gap(SPACE.s2)
      .items_center()
      .rounded(RADIUS.sm)
      .px(SPACE.s2)
      .h(20)
      .text_size(TYPE.sm)
      .when(clickable, (el) =>
        el
          .cursor_pointer()
          .hover((s) => s.bg(t.hover))
          .tooltip(tr("status.agents.focusBlockedTooltip"))
          .on_mouse_down("left", stopAndCancelDrag)
          .on_mouse_up("left", stop)
          .on_mouse_down("right", stopAndCancelDrag)
          .on_click((_e, clickCx) => {
            clickCx.stop_propagation();
            onFocusBlocked?.(chip.action);
          }),
      )
      .child(div().size(6).rounded(RADIUS.pill).flex_none().bg(chip.blocked > 0 ? t.blocked : t.dim))
      .child(div().text_color(t.muted).child(chip.text))
      .when(Boolean(chip.blockedText), (el) =>
        el
          .child(div().text_color(t.dim).child("·"))
          .child(div().font_medium().text_color(t.blocked).child(chip.blockedText)),
      );
  }

  if (chip.kind === "global_quota") {
    const color = chip.empty ? t.dim : chip.critical ? (t.ansi3 ?? t.muted) : t.muted;
    return h_flex()
      .id(`aph-quota-${paneId}`)
      .flex_none()
      .gap(SPACE.s2)
      .items_center()
      .rounded(RADIUS.sm)
      .px(SPACE.s2)
      .h(20)
      .text_size(TYPE.sm)
      .cursor_pointer()
      .hover((s) => s.bg(t.hover))
      .tooltip(tr("status.quota.tooltip"))
      .on_mouse_down("left", recordAndStopPress)
      .on_mouse_up("left", stop)
      .on_mouse_down("right", stopAndCancelDrag)
      .on_click((e, clickCx) => {
        clickCx.stop_propagation();
        onOpenAccountUsage?.(e);
      })
      .child(div().text_color(color).child(chip.text));
  }

  if (chip.kind === "palette") {
    return div()
      .id(`aph-palette-${paneId}`)
      .flex_none()
      .px(SPACE.s2)
      .h(20)
      .rounded(RADIUS.sm)
      .flex()
      .items_center()
      .text_size(TYPE.sm)
      .cursor_pointer()
      .text_color(t.dim)
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .tooltip(tr("status.palette.tooltip"))
      .on_mouse_down("left", stopAndCancelDrag)
      .on_mouse_up("left", stop)
      .on_mouse_down("right", stopAndCancelDrag)
      .on_click((_e, clickCx) => {
        clickCx.stop_propagation();
        onOpenPalette?.();
      })
      .child(chip.text);
  }

  return renderStaticPaneChip(t, chip, narrow);
}
