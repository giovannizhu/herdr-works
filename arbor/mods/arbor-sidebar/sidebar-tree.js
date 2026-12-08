// Arbor Sidebar sub-view: Machine headers, Directory Groups, Workspaces, Branch Groups,
// and empty tree prompt. Delegates Session rows back through `ctx.renderSession(...)`.

import { div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { isLightTheme, resolveAccentSpineHex } from "./core/accent.js";
import { hexAlpha } from "./core/color.js";
import { DEFAULT_LOCALE, createTranslator } from "./core/i18n.js";
import { collapsedRowTrailingSlot } from "./core/session-row.js";
import {
  BRANCH_SESSION_INDENT_PX,
  FOLD_SLOT_PX,
  ROW_TRAILING_PAD_PX,
  TRAILING_SLOT_GAP,
  TRAILING_SLOT_PX,
  WORKSPACE_CHILDREN_INDENT_PX,
  treeIndent,
} from "./core/row-geometry.js";
import { dispatchPlusClick } from "./narrow-rail.js";
import { accentSwatch, openWorkspaceMenuOverlay } from "./overlays.js";
import * as sidebarDrag from "./sidebar-drag.js";
import { attachPinDropTarget, pinDragItem } from "./sidebar-pin-drag.js";
import { noteRevealRow } from "./sidebar-reveal.js";
import { statusPill } from "./sidebar-widgets.js";
import { RADIUS, SPACE, TYPE, readyInk } from "./core/scale.js";

const stop = (_e, cx) => cx.stop_propagation();

function quickLaunchTooltip(herdr, target, locale = DEFAULT_LOCALE) {
  const mac = herdr.window()?.platform === "macos";
  const modLabel = mac ? "Cmd" : "Ctrl";
  return createTranslator(locale)("sidebar.plus.tooltip", { target: target.branch || target.name, mod: modLabel });
}

function renderMetaTrailingSlot(t, slot, { id, tooltip, onClick }) {
  if (slot.kind === "plus") {
    return div()
      .id(id)
      .size(TRAILING_SLOT_PX)
      .flex_none()
      .rounded(RADIUS.sm)
      .flex()
      .items_center()
      .justify_center()
      .cursor_pointer()
      .bg(t.raised)
      .text_color(t.foreground)
      .hover((s) => s.bg(t.selected).text_color(t.foreground))
      .tooltip(tooltip)
      .on_mouse_down("left", stop)
      .on_mouse_down("right", stop)
      .on_click((e, cx) => {
        cx.stop_propagation();
        onClick(e, cx);
      })
      .child(svg("mods/workspace-chrome/plus.svg").size(12).flex_none());
  }
  if (slot.kind === "count") {
    return div()
      .size(TRAILING_SLOT_PX)
      .flex_none()
      .flex()
      .items_center()
      .justify_center()
      .text_size(TYPE.sm)
      .text_color(t.dim)
      .child(slot.label);
  }
  return div().size(TRAILING_SLOT_PX).flex_none();
}

// Quick-launch `+` in a Workspace row's last trailing slot: dim at rest, bright on row hover.
export function renderPlusSlot(t, target, ctx, { rowHovered = false } = {}) {
  const { view, herdr, controller, locale = DEFAULT_LOCALE } = ctx;
  const tooltip = quickLaunchTooltip(herdr, target, locale);
  return div()
    .id(`arbor-plus-${target.kind}-${target.key ?? target.folder}`)
    .size(TRAILING_SLOT_PX)
    .flex_none()
    .rounded(RADIUS.sm)
    .flex()
    .items_center()
    .justify_center()
    .cursor_pointer()
    .text_color(rowHovered ? t.foreground : t.dim)
    .hover((s) => s.bg(t.hover).text_color(t.foreground))
    .tooltip(tooltip)
    .on_mouse_down("left", stop)
    .on_mouse_down("right", stop)
    .on_click((e, clickCx) => {
      clickCx.stop_propagation();
      view.wsClickToken += 1;
      const snapshot = () => view.snapshot();
      dispatchPlusClick({ herdr, controller, target, modifiers: e.modifiers, snapshot, cx: clickCx });
    })
    .child(svg("mods/workspace-chrome/plus.svg").size(12));
}

export function renderMachineHeader(t, machine, isFirst = false, ctx) {
  const { view, controller, locale = DEFAULT_LOCALE } = ctx;
  const tr = createTranslator(locale);
  const iconName = machine.isLocal ? "monitor" : "server";
  const ind = machine.indicator ?? {
    state: machine.state,
    tone: machine.state === "connected" ? "connected" : "offline",
    text: machine.state === "connected" ? null : tr("sidebar.machine.offline"),
    spin: false,
    muted: machine.state !== "connected",
  };
  const connectedHex = readyInk(t);
  const offlineColor = t.ansi1 ?? t.blocked;
  const iconColor =
    ind.state === "connected"
      ? connectedHex
      : ind.state === "connecting"
        ? t.working
        : ind.state === "needs_login"
          ? t.blocked
          : t.dim;

  const hoverKey = `machine:${machine.id ?? "local"}`;
  const rowHovered = view.hoveredRowKey === hoverKey;
  const trailingSlot = collapsedRowTrailingSlot({
    collapsed: machine.collapsed,
    count: machine.totalWorkspaces,
    hovered: rowHovered,
    canAdd: ind.state === "connected",
  });
  const headRow = h_flex()
    .id(`arbor-machine-${machine.id ?? "local"}`)
    .on_hover((hovered, cx) => view.setHoveredRow(hoverKey, hovered, cx))
    .when(isFirst, (el) => el.mt(SPACE.s1))
    .h(24)
    .flex_none()
    .px(SPACE.s3)
    .gap(SPACE.s2)
    .items_center()
    .rounded(RADIUS.sm)
    .cursor_pointer()
    .hover((s) => s.bg(t.hover))
    .on_mouse_down("left", stop)
    .on_click((_e, cx) => {
      controller.toggleMachine(machine.id);
      cx.notify();
    })
    .child(
      svg(`mods/workspace-chrome/chevron-${machine.collapsed ? "right" : "down"}.svg`)
        .size(10)
        .flex_none()
        .text_color(t.dim),
    )
    .child(
      svg(`mods/workspace-chrome/${iconName}.svg`)
        .size(12)
        .flex_none()
        .text_color(iconColor),
    )
    .child(
      div()
        .flex_1()
        .min_w(0)
        .truncate()
        .text_size(TYPE.sm)
        .font_semibold()
        .text_color(t.muted)
        .child(machine.label),
    )
    .when(ind.state === "connected", (el) =>
      el.child(
        renderMetaTrailingSlot(t, trailingSlot, {
          id: `arbor-machine-add-${machine.id ?? "local"}`,
          tooltip: tr("sidebar.machine.openProjectTooltip", { machine: machine.label }),
          onClick: () => controller.openNavigator({ machine: machine.id, snapshot: view.snapshot() }),
        }),
      ),
    )
    .when(ind.state === "connecting", (el) =>
      el.child(
        h_flex()
          .flex_none()
          .gap(SPACE.s2)
          .items_center()
          .child(
            svg("mods/workspace-chrome/spinner.svg")
              .size(10)
              .flex_none()
              .text_color(t.working)
              .spin(900),
          )
          .child(
            div()
              .text_size(TYPE.xs)
              .text_color(t.muted)
              .child(ind.text ?? tr("sidebar.machine.connecting")),
          ),
      ),
    )
    .when(ind.state === "needs_login", (el) =>
      el.child(
        div()
          .flex_none()
          .px(SPACE.s2)
          .h(16)
          .rounded(RADIUS.sm)
          .flex()
          .items_center()
          .bg(hexAlpha(t.blocked, "20"))
          .text_size(TYPE.xs)
          .font_medium()
          .text_color(t.blocked)
          .child(ind.text ?? tr("sidebar.machine.needsLogin")),
      ),
    )
    .when(ind.state === "unreachable", (el) =>
      el.child(
        div()
          .flex_none()
          .px(SPACE.s2)
          .h(16)
          .rounded(RADIUS.sm)
          .flex()
          .items_center()
          .bg(hexAlpha(offlineColor, "1c"))
          .text_size(TYPE.xs)
          .font_medium()
          .text_color(offlineColor)
          .child(ind.text ?? tr("sidebar.machine.offline")),
      ),
    );

  const head = !isFirst
    ? v_flex()
        .flex_none()
        .mt(SPACE.s4)
        .pt(SPACE.s3)
        .border_t(1)
        .border_color(hexAlpha(t.border, "80"))
        .child(headRow)
    : headRow;

  if (!machine.loginCommand || machine.collapsed) return [head];

  const loginRow = h_flex()
    .id(`arbor-machine-login-${machine.id}`)
    .px(SPACE.s6)
    .py(SPACE.s2)
    .gap(SPACE.s3)
    .flex_none()
    .items_center()
    .child(
      div()
        .flex_1()
        .min_w(0)
        .truncate()
        .text_size(TYPE.sm)
        .text_color(t.muted)
        .tooltip(machine.loginCommand)
        .child(machine.loginCommand),
    )
    .child(
      div()
        .id(`arbor-machine-copy-${machine.id}`)
        .flex_none()
        .px(SPACE.s3)
        .py(SPACE.s1)
        .rounded(RADIUS.sm)
        .bg(t.raised)
        .text_size(TYPE.xs)
        .text_color(t.foreground)
        .cursor_pointer()
        .hover((s) => s.bg(t.hover))
        .on_mouse_down("left", stop)
        .on_click((_e, cx) => {
          cx.stop_propagation();
          cx.write_to_clipboard(machine.loginCommand);
          view.copiedLogin = machine.loginCommand;
          cx.notify();
        })
        .child(view.copiedLogin === machine.loginCommand ? tr("sidebar.machine.copied") : tr("sidebar.machine.copy")),
    );

  return [head, loginRow];
}

// Quiet marker on a pinned Workspace or Branch Group row (ADR 0009).
function pinGlyph(t, size) {
  return svg("mods/workspace-chrome/pin.svg").size(size).flex_none().text_color(t.dim);
}

// One trailing cell, the same size as a Session row's slot so Workspace and Session pin/action
// columns line up.
const trailingCell = (child) =>
  div().size(TRAILING_SLOT_PX).flex_none().flex().items_center().justify_center().child(child);

export function renderBranchGroup(t, bg, workspaceName = "", spineColor = null, isFirst = false, ctx) {
  const { view, controller, herdr, locale = DEFAULT_LOCALE } = ctx;
  const tr = createTranslator(locale);
  const rowKey = `bg:${bg.key}`;
  const rowHovered = view.hoveredRowKey === rowKey;
  const target = {
    kind: "branch-group",
    key: bg.key,
    workspaceKey: bg.workspaceKey,
    folder: bg.folder,
    machine: bg.machine,
    name: workspaceName || bg.branch,
    branch: bg.branch,
    spaceId: bg.primarySpaceId,
  };
  const trailingSlot = collapsedRowTrailingSlot({
    collapsed: bg.collapsed,
    count: bg.sessions.length,
    hovered: rowHovered,
    canAdd: true,
  });
  const bgTooltip = bg.linked
    ? tr("sidebar.branch.worktreeTooltip", { branch: bg.branch, path: bg.displayPath || bg.folder })
    : `${bg.branch} · ${bg.displayPath || bg.folder}`;
  const tickColor = spineColor ?? hexAlpha(t.border, "aa");
  const row = h_flex()
    .id(`arbor-branch-${bg.key}`)
    .h(20)
    .mt(isFirst ? SPACE.s1 : SPACE.s3)
    .mb(SPACE.s1)
    .pl(0)
    .pr(ROW_TRAILING_PAD_PX)
    .gap(SPACE.s2)
    .flex_none()
    .items_center()
    .rounded(RADIUS.sm)
    .cursor_pointer()
    .tooltip(bgTooltip)
    .hover((s) => s.bg(t.hover))
    .on_hover((hovered, cx) => view.setHoveredRow(rowKey, hovered, cx))
    .child(div().w(BRANCH_SESSION_INDENT_PX - SPACE.s2).h(1.5).flex_none().bg(tickColor))
    .child(
      svg("mods/workspace-chrome/git-branch.svg")
        .size(10)
        .flex_none()
        .text_color(t.dim),
    )
    .child(
      div()
        .flex_shrink_1()
        .min_w(0)
        .truncate()
        .text_size(TYPE.sm)
        .font_medium()
        .text_color(bg.collapsed ? t.dim : t.muted)
        .child(bg.branch),
    )
    .when(Boolean(bg.linked), (el) =>
      el.child(div().flex_none().text_size(TYPE.xs).text_color(t.dim).child("· worktree")),
    )
    .when(Boolean(bg.pinned), (el) => el.child(pinGlyph(t, 9)))
    .child(div().flex_1())
    .when(bg.collapsed && bg.status !== "idle", (el) =>
      el.child(statusPill(t, bg.status, locale)),
    )
    .child(
      renderMetaTrailingSlot(t, trailingSlot, {
        id: `arbor-plus-${target.kind}-${target.key ?? target.folder}`,
        tooltip: quickLaunchTooltip(herdr, target, locale),
        onClick: (e, clickCx) => {
          view.wsClickToken += 1;
          dispatchPlusClick({
            herdr,
            controller,
            target,
            modifiers: e.modifiers,
            snapshot: () => view.snapshot(),
            cx: clickCx,
          });
        },
      }),
    );

  const dragRow = sidebarDrag.attachSidebarRowDrag(
    row,
    view,
    rowKey,
    { kind: "branch-group" },
    (_e, cx) => {
      controller.toggleBranchGroup(bg.key);
      cx.notify();
    },
    {
      onRightDown: (e, cx) => {
        cx.stop_propagation();
        view.wsClickToken += 1;
        openWorkspaceMenuOverlay(
          herdr,
          {
            key: bg.workspaceKey,
            name: workspaceName || bg.branch,
            displayPath: bg.displayPath || bg.folder,
            folder: bg.folder,
            machine: bg.machine ?? null,
            primarySpaceId: bg.primarySpaceId ?? null,
            spaceIds: bg.spaceIds ?? null,
            dormant: false,
            branchGroup: { key: bg.key, branch: bg.branch },
          },
          e.position,
        );
      },
      pin: pinDragItem("branch-group", bg),
    },
  );
  const bgRow = attachPinDropTarget(dragRow, t, view, rowKey, bg.pinZone, { inset: 0 });
  if (bg.collapsed) return [bgRow];
  // 12px aligns the Session row's leading 15x15 icon slot directly under ⎇ (8px tick + SPACE.s2 gap).
  return [bgRow, ...bg.sessions.flatMap((s) => view.renderSession(t, s, 0, BRANCH_SESSION_INDENT_PX, locale))];
}

export function renderWorkspace(t, ws, ctx) {
  const { view, controller, herdr, locale = DEFAULT_LOCALE } = ctx;
  const tr = createTranslator(locale);
  const indent = treeIndent(ws.depth);
  const rowKey = `ws:${ws.key}`;
  const rowHovered = view.hoveredRowKey === rowKey;
  const target = {
    kind: "workspace",
    key: ws.key,
    workspaceKey: ws.key,
    folder: ws.folder,
    machine: ws.machine,
    name: ws.name,
    branch: null,
    spaceId: ws.primarySpaceId,
  };

  const renderPinToggle = () =>
    div()
      .id(`arbor-ws-pin-${ws.key}`)
      .size(TRAILING_SLOT_PX)
      .flex_none()
      .rounded(RADIUS.sm)
      .flex()
      .items_center()
      .justify_center()
      .cursor_pointer()
      .text_color(ws.pinned ? t.accent : t.muted)
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .tooltip(tr(ws.pinned ? "menu.workspace.unpin" : "menu.workspace.pin"))
      .on_mouse_down("left", stop)
      .on_mouse_down("right", stop)
      .on_click((_e, clickCx) => {
        clickCx.stop_propagation();
        view.wsClickToken += 1;
        controller.pins?.apply({ type: "toggle", item: { kind: "workspace", key: ws.key } });
        view.scheduleFlush(clickCx);
        clickCx.notify();
      })
      .child(svg(`mods/workspace-chrome/${ws.pinned ? "pin-off" : "pin"}.svg`).size(12));

  const draggingAny = sidebarDrag.isSidebarDragActive(view);
  const hovered = rowHovered && !draggingAny;
  // Trailing slots `[pin -2] [action -1]`: `+` stays in -1; a collapsed, non-idle Workspace shows its
  // status there instead until hovered. Expanded rows show no status (their Sessions do). Archive
  // lives in the right-click menu.
  // Shared trailing column geometry (core/row-geometry.js), so the columns align with Session rows.
  const withTrailing = (row, { status = null } = {}) =>
    row.pr(ROW_TRAILING_PAD_PX).child(
      h_flex()
        .flex_none()
        .gap(TRAILING_SLOT_GAP)
        .items_center()
        .when(hovered, (el) => el.child(renderPinToggle()))
        .when(!hovered && Boolean(ws.pinned), (el) => el.child(trailingCell(pinGlyph(t, 11))))
        .child(
          status && !hovered
            ? trailingCell(statusPill(t, status, locale))
            : renderPlusSlot(t, target, ctx, { rowHovered: hovered }),
        ),
    );
  const onWsRightDown = (e, cx) => {
    cx.stop_propagation();
    if (sidebarDrag.isSidebarDragActive(view)) {
      sidebarDrag.cancelSidebarDrag(view, cx, "right-click");
      return;
    }
    view.wsClickToken += 1;
    openWorkspaceMenuOverlay(herdr, ws, e.position);
  };

  if (ws.dormant) {
    const dormantRow = withTrailing(h_flex()
      .id(`arbor-ws-${ws.key}`)
      .h(26)
      .pl(indent)
      .gap(SPACE.s3)
      .flex_none()
      .items_center()
      .rounded(RADIUS.md)
      .cursor_pointer()
      .text_size(TYPE.md)
      .font_medium()
      .text_color(t.dim)
      .when(Boolean(ws.revealed), (el) => el.bg(t.hover).text_color(t.foreground))
      .hover((s) => s.bg(t.hover).text_color(t.muted))
      .on_hover((hovered, cx) => view.setHoveredRow(rowKey, hovered, cx))
      .child(div().size(FOLD_SLOT_PX).flex_none())
      .child(accentSwatch(t, ws.accentKey, { dormant: true, size: 8 }))
      .child(div().flex_1().min_w(0).truncate().child(ws.name)));
    return [
      attachPinDropTarget(
        sidebarDrag.attachSidebarRowDrag(
          dormantRow,
          view,
          rowKey,
          ws,
          () => openWorkspaceMenuOverlay(herdr, ws),
          { onRightDown: onWsRightDown, pin: pinDragItem("workspace", ws) },
        ),
        t,
        view,
        rowKey,
        ws.pinZone,
        { inset: indent },
      ),
    ];
  }

  const titleContent = ws.inlineBranch
    ? h_flex()
        .flex_1()
        .min_w(0)
        .gap(SPACE.s3)
        .items_center()
        .child(
          div()
            .flex_shrink_1()
            .min_w(0)
            .max_w(136)
            .truncate()
            .text_size(TYPE.md)
            .font_semibold()
            .text_color(t.foreground)
            .child(ws.name),
        )
        .child(
          h_flex()
            .flex_1()
            .min_w(48)
            .gap(SPACE.s1)
            .items_center()
            .text_size(TYPE.sm)
            .text_color(t.muted)
            .tooltip(`⎇ ${ws.inlineBranch}`)
            .child(svg("mods/workspace-chrome/git-branch.svg").size(11).flex_none().text_color(t.muted))
            .child(div().min_w(0).truncate().child(ws.inlineBranch)),
        )
    : div()
        .flex_1()
        .min_w(0)
        .truncate()
        .text_size(TYPE.md)
        .font_semibold()
        .text_color(t.foreground)
        .child(ws.name);

  const hasChildren = (ws.branchGroups?.length ?? 0) > 0 || (ws.sessions?.length ?? 0) > 0;
  const wsRowBase = h_flex()
    .id(`arbor-ws-${ws.key}`)
    .h(28)
    .pl(indent)
    .gap(SPACE.s3)
    .flex_none()
    .items_center()
    .rounded(RADIUS.md)
    .cursor_pointer()
    .when(ws.collapsed || !hasChildren, (el) => el.mb(SPACE.s1))
    .hover((s) => s.bg(t.hover))
    .on_hover((hovered, cx) => view.setHoveredRow(rowKey, hovered, cx))
    .child(
      div()
        .id(`arbor-ws-fold-${ws.key}`)
        .size(FOLD_SLOT_PX)
        .flex_none()
        .flex()
        .items_center()
        .justify_center()
        .rounded(RADIUS.sm)
        .text_color(t.dim)
        .hover((s) => s.bg(t.hover).text_color(t.foreground))
        .on_mouse_down("left", stop)
        .on_click((_e, cx) => {
          cx.stop_propagation();
          view.wsClickToken += 1;
          controller.toggleWorkspace(ws.key);
          cx.notify();
        })
        .child(
          svg(`mods/workspace-chrome/chevron-${ws.collapsed ? "right" : "down"}.svg`).size(11),
        ),
    )
    .child(accentSwatch(t, ws.accentKey, { size: 8 }))
    .child(titleContent);
  const wsRowWithTrailing = withTrailing(wsRowBase, {
    status: ws.collapsed && ws.status && ws.status !== "idle" ? ws.status : null,
  });
  const wsDragRow = sidebarDrag.attachSidebarRowDrag(
    wsRowWithTrailing,
    view,
    rowKey,
    ws,
    (e, cx) => {
      const token = ++view.wsClickToken;
      if (e.click_count >= 2) {
        controller.toggleWorkspace(ws.key);
        cx.notify();
        return;
      }
      cx.timer.after(220, () => {
        if (view.closed || view.wsClickToken !== token) return;
        controller.focusWorkspace(ws);
      });
    },
    { onRightDown: onWsRightDown, pin: pinDragItem("workspace", ws) },
  );
  const wsRow = attachPinDropTarget(wsDragRow, t, view, rowKey, ws.pinZone, { inset: indent });

  if (ws.collapsed || !hasChildren) return [wsRow];
  const spineColor = resolveAccentSpineHex(ws.accentKey, t);
  const childRows =
    ws.branchGroups?.length > 0
      ? ws.branchGroups.flatMap((bg, idx) =>
          renderBranchGroup(t, bg, ws.name, spineColor, idx === 0, ctx),
        )
      : ws.sessions.flatMap((s) => view.renderSession(t, s, 0, 10, locale));
  const childrenContainer = v_flex()
    .id(`arbor-ws-children-${ws.key}`)
    .ml(indent + WORKSPACE_CHILDREN_INDENT_PX)
    .pl(0)
    .mt(SPACE.s1)
    .mb(SPACE.s2)
    .gap(SPACE.s1)
    .border_l(1.5)
    .border_color(spineColor)
    .children(childRows);
  return [wsRow, childrenContainer];
}

export function renderTreeNodes(t, nodes, base = 0, ctx) {
  const { view, controller, locale = DEFAULT_LOCALE } = ctx;
  const tr = createTranslator(locale);
  const out = [];
  for (const node of nodes) {
    if (node.kind === "directory-group") {
      const indent = treeIndent(node.depth);
      const dirLabel = node.label.endsWith("/") ? node.label : `${node.label}/`;
      const rowKey = `dir:${node.key}`;
      const rowHovered = view.hoveredRowKey === rowKey;
      const trailingSlot = collapsedRowTrailingSlot({
        collapsed: node.collapsed,
        count: node.totalWorkspaces,
        hovered: rowHovered,
        canAdd: true,
      });
      out.push(
        h_flex()
          .id(`arbor-dir-${node.key}`)
          .on_hover((hovered, cx) => view.setHoveredRow(rowKey, hovered, cx))
          .h(22)
          .pl(indent)
          .pr(ROW_TRAILING_PAD_PX)
          .gap(SPACE.s3)
          .flex_none()
          .items_center()
          .rounded(RADIUS.sm)
          .cursor_pointer()
          .text_size(TYPE.sm)
          .text_color(t.dim)
          .hover((s) => s.bg(t.hover).text_color(t.muted))
          .on_mouse_down("left", stop)
          .on_click((_e, cx) => {
            controller.toggleDirectoryGroup(node.key);
            cx.notify();
          })
          .child(
            div()
              .size(FOLD_SLOT_PX)
              .flex_none()
              .flex()
              .items_center()
              .justify_center()
              .child(svg(`mods/workspace-chrome/chevron-${node.collapsed ? "right" : "down"}.svg`).size(9)),
          )
          .child(div().flex_1().min_w(0).truncate().child(dirLabel))
          .child(
            renderMetaTrailingSlot(t, trailingSlot, {
              id: `arbor-dir-add-${node.key}`,
              tooltip: tr("sidebar.dir.addProjectTooltip", { path: node.fullPath }),
              onClick: () =>
                controller.openNavigator({
                  machine: node.machine,
                  path: node.fullPath,
                  snapshot: view.snapshot(),
                }),
            }),
          ),
      );
      if (!node.collapsed) {
        out.push(...renderTreeNodes(t, node.children, base + out.length, ctx));
      }
    } else if (node.kind === "workspace") {
      noteRevealRow(view.revealState, node.key, base + out.length);
      out.push(...renderWorkspace(t, node, ctx));
    }
  }
  return out;
}

export function renderEmptyTree(t, { view, controller, herdr = null, locale = DEFAULT_LOCALE }) {
  const tr = createTranslator(locale);
  const mac = herdr?.window?.()?.platform === "macos";
  const cueRow = (label, keycap) =>
    h_flex()
      .items_center()
      .justify_between()
      .gap(SPACE.s4)
      .child(div().flex_1().min_w(0).truncate().text_size(TYPE.sm).text_color(t.dim).child(label))
      .child(
        div()
          .flex_none()
          .h(19)
          .px(SPACE.s3)
          .rounded(RADIUS.sm)
          .bg(t.raised)
          .border(1)
          .border_color(t.border)
          .flex()
          .items_center()
          .justify_center()
          .text_size(TYPE.xs)
          .text_color(t.muted)
          .child(keycap),
      );
  return v_flex()
    .id("arbor-empty-onboarding")
    .px(SPACE.s4)
    .py(SPACE.s6)
    .gap(SPACE.s4)
    .child(
      v_flex()
        .gap(SPACE.s2)
        .child(
          div()
            .text_size(TYPE.md)
            .font_semibold()
            .text_color(t.foreground)
            .child(tr("sidebar.empty.heading")),
        )
        .child(
          div()
            .text_size(TYPE.sm)
            .line_height("16px")
            .whitespace_normal()
            .text_color(t.muted)
            .child(tr("sidebar.empty.description")),
        ),
    )
    .child(
      h_flex()
        .id("arbor-empty-add")
        .h(28)
        .px(SPACE.s4)
        .gap(SPACE.s3)
        .items_center()
        .justify_center()
        .rounded(RADIUS.md)
        .bg(t.solid ?? t.accent)
        .border(1)
        .border_color(t.solid ?? t.accent)
        .cursor_pointer()
        .text_size(TYPE.md)
        .font_medium()
        .text_color(t.solid_foreground ?? t.accent_foreground ?? t.foreground)
        .hover((s) => s.opacity(0.88))
        .on_mouse_down("left", stop)
        .on_click(() => {
          controller.openNavigator({ machine: null, snapshot: view.snapshot() });
        })
        .child(svg("mods/workspace-chrome/folder-plus.svg").size(13).flex_none())
        .child(tr("sidebar.empty.openFolder")),
    )
    .child(div().h(1).w_full().bg(t.border))
    .child(
      v_flex()
        .gap(SPACE.s2)
        .child(cueRow(tr("sidebar.empty.shortcutSwitcher"), mac ? "⌘K" : "Ctrl+K"))
        .child(cueRow(tr("sidebar.empty.shortcutBrowse"), "/"))
        .child(cueRow(tr("sidebar.empty.shortcutRename"), tr("sidebar.empty.shortcutRenameKey"))),
    );
}
