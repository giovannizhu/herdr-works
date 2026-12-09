// Arbor Sidebar sub-view: the Narrow Rail (collapsed sidebar < 160px), "Session Radar". 76px on windowed macOS (40px traffic-light row, [Search][Folder+] pair, [Expand] in
// the footer), 48px on Linux / Windows / fullscreen macOS ([Expand] in the top row, stacked
// [Search] / [Folder+]). No letter avatars: identity is the Workspace Accent bracket, the
// program icon, and the status cue.
//
// Stream, top to bottom: uncollapsed Inbox pucks (when non-empty), To-Do pucks (when non-empty),
// then Active + pinned Workspaces under machine headers (multi-machine only), each a 2.5px accent
// bracket of 1-click Session pucks and a `+` launch puck. Unpinned Dormant Workspaces are a footer count.
//
// Zero cards: hovering a puck shows only a one-line native tooltip (Session title · status).

import { div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { ACCENT_SWATCH_RADIUS, isLightTheme, resolveAccentHex } from "./core/accent.js";
import { openArborSettingsOverlay, openQuickLaunchOverlay, programIcon } from "./overlays.js";
import { releaseInlineRename } from "./session-rename-view.js";
import { openSessionMenuOverlay } from "./session-menu-view.js";
import { isAttentionStatus, statusToken } from "./core/agent-status.js";
import { hexAlpha } from "./core/color.js";
import { DEFAULT_LOCALE, createTranslator } from "./core/i18n.js";
import { railDormantButton } from "./core/rail.js";
import { TODO_ROW_HEIGHT_PX, formatTodoCountTooltip } from "./core/session-todo.js";
import { RADIUS, SPACE, TYPE, readyInk } from "./core/scale.js";

const stop = (_e, cx) => cx.stop_propagation();
// window_drag gotcha: rail controls stop left/right mouse-down and click propagation so a
// click never starts an OS window drag or double-click maximize.
const clickStop = (fn) => (e, cx) => {
  cx.stop_propagation();
  fn(e, cx);
};

// Prototype Variant B v2 geometry per rail width (px at zoom 1). Layout contract, not scale steps.
const GEOMETRY = {
  76: { col: 60, pad: 6, puckW: 54, puckPx: 4.5, icon: 14, plusH: 16, plusIcon: 9, sq: 6, inboxPx: 5, inboxIcon: 14 },
  48: { col: 38, pad: 5, puckW: 33, puckPx: 3.5, icon: 12, plusH: 15, plusIcon: 8, sq: 5, inboxPx: 3.5, inboxIcon: 12 },
};

export function createNarrowRailState() {
  return {
    widthSyncArmed: false,
    rename: { editing: null, retiredInputs: [] },
  };
}

export function releaseNarrowRail(state) {
  if (state) releaseInlineRename(state.rename);
}

/**
 * Shared `+` dispatch (expanded tree rows and rail pucks): Click opens Quick Launch,
 * Cmd/Ctrl+Click starts the primary agent, Alt+Click opens a terminal.
 */
export function dispatchPlusClick({ herdr, controller, target, modifiers, snapshot, cx }) {
  const platform = snapshot().window?.platform ?? null;
  const res = controller.handlePlusClick({ target, modifiers, platform, snapshot: snapshot() });
  if (res.action === "menu") {
    openQuickLaunchOverlay(herdr, target);
    return;
  }
  if (res.action === "primary-agent" && res.needsAgents) {
    cx.spawn(async () => {
      try {
        const agents = await controller.refreshKnownAgents(target.machine);
        const retry = controller.handlePlusClick({ target, modifiers, platform, snapshot: snapshot(), agents });
        if (retry.needsAgents) controller.launchInTarget({ target, mode: "terminal", snapshot: snapshot() });
      } catch {}
    });
  }
}

export function plusTooltip(herdr, name, locale = DEFAULT_LOCALE) {
  const tr = createTranslator(locale);
  const mac = herdr.window()?.platform === "macos";
  return tr("rail.plusTooltip", { name, mod: mac ? "⌘" : "Ctrl+", alt: mac ? "⌥" : "Alt+" });
}

/**
 * Re-fit a collapsed rail to its 76 / 48px mode (`layout.resize`). Render only schedules this
 * deferred, idempotent callback (one pending at a time); the resize itself runs on the timer.
 */
function scheduleRailWidthSync(ctx) {
  const { state, cx, controller, herdr, isClosed } = ctx;
  if (state.widthSyncArmed || !cx?.timer) return;
  state.widthSyncArmed = true;
  cx.timer.after(0, () => {
    state.widthSyncArmed = false;
    const win = herdr.window();
    if (isClosed() || herdr.checking?.() || !win || win.visible === false) return;
    controller.syncRailWidth(ctx.snapshot());
  });
}

const STATUS_LABEL_KEY = { blocked: "common.status.blocked", working: "common.status.working", done: "common.status.done" };

/** One-line native tooltip naming a puck's Session: `title · status` (status omitted when idle). */
function puckTooltip(puck, tr) {
  const title = String(puck.title ?? "").trim() || tr("sidebar.session.defaultTitle");
  const statusKey = STATUS_LABEL_KEY[puck.status];
  return statusKey ? `${title} · ${tr(statusKey)}` : title;
}

// ---- Pucks ----------------------------------------------------------------------------------

function statusCue(t, status, compact) {
  if (!isAttentionStatus(status)) return null;
  const color = t[statusToken(status)];
  if (status === "blocked") {
    return div()
      .flex_none()
      .h(compact ? 12 : 14)
      .min_w(compact ? 11 : 14)
      .px(compact ? SPACE.s1 : SPACE.s2)
      .rounded(RADIUS.sm)
      .flex()
      .items_center()
      .justify_center()
      .bg(hexAlpha(color, "26"))
      .text_size(TYPE.xs)
      .font_bold()
      .text_color(color)
      .child("!");
  }
  if (status === "working") {
    const box = compact ? 11 : 13;
    return div()
      .size(box)
      .flex_none()
      .flex()
      .items_center()
      .justify_center()
      .child(svg("mods/workspace-chrome/spinner.svg").size(box - 1).flex_none().text_color(color).spin(900));
  }
  if (status === "done") {
    const d = compact ? 5.5 : 6;
    return div().size(d).rounded(RADIUS.pill).flex_none().bg(color);
  }
  return null;
}

function sessionPuck(t, ctx, ws, puck) {
  const { controller, herdr, rail } = ctx;
  const g = ctx.geo;
  const cue = statusCue(t, puck.status, rail.compact);
  const right = h_flex()
    .flex_none()
    .gap(SPACE.s1)
    .items_center()
    .when(!rail.compact && puck.splitCount > 1, (el) =>
      el.child(
        h_flex()
          .gap(SPACE.s1)
          .items_center()
          .text_size(TYPE.xs)
          .font_semibold()
          .text_color(t.dim)
          .child(svg("mods/pane/split-right.svg").size(8.5).flex_none())
          .child(String(puck.splitCount)),
      ),
    )
    .when(Boolean(cue), (el) => el.child(cue))
    .when(!cue && !rail.compact && puck.pinned, (el) =>
      el.child(svg("mods/workspace-chrome/pin.svg").size(8).flex_none().text_color(t.accent).opacity(0.78)),
    );
  const el = h_flex()
    .id(`arbor-rail-${puck.id}`)
    .w(g.puckW)
    .h(26)
    .px(g.puckPx)
    .flex_none()
    .rounded(RADIUS.md)
    .border(1)
    .items_center()
    .justify_between()
    .cursor_pointer()
    .border_color(puck.focused ? t.border : "#00000000")
    .when(puck.focused, (e) => e.bg(t.selected))
    .when(!puck.focused, (e) => e.hover((s) => s.bg(t.hover)))
    .on_mouse_down("left", (_e, cx) => {
      cx.stop_propagation();
    })
    .on_mouse_down("right", (e, cx) => {
      cx.stop_propagation();
      openSessionMenuOverlay(herdr, puck.session, e.position, { origin: "rail" });
    })
    .on_click(clickStop(() => controller.focusSession(puck.session)))
    .child(programIcon(puck.program, g.icon, puck.focused ? t.foreground : t.muted))
    .child(right);
  return el.tooltip(puckTooltip(puck, ctx.tr));
}

function plusPuck(t, ctx, ws) {
  const g = ctx.geo;
  const { tr, locale } = ctx;
  const action = plusTooltip(ctx.herdr, ws.name, locale);
  return div()
    .id(`arbor-rail-plus-${ws.key}`)
    .w(g.puckW)
    .h(g.plusH)
    .flex_none()
    .rounded(RADIUS.sm)
    .border(1)
    .border_dashed()
    .border_color(t.border)
    .flex()
    .items_center()
    .justify_center()
    .cursor_pointer()
    .text_color(t.dim)
    .hover((s) => s.bg(t.hover).text_color(t.foreground))
    .tooltip(ws.dormant ? tr("rail.plusTooltipDormant", { workspace: ws.tooltip, action }) : action)
    .on_mouse_down("left", (_e, cx) => {
      cx.stop_propagation();
    })
    .on_mouse_down("right", stop)
    .on_click(clickStop((e, cx) => {
      dispatchPlusClick({ ...ctx, target: ws.plusTarget, modifiers: e.modifiers, cx });
    }))
    .child(svg("mods/workspace-chrome/plus.svg").size(g.plusIcon).flex_none());
}

/**
 * Continuous 2.5px Workspace Accent bracket hugging the Session pucks and the `+` puck. A
 * pinned Dormant Workspace has no Session pucks, so it is the compact bracketed `+` puck.
 */
function workspaceBracket(t, ctx, ws) {
  const g = ctx.geo;
  return v_flex()
    .id(`arbor-rail-ws-${ws.key}`)
    .relative()
    .w(g.col)
    .pl(g.pad)
    .gap(SPACE.s1)
    .mb(SPACE.s2)
    .flex_none()
    .child(
      div()
        .absolute()
        .left(0)
        .top(2)
        .bottom(2)
        .w(2.5)
        .rounded(RADIUS.pill)
        .bg(resolveAccentHex(ws.accentKey, t))
        .when(Boolean(ws.dormant), (el) => el.opacity(0.62)),
    )
    .children(ws.sessions.map((puck) => sessionPuck(t, ctx, ws, puck)))
    .child(plusPuck(t, ctx, ws));
}

function inboxPuck(t, ctx, puck) {
  const { controller, herdr, rail } = ctx;
  const g = ctx.geo;
  const blocked = puck.status === "blocked";
  const tone = t[statusToken(puck.status)];
  const dark = !isLightTheme(t);
  const restBg = hexAlpha(tone, blocked ? (dark ? "1a" : "14") : dark ? "17" : "14");
  const hotBg = hexAlpha(tone, dark ? "2b" : "24");
  const el = h_flex()
    .id(`arbor-rail-${puck.id}`)
    .w(g.col)
    .h(26)
    .px(g.inboxPx)
    .flex_none()
    .rounded(RADIUS.md)
    .items_center()
    .justify_between()
    .cursor_pointer()
    .bg(restBg)
    .border(1)
    .border_color(puck.focused ? t.foreground : hexAlpha(tone, "55"))
    .hover((s) => s.bg(hotBg).border_color(tone))
    .on_mouse_down("left", (_e, cx) => {
      cx.stop_propagation();
    })
    .on_mouse_down("right", (e, cx) => {
      cx.stop_propagation();
      openSessionMenuOverlay(herdr, { ...puck.item, key: puck.sessionKey }, e.position, { origin: "rail" });
    })
    .on_click(clickStop(() => controller.focusInboxItem(puck.item)))
    .child(
      h_flex()
        .gap(rail.compact ? SPACE.s1 : SPACE.s2)
        .items_center()
        .child(div().size(g.sq).rounded(ACCENT_SWATCH_RADIUS).flex_none().bg(resolveAccentHex(puck.accentKey, t)))
        .child(programIcon(puck.program, g.inboxIcon, t.foreground)),
    )
    .child(statusCue(t, puck.status, rail.compact));
  return el.tooltip(puckTooltip(puck, ctx.tr));
}

function todoPuck(t, ctx, puck) {
  const { controller, herdr, rail } = ctx;
  const g = ctx.geo;
  const cue = statusCue(t, puck.status, rail.compact);
  const el = h_flex()
    .id(`arbor-rail-${puck.id}`)
    .w(g.col)
    .h(TODO_ROW_HEIGHT_PX)
    .px(g.inboxPx)
    .flex_none()
    .rounded(RADIUS.md)
    .border(1)
    .items_center()
    .justify_between()
    .cursor_pointer()
    .border_color(puck.focused ? t.border : "#00000000")
    .when(puck.focused, (e) => e.bg(t.selected))
    .when(!puck.focused, (e) => e.hover((s) => s.bg(t.hover)))
    .on_mouse_down("left", stop)
    .on_mouse_down("right", (e, cx) => {
      cx.stop_propagation();
      openSessionMenuOverlay(herdr, { ...puck.item, key: puck.sessionKey }, e.position, { origin: "rail" });
    })
    .on_click(clickStop(() => controller.focusSession(puck.item)))
    .child(
      h_flex()
        .gap(rail.compact ? SPACE.s1 : SPACE.s2)
        .items_center()
        .child(div().size(g.sq).rounded(ACCENT_SWATCH_RADIUS).flex_none().bg(resolveAccentHex(puck.accentKey, t)))
        .child(programIcon(puck.program, g.inboxIcon, puck.focused ? t.foreground : t.muted)),
    )
    .when(Boolean(cue), (e) => e.child(cue));
  return el.tooltip(puckTooltip(puck, ctx.tr));
}

// ---- Sections -------------------------------------------------------------------------------

function iconButton(t, { id, icon, w, h, iconSize, radius = RADIUS.md, tooltip, framed = false, onClick }) {
  const iconPath = icon.includes("/") ? icon : `mods/workspace-chrome/${icon}.svg`;
  return div()
    .id(id)
    .w(w)
    .h(h)
    .flex_none()
    .flex()
    .items_center()
    .justify_center()
    .rounded(radius)
    .cursor_pointer()
    .text_color(t.muted)
    .when(framed, (el) => el.bg(t.surface ?? t.raised).border(1).border_color(hexAlpha(t.border, "80")))
    .hover((s) => s.bg(t.hover).text_color(t.foreground))
    .tooltip(tooltip)
    .on_mouse_down("left", stop)
    .on_mouse_down("right", stop)
    .on_click(clickStop(onClick))
    .child(svg(iconPath).size(iconSize).flex_none());
}

function railActions(t, ctx) {
  const { herdr, controller, tr } = ctx;
  const dismissThen = (fn) => () => fn();
  return {
    expand: (size) =>
      iconButton(t, {
        ...size,
        id: "arbor-rail-expand",
        icon: "sidebar",
        tooltip: tr("rail.action.expandSidebar"),
        onClick: dismissThen(() => controller.toggleSidebar({ layout: herdr.layout(), window: herdr.window() })),
      }),
    search: (size) =>
      iconButton(t, {
        ...size,
        id: "arbor-rail-search",
        icon: "search",
        tooltip: tr("sidebar.header.quickSwitcher"),
        onClick: dismissThen(() => controller.openSearch()),
      }),
    folder: (size) =>
      iconButton(t, {
        ...size,
        id: "arbor-rail-add-folder",
        icon: "folder-plus",
        tooltip: tr("sidebar.header.openAddProject"),
        onClick: dismissThen(() => controller.openNavigator({ machine: null, snapshot: ctx.snapshot() })),
      }),
    // Unified icon semantics with Expanded Sidebar: sliders = Arbor Settings, gear = Herdr Settings.
    arborSettings: (size) =>
      iconButton(t, {
        ...size,
        id: "arbor-rail-arbor-settings",
        icon: "mods/arbor-sidebar/sliders.svg",
        tooltip: tr("sidebar.footer.arborSettingsTooltip"),
        onClick: dismissThen(() => openArborSettingsOverlay(herdr)),
      }),
    herdrSettings: (size) =>
      iconButton(t, {
        ...size,
        id: "arbor-rail-settings",
        icon: "mods/workspace-chrome/settings.svg",
        tooltip: tr("sidebar.footer.herdrSettingsTooltip"),
        onClick: dismissThen(() => herdr.run("app.settings")),
      }),
  };
}

function renderTop(t, ctx) {
  const { rail } = ctx;
  const a = railActions(t, ctx);
  if (!rail.compact) {
    const framed = { w: 28, h: 28, iconSize: 13, radius: RADIUS.md, framed: true };
    return [
      div().h(40).w_full().flex_none(), // traffic-light clearance; drag strip
      h_flex().w(60).mb(SPACE.s3).gap(SPACE.s2).flex_none().justify_center().child(a.search(framed)).child(a.folder(framed)),
    ];
  }
  const stacked = { w: 34, h: 24, iconSize: 12, framed: true };
  return [
    h_flex().h(40).w_full().flex_none().items_center().justify_center().child(a.expand({ w: 28, h: 28, iconSize: 14 })),
    v_flex().w(36).mb(SPACE.s3).gap(SPACE.s2).flex_none().items_center().child(a.search(stacked)).child(a.folder(stacked)),
  ];
}

function renderInbox(t, ctx) {
  const { rail, controller, tr } = ctx;
  const inbox = rail.inbox;
  if (!inbox) return null;
  const head = h_flex()
    .h(18)
    .w_full()
    .px(SPACE.s1)
    .flex_none()
    .items_center()
    .justify_between()
    .child(
      rail.compact
        ? div().size(6).rounded(RADIUS.pill).bg(inbox.blockedCount > 0 ? t.blocked : t.done)
        : div().text_size(TYPE.xs).font_bold().text_color(t.dim).child(tr("inbox.titleUpper")),
    )
    .child(
      inbox.canClearDone
        ? div()
            .id("arbor-rail-inbox-clear-done")
            .size(15)
            .flex_none()
            .rounded(RADIUS.sm)
            .flex()
            .items_center()
            .justify_center()
            .cursor_pointer()
            .text_color(t.dim)
            .hover((s) => s.bg(t.hover).text_color(t.foreground))
            .tooltip(tr("inbox.clearTooltip"))
            .on_mouse_down("left", stop)
            .on_mouse_down("right", stop)
            .on_click(clickStop((_e, cx) => {
              controller.dismissInboxDone(inbox.pucks.filter((p) => p.status === "done").map((p) => p.item));
              cx.notify();
            }))
            .child(svg("mods/workspace-chrome/check.svg").size(rail.compact ? 8.5 : 9.5).flex_none())
        : div().size(15),
    );
  return v_flex()
    .id("arbor-rail-inbox")
    .w(ctx.geo.col)
    .gap(SPACE.s1)
    .pb(SPACE.s3)
    .mb(SPACE.s2)
    .flex_none()
    .items_center()
    .border_b(1)
    .border_color(t.border)
    .child(head)
    .children(inbox.pucks.map((puck) => inboxPuck(t, ctx, puck)));
}

function renderTodo(t, ctx) {
  const { rail, locale, tr } = ctx;
  const todo = rail.todo;
  if (!todo) return null;
  const countTip = formatTodoCountTooltip(todo.count, locale);
  const head = rail.compact
    ? h_flex()
        .h(18)
        .w_full()
        .px(SPACE.s1)
        .gap(SPACE.s1)
        .flex_none()
        .items_center()
        .justify_between()
        .tooltip(countTip)
        .child(svg("mods/workspace-chrome/circle-check.svg").size(10).flex_none().text_color(t.accent))
        .child(div().text_size(TYPE.xs).font_semibold().text_color(t.accent).child(String(todo.count)))
    : h_flex()
        .h(18)
        .w_full()
        .px(SPACE.s1)
        .gap(SPACE.s1)
        .flex_none()
        .items_center()
        .justify_between()
        .child(div().min_w(0).truncate().text_size(TYPE.xs).font_bold().text_color(t.dim).child(tr("todo.title").toUpperCase()))
        .child(
          div()
            .px(SPACE.s1)
            .h(14)
            .rounded(RADIUS.pill)
            .bg(hexAlpha(t.accent, "22"))
            .flex()
            .items_center()
            .justify_center()
            .flex_none()
            .text_size(TYPE.xs)
            .font_semibold()
            .text_color(t.accent)
            .tooltip(countTip)
            .child(String(todo.count)),
        );
  return v_flex()
    .id("arbor-rail-todo")
    .w(ctx.geo.col)
    .gap(SPACE.s1)
    .pb(SPACE.s3)
    .mb(SPACE.s2)
    .flex_none()
    .items_center()
    .border_b(1)
    .border_color(t.border)
    .child(head)
    .children(todo.pucks.map((puck) => todoPuck(t, ctx, puck)));
}

function renderMachineHeader(t, ctx, machine, isFirst) {
  const { rail, controller, tr } = ctx;
  const ok = readyInk(t);
  const warn = t.ansi3 ?? t.muted;
  const tint = machine.degraded ? warn : machine.state === "connected" ? ok : t.dim;
  const degradedStateLabel =
    machine.state === "needs_login"
      ? tr("sidebar.machine.needsLogin")
      : machine.state === "connecting" || machine.state === "loading"
        ? tr("sidebar.machine.connecting")
        : tr("sidebar.machine.offline");
  const openNavigator = (_e, cx) => {
    cx.stop_propagation();
    if (machine.canAdd) controller.openNavigator({ machine: machine.id, snapshot: ctx.snapshot() });
  };
  return h_flex()
    .id(`arbor-rail-machine-${machine.id ?? "local"}`)
    .w(rail.compact ? 36 : ctx.geo.col)
    .flex_none()
    .gap(SPACE.s1)
    .px(rail.compact ? 0 : SPACE.s1)
    .pt(isFirst ? SPACE.s1 : SPACE.s2)
    .pb(SPACE.s1)
    .when(!isFirst, (el) => el.mt(SPACE.s1).border_t(1).border_color(hexAlpha(t.border, "80")))
    .items_center()
    .justify_between()
    .when(rail.compact, (el) => el.justify_center())
    .text_size(TYPE.xs)
    .font_semibold()
    .text_color(machine.degraded ? warn : t.dim)
    .tooltip(
      machine.degraded
        ? tr("rail.machine.degradedTooltip", { machine: machine.label, state: degradedStateLabel })
        : tr("sidebar.machine.openProjectTooltip", { machine: machine.label }),
    )
    .on_mouse_down("left", stop)
    .on_mouse_down("right", stop)
    .on_click(clickStop(openNavigator))
    .child(
      h_flex()
        .min_w(0)
        .gap(SPACE.s2)
        .items_center()
        .cursor_pointer()
        .child(svg(`mods/workspace-chrome/${machine.isLocal ? "monitor" : "server"}.svg`).size(11).flex_none().text_color(tint))
        .when(!rail.compact, (el) => el.child(div().min_w(0).truncate().child(machine.label))),
    )
    .when(machine.degraded, (el) =>
      el.child(
        div()
          .size(13)
          .flex_none()
          .rounded(RADIUS.sm)
          .flex()
          .items_center()
          .justify_center()
          .bg(hexAlpha(warn, "26"))
          .text_size(TYPE.xs)
          .font_bold()
          .text_color(warn)
          .child("!"),
      ),
    )
    .when(!machine.degraded && machine.canAdd && !rail.compact, (el) =>
      el.child(
        div()
          .id(`arbor-rail-machine-add-${machine.id ?? "local"}`)
          .size(14)
          .flex_none()
          .rounded(RADIUS.sm)
          .flex()
          .items_center()
          .justify_center()
          .cursor_pointer()
          .text_color(t.dim)
          .hover((s) => s.bg(t.hover).text_color(t.foreground))
          .on_mouse_down("left", stop)
          .on_mouse_down("right", stop)
          .on_click(clickStop(openNavigator))
          .child(svg("mods/workspace-chrome/plus.svg").size(9).flex_none()),
      ),
    );
}

function renderStream(t, ctx) {
  const { rail, controller } = ctx;
  const rows = [];
  const inbox = renderInbox(t, ctx);
  if (inbox) rows.push(inbox);
  const todo = renderTodo(t, ctx);
  if (todo) rows.push(todo);
  rail.machines.forEach((machine, idx) => {
    if (rail.showMachineHeaders) rows.push(renderMachineHeader(t, ctx, machine, idx === 0));
    const active = machine.workspaces.filter((ws) => !ws.dormant);
    const dormant = machine.workspaces.filter((ws) => ws.dormant);
    rows.push(...active.map((ws) => workspaceBracket(t, ctx, ws)));
    if (dormant.length > 0) {
      rows.push(
        v_flex()
          .w(rail.compact ? 38 : 60)
          .pt(SPACE.s2)
          .mt(SPACE.s1)
          .gap(SPACE.s2)
          .flex_none()
          .items_center()
          .border_t(1)
          .border_color(hexAlpha(t.border, "80"))
          .children(dormant.map((ws) => workspaceBracket(t, ctx, ws))),
      );
    }
  });
  return v_flex()
    .id("arbor-rail-stream")
    .flex_1()
    .min_h(0)
    .w_full()
    .pt(SPACE.s1)
    .pb(SPACE.s3)
    .gap(SPACE.s2)
    .items_center()
    .overflow_y_scrollbar()
    .children(rows);
}

function renderFooter(t, ctx) {
  const { rail, controller, locale, tr } = ctx;
  const a = railActions(t, ctx);
  const dormantButton = railDormantButton(rail.dormantCount, rail.compact, locale);
  const dormant =
    dormantButton
      ? h_flex()
          .id("arbor-rail-dormant")
          .w(rail.compact ? 36 : 60)
          .h(22)
          .px(SPACE.s2)
          .gap(SPACE.s1)
          .flex_none()
          .rounded(RADIUS.md)
          .items_center()
          .justify_center()
          .cursor_pointer()
          .bg(t.surface ?? t.raised)
          .border(1)
          .border_color(hexAlpha(t.border, "80"))
          .text_color(t.muted)
          .hover((s) => s.bg(t.hover).text_color(t.foreground))
          .tooltip(tr.count("rail.dormantButton.tooltip", rail.dormantCount))
          .on_mouse_down("left", stop)
          .on_mouse_down("right", stop)
          .on_click(clickStop((_e, cx) => {
            controller.openNavigator({ machine: null, snapshot: ctx.snapshot() });
          }))
          .when(rail.compact, (el) =>
            el
              .child(svg("mods/workspace-chrome/folder.svg").size(10).flex_none())
              .child(div().text_size(TYPE.xs).font_semibold().child(String(rail.dormantCount))),
          )
          .when(!rail.compact, (el) =>
            el
              .child(div().text_size(TYPE.xs).font_medium().whitespace_nowrap().child(dormantButton.text))
              .when(dormantButton.chevron, (row) =>
                row.child(svg("mods/workspace-chrome/chevron-right.svg").size(8).flex_none()),
              ),
          )
      : null;
  const icons = rail.compact
    ? v_flex()
        .gap(SPACE.s1)
        .items_center()
        .child(a.herdrSettings({ w: 28, h: 20, iconSize: 12 }))
        .child(a.arborSettings({ w: 28, h: 20, iconSize: 12 }))
    : v_flex()
        .w(60)
        .gap(SPACE.s1)
        .items_center()
        .child(
          h_flex()
            .w(60)
            .gap(SPACE.s2)
            .items_center()
            .justify_center()
            .child(a.herdrSettings({ w: 28, h: 22, iconSize: 12 }))
            .child(a.arborSettings({ w: 28, h: 22, iconSize: 12 })),
        )
        .child(a.expand({ w: 60, h: 22, iconSize: 12.5 }));
  return v_flex()
    .id("arbor-rail-footer")
    .w_full()
    .flex_none()
    .pt(SPACE.s3)
    .px(SPACE.s4)
    .pb(SPACE.s4)
    .gap(SPACE.s2)
    .items_center()
    .border_t(1)
    .border_color(t.border)
    .when(Boolean(dormant), (el) => el.child(dormant))
    .child(icons);
}

/**
 * The collapsed sidebar. `ctx` = { herdr, controller, state (createNarrowRailState), snapshot(),
 * isClosed(), cx (render cx: only schedules the deferred rail width sync) }; `vm.rail` comes
 * from the controller. Render itself runs no I/O, or resize.
 */
export function renderNarrowRail(t, vm, ctx) {
  const rail = vm.rail;
  const locale = vm.locale ?? ctx.controller?.registry?.getSettings?.()?.locale ?? DEFAULT_LOCALE;
  const tr = createTranslator(locale);
  const geo = GEOMETRY[rail.width] ?? GEOMETRY[48];
  const snap = ctx.snapshot();
  const full = { ...ctx, rail, locale, tr, geo, snap, side: (rail.width - geo.col) / 2 };
  full.renameHolder = ctx.state.rename;
  scheduleRailWidthSync(full);
  return v_flex()
    .id("arbor-rail")
    .size_full()
    .min_h(0)
    .bg(t.chrome)
    .items_center()
    .children(renderTop(t, full))
    .child(renderStream(t, full))
    .child(renderFooter(t, full));
}
